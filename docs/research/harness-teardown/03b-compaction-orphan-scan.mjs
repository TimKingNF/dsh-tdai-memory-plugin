#!/usr/bin/env node
/**
 * 只读扫描：统计 dsh 会话里「压缩锁未释放」（孤立 compaction/start）的受害会话。
 *
 * 判据不是自创的，逐字复刻内核 dsh-compaction-basic/src/region.ts:313-319
 * （assertCompactionInactive）：
 *
 *   if (unmatchedCompactionStart === undefined
 *     || (latestEndSeedSeq !== undefined && latestEndSeedSeq > unmatchedCompactionStart.seq)) return
 *   throw new ManualCompactionError('busy', ...)
 *
 * 即：从日志末尾倒序扫到的第一条 compaction 生命周期事件若是 start，
 * 且不存在 seq 更大的 session/end-seed，则该会话的锁处于「占用中」——
 * 自动压缩与手动 /compact 都会被 busy 挡住。
 *
 * 只读：不打开 session.lock、不写任何会话文件、不调用 dsh 运行时。
 * 用法：node 03b-compaction-orphan-scan.mjs [--json out.json] [--all]
 *   --all  连不活跃会话也逐条打印
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import { join } from 'node:path'

const HOME = process.env.HOME
// 允许用环境变量指向构造的测试数据目录（自检用），默认扫真实会话目录
const ROOT = process.env.DSH_SESSIONS_ROOT ?? join(HOME, '.dsh', 'sessions')
const argv = process.argv.slice(2)
const jsonOut = (() => { const i = argv.indexOf('--json'); return i >= 0 ? argv[i + 1] : null })()
const showAll = argv.includes('--all')
const DAY = 86400000
const now = Date.now()

function walk(dir, out = []) {
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    // 两种历史命名都收：session.v4.jsonl.zstd（v4）与 session.jsonl.zstd（version 0/旧版）
    else if (/^session(\..*)?\.jsonl\.zstd$/.test(e.name)) out.push(p)
  }
  return out
}

const files = walk(ROOT)
const rows = []
const typeTotals = Object.create(null)

for (const file of files) {
  const st = statSync(file)
  const rec = {
    file,
    dir: file.slice(ROOT.length + 1, file.indexOf('/session-')),
    bytes: st.size,
    mtime: st.mtimeMs,
    idleDays: +((now - st.mtimeMs) / DAY).toFixed(1),
    ok: false,
    error: null,
    events: 0,
    lastSeq: null,
    header: null,
    // 判定相关
    lastLifecycle: null,        // {type, seq, turn, compactionId}
    lastEndSeedSeq: null,
    blocked: false,             // 复刻内核判据：为 true 即「压缩锁占用中」
    afterStartEvents: null,     // 孤立 start 之后还有多少条事件
    afterStartUserMsgs: null,   // 其中多少条是真人 user 消息
    afterStartTurnsClosed: null,// start 之后有无 turn/end（判断是否崩溃遗留）
    compactionStarts: 0,
    compactionEnds: 0,
    compactionErrors: 0,
    endSeeds: 0,
    // 活跃度
    lastUserAt: null,
    lastTurnEndSeq: null,
    maxTurn: null,
  }
  let buf, text
  try {
    buf = zstdDecompressSync(readFileSync(file))
    text = buf.toString('utf8')
  } catch (e) {
    rec.error = `decompress: ${e.message}`
    rows.push(rec)
    continue
  }
  buf = null

  const lines = text.split('\n')
  text = null
  const evs = []
  let bad = 0
  for (const line of lines) {
    if (!line) continue
    try { evs.push(JSON.parse(line)) } catch { bad += 1 }
  }
  if (bad) rec.error = `badjson:${bad}`
  if (!evs.length) { rec.error = rec.error ?? 'empty'; rows.push(rec); continue }

  const header = evs[0].type === 'session' ? evs.shift() : null
  rec.header = header ? { id: header.id, cwd: header.cwd, createdAt: header.createdAt, isSeeded: header.isSeeded, delegationDepth: header.delegationDepth, agentPreset: header.agentPreset } : null
  rec.events = evs.length
  rec.lastSeq = evs.length ? evs[evs.length - 1].seq ?? null : null
  rec.ok = true

  let lastStart = null
  let lastTurnEndAfter = false
  for (const ev of evs) {
    const t = ev.type
    typeTotals[t] = (typeTotals[t] ?? 0) + 1
    if (t === 'compaction/start') {
      rec.compactionStarts += 1
      lastStart = ev
      rec.lastLifecycle = { type: t, seq: ev.seq, turn: ev.data?.turn ?? null, compactionId: ev.data?.compactionId ?? null }
    } else if (t === 'compaction/end') {
      rec.compactionEnds += 1
      if (ev.data?.error !== undefined) rec.compactionErrors += 1
      rec.lastLifecycle = { type: t, seq: ev.seq, turn: ev.data?.turn ?? null, compactionId: ev.data?.compactionId ?? null, error: ev.data?.error ?? null }
    } else if (t === 'session/end-seed') {
      rec.endSeeds += 1
      rec.lastEndSeedSeq = ev.seq
    }
    if (t === 'turn/end') { rec.lastTurnEndSeq = ev.seq; rec.maxTurn = ev.data?.turn ?? rec.maxTurn }
    if (t === 'user/message' && ev.data?.source?.kind === 'user') rec.lastUserAt = ev.time ?? null
  }

  rec.blocked = rec.lastLifecycle?.type === 'compaction/start'
    && !(rec.lastEndSeedSeq !== null && rec.lastEndSeedSeq > rec.lastLifecycle.seq)

  if (rec.blocked && lastStart) {
    const after = evs.filter(ev => ev.seq > lastStart.seq)
    rec.afterStartEvents = after.length
    rec.afterStartUserMsgs = after.filter(ev => ev.type === 'user/message' && ev.data?.source?.kind === 'user').length
    rec.afterStartTurnsClosed = after.some(ev => ev.type === 'turn/end')
  }
  rows.push(rec)
}

const victims = rows.filter(r => r.blocked)
const openTurnAtStart = victims.filter(r => r.lastLifecycle?.turn !== null)
const errs = rows.filter(r => !r.ok)

const summary = {
  scannedAt: new Date().toISOString(),
  sessionRoot: ROOT,
  files: rows.length,
  parseFailures: errs.length,
  compactionStarts: rows.reduce((a, r) => a + r.compactionStarts, 0),
  compactionEnds: rows.reduce((a, r) => a + r.compactionEnds, 0),
  compactionErrors: rows.reduce((a, r) => a + r.compactionErrors, 0),
  sessionsWithCompaction: rows.filter(r => r.compactionStarts > 0).length,
  victims: victims.length,
  victimsActive7d: victims.filter(r => r.idleDays <= 7).length,
  victimsActive30d: victims.filter(r => r.idleDays <= 30).length,
  victimsWithOpenTurnInStart: openTurnAtStart.length,
  victimsWithLaterUserMsg: victims.filter(r => (r.afterStartUserMsgs ?? 0) > 0).length,
  victimsWithLaterTurnEnd: victims.filter(r => r.afterStartTurnsClosed === true).length,
  eventTypeTotals: typeTotals,
}

const fmt = d => new Date(d).toISOString().slice(0, 16).replace('T', ' ')
console.log('=== compaction 锁扫描（只读）===')
console.log(`扫描 ${summary.files} 个会话文件，解析失败 ${summary.parseFailures}`)
console.log(`压缩事件总账：start ${summary.compactionStarts} / end ${summary.compactionEnds}（其中 error ${summary.compactionErrors}），涉及 ${summary.sessionsWithCompaction} 个会话`)
console.log(`受害会话（锁占用中）: ${summary.victims} —— 近 7 天活跃 ${summary.victimsActive7d}，近 30 天 ${summary.victimsActive30d}`)
console.log(`  其中 start 时 turn 非空: ${summary.victimsWithOpenTurnInStart}`)
console.log(`  start 之后仍有真人消息: ${summary.victimsWithLaterUserMsg}`)
console.log(`  start 之后仍有 turn/end: ${summary.victimsWithLaterTurnEnd}`)
console.log('')
const list = showAll ? victims : victims.slice().sort((a, b) => a.idleDays - b.idleDays).slice(0, 30)
if (list.length) {
  console.log('受害会话明细（按最近活跃排序）：')
  console.log(['idle天', '大小KB', '事件', 'start seq', 'start turn', 'start后事件', 'start后真人', 'start后turnEnd', '最后活跃', '会话id', 'cwd'].join('\t'))
  for (const r of list) {
    console.log([
      r.idleDays,
      Math.round(r.bytes / 1024),
      r.events,
      r.lastLifecycle.seq,
      r.lastLifecycle.turn ?? 'null',
      r.afterStartEvents ?? '-',
      r.afterStartUserMsgs ?? '-',
      r.afterStartTurnsClosed ? 'yes' : 'no',
      fmt(r.mtime),
      r.header?.id ?? '',
      r.header?.cwd ?? '',
    ].join('\t'))
  }
}
if (errs.length) {
  console.log('\n解析失败（需人工核，不能当作无受害）：')
  for (const r of errs.slice(0, 20)) console.log(`  ${r.error}\t${r.file}`)
}
if (jsonOut) {
  writeFileSync(jsonOut, JSON.stringify({ summary, victims, failures: errs }, null, 1))
  console.log(`\nJSON 已写出: ${jsonOut}`)
}
