import {safeName, validReceipt, loadJSON, saveJSON, stat, receive, remember} from './files.js'

const owner = location.hash.slice(1)
const profile = 'https://www.douyin.com/user/' + owner
const reportName = '作品归档清单.json'
const $ = id => document.getElementById(id)
const sleep = ms => new Promise(resolve => setTimeout(resolve,ms))
const status = s => { $('state').textContent = s }
let base, running = false, paused = false
function guard() {
  if (paused) throw Error('已暂停，重新归档会检查清单并补缺')
}
$('stop').onclick = () => {
  paused = true
  $('stop').disabled = true
  status('正在暂停，请等待当前文件写入结束…')
}

async function snapshot(tab, cmd) {
  const [entry] = await chrome.scripting.executeScript({
    target: {tabId:tab}, world:'MAIN',
    func: command => window.__dyLocalArchiveRead?.(command) || null, args:[cmd]
  })
  return entry?.result
}
async function scan(tab) {
  let last = '', idle = Date.now(), state, reason
  let previousError
  while (Date.now() - idle < 30000) {
    guard()
    try { state = await snapshot(tab,'scroll'); previousError = '' }
    catch (e) { previousError = e.message; state = null }
    if (state?.changed || state?.blocked) {
      reason = state.blocked ? '页面要求验证' : '采集页已离开作者主页'
      break
    }
    if (state) {
      const sig = [state.pages, state.size, state.cardCount,state.scrollTop].join('/')
      if (sig !== last) { last = sig; idle = Date.now() }
      status('正在浏览作者的作品列表，已发现至少 ' + Math.max(state.size,state.cardCount) + ' 篇。')
      if (state.end) break
    }
    await sleep(850)
  }
  if (reason) throw Error(reason + '，已暂停。请检查采集页后重试')
  guard()
  let data
  try { data = await snapshot(tab,'collect') } catch {}
  if (!data?.posts || !data.cards) throw Error(reason || previousError || '读取作品列表失败，请检查采集标签页后重试')
  if (data.blocked || data.changed) throw Error('页面已变化或要求验证，已暂停')
  if (!data.end) reason ||= '未确认作品列表到底'
  if (data.rejected) reason ||= '列表含作者或作品身份无法核实的记录'
  const posts = new Map(data.posts.map(p => [p.id,p]))
  for (const [id, route] of data.cards) {
    const p = posts.get(id) || {id,title:'',media:[]}
    p.route = route
    posts.set(id,p)
  }
  const hint = String(data.count || '').trim()
  if (/^\d+$/.test(hint) && Number(hint) !== posts.size) reason ||= '主页标示 ' + hint + ' 篇，本次识别 ' + posts.size + ' 篇'
  return {posts, reason, nickname: data.posts.find(p => p.nickname)?.nickname || data.nickname,
    blocked: data.blocked, count: hint, ended:data.end}
}

function complete(p) {
  return p?.owner === owner && p.media?.length > 0 && p.media.every(s => s.urls?.length)
}
async function lookup(id, route) {
  const tab = await chrome.tabs.create({url:'https://www.douyin.com/' + route + '/' + id,active:false})
  let blocked = false
  try {
    const until = Date.now() + 18000
    do {
      guard()
      await sleep(750)
      let s
      try { s = await snapshot(tab.id,'detail') } catch { continue }
      if (s?.blocked) { blocked = true; throw Error('详情页要求验证') }
      if (s?.detail?.id === id && complete(s.detail)) return s.detail
    } while (Date.now() < until)
    throw Error('未取得作者、作品及完整媒体地址')
  } finally {
    if (!blocked) await chrome.tabs.remove(tab.id).catch(() => {})
  }
}
async function folderFor(nickname) {
  const key = 'folder:' + owner
  let folder = (await chrome.storage.local.get(key))[key]
  if (!folder) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(owner)))
    const tag = Array.from(digest.slice(0,8),v => v.toString(16).padStart(2,'0')).join('')
    folder = safeName(nickname || '抖音作者') + '_' + tag
    await chrome.storage.local.set({[key]:folder})
  }
  $('files').textContent = base.name + ' / ' + folder
  return base.getDirectoryHandle(folder,{create:true})
}
async function saveSlot(dir, book, p, slot, checkpoint) {
  const key = [p.id,slot.type,slot.index].join('_')
  const old = book.files[key]
  if (await validReceipt(dir,old)) return
  // An invalidated digest must not survive a failure before the new header arrives.
  // Let reserve() allocate a fresh name without claiming an existing file.
  if (old?.sha256 !== undefined) {
    delete book.files[key]
    await checkpoint()
  }
  const labels = {photo:'图',live:'实况',video:'视频'}
  const stem = safeName(p.title) + '_' + p.id + '_' + labels[slot.type] + String(slot.index).padStart(3,'0')
  async function reserve(ext) {
    const reserved = book.files[key]
    if (reserved?.pending && reserved.name.startsWith(stem + '.') && reserved.name.endsWith('.' + ext)) {
      const f = await stat(dir,reserved.name)
      if (!f || f.size === 0) return reserved.name
    }
    let n = 1, name = stem + '.' + ext
    while (await stat(dir,name)) name = stem + '_' + ++n + '.' + ext
    book.files[key] = {pending:true,name}
    await checkpoint()
    return name
  }
  let failure = '未取得媒体地址'
  for (const url of slot.urls) {
    guard()
    try {
      const saved = await receive(dir,url,slot,reserve)
      book.files[key] = saved
      await checkpoint()
      return
    } catch (e) { failure = e.message }
  }
  throw Error(failure)
}

