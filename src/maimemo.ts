import { z } from 'zod'
import { countSchema, feedbackSchema, StudyError } from './contracts.ts'
import type { StudyReader } from './study.ts'

const baseUrl = 'https://open.maimemo.com/open/api/v1/memo/study/'
const wordLimit = 1000
const readRequests = {
  get_study_progress: '{}',
  get_today_items: JSON.stringify({ limit: wordLimit }),
}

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

interface MaiMemoOptions {
  fetch?: (url: string, init: RequestInit) => Promise<Response>
  now?: () => Date
  timeoutMs?: number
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
      throw new StudyError(status === 0 || status >= 500 ? 'UNAVAILABLE' : 'UPSTREAM_ERROR')
  }
}

export function createMaiMemo(
  token: string | undefined,
  options: MaiMemoOptions = {},
): StudyReader {
  const credential = token?.trim()
  const send = options.fetch ?? ((url, init) => fetch(url, init))
  const now = options.now ?? (() => new Date())
  const timeoutMs = options.timeoutMs ?? 20_000

  async function read(path: keyof typeof readRequests) {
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
          method: 'POST',
          headers: {
            Authorization: `Bearer ${credential}`,
            'Content-Type': 'application/json',
          },
          body: readRequests[path],
          // 部分 Worker 不支持 error。让 fetch 停在首个响应，再由 checkStatus 拒绝 3xx。
          redirect: 'manual',
          signal: controller.signal,
        })
      } catch {
        throw new StudyError('UNAVAILABLE')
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

  return {
    async progress() {
      const { data, fetchedAt } = await read('get_study_progress')
      const result = progressSchema.safeParse(data)
      if (!result.success) throw new StudyError('UPSTREAM_SCHEMA')
      const { finished, total, study_time } = result.data.progress
      return { finished, total, studyTimeMs: study_time, fetchedAt }
    },

    async words() {
      const { data, fetchedAt } = await read('get_today_items')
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
  }
}
