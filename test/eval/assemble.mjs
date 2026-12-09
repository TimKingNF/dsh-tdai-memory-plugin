// Offline A/B assembly using frozen data and real plugin handler; stdout JSON only.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { wireRecall, SOURCE_KIND } from '../../lib/recall.mjs'
import { renderRecallPrinciples, renderRecalledL1 } from '../../lib/prompts.mjs'
const snapshot = JSON.parse(readFileSync(new URL('./recall-snapshot.json', import.meta.url), 'utf8'))
assert.equal(snapshot.rows.length, 20)
const cfg = { enabled: true, recallEnabled: true, injectionEnabled: false, teamId: 'eval', userId: 'eval', agentId: 'eval', recallLimit: 5, recallTimeoutMs: 3000, skillsEnabled: false }
async function inject(row, enabled) {
  const config = { ...cfg, recallPrinciplesEnabled: enabled }
  const items = row.items.map(m => ({ id: String(m.id), content: m.content, type: m.type, score: m.score, updatedAt: m.updated_at }))
  let handler
  const runtime = { config, readEnabled: () => true, assets: { warm: () => {}, peek: () => ({}) }, client: { searchL1: async () => items }, log: () => {} }
  wireRecall({ on: (_, cb) => { if (!handler) handler = cb } }, runtime)
  const user = { id: 'q', role: 'user', content: [{ type: 'text', text: row.query }], source: { kind: 'user' } }
  const payload = { agent: { session: { id: 'eval' } }, messages: [user], turn: 1, step: 1 }
  const decision = await handler(payload, async () => ({ kind: 'enter', messages: [user] }))
  return decision.messages.find(m => m?.source?.kind === SOURCE_KIND)?.content?.[0]?.text ?? ''
}
const results = []
for (const [index, row] of snapshot.rows.entries()) {
  const a = await inject(row, false), b = await inject(row, true)
  assert.ok(a, `missing L1 row ${index + 1}`)
  const m = s => s.match(/<tdai_recalled_L1_memories>[\s\S]*?<\/tdai_recalled_L1_memories>/)?.[0] ?? ''
  assert.deepEqual(Buffer.from(m(a)), Buffer.from(m(b)))
  assert.equal(b, `${renderRecallPrinciples()}\n\n${a}`)
  // Ensure the exact production renderer generated the block; account for its 4000-char budget.
  const sorted = row.items.map(x => ({ ...x })).sort((x, y) => (y.score ?? -Infinity) - (x.score ?? -Infinity))
  while (sorted.length && renderRecalledL1(sorted).length > 4000) sorted.pop()
  assert.equal(m(a), renderRecalledL1(sorted))
  results.push({ seq: row.seq, query: row.query, a, b })
}
console.log(JSON.stringify({ passed: results.length, snapshotRows: snapshot.rows.length, results }))
