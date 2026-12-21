import { Database as SQLite } from 'bun:sqlite'
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { z } from 'zod'
import { StudyError } from './contracts.ts'
import { beijingDate } from './dates.ts'
import { type Snapshot, snapshotSchema } from './history.ts'
import { type Database, historyStore } from './history-store.ts'

const archive = z.strictObject({
  version: z.literal(1),
  timeZone: z.literal('Asia/Shanghai'),
  snapshots: z.array(snapshotSchema).max(90),
})

function validate(input: unknown, now: Date) {
  try {
    const { snapshots } = archive.parse(input)
    const oldest = beijingDate(now, -89)
    const latest = new Map<string, Snapshot>()
    for (const row of snapshots) {
      const time = new Date(row.capturedAt)
      if (time > now) throw new StudyError('INVALID_INPUT')
      if (row.date < oldest) continue
      // 统一成毫秒精度，避免同一秒内的时间字符串排序出错。
      row.capturedAt = time.toISOString()
      const previous = latest.get(row.date)
      if (!previous || previous.capturedAt < row.capturedAt) latest.set(row.date, row)
    }
    return { latest, total: snapshots.length }
  } catch {
    throw new StudyError('INVALID_INPUT')
  }
}

function adapter(sql: SQLite): Database {
  function prepare(query: string) {
    const statement = sql.query(query)
    let values: string[] = []
    return {
      bind(...params: string[]) {
        values = params
        return this
      },
      async all() {
        return { results: statement.all(...values) }
      },
      execute() {
        return statement.run(...values)
      },
      async run() {
        return this.execute()
      },
    }
  }
  // Bun 的事务回调需要同步抛错才能回滚，不能在里面等待 Promise。
  const batch = sql.transaction((statements: ReturnType<typeof prepare>[]) =>
    statements.map((s) => s.execute()),
  )
  return {
    prepare,
    async batch(statements: ReturnType<typeof prepare>[]) {
      return batch.immediate(statements)
    },
  }
}

function connect(filename: string) {
  if (!filename.trim()) throw new StudyError('HISTORY_UNAVAILABLE')
  const path = filename === ':memory:' ? filename : resolve(filename)
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    closeSync(openSync(path, 'a', 0o600))
  }
  return new SQLite(path)
}

export function openSqlite(filename: string, now = () => new Date()) {
  let sql: SQLite | undefined
  try {
    const db = connect(filename)
    sql = db
    db.run('PRAGMA busy_timeout = 5000')
    db.transaction(() => {
      db.exec(
        readFileSync(new URL('../drizzle/0001_notepad_previews.sql', import.meta.url), 'utf8'),
      )
      const exists = db
        .query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='daily_snapshots'")
        .get()
      if (!exists)
        db.exec(
          readFileSync(new URL('../drizzle/0000_daily_snapshots.sql', import.meta.url), 'utf8'),
        )
    }).immediate()
    const insert = db.query(`INSERT INTO daily_snapshots(day,captured_at,payload) VALUES(?,?,?)
      ON CONFLICT(day) DO UPDATE SET captured_at=excluded.captured_at,payload=excluded.payload
      WHERE excluded.captured_at>daily_snapshots.captured_at`)
    const merge = db.transaction((latest: Map<string, Snapshot>) => {
      let imported = 0
      for (const row of latest.values()) {
        imported += insert.run(row.date, row.capturedAt, JSON.stringify(row)).changes
      }
      return imported
    })
    return {
      database: adapter(db),
      store: historyStore(adapter(db), now),
      close: () => db.close(),
      importHistory(input: unknown) {
        const { latest, total } = validate(input, now())
        try {
          const imported = merge.immediate(latest)
          return { imported, skipped: total - imported }
        } catch {
          throw new StudyError('HISTORY_UNAVAILABLE')
        }
      },
    }
  } catch {
    sql?.close()
    throw new StudyError('HISTORY_UNAVAILABLE')
  }
}
