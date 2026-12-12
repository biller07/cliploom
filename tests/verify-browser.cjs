// Offline UI checks. All file handles, receipts and file bodies are synthetic.
const path = require('node:path')
const {pathToFileURL} = require('node:url')
const assert = require('node:assert/strict')

let step = 'setup', browser
const pass = title => console.log('PASS',title)
async function main() {
  const {chromium} = require('playwright')
  step = 'launch isolated headless Chrome'
  browser = await chromium.launch({
    channel:'chrome',headless:true,
    args:['--disable-background-networking','--disable-sync','--disable-component-update',
      '--disable-crash-reporter','--disable-breakpad','--disable-extensions','--no-pings',
      '--host-resolver-rules=MAP * ~NOTFOUND']
  })
  console.log('Chrome',browser.version(),'Playwright',require('playwright/package.json').version)
  const page = await browser.newPage({offline:true,viewport:{width:1350,height:960},reducedMotion:'reduce',locale:'zh-CN',serviceWorkers:'block'})
  page.setDefaultTimeout(7000)
  const errors = [], requests = []
  page.on('pageerror',error => errors.push(error.name))
  page.on('console',msg => { if (msg.type() === 'error') errors.push('console error') })
  page.on('request',req => requests.push(new URL(req.url()).protocol))
  await page.addInitScript(() => {
    const trace = window.trace = {calls:[],opened:[],sideEffects:[]}
    const denied = () => {trace.sideEffects.push('forbidden'); throw Error('side effect')}
    for (const key of ['fetch','WebSocket','XMLHttpRequest','showSaveFilePicker']) window[key] = denied
    const receipt = '作品归档清单.json'
    const files = Array.from({length:43},(_,i)=>({name:'sample-' + (i + 1) + '.bin',bytes:3,modified:1}))
    const manifest = new File([JSON.stringify({version:1,files})],receipt)
    const root = {
      getDirectoryHandle:denied, requestPermission:denied, removeEntry:denied,
      async getFileHandle(name,options) {
        if (options?.create) denied()
        trace.opened.push(name)
        if (window.invalid) throw new DOMException('hidden','NotFoundError')
        return {createWritable:denied, move:denied, remove:denied,
          async getFile(){return name === receipt ? manifest : new File(['abc'],name,{lastModified:1})}}
      }
    }
    window.showDirectoryPicker = async options => {
      trace.calls.push(options)
      if (window.dismiss) throw new DOMException('','AbortError')
      return root
    }
  })
  const preview = pathToFileURL(path.join(__dirname,'../build/ClipLoom-Verify-'+require('../extension/manifest.json').version+'.html')).href
  const $ = selector => page.locator(selector)
  const click = selector => $(selector).click()
  const waitText = (selector,text) => page.waitForFunction(([selector,text])=>document.querySelector(selector).textContent.includes(text),[selector,text])
  const badges = () => $('#rows .badge').allTextContents()
  const media = () => page.evaluate(() => trace.opened.filter(name=>name!=='作品归档清单.json'))
  async function screen(width) {
    await page.setViewportSize({width,height:width>800?960:844})
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth &&
      [...document.querySelectorAll('.controls,.copy .buttons,.top,.item,.detail,.summary')].every(n=>n.scrollWidth<=n.clientWidth+1)))
    assert.ok(await page.evaluate(()=>document.querySelector('.detail td').getBoundingClientRect().width >= document.querySelector('table').clientWidth - 2 &&
      document.querySelector('.detail').getBoundingClientRect().height < 340))
  }
  step = 'load single-file preview'
  await page.goto(preview)
  await waitText('#status','已选择 5 项')
  assert.equal(await $('.item input:checked').count(),5)
  assert.equal(await $('.item input:disabled').count(),1)
  assert.deepEqual(await page.evaluate(()=>trace.calls),[])
  await click('#guide-open')
  assert.ok(await $('#guide').isVisible())
  await page.keyboard.press('Escape')
  assert.ok(!(await $('#guide').isVisible()))
  pass('示例初始化与说明 · 无目录请求')
  step = 'cancel and retry selection'
  await click('#start')
  await page.waitForFunction(()=>document.querySelector('#progress').value > 0)
  assert.ok(await $('#choose').isDisabled())
  await click('#cancel')
  await waitText('#status','已取消')
  assert.equal(await $('.ready').count(),5)
  assert.equal(await $('.item input:checked').count(),5)
  pass('取消整批 · 未遗留完成结果 · 选择保留')
  step = 'initial results'
  await click('#start')
  await waitText('#status','已核对 5 项')
  assert.deepEqual(await badges(),['历史一致','与清单不符','无历史摘要','读取时变化','文件缺失','待写入'])
  await $('.fname').nth(2).click()
  const [historical,current] = await $('.detail dd').allTextContents()
  assert.equal(historical,'未记录')
  assert.match(current,/^[a-f0-9]{64}$/)
  pass('六种状态 · 历史与本次摘要分列')
  step = 'responsive layouts'
  for (const width of [1350,830,768,690,500,390,360,320]) {
    step = 'responsive layout ' + width
    await screen(width)
  }
  pass('320–1350 px 八档布局与展开详情 · 页面无横向溢出')
  step = 'only selected transient rows can retry'
  await screen(1350)
  await $('.item input').nth(3).uncheck()
  await $('.item input').nth(4).uncheck()
  assert.ok(await $('#retry').isHidden())
  await $('.item input').nth(3).check()
  await click('#retry')
  await page.waitForFunction(()=>document.querySelectorAll('.match').length===2)
  assert.deepEqual(await badges(),['历史一致','与清单不符','无历史摘要','历史一致','文件缺失','待写入'])
  assert.ok(await $('#retry').isHidden())
  await click('#sample')
  await click('#legacy')
  assert.equal(await $('.item input:checked').count(),1)
  await click('#start')
  await waitText('#status','已核对 1 项')
  assert.equal(await $('.no-baseline').count(),1)
  pass('仅重试勾选的异常 · 只选无摘要仍无历史证据')
  step = 'synthetic read-only directory'
  await click('#choose')
  await waitText('#source','本机目录')
  assert.deepEqual(await page.evaluate(()=>trace.calls),[{mode:'read'}])
  assert.deepEqual(await page.evaluate(()=>trace.opened),['作品归档清单.json'])
  assert.equal(await $('.item input:checked').count(),0)
  assert.ok(await $('#start').isDisabled())
  await click('#forward')
  assert.equal(await $('.item').count(),3)
  await $('#query').fill('sample-42.')
  await click('#all')
  assert.equal(await $('.item input:checked').count(),1)
  assert.deepEqual(await media(),[])
  await click('#start')
  await waitText('#status','已核对 1 项')
  assert.deepEqual(await badges(),['无历史摘要'])
  assert.deepEqual(await media(),['sample-42.bin','sample-42.bin','sample-42.bin'])
  pass('模拟只读选择器 · 43 项分页搜索 · 只读取显式勾选的 1 项')
  step = 'cancel chooser, unavailable receipt, and clear'
  await page.evaluate(()=>{window.dismiss=true})
  await click('#choose')
  assert.deepEqual(await badges(),['无历史摘要'])
  await page.evaluate(()=>{window.dismiss=false;window.invalid=true})
  await click('#choose')
  await waitText('#error','未找到')
  assert.ok(await $('#start').isDisabled())
  assert.equal(await $('.item').count(),0)
  await click('#sample')
  await waitText('#source','合成示例')
  await waitText('#status','已选择 5 项')
  assert.equal(await $('.ready').count(),5)
  assert.ok(await $('#error').isHidden())
  pass('取消目录选择 · 清单不可用时禁用旧选择 · 清空并重置')
  step = 'verify request and error traces'
  assert.deepEqual(await page.evaluate(()=>trace.sideEffects),[])
  assert.deepEqual(requests,['file:'])
  assert.deepEqual(errors,[])
  pass('仅加载本地 HTML · 页面网络请求、模拟写操作、页面错误均为 0')
}

main().catch(error=>{
  console.error('FAIL',step,error.name,error.code || '')
  if (error.code==='ERR_ASSERTION') console.error('actual',JSON.stringify(error.actual),'expected',JSON.stringify(error.expected))
  process.exitCode=1
}).finally(async()=>{
  if (browser) await browser.close()
})
