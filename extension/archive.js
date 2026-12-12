import {Sha256, safeName, validReceipt, loadJSON, saveJSON, stat, receive, remember} from './files.js'

const owner = location.hash.slice(1)
const profile = 'https://www.douyin.com/user/' + owner
const reportName = '作品归档清单.json'
const $ = id => document.getElementById(id)
const sleep = ms => new Promise(resolve => setTimeout(resolve,ms))
const status = s => { $('state').textContent = s }
let base, running = false, paused = false
class Halt extends Error {}
const fatal = e => e instanceof Halt || ['NotAllowedError','SecurityError'].includes(e.name)
let proposal
function guard() {
  if (paused) throw new Halt('已暂停，重新归档会检查清单并补缺')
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
async function folderFor(nickname,create) {
  const key = 'folder:' + owner
  let folder = (await chrome.storage.local.get(key))[key]
  if (!folder) {
    if (!create) throw new Halt('目录已变化，未开始核对。请再次归档。')
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(owner)))
    const tag = Array.from(digest.slice(0,8),v => v.toString(16).padStart(2,'0')).join('')
    folder = safeName(nickname || '抖音作者') + '_' + tag
    await chrome.storage.local.set({[key]:folder})
  }
  $('files').textContent = base.name + ' / ' + folder
  return base.getDirectoryHandle(folder,{create})
}
async function writable() {
  guard()
  if (await base.queryPermission({mode:'readwrite'}) !== 'granted')
    throw new Halt('目录未授权，已停止。请重新选择目录。')
  guard()
}

// Bind the button to one pending slot. Never persist a URL or an approval.
function offer(dir, key, name, reason) {
  proposal = {dir,key,name}
  throw new Halt(reason + '\n' + name + '\n已保留原文件。核对将重新接收这一项，只在大小与 SHA-256 均一致时补记清单并继续归档。')
}
async function comparePending(dir, name, slot) {
  status('正在重新接收并核对这一项，原文件只读。\n' + name)
  const handle = await dir.getFileHandle(name)
  const first = await handle.getFile()
  async function reopen() {
    const current = await dir.getFileHandle(name)
    const file = await current.getFile()
    if (!await handle.isSameEntry(current) || file.size !== first.size || file.lastModified !== first.lastModified)
      throw Error('核对时文件发生变化')
    return file
  }
  const {size,digest} = await receive(dir,slot.urls[0],slot,null,{compare:{name,check:guard}})
  if (size !== first.size) throw Error('字节数不同')
  // Reopen and hash twice to detect changes even with identical size and mtime.
  for (let pass = 1; pass <= 2; pass++) {
    await writable()
    const file = await reopen()
    const hash = new Sha256(), block = 512 * 1024
    for (let i = 0; i < size; i += block) {
      guard()
      const bytes = await file.slice(i,i + block).arrayBuffer()
      if (bytes.byteLength !== Math.min(block,size - i)) throw Error('读取不完整')
      hash.update(new Uint8Array(bytes))
    }
    if (hash.hex() !== digest) throw Error('文件内容与本次来源不同')
  }
  await reopen()
  return {receipt:{name,bytes:size,modified:first.lastModified,sha256:digest},reopen}
}
const slotKey = (p,slot) => [p.id,slot.type,slot.index].join('_')
async function saveSlot(dir, book, p, slot, checkpoint, accepted) {
  const key = slotKey(p,slot)
  const old = book.files[key]
  if (await validReceipt(dir,old)) return
  // An invalidated digest must not survive a failure before the new header arrives.
  // Let reserve() allocate a fresh name without claiming an existing file.
  if (!old?.pending && old?.sha256 !== undefined) {
    delete book.files[key]
    await checkpoint()
  }
  const labels = {photo:'图',live:'实况',video:'视频'}
  const stem = safeName(p.title) + '_' + p.id + '_' + labels[slot.type] + String(slot.index).padStart(3,'0')
  async function commit(saved, beforeClose) {
    book.files[key] = saved
    await checkpoint(() => offer(dir,key,saved.name,'文件已保存，但清单未能提交。'), beforeClose)
  }
  if (old?.pending) {
    const {name} = old
    if (old.pending !== true || old.sha256 !== undefined || typeof name !== 'string' ||
        !name.startsWith(stem) || !/^(?:_(?:[2-9]|[1-9]\d+))?\.(jpg|png|webp|gif|heic|avif|mp4|webm)$/.test(name.slice(stem.length)))
      throw new Halt('待确认记录与本次作品不符，已停止。请手动核对清单。')
    let f
    try { f = await stat(dir,name) }
    catch { throw new Halt('待确认文件不可读，已停止。请检查文件和目录权限。') }
    if (f) {
      if (!f.size) throw new Halt('待确认文件为空，已保留。请手动检查并移出后再试。\n' + name)
      if (!accepted) offer(dir,key,name,'上次归档留下待确认文件。')
      await writable()
      const expected = JSON.stringify(book)
      const unchanged = async () => {
        if (expected !== JSON.stringify(await loadJSON(dir,reportName))) throw new Halt('清单已变化，已停止。')
      }
      let checked
      try {
        checked = await comparePending(dir,name,slot)
        await unchanged()
      } catch (e) {
        guard()
        if (fatal(e)) throw e
        offer(dir,key,name,'未补记，' + e.message + '。请手动核查或重试。')
      }
      // The pending receipt must still exist even after the new JSON is staged.
      await commit(checked.receipt, async () => {
        await writable()
        await unchanged()
        await checked.reopen()
        guard()
      })
      return
    }
    if (accepted) throw new Halt('待确认文件已不在原处，请重新归档。')
  }
  async function reserve(ext) {
    let n = 1, name = stem + '.' + ext
    while (await stat(dir,name)) name = stem + '_' + ++n + '.' + ext
    book.files[key] = {pending:true,name}
    await checkpoint()
    guard()
    if (await stat(dir,name)) throw new Halt('写入前出现同名文件，已停止。')
    return name
  }
  let failure = '未取得媒体地址'
  for (const url of slot.urls) {
    await writable()
    let saved
    try { saved = await receive(dir,url,slot,reserve,{requireEmpty:true}) }
    catch (e) {
      if (fatal(e)) throw e
      const row = book.files[key]
      if (row?.pending && await stat(dir,row.name)) throw new Halt('写入未确认，已保留文件。请再次归档检查。')
      failure = e.message
      continue
    }
    // A receipt failure is not a transport failure. Never try a mirror after close.
    await commit(saved)
    return
  }
  throw Error(failure)
}

