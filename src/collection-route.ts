import { z } from 'zod'
import { collectPage } from './collect-page.ts'
import type { Collection } from './collection.ts'
import { publicError, StudyError } from './contracts.ts'

const headers = {
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
}
export async function collectionRoute(req: Request, service: Collection) {
  const { origin, pathname } = new URL(req.url)
  if (pathname === '/collect' && req.method === 'GET') return collectPage()
  try {
    if (pathname === '/collect/pending' && req.method === 'GET')
      return Response.json({ previews: await service.pending() }, { headers })
    const action =
      pathname === '/collect/confirm' ? 'confirm' : pathname === '/collect/cancel' ? 'cancel' : null
    if (!action) return new Response(null, { status: 404 })
    if (req.method !== 'POST') return new Response(null, { status: 405 })
    if (
      req.headers.get('origin') !== origin ||
      req.headers.get('x-momo-action') !== action ||
      req.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json'
    )
      return new Response(null, { status: 403 })
    const body = z
      .strictObject({ id: z.uuid(), confirm: z.literal(action) })
      .safeParse(await req.json().catch(() => null))
    if (!body.success) throw new StudyError('INVALID_INPUT')
    return Response.json(await service[action](body.data.id), { headers })
  } catch (error) {
    const failure = publicError(
      error instanceof StudyError ? error : new StudyError('PREVIEW_UNAVAILABLE'),
    )
    return Response.json(failure, { headers, status: failure.code === 'INVALID_INPUT' ? 400 : 409 })
  }
}
