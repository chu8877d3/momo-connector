import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Snapshot } from '../src/history.ts'
import { openSqlite } from '../src/sqlite.ts'

const clock = () => new Date('2026-04-01T15:30:00Z')
const today = '2026-04-01'
const yesterday = '2026-03-31'

function row(date: string, hour = '01'): Snapshot {
  return {
    date,
    capturedAt: `${date}T${hour}:00:00.000Z`,
    finished: 2,
    total: 4,
    reviewed: 1,
    tomorrowCount: 2,
    studyTimeMs: 1500,
    coverage: 'unknown',
    weak: [{ vocId: '1', spelling: 'orange', feedback: 'VAGUE' }],
  }
}
function backup(...snapshots: Snapshot[]) {
  return { version: 1, timeZone: 'Asia/Shanghai', snapshots }
}

async function withFile(run: (path: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'momo-sqlite-'))
  try {
    await run(join(dir, 'records', 'daily.sqlite'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('重启后保留快照，同日采集只保留较新的一份', async () => {
  await withFile(async (path) => {
    const first = openSqlite(path, clock)
    try {
      await first.store.save(row(today, '03'))
      await first.store.save(row(today, '02'))
      if (process.platform !== 'win32') expect(statSync(path).mode & 0o077).toBe(0)
    } finally {
      first.close()
    }
    const second = openSqlite(path, clock)
    try {
      expect(await second.store.range(yesterday, today)).toEqual([row(today, '03')])
      await second.store.clear()
      expect(await second.store.range(yesterday, today)).toEqual([])
    } finally {
      second.close()
    }
  })
})

test('导入时保留未涉及的日期，同日只导入较新的一份，重复导入不改写', async () => {
  const db = openSqlite(':memory:', clock)
  try {
    await db.store.save(row(today, '10'))
    db.importHistory(backup(row('2026-03-29'), row(yesterday)))
    const data = backup(row(yesterday, '03'), row(today), row(yesterday, '02'))
    expect(db.importHistory(data)).toEqual({ imported: 1, skipped: 2 })
    expect(db.importHistory(data)).toEqual({ imported: 0, skipped: 3 })
    expect(await db.store.range('2026-03-29', today)).toEqual([
      row('2026-03-29'),
      row(yesterday, '03'),
      row(today, '10'),
    ])
  } finally {
    db.close()
  }
})

test('只导入最近 90 个北京时间自然日，过期记录跳过，保留首日零点', async () => {
  const db = openSqlite(':memory:', clock)
  try {
    const edge = { ...row('2026-01-02'), capturedAt: '2026-01-01T16:00:00.000Z' }
    expect(db.importHistory(backup(row('2026-01-01'), edge, row(today)))).toEqual({
      imported: 2,
      skipped: 1,
    })
    expect(await db.store.range('2026-01-01', today)).toEqual([edge, row(today)])
  } finally {
    db.close()
  }
})

test('格式错误、未来时间和多余数据一律拒绝，错误不带导入内容', async () => {
  const db = openSqlite(':memory:', clock)
  try {
    const valid = backup(row(yesterday))
    for (const input of [
      { ...valid, version: 2 },
      { ...valid, timeZone: 'UTC' },
      { ...valid, extra: true },
      backup(...Array.from({ length: 91 }, () => row(yesterday))),
      backup(row(yesterday), row('2026-04-02')),
      backup(row(yesterday), { ...row(today), capturedAt: '2026-04-01T15:31:00Z' }),
      backup(row(yesterday), { ...row(today), capturedAt: 'invalid' }),
      backup(row(yesterday), { ...row(today), date: yesterday }),
      backup(row(yesterday), { ...row(today), total: 0 }),
      { ...valid, snapshots: [row(yesterday), { ...row(today), notes: 'private-note' }] },
    ]) {
      expect(() => db.importHistory(input)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      )
    }
    expect(await db.store.range(yesterday, today)).toEqual([])
  } finally {
    db.close()
  }
})

test('写入失败会回滚整批导入，也会回滚保存时对过期记录的清理', async () => {
  await withFile(async (path) => {
    const db = openSqlite(path, clock)
    const raw = new Database(path)
    try {
      raw.run("INSERT INTO daily_snapshots VALUES ('2026-01-01', '', '{}')")
      raw.run(`CREATE TRIGGER fail_today BEFORE INSERT ON daily_snapshots
        WHEN NEW.day = '2026-04-01' BEGIN SELECT RAISE(ABORT, 'private-note'); END`)
      expect(() => db.importHistory(backup(row(yesterday), row(today)))).toThrow(
        expect.objectContaining({ code: 'HISTORY_UNAVAILABLE' }),
      )
      await expect(db.store.save(row(today))).rejects.toMatchObject({ code: 'HISTORY_UNAVAILABLE' })
      expect(raw.query('SELECT day FROM daily_snapshots').all()).toEqual([{ day: '2026-01-01' }])
    } finally {
      raw.close()
      db.close()
    }
  })
})
