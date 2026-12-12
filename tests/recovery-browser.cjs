// Optional browser integration. Only local source, synthetic responses and a fresh OPFS.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const scratch = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'cliploom-recovery-'))
process.env.TMPDIR = process.env.TMP = process.env.TEMP = scratch
const { chromium } = require('playwright')
const origin = 'https://recovery.invalid/'
const key = '02_photo_1'
const expected = Buffer.alloc(524305,2)
expected.set([255,216,255])

async function exercise(browser,conflict) {
  const ctx = await browser.newContext({offline:true,serviceWorkers:'block',viewport:{width:760,height:620},locale:'zh-CN'})
  const page = await ctx.newPage()
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror',e => errors.push(e.name))
  await ctx.route('**/*',route => {
    const u = route.request().url()
    if (u === origin) return route.fulfill({contentType:'text/html',body:'<!doctype html><title>fixture</title>'})
    if (u === origin + 'favicon.ico') return route.fulfill({status:204})
    const file = u.slice(origin.length)
    if (!u.startsWith(origin) || !['archive.html','archive.js','files.js'].includes(file)) {
      errors.push('unapproved request')
      return route.abort()
    }
    return route.fulfill({path:path.join(__dirname,'../extension',file),
      contentType:file.endsWith('.html')?'text/html; charset=utf-8':'text/javascript; charset=utf-8'})
  })
  await page.addInitScript(() => {
    const label = '作品归档清单.json'
    let pageNo = 0
    const api = {
      runtime:{onMessage:{addListener(){}}},
      storage:{local:{get:async k => ({[k]:'色卡示例'})}},
      tabs:{create:async () => {pageNo = 0; return {id:1}},remove:async () => {},getCurrent:async () => null},
      scripting:{async executeScript({args:[cmd]}) {
        if (cmd === 'scroll') {
          pageNo++
          return [{result:{pages:pageNo,size:pageNo,cardCount:pageNo,end:pageNo === 3}}]
        }
        if (cmd !== 'collect' || pageNo !== 3) throw Error('scan')
        const posts = ['01','02','03'].map(id => ({id,owner:'fixture',title:'色卡',media:[{
          type:'photo',index:1,urls:['https://fixture.douyinpic.com/' + id]}]}))
        return [{result:{posts,end:true,cards:[],count:'3'}}]
      }}
    }
    Object.assign(window.chrome ||= {},api)
    const timeout = window.setTimeout.bind(window)
    window.setTimeout = (fn,ms,...args) => timeout(fn,ms === 850 ? 1 : ms,...args)
    window.fetch = async url => {
      if (!/^https:\/\/fixture\.douyinpic\.com\/0[123]$/.test(url)) throw Error('source')
      const id = url.at(-1)
      const b = new Uint8Array(id === '2' ? 524305 : 96).fill(Number(id))
      b.set([255,216,255])
      sessionStorage.received = (sessionStorage.received || '') + id
      return {url,body:new Blob([b]).stream(),headers:new Headers({'content-length':b.length}),status:200}
    }
    const open = FileSystemFileHandle.prototype.createWritable
    FileSystemFileHandle.prototype.createWritable = async function(...args) {
      const out = await open.apply(this,args)
      if (this.name !== label) {
        sessionStorage.mediaOpens = Number(sessionStorage.mediaOpens || 0) + 1
        return out
      }
      let pendingFailure
      return {
        async write(s) {
          pendingFailure = !!JSON.parse(s).files['02_photo_1']?.sha256 && !sessionStorage.injected
          await out.write(s)
          if (sessionStorage.replaceBook && JSON.parse(s).files['02_photo_1']?.sha256) {
            const root = await navigator.storage.getDirectory()
            const dir = await root.getDirectoryHandle('色卡示例')
            const handle = await dir.getFileHandle(label)
            const update = await open.call(handle)
            const edited = JSON.parse(await (await handle.getFile()).text())
            edited.external = 'preserve'
            await update.write(JSON.stringify(edited))
            await update.close()
            delete sessionStorage.replaceBook
          }
        },
        async close() {
          if (pendingFailure) {
            sessionStorage.injected = 'yes'
            throw Error('合成清单提交失败')
          }
          await out.close()
        },
        abort:() => out.abort()
      }
    }
    window.inspectFixture = async () => {
      const root = await navigator.storage.getDirectory()
      const dir = await root.getDirectoryHandle('色卡示例')
      const media = []
      for await (const n of dir.keys()) if (n !== label) media.push(n)
      const file = await (await dir.getFileHandle(label)).getFile()
      return {media:media.sort(),book:JSON.parse(await file.text()),opens:Number(sessionStorage.mediaOpens),
        received:sessionStorage.received}
    }
  })
  try {
    await page.goto(origin)
    await page.evaluate(async () => {
      const {remember} = await import('/files.js')
      await remember('base',await navigator.storage.getDirectory())
    })
    const ready = async () => {
      await page.locator('#retry').waitFor()
      assert.deepEqual(errors,[])
      return page.evaluate(() => window.inspectFixture())
    }
    await page.goto(origin + 'archive.html#fixture')
    const cut = await ready()
    assert.equal(cut.media.length,2)
    assert.equal(cut.book.files[key].pending,true)
    assert.equal(cut.received,'12')
    await page.reload()
    let result = await ready()
    assert.equal(result.media.length,2)
    assert.equal(result.received,'12')
    assert.equal(await page.locator('#recover').isVisible(),true)
    assert.match(await page.locator('header small').innerText(), /^DOUYIN\s*\/\s*0\.7$/)
    if (!conflict && process.env.PREVIEW) await page.screenshot({path:path.join(__dirname,'../docs/recovery.png')})
    if (conflict) {
      await page.evaluate(() => { sessionStorage.replaceBook = 'yes' })
      await page.locator('#recover').press('Enter')
      result = await ready()
      assert.match(await page.innerText('#state'),/清单已变化/)
      assert.equal(result.book.external,'preserve')
      assert.equal(result.book.files[key].pending,true)
      assert.equal(result.opens,2)
      assert.equal(result.received,'122')
      assert.deepEqual(result.media,cut.media)
      console.log('OPFS · a concurrent receipt edit survived the attempted recovery')
      return
    }
    await page.locator('#recover').press('Enter')
    result = await ready()
    assert.equal(result.book.files[key].sha256,createHash('sha256').update(expected).digest('hex'))
    assert.equal(result.media.length,3)
    await page.locator('#retry').click()
    result = await ready()
    assert.equal(result.opens,3)
    assert.equal(result.book.files[key].name,cut.book.files[key].name)
    assert.equal(result.received,'1223')
    assert.equal(result.book.latest.completedPosts,3)
    assert.equal(result.book.latest.status,'完成')
    console.log('OPFS · 3/3 · media writers',result.opens,'·',result.media.join(' + '))
  } finally { await ctx.close() }
}

async function run() {
  const browser = await chromium.launch({channel:'chrome',headless:true,chromiumSandbox:true,
    env:{HOME:scratch,TMPDIR:scratch,PATH:process.env.PATH},
    args:['--disable-background-networking','--disable-sync','--disable-component-update','--no-first-run',
      '--host-resolver-rules=MAP * ~NOTFOUND','--disk-cache-dir=' + path.join(scratch,'cache')]})
  try {
    console.log('Chrome',browser.version(),'· offline · OPFS · intercepted assets only')
    for (const conflict of [false,true]) await exercise(browser,conflict)
  } finally { await browser.close() }
}
run().catch(e => {
  console.error(e.name,String(e.message).split('\n').slice(0,3).join(' ').replace(/\/\S+/g,'<local>'))
  process.exitCode = 1
}).finally(() => fs.rmSync(scratch,{recursive:true,force:true}))
