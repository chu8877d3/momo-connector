import { z } from 'zod'
import { StudyError } from './contracts.ts'
import type { Database } from './history-store.ts'
import type { MaterialReader } from './materials.ts'
import type { Book, BookContent, NotepadClient } from './notepad-client.ts'

const spelling = z
  .string()
  .max(80)
  .regex(/^ *[a-zA-Z]+(?:[ '’-]+[a-zA-Z]+)* *$/)
const bookId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
// JSON Schema 不保留正则的 u 标志，部分客户端会误拒含 C 或 p 的标题。
const title = z
  .string()
  .min(1)
  .max(60)
  .refine((value) => value.trim().length > 0 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value))
export const previewInput = z.strictObject({
  words: z.array(spelling).min(1).max(50),
  title: title.optional().describe('新建未发布的词本时填写标题。'),
  notepadId: bookId.optional().describe('追加时填写已有未发布词本的编号。'),
})
const fields = {
  mode: z.enum(['create', 'append']),
  title: z.string(),
  notepadId: bookId.nullable(),
  chapter: z.string().nullable(),
  add: z.array(spelling),
  existing: z.array(spelling),
  duplicates: z.array(spelling),
}
const saved = z.strictObject({
  ...fields,
  id: z.uuid(),
  expiresAt: z.iso.datetime(),
  revision: z.string(),
})
export const previewOutput = z.strictObject({
  ...fields,
  id: z.uuid().nullable(),
  expiresAt: z.iso.datetime().nullable(),
  status: z.enum(['pending', 'unchanged']),
  confirmUrl: z.string().nullable(),
})
type Saved = z.infer<typeof saved>
const clean = (s: string) => s.trim().replace(/\s+/g, ' ')
const key = (s: string) => clean(s).normalize('NFKC').toLowerCase().replaceAll('’', "'")
const lifetime = 600_000

async function digest(value: unknown) {
  const hash = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify(value)),
  )
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
}

function group(words: string[], book?: Book) {
  const known = new Set(book?.words.map(key))
  const seen = new Set<string>()
  const add: string[] = [],
    existing: string[] = [],
    duplicates: string[] = []
  for (const word of words.map(clean)) {
    const normalized = key(word)
    if (seen.has(normalized)) duplicates.push(word)
    else if (known.has(normalized)) existing.push(word)
    else add.push(word)
    seen.add(normalized)
  }
  return { add, existing, duplicates }
}

function lastChapter(book: Book) {
  if (!book.content.startsWith('#')) return null
  return (
    book.content
      .split(/\r?\n/)
      .filter((line) => line.startsWith('#'))
      .at(-1)
      ?.slice(1)
      .trim() ?? ''
  )
}

function buildContent(p: Saved, book?: Book): BookContent {
  const original = book?.content ?? '#生词'
  const newline = original.includes('\r\n') ? '\r\n' : '\n'
  const separator = original.length && !original.endsWith('\n') ? newline : ''
  return {
    title: p.title,
    brief: book?.brief ?? '',
    tags: book?.tags ?? [],
    status: 'UNPUBLISHED',
    content: original + separator + p.add.join(newline),
  }
}

function decode(value: unknown) {
  const row = value as { payload: string }
  return saved.parse(JSON.parse(row.payload))
}
function visible({ revision: _, ...rest }: Saved) {
  return rest
}

export async function prunePreviews(db: Database, now: Date) {
  await db.prepare('DELETE FROM notepad_previews WHERE expires_at<=?').bind(now.toISOString()).run()
}

