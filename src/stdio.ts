import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { dbPath } from './local-config.ts'
import { createMaiMemo } from './maimemo.ts'
import { createServer } from './mcp.ts'
import { openSqlite } from './sqlite.ts'

const path = dbPath(process.env, 'stdio')
const db = path ? openSqlite(path) : undefined
if (db) process.once('exit', () => db.close())
serveStdio(() => createServer(createMaiMemo(process.env.MAIMEMO_API_TOKEN), db?.store))
