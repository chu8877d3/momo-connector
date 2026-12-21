import { z } from 'zod'
import { StudyError } from './contracts.ts'

const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const content = z.object({
  title: z.string(),
  brief: z.string(),
  tags: z.array(z.string()),
  content: z.string(),
  status: z.literal('UNPUBLISHED'),
})

export type BookContent = z.infer<typeof content>
export type Book = BookContent & { id: string; words: string[] }

export interface NotepadClient {
  read(id: string): Promise<Book>
  create(input: BookContent): Promise<string>
  update(id: string, input: BookContent): Promise<string>
}

type RequestData = (path: string, body?: object) => Promise<{ data: unknown; fetchedAt: string }>

const receipt = z.object({ notepad: z.looseObject({ id: idSchema }) })
const fields = z.object({ chapter: z.string().optional(), word: z.string().optional() })
const entry = fields.extend({
  type: z.enum(['CHAPTER', 'WORD', 'DRAFT_WORD']),
  data: fields.optional(),
})
const detail = content.extend({ id: idSchema, list: z.array(entry) })

function bookPath(id: string) {
  if (!idSchema.safeParse(id).success) throw new StudyError('INVALID_INPUT')
  return `notepads/${id}`
}

function writeFields(input: BookContent) {
  // 只发送可编辑字段，避免把读到的词条和词本 ID 一起写回。
  const result = content.safeParse(input)
  if (!result.success || !result.data.title.trim() || !result.data.content.trim())
    throw new StudyError('INVALID_INPUT')
  return result.data
}

export function createNotepadClient(requestData: RequestData): NotepadClient {
  async function request(path: string, body?: object, expectedId?: string) {
    let data: unknown
    try {
      data = (await requestData(path, body)).data
    } catch (error) {
      if (error instanceof StudyError) throw new StudyError(error.code, error.retryAfterSeconds)
      throw new StudyError('UNAVAILABLE')
    }
    const result = receipt.safeParse(data)
    if (!result.success) throw new StudyError('UPSTREAM_SCHEMA')
    const book = result.data.notepad
    if (expectedId !== undefined && book.id !== expectedId) throw new StudyError('UPSTREAM_SCHEMA')
    if (book.type !== 'NOTEPAD' || book.status !== 'UNPUBLISHED')
      throw new StudyError('BOOK_RESTRICTED')
    return book
  }

  return {
    async read(id) {
      const result = detail.safeParse(await request(bookPath(id), undefined, id))
      if (!result.success) throw new StudyError('UPSTREAM_SCHEMA')
      const { list, ...book } = result.data
      const words: string[] = []
      for (const item of list) {
        const { chapter, word } = item.data ?? item
        if (item.type === 'CHAPTER') {
          if (chapter === undefined) throw new StudyError('UPSTREAM_SCHEMA')
          continue
        }
        if (!word?.trim()) throw new StudyError('UPSTREAM_SCHEMA')
        words.push(word)
      }
      return { ...book, words }
    },
    async create(input) {
      const book = await request('notepads', { notepad: writeFields(input) })
      return book.id
    },
    async update(id, input) {
      const book = await request(bookPath(id), { id, notepad: writeFields(input) }, id)
      return book.id
    },
  }
}
