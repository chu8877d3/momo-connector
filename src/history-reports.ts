import { z } from 'zod'
import { countSchema, StudyError } from './contracts.ts'
import { beijingDate } from './dates.ts'
import type { HistoryStore, Snapshot } from './history.ts'

const windowInput = {
  days: z.int().min(1).max(90).optional().describe('包含截至日期，默认 7 天，限保留期内。'),
  endDate: z.iso.date().optional().describe('截至日期，默认北京时间今天，须在保留期内。'),
}
export const historyInput = z.strictObject(windowInput)
export const recurringInput = z.strictObject({
  ...windowInput,
  minDays: z.int().min(1).max(90).optional().describe('至少观察到多少天，默认 2 天。'),
  limit: z.int().min(1).max(100).optional().describe('最多展示多少个词，默认 20 个。'),
})

const windowOutput = {
  from: z.iso.date(),
  to: z.iso.date(),
  capturedDays: countSchema,
  missingDates: z.array(z.iso.date()).max(90),
  coverage: z.strictObject({
    completeDays: countSchema.describe('有完整词表的采集天数。'),
    partialDays: countSchema.describe('已确认词表未取全的采集天数。'),
    unknownDays: countSchema.describe('无法确认词表是否取全的采集天数。'),
  }),
  weakCountsAreLowerBounds: z
    .boolean()
    .describe('日期缺失或词表未证实完整时，忘记和模糊只计已观察到的记录。'),
}
const studyTotals = {
  finished: countSchema,
  total: countSchema,
  studyTimeMs: countSchema,
  reviewed: countSchema.describe('采集词表中已完成的复习词数。'),
  forgetCount: countSchema,
  vagueCount: countSchema,
}
const day = z.strictObject({
  ...studyTotals,
  date: z.iso.date(),
  capturedAt: z.iso.datetime(),
  coverage: z.enum(['unknown', 'partial', 'complete']),
  reviewComparison: z
    .strictObject({
      predicted: countSchema,
      actual: countSchema,
      difference: z.int().describe('已完成的复习词数减去前一天保存的预估数。'),
    })
    .nullable()
    .describe('前一自然日没有保留的采集记录时，无法比较。'),
})
export const historyOutput = z.strictObject({
  ...windowOutput,
  daily: z.array(day).max(90),
  summary: z.strictObject(studyTotals).nullable().describe('只汇总已采集日期。没有采集时为空。'),
})
const recurringWord = z.strictObject({
  vocId: z.string().min(1),
  spelling: z.string().min(1),
  days: countSchema,
  forgetDays: countSchema,
  vagueDays: countSchema,
})
export const recurringOutput = z.strictObject({
  ...windowOutput,
  matchedCount: countSchema.describe('观察记录中达到天数要求的词数。'),
  words: z.array(recurringWord).max(100),
})

function previousDate(date: string) {
  return beijingDate(new Date(`${date}T00:00:00Z`), -1)
}

export async function readWindow(
  store: HistoryStore,
  input: z.infer<typeof historyInput>,
  now: Date,
  includePriorDay = false,
) {
  const today = beijingDate(now)
  const oldest = beijingDate(now, -89)
  const to = input.endDate ?? today
  if (to > today || to < oldest) throw new StudyError('INVALID_INPUT')

  const end = new Date(`${to}T00:00:00Z`)
  const days = input.days ?? 7
  let from = beijingDate(end, 1 - days)
  if (from < oldest) from = oldest
  const priorDate = includePriorDay && from > oldest ? previousDate(from) : null
  const byDate = new Map<string, Snapshot>()
  for (const row of await store.range(priorDate ?? from, to)) {
    const previous = byDate.get(row.date)
    if (!previous || previous.capturedAt < row.capturedAt) byDate.set(row.date, row)
  }

  const coverage = { completeDays: 0, partialDays: 0, unknownDays: 0 }
  const rows: Snapshot[] = []
  const missingDates: string[] = []
  for (let offset = 1 - days; offset <= 0; offset++) {
    const date = beijingDate(end, offset)
    if (date < from) continue
    const row = byDate.get(date)
    if (!row) {
      missingDates.push(date)
      continue
    }
    rows.push(row)
    coverage[`${row.coverage}Days`]++
  }
  return {
    rows,
    prior: priorDate ? byDate.get(priorDate) : undefined,
    window: {
      from,
      to,
      capturedDays: rows.length,
      missingDates,
      coverage,
      weakCountsAreLowerBounds: missingDates.length > 0 || coverage.completeDays < rows.length,
    },
  }
}

function firstWeakResponses(row: Snapshot) {
  const words = new Map<string, Snapshot['weak'][number]>()
  for (const word of row.weak) {
    if (!words.has(word.vocId)) words.set(word.vocId, word)
  }
  return words.values()
}

export async function studyHistory(store: HistoryStore, input: unknown, now = new Date()) {
  const parsed = historyInput.safeParse(input)
  if (!parsed.success) throw new StudyError('INVALID_INPUT')

  return summarizeWindow(await readWindow(store, parsed.data, now, true))
}

export function summarizeWindow({ rows, window, prior }: Awaited<ReturnType<typeof readWindow>>) {
  const summary = {
    finished: 0,
    total: 0,
    studyTimeMs: 0,
    reviewed: 0,
    forgetCount: 0,
    vagueCount: 0,
  }
  const daily = rows.map((row, index) => {
    const previous = index === 0 ? prior : rows[index - 1]
    const { date, capturedAt, coverage, finished, total, studyTimeMs, reviewed } = row
    let forgetCount = 0
    let vagueCount = 0
    for (const word of firstWeakResponses(row)) {
      if (word.feedback === 'FORGET') forgetCount++
      else vagueCount++
    }
    summary.finished += finished
    summary.total += total
    summary.studyTimeMs += studyTimeMs
    summary.reviewed += reviewed
    summary.forgetCount += forgetCount
    summary.vagueCount += vagueCount

    let reviewComparison = null
    if (previous?.date === previousDate(date)) {
      const predicted = previous.tomorrowCount
      reviewComparison = { predicted, actual: reviewed, difference: reviewed - predicted }
    }
    return {
      date,
      capturedAt,
      coverage,
      finished,
      total,
      studyTimeMs,
      reviewed,
      forgetCount,
      vagueCount,
      reviewComparison,
    }
  })
  return historyOutput.parse({ ...window, daily, summary: daily.length ? summary : null })
}

export async function recurringWords(store: HistoryStore, input: unknown, now = new Date()) {
  const parsed = recurringInput.safeParse(input)
  if (!parsed.success) throw new StudyError('INVALID_INPUT')

  const { rows, window } = await readWindow(store, parsed.data, now)
  const { minDays = 2, limit = 20 } = parsed.data
  const matches = rankRecurringWords(rows, minDays)
  return recurringOutput.parse({
    ...window,
    matchedCount: matches.length,
    words: matches.slice(0, limit),
  })
}

export function rankRecurringWords(rows: Snapshot[], minDays: number) {
  const counts = new Map<string, z.infer<typeof recurringWord>>()
  for (const row of rows) {
    for (const { vocId, spelling, feedback } of firstWeakResponses(row)) {
      const word = counts.get(vocId) ?? { vocId, spelling, days: 0, forgetDays: 0, vagueDays: 0 }
      word.spelling = spelling
      word.days++
      if (feedback === 'FORGET') word.forgetDays++
      else word.vagueDays++
      counts.set(vocId, word)
    }
  }
  return [...counts.values()]
    .filter((word) => word.days >= minDays)
    .sort((left, right) => right.days - left.days || left.vocId.localeCompare(right.vocId))
}
