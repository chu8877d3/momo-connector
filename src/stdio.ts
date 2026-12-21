import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createMaiMemo } from './maimemo.ts'
import { createServer } from './mcp.ts'

await serveStdio(() => createServer(createMaiMemo(process.env.MAIMEMO_API_TOKEN)))
