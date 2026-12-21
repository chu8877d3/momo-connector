import { expect, test } from 'bun:test'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { httpHandler } from '../src/http.ts'
import { ConfigError, dbPath, httpConfig } from '../src/local-config.ts'
import { createMaiMemo } from '../src/maimemo.ts'
import { openSqlite } from '../src/sqlite.ts'

const token = 'a'.repeat(48)
const admin = 'b'.repeat(48)
const authorization = `Bearer ${token}`
const password = `Basic ${Buffer.from(`momo:${admin}`).toString('base64')}`
const api = 'c'.repeat(48)
const env = { MAIMEMO_API_TOKEN: api }

test('默认限定本机，管理页、定时和 stdio 存储按需启用', () => {
  const settings = httpConfig(env, () => token)
  expect(settings).toMatchObject({
    hostname: '127.0.0.1',
    port: 8787,
    origin: 'http://127.0.0.1:8787',
    db: '.local/momo.sqlite',
    usesKeyFile: true,
  })
  expect(settings.time).toBeUndefined()
  expect(settings.admin).toBeUndefined()
  expect(dbPath({}, 'stdio')).toBeUndefined()
  expect(dbPath({ MOMO_DB_PATH: 'off' }, 'http')).toBeUndefined()
  expect(
    httpConfig({
      ...env,
      MOMO_HOST: '0.0.0.0',
      MOMO_PORT: '8888',
      MOMO_HTTP_TOKEN: token,
      MOMO_ADMIN_TOKEN: admin,
      MOMO_CAPTURE_AT: '23:30',
      MOMO_PUBLIC_ORIGIN: 'https://momo.example.org',
    }).origin,
  ).toBe('https://momo.example.org')
  for (const invalid of [
    { MOMO_HOST: '0.0.0.0' },
    { MOMO_HOST: 'example.org' },
    { MOMO_PORT: '65536' },
    { MOMO_PORT: '0' },
    { MOMO_HTTP_TOKEN: api },
    { MOMO_ADMIN_TOKEN: token },
    { MOMO_ADMIN_TOKEN: api },
    { MOMO_HTTP_TOKEN: 'short' },
    { MOMO_PUBLIC_ORIGIN: 'http://example.org', MOMO_HTTP_TOKEN: token },
    { MOMO_PUBLIC_ORIGIN: 'https://example.org' },
    { MOMO_PUBLIC_ORIGIN: 'https://example.org/path', MOMO_HTTP_TOKEN: token },
    { MOMO_DB_PATH: 'off', MOMO_CAPTURE_AT: '12:30' },
    { MOMO_DB_PATH: 'off', MOMO_ADMIN_TOKEN: admin },
    { MOMO_CAPTURE_AT: '25:00' },
    { MAIMEMO_API_TOKEN: '' },
  ])
    expect(() => httpConfig({ ...env, ...invalid }, () => token)).toThrow(ConfigError)
})

test('HTTPS 代理后管理页只接受配置的外部来源，转发头不能代替验证', async () => {
  const db = openSqlite(':memory:')
  const origin = 'https://momo.example.org'
  const handler = httpHandler(createMaiMemo(undefined), db.store, { origin, token, admin })
  const clear = (host: string, from: string) =>
    handler.fetch(
      new Request('http://127.0.0.1:8787/history/delete', {
        method: 'POST',
        headers: {
          host,
          origin: from,
          authorization: password,
          'content-type': 'application/json',
          'x-momo-action': 'delete',
          'x-forwarded-host': 'momo.example.org',
        },
        body: '{"confirm":"delete"}',
      }),
    )
  try {
    expect((await clear('wrong.invalid', origin)).status).toBe(403)
    expect((await clear('momo.example.org', 'http://127.0.0.1:8787')).status).toBe(403)
    expect((await clear('momo.example.org', origin)).status).toBe(200)
  } finally {
    await handler.close()
    db.close()
  }
})

