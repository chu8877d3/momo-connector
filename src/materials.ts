import { z } from 'zod'
import { countSchema, StudyError } from './contracts.ts'

const maxPageSize = 100
const defaultPageSize = 20
const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const spellingSchema = z.string().min(1)
const sectionSchema = z.enum(['interpretations', 'phrases', 'notes'])
const limitSchema = z.int().min(1).max(maxPageSize).optional()
const paging = {
  limit: limitSchema.describe('每页最多返回多少条，默认 20。'),
  offset: countSchema.optional(),
}
const materialMetadata = {
  source: z.literal('maimemo'),
  fetchedAt: z.iso.datetime().describe('查询时间。'),
}
const vocabularyEntry = z.strictObject({ id: idSchema, spelling: spellingSchema })
const phraseEntry = z.strictObject({ phrase: z.string(), interpretation: z.string() })
const notepadEntry = z.strictObject({ id: idSchema, title: z.string() })
const notepadWord = z.strictObject({
  word: spellingSchema,
  chapter: z.string(),
  type: z.enum(['WORD', 'DRAFT_WORD']),
})

type ReadResult<T> = { items: T[]; fetchedAt: string }
export interface MaterialReader {
  vocabulary(spelling: string): Promise<ReadResult<z.infer<typeof vocabularyEntry>>>
  interpretations(id: string): Promise<ReadResult<string>>
  phrases(id: string): Promise<ReadResult<z.infer<typeof phraseEntry>>>
  notes(id: string): Promise<ReadResult<string>>
  notepads(limit: number, offset: number): Promise<ReadResult<z.infer<typeof notepadEntry>>>
  notepad(id: string): Promise<{
    id: string
    title: string
    words: z.infer<typeof notepadWord>[]
    fetchedAt: string
  }>
}

export const materialsInput = z.strictObject({
  spelling: z.string().trim().min(1).max(200).optional().describe('拼写。与 vocId 二选一。'),
  vocId: idSchema.optional().describe('墨墨单词 ID。与 spelling 二选一。'),
  sections: z
    .array(sectionSchema)
    .min(1)
    .max(3)
    .optional()
    .describe('要查的个人内容，省略时查本人创建的释义、例句和助记。'),
  limit: limitSchema.describe('每类内容和候选词最多返回多少条，默认 20。'),
})

function sectionOutput<T extends z.ZodType>(entry: T) {
  return z
    .strictObject({
      items: z.array(entry).max(maxPageSize),
      truncated: z.boolean(),
    })
    .nullable()
    .describe('null 表示未查询，空数组表示已查询且没有内容。')
}

export const materialsOutput = z.strictObject({
  ...materialMetadata,
  materialSource: z.literal('personal').describe('释义、例句和助记来自本人创建的内容。'),
  status: z.enum(['matched', 'by_id', 'unmatched', 'ambiguous']),
  vocId: idSchema.nullable(),
  spelling: spellingSchema.nullable(),
  candidates: z.array(vocabularyEntry).max(maxPageSize),
  candidatesTruncated: z.boolean(),
  interpretations: sectionOutput(z.string()),
  phrases: sectionOutput(phraseEntry),
  notes: sectionOutput(z.string()),
})

export const notepadsInput = z.strictObject(paging)
export const notepadsOutput = z.strictObject({
  ...materialMetadata,
  notepads: z.array(notepadEntry).max(maxPageSize),
  nextOffset: countSchema.nullable().describe('满页时返回下一页偏移量，下一页可能为空。'),
})
export const notepadWordsInput = z.strictObject({ notepadId: idSchema, ...paging })
export const notepadWordsOutput = z.strictObject({
  ...materialMetadata,
  notepadId: idSchema,
  title: z.string(),
  words: z.array(notepadWord).max(maxPageSize),
  nextOffset: countSchema.nullable(),
})

function parse<T extends z.ZodType>(
  schema: T,
  input: unknown,
  code: 'INVALID_INPUT' | 'UPSTREAM_SCHEMA',
): z.output<T> {
  const result = schema.safeParse(input)
  if (!result.success) throw new StudyError(code)
  return result.data
}

