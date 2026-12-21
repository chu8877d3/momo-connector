import { publicError, StudyError } from './contracts.ts'
import { beijingDate } from './dates.ts'
import { captureSnapshot, type HistoryStore } from './history.ts'
import type { RecordReader } from './records.ts'
import type { StudyReader } from './study.ts'

interface Clock {
  now: () => Date
  schedule: (run: () => Promise<void>, delayMs: number) => () => void
}

const systemClock: Clock = {
  now: () => new Date(),
  schedule(run, delayMs) {
    const timer = setTimeout(run, delayMs)
    return () => clearTimeout(timer)
  },
}

export function isScheduleTime(time: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(time)
}

export function startScheduler(
  reader: StudyReader & RecordReader,
  store: HistoryStore,
  time: string,
  log: (message: string) => void,
  clock: Clock = systemClock,
) {
  if (!isScheduleTime(time)) throw new StudyError('INVALID_INPUT')
  const dueAt = (day: string) => Date.parse(`${day}T${time}:00+08:00`)
  let stopped = false
  let attempted = ''
  let cancel: (() => void) | undefined
  let running: Promise<void> | undefined

  async function capture(day: string) {
    try {
      const saved = await store.range(day, day)
      if (saved.some((row) => row.date === day && Date.parse(row.capturedAt) >= dueAt(day))) return
      const now = clock.now()
      if (beijingDate(now) !== day || now.getTime() < dueAt(day))
        throw new StudyError('CAPTURE_CHANGED')
      const receipt = await captureSnapshot(reader, store, {}, clock.now)
      const rows = await store.range(day, day)
      if (
        !rows.some(
          (row) => row.date === day && Date.parse(row.capturedAt) >= Date.parse(receipt.capturedAt),
        )
      )
        throw new StudyError('HISTORY_UNAVAILABLE')
      log('今日学习快照已保存。')
    } catch (error) {
      log(`定时采集失败（${publicError(error).code}）`)
    }
  }

  function arm() {
    if (stopped) return
    const now = clock.now()
    const today = beijingDate(now)
    const next = attempted >= today ? beijingDate(now, 1) : today
    // 休眠或校时后重新核对日期，避免把昨天错过的任务记到今天。
    const delay = Math.min(60_000, Math.max(0, dueAt(next) - now.getTime()))
    cancel = clock.schedule(tick, delay)
  }

  async function tick() {
    if (stopped || running) return
    const now = clock.now()
    const day = beijingDate(now)
    if (day > attempted && now.getTime() >= dueAt(day)) {
      attempted = day
      running = capture(day)
      await running
      running = undefined
    }
    arm()
  }

  arm()
  return async function stop() {
    stopped = true
    cancel?.()
    await running
  }
}
