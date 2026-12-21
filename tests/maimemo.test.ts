import { expect, test } from 'bun:test'
import { StudyError } from '../src/contracts.ts'
import { createMaiMemo } from '../src/maimemo.ts'

const fetchedAt = '2026-01-10T08:15:00.000Z'
const now = () => new Date(fetchedAt)
const sampleToken = 'synthetic-test-token'
const sampleProgress = { finished: 12, total: 20, study_time: 180000 }
const sampleWord = {
  voc_id: '00101',
  voc_spelling: 'harbor',
  is_new: false,
  is_finished: true,
}

function withResponse(body: unknown) {
  return createMaiMemo(sampleToken, { now, fetch: async () => Response.json(body) })
}

test('两项查询使用固定的 POST 地址、请求体和授权头', async () => {
  const requests: { url: string; init: RequestInit }[] = []
  const reader = createMaiMemo(sampleToken, {
    now,
    fetch: async (url, init) => {
      requests.push({ url, init })
      return Response.json({
        success: true,
        data: { progress: sampleProgress, today_items: [] },
      })
    },
  })

  expect(await reader.progress()).toEqual({
    finished: 12,
    total: 20,
    studyTimeMs: 180000,
    fetchedAt,
  })
  expect(await reader.words()).toEqual({ words: [], coverage: 'unknown', fetchedAt })
  expect(requests.map(({ url, init }) => [url, init.body])).toEqual([
    ['https://open.maimemo.com/open/api/v1/memo/study/get_study_progress', '{}'],
    ['https://open.maimemo.com/open/api/v1/memo/study/get_today_items', '{"limit":1000}'],
  ])
  for (const { init } of requests) {
    expect(init.method).toBe('POST')
    expect(init.redirect).toBe('manual')
    const headers = new Headers(init.headers)
    expect(headers.get('authorization')).toBe(`Bearer ${sampleToken}`)
    expect(headers.get('content-type')).toBe('application/json')
  }
})

test.each([
  [0, 0],
  [0, 20],
  [20, 20],
])('保留有效的进度计数 %i/%i', async (finished, total) => {
  const reader = withResponse({ data: { progress: { finished, total, study_time: 0 } } })
  expect(await reader.progress()).toEqual({ finished, total, studyTimeMs: 0, fetchedAt })
})

test.each([
  ['缺少总数', { finished: 2, study_time: 0 }],
  ['缺少耗时', { finished: 2, total: 3 }],
  ['完成数大于总数', { ...sampleProgress, finished: 21 }],
  ['完成数为负数', { ...sampleProgress, finished: -1 }],
  ['总数为小数', { ...sampleProgress, total: 20.5 }],
  ['总数为字符串', { ...sampleProgress, total: '20' }],
  ['耗时超出安全整数范围', { ...sampleProgress, study_time: Number.MAX_SAFE_INTEGER + 1 }],
])('进度字段错误时整次报错（%s）', async (_, progress) => {
  await expect(withResponse({ data: { progress } }).progress()).rejects.toMatchObject({
    code: 'UPSTREAM_SCHEMA',
  })
})

test('词项保留字符串 ID 和已知反馈，缺失或未知反馈归为空值', async () => {
  const result = await withResponse({
    data: {
      today_items: [
        { ...sampleWord, first_response: 'FORGET', extra: 1 },
        { ...sampleWord, voc_id: '00102', first_response: 'CANCEL_WELL_FAMILIAR' },
        { ...sampleWord, voc_id: '00103' },
        { ...sampleWord, voc_id: '00104', first_response: 'FUTURE_VALUE' },
        { ...sampleWord, voc_id: '00105', first_response: 'STUDY_RESPONSE_UNSPECIFIED' },
        { ...sampleWord, voc_id: '00106', first_response: { value: 'FORGET' } },
      ],
    },
  }).words()

  expect(result.words).toEqual([
    { vocId: '00101', spelling: 'harbor', isNew: false, finished: true, firstResponse: 'FORGET' },
    {
      vocId: '00102',
      spelling: 'harbor',
      isNew: false,
      finished: true,
      firstResponse: 'CANCEL_WELL_FAMILIAR',
    },
    { vocId: '00103', spelling: 'harbor', isNew: false, finished: true, firstResponse: null },
    { vocId: '00104', spelling: 'harbor', isNew: false, finished: true, firstResponse: null },
    { vocId: '00105', spelling: 'harbor', isNew: false, finished: true, firstResponse: null },
    { vocId: '00106', spelling: 'harbor', isNew: false, finished: true, firstResponse: null },
  ])
  expect(result.coverage).toBe('unknown')
})

test('取到请求上限时，词表完整性仍为未知', async () => {
  const today_items = Array.from({ length: 1000 }, (_, index) => ({
    ...sampleWord,
    voc_id: String(index),
  }))
  const result = await withResponse({ data: { today_items } }).words()
  expect(result.words).toHaveLength(1000)
  expect(result.coverage).toBe('unknown')
})

