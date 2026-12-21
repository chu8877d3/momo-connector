import { z } from 'zod'
import { countSchema, feedbackSchema, StudyError, TemporaryReadError } from './contracts.ts'
import { beijingDate } from './dates.ts'
import { createMaterialReader } from './material-client.ts'
import type { MaterialReader } from './materials.ts'
import { createNotepadClient } from './notepad-client.ts'
import type { RecordFilter, RecordReader } from './records.ts'
import type { StudyReader } from './study.ts'

const baseUrl = 'https://open.maimemo.com/open/api/v1/memo/'
const wordLimit = 1000
type ReadPath = 'study/get_study_progress' | 'study/get_today_items' | 'study/query_study_records'

const envelopeSchema = z.object({
  success: z.boolean().optional(),
  error: z.unknown().optional(),
  data: z.unknown().optional(),
})
const progressSchema = z.object({
  progress: z
    .object({
      finished: countSchema,
      total: countSchema,
      study_time: countSchema,
    })
    .refine(({ finished, total }) => finished <= total),
})
const wordsSchema = z.object({
  today_items: z
    .array(
      z.object({
        voc_id: z.string().min(1),
        voc_spelling: z.string().min(1),
        is_new: z.boolean(),
        is_finished: z.boolean(),
        first_response: z.unknown().optional(),
      }),
    )
    .max(wordLimit),
})
const timestamp = z.iso
  .datetime({ offset: true })
  .transform((value) => beijingDate(new Date(value)))
  .pipe(z.iso.date())
const optionalDate = timestamp.nullish().transform((value) => value ?? null)
const recordsSchema = z.object({
  records: z
    .array(
      z.object({
        voc_id: z.string().min(1),
        voc_spelling: z.string().min(1),
        add_date: timestamp,
        first_study_date: optionalDate,
        last_study_date: optionalDate,
        next_study_date: optionalDate,
        last_response: z.unknown().optional(),
        study_count: countSchema,
        tags: z.array(z.string().min(1)),
      }),
    )
    .max(wordLimit),
})
const recordsCountSchema = z.object({ count: countSchema })

interface MaiMemoOptions {
  fetch?: (url: string, init: RequestInit) => Promise<Response>
  now?: () => Date
  timeoutMs?: number
}

function recordCriteria(filter: RecordFilter) {
  const { spellings, vocIds, sticking, nextStudyFrom, nextStudyTo } = filter
  // 墨墨按拼写或 ID 查询时，会忽略标签和日期条件。
  if (spellings) return { spellings }
  if (vocIds) return { voc_ids: vocIds }

  return {
    ...(sticking ? { tags: ['STICKING'] } : {}),
    ...(nextStudyFrom || nextStudyTo
      ? {
          next_study_date: {
            start: nextStudyFrom ? `${nextStudyFrom}T00:00:00+08:00` : undefined,
            end: nextStudyTo ? `${nextStudyTo}T23:59:59.999+08:00` : undefined,
          },
        }
      : {}),
  }
}

function retryAfterSeconds(value: string | null, now: () => Date): number | undefined {
  if (value === null) return undefined

  if (/^\d+$/.test(value)) {
    const seconds = Number(value)
    return Number.isSafeInteger(seconds) ? seconds : undefined
  }

  const date = new Date(value)
  if (!Number.isFinite(date.getTime()) || date.toUTCString() !== value) return undefined

  const seconds = Math.ceil((date.getTime() - now().getTime()) / 1000)
  return Number.isSafeInteger(seconds) ? Math.max(0, seconds) : undefined
}

function checkStatus(response: Response, now: () => Date): void {
  const { status } = response
  if (response.redirected || (status >= 300 && status < 400)) {
    throw new StudyError('UNAVAILABLE')
  }
  if (response.ok) return

  switch (status) {
    case 401:
      throw new StudyError('UPSTREAM_AUTH')
    case 403:
      throw new StudyError('UPSTREAM_FORBIDDEN')
    case 429:
      throw new StudyError(
        'RATE_LIMITED',
        retryAfterSeconds(response.headers.get('Retry-After'), now),
      )
    case 408:
    case 504:
      throw new StudyError('TIMEOUT')
    default:
      if (status === 502 || status === 503) throw new TemporaryReadError()
      throw new StudyError(status === 0 || status >= 500 ? 'UNAVAILABLE' : 'UPSTREAM_ERROR')
  }
}

