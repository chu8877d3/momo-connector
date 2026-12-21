import { expect, test } from 'bun:test'
import { StudyError, type Word } from '../src/contracts.ts'
import { type StudyReader, todayProgress, todayWords } from '../src/study.ts'

const fetchedAt = '2026-01-01T16:00:00.100Z'
function word(
  vocId: string,
  firstResponse: Word['firstResponse'],
  changes: Partial<Word> = {},
): Word {
  return { vocId, spelling: 'read', isNew: false, finished: true, firstResponse, ...changes }
}
function reader(
  words: Word[] = [],
  coverage: 'unknown' | 'complete' | 'partial' = 'unknown',
): StudyReader {
  return {
    async words() {
      return { words, coverage, fetchedAt }
    },
    async progress() {
      return { finished: 12, total: 20, studyTimeMs: 180000, fetchedAt }
    },
  }
}
test('按首次反馈筛选后再翻页，最后一页没有下一页起点', async () => {
  const r = reader([
    word('0', 'FAMILIAR'),
    word('1', 'FORGET'),
    word('2', 'VAGUE'),
    word('3', 'FORGET'),
  ])
  const q = { firstResponse: ['FORGET'], limit: 1 }
  const a = await todayWords(r, q)
  expect(a).toMatchObject({
    matchedCount: 2,
    nextOffset: 1,
    truncated: true,
    words: [{ vocId: '1' }],
  })
  expect(await todayWords(r, { ...q, offset: a.nextOffset })).toMatchObject({
    matchedCount: 2,
    nextOffset: null,
    truncated: false,
    words: [{ vocId: '3' }],
  })
  expect((await todayWords(r, { offset: 1000 })).words).toEqual([])
  await expect(todayWords(r, { offset: -1 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
})
test('进度保留毫秒值，跨日也不猜测学习日和同步状态', async () => {
  expect(await todayProgress(reader(), {})).toEqual({
    source: 'maimemo',
    finished: 12,
    total: 20,
    remaining: 8,
    studyTimeMs: 180000,
    fetchedAt,
    studyDate: null,
    syncStatus: 'unknown',
  })
})
test('零计划、零完成和全部完成保留原始计数', async () => {
  for (const [finished, total, remaining] of [
    [0, 0, 0],
    [0, 20, 20],
    [20, 20, 0],
  ] as const) {
    const r = reader()
    r.progress = async () => ({ finished, total, studyTimeMs: 0, fetchedAt })
    expect(await todayProgress(r, {})).toMatchObject({ finished, total, remaining })
  }
})
test('完成数超过总量时拒绝计算', async () => {
  const r = reader()
  r.progress = async () => ({ finished: 3, total: 2, studyTimeMs: 0, fetchedAt })
  await expect(todayProgress(r, {})).rejects.toMatchObject({ code: 'UPSTREAM_SCHEMA' })
})
test('先筛完成状态和新学标记，再统计未知反馈、匹配数量和展示数量', async () => {
  const rows = [
    word('01', 'FORGET'),
    word('02', 'VAGUE'),
    word('03', 'FORGET', { finished: false }),
    word('04', null),
    word('05', null, { isNew: true }),
  ]
  const r = reader(rows)
  expect(
    await todayWords(r, { firstResponse: ['VAGUE', 'FORGET'], isNew: false, limit: 1 }),
  ).toMatchObject({
    words: rows.slice(0, 1),
    matchedCount: 2,
    truncated: true,
    unknownFeedbackCount: 1,
    coverage: 'unknown',
  })
  expect((await todayWords(r, { finished: false })).words).toEqual(rows.slice(2, 3))
  expect((await todayWords(r, { isNew: true })).words).toEqual(rows.slice(4, 5))
  expect((await todayWords(r, {})).words).toEqual(rows)
})
test('展示上限不影响后面才出现的遗忘词', async () => {
  const rows = Array.from({ length: 1000 }, (_, i) =>
    word(String(i), i === 20 ? 'FORGET' : 'FAMILIAR'),
  )
  const r = reader(rows)
  expect(await todayWords(r, {})).toMatchObject({ matchedCount: 1000, truncated: true })
  expect((await todayWords(r, {})).words).toHaveLength(20)
  expect((await todayWords(r, { firstResponse: ['FORGET'] })).words).toEqual(rows.slice(20, 21))
  expect(await todayWords(r, { firstResponse: ['VAGUE'] })).toMatchObject({
    matchedCount: 0,
    truncated: false,
    coverage: 'unknown',
  })
})
test('仅合并相同 ID 且内容一致的记录', async () => {
  const a = word('01', null),
    b = word('02', null)
  expect((await todayWords(reader([a, b, { ...a }]), {})).words).toEqual([a, b])
  for (const change of [
    { firstResponse: 'FORGET' as const },
    { spelling: 'red' },
    { isNew: true },
    { finished: false },
  ]) {
    await expect(todayWords(reader([a, { ...a, ...change }]), {})).rejects.toMatchObject({
      code: 'UPSTREAM_SCHEMA',
    })
  }
})
test('取消熟知和未知反馈都不计入遗忘', async () => {
  const r = reader([word('01', 'CANCEL_WELL_FAMILIAR'), word('02', null)])
  expect(await todayWords(r, { firstResponse: ['FORGET'] })).toMatchObject({
    matchedCount: 0,
    unknownFeedbackCount: 1,
  })
})
test('匹配为空时仍区分词表覆盖情况', async () => {
  for (const coverage of ['unknown', 'partial', 'complete'] as const)
    expect(await todayWords(reader([], coverage), {})).toMatchObject({
      coverage,
      syncStatus: 'unknown',
      truncated: false,
    })
})
test('非法参数在访问上游前被拒绝', async () => {
  let calls = 0
  async function fail(): Promise<never> {
    calls++
    throw new StudyError('UNAVAILABLE')
  }
  const r = { progress: fail, words: fail }
  for (const invalid of [
    null,
    [],
    { url: 'https://example.invalid' },
    { finished: null },
    { limit: '2' },
    { limit: 0 },
    { limit: 101 },
    { limit: 2.5 },
    { firstResponse: [] },
    { firstResponse: ['FORGET', 'FORGET'] },
    { firstResponse: ['OTHER'] },
    { finished: false, firstResponse: ['FORGET'] },
  ]) {
    await expect(todayWords(r, invalid)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(todayProgress(r, invalid)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  }
  expect(calls).toBe(0)
})
