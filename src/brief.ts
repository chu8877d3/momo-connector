import { z } from 'zod'
import { countSchema, progressInput, progressOutput, publicError, StudyError } from './contracts.ts'
import { beijingDate } from './dates.ts'
import { reviewForecast } from './forecast.ts'
import type { HistoryStore } from './history.ts'
import {
  historyOutput,
  rankRecurringWords,
  readWindow,
  summarizeWindow,
} from './history-reports.ts'
import { forecastOutput } from './record-contracts.ts'
import type { RecordReader } from './records.ts'
import { type StudyReader, todayProgress } from './study.ts'

const history = historyOutput
  .pick({
    from: true,
    to: true,
    capturedDays: true,
    missingDates: true,
    weakCountsAreLowerBounds: true,
    summary: true,
  })
  .extend({
    daily: z
      .array(
        historyOutput.shape.daily.element.pick({
          date: true,
          finished: true,
          total: true,
          studyTimeMs: true,
          forgetCount: true,
          vagueCount: true,
        }),
      )
      .max(7),
    latestCaptureAt: z.iso.datetime().nullable(),
    recurringCount: countSchema
      .nullable()
      .describe('至少两个采集日首次忘记或模糊的词数。采集不足两天时无法统计。'),
    todaySnapshot: z
      .enum(['missing', 'same_progress', 'different_progress', 'unknown'])
      .describe('只比较完成数、计划数和时长。相符也无法确认墨墨同步状态。'),
  })

const issue = z.strictObject({
  section: z.enum(['today', 'history', 'forecast']),
  code: z.string(),
  message: z.string(),
  retryAfterSeconds: countSchema.optional(),
})

export const briefOutput = z.strictObject({
  date: z.iso.date(),
  today: progressOutput.nullable(),
  history: history.nullable(),
  forecast: forecastOutput.nullable(),
  issues: z.array(issue).max(2),
})

function summarize(
  data: Awaited<ReturnType<typeof readWindow>>,
  today: z.infer<typeof progressOutput> | null,
) {
  const { rows, window } = data
  const { daily, summary } = summarizeWindow(data)
  const last = rows.at(-1)
  const todaySnapshot =
    last?.date !== window.to
      ? 'missing'
      : !today
        ? 'unknown'
        : last.finished === today.finished &&
            last.total === today.total &&
            last.studyTimeMs === today.studyTimeMs
          ? 'same_progress'
          : 'different_progress'
  return history.parse({
    from: window.from,
    to: window.to,
    capturedDays: window.capturedDays,
    missingDates: window.missingDates,
    weakCountsAreLowerBounds: window.weakCountsAreLowerBounds,
    summary,
    daily: daily.map(({ date, finished, total, studyTimeMs, forgetCount, vagueCount }) => ({
      date,
      finished,
      total,
      studyTimeMs,
      forgetCount,
      vagueCount,
    })),
    latestCaptureAt: last?.capturedAt ?? null,
    recurringCount: rows.length < 2 ? null : rankRecurringWords(rows, 2).length,
    todaySnapshot,
  })
}

export async function studyBrief(
  reader: StudyReader & RecordReader,
  store: HistoryStore,
  input: unknown,
  now = () => new Date(),
) {
  if (!progressInput.safeParse(input).success) throw new StudyError('INVALID_INPUT')
  const start = now()
  const date = beijingDate(start)
  const [live, saved, plan] = await Promise.allSettled([
    todayProgress(reader, {}),
    readWindow(store, { days: 7 }, start),
    reviewForecast(reader, { days: 7 }, start),
  ])
  if (beijingDate(now()) !== date) throw new StudyError('DATE_CHANGED')
  if (live.status === 'rejected' && saved.status === 'rejected' && plan.status === 'rejected')
    throw live.reason
  const issues: z.infer<typeof issue>[] = []
  function section<T>(name: z.infer<typeof issue>['section'], result: PromiseSettledResult<T>) {
    if (result.status === 'fulfilled') return result.value
    issues.push({ section: name, ...publicError(result.reason) })
    return null
  }
  const today = section('today', live)
  const window = section('history', saved)
  return briefOutput.parse({
    date,
    today,
    history: window && summarize(window, today),
    forecast: section('forecast', plan),
    issues,
  })
}
