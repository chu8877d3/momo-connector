import { expect, mock, test } from 'bun:test'
import { StudyError } from '../src/contracts.ts'
import { listNotepads, type MaterialReader, notepadWords, wordMaterials } from '../src/materials.ts'

const fetchedAt = '2026-12-21T03:00:00.000Z'
const vocabulary = { id: 'word-1', spelling: 'train' }
const notepads = [
  { id: 'pad-1', title: '示例词本' },
  { id: 'pad-2', title: '另一词本' },
]
const words = [
  { type: 'WORD', word: 'train', chapter: '' },
  { type: 'DRAFT_WORD', word: 'railway', chapter: '出行' },
] satisfies Awaited<ReturnType<MaterialReader['notepad']>>['words']

function reader(overrides: Partial<MaterialReader> = {}): MaterialReader {
  return {
    vocabulary: async () => ({ items: [vocabulary], fetchedAt }),
    interpretations: async () => ({ items: ['列车', '训练'], fetchedAt }),
    phrases: async () => ({
      items: [{ phrase: 'take the train', interpretation: '坐火车' }],
      fetchedAt,
    }),
    notes: async () => ({ items: [], fetchedAt }),
    notepads: async (limit, offset) => ({
      items: notepads.slice(offset, offset + limit),
      fetchedAt,
    }),
    notepad: async (id) => ({ id, title: '示例词本', words, fetchedAt }),
    ...overrides,
  }
}

test('拼写只匹配完整词，返回本人内容并区分已查空结果和截断', async () => {
  const find = mock<MaterialReader['vocabulary']>(async () => ({
    items: [vocabulary, vocabulary, { id: 'word-2', spelling: 'training' }],
    fetchedAt,
  }))
  const result = await wordMaterials(reader({ vocabulary: find }), {
    spelling: ' Train ',
    limit: 1,
  })
  expect(find).toHaveBeenCalledWith('Train')
  expect(result).toEqual({
    status: 'matched',
    source: 'maimemo',
    materialSource: 'personal',
    fetchedAt,
    vocId: 'word-1',
    spelling: 'train',
    candidates: [],
    candidatesTruncated: false,
    interpretations: { items: ['列车'], truncated: true },
    phrases: {
      items: [{ phrase: 'take the train', interpretation: '坐火车' }],
      truncated: false,
    },
    notes: { items: [], truncated: false },
  })
})

test('拼写未匹配或有多个候选时不读取个人内容', async () => {
  const interpretations = mock<MaterialReader['interpretations']>()
  const phrases = mock<MaterialReader['phrases']>()
  const notes = mock<MaterialReader['notes']>()
  const r = reader({
    vocabulary: async () => ({ items: [vocabulary, { ...vocabulary, id: 'word-2' }], fetchedAt }),
    interpretations,
    phrases,
    notes,
  })
  expect(await wordMaterials(r, { spelling: 'train', limit: 1 })).toMatchObject({
    status: 'ambiguous',
    vocId: null,
    candidates: [vocabulary],
    candidatesTruncated: true,
    interpretations: null,
    phrases: null,
    notes: null,
  })
  expect(await wordMaterials(r, { spelling: 'bus' })).toMatchObject({
    status: 'unmatched',
    candidates: [],
    candidatesTruncated: false,
  })
  expect(interpretations).not.toHaveBeenCalled()
  expect(phrases).not.toHaveBeenCalled()
  expect(notes).not.toHaveBeenCalled()
})

test('按 ID 只读指定内容，保留失败原因', async () => {
  const vocabulary = mock<MaterialReader['vocabulary']>()
  const interpretations = mock<MaterialReader['interpretations']>()
  const phrases = mock<MaterialReader['phrases']>()
  const notes = mock<MaterialReader['notes']>(async () => ({ items: ['示例助记'], fetchedAt }))
  const r = reader({ vocabulary, interpretations, phrases, notes })
  expect(await wordMaterials(r, { vocId: 'word-1', sections: ['notes'] })).toMatchObject({
    status: 'by_id',
    spelling: null,
    interpretations: null,
    phrases: null,
    notes: { items: ['示例助记'], truncated: false },
  })
  expect(vocabulary).not.toHaveBeenCalled()
  expect(interpretations).not.toHaveBeenCalled()
  expect(phrases).not.toHaveBeenCalled()
  expect(notes).toHaveBeenCalledWith('word-1')

  const failure = new StudyError('UPSTREAM_FORBIDDEN')
  const failedReader = reader({ notes: async () => Promise.reject(failure) })
  await expect(wordMaterials(failedReader, { vocId: 'word-1' })).rejects.toBe(failure)
})

test('按页列出词本和词条，保留章节和草稿词', async () => {
  const r = reader()
  expect(await listNotepads(r, { limit: 1 })).toMatchObject({
    notepads: [notepads[0]],
    nextOffset: 1,
  })
  expect(await listNotepads(r, { limit: 1, offset: 1 })).toMatchObject({
    notepads: [notepads[1]],
    nextOffset: 2,
  })
  expect(await listNotepads(r, { limit: 1, offset: 2 })).toMatchObject({
    notepads: [],
    nextOffset: null,
  })
  expect(await notepadWords(r, { notepadId: 'pad-1', limit: 1 })).toMatchObject({
    words: [words[0]],
    nextOffset: 1,
  })
  expect(await notepadWords(r, { notepadId: 'pad-1', limit: 1, offset: 1 })).toMatchObject({
    source: 'maimemo',
    fetchedAt,
    notepadId: 'pad-1',
    title: '示例词本',
    words: [words[1]],
    nextOffset: null,
  })
  expect(await notepadWords(r, { notepadId: 'pad-1', offset: 20 })).toMatchObject({
    words: [],
    nextOffset: null,
  })
})

test('参数无效时不向读取器发请求', async () => {
  const vocabulary = mock<MaterialReader['vocabulary']>()
  const interpretations = mock<MaterialReader['interpretations']>()
  const notepads = mock<MaterialReader['notepads']>()
  const notepad = mock<MaterialReader['notepad']>()
  const r = reader({ vocabulary, interpretations, notepads, notepad })
  for (const input of [
    {},
    { spelling: 'train', vocId: 'word-1' },
    { spelling: '   ' },
    { vocId: 'word-1/notes' },
    { vocId: 'word-1\n' },
    { vocId: 'word-1', sections: ['notes', 'notes'] },
    { vocId: 'word-1', sections: ['dictionary'] },
    { vocId: 'word-1', unknown: true },
  ]) {
    await expect(wordMaterials(r, input)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  }
  await expect(listNotepads(r, { limit: 101 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(listNotepads(r, { offset: -1 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(notepadWords(r, { notepadId: '?id=other' })).rejects.toMatchObject({
    code: 'INVALID_INPUT',
  })
  expect(vocabulary).not.toHaveBeenCalled()
  expect(interpretations).not.toHaveBeenCalled()
  expect(notepads).not.toHaveBeenCalled()
  expect(notepad).not.toHaveBeenCalled()
})
