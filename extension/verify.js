import { readReceipts, verifySelected, VerificationError } from './verify-core.js'
import { demoDirectory } from './verify-demo.js'

const $ = id => document.getElementById(id)
const el = (tag, cls, text) => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}
function glyph(id) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns,'svg')
  svg.setAttribute('class','icon')
  svg.setAttribute('aria-hidden','true')
  const use = document.createElementNS(ns,'use')
  use.setAttribute('href','#i-' + id)
  svg.append(use)
  return svg
}
function formatBytes(n) {
  if (n == null) return '—'
  if (n < 1024) return n + ' B'
  const power = Math.min(4,Math.floor(Math.log2(n)/10))
  return +(n / 1024 ** power).toFixed(2) + ' ' + ['B','KiB','MiB','GiB','TiB'][power]
}
function fileKind(name) {
  if (/实况/.test(name)) return 'live'
  if (/\.(mp4|webm|mov)$/i.test(name)) return 'video'
  if (/\.(jpg|jpeg|png|avif|heic|gif|webp)$/i.test(name)) return 'photo'
  return 'file'
}

const labels = {
  match:'历史一致', mismatch:'与清单不符', 'no-baseline':'无历史摘要', unstable:'读取时变化',
  missing:'文件缺失', unreadable:'读取失败', pending:'待写入', ready:'待核对'
}
const transient = new Set(['unstable','missing','unreadable'])
const pageSize = 40
let directory, isDemo = true, entries = [], selection = new Set(), completed = new Map()
let page = 0, expanded = new Set(), active, loading = false, cancelled = false
const busy = () => loading || !!active
const selectedRows = () => entries.filter(e => selection.has(e.name))
const retryNames = () => selectedRows().filter(e => transient.has(completed.get(e.name)?.status)).map(e => e.name)
function matching() {
  const query = $('query').value.trim().normalize('NFC').toLowerCase()
  return entries.filter(e => e.name.normalize('NFC').toLowerCase().includes(query))
}
function status(title,note) {
  $('status').textContent = title
  $('hint').textContent = note
}
function errorMessage(message = '') {
  $('error').textContent = message
  $('error').hidden = !message
}
function describe() {
  if (busy()) return
  if (cancelled) {
    status('核对已取消，本轮结果已丢弃。','保留了文件选择，可重新核对。')
  } else if (!directory) {
    status('尚未载入清单','请选择有效目录或查看合成示例。')
  } else if (completed.size) {
    const counts = {}
    for (const r of completed.values()) counts[r.status] = (counts[r.status] || 0) + 1
    const items = Object.keys(labels).filter(k => counts[k]).map(k => labels[k] + ' ' + counts[k])
    status('已核对 ' + completed.size + ' 项 · 各项最近结果','')
    items.forEach((text,i) => {
      if (i) $('hint').append('  ·  ')
      $('hint').append(el('span','subtotal',text))
    })
  } else {
    status('共 ' + entries.length + ' 项，已选择 ' + selection.size + ' 项',
      isDemo ? '点击「开始核对」体验等长替换、文件缺失和读取变化后的重试。' :
        '已载入清单。勾选文件并开始核对后才会读取媒体。')
  }
}

function controls() {
  const locked = busy()
  $('choose').disabled = $('sample').disabled = locked
  $('legacy').disabled = locked || !entries.some(e => !e.pending && !e.sha256)
  $('retry').hidden = locked || retryNames().length === 0
  $('start').hidden = $('legacy').hidden = !!active
  $('start').disabled = locked || !selection.size
  $('cancel').hidden = !active
  $('cancel').disabled = !!active?.signal.aborted
  $('progress').hidden = !active
  document.body.classList.toggle('running',!!active)
  const action = cancelled ? '重试所选' : completed.size ? '核对所选' : '开始核对'
  $('start').querySelector('span').textContent = action + ' (' + selection.size + ')'
  const subset = matching().filter(e => !e.pending)
  const selected = subset.filter(e => selection.has(e.name)).length
  $('all').disabled = locked || !subset.length
  $('all').checked = !!selected && selected === subset.length
  $('all').indeterminate = !!selected && selected < subset.length
  $('count').textContent = '显示 ' + matching().length + ' / ' + entries.length +
    ' 项　已选 ' + selection.size + ' 项 · ' + formatBytes(selectedRows().reduce((n,e) => n + e.bytes,0))
  describe()
}

