import { randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isScheduleTime } from './scheduler.ts'

type Env = Record<string, string | undefined>
export class ConfigError extends Error {}

export function dbPath(env: Env, mode: 'stdio' | 'http' | 'archive') {
  const path = env.MOMO_DB_PATH?.trim()
  if (path === 'off' || (!path && mode === 'stdio')) return undefined
  return path || '.local/momo.sqlite'
}

function localKey() {
  const dir = resolve('.local')
  const file = resolve(dir, 'mcp.key')
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    try {
      writeFileSync(file, `${randomBytes(32).toString('hex')}\n`, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const info = lstatSync(file)
    if (!info.isFile() || info.size > 512 || (process.platform !== 'win32' && info.mode & 0o077))
      throw new Error()
    return readFileSync(file, 'utf8').trim()
  } catch {
    throw new ConfigError('无法安全读写 .local/mcp.key，请检查文件权限或设置 MOMO_HTTP_TOKEN。')
  }
}

export function endpoint(env: Env) {
  const hostname = env.MOMO_HOST?.trim() || '127.0.0.1'
  const port = env.MOMO_PORT?.trim() || '8787'
  if (hostname !== '127.0.0.1' && hostname !== '0.0.0.0')
    throw new ConfigError('MOMO_HOST 只支持 127.0.0.1 或 0.0.0.0。')
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)
    throw new ConfigError('MOMO_PORT 需要填写 1 到 65535 之间的端口。')
  const remote = env.MOMO_PUBLIC_ORIGIN?.trim()
  if (remote) {
    const url = URL.parse(remote)
    if (url?.protocol !== 'https:' || url.origin !== remote)
      throw new ConfigError('MOMO_PUBLIC_ORIGIN 只填 HTTPS 来源，不带路径、凭证或结尾斜线。')
  }
  const origin = remote || new URL(`http://127.0.0.1:${port}`).origin
  return { origin, hostname, port, remote }
}
export function httpConfig(env: Env, fallbackKey = localKey) {
  const { origin, hostname, port, remote } = endpoint(env)
  const db = dbPath(env, 'http')
  const time = env.MOMO_CAPTURE_AT?.trim()
  const admin = env.MOMO_ADMIN_TOKEN?.trim()
  const collect = env.MOMO_NOTEPAD_WRITES === '1'
  if (collect && (!admin || !db))
    throw new ConfigError('启用生词收集需要 SQLite 和单独的 MOMO_ADMIN_TOKEN。')
  if (time && (!db || !isScheduleTime(time)))
    throw new ConfigError('定时采集需要 SQLite，MOMO_CAPTURE_AT 按北京时间填写 HH:mm。')
  if (admin && !db) throw new ConfigError('历史管理页需要启用 SQLite。')
  const api = env.MAIMEMO_API_TOKEN?.trim()
  if (!api) throw new ConfigError('请先在服务端配置 MAIMEMO_API_TOKEN。')
  const supplied = env.MOMO_HTTP_TOKEN?.trim()
  if (!supplied && (hostname !== '127.0.0.1' || remote))
    throw new ConfigError('允许外部连接时必须单独设置 MOMO_HTTP_TOKEN。')
  const token = supplied || fallbackKey()
  const valid = (s: string) => /^[A-Za-z0-9._~+/-]{32,256}={0,2}$/.test(s)
  if (
    !valid(token) ||
    (admin && !valid(admin)) ||
    token === api ||
    admin === token ||
    admin === api
  )
    throw new ConfigError(
      '请为 MCP 和管理页分别生成独立的随机密钥，至少 32 个字符。不要复用墨墨 Token。',
    )
  return {
    hostname,
    port: Number(port),
    origin,
    api,
    token,
    admin,
    db,
    time,
    usesKeyFile: !supplied,
    collect,
  }
}