async function archive(accepted) {
  const tab = await chrome.tabs.create({url:profile + '?showTab=post',active:true})
  const scanResult = await scan(tab.id)
  const {posts,nickname,reason,blocked} = scanResult
  // Keep an interrupted source page available for login or verification.
  if (!reason) await chrome.tabs.remove(tab.id).catch(() => {})
  const current = await chrome.tabs.getCurrent()
  if (current) await chrome.tabs.update(current.id,{active:true})
  guard()
  if (!posts.size) throw Error('未能识别作品。请查看作者主页是否可用')
  await writable()
  const dir = await folderFor(nickname,!accepted)
  const book = await loadJSON(dir,reportName) || {version:1,owner,profile,files:{},posts:{}}
  const record = value => value && typeof value === 'object' && !Array.isArray(value)
  const table = value => record(value) && Object.values(value).every(record)
  if (book.owner !== owner || book.version !== 1 || !table(book.files) || !table(book.posts))
    throw Error('作者文件夹中的清单与当前作者或格式不匹配')
  // Verify this one slot before changing latest, starting other transfers or creating files.
  if (accepted) {
    const row = book.files[accepted.key]
    let p = posts.get(accepted.key.split('_')[0])
    if (!await dir.isSameEntry(accepted.dir) || row?.pending !== true || row.name !== accepted.name || !p || reason)
      throw new Halt('目录、清单或作品列表已变化，未开始核对。请再次归档。')
    if (!complete(p)) p = await lookup(p.id,p.route || 'video')
    const slot = p.media.find(s => slotKey(p,s) === accepted.key)
    if (!slot) throw new Halt('未找到待核对的媒体，已停止。')
    await saveSlot(dir,book,p,slot,checkpoint,accepted)
  }
  const run = {started:new Date().toISOString(),ended:scanResult.ended,listed:posts.size,
    countOnPage:scanResult.count, scanIssue:reason || '', completedPosts:0,issues:[],status:'进行中'}
  book.latest = run
  for (const p of posts.values()) {
    const route = p.route || (p.media.some(m => m.type === 'photo') ? 'note' : 'video')
    const record = book.posts[p.id] ||= {}
    record.title = p.title || record.title || ''
    record.url = 'https://www.douyin.com/' + route + '/' + p.id
  }
  await checkpoint()
  let processed = 0
  $('progress').max = Math.max(1, posts.size)
  $('progress').hidden = false
  // Persist before starting the next slot so a restart can recover.
  async function checkpoint(onFailure, beforeClose) {
    await writable()
    try { await saveJSON(dir,reportName,book,beforeClose) }
    catch (e) {
      if (fatal(e)) throw e
      onFailure?.()
      throw new Halt('清单未能提交，已停止。请检查目录后再次归档。')
    }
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
        catch (e) {
          if (fatal(e)) throw e
          issues.push(slot.type + ' ' + slot.index + '：' + e.message)
        }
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
    if (fatal(e)) throw e
    run.status = '暂停或中断'
    run.finished = new Date().toISOString()
    await checkpoint()
    throw e
  }
  run.finished = new Date().toISOString()
  run.status = reason || run.issues.length ? '待补' : '完成'
  await checkpoint()
  status(run.status + ' · 已保存 ' + run.completedPosts + ' / ' + posts.size + ' 篇。' +
    (reason ? '\n' + reason + '。' : '') + (run.issues.length ? '\n' + run.issues.length + ' 篇待补，详情见文件夹里的清单。' : ''))
}

async function launch(accepted) {
  if (running) return
  proposal = null
  $('recover').hidden = true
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
      return archive(accepted)
    })
  } catch (e) { status('归档中断：' + e.message) }
  finally {
    running = false
    $('recover').hidden = !proposal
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
$('retry').onclick = () => launch()
$('recover').onclick = () => launch(proposal)
chrome.runtime.onMessage.addListener((msg,sender) => {
  if (sender.id === chrome.runtime.id && msg?.action === 'resume-author' && msg.owner === owner && !running)
    launch()
})
try { base = await remember('base'); await launch() } catch (e) { status(e.message) }
