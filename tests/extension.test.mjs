// All fixtures are invented. No real media, browser session, disk handles or network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { setImmediate as nextTick } from 'node:timers/promises'
import {
  format, loadJSON, mediaURL, receive, safeName, saveJSON, stat, validReceipt
} from '../extension/files.js'

const observer = new vm.Script(readFileSync(new URL('../extension/observe.js', import.meta.url), 'utf8'))
const CDN = 'https://fixture.douyinvod.com/mock'
const bytes = text => Uint8Array.from(Buffer.from(text, 'latin1'))
const jpeg = bytes('\xff\xd8\xff' + '0'.repeat(80))
const movie = bytes('\0\0\0\x18ftypisom')

test('only HTTPS media hosts and genuine subdomains pass', () => {
  for (const s of [CDN, 'https://douyinpic.com/a', 'https://A.B.ByteIMG.COM/i'])
    assert.equal(mediaURL(s), true, s)
  for (const s of [
    'https://notdouyinvod.com/a', 'https://douyinvod.com.example.org/a',
    'https://douyin.com@example.org/a', 'https://user:pw@douyin.com/a',
    'https://douyin.com:8000/a', 'http://douyin.com/a', '//douyin.com/a',
    'https://example.org/?cdn=douyin.com', 'file:///tmp/x', 'data:,x', '', null
  ]) assert.equal(mediaURL(s), false, String(s))
})

test('filename is a single NFC segment, including for empty and emoji-only names', () => {
  assert.equal(safeName('../. \0 /..'), '未命名')
  assert.equal(safeName('  e\u0301 / 🪁?  '), 'é 🪁')
  assert.equal(safeName('🪁🪁🪁', 2), '🪁🪁')
  assert.doesNotMatch(safeName('a<>:|*/\\?\u007fb'), /[<>:|*/\\?\u007f]/)
})

test('magic bytes distinguish image, ordinary video and motion companion', () => {
  const cases = [
    ['\xff\xd8\xff', 'jpg'], ['\x89PNG\r\n\x1a\n', 'png'],
    ['RIFF\0\0\0\0WEBP', 'webp'], ['GIF89a', 'gif'],
    ['\0\0\0\x18ftypavif', 'avif'], ['\0\0\0\x18ftypheic', 'heic']
  ]
  for (const [header, ext] of cases) assert.equal(format(bytes(header), 'photo'), ext)
  assert.equal(format(movie, 'live'), 'mp4')
  assert.equal(format(movie, 'video'), 'mp4')
  assert.equal(format(bytes('\x1a\x45\xdf\xa3webm'), 'video'), 'webm')
  for (const type of ['photo', 'video', 'live']) {
    assert.throws(() => format(bytes('<html>not a file</html>'), type))
    assert.throws(() => format(new Uint8Array(), type))
    assert.throws(() => format(type === 'photo' ? movie : jpeg, type))
  }
})

// Model copy-on-close writes. An aborted stream must leave the old file intact.
function directory() {
  const entries = new Map()
  let clock = 0
  const dir = {
    entries, aborts: 0, closes: 0, failWrites: false,
    async getFileHandle(name, opts = {}) {
      if (!entries.has(name)) {
        if (!opts.create) throw new DOMException('absent', 'NotFoundError')
        entries.set(name, { data: Buffer.alloc(0), modified: ++clock })
      }
      return {
        async getFile() {
          const { data, modified } = entries.get(name)
          return { size: data.length, lastModified: modified, text: async () => data.toString() }
        },
        async createWritable() {
          const parts = []
          return {
            async write(chunk) {
              if (dir.failWrites) throw new Error('mock disk full')
              parts.push(Buffer.from(typeof chunk === 'string' ? chunk : await chunk.arrayBuffer()))
            },
            async close() {
              dir.closes++
              entries.set(name, { data: Buffer.concat(parts), modified: ++clock })
            },
            async abort() { dir.aborts++ }
          }
        }
      }
    }
  }
  return dir
}