async function archive() {
  const tab = await chrome.tabs.create({url:profile + '?showTab=post',active:true})
  const scanResult = await scan(tab.id)
  const {posts,nickname,reason,blocked} = scanResult
  // Keep an interrupted source page available for login or verification.
  if (!reason) await chrome.tabs.remove(tab.id).catch(() => {})
  const current = await chrome.tabs.getCurrent()
  if (current) await chrome.tabs.update(current.id,{active:true})
  guard()
  if (!posts.size) throw Error('未能识别作品。请查看作者主页是否可用')
  const dir = await folderFor(nickname)
  const book = await loadJSON(dir,reportName) || {version:1,owner,profile,files:{},posts:{}}
  if (book.owner !== owner || book.version !== 1 || !book.files || !book.posts)
    throw Error('作者文件夹中的清单与当前作者或格式不匹配')
  const run = {started:new Date().toISOString(),ended:scanResult.ended,listed:posts.size,
    countOnPage:scanResult.count, scanIssue:reason || '', completedPosts:0,issues:[],status:'进行中'}
  book.latest = run
  for (const p of posts.values()) {
    const route = p.route || (p.media.some(m => m.type === 'photo') ? 'note' : 'video')
    const record = book.posts[p.id] ||= {}
    record.title = p.title || record.title || ''
    record.url = 'https://www.douyin.com/' + route + '/' + p.id
  }
  await saveJSON(dir,reportName,book)
  let processed = 0
  $('progress').max = Math.max(1, posts.size)
  $('progress').hidden = false
  // Persist before starting the next slot so a restart can recover.
  let writes = Promise.resolve()
  const checkpoint = () => {
    writes = writes.then(() => saveJSON(dir,reportName,book))
    return writes
  }
  async function savePost(p) {
    const record = book.posts[p.id]
    status('正在保存，已处理 ' + processed + ' / ' + posts.size + ' 篇。\n' + (record.title || p.id))
    const issues = []
    guard()
    if (!complete(p)) {
      try {
        const detail = await lookup(p.id,p.route || 'video')
        const key = ({type,index}) => type + ':' + index
        const keys = new Set(detail.media.map(key))
        const missing = p.media.find(m => !keys.has(key(m)))
        if (missing) throw Error('详情缺少主页列出的媒体 ' + missing.type + ' ' + missing.index)
        p = detail
      }
      catch (e) {
        guard()
        if (e.message.includes('验证')) throw e
        issues.push(e.message)
      }
    }
    if (!complete(p) && !issues.length) issues.push('作品或媒体资料不完整')
    if (p.owner === owner) {
      record.title = p.title || record.title
      record.media = p.media.map(({type,index}) => ({type,index}))
      for (const slot of p.media) {
        guard()
        try { await saveSlot(dir,book,p,slot,checkpoint) }
        catch (e) { issues.push(slot.type + ' ' + slot.index + '：' + e.message) }
      }
    }
    if (issues.length) run.issues.push({id:p.id,issues})
    else run.completedPosts++
    record.status = issues.length ? '待补' : '已保存'
    await checkpoint()
    $('progress').value = ++processed
  }
  try {
    for (const post of posts.values()) await savePost(post)
    guard()
  } catch (e) {
    run.status = '暂停或中断'
    run.finished = new Date().toISOString()
    await checkpoint()
    throw e
  }
  run.finished = new Date().toISOString()
  run.status = reason || run.issues.length ? '待补' : '完成'
  await saveJSON(dir,reportName,book)
  status(run.status + ' · 已保存 ' + run.completedPosts + ' / ' + posts.size + ' 篇。' +
    (reason ? '\n' + reason + '。' : '') + (run.issues.length ? '\n' + run.issues.length + ' 篇待补，详情见文件夹里的清单。' : ''))
}

async function launch() {
  if (running) return
  running = true
  paused = false
  $('stop').disabled = false
  $('change').hidden = true
  $('retry').hidden = $('choose').hidden = true
  $('progress').hidden = true
  $('progress').value = 0
  try {
    if (!/^[\w-]+$/.test(owner)) throw Error('请从抖音作者主页启动')
    if (!base || await base.queryPermission({mode:'readwrite'}) !== 'granted') {
      status('选择一个本地目录，工具会在里面建立这位博主的文件夹。')
      $('choose').hidden = false
      return
    }
    $('stop').hidden = false
    await navigator.locks.request('archive:' + owner,{ifAvailable:true}, lock => {
      if (!lock) throw Error('这位作者已有归档任务在运行')
      return archive()
    })
  } catch (e) { status('归档中断：' + e.message) }
  finally {
    running = false
    $('stop').hidden = true
    if ($('choose').hidden) $('change').hidden = $('retry').hidden = false
  }
}
$('choose').onclick = async () => {
  try {
    base = await showDirectoryPicker({mode:'readwrite', id:'douyin-archive'})
    await remember('base',base)
    await launch()
  } catch (e) { status(e.name === 'AbortError' ? '可以重新选择本地目录。' : e.message) }
}
$('change').onclick = $('choose').onclick
$('retry').onclick = launch
chrome.runtime.onMessage.addListener((msg,sender) => {
  if (sender.id === chrome.runtime.id && msg?.action === 'resume-author' && msg.owner === owner && !running)
    launch()
})
try { base = await remember('base'); await launch() } catch (e) { status(e.message) }
