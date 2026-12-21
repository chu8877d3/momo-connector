import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { archive } from '../src/archive.ts'
import { beijingDate } from '../src/dates.ts'

test('站点格式导入 SQLite，独立 stdio 读回历史，再导出到新文件', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'momo-portable-'))
  const file = join(dir, 'source.json')
  const db = join(dir, 'store.sqlite')
  const out = join(dir, 'export.json')
  const now = new Date()
  const snapshot = {
    date: beijingDate(now),
    capturedAt: now.toISOString(),
    finished: 1,
    total: 3,
    reviewed: 0,
    studyTimeMs: 567,
    tomorrowCount: 7,
    coverage: 'unknown',
    weak: [{ spelling: 'test', vocId: 'example', feedback: 'VAGUE' }],
  }
  const input = { version: 1, timeZone: 'Asia/Shanghai', snapshots: [snapshot] }
  const client = new Client({ name: 'test', version: '1' })
  try {
    await expect(archive('export', out, db)).rejects.toMatchObject({ code: 'HISTORY_UNAVAILABLE' })
    writeFileSync(file, JSON.stringify(input))
    await archive('import', file, db)
    await archive('import', file, db)
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--no-env-file', 'src/stdio.ts'],
        env: { MOMO_DB_PATH: db, MAIMEMO_API_TOKEN: '' },
      }),
    )
    expect((await client.listTools()).tools).toHaveLength(14)
    const result = await client.callTool({ name: 'get_study_history' })
    expect(result.structuredContent).toMatchObject({
      capturedDays: 1,
      summary: { finished: 1, vagueCount: 1 },
    })
    expect(JSON.stringify(result)).not.toContain('example')
    await archive('export', out, db)
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual(input)
    await expect(archive('export', out, db)).rejects.toThrow()
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual(input)
  } finally {
    await client.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
