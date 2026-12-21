import { publicError } from './contracts.ts'
import { beijingDate } from './dates.ts'
import { captureSnapshot, type HistoryStore, type Snapshot } from './history.ts'
import type { RecordReader } from './records.ts'
import type { StudyReader } from './study.ts'

const privateHeaders = {
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
}
const headers = { ...privateHeaders, 'content-type': 'text/html; charset=utf-8' }

function page(rows: Snapshot[], now: Date) {
  const recent = rows.at(-1)
  const week = Array.from({ length: 7 }, (_, i) => beijingDate(now, i - 6))
  const byDate = new Map(rows.map((r) => [r.date, r]))
  const first = rows[0]?.date
  const gaps = week.slice(0, -1).filter((date) => first && date > first && !byDate.has(date))
  const today = byDate.get(beijingDate(now))
  const status = !today
    ? '今天还没有快照。打开墨墨同步后，可以手动保存。'
    : today.coverage === 'partial'
      ? '今天的词表或首次反馈不全。同步后可以重新保存。'
      : '今天已保存。之后又背了词，可以同步后再保存一次。'
  const max = Math.max(1, ...week.map((d) => byDate.get(d)?.finished ?? 0))
  const bars = week
    .map((date) => {
      const r = byDate.get(date)
      const height = r ? Math.round((100 * r.finished) / max) : 0
      return `<div><strong>${r?.finished ?? '—'}</strong><div class="bar"><i style="height:${height}%"></i></div><small>${date.slice(5).replace('-', '/')}</small></div>`
    })
    .join('')
  const body = rows
    .slice()
    .reverse()
    .map(
      (r) =>
        `<tr><td>${r.date}</td><td>${r.finished} / ${r.total}</td><td>${Math.floor(r.studyTimeMs / 60000)} 分 ${Math.floor(r.studyTimeMs / 1000) % 60} 秒</td><td>${r.weak.filter((w) => w.feedback === 'FORGET').length}</td><td>${r.weak.filter((w) => w.feedback === 'VAGUE').length}</td><td>${r.tomorrowCount}</td></tr>`,
    )
    .join('')
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>学习历史 · Momo Connector</title>
  <style>
  *{box-sizing:border-box}body{margin:0;background:#f6f7f2;color:#163b34;font:16px/1.65 system-ui,sans-serif;font-variant-numeric:tabular-nums}
  main{max-width:54rem;margin:4vh auto;padding:clamp(16px,4vw,40px)}
  a{color:#1c644b}h1{font-size:2rem;letter-spacing:-.05em;margin:1rem 0 .2rem}h2{font-size:1.12rem;margin:0 0 1rem}
  p,small{color:#46655c}p{margin:.35rem 0 1rem}section{padding:1.5rem 0;border-top:1px solid #ccd8d1}
  .week{display:grid;grid-template-columns:repeat(7,1fr);gap:4px;text-align:center;margin:1rem 0}
  .bar{height:110px;width:55%;max-width:46px;border-radius:5px;background:#e2eae1;display:flex;align-items:end;margin:.4rem auto;overflow:hidden}
  i{background:#1a7559;width:100%;border-radius:5px}.scroll{overflow:auto}
  table{width:100%;white-space:nowrap;font-size:.9rem;border-collapse:collapse;text-align:right}
  th,td{padding:.65rem;border-bottom:1px solid #dce5dd}th:first-child,td:first-child{text-align:left;padding-left:0}
  .actions{display:flex;flex-wrap:wrap;gap:.65rem;align-items:center}
  button,.actions a{font:inherit;font-size:.92rem;cursor:pointer;padding:.6rem 1rem;border-radius:9px;background:white;border:1px solid #c1d1c7;color:#164936;text-decoration:none}
  #save{color:white;background:#125d46;border-color:#125d46}#erase,#confirm{color:#a33830}
  button:disabled{opacity:.6}dialog{border:1px solid #c1d1c7;border-radius:14px;max-width:min(92vw,400px);padding:24px;color:inherit}
  dialog::backdrop{background:#173c3366}output{display:block;margin-top:.5rem}strong{font-size:.95rem}
  </style><main><a href="/">Momo Connector</a>
  <h1>学习历史</h1>
  ${recent ? `<p>最近采集于 ${recent.date} ${new Date(Date.parse(recent.capturedAt) + 28800000).toISOString().slice(11, 16)}（北京时间），墨墨的同步时间未知。</p>` : ''}
  <p>${status} <a href="#save">管理快照</a></p>
  ${gaps.length ? `<p>缺少 ${gaps.map((d) => d.slice(5)).join('、')} 的快照。请检查定时任务的运行记录。过去的日期无法补采。</p>` : ''}
  <section><h2>近七天完成词数</h2><div class="week">${bars}</div>
  <small>横线表示当天没有采集。每次保存都会更新当天的记录。</small></section>
  ${body ? `<section><h2>每日记录</h2><div class="scroll"><table><thead><tr><th>日期</th><th>完成 / 计划</th><th>学习时长</th><th>忘记</th><th>模糊</th><th>次日预计复习</th></tr></thead><tbody>${body}</tbody></table></div><p><small>忘记和模糊按已完成词的首次反馈统计。词表可能不全，次日安排也会随学习进度变化。</small></p></section>` : ''}
  <section><h2>管理快照</h2><p>仅保留最近 90 天。导出的 JSON 包含首次忘记或模糊的词，请妥善保管。</p>
  <div class="actions"><button id="save">保存今日快照</button><a href="/history/export" download>导出 JSON</a><button id="erase">清除历史</button></div>
  <output role="status"></output></section>
  <dialog><h2>清除全部学习快照？</h2><p>清除后无法在这里恢复。墨墨中的记录不会改变，之后的定时采集仍会继续。</p><div class="actions"><button id="cancel">取消</button><button id="confirm">确认清除全部快照</button></div></dialog></main>
  <script>
  const el=id=>document.getElementById(id),dialog=document.querySelector('dialog'),statusBox=document.querySelector('output')
  async function submit(action){
    document.querySelectorAll('button').forEach(b=>b.disabled=true)
    statusBox.textContent='处理中…'
    try{
      const res=await fetch('/history/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-Momo-Action':action},body:JSON.stringify({confirm:action})})
      if(res.ok){location.reload();return}
      const err=await res.json()
      statusBox.textContent=(err.message||'操作失败，请检查登录状态。')+
        (err.code?'（'+err.code+'）':'')+
        (err.retryAfterSeconds?' 建议等 '+err.retryAfterSeconds+' 秒再试。':'')
    }catch{statusBox.textContent='未能确认结果，请刷新后检查。'}
    document.querySelectorAll('button').forEach(b=>b.disabled=false)
  }
  el('save').onclick=()=>submit('capture')
  el('erase').onclick=()=>dialog.showModal()
  el('cancel').onclick=()=>dialog.close()
  el('confirm').onclick=()=>{dialog.close();submit('delete')}
  </script></html>`
}

export async function historyPage(
  req: Request,
  store: HistoryStore,
  reader: StudyReader & RecordReader,
) {
  const url = new URL(req.url)
  const action = url.pathname.slice('/history'.length)
  const now = new Date()
  try {
    if ((action === '' || action === '/export') && req.method === 'GET') {
      const rows = await store.range(beijingDate(now, -89), beijingDate(now))
      if (action === '/export')
        return Response.json(
          { version: 1, timeZone: 'Asia/Shanghai', snapshots: rows },
          {
            headers: {
              ...privateHeaders,
              'content-disposition': 'attachment; filename="momo-history.json"',
            },
          },
        )
      return new Response(page(rows, now), { headers })
    }
    if (req.method !== 'POST' || !['/capture', '/delete'].includes(action))
      return new Response(null, { status: 405 })
    if (
      req.headers.get('origin') !== url.origin ||
      req.headers.get('content-type') !== 'application/json' ||
      req.headers.get('x-momo-action') !== action.slice(1)
    )
      return new Response(null, { status: 403 })
    const body = await req.json().catch(() => null)
    if (body?.confirm !== action.slice(1) || Object.keys(body).length !== 1)
      return new Response(null, { status: 400 })
    if (action === '/delete') {
      await store.clear()
      return Response.json({ cleared: true }, { headers: privateHeaders })
    }
    return Response.json(await captureSnapshot(reader, store, {}), { headers: privateHeaders })
  } catch (error) {
    return Response.json(publicError(error), { status: 503, headers: privateHeaders })
  }
}
