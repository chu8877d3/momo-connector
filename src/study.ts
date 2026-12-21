import {
  progressInput,
  progressOutput,
  StudyError,
  type Word,
  wordsInput,
  wordsOutput,
} from './contracts.ts'

export interface StudyReader {
  progress(): Promise<{ finished: number; total: number; studyTimeMs: number; fetchedAt: string }>
  words(): Promise<{
    words: Word[]
    coverage: 'unknown' | 'partial' | 'complete'
    fetchedAt: string
  }>
}

export const metadata = (fetchedAt: string) => ({
  source: 'maimemo' as const,
  studyDate: null,
  fetchedAt,
  syncStatus: 'unknown' as const,
})

export async function todayProgress(reader: StudyReader, input: unknown) {
  if (!progressInput.safeParse(input).success) throw new StudyError('INVALID_INPUT')
  const { finished, total, studyTimeMs, fetchedAt } = await reader.progress()
  const output = progressOutput.safeParse({
    ...metadata(fetchedAt),
    finished,
    total,
    remaining: total - finished,
    studyTimeMs,
  })
  if (!output.success) throw new StudyError('UPSTREAM_SCHEMA')
  return output.data
}

export function uniqueWords(rows: Word[]) {
  const entries = new Map<string, Word>()
  for (const row of rows) {
    const previous = entries.get(row.vocId)
    if (!previous) entries.set(row.vocId, row)
    else if (
      previous.spelling !== row.spelling ||
      previous.finished !== row.finished ||
      previous.isNew !== row.isNew ||
      previous.firstResponse !== row.firstResponse
    )
      throw new StudyError('UPSTREAM_SCHEMA')
  }
  return entries.values()
}

export async function todayWords(reader: StudyReader, input: unknown) {
  const query = wordsInput.safeParse(input)
  if (!query.success) throw new StudyError('INVALID_INPUT')
  const { isNew, firstResponse, limit = 20, offset = 0 } = query.data
  const finished = firstResponse ? true : query.data.finished
  if (
    firstResponse &&
    (query.data.finished === false || new Set(firstResponse).size !== firstResponse.length)
  )
    throw new StudyError('INVALID_INPUT')

  const result = await reader.words()
  const words: Word[] = []
  let matchedCount = 0
  let unknownFeedbackCount = 0
  for (const word of uniqueWords(result.words)) {
    if (finished !== undefined && word.finished !== finished) continue
    if (isNew !== undefined && word.isNew !== isNew) continue
    if (word.finished && word.firstResponse === null) unknownFeedbackCount++
    if (firstResponse && (!word.firstResponse || !firstResponse.includes(word.firstResponse)))
      continue
    matchedCount++
    if (matchedCount > offset && words.length < limit) words.push(word)
  }
  const output = wordsOutput.safeParse({
    ...metadata(result.fetchedAt),
    words,
    coverage: result.coverage,
    matchedCount,
    truncated: matchedCount > offset + words.length,
    nextOffset: matchedCount > offset + words.length ? offset + words.length : null,
    unknownFeedbackCount,
  })
  if (!output.success) throw new StudyError('UPSTREAM_SCHEMA')
  return output.data
}
