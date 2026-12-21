import { expect, test } from 'bun:test'
import { StudyError } from '../src/contracts.ts'
import type { HistoryStore, Snapshot } from '../src/history.ts'
import { isScheduleTime, startScheduler } from '../src/scheduler.ts'

function fixture(initial = '2026-12-31T15:29:59Z') {
  let current = new Date(initial)
  let task: { run: () => Promise<void>; delay: number } | undefined
  const logs: string[] = []
  const reads: string[] = []
  const rows: Snapshot[] = []
  const store: HistoryStore = {
    async range(from, to) {
      reads.push(from)
      return rows.filter((row) => row.date >= from && row.date <= to)
    },
    async save(row) {
      rows.push(row)
    },
    async clear() {
      throw new Error('意外清除')
    },
  }
  const reader = {
    async progress() {
      return { finished: 1, total: 2, studyTimeMs: 1000, fetchedAt: current.toISOString() }
    },
    async words() {
      return {
        words: [
          {
            vocId: '1',
            spelling: 'example',
            isNew: true,
            finished: true,
            firstResponse: 'VAGUE' as const,
          },
        ],
        coverage: 'complete' as const,
        fetchedAt: current.toISOString(),
      }
    },
    async count() {
      return { count: 1, fetchedAt: current.toISOString() }
    },
    async records(): Promise<never> {
      throw new Error('意外查询')
    },
  }
  function start(time = '23:30') {
    return startScheduler(reader, store, time, (message) => logs.push(message), {
      now: () => current,
      schedule(run, delay) {
        if (task) throw new Error('定时器重复')
        task = { run, delay }
        return () => {
          task = undefined
        }
      },
    })
  }
  function advance(instant: string) {
    current = new Date(instant)
  }
  function trigger(instant: string) {
    advance(instant)
    if (!task) throw new Error('定时器不存在')
    const { run } = task
    task = undefined
    return run()
  }
  return { start, advance, trigger, logs, reads, rows, store, reader, delay: () => task?.delay }
}

test('北京时间只接受两位小时和分钟', () => {
  for (const time of ['00:00', '23:59', '09:30']) expect(isScheduleTime(time)).toBe(true)
  for (const time of ['', '9:30', '24:00', '23:60', '23:30:00', ' 09:00']) {
    expect(isScheduleTime(time)).toBe(false)
    expect(() => fixture().start(time)).toThrow(StudyError)
  }
})

test('按北京时间采集并回读，同一天只执行一次，下一天仍能运行', async () => {
  const f = fixture()
  const stop = f.start()
  expect(f.delay()).toBe(1000)
  await f.trigger('2026-12-31T15:29:59.500Z')
  expect(f.reads).toEqual([])
  expect(f.delay()).toBe(500)
  await f.trigger('2026-12-31T15:30:00Z')
  expect(f.reads).toEqual(['2026-12-31', '2026-12-31'])
  await f.trigger('2026-12-31T15:59:00Z')
  expect(f.rows).toHaveLength(1)
  await f.trigger('2027-01-01T15:30:00Z')
  expect(f.rows.map((row) => row.date)).toEqual(['2026-12-31', '2027-01-01'])
  expect(f.logs).toEqual(['今日学习快照已保存。', '今日学习快照已保存。'])
  await stop()
  expect(f.delay()).toBeUndefined()
})

test('重启后只补今天缺的快照，计划前手动保存过的也会更新', async () => {
  const f = fixture('2026-12-31T15:35:00Z')
  const stop = f.start()
  expect(f.delay()).toBe(0)
  await f.trigger('2026-12-31T15:35:00Z')
  await stop()
  const again = f.start()
  await f.trigger('2026-12-31T15:40:00Z')
  await again()
  expect(f.rows).toHaveLength(1)
  const later = f.start('23:45')
  await f.trigger('2026-12-31T15:45:00Z')
  await later()
  expect(f.rows).toHaveLength(2)
  const atTime = f.start('23:45')
  await f.trigger('2026-12-31T15:46:00Z')
  await atTime()
  expect(f.rows).toHaveLength(2)
})

test('休眠跨年后跳过昨天，启动检查跨日也不写入', async () => {
  const f = fixture()
  const stop = f.start()
  await f.trigger('2026-12-31T16:01:00Z')
  expect(f.reads).toEqual([])
  f.store.range = async () => {
    f.advance('2027-01-01T16:00:00Z')
    return []
  }
  await f.trigger('2027-01-01T15:59:59Z')
  expect(f.logs).toEqual(['定时采集失败（CAPTURE_CHANGED）'])
  expect(f.rows).toEqual([])
  await stop()
})

test('北京时间零点就是新一天的计划时间', async () => {
  const f = fixture('2026-12-31T16:00:00Z')
  const stop = f.start('00:00')
  expect(f.delay()).toBe(0)
  await f.trigger('2026-12-31T16:00:00Z')
  expect(f.rows[0]?.date).toBe('2027-01-01')
  await stop()
})

test('采集失败不反复请求，不输出异常正文和词条，下次计划仍然生效', async () => {
  const f = fixture()
  const stop = f.start()
  const progress = f.reader.progress
  f.reader.progress = async () => {
    throw new Error('private')
  }
  await f.trigger('2026-12-31T15:30:00Z')
  expect(f.delay()).toBeGreaterThan(0)
  await f.trigger('2026-12-31T15:35:00Z')
  f.reader.progress = async () => {
    throw new StudyError('UPSTREAM_AUTH')
  }
  await f.trigger('2027-01-01T15:30:00Z')
  f.reader.progress = progress
  await f.trigger('2027-01-02T15:30:00Z')
  expect(f.logs).toEqual([
    '定时采集失败（INTERNAL_ERROR）',
    '定时采集失败（UPSTREAM_AUTH）',
    '今日学习快照已保存。',
  ])
  expect(f.rows.map((r) => r.date)).toEqual(['2027-01-02'])
  await stop()
})

test('回读缺失或旧快照时报告存储错误', async () => {
  for (const missing of [true, false]) {
    const f = fixture()
    f.store.save = async (row) => {
      if (!missing) f.rows.push({ ...row, capturedAt: '2026-12-31T15:29:59Z' })
    }
    const stop = f.start()
    await f.trigger('2026-12-31T15:30:00Z')
    expect(f.logs).toEqual(['定时采集失败（HISTORY_UNAVAILABLE）'])
    await stop()
  }
})

test('采集期间不会并发，停止时等回读完成再关闭', async () => {
  const f = fixture()
  const pending = Promise.withResolvers<void>()
  const save = f.store.save
  f.store.save = async (row) => {
    await pending.promise
    await save(row)
  }
  const stop = f.start()
  const task = f.trigger('2026-12-31T15:30:00Z')
  expect(f.delay()).toBeUndefined()
  let stopped = false
  const closing = stop().then(() => {
    stopped = true
  })
  await Promise.resolve()
  expect(stopped).toBe(false)
  pending.resolve()
  await Promise.all([task, closing])
  expect(stopped).toBe(true)
  expect(f.reads).toHaveLength(2)
  expect(f.delay()).toBeUndefined()
  await stop()
})
