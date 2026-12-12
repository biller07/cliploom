// Three synthetic cursor pages, copy-on-close files and a fresh JS realm per restart.
// No real Chrome API, local archive, URL request or user profile.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const before = process.env.V8_BASELINE === '1'
const source = file => readFileSync(new URL('../extension/' + file, import.meta.url), 'utf8')
const html = source('archive.html')
const report = '作品归档清单.json'
const key = '02_photo_1', name = '色卡_02_图001.jpg'
const ids = ['01','02','03']
const prefix = 'https://fixture.douyinpic.com/'
const hash = b => createHash('sha256').update(b).digest('hex')
function payload(id) {
  const b = Buffer.alloc(id === '02' ? 524305 : 96, Number(id))
  b.set([255,216,255])
  return b
}

// Exercise the shipped observer and its pagination chain, including a blocked second page.
const observer = new vm.Script(source('observe.js'))
function feed(c) {
  const location = new URL('https://fixture.invalid/user/fixture')
  const document = { title:'', querySelector:s => s === '#semiTabpost' ? {textContent:'作品 3'} : null,
    querySelectorAll:() => [] }
  const window = { fetch:async u => {
    const i = Number(u.searchParams.get('max_cursor')), id = ids[i]
    const urls = [prefix + id,...(c.alternate ? [prefix + id + '-alt'] : [])]
    const post = {aweme_id:id,author:{sec_uid:'fixture'},desc:c.title || '色卡',images:[{url_list:urls}]}
    if (c.changedSlot && id === '02') {
      delete post.images
      post.video = {play_addr:{url_list:urls}}
    }
    const data = {status_code:0,aweme_list:[post],max_cursor:i+1,has_more:i+1 < ids.length}
    return {clone:() => ({json:() => data})}
  }}
  observer.runInNewContext({URL,location,document,window,XMLHttpRequest:class { open() {} }})
  let cursor = 0
  return async cmd => {
    if (cmd === 'scroll') {
      const u = new URL('/aweme/v1/web/aweme/post/?sec_user_id=fixture&max_cursor=' + cursor++,location)
      await window.fetch(u)
      await Promise.resolve()
      if (c.blocked && cursor === 2) document.title = '安全验证'
    }
    return structuredClone(window.__dyLocalArchiveRead(cmd))
  }
}

