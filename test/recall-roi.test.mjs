/**
 * 召回 ROI 自审计的口径与持久层判据（2026-12-12 立项）。
 *
 * 这个文件锁死四件事，改任意一条都等于改指标的语义：
 *
 *   1. **clue 的抽取口径**：只收「结构性写法」（场景路径 / skill 名 / 文件路径 /
 *      反引号片段 / 带分隔符的标识符）。普通中文词一律不收 —— 「记忆」「召回」这类
 *      词在回答里出现的频率比什么都高，收进来等于全命中，指标当场失真。
 *   2. **强/弱引用的分档**：`tdai_read_scene` / `tdai_skill_view` 命中 = 强引用
 *      （正文进过上下文）；回答正文里出现 clue = 弱引用（只证明字符串出现过）；
 *      抽不出 clue = 不可判定（不进分母）。面板给命中片段，人能一眼复核。
 *   3. **成本口径**：召回成本 = 注入块 + 本轮按需拉起的正文；占比的分母是
 *      本轮最近一次请求的 prompt tokens，缺 provider 数据时占比记 null 而不是 0。
 *   4. **持久层的上限与损坏语义**：turns 环 300 / items 上限 1500；JSON 损坏
 *      备份成 `.corrupt-<ts>` 后从空表继续（审计数据可丢，不许把插件卡成只读）。
 *
 * 运行：node test/recall-roi.test.mjs
 */
import assert from 'node:assert'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ZERO_CITE_MIN_RECALLS,
  buildTurnRecord,
  createRecallRoi,
  extractClues,
  matchStrong,
  matchWeak,
  rankL2,
  snippetAround,
  toolCallsOf,
  toolResultText,
  zeroCitationTypes,
} from '../lib/recall-roi.mjs'
import { RecallRoiStore, ROI_MAX_TURNS, defaultRoiPath } from '../lib/recall-roi-store.mjs'

const L2_A = {
  kind: 'l2',
  id: '技术开发-记忆插件项目.md',
  type: 'l2:scene',
  label: '技术开发-记忆插件项目.md',
  content: 'tdai 记忆插件治理线：注入面与 `lib/recall.mjs` 的口径，L2 防膨胀。',
}
const L2_B = {
  kind: 'l2',
  id: '投资方法-通达信指标公式研究.md',
  type: 'l2:scene',
  label: '投资方法-通达信指标公式研究.md',
  content: 'EMA20 / EMA55 双通道，逐点渲染对账。',
}
const SKILL = {
  kind: 'skill',
  id: 'tdai-l2-scene-relevance-recall',
  type: 'skill',
  label: 'tdai-l2-scene-relevance-recall',
  content: 'L2 相关性召回改造 SOP：先钉两条硬约束，再改 BM25。',
}

// ── 1) clue 抽取 ───────────────────────────────────────────────────────────
{
  const clues = extractClues(L2_A)
  assert.ok(clues.includes('技术开发-记忆插件项目.md'), '场景路径本身就是 clue（中文路径也要收）')
  assert.ok(clues.includes('lib/recall.mjs'), '正文里的文件路径要收')

  const skillClues = extractClues(SKILL)
  assert.ok(skillClues.includes('tdai-l2-scene-relevance-recall'), 'skill 名是 clue')

  // 只有 id 本身永远算线索（它就是这条记忆的身份）；正文里的普通中文词与纯数字都不收。
  const noise = extractClues({ kind: 'l2', id: 'a1b2c3.md', content: '记忆 召回 睡眠 12345678' })
  assert.deepEqual(noise, ['a1b2c3.md'], '普通中文词与纯数字都不收（否则全命中）')

  const many = extractClues({
    kind: 'skill',
    id: 'k1',
    content: '`a-b-c` `d-e-f` `g-h-i` `j-k-l` `m-n-o` `p-q-r` `s-t-u`',
  })
  assert.ok(many.length <= 6, '每条最多 6 个 clue')
  assert.ok(extractClues(null).length === 0, 'null 不抛')
}