function createTransport(token: string | undefined, options: MaiMemoOptions) {
  const credential = token?.trim()
  const send = options.fetch ?? ((url, init) => fetch(url, init))
  const now = options.now ?? (() => new Date())
  const timeoutMs = options.timeoutMs ?? 20_000

  async function requestData(path: string, requestBody?: object) {
    if (!credential) throw new StudyError('NOT_CONFIGURED')

    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new StudyError('TIMEOUT'))
        controller.abort()
      }, timeoutMs)
    })

    async function request() {
      let response: Response
      try {
        response = await send(baseUrl + path, {
          method: requestBody ? 'POST' : 'GET',
          headers: {
            Authorization: `Bearer ${credential}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(requestBody),
          // 部分 Worker 不支持 error。让 fetch 停在首个响应，再由 checkStatus 拒绝 3xx。
          redirect: 'manual',
          signal: controller.signal,
        })
      } catch {
        throw new TemporaryReadError()
      }

      checkStatus(response, now)
      let body: unknown
      try {
        body = await response.json()
      } catch (error) {
        throw new StudyError(error instanceof SyntaxError ? 'UPSTREAM_SCHEMA' : 'UNAVAILABLE')
      }
      const fetchedAt = now().toISOString()
      const envelope = envelopeSchema.safeParse(body)
      if (!envelope.success) throw new StudyError('UPSTREAM_SCHEMA')
      if (envelope.data.success === false || envelope.data.error) {
        throw new StudyError('UPSTREAM_ERROR')
      }
      return { data: envelope.data.data, fetchedAt }
    }

    try {
      return await Promise.race([request(), timeout])
    } catch (error) {
      controller.abort()
      if (error instanceof StudyError) throw error
      throw new StudyError('INTERNAL_ERROR')
    } finally {
      clearTimeout(timer)
    }
  }

  return requestData
}

export function createBookClient(token: string | undefined, options: MaiMemoOptions = {}) {
  return createNotepadClient(createTransport(token, options))
}

export function createMaiMemo(
  token: string | undefined,
  options: MaiMemoOptions = {},
): StudyReader & RecordReader & MaterialReader {
  const requestData = createTransport(token, options)
  function read(path: ReadPath, body: object = {}) {
    return requestData(path, body)
  }

  return {
    ...createMaterialReader(requestData),
    async progress() {
      const { data, fetchedAt } = await read('study/get_study_progress')
      const result = progressSchema.safeParse(data)
      if (!result.success) throw new StudyError('UPSTREAM_SCHEMA')
      const { finished, total, study_time } = result.data.progress
      return { finished, total, studyTimeMs: study_time, fetchedAt }
    },

    async words() {
      const { data, fetchedAt } = await read('study/get_today_items', { limit: wordLimit })
      const result = wordsSchema.safeParse(data)
      if (!result.success) throw new StudyError('UPSTREAM_SCHEMA')
      const words = result.data.today_items.map((item) => ({
        vocId: item.voc_id,
        spelling: item.voc_spelling,
        isNew: item.is_new,
        finished: item.is_finished,
        firstResponse: feedbackSchema.safeParse(item.first_response).data ?? null,
      }))
      return { words, coverage: 'unknown', fetchedAt }
    },

    async records(filter) {
      const { data, fetchedAt } = await read('study/query_study_records', {
        ...recordCriteria(filter),
        limit: wordLimit,
      })
      const result = recordsSchema.safeParse(data)
      if (!result.success) throw new StudyError('UPSTREAM_SCHEMA')
      const records = result.data.records.map((record) => ({
        vocId: record.voc_id,
        spelling: record.voc_spelling,
        addDate: record.add_date,
        firstStudyDate: record.first_study_date,
        lastStudyDate: record.last_study_date,
        nextStudyDate: record.next_study_date,
        lastResponse: feedbackSchema.safeParse(record.last_response).data ?? null,
        studyCount: record.study_count,
        tags: record.tags,
      }))
      return { records, fetchedAt }
    },

    async count(filter) {
      const { data, fetchedAt } = await read('study/query_study_records', {
        ...recordCriteria(filter),
        as_count: true,
      })
      const result = recordsCountSchema.safeParse(data)
      if (!result.success) throw new StudyError('UPSTREAM_SCHEMA')
      return { count: result.data.count, fetchedAt }
    },
  }
}
