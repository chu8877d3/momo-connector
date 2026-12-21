import { expect, test } from 'bun:test'
import { StudyError } from '../src/contracts.ts'
import { type BookContent, createNotepadClient } from '../src/notepad-client.ts'

const input: BookContent = {
  title: '练习',
  brief: '',
  tags: ['阅读', '口语'],
  content: '# 第一章\r\nBook\r\n\r\n# 附录\r\nnotebook\r\n',
  status: 'UNPUBLISHED',
}
const notepad = {
  ...input,
  id: 'book_1',
  type: 'NOTEPAD',
  creator: 123,
  list: [
    { type: 'CHAPTER', chapter: '第一章' },
    { type: 'WORD', word: 'Book' },
    { type: 'CHAPTER', data: { chapter: '附录' } },
    { type: 'DRAFT_WORD', data: { chapter: '附录', word: 'notebook' } },
  ],
}
function response(patch: Record<string, unknown> = {}) {
  return { data: { notepad: { ...notepad, ...patch } }, fetchedAt: '2026-01-01T12:00:00Z' }
}

test('读取时保留章节、空行和原始拼写，待收录的词也参与查重', async () => {
  const calls: unknown[] = []
  const client = createNotepadClient(async (path, body) => {
    calls.push([path, body])
    return response()
  })
  expect(await client.read('book_1')).toEqual({
    ...input,
    id: 'book_1',
    words: ['Book', 'notebook'],
  })
  expect(calls).toEqual([['notepads/book_1', undefined]])
})

test('创建和更新只发送可编辑字段，更新时路径和请求体使用同一个 ID', async () => {
  const calls: unknown[] = []
  const client = createNotepadClient(async (path, body) => {
    calls.push([path, body])
    return response()
  })
  const extra = { ...input, id: 'other', words: ['Book'], creator: 123, type: 'FAVORITE' }
  expect(await client.create(extra)).toBe('book_1')
  expect(await client.update('book_1', extra)).toBe('book_1')
  expect(calls).toEqual([
    ['notepads', { notepad: input }],
    ['notepads/book_1', { id: 'book_1', notepad: input }],
  ])
})

test('收藏、已发布和已删除的词本不能写入，类型或状态不明时也拒绝', async () => {
  for (const patch of [
    { type: 'FAVORITE' },
    { type: undefined },
    { status: 'PUBLISHED' },
    { status: 'DELETED' },
    { status: undefined },
  ]) {
    const client = createNotepadClient(async () => response(patch))
    for (const run of [
      () => client.read('book_1'),
      () => client.create(input),
      () => client.update('book_1', input),
    ]) {
      await expect(run()).rejects.toMatchObject({ code: 'BOOK_RESTRICTED' })
    }
  }
})

test('详情缺字段或不能解析所有词条时，拒绝用空值补齐', async () => {
  for (const patch of [
    { id: 'other' },
    { brief: undefined },
    { tags: null },
    { title: undefined },
    { content: undefined },
    { list: undefined },
    { list: [{ type: 'CHAPTER' }] },
    { list: [{ type: 'OTHER', word: 'apple' }] },
    { list: [{ type: 'WORD', word: ' ' }] },
    { list: [{ type: 'DRAFT_WORD', data: {} }] },
  ]) {
    const client = createNotepadClient(async () => response(patch))
    await expect(client.read('book_1')).rejects.toMatchObject({ code: 'UPSTREAM_SCHEMA' })
  }
})

test('路径、发布状态或正文不合要求时，不发送请求', async () => {
  let calls = 0
  const client = createNotepadClient(async () => {
    calls++
    return response()
  })
  for (const id of ['../study', '', 'a?limit=10', 'a/b', '%2f', 'a'.repeat(129)]) {
    await expect(client.read(id)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(client.update(id, input)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  }
  for (const patch of [
    { status: 'PUBLISHED' },
    { tags: undefined },
    { content: '\n' },
    { title: ' ' },
  ]) {
    const invalid = { ...input, ...patch } as BookContent
    await expect(client.create(invalid)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(client.update('book_1', invalid)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  }
  expect(calls).toBe(0)
})

test('回执缺少有效 ID 或指向另一个词本时，不返回成功', async () => {
  for (const id of [undefined, '../other', '']) {
    const client = createNotepadClient(async () => response({ id }))
    await expect(client.create(input)).rejects.toMatchObject({ code: 'UPSTREAM_SCHEMA' })
  }
  const client = createNotepadClient(async () => response({ id: 'other' }))
  await expect(client.update('book_1', input)).rejects.toMatchObject({ code: 'UPSTREAM_SCHEMA' })
})

test('写请求失败后不重试，报错只保留约定的错误码和等待时间', async () => {
  let calls = 0
  const client = createNotepadClient(async () => {
    calls++
    if (calls === 1) throw new Error(input.content)
    throw Object.assign(new StudyError('RATE_LIMITED', 20), { message: input.content })
  })
  await expect(client.create(input)).rejects.toMatchObject({
    code: 'UNAVAILABLE',
    message: new StudyError('UNAVAILABLE').message,
  })
  await expect(client.update('book_1', input)).rejects.toMatchObject({
    code: 'RATE_LIMITED',
    retryAfterSeconds: 20,
    message: new StudyError('RATE_LIMITED').message,
  })
  expect(calls).toBe(2)
})
