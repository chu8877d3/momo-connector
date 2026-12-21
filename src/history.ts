import { z } from 'zod'
import { countSchema, progressInput, StudyError, TemporaryReadError } from './contracts.ts'
import { beijingDate } from './dates.ts'
import type { RecordReader } from './records.ts'
import { type StudyReader, uniqueWords } from './study.ts'

export const receiptSchema = z.strictObject({ date: z.iso.date(), capturedAt: z.iso.datetime() })
export const snapshotSchema = receiptSchema
  .extend({
    finished: countSchema,
    total: countSchema,
    studyTimeMs: countSchema,
    reviewed: countSchema,
    tomorrowCount: countSchema,
    coverage: z.enum(['unknown', 'partial', 'complete']),
    weak: z
      .array(
        z.strictObject({
          vocId: z.string().min(1).max(128),
          spelling: z.string().min(1).max(500),
          feedback: z.enum(['FORGET', 'VAGUE']),
        }),
      )
      .max(1000),
  })
  .refine(
    (s) =>
      s.finished <= s.total &&
      s.reviewed <= s.finished &&
      s.weak.length <= s.finished &&
      new Set(s.weak.map((w) => w.vocId)).size === s.weak.length &&
      beijingDate(new Date(s.capturedAt)) === s.date,
  )

export type Snapshot = z.infer<typeof snapshotSchema>
export interface HistoryStore {
  range(from: string, to: string): Promise<Snapshot[]>
  save(row: Snapshot): Promise<void>
  clear(): Promise<void>
  prune?(): Promise<void>
}

export async function captureSnapshot(
  reader: StudyReader & Pick<RecordReader, 'count'>,
  store: HistoryStore,
  input: unknown,
  now = () => new Date(),
) {
  if (!progressInput.safeParse(input).success) throw new StudyError('INVALID_INPUT')
  const start = now()
  const date = beijingDate(start)
  const tomorrow = beijingDate(start, 1)
  // 即使墨墨授权失效，定时任务仍要清理过期记录。
  await store.prune?.()
  let failed = false
  async function read<T>(request: () => Promise<T>) {
    try {
      return await request()
    } catch (error) {
      if (!(error instanceof TemporaryReadError)) {
        failed = true
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
      if (failed) throw error
      if (beijingDate(now()) !== date) throw new StudyError('CAPTURE_CHANGED')
      return request()
    }
  }
  const [progress, items, forecast] = await Promise.all([
    read(() => reader.progress()),
    read(() => reader.words()),
    read(() => reader.count({ nextStudyFrom: tomorrow, nextStudyTo: tomorrow })),
  ])
  const weak: Snapshot['weak'] = []
  let reviewed = 0
  let observed = 0
  let missingFeedback = false
  for (const word of uniqueWords(items.words)) {
    if (!word.finished) continue
    observed++
    if (!word.isNew) reviewed++
    if (word.firstResponse === null) missingFeedback = true
    if (word.firstResponse === 'FORGET' || word.firstResponse === 'VAGUE') {
      weak.push({ vocId: word.vocId, spelling: word.spelling, feedback: word.firstResponse })
    }
  }
  const end = now()
  if (
    beijingDate(end) !== date ||
    observed > progress.finished ||
    (observed < progress.finished && items.words.length < 1000 && items.coverage !== 'partial')
  )
    throw new StudyError('CAPTURE_CHANGED')
  const receipt = { date, capturedAt: end.toISOString() }
  const result = snapshotSchema.safeParse({
    ...receipt,
    finished: progress.finished,
    total: progress.total,
    studyTimeMs: progress.studyTimeMs,
    reviewed,
    tomorrowCount: forecast.count,
    weak,
    coverage: observed < progress.finished || missingFeedback ? 'partial' : items.coverage,
  })
  if (!result.success) throw new StudyError('UPSTREAM_SCHEMA')
  await store.save(result.data)
  return receipt
}
