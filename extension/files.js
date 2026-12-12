export function safeName(text, max = 28) {
  const clean = String(text || '').normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g,' ').trim()
  return Array.from(clean).slice(0,max).join('').replace(/^[. ]+|[. ]+$/g,'') || '未命名'
}

const domains = ['douyin.com','douyinvod.com','douyinpic.com','douyinstatic.com','byteimg.com','bytecdn.cn','amemv.com','snssdk.com','zjcdn.com','bytedance.com']
export function mediaURL(raw) {
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' && !u.port && !u.username && !u.password &&
      domains.some(d => u.hostname === d || u.hostname.endsWith('.' + d))
  } catch { return false }
}
export function format(bytes, type) {
  const s = String.fromCharCode(...bytes.subarray(0, 64))
  if (type === 'photo') {
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpg'
    if (s.startsWith('\x89PNG\r\n\x1a\n')) return 'png'
    if (s.startsWith('RIFF') && s.slice(8,12) === 'WEBP') return 'webp'
    if (/^GIF8[79]a/.test(s)) return 'gif'
    if (s.slice(4,8) === 'ftyp') {
      if (/avif|avis/.test(s.slice(8))) return 'avif'
      if (/heic|heix|hevc|mif1/.test(s.slice(8))) return 'heic'
    }
  } else {
    if (s.slice(4,8) === 'ftyp' && /isom|iso[2-9]|mp4[12]|avc1|M4V |dash|qt  /.test(s.slice(8))) return 'mp4'
    if (s.startsWith('\x1a\x45\xdf\xa3') && s.includes('webm')) return 'webm'
  }
  throw Error('返回内容与预期媒体格式不符')
}

// Only a lookup miss represents an absent file. A stale handle is a read error.
async function findFile(dir, name) {
  try { return await dir.getFileHandle(name) }
  catch (e) { if (e.name === 'NotFoundError') return null; throw e }
}
export async function loadJSON(dir, name) {
  const handle = await findFile(dir,name)
  if (!handle) return null
  const data = JSON.parse(await (await handle.getFile()).text())
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('清单格式不正确，未改写。')
  return data
}
export async function saveJSON(dir, name, obj, beforeClose) {
  const file = await dir.getFileHandle(name,{create:!beforeClose})
  const stream = await file.createWritable()
  try {
    await stream.write(JSON.stringify(obj,null,2))
    if (beforeClose) await beforeClose()
    await stream.close()
  } catch (e) { await stream.abort().catch(() => {}); throw e }
}
export async function stat(dir, name) {
  const handle = await findFile(dir,name)
  return handle ? handle.getFile() : null
}
export async function validReceipt(dir, receipt) {
  if (receipt?.pending || !(receipt?.bytes > 0)) return false
  const f = await stat(dir, receipt.name)
  return f?.size === receipt.bytes && f.lastModified === receipt.modified
}

// SHA-256 (FIPS 180-4). Keep one partial block and reuse the compression schedule.
const SHA256_K = new Uint32Array([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
])
const rotr = (x, bits) => (x >>> bits) | (x << (32 - bits))

