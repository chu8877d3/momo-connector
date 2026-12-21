import { expect, test } from 'bun:test'
import { mkdtemp, readdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { replaceLocalToken } from '../src/auth.ts'
import { StudyError } from '../src/contracts.ts'

async function temporaryEnv(run: (path: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'momo-test-'))
  const path = join(dir, '.env.local')
  try {
    await writeFile(path, 'OTHER=keep\r\nMAIMEMO_API_TOKEN=previous\r\n')
    await run(path)
    expect(await readdir(dir)).toEqual(['.env.local'])
  } finally {
    await unlink(path)
    await rmdir(dir)
  }
}
test('通过验证后只替换凭证，保留其他设置和换行', async () => {
  await temporaryEnv(async (path) => {
    await replaceLocalToken(path, 'new-sample', async (value) => {
      expect(value).toBe('new-sample')
      expect(await readFile(path, 'utf8')).toContain('previous')
    })
    expect(await readFile(path, 'utf8')).toBe('OTHER=keep\r\nMAIMEMO_API_TOKEN=new-sample\r\n')
  })
})
test('换新时遇到拒绝、超时或无效输入，原文件保持不变', async () => {
  await temporaryEnv(async (path) => {
    const original = await readFile(path, 'utf8')
    for (const code of ['UPSTREAM_AUTH', 'UPSTREAM_FORBIDDEN', 'TIMEOUT'] as const) {
      await expect(
        replaceLocalToken(path, 'new-sample', async () => {
          throw new StudyError(code)
        }),
      ).rejects.toMatchObject({ code })
    }
    for (const invalid of ['', 'invalid\nMORE=1', 'bad#value'])
      await expect(replaceLocalToken(path, invalid, async () => {})).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    expect(await readFile(path, 'utf8')).toBe(original)
  })
})
test('验证期间有其他修改时不覆盖，重复配置也不改动', async () => {
  await temporaryEnv(async (path) => {
    const duplicate = 'MAIMEMO_API_TOKEN=a\nMAIMEMO_API_TOKEN=b'
    await expect(
      replaceLocalToken(path, 'new-sample', async () => {
        await writeFile(path, duplicate)
      }),
    ).rejects.toThrow()
    await expect(replaceLocalToken(path, 'new-sample', async () => {})).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    expect(await readFile(path, 'utf8')).toBe(duplicate)
  })
})