test.each([
  ['ID 为数字', { ...sampleWord, voc_id: 101 }],
  ['拼写为空', { ...sampleWord, voc_spelling: '' }],
  ['新词标记为数字', { ...sampleWord, is_new: 0 }],
  ['缺少完成标记', { ...sampleWord, is_finished: undefined }],
])('词项必需字段有误时整次报错（%s）', async (_, word) => {
  const reader = withResponse({ data: { today_items: [sampleWord, word] } })
  await expect(reader.words()).rejects.toMatchObject({ code: 'UPSTREAM_SCHEMA' })
})

test('没有配置凭证时直接报错', async () => {
  let calls = 0
  const reader = createMaiMemo('  ', {
    fetch: async () => {
      calls += 1
      return Response.json({ data: { progress: sampleProgress } })
    },
  })
  await expect(reader.progress()).rejects.toMatchObject({ code: 'NOT_CONFIGURED' })
  await expect(reader.words()).rejects.toMatchObject({ code: 'NOT_CONFIGURED' })
  expect(calls).toBe(0)
})

test.each([
  [301, 'UNAVAILABLE'],
  [302, 'UNAVAILABLE'],
  [303, 'UNAVAILABLE'],
  [307, 'UNAVAILABLE'],
  [308, 'UNAVAILABLE'],
  [401, 'UPSTREAM_AUTH'],
  [403, 'UPSTREAM_FORBIDDEN'],
  [408, 'TIMEOUT'],
  [429, 'RATE_LIMITED'],
  [503, 'UNAVAILABLE'],
  [504, 'TIMEOUT'],
  [404, 'UPSTREAM_ERROR'],
])('HTTP %i 对应 %s，错误不含上游正文', async (status, code) => {
  let calls = 0
  const marker = 'synthetic-error-marker'
  const reader = createMaiMemo(sampleToken, {
    fetch: async () => {
      calls += 1
      return new Response(marker, { status, headers: { Location: 'https://example.test' } })
    },
  })

  const error = await reader.progress().catch((failure: unknown) => failure)
  expect(error).toBeInstanceOf(StudyError)
  expect(error).toMatchObject({ code })
  expect(String(error)).not.toContain(marker)
  expect(calls).toBe(1)
})

test.each([
  ['120', 120],
  ['Sat, 10 Jan 2026 08:15:12 GMT', 12],
  ['Sat, 10 Jan 2026 08:14:59 GMT', 0],
  ['-10', undefined],
  ['9007199254740992', undefined],
  ['Invalid Date', undefined],
])('限流时按有效的 Retry-After 提供秒数（%s）', async (header, expected) => {
  const reader = createMaiMemo(sampleToken, {
    now,
    fetch: async () => new Response(null, { status: 429, headers: { 'Retry-After': header } }),
  })
  await expect(reader.words()).rejects.toMatchObject({
    code: 'RATE_LIMITED',
    retryAfterSeconds: expected,
  })
})

test.each([{ success: false }, { error: 'synthetic-error-marker' }])(
  'HTTP 成功但有业务失败标记时返回安全错误',
  async (businessFailure) => {
    const reader = withResponse({ data: { progress: sampleProgress }, ...businessFailure })
    const error = await reader.progress().catch((failure: unknown) => failure)
    expect(error).toMatchObject({ code: 'UPSTREAM_ERROR' })
    expect(String(error)).not.toContain('synthetic-error-marker')
  },
)

test('成功响应缺少 data 或正文不是 JSON 时返回结构错误', async () => {
  await expect(withResponse({ success: true }).progress()).rejects.toMatchObject({
    code: 'UPSTREAM_SCHEMA',
  })
  const reader = createMaiMemo(sampleToken, {
    fetch: async () => new Response('synthetic-error-marker'),
  })
  await expect(reader.progress()).rejects.toMatchObject({ code: 'UPSTREAM_SCHEMA' })
})

test('网络错误归为暂不可用，不带原始异常', async () => {
  const marker = 'synthetic-error-marker'
  const reader = createMaiMemo(sampleToken, {
    fetch: async () => {
      throw new Error(marker)
    },
  })
  const error = await reader.progress().catch((failure: unknown) => failure)
  expect(error).toMatchObject({ code: 'UNAVAILABLE' })
  expect(String(error)).not.toContain(marker)
})

test('连同读取响应正文的时间一起限制，并在超时后中止请求', async () => {
  let signal: AbortSignal | null | undefined
  const reader = createMaiMemo(sampleToken, {
    timeoutMs: 20,
    fetch: async (_, init) => {
      signal = init.signal
      return new Response(new ReadableStream({ start() {} }))
    },
  })
  await expect(reader.progress()).rejects.toMatchObject({ code: 'TIMEOUT' })
  expect(signal?.aborted).toBe(true)
})
