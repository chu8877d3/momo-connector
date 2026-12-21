import { createMcpHandler } from '@modelcontextprotocol/server'
import { collection } from './collection.ts'
import { collectionRoute } from './collection-route.ts'
import { historyPage } from './history-page.ts'
import { type Database, historyStore } from './history-store.ts'
import { createBookClient, createMaiMemo } from './maimemo.ts'
import { createServer } from './mcp.ts'

interface SiteEnv {
  DB?: Database
  MOMO_OWNER_DIGEST?: string
  MAIMEMO_API_TOKEN?: string
  MOMO_NOTEPAD_WRITES?: string
}

// 匿名发现只需要工具声明，不能拿到真实数据库。
const noAccess = async (): Promise<never> => {
  throw new Error()
}
const discoveryOnly = { range: noAccess, save: noAccess, clear: noAccess }

// 这两个身份头由 Sites 验证后写入。不要在允许外部请求自行设置身份头的入口使用。
async function isOwner(request: Request, env: SiteEnv) {
  const id = request.headers.get('oai-authenticated-user-id')?.trim()
  const email = request.headers.get('oai-authenticated-user-email')?.trim().toLowerCase()
  if (!id || !email || !env.MOMO_OWNER_DIGEST) return false
  const sum = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email))
  const digest = Array.from(new Uint8Array(sum), (n) => n.toString(16).padStart(2, '0')).join('')
  return digest === env.MOMO_OWNER_DIGEST
}

const page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Momo Connector</title>
<style>
body{margin:0;background:#f5f6f1;color:#173c33;font:1.03rem/1.8 system-ui,sans-serif}
main{max-width:34rem;margin:clamp(1rem,10vh,8rem) auto;padding:2rem}
h1{font-size:clamp(1.8rem,6vw,2.6rem);letter-spacing:-.045em;line-height:1.15;margin:.4em 0}
h2{font-size:1.1rem;margin:0}section{padding:1.15rem 0;border-top:1px solid #c8d5cc}
p{margin:.25rem 0;color:#406057}header{margin-bottom:2rem}
small{font-size:.9rem;color:#47685e}svg{display:block;margin-bottom:1.5rem}
</style><main><header>
<svg aria-hidden="true" width="48" height="48" viewBox="0 0 48 48">
<rect width="48" height="48" rx="13" fill="#145b49"/>
<path d="M10 14q7-1 14 4 7-5 14-4v20q-7-1-14 3-7-4-14-3zM24 18v19" fill="none" stroke="#e5f7d3" stroke-width="2.3" stroke-linejoin="round"/></svg>
<h1>Momo Connector</h1><p>在 ChatGPT 里选中这个插件，即可查询墨墨背单词的学习记录。</p></header>
<section><h2>今日进度</h2><p>查看完成数、剩余词数和学习时长。</p></section>
<section><h2>今日词表</h2><p>按新学或复习筛选，也可以找出今天第一次选了「忘记」或「模糊」的词。</p></section>
<section><h2>学习概览</h2><p>一起看今日进度、计划中的词数和顽固词数。</p></section>
<section><h2>学习记录</h2><p>查一个词学过几次，或按标签、最近反馈和学习日期挑词练习。</p></section>
<section><h2>复习安排</h2><p>从明天起最多查 30 天。每个词只统计下一次复习。</p></section>
<section><h2>云词本和个人笔记</h2><p>按章节查看词本里的单词，也可以查自己写过的释义、例句和助记。</p></section>
<section><h2>英语练习</h2><p>把今天忘记的词和熟悉的词搭配起来练习造句。换一组时，可以跳过刚练过的词。</p></section>
<!--history-->
<!--collect-->
<section><small>仅本人可用 · 非官方项目<br>如果数据和 App 对不上，请先打开墨墨并同步。</small></section></main></html>`

export default {
  async fetch(request: Request, env: SiteEnv = {}) {
    const path = new URL(request.url).pathname
    const enabled = env.DB && env.MOMO_NOTEPAD_WRITES === '1'
    const service = (db: Database) =>
      collection(
        createBookClient(env.MAIMEMO_API_TOKEN),
        createMaiMemo(env.MAIMEMO_API_TOKEN),
        db,
        env.MAIMEMO_API_TOKEN,
        new URL(request.url).origin,
      )
    if (enabled && env.DB && (path === '/collect' || path.startsWith('/collect/'))) {
      if (!(await isOwner(request, env))) return new Response(null, { status: 403 })
      return collectionRoute(request, service(env.DB))
    }
    if (path === '/' && request.method === 'GET')
      return new Response(
        page
          .replace(
            '<!--collect-->',
            enabled
              ? '<section><h2><a style="color:inherit" href="/collect" target="_blank" rel="noopener">收集生词 ↗</a></h2><p>在聊天中生成预览。打开确认页核对词本和新增的词，确认后才会写入墨墨。</p></section>'
              : '',
          )
          .replace(
            '<!--history-->',
            env.DB
              ? '<section><h2><a style="color:inherit" href="/history">学习历史 ↗</a></h2><p>查看近七天的变化，保存、导出或清除最近 90 天的快照。在聊天里还能把本周学习情况和未来七天的复习安排放在一起看。</p></section>'
              : '',
          ),
        { headers: { 'content-type': 'text/html; charset=utf-8' } },
      )
    if (env.DB && (path === '/history' || path.startsWith('/history/'))) {
      if (!(await isOwner(request, env))) return new Response(null, { status: 403 })
      return historyPage(request, historyStore(env.DB), createMaiMemo(env.MAIMEMO_API_TOKEN))
    }
    if (path !== '/mcp') return new Response(null, { status: 404 })
    if (request.method !== 'POST') return new Response(null, { status: 405 })
    const owner = await isOwner(request, env)
    // Sites 刷新工具清单时可能没有登录身份。这条路径不给客户端加载墨墨凭证。
    if (!owner) {
      const rpc = await request
        .clone()
        .json()
        .catch(() => null)
      if (rpc?.method !== 'server/discover' && rpc?.method !== 'tools/list')
        return new Response(null, { status: 403 })
    }
    const handler = createMcpHandler(
      () =>
        createServer(
          createMaiMemo(owner ? env.MAIMEMO_API_TOKEN : undefined),
          env.DB ? (owner ? historyStore(env.DB) : discoveryOnly) : undefined,
          enabled && env.DB ? (owner ? service(env.DB).preview : noAccess) : undefined,
        ),
      { legacy: 'reject' },
    )
    try {
      const response = await handler.fetch(request)
      const headers = new Headers(response.headers)
      headers.set('cache-control', 'private, no-store')
      return new Response(response.body, { status: response.status, headers })
    } catch {
      return new Response(null, { status: 500 })
    }
  },
}
