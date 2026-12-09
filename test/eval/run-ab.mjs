// Offline A/B runner. Reads only the explicitly prepared prompts and an environment key.
// 端点：opencode-go 用 /inference/go/v1/chat/completions（不带 /openai），并要求 x-opencode-session 头。
// 支持断点续跑：已成功的 seq/arm 直接复用，只补未完成的；单臂最多试 2 次（非流式 → SSE），
// 单臂仍失败就记 error 继续下一臂，不整轮中断。硬上限 60 次请求（40 次成功为完成线）。
import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const key = process.env.OPENCODE_GO_API_KEY
if (!key) throw new Error('OPENCODE_GO_API_KEY is required; no requests were sent')

const URL_ = 'https://opencode.ai/inference/go/v1/chat/completions'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const MODEL = 'deepseek-v4.1-flash'
const ATTEMPT_CAP = 60

const source = JSON.parse(readFileSync('test/eval/prompts.json', 'utf8'))
if (source.passed !== 20 || source.results?.length !== 20) throw new Error('expected 20 asserted pairs')

const out = 'test/eval/out'
mkdirSync(out, { recursive: true, mode: 0o700 })
const path = join(out, 'results.json')
const prev = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { calls: 0, results: [] }
const done = new Map()
for (const rec of prev.results ?? []) if (rec.response) done.set(`${rec.seq}:${rec.arm}`, rec)

function headers(sessionId) {
  return {
    authorization: `Bearer ${key}`,
    'content-type': 'application/json',
    'x-opencode-session': sessionId,
    'user-agent': UA,
  }
}

async function readSse(res) {
  let text = ''
  const dec = new TextDecoder()
  const reader = res.body.getReader()
  let buf = ''
  for (;;) {
    const { done: fin, value } = await reader.read()
    if (fin) break
    buf += dec.decode(value, { stream: true })
    const parts = buf.split('\n\n')
    buf = parts.pop() ?? ''
    for (const part of parts) {
      for (const line of part.split('\n')) {
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (!payload || payload === '[DONE]') continue
        try {
          const delta = JSON.parse(payload).choices?.[0]?.delta?.content
          if (typeof delta === 'string') text += delta
        } catch { /* 心跳/非 JSON 行 */ }
      }
    }
  }
  return text || null
}

async function attempt(messages, sessionId, stream) {
  const res = await fetch(URL_, {
    method: 'POST',
    headers: headers(sessionId),
    body: JSON.stringify({ model: MODEL, messages, max_tokens: 4096, stream }),
    signal: AbortSignal.timeout(120000),
  })
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 240).replace(/\s+/g, ' ')
    return { ok: false, reason: `HTTP ${res.status}${body ? ` ${body}` : ''}`, retryable: true }
  }
  if (stream) return { ok: true, text: await readSse(res) }
  const body = await res.json()
  return { ok: true, text: body.choices?.[0]?.message?.content ?? null }
}

let attempts = 0
const results = []
const save = () => writeFileSync(path, JSON.stringify({ calls: attempts, results }, null, 2), { mode: 0o600 })

for (const row of source.results) {
  for (const arm of ['a', 'b']) {
    const label = arm.toUpperCase()
    const cached = done.get(`${row.seq}:${label}`)
    if (cached) { results.push(cached); save(); continue }
    const messages = [{ role: 'user', content: row.query }, { role: 'user', content: row[arm] }]
    const record = { seq: row.seq, arm: label, messages, response: null, error: null }
    results.push(record)
    for (const stream of [false, true]) {
      if (attempts >= ATTEMPT_CAP) { record.error ??= `attempt cap ${ATTEMPT_CAP}`; break }
      attempts++
      try {
        const r = await attempt(messages, `tdai-eval-${row.seq}-${arm}`, stream)
        if (r.ok && typeof r.text === 'string' && r.text.trim()) { record.response = r.text; record.error = null; break }
        record.error = r.ok ? `empty response (stream=${stream})` : `${r.reason} (stream=${stream})`
      } catch (e) {
        record.error = `request failed: ${e.name}: ${e.message}`.slice(0, 240)
      }
    }
    save()
  }
}

const ok = results.filter((r) => r.response).length
console.log(JSON.stringify({
  attempts,
  records: results.length,
  succeeded: ok,
  failed: results.filter((r) => !r.response).map((r) => `${r.seq}:${r.arm} ${r.error}`).slice(0, 5),
  verdict: results.length === 40 && ok === 40 ? 'pending annotation' : '未完成',
}))