function fixture() {
  const entries = new Map(), writes = [], opens = [], gets = [], scans = [], sizes = []
  const c = { permission:'granted', fail:0, lock:true, events:[] }
  let clock = 0
  function put(n, bytes, time = ++clock) {
    entries.set(n,new File([bytes],n,{lastModified:time}))
  }
  const book = async () => JSON.parse(await entries.get(report).text())
  const media = () => [...entries.keys()].filter(n => n !== report)
  const dir = {
    isSameEntry: async other => !c.changedDir && other === dir,
    async getFileHandle(n, {create} = {}) {
      if (n === name && create) c.atCreate?.()
      if (c.unreadable && n === name) throw new DOMException('denied','NotAllowedError')
      if (!entries.has(n)) {
        if (!create) throw new DOMException('missing','NotFoundError')
        put(n, '')
      }
      return {
        name:n, isSameEntry:async h => h.name === n,
        async getFile() {
          const f = entries.get(n)
          if (n === report && c.lostHandle) throw new DOMException('stale','NotFoundError')
          if (n === report) return f
          return { size:f.size, lastModified:f.lastModified, slice(start,end) {
            const slice = f.slice(start,end)
            sizes.push(slice.size)
            c.onSlice?.()
            return slice
          } }
        },
        async createWritable() {
          const parts = []
          if (n !== report) opens.push(n)
          return {
            async write(b) {
              parts.push(b)
              if (n === report && JSON.parse(b).files[key]?.sha256) c.onReceiptWrite?.()
              if (n === name) c.onMediaWrite?.()
            },
            async close() {
              if (n === report) {
                const next = JSON.parse(parts[0]).files[key]
                if (c.fail && next?.sha256) {
                  c.fail--
                  c.events.push('failed-commit')
                  throw Error('fixture-commit')
                }
                if (next?.pending) c.afterPending?.()
                c.events.push(next?.pending ? 'pending' : next?.sha256 ? 'complete' : 'checkpoint')
              } else {
                writes.push(n)
                c.events.push('closed:' + n)
              }
              put(n,new Blob(parts))
            },
            async abort() {}
          }
        }
      }
    }
  }
  const base = { name:'fixture', queryPermission:async () => c.permission, getDirectoryHandle:async () => dir }
  const indexedDB = {open() {
    const req = {result:{close(){},transaction() {
      const tx = {objectStore:() => ({get:() => ({result:base})})}
      queueMicrotask(() => tx.oncomplete())
      return tx
    }}}
    queueMicrotask(() => req.onsuccess())
    return req
  }}
  async function boot() {
    const ui = Object.fromEntries([...html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)].map(m => [m[1],{hidden:m[0].includes('hidden')}]))
    let read
    const chrome = {
      runtime:{onMessage:{addListener(){}}},
      storage:{local:{get:async k => ({[k]:'fixture'})}},
      tabs:{create:async () => { read = feed(c); return {id:1} },remove:async () => {},getCurrent:async () => null},
      scripting:{async executeScript({args:[cmd]}) {
        const result = await read(cmd)
        if (cmd === 'scroll') scans.push(result.pages)
        else {
          assert.equal(cmd,'collect')
          assert.equal(result.pages,3)
          assert.equal(result.posts.length,3)
          assert.equal(result.end,true)
        }
        return [{result}]
      }}
    }
    const context = vm.createContext({
      URL, Blob, DOMException, AbortController, clearTimeout, chrome, indexedDB,
      setTimeout:(f,ms) => ms === 850 ? queueMicrotask(f) : setTimeout(f,ms),
      location:{hash:'#fixture'},document:{getElementById:id => ui[id]},
      navigator:{locks:{request:async (_k,_opts,fn) => fn(c.lock ? {} : null)}},
      async fetch(url,opts) {
        const suffix = url.slice(prefix.length)
        assert.match(suffix,/^0[123](-alt)?$/)
        assert.equal(url,prefix + suffix)
        assert.equal(opts.credentials,'omit')
        gets.push(suffix)
        const bytes = payload(suffix.slice(0,2))
        if (c.different) bytes[bytes.length-1] ^= 1
        const body = new Blob([bytes]).stream()
        c.onFetch?.(ui)
        return {url,status:c.http || 200,body,headers:new Headers({'content-length':bytes.length + Number(!!c.truncated)})}
      }
    })
    const mod = new vm.SourceTextModule(source('archive.js'),{context})
    await mod.link(spec => {
      assert.equal(spec,'./files.js')
      return new vm.SourceTextModule(source('files.js'),{context})
    })
    await mod.evaluate()
    return ui
  }
  return { c, entries, writes, opens, gets, scans, sizes, put, book, media, boot }
}

function pending(d, n = name) {
  d.put(report,JSON.stringify({owner:'fixture',version:1,files:{[key]:{pending:true,name:n}},posts:{}}))
}
async function interrupted(alternate = false) {
  const d = fixture()
  d.c.fail = 1
  d.c.alternate = alternate
  const ui = await d.boot()
  assert.match(ui.state.textContent,/中断/)
  assert.deepEqual(d.scans,[1,2,3])
  assert.deepEqual((await d.book()).files[key],{pending:true,name})
  assert.deepEqual(d.writes,['色卡_01_图001.jpg',name])
  assert.deepEqual(d.c.events.slice(-3),['pending','closed:' + name,'failed-commit'])
  assert.equal(hash(new Uint8Array(await d.entries.get(name).arrayBuffer())),hash(payload('02')))
  return {d,ui}
}

