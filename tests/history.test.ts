import { Database as SQLite } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { StudyError, type Word } from '../src/contracts.ts'
import { captureSnapshot, type Snapshot } from '../src/history.ts'
import { type Database, historyStore } from '../src/history-store.ts'
import worker from '../src/worker.ts'

function database() {
  const sql = new SQLite(':memory:')
  sql.exec(readFileSync(new URL('../drizzle/0000_daily_snapshots.sql', import.meta.url), 'utf8'))
  const db: Database = {
    prepare(query) {
      let values: string[] = []
      return {
        bind(...args) {
          values = args
          return this
        },
        async run() {
          return sql.query(query).run(...values)
        },
        async all() {
          return { results: sql.query(query).all(...values) }
        },
      }
    },
    batch(statements) {
      return Promise.all(statements.map((s) => s.run()))
    },
  }
  return { db, sql }
}
const clock = () => new Date('2026-04-01T15:30:00Z')
const fetchedAt = clock().toISOString()
const words: Word[] = [
  { vocId: '1', spelling: 'book', firstResponse: 'FORGET', finished: true, isNew: false },
  { vocId: '2', spelling: 'walk', firstResponse: 'VAGUE', finished: true, isNew: true },
  { vocId: '3', spelling: 'hidden', firstResponse: 'FAMILIAR', finished: true, isNew: false },
  { vocId: '4', spelling: 'hidden', firstResponse: 'FORGET', finished: false, isNew: false },
]
const reader = {
  progress: async () => ({ finished: 3, total: 4, studyTimeMs: 111, fetchedAt }),
  words: async () => ({ words, coverage: 'unknown' as const, fetchedAt }),
  count: async () => ({ count: 5, fetchedAt }),
}
test('仅保存已完成词的首次忘记和模糊，重复采集按时间保留当天一份', async () => {
  const { db, sql } = database()
  const store = historyStore(db, clock)
  const receipt = await captureSnapshot(
    {
      ...reader,
      count: async (q) => {
        expect(q).toEqual({ nextStudyFrom: '2026-04-02', nextStudyTo: '2026-04-02' })
        return reader.count()
      },
    },
    store,
    {},
    clock,
  )
  expect(receipt).toEqual({ date: '2026-04-01', capturedAt: fetchedAt })
  await captureSnapshot(
    { ...reader, progress: async () => ({ ...(await reader.progress()), studyTimeMs: 222 }) },
    store,
    {},
    () => new Date('2026-04-01T15:35:00Z'),
  )
  await captureSnapshot(reader, store, {}, clock)
  const rows = await store.range('2026-01-01', '2026-04-01')
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({
    studyTimeMs: 222,
    reviewed: 2,
    tomorrowCount: 5,
    weak: [
      { vocId: '1', feedback: 'FORGET' },
      { vocId: '2', feedback: 'VAGUE' },
    ],
  })
  expect(JSON.stringify(rows)).not.toContain('hidden')
  sql.close()
})

