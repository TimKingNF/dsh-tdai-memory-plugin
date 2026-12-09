// Pre-model frozen retrieval probe; output JSON to stdout; no file writes.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const extractor = spawnSync(process.execPath, ['test/eval/extract-sessions.mjs'], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 })
if (extractor.status !== 0) throw new Error('session extractor failed')
const sample = JSON.parse(extractor.stdout)
if (sample.results.length !== 20 || sample.problems.length) throw new Error('incomplete or ambiguous query selection')
const profile = readFileSync(join(homedir(), '.dsh/profiles/web/cordis.patch.yml'), 'utf8')
const match = profile.match(/^- id: tdai-memory\s*\n([\s\S]*?)(?=^- id: |$(?![\s\S]))/m)
if (!match) throw new Error('tdai-memory config missing')
const field = name => match[1].match(new RegExp(`^\\s+${name}:\\s*([^\\s#]+)\\s*$`, 'm'))?.[1]
const ids = Object.fromEntries(['serviceId', 'teamId', 'userId', 'agentId'].map(k => [k, field(k)]))
if (Object.values(ids).some(v => !v)) throw new Error('identity missing')
const endpoint = process.env.TDAI_MEMORY_ENDPOINT || 'http://127.0.0.1:8420'
const rows = []
for (const q of sample.results) {
  const response = await fetch(`${endpoint}/v3/atomic/search`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer local', 'x-tdai-service-id': ids.serviceId, 'x-tdai-team-id': ids.teamId, 'x-tdai-user-id': ids.userId, 'x-tdai-agent-id': ids.agentId },
    body: JSON.stringify({ space_id: ids.serviceId, team_id: ids.teamId, user_id: ids.userId, agent_id: ids.agentId, query: q.text, limit: 5 }), signal: AbortSignal.timeout(8000),
  })
  if (!response.ok) throw new Error(`gateway HTTP ${response.status}`)
  const data = await response.json()
  if (data.code !== 0 || !Array.isArray(data.data?.items)) throw new Error('gateway returned invalid envelope')
  rows.push({ session: q.session, seq: q.seq, query: q.text, items: data.data.items })
}
console.log(JSON.stringify({ sampledAt: new Date().toISOString(), searchCalls: rows.length, limit: 5, rows }))
