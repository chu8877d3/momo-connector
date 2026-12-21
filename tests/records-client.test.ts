import { expect, test } from 'bun:test'
import { createMaiMemo } from '../src/maimemo.ts'

const fetchedAt = '2026-01-10T08:15:00.000Z'
const sampleToken = 'synthetic-test-token'
const record = {
  voc_id: '00101',
  voc_spelling: 'acorn',
  add_date: '2026-01-09T16:00:00Z',
  first_study_date: '2026-01-10T23:59:59.999+08:00',
  last_study_date: '2026-01-10T16:00:00.000Z',
  next_study_date: '2026-02-28T16:00:00.123456Z',
  last_response: 'VAGUE',
  study_count: 3,
  tags: ['STICKING', 'WELL_FAMILIAR', 'FUTURE_TAG'],
}

function withResponse(data: unknown) {
  return createMaiMemo(sampleToken, {
    now: () => new Date(fetchedAt),
    fetch: async () => Response.json({ success: true, data }),
  })
}

test('学习记录使用同一个 POST 地址，按列表和计数设置请求体', async () => {
  const bodies: unknown[] = []
  const reader = createMaiMemo(sampleToken, {
    fetch: async (url, init) => {
      expect(url).toBe('https://open.maimemo.com/open/api/v1/memo/study/query_study_records')
      expect(init.method).toBe('POST')
      expect(init.redirect).toBe('manual')
      expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer ${sampleToken}`)
      expect(typeof init.body).toBe('string')
      bodies.push(JSON.parse(String(init.body)))
      return Response.json({ data: { count: 0, records: [] } })
    },
  })

  await reader.records({})
  await reader.count({})
  await reader.records({ spellings: ['Acorn'], sticking: true, nextStudyFrom: '2026-01-10' })
  await reader.records({ vocIds: ['00101'], nextStudyTo: '2026-01-11' })
  await reader.count({ sticking: true, nextStudyFrom: '2026-01-10', nextStudyTo: '2026-01-11' })
  await reader.count({ nextStudyFrom: '2026-01-10' })
  await reader.records({ nextStudyTo: '2026-01-11' })

  expect(bodies).toEqual([
    { limit: 1000 },
    { as_count: true },
    { spellings: ['Acorn'], limit: 1000 },
    { voc_ids: ['00101'], limit: 1000 },
    {
      tags: ['STICKING'],
      next_study_date: { start: '2026-01-10T00:00:00+08:00', end: '2026-01-11T23:59:59.999+08:00' },
      as_count: true,
    },
    { next_study_date: { start: '2026-01-10T00:00:00+08:00' }, as_count: true },
    { next_study_date: { end: '2026-01-11T23:59:59.999+08:00' }, limit: 1000 },
  ])
})

test('学习日期换算成北京时间，保留字符串 ID 和标签', async () => {
  const reader = withResponse({ count: 'ignored', records: [{ ...record, extra_field: 1 }] })
  expect(await reader.records({})).toEqual({
    fetchedAt,
    records: [
      {
        vocId: '00101',
        spelling: 'acorn',
        addDate: '2026-01-10',
        firstStudyDate: '2026-01-10',
        lastStudyDate: '2026-01-11',
        nextStudyDate: '2026-03-01',
        lastResponse: 'VAGUE',
        studyCount: 3,
        tags: ['STICKING', 'WELL_FAMILIAR', 'FUTURE_TAG'],
      },
    ],
  })
})

test('缺失的学习日期和未知反馈返回空值', async () => {
  const reader = withResponse({
    records: [
      {
        ...record,
        first_study_date: undefined,
        last_study_date: null,
        next_study_date: undefined,
        last_response: 'FUTURE_RESPONSE',
        study_count: 0,
        tags: [],
      },
    ],
  })
  const result = await reader.records({})
  expect(result.records[0]).toMatchObject({
    firstStudyDate: null,
    lastStudyDate: null,
    nextStudyDate: null,
    lastResponse: null,
    studyCount: 0,
    tags: [],
  })
})

test.each([
  ['添加日期缺失', { ...record, add_date: undefined }],
  ['添加日期无法解析', { ...record, add_date: '2026-02-30T16:00:00.000Z' }],
  ['北京时间日期超出范围', { ...record, add_date: '9999-12-31T16:00:00.000Z' }],
  ['下次学习日期缺少时区', { ...record, next_study_date: '2026-01-10T16:00:00' }],
  ['词 ID 为数字', { ...record, voc_id: 101 }],
  ['标签为字符串', { ...record, tags: 'STICKING' }],
  ['学习次数为负数', { ...record, study_count: -1 }],
])('学习记录字段有误时整次报错（%s）', async (_, invalid) => {
  const reader = withResponse({ records: [record, invalid] })
  await expect(reader.records({})).rejects.toMatchObject({ code: 'UPSTREAM_SCHEMA' })
})

test('学习记录超过请求上限时整次报错', async () => {
  const reader = withResponse({ records: Array.from({ length: 1001 }, () => record) })
  await expect(reader.records({})).rejects.toMatchObject({ code: 'UPSTREAM_SCHEMA' })
})

test('空列表和零条计数都是有效结果', async () => {
  expect(await withResponse({ records: [] }).records({})).toEqual({ records: [], fetchedAt })
  expect(await withResponse({ count: 0 }).count({})).toEqual({ count: 0, fetchedAt })
})

test.each([
  ['缺失', undefined],
  ['空值', null],
  ['负数', -1],
  ['小数', 2.5],
  ['字符串', '20'],
  ['超出安全整数范围', Number.MAX_SAFE_INTEGER + 1],
])('计数有误时整次报错（%s）', async (_, count) => {
  const reader = withResponse({ count, records: [] })
  await expect(reader.count({})).rejects.toMatchObject({ code: 'UPSTREAM_SCHEMA' })
})