if (before) {
  test('0.6.0 · 三页，第二项媒体关闭成功而清单关闭失败，冷启动生成第四个文件',async t => {
    const {d} = await interrupted()
    const ui = await d.boot()
    assert.deepEqual(d.scans,[1,2,3,1,2,3])
    assert.equal((await d.book()).files[key].name,'色卡_02_图001_2.jpg')
    assert.match(ui.state.textContent,/完成 · 已保存 3 \/ 3/)
    assert.equal(d.media().length,4)
    assert.deepEqual(d.gets,['01','02','02','03'])
    t.diagnostic('pending → media.close → JSON.close failed → restart → ' + d.media().join(' + '))
  })
  test('0.6.0 · 已有零字节待确认项被重新打开写入',async t => {
    const d = fixture()
    pending(d)
    d.put(name,'')
    await d.boot()
    assert.ok(d.opens.includes(name))
    assert.equal(d.entries.get(name).size,524305)
    t.diagnostic('0 B → 524305 B')
  })
}

async function stillPending(d) {
  assert.deepEqual((await d.book()).files[key],{pending:true,name})
  assert.deepEqual(d.media(),['色卡_01_图001.jpg',name])
  assert.deepEqual(d.opens,d.media())
}

async function recovered(d,ui) {
  assert.match(ui.state.textContent,/完成 · 已保存 3 \/ 3/)
  const b = await d.book()
  assert.equal(b.version,1)
  assert.equal(b.latest.completedPosts,3)
  assert.deepEqual(b.files[key],{name,bytes:524305,modified:d.entries.get(name).lastModified,sha256:hash(payload('02'))})
  assert.deepEqual(d.writes,['色卡_01_图001.jpg',name,'色卡_03_图001.jpg'])
  assert.deepEqual(d.opens,d.writes)
  assert.deepEqual(d.media(),d.writes)
  assert.equal(ui.recover.hidden,true)
}

