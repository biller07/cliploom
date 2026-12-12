import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {demoDirectory} from '../extension/verify-demo.js'
import {readReceipts, verifySelected} from '../extension/verify-core.js'

test('交互示例使用固定合成字节，等长替换可重现，重试后前后证据仍分离', async () => {
  const dir = demoDirectory()
  const entries = await readReceipts(dir)
  const [photo,live,legacy,video,gone,pending] = entries
  const sha = data => createHash('sha256').update(data).digest('hex')
  for (const [row,seed] of [[photo,17],[live,34],[video,68],[gone,85]])
    assert.equal(row.sha256,sha(Buffer.alloc(row.bytes,seed)))
  assert.ok(pending.pending)
  const first = await verifySelected(dir,entries,entries.filter(r=>!r.pending).map(r=>r.name))
  assert.deepEqual(first.map(r=>r.status),['match','mismatch','no-baseline','unstable','missing'])
  const actual = Buffer.alloc(live.bytes,34)
  actual[0] ^= 1
  assert.deepEqual(first[1].observed,{...live,sha256:sha(actual)})
  assert.equal(first[2].observed.sha256,sha(Buffer.alloc(legacy.bytes,51)))
  assert.ok(!first[3].observed && !first[4].observed)
  const retry = await verifySelected(dir,entries,[video.name,gone.name])
  assert.deepEqual(retry.map(r=>r.status),['match','missing'])
  assert.deepEqual(entries,await readReceipts(dir))
  assert.ok(!legacy.sha256)
})