function details(entry,result) {
  const tr = el('tr','detail')
  const cell = el('td')
  cell.colSpan = 6
  cell.append(el('p','',result?.reason || (entry.pending ? '归档未写完，本次跳过。' : '尚未核对当前文件。')))
  const dl = el('dl','hashes')
  const add = (term,value) => dl.append(el('dt','',term),el('dd','',value))
  add('历史摘要',entry.sha256 || '未记录')
  add('本次摘要',result?.observed?.sha256 || '未生成')
  if (result?.observed) {
    add('当前大小',result.observed.bytes.toLocaleString('zh-CN') + ' B')
    if (entry.modified !== undefined) add('修改时间',result.observed.modified === entry.modified ? '与清单一致' : '与清单不同')
  }
  cell.append(dl)
  tr.append(cell)
  return tr
}
function appendRow(entry) {
  const {name,bytes,sha256,pending} = entry
  const result = completed.get(name)
  const tr = el('tr','item')
  const cell = node => {
    const td = el('td')
    td.append(node)
    tr.append(td)
    return td
  }
  const box = el('input')
  box.type = 'checkbox'
  box.checked = selection.has(name)
  box.disabled = busy() || !!pending
  box.setAttribute('aria-label','选择 ' + name)
  box.onchange = () => {
    if (box.checked) selection.add(name)
    else selection.delete(name)
    controls()
  }
  cell(box)
  const title = el('button','fname')
  const kind = fileKind(name)
  const fileIcon = el('span','glyph ' + kind)
  fileIcon.append(glyph(kind))
  title.append(fileIcon,el('bdi','',name))
  cell(title)
  const size = cell(formatBytes(bytes))
  if (bytes != null) size.title = bytes + ' B'
  cell(el('span',sha256 ? 'digest' : 'muted',sha256 ? sha256.slice(0,10) + '…' : pending ? '—' : '未记录'))
  const key = pending ? 'pending' : result?.status || 'ready'
  cell(el('span','badge ' + key,labels[key]))
  const toggle = el('button','plain toggle')
  toggle.append(glyph('up'))
  toggle.setAttribute('aria-label','查看详情 ' + name)
  cell(toggle)
  $('rows').append(tr)
  let detail
  const disclosure = () => {
    const open = expanded.has(name)
    title.setAttribute('aria-expanded',String(open))
    toggle.setAttribute('aria-expanded',String(open))
    tr.classList.toggle('open',open)
    if (open) {
      detail = details(entry,result)
      tr.after(detail)
    } else detail?.remove()
  }
  title.onclick = toggle.onclick = () => {
    if (expanded.has(name)) expanded.delete(name)
    else expanded.add(name)
    disclosure()
  }
  disclosure()
}

function render() {
  const list = matching()
  const pages = Math.max(1, Math.ceil(list.length / pageSize))
  page = Math.max(0, Math.min(page, pages - 1))
  $('rows').replaceChildren()
  list.slice(page * pageSize,(page + 1) * pageSize).forEach(appendRow)
  if (!list.length) {
    const td = el('td','empty',entries.length ? '没有匹配的文件' : '没有可核对的记录')
    td.colSpan = 6
    const tr = el('tr')
    tr.append(td)
    $('rows').append(tr)
  }
  $('page').textContent = (page+1) + ' / ' + pages
  $('pages').hidden = pages === 1
  $('back').disabled = page === 0
  $('forward').disabled = page === pages-1
  $('source').textContent = isDemo ? '合成示例' : '本机目录'
  $('sample').querySelector('span').textContent = isDemo ? '重置示例' : '清空并看示例'
  controls()
}

async function openSource(demo) {
  if (busy()) return
  errorMessage()
  loading = true
  render()
  try {
    if (!demo && typeof window.showDirectoryPicker !== 'function')
      throw new VerificationError('当前浏览器不支持只读目录选择。请在桌面 Chrome 的扩展程序选项中打开。')
    const root = demo ? demoDirectory() : await window.showDirectoryPicker({mode:'read'})
    // An unsuccessful new selection must not leave an old source ready to scan.
    directory = null
    isDemo = demo
    selection.clear()
    entries = []
    completed.clear()
    expanded.clear()
    page = 0
    cancelled = false
    $('query').value = ''
    status('正在读取清单…','尚未读取媒体')
    render()
    entries = await readReceipts(root)
    directory = root
    if (demo) selection = new Set(entries.filter(e => !e.pending).map(e => e.name))
  } catch (err) {
    if (err.name !== 'AbortError') errorMessage(err instanceof VerificationError ? err.message : '无法选择目录，请检查读取权限。')
  } finally {
    loading = false
    render()
  }
}

async function run(names) {
  if (busy() || !directory || !names.length) return
  errorMessage()
  active = new AbortController()
  const signal = active.signal
  cancelled = false
  // Only this batch is replaced. Other rows retain their last completed checks.
  for (const name of names) completed.delete(name)
  $('progress').value = 0
  status('正在核对 ' + names.length + ' 项','正在复核原清单…')
  const positions = new Map(names.map((name,i) => [name,i]))
  render()
  try {
    const rows = await verifySelected(directory,entries,names,{signal,onProgress({name,pass,loaded,total}) {
      const index = positions.get(name)
      const fraction = total ? loaded / total : 1
      $('progress').value = ((pass - 1) * names.length + index + fraction) / (2 * names.length)
      status('正在核对 ' + (index + 1) + ' / ' + names.length + ' · 第 ' + pass + ' 遍',
        name + ' · ' + formatBytes(loaded) + ' / ' + formatBytes(total))
    }})
    if (signal.aborted) cancelled = true
    else for (const row of rows) completed.set(row.name,row)
  } catch (err) {
    if (signal.aborted) cancelled = true
    else {
      completed.clear()
      errorMessage(err instanceof VerificationError ? err.message : '核对未完成，请重新选择目录。')
    }
  } finally {
    active = undefined
    render()
  }
}

$('all').onchange = () => {
  for (const entry of matching()) if (!entry.pending) {
    if ($('all').checked) selection.add(entry.name)
    else selection.delete(entry.name)
  }
  render()
}
$('legacy').onclick = () => {
  selection = new Set(entries.filter(e => !e.pending && !e.sha256).map(e => e.name))
  $('query').value = ''
  page = 0
  render()
}
$('guide-open').onclick = () => $('guide').showModal()
$('guide-close').onclick = () => $('guide').close()
$('back').onclick = () => { page--; render() }
$('forward').onclick = () => { page++; render() }
$('query').oninput = () => { page = 0; render() }
$('sample').onclick = () => openSource(true)
$('choose').onclick = () => openSource(false)
$('start').onclick = () => run(selectedRows().map(e => e.name))
$('retry').onclick = () => run(retryNames())
$('cancel').onclick = () => {
  active?.abort()
  $('cancel').disabled = true
  status('正在取消…','等待当前分块读取返回。')
}
openSource(true)
