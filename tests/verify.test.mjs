import assert from 'node:assert/strict'
import {after, mock, test} from 'node:test'
import {createHash} from 'node:crypto'

// Fail even when application code catches a forbidden operation.
const forbidden = []
function deny() { forbidden.push('write/network'); throw Error('unexpected side effect') }
for (const key of ['fetch','WebSocket'])
  if (globalThis[key]) mock.method(globalThis,key,deny)
after(() => { mock.restoreAll(); assert.deepEqual(forbidden,[]) })

const {readReceipts, verifySelected, VerificationError} = await import('../extension/verify-core.js')
const {validReceipt} = await import('../extension/files.js')
const manifest = '作品归档清单.json'
const block = 512 * 1024
const sha = body => createHash('sha256').update(body).digest('hex')
const row = (name='a', body='abc') => ({name, bytes:Buffer.byteLength(body), modified:7, sha256:sha(body)})

// Each handle refers to a node. Replacing a node differs from editing the same node.
// Each getFile returns an immutable snapshot. Only the fixture can mutate the map.
function fixture(files={k:row()}, data={a:'abc'}) {
  const book = {version:1, files, posts:{}, profile:'synthetic'}
  const nodes = new Map(Object.entries(data).map(([name,body]) => [name,{body,modified:7}]))
  const receipt = {body:JSON.stringify(book),modified:3}
  nodes.set(manifest,receipt)
  const opened = [], slices = []
  const dir = {
    removeEntry:deny, getDirectoryHandle:deny, requestPermission:deny,
    async getFileHandle(name,options) {
      if (options?.create) deny()
      opened.push(name)
      const node = nodes.get(name)
      if (!node) throw new DOMException('absent','NotFoundError')
      return {
        node, createWritable:deny, remove:deny, move:deny, createSyncAccessHandle:deny,
        async isSameEntry(other) { return node === other.node },
        async getFile() {
          const file = new File([node.body], name, {lastModified:node.modified})
          if (name === manifest) return file
          return {
            size:file.size, lastModified:file.lastModified,
            slice(start,end) {
              slices.push([start,end])
              const piece = file.slice(start,end)
              return {async arrayBuffer() {
                return node.read ? node.read(piece) : piece.arrayBuffer()
              }}
            }
          }
        }
      }
    }
  }
  const run = async (names=['a'], options) => verifySelected(dir,await readReceipts(dir),names,options)
  return {dir,receipt,book,nodes,opened,slices,run}
}

test('只核对被选文件，跳过 pending，不读取其他媒体或改写清单', async () => {
  const f = fixture({k:{...row(),caption:'synthetic'},skip:row('b'),p:{name:'c',pending:true},m:row('d')})
  const before = f.receipt.body
  const entries = await readReceipts(f.dir)
  assert.deepEqual(entries[0],row())
  const result = await verifySelected(f.dir,entries,['a','c','d'])
  assert.deepEqual(result.map(r=>[r.name,r.status]),[['a','match'],['c','pending'],['d','missing']])
  assert.deepEqual(result[0].observed,row())
  for (const r of result.slice(1)) assert.ok(!('observed' in r))
  assert.deepEqual(new Set(f.opened),new Set([manifest,'a','d']))
  assert.equal(f.receipt.body,before)
  assert.deepEqual(entries,await readReceipts(f.dir))
})

test('旧清单无历史摘要，连续两次计算也不能确认历史内容', async () => {
  const f = fixture({k:{name:'a',bytes:3}, b:{name:'b',bytes:3,modified:7}, c:{name:'c',bytes:4}},
                    {a:'abc', b:'xyz', c:'abc'})
  for (let i=0; i<2; i++) {
    const rows = await f.run(['a','b','c'])
    assert.deepEqual(rows.map(r=>r.status),['no-baseline','no-baseline','mismatch'])
    assert.deepEqual(rows.map(r=>r.observed),[row(),row('b','xyz'),row('c')])
  }
  assert.equal(f.receipt.body,JSON.stringify(f.book))
})

test('同大小同时间替换可通过原快速检查，主动核对能识别内容变化', async () => {
  const f = fixture({k:row()},{a:'xyz'})
  assert.equal(await validReceipt(f.dir,row()),true)
  const [r] = await f.run()
  assert.equal(r.status,'mismatch')
  assert.deepEqual(r.observed,row('a','xyz'))
})

test('两遍分片的进度和 512 KiB 上限，摘要对照 Node crypto', async () => {
  const body = Buffer.alloc(block*2+57,0x63)
  body[block] = 0xff
  const entry = row('a',body)
  const f = fixture([{...entry,sha256:entry.sha256.toUpperCase()}],{a:body})
  const steps = []
  const [r] = await f.run(['a'],{onProgress:p=>steps.push(p)})
  assert.equal(r.status,'match')
  assert.deepEqual(r.observed,entry)
  const ranges = [[0,block],[block,block*2],[block*2,body.length]]
  assert.deepEqual(f.slices,[...ranges,...ranges])
  assert.deepEqual(steps,[1,2].flatMap(pass=>ranges.map(([,loaded])=>({name:'a',pass,loaded,total:body.length}))))
})

