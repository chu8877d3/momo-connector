import { randomUUID } from 'node:crypto'
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import { publicError, StudyError } from './contracts.ts'
import { createMaiMemo } from './maimemo.ts'

const envPath = fileURLToPath(new URL('../.env.local', import.meta.url))
const key = 'MAIMEMO_API_TOKEN'

export async function verifyAccess(token: string | undefined) {
  const client = createMaiMemo(token)
  await client.progress()
  await client.notepads(1, 0)
}

async function current(path: string) {
  try {
    if (!(await lstat(path)).isFile()) throw new Error()
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}

export async function replaceLocalToken(path: string, token: string, verify = verifyAccess) {
  if (!/^[a-zA-Z0-9._~+/=-]{1,4096}$/.test(token)) throw new StudyError('INVALID_INPUT')
  const original = await current(path)
  const lines = /^[ \t]*(?:export[ \t]+)?MAIMEMO_API_TOKEN[ \t]*=[^\r\n]*/gm
  const n = original.match(lines)?.length ?? 0
  if (n > 1) throw new StudyError('INVALID_INPUT')
  const line = `${key}=${token}`
  const next = n
    ? original.replace(lines, line)
    : `${original + (original && !original.endsWith('\n') ? '\n' : '') + line}\n`
  if (parseEnv(next)[key] !== token) throw new StudyError('INVALID_INPUT')
  await verify(token)
  if (next === original) return
  const temporary = `${path}.${randomUUID()}.tmp`
  await writeFile(temporary, next, { flag: 'wx', mode: 0o600 })
  try {
    if ((await current(path)) !== original) throw new Error()
    await rename(temporary, path)
  } finally {
    await unlink(temporary).catch(() => {})
  }
}

async function hiddenInput() {
  const input = process.stdin
  if (!input.isTTY || !process.stdout.isTTY) throw new StudyError('INVALID_INPUT')
  input.setRawMode(true)
  try {
    process.stdout.write('粘贴新的个人 Token 后按回车，输入不会显示。按 Ctrl+C 取消。\n')
    let value = ''
    for await (const chunk of input) {
      for (const c of String(chunk)) {
        if (c === '\r' || c === '\n') return value.trim()
        if (c === '\x03' || c === '\x04' || c === '\x1b' || value.length > 4096)
          throw new StudyError('INVALID_INPUT')
        value = c === '\b' || c === '\x7f' ? value.slice(0, -1) : value + c
      }
    }
    throw new StudyError('INVALID_INPUT')
  } finally {
    input.setRawMode(false)
    input.pause()
  }
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 3) throw new StudyError('INVALID_INPUT')
    if (process.argv[2] === 'check') {
      await verifyAccess(parseEnv(await current(envPath))[key])
      console.log('本地凭证可读取学习进度和云词本。')
    } else if (process.argv[2] === 'replace') {
      await replaceLocalToken(envPath, await hiddenInput())
      console.log('本地凭证已验证并保存。重启本地服务后生效。私有站点的密钥未改动。')
    } else throw new StudyError('INVALID_INPUT')
  } catch (error) {
    const { code, message } = publicError(error)
    console.error(
      code,
      code === 'INVALID_INPUT'
        ? '请在交互式终端操作，只粘贴 Token 本身，并检查本地配置是否重复。'
        : message,
    )
    process.exitCode = 1
  }
}
