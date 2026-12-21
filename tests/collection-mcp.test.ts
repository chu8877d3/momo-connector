import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { collection, previewOutput } from '../src/collection.ts'
import { httpHandler } from '../src/http.ts'
import { httpConfig } from '../src/local-config.ts'
import { createBookClient, createMaiMemo } from '../src/maimemo.ts'
import { openSqlite } from '../src/sqlite.ts'
import worker from '../src/worker.ts'

const host = 'books.example.invalid'
const origin = `https://${host}`
const token = 'a'.repeat(40),
  admin = 'b'.repeat(40),
  api = 'c'.repeat(40)
const name = 'preview_notepad_words'
const input = { title: '本周阅读', words: ['river', 'River', 'planet'] }
const owner = {
  'oai-authenticated-user-id': 'test',
  'oai-authenticated-user-email': 'owner@example.invalid',
}
const basic = { authorization: `Basic ${Buffer.from(`momo:${admin}`).toString('base64')}` }
const bearer = { authorization: `Bearer ${token}` }

test('独立服务开启生词收集需要管理密钥和数据库', () => {
  for (const env of [{}, { MOMO_ADMIN_TOKEN: admin, MOMO_DB_PATH: 'off' }]) {
    expect(() =>
      httpConfig({ ...env, MOMO_NOTEPAD_WRITES: '1', MAIMEMO_API_TOKEN: api }, () => token),
    ).toThrow()
  }
})

test('stdio 只提供预览，未配置墨墨凭证时不能生成预览', async () => {
  const client = new Client({ name: 'test', version: '1' })
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--no-env-file', 'src/stdio.ts'],
        env: { MOMO_NOTEPAD_WRITES: '1', MOMO_DB_PATH: ':memory:', MAIMEMO_API_TOKEN: '' },
      }),
    )
    const { tools } = await client.listTools()
    expect(tools).toHaveLength(15)
    expect(tools.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name)).toEqual([
      'capture_study_snapshot',
      name,
    ])
    expect(JSON.stringify(await client.callTool({ name, arguments: input }))).toContain(
      'NOT_CONFIGURED',
    )
  } finally {
    await client.close()
  }
})

for (const site of [false, true])
  test(`${site ? '私有站点' : '独立 HTTP'} 的 MCP 只能暂存预览，本人页面复核后只写一次`, async () => {
    const db = openSqlite(':memory:')
    const orig = globalThis.fetch
    let writes = 0
    let book = {}
    globalThis.fetch = Object.assign(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith('notepads?limit=10&offset=0'))
        return Response.json({ data: { notepads: [] } })
      if (init?.method === 'POST') {
        writes++
        const { notepad } = JSON.parse(String(init.body))
        book = {
          ...notepad,
          id: 'sample',
          type: 'NOTEPAD',
          list: [
            { type: 'WORD', word: 'river' },
            { type: 'WORD', word: 'planet' },
          ],
        }
      }
      return Response.json({ data: { notepad: book } })
    }, orig)
    const env = {
      MAIMEMO_API_TOKEN: api,
      MOMO_OWNER_DIGEST: createHash('sha256')
        .update(owner['oai-authenticated-user-email'])
        .digest('hex'),
      DB: db.database,
      MOMO_NOTEPAD_WRITES: '1',
    }
    const reader = createMaiMemo(api)
    const handler = httpHandler(
      reader,
      db.store,
      { origin, token, admin },
      collection(createBookClient(api), reader, db.database, api, origin),
    )
    const send = (req: Request) => (site ? worker.fetch(req, env) : handler.fetch(req))
    const access = site ? owner : basic
    const client = new Client(
      { name: 'test', version: '1' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    )
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
          fetch: (url, init) => {
            const req = new Request(url, init)
            for (const [key, value] of Object.entries({ host, ...(site ? owner : bearer) }))
              req.headers.set(key, value)
            return send(req)
          },
        }),
      )
      const { tools } = await client.listTools()
      expect(tools).toHaveLength(15)
      expect(tools.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name)).toEqual([
        'capture_study_snapshot',
        name,
      ])
      expect(
        (await client.callTool({ name, arguments: { ...input, confirm: true } })).isError,
      ).toBe(true)
      const out = await client.callTool({ name, arguments: input })
      expect(out.structuredContent).toMatchObject({
        add: ['river', 'planet'],
        duplicates: ['River'],
        status: 'pending',
      })
      expect(JSON.stringify(out)).not.toContain(api)
      const { id, confirmUrl } = previewOutput.parse(out.structuredContent)
      expect(confirmUrl).toBe(`${origin}/collect#${id}`)
      for (const path of ['/collect', '/collect/pending', '/collect/confirm', '/collect/cancel']) {
        expect(
          (await send(new Request(origin + path, { headers: { host, ...bearer } }))).status,
        ).toBe(site ? 403 : 401)
      }
      const pending = await send(
        new Request(`${origin}/collect/pending`, { headers: { host, ...access } }),
      )
      expect(pending.headers.get('cache-control')).toContain('no-store')
      expect(await pending.json()).toMatchObject({ previews: [{ id }] })
      const submit = (headers: Record<string, string> = {}, extra = {}) =>
        send(
          new Request(`${origin}/collect/confirm`, {
            method: 'POST',
            headers: {
              host,
              ...access,
              origin,
              'content-type': 'application/json',
              'x-momo-action': 'confirm',
              ...headers,
            },
            body: JSON.stringify({ id, confirm: 'confirm', ...extra }),
          }),
        )
      expect((await submit({ origin: 'https://other.invalid' })).status).toBe(403)
      expect((await submit({ 'x-momo-action': 'cancel' })).status).toBe(403)
      expect((await submit({}, { words: ['changed'] })).status).toBe(400)
      expect(writes).toBe(0)
      expect(await (await submit()).json()).toEqual({ status: 'saved', notepadId: 'sample' })
      expect((await submit()).status).toBe(409)
      expect(writes).toBe(1)
    } finally {
      globalThis.fetch = orig
      await client.close()
      await handler.close()
      db.close()
    }
  })