test('历史页只标注开始记录之后的空缺，今天可重采，历史词不进入页面', async () => {
  const { db, sql } = database()
  const store = historyStore(db)
  const older = new Date(Date.now() - 2 * 86400000)
  await captureSnapshot(
    reader,
    historyStore(db, () => older),
    {},
    () => older,
  )
  const page = async () =>
    (
      await worker.fetch(new Request(`${origin}/history`, { headers: owner }), {
        DB: db,
        MOMO_OWNER_DIGEST: digest,
      })
    ).text()
  const html = await page()
  expect(html).toContain('过去的日期无法补采')
  expect(html).toContain('今天还没有快照')
  expect(html).not.toContain('book')
  await captureSnapshot(reader, store, {})
  expect(await page()).toContain('今天已保存')
  sql.close()
})
test('保留 90 个北京时间自然日，授权失效时照常清理，失败不覆盖原值', async () => {
  const { db, sql } = database()
  const store = historyStore(db, clock)
  await captureSnapshot(reader, store, {}, clock)
  for (const day of ['2026-01-01', '2026-01-02']) {
    const base = (await store.range('2026-04-01', '2026-04-01'))[0] as Snapshot
    const row = { ...base, date: day, capturedAt: `${day}T01:00:00Z` }
    sql
      .query('INSERT INTO daily_snapshots VALUES (?,?,?)')
      .run(day, row.capturedAt, JSON.stringify(row))
  }
  await expect(
    captureSnapshot(
      {
        ...reader,
        progress: async () => {
          throw new StudyError('UPSTREAM_AUTH')
        },
      },
      store,
      {},
      clock,
    ),
  ).rejects.toMatchObject({ code: 'UPSTREAM_AUTH' })
  expect(sql.query('SELECT day FROM daily_snapshots ORDER BY day').all()).toEqual([
    { day: '2026-01-02' },
    { day: '2026-04-01' },
  ])
  let reads = 0
  await expect(
    captureSnapshot(reader, store, {}, () =>
      reads++ ? new Date('2026-04-01T16:00:00Z') : clock(),
    ),
  ).rejects.toMatchObject({ code: 'CAPTURE_CHANGED' })
  await expect(
    captureSnapshot(
      { ...reader, words: async () => ({ words: [], fetchedAt, coverage: 'unknown' }) },
      store,
      {},
      clock,
    ),
  ).rejects.toMatchObject({ code: 'CAPTURE_CHANGED' })
  expect(await store.range('2026-04-01', '2026-04-01')).toHaveLength(1)
  sql.close()
})
const owner = {
  'oai-authenticated-user-id': 'fake',
  'oai-authenticated-user-email': 'test@example.invalid',
}
const digest = createHash('sha256').update(owner['oai-authenticated-user-email']).digest('hex')
const origin = 'https://example.invalid'
test('导出和清除仅限本人，拒绝跨站或缺少明确确认的删除请求', async () => {
  const { db, sql } = database()
  const env = { DB: db, MOMO_OWNER_DIGEST: digest }
  const call = (path: string, init?: RequestInit) =>
    worker.fetch(new Request(origin + path, init), env)
  await captureSnapshot(reader, historyStore(db), {})
  for (const path of ['/history', '/history/export', '/history/capture', '/history/delete']) {
    expect((await call(path)).status).toBe(403)
    expect(
      (
        await call(path, {
          headers: { ...owner, 'oai-authenticated-user-email': 'other@example.invalid' },
        })
      ).status,
    ).toBe(403)
  }
  const page = await call('/history', { headers: owner })
  expect(page.status).toBe(200)
  expect(await page.text()).not.toContain('book')
  const download = await call('/history/export', { headers: owner })
  expect(download.headers.get('cache-control')).toContain('no-store')
  expect(download.headers.get('content-disposition')).toContain('attachment')
  expect((await download.json()).snapshots).toHaveLength(1)
  const headers = {
    ...owner,
    origin,
    'x-momo-action': 'delete',
    'content-type': 'application/json',
  }
  const req = { method: 'POST', body: JSON.stringify({ confirm: 'delete' }), headers }
  expect(
    (
      await call('/history/delete', {
        ...req,
        headers: { ...headers, origin: 'https://other.invalid' },
      })
    ).status,
  ).toBe(403)
  expect((await call('/history/delete', { ...req, body: '{}' })).status).toBe(400)
  expect(sql.query('SELECT day FROM daily_snapshots').all()).toHaveLength(1)
  expect((await call('/history/delete', req)).status).toBe(200)
  expect(sql.query('SELECT day FROM daily_snapshots').all()).toHaveLength(0)
  sql.close()
})
test('私有站点通过 MCP 保存并读回快照，删除操作不进入工具清单', async () => {
  const { db, sql } = database()
  const env = { DB: db, MOMO_OWNER_DIGEST: digest, MAIMEMO_API_TOKEN: 'fake' }
  const original = globalThis.fetch
  const client = new Client(
    { name: 'test', version: '1' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  )
  const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
    fetch: async (url, init) => {
      const req = new Request(url, init)
      for (const [key, value] of Object.entries(owner)) req.headers.set(key, value)
      return worker.fetch(req, env)
    },
  })
  let calls = 0
  globalThis.fetch = Object.assign(async (url: RequestInfo | URL) => {
    calls++
    const data = String(url).endsWith('get_study_progress')
      ? { progress: { finished: 1, total: 2, study_time: 123 } }
      : String(url).endsWith('get_today_items')
        ? {
            today_items: [
              {
                voc_id: '1',
                voc_spelling: 'book',
                is_finished: true,
                is_new: false,
                first_response: 'VAGUE',
              },
            ],
          }
        : { count: 8 }
    return Response.json({ data })
  }, original)
  try {
    await client.connect(transport)
    const tools = (await client.listTools()).tools
    expect(tools).toHaveLength(14)
    expect(tools.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name)).toEqual([
      'capture_study_snapshot',
    ])
    expect(
      (await client.callTool({ name: 'capture_study_snapshot', arguments: { date: '2025-01-01' } }))
        .isError,
    ).toBe(true)
    expect(calls).toBe(0)
    const receipt = await client.callTool({ name: 'capture_study_snapshot' })
    expect(Object.keys(receipt.structuredContent ?? {}).sort()).toEqual(['capturedAt', 'date'])
    expect((await client.callTool({ name: 'get_study_history' })).structuredContent).toMatchObject({
      capturedDays: 1,
      summary: { vagueCount: 1 },
    })
    expect(
      (await client.callTool({ name: 'get_recurring_weak_words', arguments: { minDays: 1 } }))
        .structuredContent,
    ).toMatchObject({ matchedCount: 1 })
    expect(calls).toBe(3)
    const practice = await client.callTool({
      name: 'get_practice_candidates',
      arguments: { sources: ['recurring', 'today'] },
    })
    expect(practice.structuredContent).toMatchObject({
      words: [{ spelling: 'book', source: 'today', firstResponse: 'VAGUE' }],
    })
    const brief = await client.callTool({ name: 'get_study_brief' })
    expect(brief.structuredContent).toMatchObject({
      today: { finished: 1 },
      history: { recurringCount: null, todaySnapshot: 'same_progress' },
      forecast: null,
      issues: [{ section: 'forecast', code: 'UPSTREAM_SCHEMA' }],
    })
    expect(calls).toBe(7)
  } finally {
    globalThis.fetch = original
    await client.close()
    sql.close()
  }
})