export function collection(
  client: NotepadClient,
  reader: Pick<MaterialReader, 'notepads'>,
  db: Database,
  token: string | undefined,
  origin: string,
  now = () => new Date(),
) {
  async function scope() {
    if (!token?.trim()) throw new StudyError('NOT_CONFIGURED')
    await prunePreviews(db, now())
    return digest(token.trim())
  }
  async function query(sql: string, ...args: string[]) {
    const { results } = await db
      .prepare(sql)
      .bind(...args)
      .all()
    return results
  }
  async function checkTitle(name: string) {
    for (let offset = 0; offset < 100; offset += 10) {
      const { items } = await reader.notepads(10, offset)
      if (items.some((b) => key(b.title) === key(name))) throw new StudyError('BOOK_EXISTS')
      if (items.length < 10) return
    }
    throw new StudyError('PREVIEW_UNAVAILABLE')
  }
  async function preview(input: unknown): Promise<z.infer<typeof previewOutput>> {
    const parsed = previewInput.safeParse(input)
    if (!parsed.success) throw new StudyError('INVALID_INPUT')
    const { title, notepadId, words } = parsed.data
    if ((title === undefined) === (notepadId === undefined)) throw new StudyError('INVALID_INPUT')
    const owner = await scope()
    const book = notepadId ? await client.read(notepadId) : undefined
    const name = book?.title ?? title?.trim() ?? ''
    if (!book) await checkTitle(name)
    const values = {
      mode: book ? ('append' as const) : ('create' as const),
      title: name,
      notepadId: notepadId ?? null,
      chapter: book ? lastChapter(book) : '生词',
      ...group(words, book),
    }
    if (!values.add.length)
      return { ...values, status: 'unchanged', id: null, expiresAt: null, confirmUrl: null }
    const id = crypto.randomUUID()
    const expiresAt = new Date(now().getTime() + lifetime).toISOString()
    const entry = saved.parse({
      ...values,
      id,
      expiresAt,
      revision: book ? await digest(book) : '',
    })
    const target = await digest([owner, values.mode, notepadId ?? key(name)])
    const inserted = await query(
      'INSERT INTO notepad_previews (id,scope,target,expires_at,payload) VALUES (?,?,?,?,?) ON CONFLICT(target) DO NOTHING RETURNING id',
      id,
      owner,
      target,
      expiresAt,
      JSON.stringify(entry),
    )
    if (!inserted.length) throw new StudyError('PREVIEW_BUSY')
    return { ...visible(entry), status: 'pending', confirmUrl: `${origin}/collect#${id}` }
  }
  async function pending() {
    const owner = await scope()
    const rows = await query(
      'SELECT payload FROM notepad_previews WHERE scope=? AND expires_at>? AND payload IS NOT NULL ORDER BY expires_at DESC',
      owner,
      now().toISOString(),
    )
    return rows.map((row) => visible(decode(row)))
  }
  async function cancel(id: string) {
    const owner = await scope()
    const rows = await query(
      'DELETE FROM notepad_previews WHERE id=? AND scope=? AND expires_at>? AND payload IS NOT NULL RETURNING id',
      id,
      owner,
      now().toISOString(),
    )
    if (!rows.length) throw new StudyError('PREVIEW_EXPIRED')
    return { status: 'cancelled' }
  }
  async function confirm(id: string) {
    const owner = await scope()
    const where = ' WHERE id=? AND scope=? AND expires_at>? AND payload IS NOT NULL'
    const [row] = await query(
      `SELECT payload FROM notepad_previews${where}`,
      id,
      owner,
      now().toISOString(),
    )
    if (!row) throw new StudyError('PREVIEW_EXPIRED')
    const p = decode(row)
    if (p.id !== id || !p.add.length) throw new StudyError('PREVIEW_UNAVAILABLE')
    // 先原子地取走预览。保留目标占位，避免另一个窗口同时确认或重新预览。
    const claimed = await query(
      `UPDATE notepad_previews SET payload=NULL,expires_at=?${where} RETURNING id`,
      new Date(now().getTime() + lifetime).toISOString(),
      id,
      owner,
      now().toISOString(),
    )
    if (!claimed.length) throw new StudyError('PREVIEW_EXPIRED')
    let uncertain = false
    try {
      const book = p.notepadId ? await client.read(p.notepadId) : undefined
      if (book) {
        if ((await digest(book)) !== p.revision) throw new StudyError('BOOK_CHANGED')
      } else await checkTitle(p.title)
      const content = buildContent(p, book)
      if (now().toISOString() >= p.expiresAt) throw new StudyError('PREVIEW_EXPIRED')
      uncertain = true
      const notepadId = book ? await client.update(book.id, content) : await client.create(content)
      const result = await client.read(notepadId)
      const parsed = new Set(result.words.map(key))
      if (
        result.id !== notepadId ||
        result.title !== content.title ||
        result.content !== content.content ||
        result.brief !== content.brief ||
        JSON.stringify(result.tags) !== JSON.stringify(content.tags) ||
        ![...p.add, ...(book?.words ?? [])].every((word) => parsed.has(key(word)))
      )
        throw new StudyError('WRITE_UNCERTAIN')
      uncertain = false
      return { status: 'saved', notepadId }
    } catch (error) {
      if (uncertain) throw new StudyError('WRITE_UNCERTAIN')
      throw error
    } finally {
      if (!uncertain)
        await db
          .prepare('DELETE FROM notepad_previews WHERE id=? AND scope=?')
          .bind(id, owner)
          .run()
          .catch(() => {})
    }
  }
  return { preview, pending, confirm, cancel }
}
export type Collection = ReturnType<typeof collection>
