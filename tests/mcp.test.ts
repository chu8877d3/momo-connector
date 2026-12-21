import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import worker from '../src/worker.ts'

const endpoint = 'https://example.invalid/mcp'
const owner = {
  'oai-authenticated-user-id': 'synthetic',
  'oai-authenticated-user-email': 'Owner@example.invalid',
}
const settings = {
  MOMO_OWNER_DIGEST: createHash('sha256').update('owner@example.invalid').digest('hex'),
  MAIMEMO_API_TOKEN: 'test-only',
}
const progress = 'get_today_progress'
const words = 'get_today_words'

test('拒绝匿名、非本人、缺少身份或配置的调用', async () => {
  for (const [headers, env] of [
    [{}, settings],
    [owner, {}],
    [{ ...owner, 'oai-authenticated-user-email': 'someone@example.invalid' }, settings],
    [{ 'oai-authenticated-user-email': 'owner@example.invalid' }, settings],
  ] as const) {
    const request = new Request(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: progress, arguments: {} },
      }),
    })
    const denied = await worker.fetch(request, env)
    expect(denied.status).toBe(403)
    expect(await denied.text()).toBe('')
  }
  expect((await worker.fetch(new Request(endpoint), settings)).status).toBe(405)
  expect(
    (await worker.fetch(new Request('https://example.invalid/phase-one'), settings)).status,
  ).toBe(404)
})

