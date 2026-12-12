// Exercise the actual extension page in an isolated Chrome storage partition.
// Only the platform APIs and media transport are fixtures. No live requests.
const { chromium } = require('playwright')
const { readFile } = require('node:fs/promises')
const assert = require('node:assert/strict')
const path = require('node:path')
;(async () => {
  const browser = await chromium.launch({ channel:'chrome', headless:true, args:['--disable-background-networking'] })
  try {
    const page = await browser.newPage({viewport:{width:820,height:532},deviceScaleFactor:1})
    const errors=[]
    page.on('pageerror',err => errors.push(err.message))
    let requests = 0
    await page.route('**/*',async route=>{
      const u=new URL(route.request().url())
      const filename=u.pathname.slice(1)
      if (u.origin==='https://example.test' && ['archive.html','archive.js','files.js'].includes(filename)) {
        return route.fulfill({contentType:filename.endsWith('.js')?'application/javascript':'text/html',
          body:await readFile(path.join(__dirname,'../extension',filename))})
      }
      if (u.hostname==='mock.douyinpic.com') {
        requests++
        // A synthetic file header. Decoding artwork is outside the scope of this test.
        const body=Buffer.alloc(u.pathname==='/a1'?128:4*1024*1024+61,0)
        body.set([255,216,255]); body.set([255,217],body.length-2)
        return route.fulfill({contentType:'image/jpeg',body,headers:{'Access-Control-Allow-Origin':'*'}})
      }
      return route.abort()
    })
    await page.addInitScript(()=>{
      let store={}
      window.showDirectoryPicker=()=>navigator.storage.getDirectory()
      const posts=[1,2].map(n=>({id:String(n),title:'演示作品 '+n,nickname:'示例作者',owner:'example',
        media:[{type:'photo',index:1,urls:['https://mock.douyinpic.com/a'+n+'?signature=fixture']}]}))
      const mock={
        runtime:{onMessage:{addListener(){}}},
        storage:{local:{async get(){return store},async set(items){Object.assign(store,items)}}},
        tabs:{async create(){return {id:99}},async remove(){},async getCurrent(){return null}},
        scripting:{async executeScript(){
          return [{result:{posts,cards:[],end:true,count:'2',size:2,blocked:window.interrupt}}]
        }}
      }
      Object.assign(window.chrome ||= {}, mock)
    })
    await page.goto('https://example.test/archive.html#example')
    const state=page.locator('#state')
    const waitFor=async text=>page.waitForFunction(t=>document.querySelector('#state').textContent.includes(t),text,{timeout:5000})
    await waitFor('选择一个本地目录')
    if (process.env.PREVIEW) await page.screenshot({path:path.join(__dirname,'../docs/preview.png')})
    await page.click('#choose')
    await waitFor('完成 · 已保存 2 / 2')
    assert.equal(requests,2)
    const report=await page.evaluate(async()=>{
      const root=await navigator.storage.getDirectory()
      for await(const dir of root.values()) {
        const file=await (await dir.getFileHandle('作品归档清单.json')).getFile()
        return await file.text()
      }
    })
    assert.equal(JSON.parse(report).latest.completedPosts,2)
    const verified=await page.evaluate(async rows=>{
      const root=await navigator.storage.getDirectory()
      for await (const dir of root.values()){
        const sizes=[]
        for (const row of rows){
          const file=await (await dir.getFileHandle(row.name)).getFile()
          const hash=await crypto.subtle.digest('SHA-256',await file.arrayBuffer())
          const hex=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')
          if(row.bytes!==file.size || row.sha256!==hex) throw Error('Stored byte digest does not match receipt')
          sizes.push(file.size)
        }
        return sizes.sort((a,b)=>a-b)
      }
    },Object.values(JSON.parse(report).files))
    assert.deepEqual(verified,[128,4*1024*1024+61])
    assert(!report.includes('signature'))
    await page.reload()
    await waitFor('完成 · 已保存 2 / 2')
    assert.equal(requests,2)
    await page.evaluate(async()=>{
      const root=await navigator.storage.getDirectory()
      for await(const dir of root.values()) {
        for await(const name of dir.keys()) if(name.endsWith('.jpg')) {await dir.removeEntry(name);return}
      }
    })
    await page.reload()
    await waitFor('完成 · 已保存 2 / 2')
    assert.equal(requests,3)
    await page.evaluate(()=>{window.interrupt=true})
    await page.click('#retry')
    await waitFor('页面要求验证')
    assert.equal(requests,3)
    assert.deepEqual(errors,[])
    console.log('Chrome fixture passed. Both saved hashes match Web Crypto. First run 2, re-run 0, repair 1, challenge 0.')
  } finally { await browser.close() }
})().catch(err=>{console.error(err);process.exitCode=1})
