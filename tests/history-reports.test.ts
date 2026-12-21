import { expect, test } from 'bun:test'
import type { HistoryStore, Snapshot } from '../src/history.ts'
import {
  historyOutput,
  recurringOutput,
  recurringWords,
  studyHistory,
} from '../src/history-reports.ts'

const now = new Date('2026-12-31T16:30:00Z')

function snapshot(date: string, fields: Partial<Snapshot> = {}): Snapshot {
  return {
    date,
    capturedAt: `${date}T15:30:00.000Z`,
    finished: 0,
    total: 0,
    studyTimeMs: 0,
    reviewed: 0,
    tomorrowCount: 0,
    coverage: 'complete',
    weak: [],
    ...fields,
  }
}

function store(rows: Snapshot[], checkRange?: (from: string, to: string) => void): HistoryStore {
  return {
    range: async (from, to) => {
      checkRange?.(from, to)
      return rows.filter((row) => row.date >= from && row.date <= to)
    },
    save: async () => {
      throw Error('查询时尝试写入历史')
    },
    clear: async () => {
      throw Error('查询时尝试清除历史')
    },
  }
}

test('北京日期跨年后按近七天查空历史，逐日报告缺失日期', async () => {
  const history = store([], (from, to) => expect([from, to]).toEqual(['2026-12-25', '2027-01-01']))
  const recurring = store([], (from, to) =>
    expect([from, to]).toEqual(['2026-12-26', '2027-01-01']),
  )
  const window = {
    from: '2026-12-26',
    to: '2027-01-01',
    capturedDays: 0,
    missingDates: [
      '2026-12-26',
      '2026-12-27',
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
    ],
    coverage: { completeDays: 0, partialDays: 0, unknownDays: 0 },
    weakCountsAreLowerBounds: true,
  }
  expect(await studyHistory(history, {}, now)).toEqual({ ...window, daily: [], summary: null })
  expect(await recurringWords(recurring, {}, now)).toEqual({
    ...window,
    matchedCount: 0,
    words: [],
  })
})

test('按采集日汇总实际的零值，与前一自然日的预估比较', async () => {
  const history = store([
    snapshot('2027-01-01', { tomorrowCount: 0 }),
    snapshot('2026-12-27', { tomorrowCount: 11 }),
    snapshot('2026-12-29', { tomorrowCount: 4, coverage: 'partial' }),
    snapshot('2026-12-28', {
      finished: 2,
      total: 3,
      studyTimeMs: 9000,
      reviewed: 1,
      coverage: 'unknown',
      weak: [
        { vocId: 'ID-A', spelling: 'mock-A', feedback: 'FORGET' },
        { vocId: 'ID-A', spelling: 'mock-A', feedback: 'FORGET' },
        { vocId: 'ID-B', spelling: 'mock-B', feedback: 'VAGUE' },
      ],
    }),
    snapshot('2026-12-31', { tomorrowCount: 0 }),
    snapshot('2026-12-30', { tomorrowCount: 5 }),
  ])

  const result = await studyHistory(history, { days: 4, endDate: '2026-12-31' }, now)
  expect(result).toMatchObject({
    from: '2026-12-28',
    to: '2026-12-31',
    capturedDays: 4,
    missingDates: [],
    coverage: { completeDays: 2, partialDays: 1, unknownDays: 1 },
    weakCountsAreLowerBounds: true,
    summary: {
      finished: 2,
      total: 3,
      studyTimeMs: 9000,
      reviewed: 1,
      forgetCount: 1,
      vagueCount: 1,
    },
  })
  expect(result.daily[0]).toMatchObject({
    date: '2026-12-28',
    coverage: 'unknown',
    forgetCount: 1,
    vagueCount: 1,
    reviewComparison: { predicted: 11, actual: 1, difference: -10 },
  })
  expect(result.daily.map((row) => row.reviewComparison)).toEqual([
    { predicted: 11, actual: 1, difference: -10 },
    { predicted: 0, actual: 0, difference: 0 },
    { predicted: 4, actual: 0, difference: -4 },
    { predicted: 5, actual: 0, difference: -5 },
  ])
  expect(historyOutput.safeParse({ ...result, extra: true }).success).toBe(false)
  expect(
    historyOutput.safeParse({ ...result, daily: [{ ...result.daily[0], extra: true }] }).success,
  ).toBe(false)
})

