import { expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { collectPage } from '../src/collect-page.ts'

const id = 'c8c57451-63cb-41d0-91dd-b162ce239023'
const preview = {
  id,
  mode: 'append',
  title: '<img src=x>',
  chapter: '第一章',
  notepadId: '123',
  add: ['pear'],
  existing: ['apple'],
  duplicates: ['pear'],
  expiresAt: '2099-01-01T00:00:00Z',
}

class Element {
  open = false
  hidden = true
  disabled = false
  textContent = ''
  children: Element[] = []
  onclick: () => unknown = () => undefined
  append(child: Element) {
    this.children.push(child)
  }
  replaceChildren() {
    this.children = []
  }
  close() {
    this.open = false
  }
  showModal() {
    this.open = true
  }
  setAttribute() {}
  text(): string {
    return this.textContent + this.children.map((c) => c.text()).join(' ')
  }
}

async function page(hash = `#${id}`, item = preview, fail = false) {
  const html = await collectPage().text()
  const controls = new Map(
    Array.from(html.matchAll(/id="([^"]+)"/g), (m) => [m[1], new Element()] as const),
  )
  const get = (key: string) => {
    const node = controls.get(key)
    if (!node) throw Error(key)
    return node
  }
  const calls: { url: string; init: RequestInit }[] = []
  const location = { hash }
  const script = html.match(/<script nonce="[^"]+">([\s\S]+)<\/script>/)?.[1]
  if (!script) throw Error()
  await runInNewContext(script, {
    document: { getElementById: get, createElement: () => new Element() },
    window: {},
    location,
    history: {
      replaceState: () => {
        location.hash = ''
      },
    },
    setInterval: () => undefined,
    AbortSignal,
    async fetch(url: string, init: RequestInit) {
      calls.push({ url, init })
      if (url === '/collect/pending')
        return Response.json({ previews: calls.length === 1 ? [item] : [] })
      if (fail) throw Error()
      return Response.json({ status: url === '/collect/confirm' ? 'saved' : 'cancelled' })
    },
  })
  return { get, calls }
}

test('预览页禁止缓存和嵌入，词本内容只按文本显示', async () => {
  const response = collectPage()
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
  const html = await response.text()
  const nonce = response.headers
    .get('content-security-policy')
    ?.match(/script-src 'nonce-([^']+)'/)?.[1]
  expect(html).toContain(`<script nonce="${nonce}">`)
  expect(html).not.toContain('innerHTML')
  const { get, calls } = await page()
  await get('confirm').onclick()
  expect(calls).toHaveLength(1)
  get('review').onclick()
  expect(get('dialog').open).toBe(true)
  expect(get('summary').text()).toBe(get('details').text())
  for (const label of ['未发布', '123', '第一章', 'pear', 'apple', '整本', '<img src=x>']) {
    expect(get('summary').text()).toContain(label)
  }
  get('back').onclick()
  await get('confirm').onclick()
  expect(calls).toHaveLength(1)
  get('review').onclick()
  await Promise.all([get('confirm').onclick(), get('confirm').onclick()])
  expect(calls.map((c) => c.url)).toEqual([
    '/collect/pending',
    '/collect/confirm',
    '/collect/pending',
  ])
  expect(calls[1]?.init).toMatchObject({
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Momo-Action': 'confirm' },
    body: JSON.stringify({ id, confirm: 'confirm' }),
  })
  expect(get('details').text()).toBe('')
  expect(get('summary').text()).toBe('')
})

test('无匹配链接不默认选中，手动选择后可以取消', async () => {
  const { get, calls } = await page(`#${id}?confirm=confirm`)
  expect(get('panel').hidden).toBe(true)
  await get('cancel').onclick()
  expect(calls).toHaveLength(1)
  get('list').children[0]?.onclick()
  await get('cancel').onclick()
  expect(calls[1]).toMatchObject({
    url: '/collect/cancel',
    init: {
      headers: { 'X-Momo-Action': 'cancel' },
      body: JSON.stringify({ id, confirm: 'cancel' }),
    },
  })
  expect(get('result').text()).toContain('已取消')
})

test('过期后无法提交或取消', async () => {
  const { get, calls } = await page(undefined, { ...preview, expiresAt: '2000-01-01T00:00:00Z' })
  expect(get('review').disabled).toBe(true)
  get('review').onclick()
  await get('confirm').onclick()
  await get('cancel').onclick()
  expect(calls).toHaveLength(1)
})

test('新建请求中断后提示核对，不自动重试', async () => {
  const { get, calls } = await page(undefined, { ...preview, mode: 'create' }, true)
  get('review').onclick()
  expect(get('confirm').text()).toContain('新建')
  await get('confirm').onclick()
  expect(get('result').text()).toContain('核对')
  expect(calls).toHaveLength(2)
})
