import { expect, test } from 'bun:test'
import { z } from 'zod'
import { collection, previewInput } from '../src/collection.ts'
import { StudyError } from '../src/contracts.ts'
import { createMaiMemo } from '../src/maimemo.ts'
import type { Book, BookContent, NotepadClient } from '../src/notepad-client.ts'
import { openSqlite } from '../src/sqlite.ts'

const origin = 'https://example.invalid'

test('标题校验留在服务端，工具清单不依赖客户端的 Unicode 正则支持', () => {
  const schema = z.toJSONSchema(previewInput)
  expect(JSON.stringify(schema)).not.toContain('\\p{')
  expect(previewInput.safeParse({ title: 'Capital', words: ['river'] }).success).toBe(true)
  for (const title of [' ', '首行\n次行', '生词\u202e', '一\u2028二']) {
    expect(previewInput.safeParse({ title, words: ['river'] }).success).toBe(false)
  }
})
const append = { notepadId: 'book', words: ['BOOK', 'river', 'River', ' ice   cream '] }
const create = { title: '阅读', words: ['river', 'River', 'planet'] }

function fixture() {
  let time = Date.parse('2026-01-01T00:00:00Z')
  const now = () => new Date(time)
  const db = openSqlite(':memory:', now)
  const book: Book = {
    id: 'book',
    title: '口语',
    brief: '原简介',
    tags: ['练习'],
    content: '#第一章\r\nbook\r\n\r\n#第二章\r\nsun',
    status: 'UNPUBLISHED',
    words: ['book', 'sun'],
  }
  const titles = [{ id: 'book', title: book.title }]
  const reader = {
    async notepads() {
      return { items: titles, fetchedAt: now().toISOString() }
    },
  }
  const writes: BookContent[] = []
  const client: NotepadClient = {
    async read() {
      return structuredClone(book)
    },
    async create(data) {
      writes.push(data)
      Object.assign(book, data, { id: 'new', words: ['river', 'planet'] })
      return book.id
    },
    async update(id, data) {
      writes.push(data)
      Object.assign(book, data, { words: [...book.words, 'river', 'ice cream'] })
      return id
    },
  }
  const service = (token: string) => collection(client, reader, db.database, token, origin, now)
  return {
    book,
    writes,
    titles,
    client,
    db,
    advance: () => {
      time += 600000
    },
    service,
    ...service('example-only'),
  }
}