function fixture(enabled = true) {
  let calls = 0
  const reader = createMaiMemo(api, {
    fetch: async (url, init) => {
      calls++
      expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${api}`)
      const data = url.endsWith('get_study_progress')
        ? { progress: { finished: 1, total: 2, study_time: 42 } }
        : url.endsWith('get_today_items')
          ? {
              today_items: [
                {
                  voc_id: '1',
                  voc_spelling: 'river',
                  is_new: true,
                  is_finished: true,
                  first_response: 'VAGUE',
                },
              ],
            }
          : { count: 0 }
      return Response.json({ data })
    },
  })
  const db = enabled ? openSqlite(':memory:') : undefined
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (req) => handler.fetch(req) })
  const origin = `http://127.0.0.1:${server.port}`
  const handler: ReturnType<typeof httpHandler> = httpHandler(reader, db?.store, {
    origin,
    token,
    admin: enabled ? admin : undefined,
  })
  return {
    origin,
    handler,
    calls: () => calls,
    async close() {
      await handler.close()
      await server.stop(true)
      db?.close()
    },
  }
}

test('HTTP 拒绝错误来源、未知主机和站点身份头，客户端密钥不能管理历史', async () => {
  const f = fixture()
  try {
    const send = (path: string, headers: Record<string, string> = {}) =>
      fetch(f.origin + path, { headers })
    expect(await (await send('/healthz')).text()).toBe('ok')
    expect((await send('/mcp')).status).toBe(401)
    expect(
      (
        await send('/mcp', {
          'oai-authenticated-user-id': 'user',
          'oai-authenticated-user-email': 'fake@example.org',
        })
      ).status,
    ).toBe(401)
    expect((await send('/mcp', { authorization: `Bearer ${api}` })).status).toBe(401)
    expect((await send('/mcp', { authorization: password })).status).toBe(401)
    expect((await send('/mcp', { authorization, origin: 'https://other.invalid' })).status).toBe(
      403,
    )
    expect((await send('/mcp', { authorization, origin: 'null' })).status).toBe(403)
    expect(
      (
        await f.handler.fetch(
          new Request(`${f.origin}/mcp`, { headers: { host: 'other.invalid', authorization } }),
        )
      ).status,
    ).toBe(403)
    expect((await send('/mcp', { authorization })).status).toBe(405)
    for (const path of ['/history', '/history/export', '/history/delete'])
      expect((await send(path, { authorization })).status).toBe(401)
    expect((await send('/history', { authorization: password })).status).toBe(200)
    const deletion = await fetch(`${f.origin}/history/delete`, {
      method: 'POST',
      headers: {
        authorization: password,
        'x-momo-action': 'delete',
        'content-type': 'application/json',
      },
      body: '{"confirm":"delete"}',
    })
    expect(deletion.status).toBe(403)
    expect(f.calls()).toBe(0)
  } finally {
    await f.close()
  }
})

test('独立客户端通过网络连接，十项和十四项工具都能工作', async () => {
  for (const enabled of [true, false]) {
    const f = fixture(enabled)
    const client = new Client(
      { name: 'smoke', version: '1' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    )
    const transport = new StreamableHTTPClientTransport(new URL(`${f.origin}/mcp`), {
      requestInit: { headers: { authorization } },
    })
    try {
      await client.connect(transport)
      const list = (await client.listTools()).tools
      expect(list).toHaveLength(enabled ? 14 : 10)
      expect(list.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name)).toEqual(
        enabled ? ['capture_study_snapshot'] : [],
      )
      expect(
        (await client.callTool({ name: 'get_today_progress' })).structuredContent,
      ).toMatchObject({ finished: 1, remaining: 1 })
      if (!enabled) {
        expect((await fetch(`${f.origin}/history`)).status).toBe(404)
        continue
      }
      const result = await client.callTool({ name: 'capture_study_snapshot' })
      expect(result.structuredContent).toMatchObject({ date: expect.any(String) })
      expect((await client.callTool({ name: 'get_study_brief' })).structuredContent).toMatchObject({
        history: { capturedDays: 1, todaySnapshot: 'same_progress' },
        issues: [],
      })
      const output = await fetch(`${f.origin}/history/export`, {
        headers: { authorization: password },
      })
      expect(output.headers.get('cache-control')).toContain('no-store')
      expect((await output.json()).snapshots).toHaveLength(1)
    } finally {
      await client.close()
      await f.close()
    }
  }
})

test('兼容使用 initialize 的无状态 Streamable HTTP 客户端', async () => {
  const f = fixture()
  try {
    const send = async (id: number, method: string, params: unknown) => {
      const res = await fetch(`${f.origin}/mcp`, {
        method: 'POST',
        headers: {
          authorization,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': '2025-11-25',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      })
      expect(res.status).toBe(200)
      const text = await res.text()
      const data = text.split('\n').find((line) => line.startsWith('data:'))
      return JSON.parse(data ? data.slice(5) : text).result
    }
    expect(
      (
        await send(1, 'initialize', {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'test', version: '1' },
        })
      ).protocolVersion,
    ).toBe('2025-11-25')
    expect((await send(2, 'tools/list', {})).tools).toHaveLength(14)
    expect(
      (await send(3, 'tools/call', { name: 'get_today_progress', arguments: {} })).structuredContent
        .finished,
    ).toBe(1)
  } finally {
    await f.close()
  }
})
