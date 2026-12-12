// Deliberately separate from the archive job, its grants and writable handles.
import { Sha256 } from './files.js'

export const receiptName = '作品归档清单.json'
const blockSize = 512 * 1024
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x)
const count = x => Number.isSafeInteger(x) && x >= 0

export class VerificationError extends Error {}
const fail = message => { throw new VerificationError(message) }

function check(signal) {
  if (signal?.aborted) throw new DOMException('核对已取消', 'AbortError')
}

function readEntries(data) {
  if (!record(data) || data.version !== 1 || !(record(data.files) || Array.isArray(data.files)))
    fail('仅支持含 files 的第 1 版归档清单。')
  const seen = new Set()
  return Object.values(data.files).map(item => {
    if (!record(item)) fail('清单中存在无效条目。')
    const {name, bytes, modified, sha256, pending} = item
    if (typeof name !== 'string' || !name.trim() || name === '.' || name === '..' ||
        /[\\/:\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(name) ||
        name.toLowerCase() === receiptName)
      fail('文件名无效。只核对清单同一层的文件。')
    const key = name.normalize('NFC')
    if (seen.has(key)) fail('清单中有同名或规范化后重名的文件。')
    seen.add(key)
    if (pending !== undefined && typeof pending !== 'boolean') fail('清单中有无效的待写标记。')
    if (!(pending && bytes === undefined) && !count(bytes)) fail('清单中有无效的字节数。')
    if (modified !== undefined && !count(modified)) fail('清单中有无效的修改时间。')
    if (sha256 !== undefined && (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(sha256)))
      fail('清单中的 SHA-256 格式无效。')
    // Never carry identifiers, profile fields or post descriptions into the verifier.
    if (pending) return {name, pending:true}
    const entry = {name, bytes}
    if (modified !== undefined) entry.modified = modified
    if (sha256 !== undefined) entry.sha256 = sha256.toLowerCase()
    return entry
  })
}

export async function readReceipts(dir, {signal} = {}) {
  check(signal)
  try {
    const handle = await dir.getFileHandle(receiptName)
    check(signal)
    const file = await handle.getFile()
    check(signal)
    if (file.size > 32 * 1024 * 1024) fail('清单超过 32 MiB，无法读取。')
    const text = await file.text()
    check(signal)
    return readEntries(JSON.parse(text.replace(/^\uFEFF/, '')))
  } catch (error) {
    check(signal)
    if (error instanceof VerificationError) throw error
    if (error.name === 'NotFoundError') fail('未找到作品归档清单.json，请选择包含它的单个作者目录。')
    if (error instanceof SyntaxError) fail('清单内容无法解析，请检查 JSON 格式。')
    fail('无法读取清单，请重新选择目录并确认读取权限。')
  }
}

class Unstable extends Error {}
async function snapshot(dir, name, signal, first) {
  check(signal)
  const handle = await dir.getFileHandle(name)
  check(signal)
  if (first && typeof first.handle.isSameEntry === 'function') {
    if (!await first.handle.isSameEntry(handle)) throw new Unstable()
    check(signal)
  }
  const file = await handle.getFile()
  check(signal)
  const size = file.size, modified = file.lastModified
  if (!count(size) || !count(modified)) throw Error()
  if (first && (size !== first.size || modified !== first.modified)) throw new Unstable()
  return {handle, file, size, modified}
}

async function digest(view, name, pass, {signal,onProgress}) {
  const hash = new Sha256()
  const {file, size} = view
  // Also read an empty slice to detect access revoked on a zero-byte file.
  for (let start = 0; start < size || start === 0; start += blockSize) {
    check(signal)
    const end = Math.min(start + blockSize, size)
    const block = await file.slice(start,end).arrayBuffer()
    check(signal)
    if (block.byteLength !== end - start) throw new Unstable()
    hash.update(new Uint8Array(block))
    onProgress?.({name, pass, loaded:end, total:size})
    check(signal)
  }
  return hash.hex()
}

function classify(entry, first) {
  const {name} = entry
  const {sha256} = first
  const observed = {name, bytes:first.size, modified:first.modified, sha256}
  if (first.size !== entry.bytes) {
    if (sha256 === entry.sha256) return {name,status:'unreadable',reason:'清单中的大小与摘要互相矛盾，无法判断。'}
    return {name,status:'mismatch',reason:'当前大小与清单相差 ' + Math.abs(entry.bytes-first.size) + ' 字节。',observed}
  }
  if (!entry.sha256) {
    const time = entry.modified !== undefined && entry.modified !== first.modified ? '修改时间已变。' : ''
    return {name,status:'no-baseline',reason:time + '首次计算只记录当前内容，无法确认归档时的内容。',observed}
  }
  if (sha256 !== entry.sha256) return {name,status:'mismatch',reason:'字节数相同，SHA-256 与历史摘要不同。',observed}
  return {name,status:'match',reason:'文件大小与完整 SHA-256 均与历史记录一致。',observed}
}

function failure(name, error, started) {
  if (!started && error.name === 'NotFoundError')
    return {name,status:'missing',reason:'开始核对时未找到文件。'}
  if (error instanceof Unstable || (started && ['NotFoundError','NotReadableError'].includes(error.name)))
    return {name,status:'unstable',reason:'读取中发生变化或文件消失，未保留摘要。请重试。'}
  return {name,status:'unreadable',reason:'无法完整读取，请确认权限后重试。'}
}

// Publish a batch only after confirming its manifest still describes the same entries.
export async function verifySelected(dir, entries, selectedNames, {signal,onProgress} = {}) {
  check(signal)
  const selected = new Set(selectedNames)
  const snapshotText = JSON.stringify(entries)
  async function confirmList() {
    const current = await readReceipts(dir,{signal})
    if (JSON.stringify(current) !== snapshotText) fail('归档清单已变，本轮结果已丢弃。请重新选择目录。')
    return current
  }
  const chosen = (await confirmList()).filter(entry => selected.has(entry.name))
  if (chosen.length !== selected.size) fail('选择中存在清单以外的条目。')
  const jobs = chosen.map(entry => ({entry}))
  // Two sweeps catch replacements of earlier files while later files are read.
  // Retain handles, metadata and hashes only, never a batch of File snapshots.
  for (const pass of [1,2]) {
    for (const job of jobs) {
      check(signal)
      const {entry,first} = job
      const {name} = entry
      if (job.result) continue
      if (entry.pending) {
        job.result = {name,status:'pending',reason:'归档未写完，本次跳过。'}
        continue
      }
      let view
      try {
        view = await snapshot(dir,name,signal,first)
        const sha256 = await digest(view,name,pass,{signal,onProgress})
        if (pass === 1) job.first = {handle:view.handle,size:view.size,modified:view.modified,sha256}
        else if (sha256 !== first.sha256) throw new Unstable()
      } catch (error) {
        check(signal)
        job.result = failure(name,error,first || view)
      }
    }
  }

  // Re-open every surviving path just before publishing. No filesystem lock is held.
  for (const job of jobs) {
    check(signal)
    if (job.result) continue
    const {entry,first} = job
    try {
      await snapshot(dir,entry.name,signal,first)
      job.result = classify(entry,first)
    } catch (error) {
      check(signal)
      job.result = failure(entry.name,error,true)
    }
  }
  await confirmList()
  check(signal)
  return jobs.map(job => job.result)
}
