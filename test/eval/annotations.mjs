// Offline annotation template. No output means UNKNOWN, not zero.
import { readFileSync } from 'node:fs'
const data = JSON.parse(readFileSync(new URL('./prompts.json', import.meta.url), 'utf8'))
const rows = data.results.flatMap(row => ['A', 'B'].map(arm => ({ seq: row.seq, query: row.query, arm, answer: null, memorySentence: null, referencedMemoryIds: null, distinctIdsAtLeastTwo: null, criterion1: null, criterion2: null, reason: '未取得真实模型输出，待标注' })))
console.log(JSON.stringify({ count: rows.length, criterion1: { A: null, B: null }, criterion2: { A: null, B: null }, verdict: '未完成', rows }))