function mockFetch(t, options = {}) {
  const calls = []
  const { url = CDN, status = 200, chunks = [jpeg], size, encoding } = options
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    calls.push({ input, init })
    const headers = new Headers()
    if (size !== undefined) headers.set('content-length', String(size))
    if (encoding) headers.set('content-encoding', encoding)
    return {
      status, url, headers,
      body: new ReadableStream({
        start(controller) {
          for (const part of chunks) controller.enqueue(part)
          controller.close()
        }
      })
    }
  })
  return calls
}

test('streaming spans split headers and flush boundaries, omits credentials and only persists a receipt', async t => {
  const dir = directory()
  const chunks = [jpeg.slice(0, 1), jpeg.slice(1, 2), jpeg.slice(2), new Uint8Array(524288), bytes('end')]
  const size = chunks.reduce((n, item) => n + item.length, 0)
  const calls = mockFetch(t, { chunks, size })
  const receipt = await receive(dir, CDN + '?signature=mock-secret', { type: 'photo' }, ext => 'frame.' + ext)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.credentials, 'omit')
  assert.equal(calls[0].init.redirect, 'error')
  assert.equal(calls[0].init.referrerPolicy, 'no-referrer')
  assert.equal(calls[0].init.signal.aborted, true)
  assert.deepEqual(dir.entries.get('frame.jpg').data, Buffer.concat(chunks))
  const sha256 = createHash('sha256').update(Buffer.concat(chunks)).digest('hex')
  assert.deepEqual(receipt, { name: 'frame.jpg', bytes: size, modified: dir.entries.get('frame.jpg').modified, sha256 })
  assert.doesNotMatch(JSON.stringify(receipt), /mock-secret|https:/)
  assert.equal(await validReceipt(dir, receipt), true)
  assert.equal(dir.aborts, 0)
  assert.equal(dir.closes, 1)
})

test('only matching nonempty receipts skip work, missing or changed entries need repair', async t => {
  const dir = directory()
  const calls = mockFetch(t)
  const save = () => receive(dir, CDN, { type: 'photo' }, () => 'x.jpg')
  const fix = async old => await validReceipt(dir, old) ? old : save()
  const first = await save()
  assert.deepEqual(await fix(first), first)
  assert.equal(calls.length, 1)
  for (const bad of [null, { pending: true, name: first.name }, { ...first, bytes: 0 },
    { ...first, bytes: 1 }, { ...first, modified: first.modified + 1 }]) {
    assert.equal(await validReceipt(dir, bad), false)
  }
  dir.entries.delete(first.name)
  const next = await fix(first)
  assert.equal(calls.length, 2)
  assert.equal(await validReceipt(dir, next), true)
  assert.equal(await validReceipt(dir, first), false)
})

test('bad initial URL makes no request, untrusted final URL cannot reserve or write a file', async t => {
  const dir = directory()
  const calls = mockFetch(t, { url: 'https://example.org/untrusted' })
  let reserves = 0
  const reserve = () => { reserves++; return 'bad.jpg' }
  await assert.rejects(receive(dir, 'https://example.org/bad', { type: 'photo' }, reserve))
  assert.equal(calls.length, 0)
  await assert.rejects(receive(dir, CDN, { type: 'photo' }, reserve))
  assert.equal(calls.length, 1)
  assert.equal(reserves, 0)
  assert.equal(dir.entries.size, 0)
})

test('HTTP partial response, HTML, truncated body and disk error never commit bytes', async t => {
  for (const [name, options, failWrites, aborts] of [
    ['partial', { status: 206 }, false, 0],
    ['html', { chunks: [bytes('<html/>')] }, false, 0],
    ['short', { size: jpeg.length + 1 }, false, 1],
    ['disk full', {}, true, 1]
  ]) await t.test(name, async sub => {
    const dir = directory()
    dir.entries.set('keep.jpg', { data: Buffer.from('prior'), modified: 1 })
    dir.failWrites = failWrites
    mockFetch(sub, options)
    await assert.rejects(receive(dir, CDN, { type: 'photo' }, () => 'keep.jpg'))
    assert.equal(dir.aborts, aborts)
    assert.equal(dir.closes, 0)
    assert.equal(dir.entries.get('keep.jpg').data.toString(), 'prior')
  })
})

