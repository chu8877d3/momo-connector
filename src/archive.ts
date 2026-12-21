import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { publicError, StudyError } from './contracts.ts'
import { beijingDate } from './dates.ts'
import { dbPath } from './local-config.ts'
import { openSqlite } from './sqlite.ts'

export async function archive(action: string, file: string, path: string) {
  if (action !== 'import' && action !== 'export') throw new StudyError('INVALID_INPUT')
  // 路径拼错时不要新建一个空库，再把空文件当成成功的备份。
  if (path === ':memory:' || (action === 'export' && !existsSync(path)))
    throw new StudyError('HISTORY_UNAVAILABLE')
  const db = openSqlite(path)
  try {
    if (action === 'import') {
      const info = statSync(file)
      if (!info.isFile() || info.size > 256 * 1024 * 1024) throw new StudyError('INVALID_INPUT')
      const { imported, skipped } = db.importHistory(
        JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')),
      )
      return `已导入 ${imported} 条快照，跳过 ${skipped} 条。`
    }
    const now = new Date()
    const snapshots = await db.store.range(beijingDate(now, -89), beijingDate(now))
    const data = { version: 1, timeZone: 'Asia/Shanghai', snapshots }
    writeFileSync(file, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
    return `已导出 ${snapshots.length} 条快照，文件中包含个人词汇。`
  } finally {
    db.close()
  }
}

if (import.meta.main) {
  try {
    const [, , action, file] = process.argv
    const path = dbPath(process.env, 'archive')
    if (!action || !file || !path || process.argv.length !== 4)
      throw new StudyError('INVALID_INPUT')
    console.log(await archive(action, file, path))
  } catch (error) {
    console.error(
      `历史迁移失败（${publicError(error).code}）。请检查文件、数据库路径和导出格式。导出时请使用新文件名。`,
    )
    process.exitCode = 1
  }
}
