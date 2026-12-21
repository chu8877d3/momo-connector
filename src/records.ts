import type { z } from 'zod'
import { progressInput, StudyError } from './contracts.ts'
import {
  overviewOutput,
  type StudyRecord,
  searchInput,
  searchOutput,
  stateInput,
  stateOutput,
} from './record-contracts.ts'
import { metadata, type StudyReader, todayProgress } from './study.ts'

export type { StudyRecord } from './record-contracts.ts'
export interface RecordFilter {
  spellings?: string[]
  vocIds?: string[]
  sticking?: boolean
  nextStudyFrom?: string
  nextStudyTo?: string
}
export interface RecordReader {
  records(filter: RecordFilter): Promise<{ records: StudyRecord[]; fetchedAt: string }>
  count(filter: RecordFilter): Promise<{ count: number; fetchedAt: string }>
}

type Query = z.infer<typeof searchInput>

function candidates({ spellings, vocIds, tag, nextStudyFrom, nextStudyTo }: Query): RecordFilter {
  if (spellings && vocIds) throw new StudyError('INVALID_INPUT')
  if (vocIds) return { vocIds }
  // 墨墨按原拼写查询。句首大写和全大写的输入也一并查小写形式。
  if (spellings) return { spellings: [...new Set(spellings.flatMap((s) => [s, s.toLowerCase()]))] }
  return { sticking: tag === 'STICKING', nextStudyFrom, nextStudyTo }
}

function selected(row: StudyRecord, q: Query) {
  if (q.vocIds) return q.vocIds.includes(row.vocId)
  if (q.spellings) return q.spellings.some((s) => s.toLowerCase() === row.spelling.toLowerCase())
  return true
}

function inRange(date: string | null, from?: string, to?: string) {
  if (!from && !to) return true
  return date !== null && (!from || date >= from) && (!to || date <= to)
}

function matches(row: StudyRecord, q: Query) {
  return (
    selected(row, q) &&
    (!q.tag || row.tags.includes(q.tag)) &&
    (!q.lastResponse || (row.lastResponse !== null && q.lastResponse.includes(row.lastResponse))) &&
    (q.minStudyCount === undefined || row.studyCount >= q.minStudyCount) &&
    (q.maxStudyCount === undefined || row.studyCount <= q.maxStudyCount) &&
    inRange(row.lastStudyDate, q.lastStudyFrom, q.lastStudyTo) &&
    inRange(row.nextStudyDate, q.nextStudyFrom, q.nextStudyTo)
  )
}

function checkIds(records: StudyRecord[]) {
  if (new Set(records.map((r) => r.vocId)).size !== records.length)
    throw new StudyError('UPSTREAM_SCHEMA')
}

export async function wordState(reader: RecordReader, input: unknown) {
  const parsed = stateInput.safeParse(input)
  if (!parsed.success) throw new StudyError('INVALID_INPUT')
  const q = parsed.data
  const requested = q.vocIds ?? q.spellings
  if (!requested) throw new StudyError('INVALID_INPUT')
  const result = await reader.records(candidates(q))
  const records = result.records.filter((row) => selected(row, q))
  checkIds(records)
  const found = new Set(records.map((row) => (q.vocIds ? row.vocId : row.spelling.toLowerCase())))
  const unmatched = requested.filter((key) => !found.has(q.vocIds ? key : key.toLowerCase()))
  return stateOutput.parse({ ...metadata(result.fetchedAt), records, unmatched })
}

export async function searchRecords(reader: RecordReader, input: unknown) {
  const parsed = searchInput.safeParse(input)
  if (!parsed.success) throw new StudyError('INVALID_INPUT')
  const q = parsed.data
  if (
    (q.lastResponse && new Set(q.lastResponse).size !== q.lastResponse.length) ||
    (q.lastStudyFrom && q.lastStudyTo && q.lastStudyFrom > q.lastStudyTo) ||
    (q.nextStudyFrom && q.nextStudyTo && q.nextStudyFrom > q.nextStudyTo) ||
    (q.minStudyCount !== undefined &&
      q.maxStudyCount !== undefined &&
      q.minStudyCount > q.maxStudyCount)
  )
    throw new StudyError('INVALID_INPUT')
  const filter = candidates(q)
  const [result, total] = await Promise.all([
    reader.records(filter),
    q.spellings || q.vocIds ? undefined : reader.count(filter),
  ])
  checkIds(result.records)
  const scannedCount = result.records.length
  const matched = result.records.filter((row) => matches(row, q))
  const offset = q.offset ?? 0
  const records = matched.slice(offset, offset + (q.limit ?? 20))
  const end = offset + records.length
  const coverage =
    !total || total.count < scannedCount
      ? 'unknown'
      : total.count === scannedCount
        ? 'complete'
        : 'partial'
  return searchOutput.parse({
    ...metadata(result.fetchedAt),
    records,
    scannedCount,
    matchedCount: matched.length,
    coverage,
    truncated: matched.length > end,
    nextOffset: matched.length > end ? end : null,
  })
}

export async function studyOverview(reader: StudyReader & RecordReader, input: unknown) {
  if (!progressInput.safeParse(input).success) throw new StudyError('INVALID_INPUT')
  const [today, planned, sticking] = await Promise.all([
    todayProgress(reader, input),
    reader.count({}),
    reader.count({ sticking: true }),
  ])
  if (sticking.count > planned.count) throw new StudyError('UPSTREAM_SCHEMA')
  const fetchedAt = [today.fetchedAt, planned.fetchedAt, sticking.fetchedAt].sort().at(-1)
  return overviewOutput.parse({
    ...metadata(fetchedAt ?? today.fetchedAt),
    today,
    plannedCount: planned.count,
    stickingCount: sticking.count,
  })
}