test('JSON checkpoint distinguishes a missing file from errors and survives interrupted replacement', async () => {
  const dir = directory()
  assert.equal(await loadJSON(dir, 'book'), null)
  assert.equal(await stat(dir, 'book'), null)
  const original = { files: { '01_photo_1': { name: 'x.jpg', pending: true } } }
  await saveJSON(dir, 'book', original)
  dir.failWrites = true
  await assert.rejects(saveJSON(dir, 'book', {}), /disk full/)
  assert.equal(dir.aborts, 1)
  assert.deepEqual(await loadJSON(dir, 'book'), original)
  dir.entries.set('bad', { data: Buffer.from('{'), modified: 1 })
  await assert.rejects(loadJSON(dir, 'bad'), SyntaxError)
  const denied = { getFileHandle: async () => { throw new DOMException('denied', 'NotAllowedError') } }
  await assert.rejects(stat(denied, 'book'), { name: 'NotAllowedError' })
})

const origin = 'https://www.douyin.com'
const post = (id, owner = 'fixture') => ({
  aweme_id: id, author: { sec_uid: owner, nickname: 'mock', privateKey: 'discard-me' },
  video: { play_addr: { url_list: [CDN] } }, comments: ['discard-me']
})
const page = (items, next, more) => ({ status_code: 0, aweme_list: items, max_cursor: next, has_more: more })
const endpoint = (cursor = '0', owner = 'fixture') =>
  '/aweme/v1/web/aweme/post/?sec_user_id=' + owner + '&max_cursor=' + cursor

// The observer is a browser IIFE. Give every case fresh globals and stub both paths.
function browser(path = '/user/fixture') {
  let response, scrolls = 0
  const location = new URL(path, origin)
  const feed = { links: [], innerText: '', querySelectorAll() { return this.links } }
  const document = {
    title: '', body: { innerText: '' }, captcha: [], scripts: [],
    querySelector(selector) { return selector.includes('user-post-list') ? feed : null },
    querySelectorAll(selector) { return selector.includes('captcha') ? this.captcha : this.scripts },
    elementFromPoint() { return this.captcha[0] },
    scrollingElement: { clientHeight: 600, scrollBy() { scrolls++ } }
  }
  class FakeXHR extends EventTarget {
    open() {}
  }
  const window = { fetch: async () => {
    const data = response
    return { clone: () => ({ json: async () => data }) }
  } }
  observer.runInNewContext({ window, location, document, URL, XMLHttpRequest: FakeXHR })
  return {
    document, location, window, feed,
    get scrolls() { return scrolls },
    snapshot: (command = 'collect') => structuredClone(window.__dyLocalArchiveRead(command)),
    async load(url, data) {
      response = data
      await window.fetch(url)
      await nextTick()
    },
    xhr(url, data) {
      const request = new FakeXHR()
      request.open('GET', url)
      request.responseType = 'json'
      request.response = data
      request.dispatchEvent(new Event('load'))
    }
  }
}

test('observer ignores non-profile routes, other origins, wrong endpoint, other authors and failed requests', async () => {
  assert.equal(browser('/search/fixture').window.__dyLocalArchiveRead, undefined)
  const b = browser()
  const fake = page([post('9')], 0, 0)
  await b.load('https://example.org' + endpoint(), fake)
  await b.load(endpoint('0', 'unrelated'), fake)
  await b.load(endpoint().replace('/post/', '/favorite/'), fake)
  await b.load(endpoint(), { ...fake, status_code: 4 })
  assert.equal(b.snapshot().pages, 0)
  b.xhr(endpoint(), page([post('1'), post('2', 'unrelated'), post('not-numeric')], 0, 0))
  const state = b.snapshot()
  assert.equal(state.rejected, 2)
  assert.deepEqual(state.posts.map(p => p.id), ['1'])
  assert.doesNotMatch(JSON.stringify(state), /discard-me|unrelated/)
  assert.equal('posts' in b.snapshot('status'), false)
})