test('追加只暂存变更，保留章节、原文、换行和元数据，两个窗口只有一次写入', async () => {
  const f = fixture()
  const p = await f.preview(append)
  expect(p).toMatchObject({
    mode: 'append',
    status: 'pending',
    add: ['river', 'ice cream'],
    duplicates: ['River'],
    existing: ['BOOK'],
    chapter: '第二章',
    confirmUrl: `${origin}/collect#${p.id}`,
  })
  expect(f.writes).toHaveLength(0)
  const stored = JSON.stringify(await f.db.database.prepare('SELECT * FROM notepad_previews').all())
  for (const hidden of ['原简介', '第一章', 'sun', 'example-only'])
    expect(stored).not.toContain(hidden)
  await expect(f.preview(append)).rejects.toMatchObject({ code: 'PREVIEW_BUSY' })
  const pair = await Promise.allSettled([f.confirm(p.id ?? ''), f.confirm(p.id ?? '')])
  expect(pair.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect(f.writes).toEqual([
    {
      title: '口语',
      brief: '原简介',
      tags: ['练习'],
      status: 'UNPUBLISHED',
      content: '#第一章\r\nbook\r\n\r\n#第二章\r\nsun\r\nriver\r\nice cream',
    },
  ])
  expect(await f.pending()).toEqual([])
  expect((await f.db.database.prepare('SELECT * FROM notepad_previews').all()).results).toEqual([])
  f.db.close()
})

test('新建前后都检查同名，写入固定为未发布，回读成功才能报告已保存', async () => {
  const f = fixture()
  await expect(f.preview({ ...create, title: '口语' })).rejects.toMatchObject({
    code: 'BOOK_EXISTS',
  })
  const p = await f.preview(create)
  f.titles.push({ id: 'other', title: '阅读' })
  await expect(f.confirm(p.id ?? '')).rejects.toMatchObject({ code: 'BOOK_EXISTS' })
  expect(f.writes).toHaveLength(0)
  f.titles.pop()
  const next = await f.preview(create)
  expect(await f.confirm(next.id ?? '')).toEqual({ status: 'saved', notepadId: 'new' })
  expect(f.writes).toEqual([
    { title: '阅读', content: '#生词\nriver\nplanet', status: 'UNPUBLISHED', tags: [], brief: '' },
  ])
  f.db.close()
})

test('全是已有词时不留待办，拒绝额外参数、歧义目标和章节注入', async () => {
  const f = fixture()
  expect(await f.preview({ ...append, words: ['Book', 'book'] })).toMatchObject({
    status: 'unchanged',
    confirmUrl: null,
    id: null,
    add: [],
  })
  for (const args of [
    { ...create, confirm: true },
    { ...create, notepadId: 'b' },
    { words: ['river'] },
    { ...create, title: ' ' },
    ...['', ' ', 'river\n#new', '//river', 'river\n'].map((word) => ({ ...create, words: [word] })),
    { ...create, words: Array(51).fill('a') },
  ]) {
    await expect(f.preview(args)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  }
  expect(await f.pending()).toEqual([])
  f.db.close()
})

test('换凭证不可访问，取消后或满十分钟不能重放，采集清掉过期行', async () => {
  const f = fixture()
  const p = await f.preview(create)
  const other = f.service('other')
  expect(await other.pending()).toEqual([])
  await expect(other.confirm(p.id ?? '')).rejects.toMatchObject({ code: 'PREVIEW_EXPIRED' })
  expect(await f.cancel(p.id ?? '')).toEqual({ status: 'cancelled' })
  await expect(f.confirm(p.id ?? '')).rejects.toMatchObject({ code: 'PREVIEW_EXPIRED' })
  const next = await f.preview(create)
  f.advance()
  await f.db.store.prune?.()
  expect(
    (await f.db.database.prepare('SELECT * FROM notepad_previews').all()).results,
  ).toHaveLength(0)
  await expect(f.confirm(next.id ?? '')).rejects.toMatchObject({ code: 'PREVIEW_EXPIRED' })
  expect(f.writes).toHaveLength(0)
  f.db.close()
})

test('词本有变化、已发布或重读时过期，都不发写请求', async () => {
  const f = fixture()
  for (const field of ['title', 'brief', 'content'] as const) {
    const p = await f.preview(append)
    f.book[field] += '改'
    await expect(f.confirm(p.id ?? '')).rejects.toMatchObject({ code: 'BOOK_CHANGED' })
  }
  const p = await f.preview(append)
  const read = f.client.read
  f.client.read = async () => {
    throw new StudyError('BOOK_RESTRICTED')
  }
  await expect(f.confirm(p.id ?? '')).rejects.toMatchObject({ code: 'BOOK_RESTRICTED' })
  f.client.read = read
  const last = await f.preview(append)
  f.client.read = async (id) => {
    f.advance()
    return read(id)
  }
  await expect(f.confirm(last.id ?? '')).rejects.toMatchObject({ code: 'PREVIEW_EXPIRED' })
  expect(f.writes).toHaveLength(0)
  f.db.close()
})

test('超时或回读不符时不自动重试，也不保留候选词', async () => {
  for (const timeout of [true, false]) {
    const f = fixture()
    const p = await f.preview(create)
    f.client.create = async (data) => {
      f.writes.push(data)
      if (timeout) throw new StudyError('TIMEOUT')
      return 'new'
    }
    await expect(f.confirm(p.id ?? '')).rejects.toMatchObject({ code: 'WRITE_UNCERTAIN' })
    await expect(f.confirm(p.id ?? '')).rejects.toMatchObject({ code: 'PREVIEW_EXPIRED' })
    expect(f.writes).toHaveLength(1)
    expect(
      (await f.db.database.prepare('SELECT payload FROM notepad_previews').all()).results,
    ).toEqual([{ payload: null }])
    f.db.close()
  }
})

test('分批查云词本时保留起点和总上限', async () => {
  const requests: string[] = []
  const reader = createMaiMemo('fake', {
    async fetch(url) {
      const { searchParams: q, search } = new URL(url)
      requests.push(search)
      const notepads = Array.from({ length: Number(q.get('limit')) }, (_, i) => ({
        id: String(i + Number(q.get('offset'))),
        title: '例',
      }))
      return Response.json({ data: { notepads } })
    },
  })
  expect((await reader.notepads(24, 3)).items.at(-1)?.id).toBe('26')
  expect(requests).toEqual(['?limit=10&offset=3', '?limit=10&offset=13', '?limit=4&offset=23'])
})
