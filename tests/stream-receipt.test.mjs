// Synthetic transport and counting sink. No local media or network access.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { receive } from '../extension/files.js'

const cap = 512 * 1024
const url = 'https://fixture.douyinpic.com/synthetic'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

function transfer(t, sizes, headers, failure) {
  const length = sizes.reduce((a,b) => a + b, 0)
  const source = Buffer.alloc(length + 8, 42).subarray(4,-4)
  source.set([255,216,255])
  source[length - 1] = 7
  const events = [], writes = [], hash = createHash('sha256')
  let read = 0, index = 0, writing = false, committed = false, signal
  const reader = {
    async read() {
      assert.equal(writing,false)
      if (index === sizes.length) {
        if (failure === 'read') throw Error('cut')
        return {done:true}
      }
      const begin = read
      read += sizes[index++]
      return {value:source.subarray(begin,read), done:false}
    },
    async cancel() { events.push('cancel') }
  }
  t.mock.method(globalThis,'fetch',async (input, options) => {
    assert.equal(input,url)
    assert.equal(options.credentials,'omit')
    assert.equal(options.redirect,'error')
    signal = options.signal
    return {status:200,url,headers:new Headers(headers),body:{getReader:() => reader}}
  })
  const sink = {
    async write(blob) {
      assert.ok(!committed && !writing && blob.size > 0 && blob.size <= cap)
      writing = true
      const data = Buffer.from(await blob.arrayBuffer())
      writes.push(blob.size)
      if (failure === 'write' && writes.length === 2) throw Error('disk')
      hash.update(data)
      writing = false
    },
    async close() {
      assert.ok(!writing)
      if (failure === 'close') throw Error('close')
      events.push('close')
      committed = true
    },
    async abort() { events.push('abort') }
  }
  const dir = {async getFileHandle() {
    return {
      createWritable:async () => sink,
      async getFile() {
        assert.equal(committed,true)
        events.push('stat')
        // Deliberately metadata-only, proving that a second content read is unnecessary.
        return {size:length,lastModified:10}
      }
    }
  }}
  return {
    run: () => receive(dir,url,{type:'photo'},ext => {
      assert.equal(ext,'jpg')
      events.push('reserve')
      return 'test.jpg'
    }),
    verify(receipt) {
      assert.equal(signal.aborted,true)
      assert.deepEqual(events,['reserve','close','stat','cancel'])
      assert.deepEqual(receipt,{name:'test.jpg',bytes:length,modified:10,sha256:sha(source)})
      assert.equal(receipt.sha256,hash.digest('hex'))
      assert.equal(writes.length,Math.ceil(length / cap))
    },
    events
  }
}

for (const n of [64,cap - 1,cap,cap + 1,2 * cap + 63]) {
  test('写入长度、内容和摘要一致 · ' + n + ' B',async t => {
    const sizes = n === 64 ? Array(64).fill(1) : [1,0,1,61,n - 63]
    const task = transfer(t,sizes,{'content-length':String(n)})
    task.verify(await task.run())
  })
}

test('有内容编码时计算解码后写入的字节，不能以压缩长度比对',async t => {
  const task = transfer(t,[89,0,94],{'content-length':'121','content-encoding':'gzip'})
  task.verify(await task.run())
})
test('无长度头的干净 EOF 可生成已接收内容摘要',async t => {
  const task = transfer(t,[128],{})
  task.verify(await task.run())
})
test('identity 编码下的截断不可提交',async t => {
  const task = transfer(t,[128],{'content-length':'129','content-encoding':'identity'})
  await assert.rejects(task.run(),/字节数不完整/)
  assert.deepEqual(task.events,['reserve','cancel','abort'])
})
for (const mode of ['read','write','close']) {
  test('失败时拒绝返回回执并中止写入 · ' + mode,async t => {
    const task = transfer(t,[cap,13],{},mode)
    await assert.rejects(task.run(), /cut|disk|close/)
    assert.deepEqual(task.events,['reserve','cancel','abort'])
  })
}
