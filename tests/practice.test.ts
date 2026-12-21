import { expect, test } from 'bun:test'
import { StudyError, type Word } from '../src/contracts.ts'
import type { HistoryStore, Snapshot } from '../src/history.ts'
import { practiceCandidates } from '../src/practice.ts'
import type { StudyRecord } from '../src/records.ts'

const fetchedAt = '2026-04-30T16:05:00Z'
const now = () => new Date(fetchedAt)
const unexpected = async (): Promise<never> => {
  throw new Error('访问了未指定的来源')
}
const reader = {
  progress: unexpected,
  words: unexpected,
  records: unexpected,
  count: unexpected,
  vocabulary: unexpected,
  interpretations: unexpected,
  phrases: unexpected,
  notes: unexpected,
  notepads: unexpected,
  notepad: unexpected,
}
function today(spelling: string, firstResponse: Word['firstResponse'] = 'FORGET'): Word {
  return { spelling, vocId: spelling, finished: true, isNew: false, firstResponse }
}
function record(
  spelling: string,
  lastResponse: StudyRecord['lastResponse'],
  ...tags: string[]
): StudyRecord {
  return {
    spelling,
    vocId: spelling,
    studyCount: 1,
    tags,
    lastResponse,
    addDate: '2026-04-29',
    firstStudyDate: '2026-04-30',
    lastStudyDate: '2026-04-30',
    nextStudyDate: null,
  }
}
function snapshot(date: string, weak: Snapshot['weak']): Snapshot {
  return {
    date,
    capturedAt: `${date}T00:30:00Z`,
    finished: weak.length,
    total: weak.length,
    studyTimeMs: 1000,
    reviewed: 0,
    tomorrowCount: 0,
    coverage: 'complete',
    weak,
  }
}
function history(...rows: Snapshot[]): HistoryStore {
  return {
    range: async (from, to) => {
      expect([from, to]).toEqual(['2026-04-25', '2026-05-01'])
      return rows
    },
    save: unexpected,
    clear: unexpected,
  }
}

test('默认只看今天已完成词的首次反馈，排除词和未知反馈不占名额', async () => {
  const words = [
    today('skip'),
    today('other', 'FAMILIAR'),
    today('unknown', null),
    { ...today('unfinished'), finished: false },
    today('book', 'VAGUE'),
    today('BOOK'),
    today('tree'),
  ]
  const result = await practiceCandidates(
    {
      ...reader,
      words: async () => ({ words, coverage: 'unknown', fetchedAt }),
    },
    undefined,
    { excludeSpellings: [' Skip '] },
  )
  expect(result.words).toEqual([
    { source: 'today', spelling: 'book', vocId: 'book', firstResponse: 'VAGUE' },
    { source: 'today', spelling: 'tree', vocId: 'tree', firstResponse: 'FORGET' },
  ])
  expect(result.sources).toEqual([
    { source: 'today', coverage: 'unknown', unknownFeedbackCount: 1, fetchedAt },
  ])
  expect(result.truncated).toBe(false)
})

test('跨过北京时间零点时重新选词，不混用两天的反馈', async () => {
  let start = true
  await expect(
    practiceCandidates(
      {
        ...reader,
        words: async () => ({ words: [today('test')], coverage: 'unknown', fetchedAt }),
      },
      undefined,
      {},
      () => {
        if (start) {
          start = false
          return new Date('2026-04-30T15:59:59Z')
        }
        return now()
      },
    ),
  ).rejects.toMatchObject({ code: 'DATE_CHANGED' })
})

test('按来源轮流取词，跳过草稿、排除词和同拼写记录，空出的名额继续补齐', async () => {
  const calls: string[] = []
  const result = await practiceCandidates(
    {
      ...reader,
      words: async () => {
        calls.push('today')
        return {
          words: [today('book'), today('after'), today('more'), today('end')],
          coverage: 'complete',
          fetchedAt,
        }
      },
      records: async ({ sticking }) => {
        calls.push(sticking ? 'sticking' : 'familiar')
        return {
          records: sticking
            ? [record('Book', null, 'STICKING'), record('kite', null, 'STICKING')]
            : [record('tree', 'FAMILIAR')],
          fetchedAt,
        }
      },
      notepad: async (id) => {
        calls.push(id)
        return {
          id,
          title: '书',
          fetchedAt,
          words: [
            { word: 'draft', type: 'DRAFT_WORD', chapter: '' },
            { word: 'boat', type: 'WORD', chapter: '' },
            { word: 'eye', type: 'WORD', chapter: '' },
          ],
        }
      },
    },
    history(),
    {
      sources: ['today', 'sticking', 'notepad', 'recurring', 'familiar'],
      notepadId: 'sample',
      excludeSpellings: ['boat'],
    },
    now,
  )
  expect(result.words.map((w) => w.spelling)).toEqual([
    'book',
    'kite',
    'eye',
    'tree',
    'after',
    'more',
  ])
  expect(result.words[0]).not.toHaveProperty('tag')
  expect(result.words[1]?.tag).toBe('STICKING')
  expect(result.words[2]).toEqual({ spelling: 'eye', source: 'notepad' })
  expect(result.sources[3]?.missingDates).toHaveLength(7)
  expect(result.truncated).toBe(true)
  expect(calls.sort()).toEqual(['familiar', 'sample', 'sticking', 'today'])
})

