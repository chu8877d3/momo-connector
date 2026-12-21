import { collection } from './collection.ts'
import { publicError, StudyError } from './contracts.ts'
import { httpHandler } from './http.ts'
import { ConfigError, httpConfig } from './local-config.ts'
import { createBookClient, createMaiMemo } from './maimemo.ts'
import { startScheduler } from './scheduler.ts'
import { openSqlite } from './sqlite.ts'

async function serve() {
  const config = httpConfig(process.env)
  const reader = createMaiMemo(config.api)
  const db = config.db ? openSqlite(config.db) : undefined
  const collect =
    config.collect && db
      ? collection(createBookClient(config.api), reader, db.database, config.api, config.origin)
      : undefined
  const handler = httpHandler(reader, db?.store, config, collect)
  const server = Bun.serve({
    hostname: config.hostname,
    port: config.port,
    fetch: handler.fetch,
    maxRequestBodySize: 512 * 1024,
    idleTimeout: 120,
    development: false,
    error() {
      return new Response(null, { status: 500 })
    },
  })
  const stop =
    config.time && db ? startScheduler(reader, db.store, config.time, console.error) : undefined
  let closing = false
  async function shutdown() {
    if (closing) return
    closing = true
    const stopped = server.stop()
    await Promise.all([stop?.(), handler.close(), stopped])
    db?.close()
  }
  for (const sig of ['SIGINT', 'SIGTERM'] as const)
    process.once(sig, () => {
      shutdown().catch(() => {
        console.error('服务未能正常关闭。')
        process.exitCode = 1
      })
    })
  console.error(`MCP 服务已启动，地址为 ${config.origin}/mcp。`)
  if (config.usesKeyFile) console.error('本机客户端的访问密钥在 .local/mcp.key，请妥善保管。')
  if (config.admin) console.error(`历史管理页在 ${config.origin}/history。`)
  if (collect) console.error(`生词确认页在 ${config.origin}/collect。`)
  if (config.time) console.error(`每天北京时间 ${config.time} 采集一次。`)
}
if (import.meta.main) {
  try {
    await serve()
  } catch (error) {
    if (error instanceof ConfigError) console.error(error.message)
    else if (error instanceof StudyError) console.error(publicError(error).message)
    else console.error('启动失败，请检查端口占用、目录权限和本地配置。')
    process.exitCode = 1
  }
}
