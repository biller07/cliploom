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

export async function loadJSON(dir, name) {
  try {
    const file = await (await dir.getFileHandle(name)).getFile()
    return JSON.parse(await file.text())
  } catch (e) {
    if (e.name === 'NotFoundError') return null
    throw e
  }
}
export async function saveJSON(dir, name, obj) {
  const file = await dir.getFileHandle(name,{create:true})
  const stream = await file.createWritable()
  try {
    await stream.write(JSON.stringify(obj,null,2))
    await stream.close()
  } catch (e) { await stream.abort().catch(() => {}); throw e }
}
export async function stat(dir, name) {
  try { return await (await dir.getFileHandle(name)).getFile() }
  catch (e) { if (e.name === 'NotFoundError') return null; throw e }
}
export async function validReceipt(dir, receipt) {
  if (!(receipt?.bytes > 0)) return false
  const f = await stat(dir, receipt.name)
  return f?.size === receipt.bytes && f.lastModified === receipt.modified
}

export async function receive(dir, url, slot, reserve) {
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
    if (!mediaURL(response.url) || response.status !== 200 || !response.body) throw Error('媒体请求失败 HTTP ' + response.status)
    reader = response.body.getReader()
    const chunks = []
    let size = 0
    while (size < 64) {
      const {value,done} = await reader.read()
      if (done) break
      deadline()
      size += value.length
      chunks.push(value)
    }
    const header = new Uint8Array(Math.min(64,size))
    let pos = 0
    for (const part of chunks) {
      const prefix = part.subarray(0, header.length - pos)
      header.set(prefix,pos)
      pos += prefix.length
    }
    if (size < 64) throw Error('媒体过短，可能已截断')
    const ext = format(header,slot.type)
    const name = await reserve(ext)
    const handle = await dir.getFileHandle(name,{create:true})
    stream = await handle.createWritable()
    let buffered = size
    async function flush() {
      if (!chunks.length) return
      await stream.write(new Blob(chunks))
      chunks.length = 0
      buffered = 0
    }
    while (true) {
      if (buffered >= 512 * 1024) await flush()
      const {value,done} = await reader.read()
      if (done) break
      deadline()
      chunks.push(value)
      buffered += value.length
      size += value.length
    }
    await flush()
    const declared = Number(response.headers.get('content-length'))
    if (!response.headers.get('content-encoding') && declared > 0 && size !== declared) throw Error('传输字节数不完整')
    await stream.close()
    stream = null
    const f = await handle.getFile()
    if (f.size !== size || !size) throw Error('磁盘文件大小与接收字节数不符')
    return {name,bytes:size,modified:f.lastModified}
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
