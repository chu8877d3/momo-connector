import { z } from 'zod'
import { countSchema, StudyError } from './contracts.ts'
import { beijingDate } from './dates.ts'
import type { HistoryStore } from './history.ts'
import { rankRecurringWords, readWindow } from './history-reports.ts'
import { type MaterialReader, notepadWordsInput } from './materials.ts'
import type { RecordReader } from './records.ts'
import { type StudyReader, uniqueWords } from './study.ts'

const source = z.enum(['today', 'recurring', 'sticking', 'familiar', 'notepad'])
export const practiceInput = z.strictObject({
  sources: z
    .array(source)
    .min(1)
    .max(5)
    .optional()
    .describe(
      '按顺序轮流取词，来源不能重复。默认 today 查今日首次忘记或模糊的词。recurring 查近七天至少两天忘记或模糊的词，需有历史快照。sticking 查顽固词，familiar 优先用学过的熟知词，再用最近反馈为熟悉或熟知的词。notepad 查指定词本。',
    ),
  notepadId: notepadWordsInput.shape.notepadId
    .optional()
    .describe('选择 notepad 时必填词本 ID，其他情况请省略。'),
  excludeSpellings: z
    .array(z.string().trim().min(1).max(500))
    .max(100)
    .optional()
    .describe('跳过已经练过的词，忽略大小写。'),
  limit: z.int().min(1).max(20).optional().describe('所有来源合计最多返回多少个词，默认 6 个。'),
})
const candidate = z.strictObject({
  spelling: z.string().min(1),
  source,
  vocId: z.string().min(1).optional(),
  firstResponse: z.enum(['FORGET', 'VAGUE']).optional().describe('今天的首次反馈。'),
  days: z.int().min(2).max(7).optional().describe('近七天里首次忘记或模糊的天数。'),
  tag: z.enum(['STICKING', 'WELL_FAMILIAR']).optional().describe('墨墨的顽固或熟知标签。'),
  lastResponse: z
    .enum(['FAMILIAR', 'WELL_FAMILIAR'])
    .optional()
    .describe('按最近一次反馈选入，不能当作熟知标签。'),
})
const details = z.strictObject({
  source,
  coverage: z.enum(['unknown', 'partial', 'complete']),
  fetchedAt: z.iso.datetime().optional().describe('墨墨查询时间，无法据此判断同步时间。'),
  unknownFeedbackCount: countSchema.optional(),
  missingDates: z.array(z.iso.date()).max(7).optional().describe('近七天内没有快照的日期。'),
})
export const practiceOutput = z.strictObject({
  words: z.array(candidate).max(20),
  sources: z.array(details).min(1).max(5),
  truncated: z.boolean().describe('本次候选里还有未展示的词。来源是否完整请看 coverage。'),
})

type Reader = StudyReader & RecordReader & MaterialReader
type Candidate = z.infer<typeof candidate>
type Pool = { info: z.infer<typeof details>; words: Candidate[] }

async function loadSource(
  name: z.infer<typeof source>,
  reader: Reader,
  history: HistoryStore | undefined,
  notepadId: string | undefined,
  now: Date,
): Promise<Pool> {
  if (name === 'today') {
    const result = await reader.words()
    const words: Candidate[] = []
    let unknownFeedbackCount = 0
    for (const { finished, firstResponse, spelling, vocId } of uniqueWords(result.words)) {
      if (!finished) continue
      if (firstResponse === null) unknownFeedbackCount++
      if (firstResponse === 'FORGET' || firstResponse === 'VAGUE')
        words.push({ spelling, vocId, source: name, firstResponse })
    }
    return {
      words,
      info: {
        source: name,
        fetchedAt: result.fetchedAt,
        coverage: result.coverage,
        unknownFeedbackCount,
      },
    }
  }
  if (name === 'recurring') {
    if (!history) throw new StudyError('HISTORY_UNAVAILABLE')
    const { rows, window } = await readWindow(history, { days: 7 }, now)
    const { missingDates, coverage } = window
    return {
      words: rankRecurringWords(rows, 2).map(({ spelling, vocId, days }) => ({
        spelling,
        vocId,
        days,
        source: name,
      })),
      info: {
        source: name,
        missingDates,
        coverage:
          missingDates.length || coverage.partialDays
            ? 'partial'
            : coverage.unknownDays
              ? 'unknown'
              : 'complete',
      },
    }
  }
  if (name === 'notepad') {
    if (!notepadId) throw new StudyError('INVALID_INPUT')
    const result = await reader.notepad(notepadId)
    if (result.id !== notepadId) throw new StudyError('UPSTREAM_SCHEMA')
    return {
      words: result.words
        .filter((w) => w.type === 'WORD')
        .map((w) => ({ spelling: w.word, source: name })),
      info: { source: name, fetchedAt: result.fetchedAt, coverage: 'unknown' },
    }
  }
  const sticking = name === 'sticking'
  const { records, fetchedAt } = await reader.records({ sticking })
  if (new Set(records.map((r) => r.vocId)).size !== records.length)
    throw new StudyError('UPSTREAM_SCHEMA')
  const tagged: Candidate[] = []
  const byFeedback: Candidate[] = []
  for (const { spelling, vocId, tags, studyCount, lastResponse } of records) {
    const word = { spelling, vocId, source: name }
    if (sticking) {
      if (tags.includes('STICKING')) tagged.push({ ...word, tag: 'STICKING' })
    } else if (
      studyCount > 0 &&
      (lastResponse === null || lastResponse === 'FAMILIAR' || lastResponse === 'WELL_FAMILIAR')
    ) {
      if (tags.includes('WELL_FAMILIAR')) tagged.push({ ...word, tag: 'WELL_FAMILIAR' })
      else if (lastResponse) byFeedback.push({ ...word, lastResponse })
    }
  }
  return {
    words: tagged.concat(byFeedback),
    info: { source: name, fetchedAt, coverage: 'unknown' },
  }
}

export async function practiceCandidates(
  reader: Reader,
  history: HistoryStore | undefined,
  input: unknown,
  now: () => Date = () => new Date(),
) {
  const parsed = practiceInput.safeParse(input)
  if (!parsed.success) throw new StudyError('INVALID_INPUT')
  const { sources = ['today'], notepadId, excludeSpellings = [], limit = 6 } = parsed.data
  if (new Set(sources).size !== sources.length || sources.includes('notepad') !== !!notepadId)
    throw new StudyError('INVALID_INPUT')
  if (!history && sources.includes('recurring')) throw new StudyError('HISTORY_UNAVAILABLE')

  const start = now()
  const pools = await Promise.all(
    sources.map((name) => loadSource(name, reader, history, notepadId, start)),
  )
  if (beijingDate(now()) !== beijingDate(start)) throw new StudyError('DATE_CHANGED')
  const queues = pools.map((pool) => pool.words.values())
  const seen = new Set(excludeSpellings.map((s) => s.toLowerCase()))
  const words: Candidate[] = []
  // 同拼写只保留先选中的那条记录。多取一个，区分刚好够数和确实有剩余。
  while (words.length <= limit) {
    const before = words.length
    for (const queue of queues) {
      for (const word of queue) {
        const key = word.spelling.trim().toLowerCase()
        if (!key || seen.has(key)) continue
        seen.add(key)
        words.push(word)
        break
      }
      if (words.length > limit) break
    }
    if (before === words.length) break
  }
  return practiceOutput.parse({
    words: words.slice(0, limit),
    sources: pools.map((p) => p.info),
    truncated: words.length > limit,
  })
}