test('私有入口公布九个只读工具，输入校验和错误处理不会重复请求', async () => {
  const client = new Client(
    { name: 'test', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  )
  const original = globalThis.fetch
  let calls = 0
  let validToken = true
  let failure = false
  globalThis.fetch = Object.assign(async (url: RequestInfo | URL, init?: RequestInit) => {
    calls++
    validToken &&= new Headers(init?.headers).get('authorization') === 'Bearer test-only'
    if (failure)
      return new Response('private-message', { status: 429, headers: { 'retry-after': '12' } })
    if (String(url).endsWith('notes?voc_id=001'))
      return Response.json({ data: { notes: [{ note: '笔记' }] } })
    if (String(url).endsWith('notepads?limit=10&offset=0'))
      return Response.json({ data: { notepads: [{ id: 'a', title: '练习' }] } })
    if (String(url).endsWith('notepads/a'))
      return Response.json({
        data: { notepad: { id: 'a', title: '练习', list: [{ type: 'WORD', word: 'walk' }] } },
      })
    if (String(url).endsWith('query_study_records')) {
      const query = JSON.parse(String(init?.body))
      const data = query.as_count
        ? { count: query.next_study_date ? 0 : 1 }
        : {
            records: [
              {
                voc_id: '001',
                voc_spelling: 'walk',
                add_date: '2025-12-31T16:00:00Z',
                study_count: 3,
                tags: ['STICKING'],
              },
            ],
          }
      return Response.json({ success: true, data })
    }
    const data = String(url).endsWith('get_study_progress')
      ? { progress: { finished: 2, total: 3, study_time: 5000 } }
      : {
          today_items: [
            {
              voc_id: '001',
              voc_spelling: 'walk',
              is_finished: true,
              is_new: false,
              first_response: 'VAGUE',
            },
          ],
        }
    return Response.json({ success: true, data })
  }, original)
  let signedIn = false
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    fetch: async (url, init) => {
      const req = new Request(url, init)
      if (signedIn) for (const [key, value] of Object.entries(owner)) req.headers.set(key, value)
      const response = await worker.fetch(req, settings)
      expect(response.headers.get('cache-control')).toContain('no-store')
      return response
    },
  })
  try {
    await client.connect(transport)
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual([
      'get_notepad_words',
      'get_practice_candidates',
      'get_review_forecast',
      'get_study_overview',
      progress,
      words,
      'get_word_learning_state',
      'get_word_materials',
      'list_notepads',
      'search_study_records',
    ])
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true)
      expect(tool.inputSchema.additionalProperties).toBe(false)
      expect(tool.outputSchema).toBeDefined()
    }
    signedIn = true
    for (const args of [
      { other: true },
      { limit: 101 },
      { limit: 0 },
      { firstResponse: [] },
      { firstResponse: ['VAGUE', 'VAGUE'] },
      { finished: false, firstResponse: ['VAGUE'] },
    ]) {
      const out = await client.callTool({ name: words, arguments: args })
      expect(out.isError).toBe(true)
    }
    expect((await client.callTool({ name: progress, arguments: { url: endpoint } })).isError).toBe(
      true,
    )
    for (const [name, args] of [
      ['get_word_learning_state', {}],
      ['search_study_records', { minStudyCount: 3, maxStudyCount: 2 }],
      ['get_review_forecast', { days: 31 }],
      ['get_study_overview', { token: 'other' }],
    ] as const)
      expect((await client.callTool({ name, arguments: args })).isError).toBe(true)
    expect(calls).toBe(0)
    const p = await client.callTool({ name: progress })
    expect(p.structuredContent).toMatchObject({ finished: 2, remaining: 1, studyTimeMs: 5000 })
    const w = await client.callTool({ name: words, arguments: { firstResponse: ['VAGUE'] } })
    expect(w.structuredContent).toMatchObject({
      matchedCount: 1,
      truncated: false,
      coverage: 'unknown',
    })
    expect(w.content).toEqual([{ type: 'text', text: JSON.stringify(w.structuredContent) }])
    const state = await client.callTool({
      name: 'get_word_learning_state',
      arguments: { spellings: ['walk'] },
    })
    expect(state.structuredContent).toMatchObject({
      unmatched: [],
      records: [{ vocId: '001', addDate: '2026-01-01' }],
    })
    const search = await client.callTool({
      name: 'search_study_records',
      arguments: { tag: 'STICKING' },
    })
    expect(search.structuredContent).toMatchObject({ coverage: 'complete', matchedCount: 1 })
    const overview = await client.callTool({ name: 'get_study_overview' })
    expect(overview.structuredContent).toMatchObject({
      plannedCount: 1,
      stickingCount: 1,
      today: { remaining: 1 },
    })
    const forecast = await client.callTool({ name: 'get_review_forecast' })
    expect(forecast.structuredContent).toMatchObject({ total: 0, peakDates: [] })
    const materials = await client.callTool({
      name: 'get_word_materials',
      arguments: { vocId: '001', sections: ['notes'] },
    })
    expect(materials.structuredContent).toMatchObject({
      materialSource: 'personal',
      notes: { items: ['笔记'] },
      phrases: null,
    })
    expect((await client.callTool({ name: 'list_notepads' })).structuredContent).toMatchObject({
      notepads: [{ id: 'a', title: '练习' }],
    })
    expect(
      (await client.callTool({ name: 'get_notepad_words', arguments: { notepadId: 'a' } }))
        .structuredContent,
    ).toMatchObject({ words: [{ word: 'walk' }] })
    failure = true
    const err = await client.callTool({ name: progress })
    expect(err.isError).toBe(true)
    expect(err.structuredContent).toBeUndefined()
    expect(JSON.stringify(err)).not.toMatch(/test-only|private-message/)
    const first = err.content[0]
    if (first?.type !== 'text') throw new Error('没有返回错误说明')
    expect(JSON.parse(first.text)).toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: 12 })
    expect(calls).toBe(13)
    expect(validToken).toBe(true)
  } finally {
    globalThis.fetch = original
    await client.close()
  }
})
test('本地 stdio 能列出工具，缺少凭证时不提供模拟结果', async () => {
  const client = new Client({ name: 'test', version: '1.0.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--no-env-file', 'src/stdio.ts'],
    env: { MAIMEMO_API_TOKEN: '' },
  })
  try {
    await client.connect(transport)
    expect((await client.listTools()).tools).toHaveLength(10)
    const history = await client.callTool({
      name: 'get_practice_candidates',
      arguments: { sources: ['recurring'] },
    })
    expect(JSON.stringify(history.content)).toContain('HISTORY_UNAVAILABLE')
    const result = await client.callTool({ name: progress })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('NOT_CONFIGURED')
  } finally {
    await client.close()
  }
})
