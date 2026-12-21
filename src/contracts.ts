import { z } from 'zod'

export const feedbackSchema = z.enum([
  'FAMILIAR',
  'VAGUE',
  'FORGET',
  'WELL_FAMILIAR',
  'CANCEL_WELL_FAMILIAR',
])
export const countSchema = z.int().nonnegative()
export const progressInput = z.strictObject({})
export const recordOffset = countSchema
  .max(1000)
  .optional()
  .describe('筛选后跳过的条数。继续查询时保留原条件，传入上次的 nextOffset。')
export const wordsInput = z.strictObject({
  offset: recordOffset,
  finished: z.boolean().optional().describe('是否已完成。筛选首次反馈时只能查已完成词。'),
  isNew: z.boolean().optional().describe('true 查新学词，false 查复习词。省略则都查。'),
  firstResponse: z
    .array(feedbackSchema)
    .min(1)
    .max(5)
    .optional()
    .describe('当天首次反馈，任选一种或多种，不重复。FORGET 为忘记，VAGUE 为模糊。'),
  limit: z.int().min(1).max(100).optional().describe('最多展示多少个词，默认 20。'),
})

export const shared = {
  source: z.literal('maimemo'),
  studyDate: z.iso.date().nullable(),
  fetchedAt: z.iso.datetime().describe('查询时间，不能用来判断上次同步时间。'),
  syncStatus: z.enum(['unknown', 'synced', 'unsynced']),
}
export const progressOutput = z.strictObject({
  ...shared,
  finished: countSchema,
  total: countSchema,
  remaining: countSchema,
  studyTimeMs: countSchema,
})
export const wordSchema = z.strictObject({
  vocId: z.string().min(1),
  spelling: z.string().min(1),
  isNew: z.boolean(),
  finished: z.boolean(),
  firstResponse: feedbackSchema.nullable(),
})
export type Word = z.infer<typeof wordSchema>
export const wordsOutput = z.strictObject({
  ...shared,
  words: z.array(wordSchema).max(100),
  nextOffset: countSchema.nullable().describe('本次候选中还有匹配项时给出下一页起点。'),
  coverage: z.enum(['complete', 'partial', 'unknown']).describe('本次从墨墨拿到的词表是否完整。'),
  matchedCount: countSchema.describe('已取得的词表中符合条件的词数。'),
  truncated: z.boolean().describe('是否还有匹配的词因展示上限而未列出。'),
  unknownFeedbackCount: countSchema.describe('应用首次反馈筛选前，已完成但首次反馈不明的词数。'),
})

const errors = {
  BOOK_RESTRICTED: '只能追加到未发布的普通云词本。',
  BOOK_CHANGED: '词本已有变化，请重新预览。',
  BOOK_EXISTS: '已有同名词本。请换个标题，或按词本编号预览追加。',
  PREVIEW_EXPIRED: '预览已过期、已处理或不属于当前账号。',
  PREVIEW_BUSY: '这个词本还有待处理的预览。请先查看确认页，或稍后再试。',
  PREVIEW_UNAVAILABLE: '暂时无法处理预览，请检查数据库和词本预览配置。',
  WRITE_UNCERTAIN: '无法确认写入结果，请到墨墨核对后再决定是否重新预览。',
  DATE_CHANGED: '查询时已过北京时间零点，请重新查询。',
  HISTORY_UNAVAILABLE: '暂时无法读写学习历史。请检查数据库配置、目录权限和迁移状态。',
  CAPTURE_CHANGED: '采集期间日期或进度发生变化，本次未保存。请同步后重试。',
  INVALID_INPUT: '请检查查询参数、筛选范围和互斥条件。',
  QUERY_TOO_BROAD: '这段时间的复习记录较多，请缩短查询天数后再试。',
  NOT_CONFIGURED: '未配置墨墨凭证，请在服务端设置 MAIMEMO_API_TOKEN。',
  UPSTREAM_AUTH:
    '墨墨拒绝了当前凭证。请在墨墨 App 的「开放 API」检查授权，必要时更换服务端密钥并重启或重新发布。请勿在聊天中发送 Token。',
  UPSTREAM_FORBIDDEN: '当前授权无法读取学习记录，请检查权限。',
  RATE_LIMITED: '墨墨请求过于频繁，请稍后再试。',
  TIMEOUT: '等待墨墨响应超时，请稍后再试。',
  UNAVAILABLE: '暂时连不上墨墨服务，请稍后再试。',
  UPSTREAM_SCHEMA: '墨墨返回的数据与预期不符，暂时无法确认查询结果。',
  UPSTREAM_ERROR: '墨墨未能完成这次查询。',
  INTERNAL_ERROR: '连接器处理失败，请稍后再试。',
}
export type ErrorCode = keyof typeof errors
export class StudyError extends Error {
  readonly code: ErrorCode
  readonly retryAfterSeconds?: number

  constructor(code: ErrorCode, retryAfterSeconds?: number) {
    super(errors[code])
    this.code = code
    this.retryAfterSeconds = retryAfterSeconds
  }
}

// 采集只补试连接中断和服务暂时不可用的请求。重定向也会报 UNAVAILABLE，但不能重试。
export class TemporaryReadError extends StudyError {
  constructor() {
    super('UNAVAILABLE')
  }
}

export function publicError(error: unknown) {
  const failure = error instanceof StudyError ? error : new StudyError('INTERNAL_ERROR')
  const { code, retryAfterSeconds } = failure
  return {
    code,
    message: errors[code],
    ...(code === 'RATE_LIMITED' && countSchema.safeParse(retryAfterSeconds).success
      ? { retryAfterSeconds }
      : {}),
  }
}