test('只查一天时用前一天的预估，前一天的记录不计入汇总', async () => {
  const rows = [
    snapshot('2026-12-31', {
      finished: 1,
      total: 1,
      coverage: 'unknown',
      tomorrowCount: 3,
      weak: [{ vocId: 'ID-A', spelling: 'mock', feedback: 'FORGET' }],
    }),
    snapshot('2027-01-01'),
  ]
  const history = store(rows, (from, to) =>
    expect([from, to]).toEqual(['2026-12-31', '2027-01-01']),
  )
  const result = await studyHistory(history, { days: 1 }, now)
  expect(result).toMatchObject({
    from: '2027-01-01',
    to: '2027-01-01',
    capturedDays: 1,
    missingDates: [],
    coverage: { completeDays: 1, partialDays: 0, unknownDays: 0 },
    weakCountsAreLowerBounds: false,
    summary: { finished: 0, total: 0, studyTimeMs: 0, reviewed: 0, forgetCount: 0, vagueCount: 0 },
    daily: [{ date: '2027-01-01', reviewComparison: { predicted: 3, actual: 0, difference: -3 } }],
  })
})

test('漏采后的第一天没有预测，连续采集则能跨年对照', async () => {
  const result = await studyHistory(
    store([
      snapshot('2026-12-29', { tomorrowCount: 8 }),
      snapshot('2026-12-31', { tomorrowCount: 1 }),
      snapshot('2027-01-01', { finished: 2, total: 2, reviewed: 2 }),
    ]),
    { days: 4 },
    now,
  )
  expect(result.missingDates).toEqual(['2026-12-30'])
  expect(result.weakCountsAreLowerBounds).toBe(true)
  expect(result.daily.map((row) => [row.date, row.reviewComparison])).toEqual([
    ['2026-12-29', null],
    ['2026-12-31', null],
    ['2027-01-01', { predicted: 1, actual: 2, difference: 1 }],
  ])
})

test('保留期包含今天和往前 89 天，窗口过长时只查询保留期内的日期', async () => {
  const oldest = '2026-10-04'
  const rows = [snapshot('2026-10-03'), snapshot(oldest), snapshot('2027-01-01')]
  const newest = store(rows, (from, to) => expect([from, to]).toEqual([oldest, '2027-01-01']))
  const result = await studyHistory(newest, { days: 90 }, now)
  expect(result.capturedDays).toBe(2)
  expect(result.missingDates).toHaveLength(88)
  expect(result.daily.map((row) => row.date)).toEqual([oldest, '2027-01-01'])

  const oldestOnly = store(rows, (from, to) => expect([from, to]).toEqual([oldest, oldest]))
  const clipped = await recurringWords(oldestOnly, { days: 90, endDate: oldest }, now)
  expect(clipped).toMatchObject({
    capturedDays: 1,
    missingDates: [],
    weakCountsAreLowerBounds: false,
    words: [],
  })
})

test('非法日期、窗口和筛选参数在读取数据库前报错', async () => {
  const unreadable = store([], () => {
    throw Error('无效输入尝试查询历史')
  })
  for (const input of [
    { days: 0 },
    { days: 91 },
    { endDate: '2026-10-03' },
    { endDate: '2027-01-02' },
    { endDate: '2026-02-29' },
    { extra: true },
  ]) {
    await expect(studyHistory(unreadable, input, now)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(recurringWords(unreadable, input, now)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  }
  for (const input of [{ minDays: 0 }, { minDays: 91 }, { limit: 101 }]) {
    await expect(recurringWords(unreadable, input, now)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  }
})

test('常错词按 ID 和日期计数，同一天重复的词只计一次', async () => {
  const a = { vocId: 'ID-A', spelling: 'mock', feedback: 'FORGET' } as const
  const b = { vocId: 'ID-B', spelling: 'mock', feedback: 'VAGUE' } as const
  const c = { vocId: 'ID-C', spelling: 'mock-c', feedback: 'VAGUE' } as const
  const history = store([
    snapshot('2026-12-31', { weak: [a, b, { ...b, feedback: 'FORGET' }, c, c] }),
    snapshot('2026-12-29', { weak: [{ ...a, spelling: 'mock-alt' }, b], coverage: 'unknown' }),
    snapshot('2027-01-01', { weak: [{ ...a, feedback: 'VAGUE' }] }),
  ])

  const result = await recurringWords(history, { days: 4 }, now)
  expect(result).toMatchObject({
    missingDates: ['2026-12-30'],
    weakCountsAreLowerBounds: true,
    matchedCount: 2,
    words: [
      { vocId: 'ID-A', spelling: 'mock', days: 3, forgetDays: 2, vagueDays: 1 },
      { vocId: 'ID-B', spelling: 'mock', days: 2, forgetDays: 0, vagueDays: 2 },
    ],
  })
  const limited = await recurringWords(history, { days: 4, limit: 1, minDays: 1 }, now)
  expect(limited.matchedCount).toBe(3)
  expect(limited.words).toEqual(result.words.slice(0, 1))
  expect(
    recurringOutput.safeParse({ ...result, coverage: { ...result.coverage, extra: true } }).success,
  ).toBe(false)
})

test('读取历史失败时沿用错误', async () => {
  const error = new Error('读取失败')
  const failing = store([], () => {
    throw error
  })
  await expect(studyHistory(failing, {}, now)).rejects.toBe(error)
  await expect(recurringWords(failing, {}, now)).rejects.toBe(error)
})
