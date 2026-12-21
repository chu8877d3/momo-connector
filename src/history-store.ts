import { prunePreviews } from './collection.ts'
import { StudyError } from './contracts.ts'
import { beijingDate } from './dates.ts'
import { type HistoryStore, snapshotSchema } from './history.ts'

interface Statement {
  bind(...values: string[]): Statement
  all(): Promise<{ results: unknown[] }>
  run(): Promise<unknown>
}
export interface Database {
  prepare(sql: string): Statement
  batch(statements: Statement[]): Promise<unknown[]>
}

async function access<T>(fn: () => Promise<T>) {
  try {
    return await fn()
  } catch {
    throw new StudyError('HISTORY_UNAVAILABLE')
  }
}

export function historyStore(db: Database, now = () => new Date()): HistoryStore {
  const prune = () =>
    db.prepare('DELETE FROM daily_snapshots WHERE day < ?').bind(beijingDate(now(), -89))
  return {
    async prune() {
      // 旧站点尚未建预览表时，仍要按时采集历史。
      await prunePreviews(db, now()).catch(() => {})
      await access(() => prune().run())
    },
    async range(from, to) {
      return access(async () => {
        const cutoff = beijingDate(now(), -89)
        const { results } = await db
          .prepare(
            'SELECT day, payload FROM daily_snapshots WHERE day BETWEEN MAX(?, ?) AND ? ORDER BY day',
          )
          .bind(from, cutoff, to)
          .all()
        return results.map((value) => {
          const { day, payload } = value as { day: string; payload: string }
          const row = snapshotSchema.parse(JSON.parse(payload))
          if (row.date !== day) throw new Error()
          return row
        })
      })
    },
    async save(snapshot) {
      const row = snapshotSchema.parse(snapshot)
      if (row.date !== beijingDate(now())) throw new StudyError('CAPTURE_CHANGED')
      await access(async () => {
        const insert = db
          .prepare(`INSERT INTO daily_snapshots (day,captured_at,payload) VALUES (?,?,?)
          ON CONFLICT(day) DO UPDATE SET captured_at=excluded.captured_at,payload=excluded.payload
          WHERE excluded.captured_at>=daily_snapshots.captured_at`)
          .bind(row.date, row.capturedAt, JSON.stringify(row))
        await db.batch([prune(), insert])
      })
    },
    async clear() {
      await access(() => db.prepare('DELETE FROM daily_snapshots').run())
    },
  }
}
