import { timingSafeEqual } from 'node:crypto'
import { createMcpHandler } from '@modelcontextprotocol/server'
import type { Collection } from './collection.ts'
import { collectionRoute } from './collection-route.ts'
import type { HistoryStore } from './history.ts'
import { historyPage } from './history-page.ts'
import { createServer } from './mcp.ts'

type Reader = Parameters<typeof createServer>[0]
interface Access {
  origin: string
  token: string
  admin?: string
}

function authorized(header: string | null, scheme: string, expected: string) {
  const [kind, credential, extra] = header?.split(' ') ?? []
  if (kind?.toLowerCase() !== scheme || !credential || extra !== undefined) return false
  const received = Buffer.from(credential)
  const key = Buffer.from(expected)
  return received.length === key.length && timingSafeEqual(received, key)
}

export function httpHandler(
  reader: Reader,
  store: HistoryStore | undefined,
  access: Access,
  collect?: Collection,
) {
  const mcp = createMcpHandler(
    () => createServer(reader, store, access.admin && store ? collect?.preview : undefined),
    {
      legacy: 'stateless',
      logger: {},
      maxRequestBodySize: 512 * 1024,
    },
  )
  const expectedHost = new URL(access.origin).host
  const admin = access.admin && Buffer.from(`momo:${access.admin}`).toString('base64')
  async function route(request: Request) {
    const url = new URL(request.url)
    const path = url.pathname
    if (path === '/healthz' && request.method === 'GET') return new Response('ok')
    const origin = request.headers.get('origin')
    if (
      request.headers.get('host')?.toLowerCase() !== expectedHost ||
      (origin !== null && origin !== access.origin)
    )
      return new Response(null, { status: 403 })
    const isMcp = path === '/mcp'
    const isCollection = collect && (path === '/collect' || path.startsWith('/collect/'))
    const management =
      store &&
      admin &&
      (isCollection ||
        path === '/history' ||
        path === '/history/export' ||
        path === '/history/capture' ||
        path === '/history/delete')
    if (path === '/' && admin && store)
      return new Response(null, { status: 302, headers: { location: '/history' } })
    if (!isMcp && !management) return new Response(null, { status: 404 })
    const header = request.headers.get('authorization')
    if (
      isMcp
        ? !authorized(header, 'bearer', access.token)
        : !admin || !authorized(header, 'basic', admin)
    ) {
      return new Response(null, {
        status: 401,
        headers: {
          'www-authenticate': isMcp ? 'Bearer realm="momo"' : 'Basic realm="momo-history"',
        },
      })
    }
    if (isMcp && request.method !== 'POST')
      return new Response(null, { status: 405, headers: { allow: 'POST' } })
    // 反向代理只需保留 Host。以配置的外部来源校验管理页请求，忽略转发头。
    const headers = new Headers(request.headers)
    headers.delete('authorization')
    const clean = new Request(access.origin + path, {
      method: request.method,
      headers,
      body: request.body,
      signal: request.signal,
    })
    if (isMcp) return mcp.fetch(clean)
    if (!store) return new Response(null, { status: 404 })
    if (isCollection && collect) return collectionRoute(clean, collect)
    return historyPage(clean, store, reader)
  }
  return {
    close: mcp.close,
    async fetch(request: Request) {
      try {
        const response = await route(request)
        response.headers.set('cache-control', 'private, no-store')
        response.headers.set('x-content-type-options', 'nosniff')
        response.headers.set('x-frame-options', 'DENY')
        return response
      } catch {
        return new Response(null, { status: 500 })
      }
    },
  }
}