test('pagination needs an unbroken cursor chain, detects loops and deduplicates repeated IDs', async () => {
  const b = browser()
  b.xhr(endpoint('20'), page([post('3')], 0, false))
  assert.equal(b.snapshot().end, false)
  await b.load(endpoint(), page([post('1')], 10, 1))
  await b.load(endpoint('10'), page([post('1'), post('2')], 10, 1))
  assert.equal(b.snapshot().end, false)
  await b.load({ url: endpoint('10') }, page([post('2')], 20, 1))
  const state = b.snapshot()
  assert.equal(state.end, true)
  assert.equal(state.pages, 3)
  assert.deepEqual(state.posts.map(p => p.id).sort(), ['1', '2', '3'])
})

test('image slots keep motion companion indexes, normalize URL alternatives and do not invent video', async () => {
  const b = browser()
  const p = post('12')
  p.images = [
    { url_list: ['//fixture.douyinpic.com/mock', { url: 'https://fixture.douyinpic.com/mock' }], video: p.video },
    { displayImage: { urlList: [{ src: 'https://fixture.douyinpic.com/2' }] } }
  ]
  await b.load(endpoint(), page([p, { ...post('13'), aweme_type: 68 }], '0', '0'))
  const { posts } = b.snapshot()
  assert.deepEqual(posts[0].media.map(m => [m.type, m.index, m.urls.length]),
    [['photo', 1, 1], ['live', 1, 1], ['photo', 2, 1]])
  assert.deepEqual(posts[0].media[0].urls, ['https://fixture.douyinpic.com/mock'])
  assert.deepEqual(posts[1].media, [])
})

test('only matching local profile cards are normalized, embedded recommendations do not become detail', async () => {
  const b = browser()
  const card = (href, p) => ({ href, __reactFiber$fake: { memoizedProps: { item: p } } })
  b.feed.links = [card('/video/7', post('7')), card('/note/8', post('8', 'other')),
    card('https://example.org/video/9', post('9')), card('/video/12', post('13'))]
  assert.deepEqual(b.snapshot().posts.map(p => p.id), ['7'])
  const detail = browser('/video/7')
  detail.window.__INITIAL_STATE__ = { recommended: post('7'), comments: [post('7')] }
  assert.ok(!detail.snapshot().detail)
  const route = '/aweme/v1/web/aweme/detail/?aweme_id='
  await detail.load(route + '8', { status_code: 0, aweme_detail: post('7') })
  await detail.load(route + '7', { status_code: 0, aweme_detail: post('9') })
  assert.ok(!detail.snapshot().detail)
  detail.document.scripts = [{ textContent: encodeURIComponent(JSON.stringify({ item: post('7') })) }]
  assert.equal(detail.snapshot().detail.id, '7')
})

test('verification pages suppress scrolling, and navigation makes stale state unavailable', () => {
  const b = browser()
  b.document.title = '安全验证'
  assert.ok(b.snapshot('scroll').blocked)
  b.document.title = ''
  b.document.body.innerText = '请完成下列验证后继续'
  assert.ok(b.snapshot('scroll').blocked)
  b.document.body.innerText = ''
  b.document.captcha = [{ getBoundingClientRect: () => ({ width: 300, height: 200, x: 0, y: 0 }) }]
  assert.ok(b.snapshot('scroll').blocked)
  assert.equal(b.scrolls, 0)
  b.document.captcha = []
  assert.equal(b.snapshot('scroll').blocked, false)
  assert.equal(b.scrolls, 1)
  b.location.pathname = '/user/another'
  const after = b.snapshot('scroll')
  assert.equal(after.changed, true)
  assert.equal(after.posts, undefined)
  assert.equal(b.scrolls, 1)
})
