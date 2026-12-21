// 墨墨按北京时间划分日期。先移到 UTC+8，再取日期，避免受运行环境的时区影响。
export function beijingDate(date: Date, daysAhead = 0) {
  return new Date(date.getTime() + 8 * 3600000 + daysAhead * 86400000).toISOString().slice(0, 10)
}