for (const [scenario,pass,change] of [
  ['内容变化但大小、时间、句柄不变',1,f=>{ f.nodes.get('a').body = 'xyz' }],
  ['路径换为另一句柄但内容相同',1,f=>f.nodes.set('a',{...f.nodes.get('a')})],
  ['大小变化',1,f=>{ f.nodes.get('a').body = 'abcd' }],
  ['第二遍结束时修改时间变化',2,f=>{ f.nodes.get('a').modified++ }],
  ['第二遍结束时文件消失',2,f=>f.nodes.delete('a')]
]) test('读取中不稳定，不保留摘要 · '+scenario, async () => {
  const f = fixture()
  const [r] = await f.run(['a'],{onProgress:p=>{ if (p.pass === pass) change(f) }})
  assert.equal(r.status,'unstable')
  assert.ok(!('observed' in r))
})

for (const [status,read] of [
  ['unstable',piece=>piece.slice(1).arrayBuffer()],
  ['unreadable',()=>{ throw new DOMException('denied','NotAllowedError') }]
]) test('分片失败后允许从头重试 · '+status, async () => {
  const f = fixture()
  f.nodes.get('a').read = read
  const [r] = await f.run()
  assert.equal(r.status,status)
  assert.ok(!('observed' in r))
  delete f.nodes.get('a').read
  assert.deepEqual((await f.run())[0].observed,row())
})

for (const [pass,change] of [
  [1,f=>{ f.nodes.get('a').body = 'xyz' }],
  [2,f=>{ f.nodes.delete('a') }]
]) test('批量读取后项时，前项变更不可确认 · 第 '+pass+' 遍', async () => {
  const f = fixture({a:row(),b:row('b')},{a:'abc',b:'abc'})
  const onProgress = p => { if (p.name === 'b' && p.pass === pass) change(f) }
  const [a,b] = await f.run(['a','b'],{onProgress})
  assert.equal(a.status,'unstable')
  assert.ok(!('observed' in a))
  assert.equal(b.status,'match')
})

test('第二遍已读一项后取消第二项，整批拒绝且可重新核对', async () => {
  const f = fixture({a:row(),b:row('b')},{a:'abc',b:'abc'})
  const controller = new AbortController()
  const {signal} = controller
  const onProgress = ({name,pass}) => { if (name === 'b' && pass === 2) controller.abort() }
  await assert.rejects(f.run(['a','b'],{signal,onProgress}),{name:'AbortError'})
  assert.equal(f.slices.length,4)
  const count = f.opened.length
  await assert.rejects(readReceipts(f.dir,{signal}),{name:'AbortError'})
  assert.equal(f.opened.length,count)
  assert.deepEqual((await f.run(['a','b'])).map(r=>r.status),['match','match'])
})

test('清单格式、字段和路径校验，清单外的选择不会打开媒体', async () => {
  const f = fixture()
  await assert.rejects(f.run(['a','other']),VerificationError)
  for (const invalid of [
    '{', JSON.stringify({version:2,files:{}}), '{}',
    ...['','..','../a','dir/a','dir\\a',manifest,'a\u202eb'].map(name=>[row(name)]),
    [row(),row()], [row('é'),row('e\u0301')], [{...row(),bytes:-1}],
    [{...row(),sha256:'0'.repeat(63)}], [{...row(),pending:1}]
  ]) {
    f.receipt.body = typeof invalid === 'string' ? invalid : JSON.stringify({version:1,files:invalid})
    await assert.rejects(readReceipts(f.dir),VerificationError)
  }
  assert.deepEqual(new Set(f.opened),new Set([manifest]))
})

test('勾选后或读取期间清单变化均拒绝整批结果', async () => {
  const f = fixture()
  const entries = await readReceipts(f.dir)
  const changed = JSON.stringify({version:1,files:{k:row('a','xyz')}})
  f.receipt.body = changed
  await assert.rejects(verifySelected(f.dir,entries,['a']),VerificationError)
  assert.deepEqual(f.slices,[])
  f.receipt.body = JSON.stringify(f.book)
  const onProgress = ()=>{ f.receipt.body = changed }
  await assert.rejects(verifySelected(f.dir,entries,['a'],{onProgress}),VerificationError)
  assert.ok(f.slices.length > 0)
})

test('清单过大时不读取正文，失效字段不可冒充有效历史', async () => {
  let opened = false
  const large = {size:32 * 1024 * 1024 + 1, text:async()=>{ opened=true; return '{}' }}
  const dir = {getFileHandle:async()=>({getFile:async()=>large})}
  await assert.rejects(readReceipts(dir),/32 MiB/)
  assert.equal(opened,false)
  const f = fixture({a:{...row(),bytes:2}})
  const [r] = await f.run()
  assert.equal(r.status,'unreadable')
  assert.ok(!r.observed)
})

test('空文件也实际读取，未知历史不升级为通过', async () => {
  const f = fixture({a:row('a',''),b:{name:'b',bytes:0}},{a:'',b:''})
  const [a,b] = await f.run(['a','b'])
  assert.equal(a.status,'match')
  assert.equal(b.status,'no-baseline')
  assert.equal(b.observed.sha256,sha(''))
  assert.equal(f.slices.length,4)
})
