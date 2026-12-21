import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { collection } from './collection.ts'
import { dbPath, endpoint } from './local-config.ts'
import { createBookClient, createMaiMemo } from './maimemo.ts'
import { createServer } from './mcp.ts'
import { openSqlite } from './sqlite.ts'

const path = dbPath(process.env, 'stdio')
const db = path ? openSqlite(path) : undefined
if (db) process.once('exit', () => db.close())
const token = process.env.MAIMEMO_API_TOKEN
const reader = createMaiMemo(token)
const collect =
  db && process.env.MOMO_NOTEPAD_WRITES === '1'
    ? collection(createBookClient(token), reader, db.database, token, endpoint(process.env).origin)
    : undefined
serveStdio(() => createServer(reader, db?.store, collect?.preview))
