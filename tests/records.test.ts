import { expect, test } from 'bun:test'
import { StudyError } from '../src/contracts.ts'
import { reviewForecast } from '../src/forecast.ts'
import {
  type RecordReader,
  type StudyRecord,
  searchRecords,
  studyOverview,
  wordState,
} from '../src/records.ts'

const fetchedAt = '2024-02-27T16:00:00.000Z'
const now = new Date(fetchedAt)
const row: StudyRecord = {
  vocId: 'A',
  spelling: 'bank',
  addDate: '2024-01-01',
  firstStudyDate: '2024-01-02',
  lastStudyDate: '2024-02-28',
  nextStudyDate: '2024-02-29',
  lastResponse: 'VAGUE',
  tags: ['STICKING'],
  studyCount: 3,
}
function reader(records: StudyRecord[] = [row], count = records.length): RecordReader {
  return {
    records: async () => ({ records, fetchedAt }),
    count: async () => ({ count, fetchedAt }),
  }
}
test('保留同拼写不同 ID 的词，只返回指定的词和未匹配的输入', async () => {
  const r = reader([row, { ...row, vocId: 'a' }, { ...row, vocId: 'B', spelling: 'walk' }])
  const result = await wordState(r, { spellings: ['Bank', ' river '] })
  expect(result.records.map((w) => w.vocId)).toEqual(['A', 'a'])
  expect(result.unmatched).toEqual(['river'])
  expect((await wordState(r, { vocIds: ['A'] })).records).toEqual([row])
})
test('忽略其他条件的拼写查询在本地按反馈、标签、次数和日期再筛一次', async () => {
  const r = reader([
    row,
    { ...row, vocId: 'B', lastStudyDate: null },
    { ...row, vocId: 'C', tags: [] },
    { ...row, vocId: 'D', studyCount: 4 },
    { ...row, vocId: 'E', lastResponse: 'FAMILIAR' },
    { ...row, vocId: 'F', nextStudyDate: null },
  ])
  const result = await searchRecords(
    {
      ...r,
      records: async (filter) => {
        expect(filter).toEqual({ spellings: ['Bank', 'bank'] })
        return r.records(filter)
      },
      count: async () => {
        throw Error()
      },
    },
    {
      spellings: ['Bank'],
      tag: 'STICKING',
      lastResponse: ['FORGET', 'VAGUE'],
      minStudyCount: 3,
      maxStudyCount: 3,
      lastStudyFrom: '2024-02-28',
      lastStudyTo: '2024-02-28',
      nextStudyFrom: '2024-02-29',
      nextStudyTo: '2024-02-29',
    },
  )
  expect(result).toMatchObject({
    scannedCount: 6,
    matchedCount: 1,
    records: [row],
    coverage: 'unknown',
    truncated: false,
  })
})
test('上游没取全和客户端少展示分别标记，熟知标签在本地筛选', async () => {
  const first = Array.from({ length: 1000 }, (_, i) => ({
    ...row,
    vocId: String(i),
    tags: i >= 970 ? ['WELL_FAMILIAR'] : [],
  }))
  const result = await searchRecords(reader(first, 1500), { tag: 'WELL_FAMILIAR' })
  expect(result).toMatchObject({
    scannedCount: 1000,
    matchedCount: 30,
    coverage: 'partial',
    truncated: true,
  })
  expect(result.records).toHaveLength(20)
  expect(result.nextOffset).toBe(20)
  const last = await searchRecords(reader(first, 1500), {
    tag: 'WELL_FAMILIAR',
    offset: result.nextOffset,
  })
  expect(last).toMatchObject({
    nextOffset: null,
    coverage: 'partial',
    matchedCount: 30,
    truncated: false,
  })
  expect(last.records).toEqual(first.slice(990))
  expect((await searchRecords(reader([row], 0), {})).coverage).toBe('unknown')
  expect((await searchRecords(reader([]), {})).coverage).toBe('complete')
})
test('无效条件、矛盾范围和无效日期都不会发出请求', async () => {
  let calls = 0
  const r = {
    records: async () => {
      calls++
      return { records: [], fetchedAt }
    },
    count: async () => {
      calls++
      return { count: 0, fetchedAt }
    },
  }
  for (const input of [
    {},
    { spellings: [' '] },
    { spellings: ['a'], vocIds: ['A'] },
    { vocIds: Array(21).fill('a') },
  ]) {
    await expect(wordState(r, input)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  }
  for (const input of [
    { spellings: ['a'], vocIds: ['A'] },
    { minStudyCount: 1, maxStudyCount: 0 },
    { lastResponse: ['VAGUE', 'VAGUE'] },
    { lastStudyFrom: '2024-02-29', lastStudyTo: '2024-02-28' },
    { nextStudyFrom: '2023-02-29' },
    { nextStudyTo: '2024-03-01', nextStudyFrom: '2024-03-02' },
    { limit: 101 },
    { url: 'https://example.invalid' },
  ]) {
    await expect(searchRecords(r, input)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  }
  for (const days of [0, 31, 1.5])
    await expect(reviewForecast(r, { days }, now)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect(calls).toBe(0)
})
test('北京时间零点后从明天开始，跨闰日保留空日和并列高峰', async () => {
  const r = reader([row, { ...row, vocId: 'B', nextStudyDate: '2024-03-02' }])
  const result = await reviewForecast(r, {}, now)
  expect(result).toMatchObject({
    from: '2024-02-29',
    to: '2024-03-06',
    total: 2,
    peakCount: 1,
    peakDates: ['2024-02-29', '2024-03-02'],
  })
  expect(result.daily.map((d) => d.count)).toEqual([1, 0, 1, 0, 0, 0, 0])
  const empty = await reviewForecast(reader([]), { days: 30 }, new Date('2024-12-30T15:59:59Z'))
  expect(empty).toMatchObject({
    from: '2024-12-31',
    to: '2025-01-29',
    total: 0,
    peakCount: 0,
    peakDates: [],
  })
  expect(empty.daily).toHaveLength(30)
})
test('单日超过千词时用官方计数，拆分后校对总数', async () => {
  const r = reader()
  r.count = async (q) => ({
    fetchedAt,
    count: q.nextStudyFrom !== q.nextStudyTo ? 1204 : q.nextStudyFrom === '2024-02-29' ? 1201 : 3,
  })
  expect((await reviewForecast(r, { days: 2 }, now)).daily.map((d) => d.count)).toEqual([1201, 3])
  await expect(reviewForecast(reader([], 1001), { days: 2 }, now)).rejects.toMatchObject({
    code: 'UPSTREAM_SCHEMA',
  })
})
test('记录数不符、缺少日期、越界或重复时不返回复习量', async () => {
  for (const r of [
    reader([], 1),
    reader([{ ...row, nextStudyDate: null }]),
    reader([{ ...row, nextStudyDate: '2024-02-28' }]),
    reader([row, row]),
  ]) {
    await expect(reviewForecast(r, {}, now)).rejects.toMatchObject({ code: 'UPSTREAM_SCHEMA' })
  }
})
test('拆分请求达到上限时提示缩短窗口', async () => {
  let calls = 0
  const r = reader()
  r.count = async (q) => {
    calls++
    const days =
      1 + (Date.parse(q.nextStudyTo ?? '') - Date.parse(q.nextStudyFrom ?? '')) / 86400000
    return { count: days * 1200, fetchedAt }
  }
  await expect(reviewForecast(r, { days: 30 }, now)).rejects.toMatchObject({
    code: 'QUERY_TOO_BROAD',
  })
  expect(calls).toBe(12)
})
test('学习概览用两次计数，不取词表，失败时保留错误', async () => {
  const r = {
    ...reader(),
    progress: async () => ({ finished: 1, total: 2, studyTimeMs: 100, fetchedAt }),
    words: async () => {
      throw Error()
    },
    records: async () => {
      throw Error()
    },
  }
  const overview = await studyOverview(
    { ...r, count: async (q) => ({ count: q.sticking ? 7 : 3000, fetchedAt }) },
    {},
  )
  expect(overview).toMatchObject({ plannedCount: 3000, stickingCount: 7, today: { remaining: 1 } })
  await expect(
    studyOverview(
      {
        ...r,
        count: async () => {
          throw new StudyError('RATE_LIMITED')
        },
      },
      {},
    ),
  ).rejects.toMatchObject({ code: 'RATE_LIMITED' })
  await expect(
    studyOverview({ ...r, count: async (q) => ({ count: q.sticking ? 2 : 1, fetchedAt }) }, {}),
  ).rejects.toMatchObject({ code: 'UPSTREAM_SCHEMA' })
})
