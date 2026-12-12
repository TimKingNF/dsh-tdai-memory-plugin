#!/usr/bin/env node
/**
 * 03b 扫描器的自检（验证验证器）。
 * 用构造的会话日志证明「0 受害」不是脚本写死的结果：
 *   A 正常配对 start→end        → 不得报
 *   B 孤立 start，无更晚 endSeed → 必须报
 *   C 孤立 start，但其后有 endSeed → 不得报（内核放行条件）
 *   D start→end→start(孤立)     → 必须报（看最后一条生命周期事件）
 *
 * 只写系统临时目录，不碰 ~/.dsh/sessions。
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { zstdCompressSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'compaction-selftest-'))
const cases = [
  { name: 'A-paired', events: [['compaction/start', 10], ['compaction/end', 12]], expect: false },
  { name: 'B-orphan', events: [['compaction/start', 10], ['user/message', 11]], expect: true },
  { name: 'C-orphan-then-seed', events: [['compaction/start', 10], ['session/end-seed', 20]], expect: false },
  { name: 'D-paired-then-orphan', events: [['compaction/start', 5], ['compaction/end', 6], ['compaction/start', 10]], expect: true },
]

for (const c of cases) {
  const dir = join(root, '--fake-workspace--', `session-${c.name}`, '')
  mkdirSync(dir, { recursive: true })
  const header = { type: 'session', version: 4, id: `session-${c.name}`, createdAt: Date.now(), cwd: '/fake', isSeeded: false, delegationDepth: 0, agentPreset: 'standard' }
  const evs = [header]
  let i = 0
  for (const [type, seq] of c.events) {
    evs.push({
      type,
      seq,
      time: 1797000000000 + (i++) * 1000,
      data: type === 'compaction/start'
        ? { compactionId: `c-${seq}`, turn: 2 }
        : type === 'compaction/end'
          ? { compactionId: `c-${seq}`, turn: 2 }
          : type === 'session/end-seed'
            ? {}
            : { source: { kind: 'user' }, content: [] },
    })
  }
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(evs.map(e => JSON.stringify(e)).join('\n') + '\n')))
}

console.log(`构造数据: ${root}`)
const { execFileSync } = await import('node:child_process')
const out = execFileSync(process.execPath, [new URL('./03b-compaction-orphan-scan.mjs', import.meta.url).pathname, '--all'], {
  env: { ...process.env, DSH_SESSIONS_ROOT: root },
  encoding: 'utf8',
})
console.log(out)
const reported = new Set([...out.matchAll(/session-([A-Za-z-]+)/g)].map(m => m[1]))
let pass = true
for (const c of cases) {
  const got = reported.has(c.name) || out.includes(c.name)
  const ok = got === c.expect
  if (!ok) pass = false
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.name}: 期望${c.expect ? '报出' : '不报'}，实际${got ? '报出' : '不报'}`)
}
rmSync(root, { recursive: true, force: true })
console.log(pass ? '\n自检通过：扫描器能区分四种情形' : '\n自检失败：判据实现有误')
process.exit(pass ? 0 : 1)
