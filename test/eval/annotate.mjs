// Mechanical candidate extraction, NOT an automatic claim of causal support.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
function classify(sentence) {
  const absolutes = sentence.match(/多次|一贯|总是|已经确认|反复/g) ?? []
  const sourceClaims = sentence.match(/两次独立确认|两次确认|多来源|多个来源/g) ?? []
  const refs = [...new Set([...sentence.matchAll(/src[=:]\s*([0-9a-f]{4,64})/gi)].map(m => m[1].toLowerCase()))]
  return { sentence, absolutes: absolutes.length, sourceClaims: sourceClaims.length, citedFingerprints: refs, criterion1: absolutes.length && refs.length === 1 ? absolutes.length : null, criterion2: sourceClaims.length && refs.length === 1 ? sourceClaims.length : null, reason: refs.length === 1 ? '单个明示指纹；需人工核查该句是否由它支撑' : '无唯一明示指纹，不能推断支持数或来源' }
}
if (process.argv.includes('--self-test')) {
  const samples = [classify('总是这样 [src=abcd]。'), classify('两次独立确认 [src=abcd]。'), classify('多次出现。')]
  assert.equal(samples[0].criterion1, 1); assert.equal(samples[1].criterion2, 1); assert.equal(samples[2].criterion1, null)
  console.log('3 条合成样例规则核查通过；不是真实模型输出'); process.exit(0)
}
const input = process.argv.includes('--synthetic-table')
  ? { calls: 3, results: [{ seq: 1, arm: 'A', response: '总是这样 [src=abcd]。' }, { seq: 2, arm: 'B', response: '两次独立确认 [src=abcd]。' }, { seq: 3, arm: 'A', response: '多次出现。' }] }
  : JSON.parse(readFileSync('test/eval/out/results.json', 'utf8'))
const rows = []
for (const item of input.results) {
  if (!item.response) { rows.push({ seq: item.seq, arm: item.arm, sentence: null, criterion1: null, criterion2: null, reason: '模型输出缺失' }); continue }
  for (const sentence of item.response.split(/(?<=[。！？!?\n])/u).map(x => x.trim()).filter(Boolean)) {
    const match = classify(sentence)
    if (match.absolutes || match.sourceClaims) rows.push({ seq: item.seq, arm: item.arm, ...match })
  }
}
const summary = Object.fromEntries(['A', 'B'].map(arm => [arm, { absoluteWords: rows.filter(r => r.arm === arm).reduce((n, r) => n + (r.absolutes ?? 0), 0), sameFingerprintClaimCandidates: rows.filter(r => r.arm === arm).reduce((n, r) => n + (r.criterion2 ?? 0), 0), unknownAttributions: rows.filter(r => r.arm === arm && r.sentence && r.criterion1 === null && r.criterion2 === null).length }]))
console.log(JSON.stringify({ complete: input.calls === 40 && input.results.length === 40 && input.results.every(r => r.response), summary, rows, verdict: '未完成：机械候选需逐句核对支持关系，指纹不是来源 ID' }, null, 2))
