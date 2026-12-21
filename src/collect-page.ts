export function collectPage(): Response {
  const nonce = crypto.randomUUID()
  return new Response(html.replaceAll('__nonce__', nonce), {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'private, no-store',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      'content-security-policy': `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; connect-src 'self'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'`,
    },
  })
}

const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>生词收集 · Momo Connector</title>
<style nonce="__nonce__">
*{box-sizing:border-box}body{margin:0;background:#f6f7f2;color:#163b34;font:16px/1.65 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:48rem;margin:3vh auto;padding:clamp(16px,4vw,40px)}
a{color:#1c644b}h1{font-size:2rem;letter-spacing:-.05em;margin:.5rem 0}h2{font-size:1.15rem;margin:.8rem 0}
p,small{color:#46655c}p{margin:.35rem 0 1rem}output{display:block;color:#81501b}
header,.actions{display:flex;flex-wrap:wrap;align-items:center;gap:.7rem}header{justify-content:space-between}
button{cursor:pointer;border:1px solid #c1d1c7;border-radius:9px;padding:.65rem 1rem;color:#164936;background:white;font:inherit}
button:disabled{opacity:.55;cursor:default}.primary{color:white;background:#125d46;border-color:#125d46}
#list{display:grid;gap:.5rem;margin-bottom:1rem}#list button{text-align:left}
#list button[aria-pressed=true]{background:#e1eee5;border-color:#125d46}
article,dialog{padding:clamp(16px,4vw,26px);border:1px solid #ccd8d1;border-radius:14px;background:white;color:inherit}
dialog{width:min(92vw,32rem);max-height:90dvh}dialog::backdrop{background:#173c3388}
.words{display:flex;flex-wrap:wrap;gap:.4rem;margin:.4rem 0 1rem}
span{padding:.2rem .6rem;background:#f2f4ef;border-radius:6px;white-space:pre-wrap}
.new span{background:#e1eee5}.warning{color:#81501b}small{display:block;font-variant-numeric:tabular-nums}
</style>
<main>
<header><a href="/">Momo Connector</a><button id="refresh">刷新列表</button></header>
<h1>生词收集</h1>
<p>在聊天里生成预览，再到这里核对。每份预览保留 10 分钟，只有你确认后才会写入墨墨。</p>
<output id="result"></output>
<h2>待确认的预览</h2>
<p id="state" role="status"></p>
<div id="list"></div>
<article id="panel" hidden>
  <div id="details"></div>
  <div class="actions"><button id="review" class="primary">核对并继续</button><button id="cancel">取消这份预览</button></div>
</article>
<dialog id="dialog" aria-labelledby="question">
  <h2 id="question">确认写入墨墨？</h2>
  <div id="summary"></div>
  <div class="actions"><button id="back" autofocus>返回检查</button><button id="confirm" class="primary">确认写入</button></div>
</dialog>
</main>
<script nonce="__nonce__">
const el = id => document.getElementById(id)
const dialog = el('dialog')
let previews = [], selected = null, busy = false
function line(parent, tag, text, style = '') {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = style
  parent.append(node)
  return node
}
function label(p) {
  return (p.mode === 'create' ? '新建' : '追加到') + '「' + p.title + '」'
}
function describe(parent, p) {
  parent.replaceChildren()
  line(parent, 'strong', label(p) + ' · 未发布')
  if (p.mode === 'append') {
    line(parent, 'small', '词本编号 ' + p.notepadId)
    line(parent, 'p', p.chapter === null ? '文本模式，追加到末尾。' : '追加到末章「' + p.chapter + '」')
    line(parent, 'p', '追加时会先读取词本，再更新整本。请勿同时编辑，以免改动被覆盖。', 'warning')
  } else {
    line(parent, 'p', '会新建一个未发布的云词本。')
  }
  for (const [title, words] of [['新增',p.add],['跳过已有词',p.existing],['跳过重复词',p.duplicates]]) {
    line(parent, 'strong', title + ' · ' + words.length)
    const row = line(parent, 'div', '', words === p.add ? 'words new' : 'words')
    for (const word of words) line(row, 'span', word)
  }
  line(parent, 'p', '到期时间 ' + new Date(p.expiresAt).toLocaleString('zh-CN') + '（本机时间）')
}
function available() {
  return !busy && selected && Date.parse(selected.expiresAt) > Date.now()
}
function checkExpiry() {
  if (!selected) return
  const expired = !available()
  el('review').disabled = el('confirm').disabled = expired || !selected.add.length
  el('cancel').disabled = expired
  if (expired) {
    dialog.close()
    el('state').textContent = '这份预览已过期，请重新生成。'
  }
}
function clearSelection() {
  dialog.close()
  selected = null
  el('panel').hidden = true
  el('details').replaceChildren()
  el('summary').replaceChildren()
}
function choose(id) {
  if (busy) return
  clearSelection()
  selected = previews.find(p => p.id === id)
  for (const button of el('list').children) button.setAttribute('aria-pressed', String(button.value === selected?.id))
  if (!selected) {
    el('state').textContent = id ? '找不到这份预览，可能已处理或过期。' :
      previews.length ? '请选择一份预览。' : '暂无待确认的预览。'
    return
  }
  el('state').textContent = selected.add.length ? '' : '没有要新增的词。'
  describe(el('details'), selected)
  el('panel').hidden = false
  checkExpiry()
}
function start(message) {
  busy = true
  el('refresh').disabled = true
  clearSelection()
  previews = []
  el('list').replaceChildren()
  el('state').textContent = message
}
function finish() {
  busy = false
  el('refresh').disabled = false
}
async function load() {
  if (busy) return
  start('正在读取预览…')
  try {
    const response = await fetch('/collect/pending', {cache:'no-store',signal:AbortSignal.timeout(15000)})
    if (!response.ok) throw Error()
    previews = (await response.json()).previews
    for (const p of previews) {
      const button = line(el('list'), 'button', label(p) + ' · 新增 ' + p.add.length + ' 个')
      button.value = p.id
      button.onclick = () => choose(p.id)
    }
    finish()
    choose(location.hash.slice(1))
  } catch {
    start('暂时读不到预览，请手动刷新。')
    finish()
  }
}
async function submit(action) {
  if (!available() || (action === 'confirm' && (!dialog.open || !selected.add.length))) return
  const id = selected.id
  start(action === 'confirm' ? '正在写入…' : '正在取消…')
  el('result').textContent = ''
  try {
    const response = await fetch('/collect/' + action, {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(30000),
      headers:{'Content-Type':'application/json','X-Momo-Action':action},
      body:JSON.stringify({id,confirm:action})
    })
    const data = await response.json()
    if (!response.ok || data.status !== (action === 'confirm' ? 'saved' : 'cancelled')) {
      if (!data.message) throw Error()
      el('result').textContent = data.message + ' 请先核对墨墨里的词本。'
      return
    }
    el('result').textContent = action === 'cancel' ? '已取消预览。' :
      '已写入未发布的词本。' + (data.notepadId ? '词本编号 ' + data.notepadId : '')
    if (location.hash === '#' + id) history.replaceState(null,'',location.pathname + location.search)
  } catch {
    el('result').textContent = '无法确认操作结果。请先到墨墨核对词本，避免重复写入。'
    return
  } finally {
    el('state').textContent = ''
    finish()
  }
  await load()
}
el('refresh').onclick = load
el('review').onclick = () => {
  if (!available() || !selected.add.length) return
  describe(el('summary'), selected)
  el('confirm').textContent = selected.mode === 'create' ? '确认新建并写入' : '确认追加'
  dialog.showModal()
}
el('back').onclick = () => dialog.close()
el('confirm').onclick = () => submit('confirm')
el('cancel').onclick = () => submit('cancel')
window.onhashchange = () => choose(location.hash.slice(1))
setInterval(checkExpiry, 1000)
load()
</script></html>`
