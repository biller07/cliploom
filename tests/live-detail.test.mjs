// Synthetic page, file store and transport. Run with node --experimental-vm-modules --test.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = name => readFileSync(new URL('../extension/' + name, import.meta.url), 'utf8')
const candidate = source('archive.js')
const files = source('files.js')
const observe = source('observe.js')
const observer = new vm.Script(observe, { filename: 'observe.js' })
const owner = 'fixture'
const id = '01'
const cdn = 'https://fixture.douyinvod.com/'
const media = ['photo_1', 'live_1', 'photo_2']
const known = ['photo_1', 'live_1']
const key = ({ type, index }) => type + '_' + index

// Feed *raw* structures through observe.js, including the browser's rendered note link.
function post(liveAt, secondAvailable) {
  return { aweme_id: id, author: { sec_uid: owner }, desc: '合成样例',
    images: [1, 2].map(i => ({
      url_list: i === 1 || secondAvailable ? [cdn + 'photo_' + i] : [],
      video: i === liveAt ? { play_addr: { url_list: [cdn + 'live_' + i] } } : undefined
    })) }
}

function page(url, raw) {
  const location = new URL(url)
  const link = { href: '/note/' + id, __reactFiber$fixture: { memoizedProps: { item: raw } } }
  const feed = { innerText: '没有更多作品了', querySelectorAll: () => [link] }
  const document = {
    querySelector: selector => selector.includes('user-post-list') ? feed : null,
    querySelectorAll: () => []
  }
  const context = vm.createContext({ URL, location, document,
    window: { __INITIAL_STATE__: raw }, XMLHttpRequest: class { open() {} } })
  observer.runInContext(context)
  return (func, args) => {
    context.args = args
    return structuredClone(vm.runInContext('(' + func + ')(...args)', context))
  }
}

// Only close commits a file. Retain bytes and a monotonic mtime across independent launches.
function memoryDisk() {
  const entries = new Map()
  let clock = 0
  return {
    entries, writes: [],
    async getFileHandle(name, opts = {}) {
      if (!entries.has(name) && !opts.create) throw new DOMException('missing', 'NotFoundError')
      return {
        getFile: async () => entries.get(name),
        createWritable: async () => {
          const chunks = []
          return {
            write: async chunk => chunks.push(chunk),
            close: async () => {
              entries.set(name, new File(chunks, name, { lastModified: ++clock }))
              if (!name.endsWith('.json')) this.writes.push(name)
            },
            abort: async () => {}
          }
        }
      }
    }
  }
}

function settings(disk) {
  const base = { name: 'fixture', queryPermission: async () => 'granted', getDirectoryHandle: async () => disk }
  return { open() {
    const request = { result: {
      close() {},
      transaction() {
        const tx = { objectStore: () => ({ get: () => ({ result: base }) }) }
        queueMicrotask(() => tx.oncomplete())
        return tx
      }
    } }
    queueMicrotask(() => request.onsuccess())
    return request
  } }
}

function payload(slot) {
  const bytes = Buffer.alloc(96, slot.endsWith('1') ? 1 : 2)
  const magic = slot.startsWith('live') ? '\0\0\0\x18ftypisom' : '\xff\xd8\xff'
  bytes.set(Buffer.from(magic, 'latin1'))
  return bytes
}