if (!before) {
  test('三页中断，普通重启只提示，单项授权后补记，三次重试均无副本',async t => {
    const {d} = await interrupted()
    const original = d.entries.get(name)
    const ui = await d.boot()
    assert.equal(ui.recover.hidden,false)
    assert.match(ui.state.textContent,/待确认/)
    await ui.retry.onclick()
    assert.deepEqual(d.scans,[1,2,3,1,2,3,1,2,3])
    assert.deepEqual(d.gets,['01','02'])
    await stillPending(d)
    await ui.recover.onclick()
    await recovered(d,ui)
    assert.equal(d.entries.get(name),original)
    assert.deepEqual(d.sizes,[524288,17,524288,17])
    for (let i = 0; i < 3; i++) await ui.retry.onclick()
    await recovered(d,ui)
    assert.deepEqual(d.gets,['01','02','02','03'])
    t.diagnostic('pending → explicit compare → 2 × (524288 + 17) B read → 3/3 · ' + d.media().join(' + '))
  })

  test('清单提交失败不触发备用地址，补记再失败后可以重新核对',async () => {
    const {d,ui} = await interrupted(true)
    assert.equal(ui.recover.hidden,false)
    assert.match(ui.state.textContent,/清单未能提交/)
    d.c.fail = 1
    await ui.recover.onclick()
    await stillPending(d)
    assert.deepEqual(d.gets,['01','02','02'])
    assert.equal(ui.recover.hidden,false)
    await ui.recover.onclick()
    await recovered(d,ui)
    assert.deepEqual(d.gets,['01','02','02','02','03'])
  })

  for (const variant of ['同名同长同时间换内容','第一次读取中被替换','来源换内容','传输截短']) {
    test(variant + '时不补记、不改写、不另存',async () => {
      const {d,ui} = await interrupted(true)
      const before = d.entries.get(report)
      const replace = () => {
        const b = payload('02')
        b[b.length - 1] ^= 1
        d.put(name,b,d.entries.get(name).lastModified)
        d.c.onSlice = null
      }
      if (variant === '同名同长同时间换内容') replace()
      if (variant === '第一次读取中被替换') d.c.onSlice = replace
      if (variant === '来源换内容') d.c.different = true
      if (variant === '传输截短') d.c.truncated = true
      await ui.recover.onclick()
      assert.match(ui.state.textContent,/未补记/)
      const kept = d.entries.get(name)
      await ui.recover.onclick()
      assert.equal(d.entries.get(name),kept)
      assert.equal(d.entries.get(report),before)
      assert.deepEqual(d.gets,['01','02','02','02'])
      await stillPending(d)
    })
  }

  for (const stage of ['接收中','本地读取中']) {
    test(stage + '暂停，重新启动仍需点击确认',async () => {
      const {d,ui} = await interrupted()
      const before = d.entries.get(report)
      if (stage === '接收中') d.c.onFetch = () => ui.stop.onclick()
      else d.c.onSlice = () => ui.stop.onclick()
      await ui.recover.onclick()
      assert.match(ui.state.textContent,/已暂停/)
      assert.equal(d.entries.get(report),before)
      await stillPending(d)
      d.c.onFetch = d.c.onSlice = null
      await ui.retry.onclick()
      await stillPending(d)
      await ui.recover.onclick()
      await recovered(d,ui)
    })
  }

  for (const status of [401,403]) {
    test('HTTP ' + status + ' 首次保存和恢复均停止，不尝试备用来源',async () => {
      const fresh = fixture()
      fresh.c.http = status
      fresh.c.alternate = true
      const rejected = await fresh.boot()
      assert.match(rejected.state.textContent,/未获授权/)
      assert.deepEqual(fresh.gets,['01'])
      assert.deepEqual(fresh.opens,[])
      const {d,ui} = await interrupted(true)
      const prior = d.entries.get(report)
      d.c.http = status
      await ui.recover.onclick()
      assert.match(ui.state.textContent,/未获授权/)
      assert.equal(d.entries.get(report),prior)
      assert.deepEqual(d.gets,['01','02','02'])
      await stillPending(d)
    })
  }

  for (const permission of ['denied','prompt']) {
    test('目录权限 ' + permission + ' 时不请求来源、不写入',async () => {
      const {d,ui} = await interrupted()
      const original = d.entries.get(report)
      d.c.permission = permission
      await ui.recover.onclick()
      assert.equal(ui.choose.hidden,false)
      const cold = await d.boot()
      assert.equal(cold.choose.hidden,false)
      assert.deepEqual(d.scans,[1,2,3])
      assert.deepEqual(d.gets,['01','02'])
      assert.equal(d.entries.get(report),original)
      await stillPending(d)
    })
  }
  test('核对中撤销目录权限，保留待确认记录', async () => {
    const {d,ui} = await interrupted()
    const before = d.entries.get(report)
    d.c.onSlice = () => { d.c.permission = 'denied' }
    await ui.recover.onclick()
    assert.match(ui.state.textContent,/未授权/)
    assert.equal(d.entries.get(report),before)
    await stillPending(d)
  })
  test('并发锁不可用或第二页要求验证时停止',async () => {
    const {d,ui} = await interrupted()
    const original = d.entries.get(report)
    d.c.lock = false
    await ui.recover.onclick()
    assert.match(ui.state.textContent,/已有归档任务/)
    d.c.lock = true
    d.c.blocked = true
    const cold = await d.boot()
    assert.match(cold.state.textContent,/要求验证/)
    assert.deepEqual(d.scans,[1,2,3,1,2])
    assert.equal(d.entries.get(report),original)
    await stillPending(d)
  })
  test('v1 无摘要的完成项仍可跳过，不补造历史摘要',async () => {
    const d = fixture()
    d.put(name,payload('02'))
    const legacy = {name,bytes:524305,modified:d.entries.get(name).lastModified}
    d.put(report,JSON.stringify({owner:'fixture',version:1,files:{[key]:legacy},posts:{}}))
    const ui = await d.boot()
    assert.match(ui.state.textContent,/完成 · 已保存 3 \/ 3/)
    assert.deepEqual((await d.book()).files[key],legacy)
    assert.deepEqual(d.gets,['01','03'])
    assert.ok(!d.opens.includes(name))
    assert.equal(ui.recover.hidden,true)
  })
  test('零字节占位文件保留，未实际创建文件的旧待写项可以恢复下载',async () => {
    const d = fixture()
    pending(d)
    d.put(name,'')
    const original = d.entries.get(name)
    const ui = await d.boot()
    assert.equal(ui.recover.hidden,true)
    assert.match(ui.state.textContent,/文件为空/)
    assert.equal(d.entries.get(name),original)
    assert.deepEqual(d.gets,['01'])
    assert.ok(!d.opens.includes(name))
    const fresh = fixture()
    pending(fresh)
    const ok = await fresh.boot()
    await recovered(fresh,ok)
  })
  test('清单外同名文件保留，后缀待写项也须核对',async () => {
    const d = fixture()
    d.put(name,payload('01'))
    const original = d.entries.get(name)
    d.c.fail = 1
    await d.boot()
    const next = '色卡_02_图001_2.jpg'
    assert.deepEqual((await d.book()).files[key],{pending:true,name:next})
    const ui = await d.boot()
    await ui.recover.onclick()
    assert.equal((await d.book()).files[key].name,next)
    assert.equal(d.entries.get(name),original)
    assert.deepEqual(d.opens,['色卡_01_图001.jpg',next,'色卡_03_图001.jpg'])
  })
  test('预留提交过程中出现同名文件，停止并保持原样',async () => {
    const d = fixture()
    d.c.afterPending = () => d.put(name,'keep')
    const ui = await d.boot()
    assert.match(ui.state.textContent,/同名文件/)
    assert.equal(await d.entries.get(name).text(),'keep')
    assert.ok(!d.opens.includes(name))
    assert.deepEqual((await d.book()).files[key],{pending:true,name})
  })
  test('标题已变，不把原待确认项改名或绑定给新来源',async () => {
    const {d,ui} = await interrupted()
    d.c.title = '新色卡'
    await ui.recover.onclick()
    assert.match(ui.state.textContent,/不符/)
    assert.deepEqual(d.gets,['01','02'])
    await stillPending(d)
  })
  test('核对过程中清单改变，保留外部修改',async () => {
    const {d,ui} = await interrupted()
    let changed
    d.c.onSlice = () => {
      pending(d,'changed.jpg')
      changed = d.entries.get(report)
    }
    await ui.recover.onclick()
    assert.match(ui.state.textContent,/清单已变化/)
    assert.equal(d.entries.get(report),changed)
    assert.equal((await d.book()).files[key].name,'changed.jpg')
  })
  for (const scenario of ['目录不同','清单换项','待确认文件消失','待确认文件不可读','媒体类型已变']) {
    test('拒绝过期确认 · ' + scenario,async () => {
      const {d,ui} = await interrupted()
      if (scenario === '目录不同') d.c.changedDir = true
      if (scenario === '清单换项') pending(d,'changed.jpg')
      if (scenario === '待确认文件消失') d.entries.delete(name)
      if (scenario === '待确认文件不可读') d.c.unreadable = true
      if (scenario === '媒体类型已变') d.c.changedSlot = true
      const prior = new Map(d.entries)
      await ui.recover.onclick()
      assert.match(ui.state.textContent,/归档中断/)
      assert.equal(ui.recover.hidden,true)
      assert.deepEqual(d.gets,['01','02'])
      assert.equal(d.entries.size,prior.size)
      for (const [id,f] of prior) assert.equal(d.entries.get(id),f)
    })
  }

  test('一次授权只补记一项，其它待确认文件仍需单独点击',async () => {
    const {d,ui} = await interrupted()
    const third = '色卡_03_图001.jpg'
    const b = await d.book()
    b.files['03_photo_1'] = {pending:true,name:third}
    d.put(third,payload('03'))
    d.put(report,JSON.stringify(b))
    await ui.recover.onclick()
    assert.equal((await d.book()).files[key].sha256,hash(payload('02')))
    assert.equal((await d.book()).files['03_photo_1'].pending,true)
    assert.equal(ui.recover.hidden,false)
    assert.deepEqual(d.gets,['01','02','02'])
    await ui.recover.onclick()
    assert.match(ui.state.textContent,/完成 · 已保存 3 \/ 3/)
    assert.equal((await d.book()).files['03_photo_1'].sha256,hash(payload('03')))
    assert.deepEqual(d.gets,['01','02','02','03'])
    assert.deepEqual(d.opens,['色卡_01_图001.jpg',name])
  })

  test('传输长度校验失败后留下的空文件不会被备用地址重写',async () => {
    const d = fixture()
    d.c.truncated = true
    d.c.alternate = true
    const ui = await d.boot()
    assert.match(ui.state.textContent,/写入未确认/)
    assert.deepEqual(d.gets,['01'])
    assert.deepEqual(d.opens,['色卡_01_图001.jpg'])
    assert.deepEqual(d.writes,[])
    assert.equal(d.entries.get(d.opens[0]).size,0)
    await ui.retry.onclick()
    assert.match(ui.state.textContent,/文件为空/)
    assert.deepEqual(d.gets,['01'])
    assert.equal((await d.book()).files['01_photo_1'].pending,true)
  })

  for (const [label, value] of [['null',null],['false',false],
    ['files 数组',{files:[],posts:{}}],['posts 数组',{files:{},posts:[]}],
    ['异常作品行',{files:{},posts:{'02':[]}}]]) {
    test('已有清单格式异常时停止 · ' + label,async () => {
      const d = fixture()
      d.put(report,JSON.stringify(value ? {version:1,owner:'fixture',...value} : value))
      const prior = d.entries.get(report)
      const ui = await d.boot()
      assert.match(ui.state.textContent,/归档中断/)
      assert.equal(d.entries.get(report),prior)
      assert.deepEqual(d.gets,[])
    })
  }

  test('清单句柄已取得但读取时失效，不能当作新目录',async () => {
    const d = fixture()
    pending(d)
    d.c.lostHandle = true
    const prior = d.entries.get(report)
    const ui = await d.boot()
    assert.match(ui.state.textContent,/归档中断/)
    assert.equal(d.entries.get(report),prior)
    assert.deepEqual(d.gets,[])
  })

  for (const stage of ['atCreate','onMediaWrite']) {
    test('媒体提交前发现非空同名文件 · ' + stage,async () => {
      const d = fixture()
      d.c[stage] = () => d.put(name,'external')
      const ui = await d.boot()
      assert.match(ui.state.textContent,/归档中断/)
      assert.equal(await d.entries.get(name).text(),'external')
      assert.deepEqual(d.writes,['色卡_01_图001.jpg'])
      if (stage === 'atCreate') assert.ok(!d.opens.includes(name))
      assert.deepEqual((await d.book()).files[key],{pending:true,name})
    })
  }

  for (const stage of ['清单','媒体','授权','暂停']) {
    test('补记写入流关闭前再次核实 · ' + stage,async () => {
      const {d,ui} = await interrupted()
      let kept
      d.c.onReceiptWrite = () => {
        if (stage === '清单') pending(d,'changed-after-write.jpg')
        if (stage === '媒体') d.put(name,'external')
        if (stage === '授权') d.c.permission = 'denied'
        if (stage === '暂停') ui.stop.onclick()
        kept = new Map(d.entries)
      }
      await ui.recover.onclick()
      assert.ok(kept)
      assert.match(ui.state.textContent,/归档中断/)
      assert.equal(d.entries.size,kept.size)
      for (const [id,f] of kept) assert.equal(d.entries.get(id),f)
      assert.equal((await d.book()).files[key].pending,true)
      assert.deepEqual(d.gets,['01','02','02'])
    })
  }
}
