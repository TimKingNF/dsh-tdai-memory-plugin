// Read-only historical session sampler; no file writes. Run: node test/eval/extract-sessions.mjs
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { zstdDecompressSync } from 'node:zlib'

const root = join(homedir(), '.dsh', 'sessions')
const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
function decompressFrames(bytes) {
  const offsets = []
  for (let pos = 0; (pos = bytes.indexOf(magic, pos)) !== -1; pos += magic.length) offsets.push(pos)
  if (offsets[0] !== 0) throw new Error('missing first zstd frame')
  return Buffer.concat(offsets.map((at, i) => zstdDecompressSync(bytes.subarray(at, offsets[i + 1] ?? bytes.length)))).toString('utf8')
}
function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(e => {
    const p = join(dir, e.name)
    return e.isDirectory() ? files(p) : e.isFile() && e.name === 'session.v4.jsonl.zstd' ? [p] : []
  })
}
const results = [], problems = [], shapes = {}
for (const file of files(root)) {
  // Do not use bot-workspace relay sessions for human-input evaluation.
  if (file.includes('.dsh-bot-workspace')) continue
  let events
  try { events = decompressFrames(readFileSync(file)).split('\n').filter(Boolean).map(JSON.parse) }
  catch (error) { problems.push({ file, error: String(error) }); continue }
  // Unknown delegation is not assumed to be a top-level user session.
  const header = events.find(e => e.type === 'session' || e.type === 'session/header' || e.type === 'session/start')
  const depth = header?.data?.delegationDepth ?? header?.delegationDepth
  if (events.some(e => e.type === 'user/message' && e.data?.source?.kind === 'user')) {
    const first = events[0] ?? {}; const key = JSON.stringify({ firstType: first.type, firstKeys: Object.keys(first), dataKeys: Object.keys(first.data ?? {}), headerType: header?.type, depth }); shapes[key] = (shapes[key] ?? 0) + 1
  }
  for (const e of events) {
    if (e.type !== 'user/message' || e.data?.source?.kind !== 'user') continue
    if (depth !== 0) continue
    const c = e.data?.content
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter(x => x?.type === 'text').map(x => x.text).join('\n') : ''
    if (!text.trim()) continue
    results.push({ file, session: file.split('/').at(-2), seq: e.seq, text })
    if (results.length === 20) break
  }
  if (results.length === 20) break
}
console.log(JSON.stringify({ selection: 'sorted session path then file event order; first 20 eligible', results, problems, shapes }, null, 2))