export class Sha256 {
  #state = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,
    0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19])
  #words = new Uint32Array(64)
  #tail = new Uint8Array(64)
  #bytes = 0

  #block(view, offset) {
    const w = this.#words, state = this.#state
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4)
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2]
      const s0 = rotr(x,7) ^ rotr(x,18) ^ (x >>> 3)
      const s1 = rotr(y,17) ^ rotr(y,19) ^ (y >>> 10)
      w[i] = w[i - 16] + s0 + w[i - 7] + s1
    }
    let a = state[0], b = state[1], c = state[2], d = state[3]
    let e = state[4], f = state[5], g = state[6], h = state[7]
    for (let i = 0; i < 64; i++) {
      const choice = (e & f) ^ (~e & g)
      const majority = (a & b) ^ (a & c) ^ (b & c)
      const t1 = h + (rotr(e,6) ^ rotr(e,11) ^ rotr(e,25)) + choice + SHA256_K[i] + w[i]
      const t2 = (rotr(a,2) ^ rotr(a,13) ^ rotr(a,22)) + majority
      h = g; g = f; f = e; e = (d + t1) | 0
      d = c; c = b; b = a; a = (t1 + t2) | 0
    }
    state[0] += a; state[1] += b; state[2] += c; state[3] += d
    state[4] += e; state[5] += f; state[6] += g; state[7] += h
  }

  update(bytes) {
    if (this.#bytes < 0) throw Error('摘要已结束')
    if (!(bytes instanceof Uint8Array)) throw TypeError('摘要输入必须是字节数组')
    if (!Number.isSafeInteger(this.#bytes + bytes.length)) throw RangeError('文件过大')
    const used = this.#bytes % 64
    this.#bytes += bytes.length
    let offset = 0
    if (used) {
      offset = Math.min(64 - used, bytes.length)
      this.#tail.set(bytes.subarray(0, offset), used)
      if (used + offset < 64) return this
      this.#block(new DataView(this.#tail.buffer), 0)
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (; offset + 64 <= bytes.length; offset += 64) this.#block(view, offset)
    if (offset < bytes.length) this.#tail.set(bytes.subarray(offset))
    return this
  }

  hex() {
    if (this.#bytes < 0) throw Error('摘要已结束')
    const used = this.#bytes % 64, view = new DataView(this.#tail.buffer)
    this.#tail.fill(0, used)
    this.#tail[used] = 0x80
    if (used >= 56) {
      this.#block(view, 0)
      this.#tail.fill(0)
    }
    // Big-endian 64-bit bit count. The high word changes every 512 MiB.
    view.setUint32(56, Math.floor(this.#bytes / 0x20000000))
    view.setUint32(60, (this.#bytes % 0x20000000) * 8)
    this.#block(view, 0)
    this.#bytes = -1
    return Array.from(this.#state, word => word.toString(16).padStart(8,'0')).join('')
  }
}

export async function receive(dir, url, slot, reserve, {compare, requireEmpty} = {}) {
  if (!mediaURL(url)) throw Error('作品中的媒体域名尚未支持')
  const stop = new AbortController()
  let timer
  const deadline = () => {
    clearTimeout(timer)
    timer = setTimeout(() => stop.abort(),45000)
  }
  deadline()
  let stream, reader
  try {
    const response = await fetch(url,{credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:stop.signal})
    if (response.status === 401 || response.status === 403)
      throw new DOMException('媒体访问未获授权，已停止。','NotAllowedError')
    if (!mediaURL(response.url) || response.status !== 200 || !response.body) throw Error('媒体请求失败 HTTP ' + response.status)
    reader = response.body.getReader()
    // Bound staging independently of the number and size of network chunks.
    const buffer = new Uint8Array(512 * 1024)
    const digest = new Sha256()
    let used = 0, size = 0, name, handle
    async function checkTarget() {
      if (requireEmpty && (await handle.getFile())?.size)
        throw Error('写入前发现非空同名文件')
    }
    async function flush() {
      if (!used) return
      const part = buffer.subarray(0, used)
      if (!compare) await stream.write(new Blob([part]))
      digest.update(part)
      used = 0
    }
    while (true) {
      const {value,done} = await reader.read()
      compare?.check()
      if (done) break
      deadline()
      let offset = 0
      while (offset < value.length) {
        const count = Math.min(value.length - offset, buffer.length - used)
        buffer.set(value.subarray(offset, offset + count), used)
        offset += count
        used += count
        size += count
        if (!name && used >= 64) {
          const ext = format(buffer.subarray(0, 64), slot.type)
          if (compare) {
            name = compare.name
            if (!name.endsWith('.' + ext)) throw Error('来源格式已变')
          } else {
            name = await reserve(ext)
            handle = await dir.getFileHandle(name,{create:true})
            await checkTarget()
            stream = await handle.createWritable()
          }
        }
        if (used === buffer.length) await flush()
      }
    }
    clearTimeout(timer)
    if (stop.signal.aborted) throw Error('媒体传输已中断')
    if (size < 64) throw Error('媒体过短，可能已截断')
    await flush()
    const declared = response.headers.get('content-length')
    const encoding = response.headers.get('content-encoding')
    if ((!encoding || encoding.toLowerCase() === 'identity') &&
        declared != null && Number(declared) !== size) throw Error('传输字节数不完整')
    // A comparison never reserves a name, opens a writer or returns a completed receipt.
    if (compare) return {size, digest:digest.hex()}
    await checkTarget()
    await stream.close()
    stream = null
    const f = await handle.getFile()
    if (f.size !== size || !size) throw Error('磁盘文件大小与接收字节数不符')
    // Only a closed file whose size was confirmed can produce a completed receipt.
    return {name,bytes:size,modified:f.lastModified,sha256:digest.hex()}
  } finally {
    clearTimeout(timer)
    stop.abort()
    await reader?.cancel().catch(() => {})
    await stream?.abort().catch(() => {})
  }
}

export async function remember(key, value) {
  const db = await new Promise((resolve,reject) => {
    const req = indexedDB.open('local-profile-archive',1)
    req.onupgradeneeded = () => req.result.createObjectStore('settings')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  try {
    return await new Promise((resolve,reject) => {
      const write = value !== undefined
      const tx = db.transaction('settings',write ? 'readwrite' : 'readonly')
      const table = tx.objectStore('settings')
      const req = write ? table.put(value,key) : table.get(key)
      tx.oncomplete = () => resolve(req.result)
      tx.onabort = tx.onerror = () => reject(tx.error)
    })
  } finally { db.close() }
}