test('熟悉组优先选学过的熟知词，保留反馈来源，排除最近忘记、模糊或取消熟知的词', async () => {
  const records = [
    record('green', 'FAMILIAR'),
    record('blue', 'WELL_FAMILIAR'),
    record('red', null, 'WELL_FAMILIAR'),
    record('a', 'FORGET', 'WELL_FAMILIAR'),
    record('b', 'VAGUE', 'WELL_FAMILIAR'),
    record('c', 'CANCEL_WELL_FAMILIAR', 'WELL_FAMILIAR'),
    { ...record('d', 'WELL_FAMILIAR', 'WELL_FAMILIAR'), studyCount: 0 },
    record('e', null),
  ]
  const result = await practiceCandidates(
    { ...reader, records: async () => ({ records, fetchedAt }) },
    undefined,
    { sources: ['familiar'] },
  )
  expect(result.words).toEqual([
    { spelling: 'red', source: 'familiar', vocId: 'red', tag: 'WELL_FAMILIAR' },
    { spelling: 'green', source: 'familiar', vocId: 'green', lastResponse: 'FAMILIAR' },
    { spelling: 'blue', source: 'familiar', vocId: 'blue', lastResponse: 'WELL_FAMILIAR' },
  ])
  expect(result.sources[0]?.coverage).toBe('unknown')
})

test('近七天按相同 ID 出现的日期计数，不拼接同名词的反馈', async () => {
  const a = { vocId: '1', spelling: 'blue', feedback: 'FORGET' } as const
  const b = { vocId: '2', spelling: 'red', feedback: 'VAGUE' } as const
  const result = await practiceCandidates(
    reader,
    history(snapshot('2026-04-25', [a, b]), snapshot('2026-04-30', [{ ...a, vocId: '3' }, b])),
    { sources: ['recurring'] },
    now,
  )
  expect(result.words).toEqual([{ spelling: 'red', vocId: '2', source: 'recurring', days: 2 }])
  expect(result.sources[0]?.missingDates).toHaveLength(5)
  expect(result.sources[0]?.coverage).toBe('partial')
})

test('跳过前一百个历史词后仍能选到下一项，刚好够数不算截断', async () => {
  const weak = Array.from({ length: 101 }, (_, i) => ({
    vocId: String(i + 100),
    spelling: `sample${i}`,
    feedback: 'FORGET' as const,
  }))
  const result = await practiceCandidates(
    reader,
    history(snapshot('2026-04-29', weak), snapshot('2026-04-30', weak)),
    {
      sources: ['recurring'],
      excludeSpellings: weak.slice(0, 100).map((w) => w.spelling),
      limit: 1,
    },
    now,
  )
  expect(result.words[0]?.spelling).toBe('sample100')
  expect(result.truncated).toBe(false)
})

test('来源不合法、缺库或缺词本 ID 时不请求墨墨', async () => {
  for (const query of [
    { sources: [] },
    { sources: ['today', 'today'] },
    { sources: ['all'] },
    { limit: 21 },
    { limit: 0 },
    { url: 'bad' },
    { sources: ['notepad'] },
    { notepadId: 'sample' },
    { sources: ['today', 'notepad'], notepadId: '../x' },
    { excludeSpellings: [' '] },
    { excludeSpellings: Array(101).fill('a') },
  ])
    await expect(practiceCandidates(reader, undefined, query)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  await expect(
    practiceCandidates(reader, undefined, { sources: ['today', 'recurring'] }),
  ).rejects.toMatchObject({ code: 'HISTORY_UNAVAILABLE' })
})

test('一项来源失败、记录冲突或词本 ID 不符时不能返回空列表', async () => {
  await expect(
    practiceCandidates(
      {
        ...reader,
        words: async () => ({ words: [], coverage: 'unknown', fetchedAt }),
        records: async () => {
          throw new StudyError('TIMEOUT')
        },
      },
      undefined,
      { sources: ['today', 'sticking'] },
    ),
  ).rejects.toMatchObject({ code: 'TIMEOUT' })
  const item = record('green', 'FAMILIAR')
  await expect(
    practiceCandidates(
      { ...reader, records: async () => ({ records: [item, item], fetchedAt }) },
      undefined,
      { sources: ['familiar'] },
    ),
  ).rejects.toMatchObject({ code: 'UPSTREAM_SCHEMA' })
  await expect(
    practiceCandidates(
      { ...reader, notepad: async () => ({ id: 'other', title: '', words: [], fetchedAt }) },
      undefined,
      { sources: ['notepad'], notepadId: 'book' },
    ),
  ).rejects.toMatchObject({ code: 'UPSTREAM_SCHEMA' })
})
