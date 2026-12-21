import { z } from 'zod'
import { StudyError } from './contracts.ts'
import type { MaterialReader } from './materials.ts'

const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const brief = z.object({ id: idSchema, title: z.string() })
const item = z.object({
  type: z.enum(['CHAPTER', 'WORD', 'DRAFT_WORD']),
  chapter: z.string().optional(),
  word: z.string().optional(),
})
// 有的词本直接返回 word 和 chapter，接口文档把它们放在 data 里。
const entry = z.preprocess((value) => {
  if (
    value &&
    typeof value === 'object' &&
    'type' in value &&
    'data' in value &&
    value.data &&
    typeof value.data === 'object'
  )
    return { ...value.data, type: value.type }
  return value
}, item)
const detail = brief.extend({ list: z.array(entry) })
const text = z.string().min(1)
const lists = {
  voc: z.object({ voc: z.array(z.object({ id: idSchema, spelling: text })).max(1000) }),
  interpretations: z.object({ interpretations: z.array(z.object({ interpretation: text })) }),
  phrases: z.object({ phrases: z.array(z.object({ phrase: text, interpretation: z.string() })) }),
  notes: z.object({ notes: z.array(z.object({ note: text })) }),
  notepads: z.object({ notepads: z.array(brief) }),
  notepad: z.object({ notepad: detail }),
}
function parse<T>(schema: z.ZodType<T>, value: unknown) {
  const out = schema.safeParse(value)
  if (!out.success) throw new StudyError('UPSTREAM_SCHEMA')
  return out.data
}
function safeId(id: string) {
  if (!idSchema.safeParse(id).success) throw new StudyError('INVALID_INPUT')
  return id
}

type Read = (path: string, body?: object) => Promise<{ data: unknown; fetchedAt: string }>
export function createMaterialReader(read: Read): MaterialReader {
  return {
    async vocabulary(spelling) {
      const { data, fetchedAt } = await read('vocabulary/query', {
        spellings: [...new Set([spelling, spelling.toLowerCase()])],
      })
      return { items: parse(lists.voc, data).voc, fetchedAt }
    },
    async interpretations(id) {
      const { data, fetchedAt } = await read(`interpretations?voc_id=${safeId(id)}`)
      return {
        items: parse(lists.interpretations, data).interpretations.map((r) => r.interpretation),
        fetchedAt,
      }
    },
    async phrases(id) {
      const { data, fetchedAt } = await read(`phrases?voc_id=${safeId(id)}`)
      return { items: parse(lists.phrases, data).phrases, fetchedAt }
    },
    async notes(id) {
      const { data, fetchedAt } = await read(`notes?voc_id=${safeId(id)}`)
      return { items: parse(lists.notes, data).notes.map((r) => r.note), fetchedAt }
    },
    async notepads(limit, offset) {
      if (
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        !Number.isSafeInteger(offset) ||
        offset < 0
      )
        throw new StudyError('INVALID_INPUT')
      // 墨墨会拒绝一次查 20 本的请求。分批取齐客户端要求的这一页。
      const items = []
      let fetchedAt = ''
      while (items.length < limit) {
        const size = Math.min(10, limit - items.length)
        const start = offset + items.length
        if (!Number.isSafeInteger(start)) throw new StudyError('INVALID_INPUT')
        const page = await read(`notepads?limit=${size}&offset=${start}`)
        const books = parse(lists.notepads, page.data).notepads
        if (books.length > size) throw new StudyError('UPSTREAM_SCHEMA')
        fetchedAt = page.fetchedAt
        items.push(...books)
        if (books.length < size) break
      }
      return { items, fetchedAt }
    },
    async notepad(id) {
      const { data, fetchedAt } = await read(`notepads/${safeId(id)}`)
      const book = parse(lists.notepad, data).notepad
      if (book.id !== id) throw new StudyError('UPSTREAM_SCHEMA')
      let chapter = ''
      const words = []
      for (const entry of book.list) {
        if (entry.type === 'CHAPTER') {
          if (entry.chapter === undefined) throw new StudyError('UPSTREAM_SCHEMA')
          chapter = entry.chapter
          continue
        }
        if (!entry.word) throw new StudyError('UPSTREAM_SCHEMA')
        words.push({ word: entry.word, chapter: entry.chapter ?? chapter, type: entry.type })
      }
      return { id: book.id, title: book.title, words, fetchedAt }
    },
  }
}