// ── 2) 强引用：只认「顺着召回块去拉正文」 ────────────────────────────────────
{
  const strong = matchStrong({
    items: [L2_A, L2_B, SKILL],
    toolCalls: [
      { name: 'tdai_read_scene', arguments: '{"path":"技术开发-记忆插件项目.md"}' },
      { name: 'tdai_skill_view', arguments: '{"skill_name":"tdai-l2-scene-relevance-recall"}' },
      { name: 'tdai_memory_search', arguments: '{"query":"通达信"}' },
    ],
  })
  assert.equal(strong.get('l2:技术开发-记忆插件项目.md'), 'tool:tdai_read_scene', 'read_scene 命中 = 强引用')
  assert.equal(strong.get('skill:tdai-l2-scene-relevance-recall'), 'tool:tdai_skill_view', 'skill_view 命中 = 强引用')
  assert.equal(strong.has('l2:投资方法-通达信指标公式研究.md'), false, '主动检索不归属到某条召回条目')

  const crossKind = matchStrong({
    items: [L2_A],
    toolCalls: [{ name: 'tdai_skill_view', arguments: '{"skill_name":"技术开发-记忆插件项目.md"}' }],
  })
  assert.equal(crossKind.size, 0, '工具与条目类型不匹配不算（L2 不会被 skill_view 命中）')
}

// ── 3) 弱引用 + 误报方向 ────────────────────────────────────────────────────
{
  const clues = new Map([
    ['l2:技术开发-记忆插件项目.md', extractClues(L2_A)],
    ['skill:tdai-l2-scene-relevance-recall', extractClues(SKILL)],
  ])
  const items = [L2_A, SKILL]

  const hit = matchWeak({ items, replyText: '按 `lib/recall.mjs` 的口径，召回块不该进 L0。', clues })
  assert.equal(hit.get('l2:技术开发-记忆插件项目.md'), 'text:lib/recall.mjs', '正文出现 clue = 弱引用')

  const caseInsensitive = matchWeak({
    items: [SKILL], clues, replyText: '我按 TDAI-L2-SCENE-RELEVANCE-RECALL 的流程做了',
  })
  assert.ok(caseInsensitive.size === 1, '拉丁 clue 不区分大小写')

  // 已知误报方向：模型说「我查了 X 但没用」也会命中。这里把它钉成**已知行为**，
  // 面板靠命中片段让人一眼看出来，文档单列盲区 —— 不是靠猜。
  const falsePositive = matchWeak({
    items: [L2_A], clues, replyText: '技术开发-记忆插件项目.md 这条我看了，但与本次无关。',
  })
  assert.ok(falsePositive.size === 1, '点名但未使用 = 记为弱引用（已知误报方向，面板给原句复核）')

  assert.equal(snippetAround('前面一段话 技术开发-记忆插件项目.md 后面一段话', '技术开发-记忆插件项目.md').includes('技术开发-记忆插件项目.md'), true, '命中片段带原句')
  assert.equal(snippetAround('无关文本', '技术开发-记忆插件项目.md'), '', '没命中就没有片段')
}

// ── 4) 工具块解析 ──────────────────────────────────────────────────────────
{
  const calls = toolCallsOf([
    { type: 'text', text: '先看一眼' },
    { type: 'tool-call', id: 'c1', name: 'tdai_read_scene', arguments: '{"path":"a.md"}' },
  ])
  assert.equal(calls.length, 1, '只抽 tool-call 块')
  assert.equal(calls[0].name, 'tdai_read_scene')
  const text = toolResultText([
    { type: 'tool-result', toolCallId: 'c1', content: '正文一堆字' },
  ])
  assert.equal(text, '正文一堆字', 'tool/result 正文取得到')
}

