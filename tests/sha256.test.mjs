import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { Sha256 } from '../extension/files.js'

// Known-answer vectors. The last case streams one million ASCII 'a' bytes.
const vectors = [
  ['', 1, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  ['abc', 1, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', 1,
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
  ['abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmno' +
    'ijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu', 1,
    'cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1'],
  ['a'.repeat(1000), 1000, 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0']
]

for (const [text, count, expected] of vectors) {
  test(`SHA-256 标准向量 · ${text.length * count} 字节`, () => {
    const chunk = new TextEncoder().encode(text)
    const hash = new Sha256()
    for (let i = 0; i < count; i++) assert.equal(hash.update(chunk), hash)
    assert.equal(hash.hex(), expected)
  })
}

test('0 到 192 字节的每个切分点，含空分块、非零偏移与全部填充边界', () => {
  const source = Uint8Array.from({length: 208}, (_, i) => i * 173 + 31)
  const original = source.slice()
  for (let length = 0; length <= 192; length++) {
    const bytes = source.subarray(7, 7 + length)
    const expected = createHash('sha256').update(bytes).digest('hex')
    for (let split = 0; split <= length; split++) {
      const hash = new Sha256()
      hash.update(bytes.subarray(0, split))
      hash.update(bytes.subarray(split, split))
      hash.update(bytes.subarray(split))
      assert.equal(hash.hex(), expected, `length=${length}, split=${split}`)
    }
  }
  assert.deepEqual(source, original)
})

test('两个独立实例交错处理同一缓冲区，返回后立即覆写输入', () => {
  const buffer = new Uint8Array(8192 + 32)
  const hashes = [new Sha256(), new Sha256()]
  const refs = [createHash('sha256'), createHash('sha256')]
  const sizes = [1, 55, 0, 56, 63, 64, 65, 8192, 127, 3, 4097]
  for (let i = 0; i < 256; i++) {
    const offset = i % 31
    const chunk = buffer.subarray(offset, offset + sizes[i % sizes.length])
    for (let j = 0; j < chunk.length; j++) chunk[j] = 53 * i + 97 * j
    refs[i % 2].update(chunk)
    hashes[i % 2].update(chunk)
    buffer.fill(0xdd)
  }
  for (const i of [1, 0]) assert.equal(hashes[i].hex(), refs[i].digest('hex'))
})

test('摘要结算后拒绝继续追加或再次结算', () => {
  const hash = new Sha256()
  assert.equal(hash.hex(), vectors[0][2])
  assert.throws(() => hash.update(Uint8Array.of(1)))
  assert.throws(() => hash.hex())
})

// V4_WIDE=1 node --test tests/sha256.test.mjs
test('512 MiB + 61 字节触发 64 位消息位长的高位进位和跨块填充', {
  skip: process.env.V4_WIDE !== '1' && '设置 V4_WIDE=1 运行'
}, () => {
  const block = Uint8Array.from({length: 64 * 1024}, (_, i) => i * 13 + (i >>> 8))
  const hash = new Sha256()
  const ref = createHash('sha256')
  for (let i = 0; i < 8192; i++) {
    hash.update(block)
    ref.update(block)
  }
  const tail = block.subarray(3, 64)
  assert.equal(hash.update(tail).hex(), ref.update(tail).digest('hex'))
})