function page<T>(items: T[], limit: number) {
  return { items: items.slice(0, limit), truncated: items.length > limit }
}

export async function wordMaterials(reader: MaterialReader, input: unknown) {
  const {
    spelling,
    vocId,
    sections = sectionSchema.options,
    limit = defaultPageSize,
  } = parse(materialsInput, input, 'INVALID_INPUT')
  if (
    (spelling === undefined) === (vocId === undefined) ||
    new Set(sections).size !== sections.length
  )
    throw new StudyError('INVALID_INPUT')

  const base = { source: 'maimemo', materialSource: 'personal' }
  const lookup = spelling === undefined ? null : await reader.vocabulary(spelling)
  const exact = (lookup?.items ?? []).filter(
    (entry) => entry.spelling.toLowerCase() === spelling?.toLowerCase(),
  )
  const matches = [...new Map(exact.map((entry) => [entry.id, entry])).values()]
  const matched = matches.length === 1 ? matches[0] : undefined
  const id = vocId ?? matched?.id
  if (id === undefined) {
    const candidates = page(matches, limit)
    return parse(
      materialsOutput,
      {
        ...base,
        fetchedAt: lookup?.fetchedAt,
        status: matches.length ? 'ambiguous' : 'unmatched',
        vocId: null,
        spelling,
        candidates: candidates.items,
        candidatesTruncated: candidates.truncated,
        interpretations: null,
        phrases: null,
        notes: null,
      },
      'UPSTREAM_SCHEMA',
    )
  }

  parse(idSchema, id, 'UPSTREAM_SCHEMA')
  const [interpretations, phrases, notes] = await Promise.all([
    sections.includes('interpretations') ? reader.interpretations(id) : null,
    sections.includes('phrases') ? reader.phrases(id) : null,
    sections.includes('notes') ? reader.notes(id) : null,
  ])
  const fetchedAt = [lookup, interpretations, phrases, notes]
    .flatMap((result) => (result ? [result.fetchedAt] : []))
    .sort()
    .at(-1)
  return parse(
    materialsOutput,
    {
      ...base,
      fetchedAt,
      status: vocId === undefined ? 'matched' : 'by_id',
      vocId: id,
      spelling: matched?.spelling ?? null,
      candidates: [],
      candidatesTruncated: false,
      interpretations: interpretations && page(interpretations.items, limit),
      phrases: phrases && page(phrases.items, limit),
      notes: notes && page(notes.items, limit),
    },
    'UPSTREAM_SCHEMA',
  )
}

export async function listNotepads(reader: MaterialReader, input: unknown) {
  const { limit = defaultPageSize, offset = 0 } = parse(notepadsInput, input, 'INVALID_INPUT')
  if (offset > Number.MAX_SAFE_INTEGER - limit) throw new StudyError('INVALID_INPUT')
  const result = await reader.notepads(limit, offset)
  if (result.items.length > limit) throw new StudyError('UPSTREAM_SCHEMA')
  return parse(
    notepadsOutput,
    {
      source: 'maimemo',
      fetchedAt: result.fetchedAt,
      notepads: result.items,
      nextOffset: result.items.length === limit ? offset + limit : null,
    },
    'UPSTREAM_SCHEMA',
  )
}

export async function notepadWords(reader: MaterialReader, input: unknown) {
  const {
    notepadId,
    limit = defaultPageSize,
    offset = 0,
  } = parse(notepadWordsInput, input, 'INVALID_INPUT')
  const result = await reader.notepad(notepadId)
  if (result.id !== notepadId) throw new StudyError('UPSTREAM_SCHEMA')
  return parse(
    notepadWordsOutput,
    {
      source: 'maimemo',
      fetchedAt: result.fetchedAt,
      notepadId,
      title: result.title,
      words: result.words.slice(offset, offset + limit),
      nextOffset: offset + limit < result.words.length ? offset + limit : null,
    },
    'UPSTREAM_SCHEMA',
  )
}
