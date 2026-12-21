import { expect, test } from 'bun:test'
import { studyBrief } from '../src/brief.ts'
import { StudyError } from '../src/contracts.ts'
import { captureSnapshot, type HistoryStore, type Snapshot } from '../src/history.ts'
import { createMaiMemo } from '../src/maimemo.ts'

const now = () => new Date('2026-03-31T16:05:00Z')
const fetchedAt = now().toISOString()
const today = '2026-04-01'
function row(date: string): Snapshot {
  return {
    date,
    capturedAt: `${date}T00:00:00Z`,
    finished: 2,
    total: 5,
    studyTimeMs: 1000,
    reviewed: 1,
    tomorrowCount: 3,
    coverage: 'unknown',
    weak: [{ vocId: '001', spelling: 'example', feedback: 'FORGET' }],
  }
}
function fixture(rows: Snapshot[] = []) {
  const calls = { range: 0, count: 0, progress: 0, records: 0 }
  const reader = {
    async progress() {
      calls.progress++
      return { finished: 3, total: 5, studyTimeMs: 4000, fetchedAt }
    },
    async words(): Promise<never> {
      throw new Error('不应读取今日词表')
    },
    async records() {
      calls.records++
      return { records: [], fetchedAt }
    },
    async count() {
      calls.count++
      return { count: 0, fetchedAt }
    },
  }
  const store: HistoryStore = {
    async range(from, to) {
      calls.range++
      expect([from, to]).toEqual(['2026-03-26', today])
      return rows
    },
    async save() {
      throw new Error('不能写入')
    },
    async clear() {
      throw new Error('不能删除')
    },
  }
  return { reader, store, calls }
}
test('统筹只查一次历史，实时进度与快照分列，重复遗忘只返回数量', async () => {
  const { reader, store, calls } = fixture([row('2026-03-30'), row(today)])
  const out = await studyBrief(reader, store, {}, now)
  expect(out).toMatchObject({
    date: today,
    today: { finished: 3, syncStatus: 'unknown' },
    issues: [],
    history: {
      capturedDays: 2,
      summary: { finished: 4, studyTimeMs: 2000 },
      recurringCount: 1,
      weakCountsAreLowerBounds: true,
      todaySnapshot: 'different_progress',
    },
    forecast: { from: '2026-04-02', to: '2026-04-08', total: 0 },
  })
  expect(out.history?.missingDates).toHaveLength(5)
  expect(out.history?.daily).toHaveLength(2)
  expect(out.forecast?.daily).toHaveLength(7)
  expect(JSON.stringify(out)).not.toContain('example')
  expect(calls).toEqual({ range: 1, count: 1, records: 0, progress: 1 })
})
test('仅有一天或没有记录时无法推算重复词数，不用空历史代替失败', async () => {
  for (const rows of [[], [row('2026-03-31')]]) {
    const { reader, store } = fixture(rows)
    const out = await studyBrief(reader, store, {}, now)
    expect(out.history?.recurringCount).toBeNull()
    expect(out.history?.todaySnapshot).toBe('missing')
    expect(out.history?.capturedDays).toBe(rows.length)
    expect(out.history?.summary?.finished ?? null).toBe(rows.length ? 2 : null)
  }
})
test('上游限流和历史读取失败时保留安排，只透出安全错误', async () => {
  const { reader, store } = fixture()
  const limited = async (): Promise<never> => {
    throw new StudyError('RATE_LIMITED', 42)
  }
  store.range = async () => {
    throw new Error('private-data')
  }
  const out = await studyBrief({ ...reader, progress: limited }, store, {}, now)
  expect(out.today).toBeNull()
  expect(out.history).toBeNull()
  expect(out.forecast?.total).toBe(0)
  expect(out.issues).toMatchObject([
    { section: 'today', code: 'RATE_LIMITED', retryAfterSeconds: 42 },
    { section: 'history', code: 'INTERNAL_ERROR' },
  ])
  expect(JSON.stringify(out)).not.toContain('private-data')
  await expect(
    studyBrief({ ...reader, progress: limited, count: limited }, store, {}, now),
  ).rejects.toMatchObject({ code: 'RATE_LIMITED' })
})
test('无效输入不访问上游，跨北京时间零点不拼接两天的结果', async () => {
  const { reader, store, calls } = fixture()
  await expect(studyBrief(reader, store, { days: 8 }, now)).rejects.toMatchObject({
    code: 'INVALID_INPUT',
  })
  expect(Object.values(calls)).toEqual([0, 0, 0, 0])
  let start = true
  await expect(
    studyBrief(reader, store, {}, () => {
      if (start) {
        start = false
        return new Date('2026-03-31T15:59:59Z')
      }
      return now()
    }),
  ).rejects.toMatchObject({ code: 'DATE_CHANGED' })
})
function captureFixture(status: number, recover = false) {
  let progress = 0,
    other = 0,
    saved = 0
  const reader = createMaiMemo('mock', {
    now,
    fetch: async (url) => {
      if (url.endsWith('get_study_progress')) {
        progress++
        if (!recover || progress === 1) return new Response(null, { status })
        return Response.json({ data: { progress: { finished: 0, total: 3, study_time: 0 } } })
      }
      other++
      return Response.json({
        data: url.endsWith('get_today_items') ? { today_items: [] } : { count: 0 },
      })
    },
  })
  const store = {
    ...fixture().store,
    async save() {
      saved++
    },
  }
  return {
    capture: () => captureSnapshot(reader, store, {}, now),
    calls: () => ({ progress, other, saved }),
  }
}
test('短暂故障只补试失败的读取，第二次仍失败不保存', async () => {
  const ok = captureFixture(503, true)
  await ok.capture()
  expect(ok.calls()).toEqual({ progress: 2, other: 2, saved: 1 })
  const fail = captureFixture(502)
  await expect(fail.capture()).rejects.toMatchObject({ code: 'UNAVAILABLE' })
  expect(fail.calls()).toEqual({ progress: 2, other: 2, saved: 0 })
})
test('采集遇到重定向、凭证错误、限流或超时不重试', async () => {
  for (const status of [301, 401, 403, 429, 504]) {
    const f = captureFixture(status)
    await expect(f.capture()).rejects.toBeInstanceOf(StudyError)
    expect(f.calls()).toEqual({ progress: 1, other: 2, saved: 0 })
  }
})