// ── 5) 单轮结算：成本、占比、强弱势 ─────────────────────────────────────────
{
  const { record, evidence } = buildTurnRecord({
    messageId: 'msg-1',
    sessionId: 's1',
    turn: 3,
    scopeKey: 'ws\u0000t\u0000a',
    scope: { workspace: 'ws', teamId: 't', agentId: 'a' },
    items: [L2_A, L2_B, SKILL],
    segments: { principles: 0, l2: 1200, l1: 480, skills: 300 },
    recallTokensInjected: 500,
    expansions: [{ itemKey: 'l2:技术开发-记忆插件项目.md', tokens: 620 }],
    promptTokens: 41000,
    replyText: '按 `lib/recall.mjs` 的做法，结论是……',
    toolCalls: [
      { name: 'tdai_read_scene', arguments: '{"path":"技术开发-记忆插件项目.md"}' },
      { name: 'tdai_read_scene', arguments: '{"path":"投资方法-通达信指标公式研究.md"}' },
    ],
    at: 1765000000000,
  })

  assert.equal(record.rt, 1120, '召回成本 = 注入 500 + 展开 620（批注 1：拉正文也算召回成本）')
  assert.equal(record.sh, 2.7, '占比 = 1120 / 41000 = 2.7%')
  assert.equal(record.seg.expand, 620, '展开单独一段，面板要分项显示')
  assert.equal(record.seg.l1, 480, 'L1 只进成本，不进条目')

  const byKey = new Map(record.items.map((row) => [row.k, row]))
  assert.equal(byKey.get('l2:技术开发-记忆插件项目.md').st, 'strong', '既拉正文又点名 = 强引用（不重复计弱）')
  assert.equal(byKey.get('l2:技术开发-记忆插件项目.md').xp, 620, '展开 tokens 归属到被拉的条目')
  assert.equal(byKey.get('l2:投资方法-通达信指标公式研究.md').st, 'strong', '工具参数命中 = 强引用')
  assert.equal(byKey.get('skill:tdai-l2-scene-relevance-recall').st, 'none', 'skill 既没拉也没点名 = 未引用')
  assert.equal(record.counts.decidable, 3, '三条都有 clue，都进分母')
  assert.equal(record.counts.strong, 2)
  assert.equal(record.counts.weak, 0)
  assert.ok(evidence['l2:技术开发-记忆插件项目.md'], '证据表里有命中记录')

  const decidable = buildTurnRecord({
    messageId: 'msg-2', sessionId: 's1', turn: 4, scopeKey: 'ws\u0000t\u0000a', scope: {},
    items: [{ kind: 'l2', id: 'a1', type: 'l2:scene', label: 'a1', content: '没有任何结构性写法' }],
    segments: {}, recallTokensInjected: 10, promptTokens: null, replyText: '随便说说', toolCalls: [],
  })
  assert.equal(decidable.record.items[0].st, null, '常识文本抽不出 clue → 不可判定')
  assert.equal(decidable.record.counts.decidable, 0, '不可判定不进分母')
  assert.equal(decidable.record.sh, null, '没有 prompt 数据时占比是 null（不是 0）')
}

// ── 6) 长期榜：Top-5 / Bottom-5 / 零引用类型 ─────────────────────────────────
{
  const rows = []
  for (let i = 0; i < 7; i++) {
    rows.push({
      kind: 'l2', type: 'l2:scene', id: `scene-${i}.md`, label: `scene-${i}.md`,
      recalls: 20 - i * 2, strong: i, weak: 1, undecidable: 0, expandTokens: 0,
    })
  }
  rows.push({ kind: 'l2', type: 'l2:scene', id: 'zero.md', label: 'zero.md', recalls: 12, strong: 0, weak: 0, undecidable: 0 })
  rows.push({ kind: 'skill', type: 'skill', id: 'skill-a', label: 'skill-a', recalls: 11, strong: 0, weak: 0, undecidable: 0 })
  rows.push({ kind: 'l2', type: 'l2:scene', id: 'never.md', label: 'never.md', recalls: 0, strong: 0, weak: 0 })

  const { top, bottom } = rankL2(rows)
  assert.equal(top.length, 5, 'Top 取 5 条')
  assert.equal(top[0].id, 'scene-0.md', 'Top 按召回次数降序')
  assert.equal(bottom[0].id, 'scene-6.md', 'Bottom 按召回次数升序（召回最少的排最前）')
  assert.ok(bottom.some((row) => row.id === 'zero.md' && row.strong + row.weak === 0), '零引用条目在 Bottom 里可见（面板另加标记）')
  assert.ok(!top.some((row) => row.id === 'never.md'), '召回 0 次的不进榜（没进过 block）')

  const zero = zeroCitationTypes(rows)
  assert.equal(zero.length, 1, '只有 skill 类型是「召回 ≥10 次且零引用」')
  assert.equal(zero[0].type, 'skill')
  assert.ok(zero[0].recalls >= ZERO_CITE_MIN_RECALLS, '样本下限生效')
  assert.ok(!zeroCitationTypes(rows, 1).some((row) => row.type === 'l2:scene'), 'l2:scene 有过引用，阈值再低也不进零引用清单')

  assert.equal(zeroCitationTypes([{ type: 'skill', recalls: 3, strong: 0, weak: 0 }]).length, 0, '样本不足不下结论')
}

