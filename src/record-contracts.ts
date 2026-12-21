import { z } from 'zod'
import { countSchema, feedbackSchema, progressOutput, recordOffset, shared } from './contracts.ts'

const selectors = {
  spellings: z
    .array(z.string().trim().min(1).max(200))
    .min(1)
    .max(20)
    .optional()
    .describe('单词或短语，最多 20 个。与 vocIds 二选一。'),
  vocIds: z
    .array(z.string().trim().min(1).max(128))
    .min(1)
    .max(20)
    .optional()
    .describe('墨墨单词 ID，区分大小写。'),
}
export const stateInput = z.strictObject(selectors)
export const searchInput = z.strictObject({
  ...selectors,
  offset: recordOffset,
  tag: z
    .enum(['STICKING', 'WELL_FAMILIAR'])
    .optional()
    .describe('STICKING 为顽固，WELL_FAMILIAR 为熟知。'),
  lastResponse: z
    .array(feedbackSchema)
    .min(1)
    .max(5)
    .optional()
    .describe('最近一次反馈，任选其一即可匹配。'),
  minStudyCount: countSchema.optional(),
  maxStudyCount: countSchema.optional(),
  lastStudyFrom: z.iso.date().optional(),
  lastStudyTo: z.iso.date().optional(),
  nextStudyFrom: z.iso.date().optional(),
  nextStudyTo: z.iso.date().optional(),
  limit: z.int().min(1).max(100).optional().describe('最多展示多少条，默认 20。'),
})
export const forecastInput = z.strictObject({
  days: z.int().min(1).max(30).optional().describe('从北京时间明天算起，默认 7 天。'),
})

const record = z.strictObject({
  vocId: z.string().min(1),
  spelling: z.string().min(1),
  addDate: z.iso.date(),
  firstStudyDate: z.iso.date().nullable(),
  lastStudyDate: z.iso.date().nullable(),
  nextStudyDate: z.iso.date().nullable(),
  studyCount: countSchema.describe('学习次数，每天最多计一次。'),
  lastResponse: feedbackSchema.nullable(),
  tags: z.array(z.string()),
})
export type StudyRecord = z.infer<typeof record>
export const stateOutput = z.strictObject({
  ...shared,
  records: z.array(record).max(1000),
  unmatched: z.array(z.string()).describe('本次没有查到记录的拼写或 ID。'),
})
export const searchOutput = z.strictObject({
  ...shared,
  records: z.array(record).max(100),
  scannedCount: countSchema,
  nextOffset: countSchema.nullable(),
  matchedCount: countSchema,
  coverage: z.enum(['complete', 'partial', 'unknown']).describe('候选记录是否取全。'),
  truncated: z.boolean().describe('匹配的记录是否超过展示上限。'),
})
export const forecastOutput = z.strictObject({
  ...shared,
  from: z.iso.date(),
  to: z.iso.date(),
  daily: z
    .array(z.strictObject({ date: z.iso.date(), count: countSchema }))
    .min(1)
    .max(30),
  total: countSchema,
  peakCount: countSchema,
  peakDates: z.array(z.iso.date()).describe('并列时列出所有日期。总数为零时返回空数组。'),
})
export const overviewOutput = z.strictObject({
  ...shared,
  today: progressOutput,
  plannedCount: countSchema.describe('计划中的学习记录数。'),
  stickingCount: countSchema.describe('带顽固标签的记录数。'),
})
