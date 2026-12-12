// Deterministic single file, with no server, package install or extension runtime.
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {Script} from 'node:vm'
import assert from 'node:assert/strict'

const read = name => readFileSync(new URL('../extension/' + name, import.meta.url),'utf8')
const csp = text => "'sha256-" + createHash('sha256').update(text).digest('base64') + "'"
const files = read('files.js')
const start = files.indexOf('const SHA256_K =')
const end = files.indexOf('export async function receive(')
assert.ok(start > 0 && end > start && files.slice(start,end).includes('export class Sha256'))
const modules = [files.slice(start,end), read('verify-core.js'),read('verify-demo.js'),read('verify.js')]
const code = modules.map(source => source
  .replace(/^import \{[^\n]+\} from '\.\/(?:files|verify-core|verify-demo)\.js'$/gm,'')
  .replace(/^export /gm,'')).join('\n;\n')
const script = "(() => {\n'use strict'\n" + code + "\n})()\n"
new Script(script)
assert.doesNotMatch(script, /<\/script|\b(?:fetch|XMLHttpRequest|WebSocket|sendBeacon|localStorage|indexedDB|createWritable|removeEntry|createSyncAccessHandle)\b/i)
const css = read('verify.css')
const template = read('verify.html')
const license = readFileSync(new URL('../LICENSE',import.meta.url),'utf8')
assert.ok(!license.includes('--'))
const result = template.replace('</html>', () => '<!--\n' + license + '-->\n</html>').replace("script-src 'self'; style-src 'self'", () => 'script-src ' + csp(script) + '; style-src ' + csp(css))
  .replace('<link rel="stylesheet" href="verify.css">',() => '<style>' + css + '</style>')
  .replace('<script type="module" src="verify.js"></script>',() => '<script>' + script + '</script>')
assert.ok(result.includes(csp(script)) && result.includes(csp(css)) && result.includes("connect-src 'none'"))
assert.ok(result.includes(script) && result.includes(css))
assert.doesNotMatch(result, /<(?:script|link) [^>]*(?:src|href)=/i)
assert.ok(result.includes(license))
const version = JSON.parse(read('manifest.json')).version
assert.match(version,/^\d+[.]\d+[.]\d+$/)
const file = new URL('../build/ClipLoom-Verify-' + version + '.html',import.meta.url)
if (process.argv.includes('--build')) {
  mkdirSync(new URL('../build/',import.meta.url),{recursive:true})
  writeFileSync(file,result)
}
assert.ok(readFileSync(file,'utf8') === result,'Please rebuild standalone HTML')
console.log('PASS standalone HTML · embedded ClipLoom SHA-256 and verifier · CSP verified')
console.log('SHA-256',createHash('sha256').update(result).digest('hex'))