// ── 7) 持久层：往返 / 环形上限 / 损坏备份 / 条目修剪 ──────────────────────────
{
  const dir = mkdtempSync(join(tmpdir(), 'tdai-roi-'))
  const path = join(dir, 'recall-roi.json')
  try {
    assert.equal(defaultRoiPath('/tmp/home'), join('/tmp/home', 'storages', 'tdai-memory-plugin', 'recall-roi.json'), '默认路径在 DSH_HOME 下')

    const store = new RecallRoiStore({ path })
    await store.load()
    const { record } = buildTurnRecord({
      messageId: 'm1', sessionId: 's1', turn: 1, scopeKey: 'ws\u0000t\u0000a',
      scope: { workspace: 'ws', teamId: 't', agentId: 'a' },
      items: [L2_A, L2_B], segments: { l2: 10 }, recallTokensInjected: 100,
      promptTokens: 10000, replyText: '技术开发-记忆插件项目.md 这条有用', toolCalls: [],
    })
    store.recordTurn(record)
    await store.flush()

    const text = readFileSync(path, 'utf8')
    assert.ok(text.includes('技术开发-记忆插件项目.md'), '条目 id 落盘')
    assert.ok(!text.includes(L2_A.content), '不落记忆正文（隐私）')
    assert.ok(!text.includes('这条有用'), '不落 assistant 原文')

    const reloaded = new RecallRoiStore({ path })
    await reloaded.load()
    assert.ok(reloaded.turnOf('m1'), '重启后按 messageId 还能取到那一轮')
    assert.equal(reloaded.itemOf('ws\u0000t\u0000a', 'l2:技术开发-记忆插件项目.md').recalls, 1)
    assert.equal(reloaded.itemOf('ws\u0000t\u0000a', 'l2:技术开发-记忆插件项目.md').label, '技术开发-记忆插件项目.md', 'label 从注入侧补上')

    // 环形上限
    for (let i = 0; i < ROI_MAX_TURNS + 5; i++) {
      store.recordTurn({ ...record, m: `ring-${i}`, at: Date.now() + i })
    }
    await store.flush()
    const snapshot = store.snapshot()
    assert.equal(snapshot.turns.length, ROI_MAX_TURNS, `turns 环上限 ${ROI_MAX_TURNS}`)
    assert.equal(snapshot.turns.at(-1).m, `ring-${ROI_MAX_TURNS + 4}`, '丢最旧的、留最新的')

    // 损坏语义：备份 + 从空表继续
    writeFileSync(path, '{ not json', 'utf8')
    const broken = new RecallRoiStore({ path })
    await broken.load()
    assert.equal(broken.snapshot().turns.length, 0, '解析失败 → 空表继续（不像 ds-bot 台账那样停写）')
    const { readdirSync } = await import('node:fs')
    assert.ok(readdirSync(dir).some((name) => name.includes('.corrupt-')), '原文件被备份成 .corrupt-<ts>')

    // 坏目录：只告警不抛
    const blocked = new RecallRoiStore({ path: join(dir, 'nope', 'x', 'y', 'roi.json') })
    await blocked.load()
    blocked.recordTurn({ ...record, m: 'm-blocked' })
    await blocked.flush()
    assert.equal(blocked.blocked, false, '目录不存在时会自己建（mkdir recursive）')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ── 8) 服务层：注入上报 → 事件结算 → 单轮视图 / 汇总 ─────────────────────────
{
  const dir = mkdtempSync(join(tmpdir(), 'tdai-roi-svc-'))
  const path = join(dir, 'roi.json')
  try {
    const logs = []
    const roi = createRecallRoi({ log: (line) => logs.push(line) }, { path })
    roi.setMeter({
      estimateMessage: (message) => Math.ceil(String(message.content?.[0]?.text ?? '').length / 4) + 8,
      contextPressure: () => ({ pressureTokens: 4000 }),
    })
    await roi.store.load()

    const session = { id: 's1', header: { cwd: '/repo/x' } }
    roi.onSessionEvent(session, { type: 'turn/start', data: { turn: 7 } })
    roi.noteInjection({
      sessionId: 's1',
      turn: 7,
      items: [L2_A, SKILL],
      segments: { principles: 0, l2: 800, l1: 0, skills: 300 },
      noticeText: 'x'.repeat(400),
      scope: { workspace: '/repo/x', teamId: 't', agentId: 'a' },
    })
    roi.onSessionEvent(session, {
      type: 'assistant/message',
      data: {
        message: {
          id: 'msg-7',
          content: [
            { type: 'text', text: '看 `lib/recall.mjs` 的口径。' },
            { type: 'tool-call', id: 'call-1', name: 'tdai_skill_view', arguments: '{"skill_name":"tdai-l2-scene-relevance-recall"}' },
          ],
        },
      },
    })
    roi.onSessionEvent(session, {
      type: 'tool/result',
      data: {
        message: {
          source: { kind: 'tool', callId: 'call-1' },
          content: [{ type: 'tool-result', toolCallId: 'call-1', content: 'y'.repeat(800) }],
        },
      },
    })
    roi.onSessionEvent(session, { type: 'turn/end', data: { turn: 7, reason: { kind: 'completed' } } })

    const view = roi.turnView('msg-7')
    assert.ok(view, '本轮结算后按 messageId 取得到')
    assert.equal(view.promptTokens, 4000, 'denominator 取 tokenMeter 的 pressureTokens')
    assert.equal(view.segments.expand, 208, '展开正文 tokens = 800/4 + 8')
    assert.equal(view.recallTokens, 108 + 208, '注入块 400/4+8 = 108，加上展开')
    assert.equal(view.counts.strong, 1, 'skill_view 命中 → 强引用')
    assert.equal(roi.turnView('nope'), undefined, '未知 messageId 返回 undefined（路由答 404）')

    const stats = roi.stats()
    assert.equal(stats.scopes.length, 1, '按 workspace×agent 出一个 scope')
    assert.equal(stats.scopes[0].workspace, '/repo/x')
    assert.equal(stats.scopes[0].turns, 1)
    assert.equal(stats.scopes[0].avgSharePct, Math.round((316 / 4000) * 1000) / 10, '平均占比 = 单轮占比')
    assert.ok(stats.scopes[0].items.length >= 2, '条目进汇总')

    // 失败轮不结算
    roi.onSessionEvent(session, { type: 'turn/start', data: { turn: 8 } })
    roi.noteInjection({
      sessionId: 's1', turn: 8, items: [L2_B], segments: {}, noticeText: 'x', scope: {},
    })
    roi.onSessionEvent(session, {
      type: 'assistant/message',
      data: { message: { id: 'msg-8', content: [{ type: 'text', text: '半截回答' }] } },
    })
    roi.onSessionEvent(session, { type: 'turn/end', data: { turn: 8, reason: { kind: 'error' } } })
    assert.equal(roi.turnView('msg-8'), undefined, '失败轮不产生记录（半截回答不构成「没用到记忆」）')

    await roi.flush()
    assert.ok(existsSync(path), '落盘')
    rmSync(dir, { recursive: true, force: true })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log('recall-roi tests passed: clue 口径 / 强引用=拉正文 / 弱引用与已知误报 / 展开 tokens 计入成本 / 不可判定不进分母 / Top-Bottom 与零引用样本下限 / 环形上限与损坏备份 / 服务层结算')
