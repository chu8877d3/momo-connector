import { expect, test } from 'bun:test'
import { createMaiMemo } from '../src/maimemo.ts'

test('个人内容只请求固定地址，返回值不包含作者和原始正文', async () => {
  const requests: string[] = []
  const reader = createMaiMemo('test-only', {
    fetch: async (url, init) => {
      const path = url.split('/v1/memo/')[1]
      requests.push(`${init.method} ${path}`)
      expect(init.redirect).toBe('manual')
      if (init.method === 'GET') expect(init.body).toBeUndefined()
      else expect(JSON.parse(String(init.body))).toEqual({ spellings: ['Book', 'book'] })
      const data = {
        voc: [{ id: 'ab', spelling: 'book' }],
        interpretations: [{ interpretation: '书', creator: 'hidden' }],
        phrases: [{ phrase: 'a book', interpretation: '一本书', creator: 'hidden' }],
        notes: [{ note: '名词' }],
        notepads: [{ id: 'b', title: '练习', creator: 'hidden' }],
        notepad: {
          id: 'b',
          title: '练习',
          content: 'hidden',
          list: [
            { type: 'CHAPTER', chapter: '第一章' },
            { type: 'WORD', word: 'book' },
            { type: 'DRAFT_WORD', data: { chapter: '附录', word: 'notebook' } },
          ],
        },
      }
      return Response.json({ data })
    },
  })
  const all = await Promise.all([
    reader.vocabulary('Book'),
    reader.interpretations('ab'),
    reader.phrases('ab'),
    reader.notes('ab'),
    reader.notepads(5, 3),
    reader.notepad('b'),
  ])
  expect(JSON.stringify(all)).not.toContain('hidden')
  expect(all[5].words).toEqual([
    { word: 'book', chapter: '第一章', type: 'WORD' },
    { word: 'notebook', chapter: '附录', type: 'DRAFT_WORD' },
  ])
  expect(requests).toEqual([
    'POST vocabulary/query',
    'GET interpretations?voc_id=ab',
    'GET phrases?voc_id=ab',
    'GET notes?voc_id=ab',
    'GET notepads?limit=5&offset=3',
    'GET notepads/b',
  ])
})
test('词本和个人内容 ID 不能改变请求路径或增加参数', async () => {
  let calls = 0
  const reader = createMaiMemo('test-only', {
    fetch: async () => {
      calls++
      throw Error()
    },
  })
  for (const id of ['../study', 'abc?key=1', 'a&b=1', '%2f', '', 'x'.repeat(129)]) {
    for (const read of [reader.notepad, reader.notes, reader.interpretations, reader.phrases]) {
      await expect(read(id)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  }
  expect(calls).toBe(0)
})
test('词本不匹配和未知词条类型不能变成空页', async () => {
  for (const notepad of [
    { id: 'b', title: '词本', list: [] },
    { id: 'a', title: '词本', list: [{ type: 'OTHER', word: 'book' }] },
  ]) {
    const reader = createMaiMemo('test-only', {
      fetch: async () => Response.json({ data: { notepad } }),
    })
    await expect(reader.notepad('a')).rejects.toMatchObject({ code: 'UPSTREAM_SCHEMA' })
  }
})