async function run(code, disk, liveAt, { listingLive = 1 } = {}) {
  const tabs = new Map()
  const requests = [], commands = []
  disk.writes.length = 0
  const ui = {}
  const chrome = {
    runtime: { onMessage: { addListener() {} } },
    storage: { local: { get: async k => ({ [k]: 'fixture' }) } },
    tabs: {
      async create({ url }) {
        const profile = new URL(url).pathname === '/user/' + owner
        const tabId = profile ? 1 : 2
        if (!profile) assert.equal(new URL(url).pathname, '/note/' + id)
        tabs.set(tabId, page(url, profile ? post(listingLive, false) : post(liveAt, true)))
        return { id: tabId }
      },
      remove: async n => tabs.delete(n), getCurrent: async () => null
    },
    scripting: { async executeScript({ target, func, args }) {
      commands.push(args[0])
      const result = tabs.get(target.tabId)(func, args)
      if (args[0] === 'collect') {
        const keys = result.posts[0].media.map(m => [key(m), m.urls.length])
        assert.deepEqual(keys, [...(listingLive ? known : ['photo_1']).map(k => [k, 1]), ['photo_2', 0]])
      }
      return [{ result }]
    } }
  }
  const context = vm.createContext({
    URL, Blob, AbortController, setTimeout, clearTimeout, chrome, indexedDB: settings(disk),
    location: { hash: '#' + owner }, document: { getElementById: k => ui[k] ||= {} },
    navigator: { locks: { request: async (_k, _opts, fn) => fn({}) } },
    fetch: async url => {
      const slot = url.slice(cdn.length)
      assert.equal(url, cdn + slot)
      assert.ok([...media, 'live_2'].includes(slot))
      requests.push(slot)
      const data = payload(slot)
      return { url, status: 200, body: new Blob([data]).stream(), headers: new Headers({ 'content-length': data.length }) }
    }
  })
  const module = new vm.SourceTextModule(code, { context, identifier: 'archive.js' })
  await module.link(specifier => {
    assert.equal(specifier, './files.js')
    return new vm.SourceTextModule(files, { context, identifier: 'files.js' })
  })
  await module.evaluate()
  assert.deepEqual(commands, ['scroll', 'collect', 'detail'])
  assert.equal(tabs.size, 0)
  assert.match(ui.state.textContent, /^(完成|待补) · /)
  const book = JSON.parse(await disk.entries.get('作品归档清单.json').text())
  const record = book.posts[id]
  const run = book.latest
  assert.equal(run.scanIssue, '')
  assert.equal(run.listed, 1)
  assert.equal(run.ended, true)
  const slots = record.media.map(key)
  const saved = Object.keys(book.files).map(k => k.slice(id.length + 1))
  assert.equal(disk.entries.size, saved.length + 1)
  for (const slot of saved) {
    const receipt = book.files[id + '_' + slot]
    const file = disk.entries.get(receipt.name)
    assert.equal(receipt.bytes, file.size)
    assert.equal(receipt.modified, file.lastModified)
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), payload(slot))
  }
  assert.deepEqual(disk.writes, requests.map(k => book.files[id + '_' + k].name))
  return { run, record, slots, saved, requests, state: ui.state.textContent }
}

function complete(result, expected, requests) {
  const { run, record } = result
  assert.equal(run.status, '完成')
  assert.equal(record.status, '已保存')
  assert.equal(run.completedPosts, 1)
  assert.deepEqual(run.issues, [])
  assert.equal(result.state, '完成 · 已保存 1 / 1 篇。')
  assert.deepEqual(result.slots, expected)
  assert.deepEqual(result.saved, expected)
  assert.deepEqual(result.requests, requests)
}

function pending(result) {
  const { run, record } = result
  assert.equal(run.status, '待补')
  assert.equal(record.status, '待补')
  assert.equal(run.completedPosts, 0)
  assert.match(result.state, /^待补 · 已保存 0 \/ 1 篇/)
  assert.deepEqual(run.issues, [{ id, issues: [
    '详情缺少主页列出的媒体 live 1', 'photo 2：未取得媒体地址'
  ] }])
  assert.deepEqual(result.slots, media)
  assert.deepEqual(result.saved, known)
  assert.deepEqual(result.requests, known)
}

test('补丁 · 保留图 1 和实况 1 并标待补，详情恢复后只补图 2，再跑零媒体写入', async () => {
  const disk = memoryDisk()
  pending(await run(candidate, disk, 0))
  complete(await run(candidate, disk, 1), media, ['photo_2'])
  complete(await run(candidate, disk, 1), media, [])
})

test('补丁 · 数量相同但实况序号不同，保留实况 1 并标待补', async () => {
  pending(await run(candidate, memoryDisk(), 2))
})

test('补丁 · 详情覆盖所有已知项目并新增实况，允许完整保存', async () => {
  complete(await run(candidate, memoryDisk(), 1, { listingLive: 0 }), media, media)
})
