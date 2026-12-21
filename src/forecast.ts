import { StudyError } from './contracts.ts'
import { beijingDate } from './dates.ts'
import { forecastInput, forecastOutput } from './record-contracts.ts'
import type { RecordReader } from './records.ts'
import { metadata } from './study.ts'

export async function reviewForecast(reader: RecordReader, input: unknown, now = new Date()) {
  const parsed = forecastInput.safeParse(input)
  if (!parsed.success) throw new StudyError('INVALID_INPUT')
  const days = parsed.data.days ?? 7
  const counts = new Map<string, number>()
  for (let i = 1; i <= days; i++) counts.set(beijingDate(now, i), 0)
  const seen = new Set<string>()
  let fetchedAt = ''
  let remaining = 12
  function reserve() {
    if (remaining-- <= 0) throw new StudyError('QUERY_TOO_BROAD')
  }

  async function collect(start: number, end: number): Promise<number> {
    const nextStudyFrom = beijingDate(now, start)
    const nextStudyTo = beijingDate(now, end)
    const filter = { nextStudyFrom, nextStudyTo }
    reserve()
    const total = await reader.count(filter)
    fetchedAt = total.fetchedAt
    if (total.count === 0) return 0
    if (start === end) {
      counts.set(nextStudyFrom, total.count)
      return total.count
    }
    // 墨墨没有分页参数。超过上限就按日期拆开，不能把前 1000 条当成全部。
    if (total.count > 1000) {
      let sum = 0
      if (end - start + 1 <= 7) {
        for (let i = start; i <= end; i++) sum += await collect(i, i)
      } else {
        const middle = Math.floor((start + end) / 2)
        sum = (await collect(start, middle)) + (await collect(middle + 1, end))
      }
      if (sum !== total.count) throw new StudyError('UPSTREAM_SCHEMA')
      return sum
    }
    reserve()
    const result = await reader.records(filter)
    fetchedAt = result.fetchedAt
    if (result.records.length !== total.count) throw new StudyError('UPSTREAM_SCHEMA')
    for (const { vocId, nextStudyDate: date } of result.records) {
      if (!date || date < nextStudyFrom || date > nextStudyTo || seen.has(vocId))
        throw new StudyError('UPSTREAM_SCHEMA')
      seen.add(vocId)
      counts.set(date, (counts.get(date) ?? 0) + 1)
    }
    return total.count
  }

  const total = await collect(1, days)
  const daily = Array.from(counts, ([date, count]) => ({ date, count }))
  const peakCount = Math.max(...counts.values())
  const peakDates = daily
    .filter((row) => row.count > 0 && row.count === peakCount)
    .map((row) => row.date)
  return forecastOutput.parse({
    ...metadata(fetchedAt),
    from: beijingDate(now, 1),
    to: beijingDate(now, days),
    daily,
    total,
    peakCount,
    peakDates,
  })
}
