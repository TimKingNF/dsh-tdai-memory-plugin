/**
 * 召回 ROI 自审计：把「记忆召回有没有用」变成可核对的数。
 *
 * ── 两个指标（口径写死，见 docs/recall-roi.zh-CN.md）──────────────────────────
 *
 *   1. **召回 token 成本与占比**
 *      `recallTokens` = 本轮注入的通知块（L2 / L1 / skill / 原则段）
 *                     + 本轮**按需拉起的正文**（`tdai_read_scene` / `tdai_skill_view` 的结果）
 *      `sharePct`    = recallTokens / 本轮最近一次请求的 prompt tokens
 *
 *      为什么要算「按需拉起的正文」：召回块只是索引，真正贵的是模型顺着索引把
 *      L2 全文 / skill 正文拉进上下文那一下。只算注入块会系统性低估召回成本
 *      （一条 8.5 KB 的 L2 全文比整块索引还贵）。
 *
 *   2. **引用**：分强/弱两档，外加「不可判定」
 *      - 强引用（strong）：本轮调用了 `tdai_read_scene{path}` / `tdai_skill_view{name}`
 *        命中该条 —— 正文进过上下文，近乎确定「被看过」；
 *      - 弱引用（weak）：本轮 assistant 回复正文里出现该条的 distinctive clue ——
 *        只证明「这个字符串出现过」，意译复述会漏、点名却没用会误报；
 *      - 不可判定（null）：条目抽不出 clue，不进分母。
 *      `引用率 = (strong + weak) / 可判定`，同时单列强引用率。
 *
 *      **这不是「语义使用率」**：DSH 里没有可靠的语义级信号，自动判定只能做到
 *      字符串级。所以面板给命中原句片段供人一眼复核，文档单列盲区。
 *
 * ── 范围：L2 场景 + 云端 skill ─────────────────────────────────────────────
 *
 * L1 原子记忆**不建条目统计**（2026-12-12 决定：原子记忆没有统计价值），但它的
 * token 成本照算（它确实进了 prompt）。所以 L1 只出现在 `segments.l1`，不出现在
 * `items` / 引用率 / Top-N 里。
 *
 * ── 只审计成功轮次 ─────────────────────────────────────────────────────────
 *
 * `turn/end.reason.kind === 'completed'` 才结算。失败/中止轮的半截回答不构成
 * 「没用到记忆」，把它们算进分母会把失败率伪装成零引用。
 *
 * ── fail-open ─────────────────────────────────────────────────────────────
 *
 * 审计是旁路：无 tokenMeter、无 connection、写盘失败、数据损坏，一律降级
 * （占比不可得 / 不出图标 / 只告警），绝不影响召回与主链路。
 */
import { RecallRoiStore, defaultRoiPath, scopeKeyOf } from './recall-roi-store.mjs'

/** 单轮累计的 assistant 文本上限（字符）。超了截断：审计不需要整篇回答。 */
const TURN_TEXT_MAX_CHARS = 20000

/** 单轮记录多少个 tool-call（只用于「强引用」判定，不需要全量）。 */
const TURN_TOOL_CALL_MAX = 60

/** 每条条目最多抽几个 clue。 */
const MAX_CLUES_PER_ITEM = 6

/** 设置页「零引用」建议的样本下限：召回不足 10 次不下结论。 */
export const ZERO_CITE_MIN_RECALLS = 10

/** 泛滥词：即使命中也不足以证明「这条被引用了」。 */
const CLUE_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'true', 'false', 'null',
  'undefined', 'string', 'number', 'object', 'array', 'function', 'return',
])

/** 能一眼定位的「结构性线索」：带扩展名的文件名 / 相对路径。 */
const FILE_PATH_RE = /(?:[\w.-]+\/)*[\w.-]+\.(?:mjs|cjs|js|jsx|ts|tsx|json|jsonl|md|ya?ml|toml|sh|py|go|rs|css|html)\b/g

/** 反引号包起来的片段：本仓库文档与对话里最常见的「专有名词」书写方式。 */
const BACKTICK_RE = /`([^`\n]{2,80})`/g

/** 带分隔符的拉丁标识符（snake_case / kebab-case / dotted.name）。 */
const IDENT_RE = /\b[A-Za-z][A-Za-z0-9]*(?:[_.-][A-Za-z0-9]+)+\b/g

/** 归一化匹配口径：拉丁不区分大小写；中文原样。 */
export function normalizeForMatch(text) {
  return String(text ?? '').toLowerCase()
}

/** 把一段文本压成单行短标签（落盘只存这个，不存正文）。 */
export function shortLabel(text, max = 80) {
  const one = String(text ?? '').replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

/**
 * 条目 → 可核对线索。
 *
 * 只有「足够的区分度」才当线索：`id` 本身（L2 的场景路径 / skill 名）永远算，
 * 正文里只收结构化写法（文件路径 / 反引号片段 / 带分隔符的标识符）。普通中文词
 * 一律不收 —— 「记忆」「召回」这种词在回答里出现得比什么都多，收进来等于全命中。
 *
 * @param {{kind: string, id: string, content?: string}} item 注入时的条目描述
 * @returns {string[]} 去重后的线索（≤ MAX_CLUES_PER_ITEM）
 */
export function extractClues(item) {
  const out = []
  const push = (value) => {
    const text = String(value ?? '').trim()
    if (text.length < 4 || text.length > 120) return
    if (/^\d+$/.test(text)) return
    if (CLUE_STOPWORDS.has(text.toLowerCase())) return
    if (!out.includes(text)) out.push(text)
  }
  push(item?.id)
  const content = String(item?.content ?? '')
  if (content) {
    for (const match of content.matchAll(FILE_PATH_RE)) push(match[0])
    for (const match of content.matchAll(BACKTICK_RE)) {
      push(match[1])
      const inner = match[1].match(FILE_PATH_RE)
      if (inner) push(inner[0])
    }
    for (const match of content.matchAll(IDENT_RE)) push(match[0])
  }
  return out.slice(0, MAX_CLUES_PER_ITEM)
}

/** 条目在 store 里的键（跨工作区/agent 由 scope 隔离，键本身不带 scope）。 */
export function itemKeyOf(item) {
  return `${item?.kind}:${item?.id}`
}

/** assistant 消息正文里的文本块（与 capture 同口径，只认 text）。 */
export function assistantTextOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
}

/** 抽 tool-call 块（强引用判定只关心 name + arguments 原文）。 */
export function toolCallsOf(content) {
  if (!Array.isArray(content)) return []
  const out = []
  for (const part of content) {
    if (!part || part.type !== 'tool-call') continue
    out.push({
      id: String(part.id ?? part.toolCallId ?? part.tool_call_id ?? ''),
      name: String(part.name ?? part.toolName ?? ''),
      arguments: typeof part.arguments === 'string' ? part.arguments : JSON.stringify(part.arguments ?? ''),
    })
  }
  return out
}

/** 工具结果正文（tool/result 的 content 数组 → 文本）。 */
export function toolResultText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((part) => part && (part.type === 'tool-result' || part.type === 'tool_result'))
    .map((part) => (typeof part.content === 'string'
      ? part.content
      : (Array.isArray(part.content) ? part.content.map((row) => row?.text ?? '').join('\n') : '')))
    .join('\n')
}

/**
 * 强引用：本轮的工具调用里有没有「顺着召回块去拉正文」。
 *
 * 只认两个工具，且入参必须带该条目的 id（场景路径 / skill 名）：
 *   - `tdai_read_scene{path}` → L2 正文；
 *   - `tdai_skill_view{skill_name}` → 云端 skill 正文。
 * 其余检索工具（search / ls / memory_query）属主动检索，不归属到某条召回条目。
 *
 * @returns {Map<string, string>} itemKey → 证据（`tool:tdai_read_scene`）
 */
export function matchStrong({ items, toolCalls }) {
  const hits = new Map()
  for (const call of Array.isArray(toolCalls) ? toolCalls : []) {
    const name = String(call?.name ?? '')
    if (name !== 'tdai_read_scene' && name !== 'tdai_skill_view') continue
    const args = normalizeForMatch(call?.arguments)
    for (const item of Array.isArray(items) ? items : []) {
      const id = normalizeForMatch(item?.id)
      if (!id) continue
      if (name === 'tdai_read_scene' && item.kind !== 'l2') continue
      if (name === 'tdai_skill_view' && item.kind !== 'skill') continue
      if (!args.includes(id)) continue
      const key = itemKeyOf(item)
      if (!hits.has(key)) hits.set(key, `tool:${name}`)
    }
  }
  return hits
}

/**
 * 弱引用：回答正文里出现该条的 clue。
 *
 * @param {{items: Array, replyText: string, clues: Map<string, string[]>}} input
 * @returns {Map<string, string>} itemKey → 命中的 clue（`text:<clue>`）
 */
export function matchWeak({ items, replyText, clues }) {
  const hits = new Map()
  const text = normalizeForMatch(replyText)
  if (!text) return hits
  for (const item of Array.isArray(items) ? items : []) {
    const key = itemKeyOf(item)
    const list = clues?.get?.(key) ?? []
    for (const clue of list) {
      const needle = normalizeForMatch(clue)
      if (needle.length < 4) continue
      if (text.includes(needle)) {
        hits.set(key, `text:${clue}`)
        break
      }
    }
  }
  return hits
}

/**
 * 命中位置前后各 40 字（供人复核；只在内存里，不落盘）。
 * @returns {string} 片段；找不到返回空串
 */
export function snippetAround(text, needle, width = 40) {
  if (!text || !needle) return ''
  const index = normalizeForMatch(text).indexOf(normalizeForMatch(needle))
  if (index < 0) return ''
  const start = Math.max(0, index - width)
  const end = Math.min(text.length, index + needle.length + width)
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ')}${end < text.length ? '…' : ''}`
}

/**
 * 单轮结算：把「注入条目 + 本轮回答 + 本轮工具调用」变成一条可落盘的记录。
 *
 * @param {object} input
 * @param {string} input.messageId   本轮收尾 assistant 消息 id（图标按它取数）
 * @param {string} input.sessionId
 * @param {number} input.turn
 * @param {string} input.scopeKey    workspace␀team␀agent
 * @param {object} input.scope       { workspace, teamId, agentId }
 * @param {Array}  input.items       注入时的条目描述（l2 / skill）
 * @param {object} input.segments    { principles, l2, l1, skills } 字符数
 * @param {number} input.recallTokensInjected 注入块 tokens（已含原则段）
 * @param {Array}  input.expansions  [{ itemKey, tokens }] 本轮按需拉起的正文
 * @param {number|null} input.promptTokens
 * @param {string} input.replyText
 * @param {Array}  input.toolCalls
 * @param {number} input.at
 * @returns {{record: object, evidence: object}}
 */
export function buildTurnRecord({
  messageId, sessionId, turn, scopeKey, scope, items, segments,
  recallTokensInjected, expansions = [], promptTokens, replyText, toolCalls, at,
}) {
  const clueMap = new Map()
  const labels = {}
  for (const item of items) {
    const key = itemKeyOf(item)
    clueMap.set(key, extractClues(item))
    labels[key] = { kind: item.kind, type: item.type, label: shortLabel(item.label ?? item.id) }
  }

  const strong = matchStrong({ items, toolCalls })
  const weak = matchWeak({ items, replyText, clues: clueMap })

  /** 展开正文 tokens 按条目归属（只归属到本轮召回块里的条目）。 */
  const expandByItem = new Map()
  for (const row of expansions) {
    if (!row?.itemKey) continue
    expandByItem.set(row.itemKey, (expandByItem.get(row.itemKey) ?? 0) + (row.tokens ?? 0))
  }
  const expandTokens = [...expandByItem.values()].reduce((sum, n) => sum + n, 0)

  const rows = []
  const evidence = {}
  let decidable = 0
  let strongCount = 0
  let weakCount = 0
  for (const item of items) {
    const key = itemKeyOf(item)
    const clues = clueMap.get(key) ?? []
    const strongHit = strong.get(key)
    const weakHit = !strongHit && weak.get(key)
    const status = strongHit ? 'strong' : (weakHit ? 'weak' : (clues.length > 0 ? 'none' : null))
    if (status !== null) decidable += 1
    if (status === 'strong') strongCount += 1
    if (status === 'weak') weakCount += 1
    const clue = String(strongHit ?? weakHit ?? '').replace(/^(tool|text):/, '')
    rows.push({
      k: key,
      st: status,
      ...(expandByItem.has(key) ? { xp: expandByItem.get(key) } : {}),
      ...(clue ? { c: clue } : {}),
    })
    if (clue) {
      evidence[key] = {
        found: strongHit ?? weakHit,
        snippet: status === 'weak' ? snippetAround(replyText, clue) : '',
        clue,
      }
    }
  }

  const recallTokens = recallTokensInjected + expandTokens
  const sharePct = Number.isFinite(promptTokens) && promptTokens > 0
    ? Math.round((recallTokens / promptTokens) * 1000) / 10
    : null

  return {
    record: {
      m: messageId,
      s: sessionId,
      t: turn,
      sc: scopeKey,
      at: at ?? Date.now(),
      rt: recallTokens,
      ...(Number.isFinite(promptTokens) && promptTokens > 0 ? { pt: promptTokens } : {}),
      sh: sharePct,
      seg: {
        principles: segments?.principles ?? 0,
        l2: segments?.l2 ?? 0,
        l1: segments?.l1 ?? 0,
        skills: segments?.skills ?? 0,
        expand: expandTokens,
      },
      items: rows,
      counts: { decidable, strong: strongCount, weak: weakCount },
      labels,
      scope,
    },
    evidence,
  }
}

/**
 * 召回最多 / 最少的 L2（Top-5 / Bottom-5）。
 *
 * Bottom 的定义是「召回少但仍在被召回」：先按 recalls 升序，同次数时按
 * （strong + weak）升序 —— 零引用的排最前，正是该降权/停注的候选。
 *
 * @returns {{top: Array, bottom: Array}}
 */
export function rankL2(rows, limit = 5) {
  const l2 = (Array.isArray(rows) ? rows : []).filter((row) => row.kind === 'l2' && (row.recalls ?? 0) > 0)
  const cited = (row) => (row.strong ?? 0) + (row.weak ?? 0)
  const top = [...l2].sort((a, b) => b.recalls - a.recalls || cited(b) - cited(a)).slice(0, limit)
  const bottom = [...l2].sort((a, b) => a.recalls - b.recalls || cited(a) - cited(b)).slice(0, limit)
  return { top, bottom }
}

/**
 * 零引用类型清单：`recalls ≥ minRecalls` 且一次强/弱引用都没有。
 *
 * 只出建议，不做自动降权 —— 停注之后就再也测不到它有没有用，指标会自毁。
 */
export function zeroCitationTypes(rows, minRecalls = ZERO_CITE_MIN_RECALLS) {
  const byType = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row?.type) continue
    const acc = byType.get(row.type) ?? { type: row.type, recalls: 0, strong: 0, weak: 0, items: 0 }
    acc.recalls += row.recalls ?? 0
    acc.strong += row.strong ?? 0
    acc.weak += row.weak ?? 0
    acc.items += 1
    byType.set(row.type, acc)
  }
  return [...byType.values()]
    .filter((row) => row.recalls >= minRecalls && row.strong + row.weak === 0)
    .sort((a, b) => b.recalls - a.recalls)
}

/** L2 行的面板投影（只留展示需要的字段）。 */
function pickL2(row) {
  const cited = (row.strong ?? 0) + (row.weak ?? 0)
  return {
    id: row.id,
    label: row.label || row.id,
    recalls: row.recalls ?? 0,
    strong: row.strong ?? 0,
    weak: row.weak ?? 0,
    undecidable: row.undecidable ?? 0,
    expandTokens: row.expandTokens ?? 0,
    citeRatePct: row.recalls > 0 ? Math.round((cited / row.recalls) * 100) : null,
    zeroCite: (row.recalls ?? 0) >= ZERO_CITE_MIN_RECALLS && cited === 0,
  }
}

/**
 * 召回 ROI 服务：注入侧记账 + 事件侧结算 + 两条只读路由。
 *
 * 生命周期：`index.mjs` 在 `wireRecall` 之前 `createRecallRoi()`，`lib/recall.mjs`
 * 通过 `runtime.roi.noteInjection()` 上报「这一轮注入了什么」；事件侧自己听
 * `session/event` 攒回答与工具调用，`turn/end` 结算。
 */
export function createRecallRoi(runtime, options = {}) {
  const log = runtime?.log ?? (() => {})
  const store = new RecallRoiStore({ path: options.path || defaultRoiPath(), log })
  void store.load()

  /** sessionId → Map(turn → plan)。一轮清理一次，会话销毁时整体清。 */
  const pending = new Map()
  /** sessionId → 本轮缓冲（回答文本 / 工具调用 / 末条 messageId / 展开 tokens）。 */
  const buffers = new Map()
  /** messageId → { record, evidence }（内存优先，避开落盘竞态）；LRU 上限。 */
  const records = new Map()
  const RECORD_MEMORY_LIMIT = 400

  let meter

  const rememberRecord = (messageId, entry) => {
    records.set(messageId, entry)
    while (records.size > RECORD_MEMORY_LIMIT) {
      const oldest = records.keys().next()
      if (oldest.done) break
      records.delete(oldest.value)
    }
  }

  /**
   * 注入侧上报。**只有召回块真的注入时才调**（lib/recall.mjs 的 blocks.length > 0 分支），
   * 所以「没召回 = 没记录」不需要额外判据。
   */
  const noteInjection = (payload) => {
    const sessionId = payload?.sessionId
    const turn = Number(payload?.turn)
    if (!sessionId || !Number.isFinite(turn)) return
    const items = (Array.isArray(payload.items) ? payload.items : []).filter((item) => item?.id)
    if (items.length === 0 && !payload?.segments) return
    let byTurn = pending.get(sessionId)
    if (!byTurn) { byTurn = new Map(); pending.set(sessionId, byTurn) }
    const scope = payload.scope ?? {}
    byTurn.set(turn, {
      items,
      segments: payload.segments ?? {},
      // 注入块的 token 价格在这里算：meter 只有本模块拿得到（可选服务），
      // 而且「注入成本」与「按需拉正文」必须同一把尺子。
      noticeTokens: priceText(payload.noticeText),
      scope,
      scopeKey: scopeKeyOf(scope),
      at: Date.now(),
    })
    // 同一会话只留最近若干轮未结算的计划，防止异常轮把 Map 堆住。
    while (byTurn.size > 20) {
      const oldest = byTurn.keys().next()
      if (oldest.done) break
      byTurn.delete(oldest.value)
    }
  }

  const bufferFor = (sessionId) => {
    let buf = buffers.get(sessionId)
    if (!buf) {
      buf = { turn: undefined, messageId: '', text: '', textTruncated: false, toolCalls: [], expansions: [] }
      buffers.set(sessionId, buf)
    }
    return buf
  }

  /** 价格一段文本：优先真 meter，其次固定启发式（见文件头）。 */
  const priceText = (text) => {
    const value = String(text ?? '')
    if (!value) return 0
    try {
      if (typeof meter?.estimateMessage === 'function') {
        return meter.estimateMessage({ role: 'user', content: [{ type: 'text', text: value }] })
      }
    } catch {}
    return Math.ceil(value.length / 4) + 8
  }

  const promptTokensOf = (session) => {
    try {
      const pressure = meter?.contextPressure?.(session)
      if (Number.isFinite(pressure?.pressureTokens)) return pressure.pressureTokens
      if (Number.isFinite(pressure?.projectedTokens)) return pressure.projectedTokens
    } catch {}
    return null
  }

  const finalize = (session, event) => {
    const sessionId = session?.id
    const turn = Number(event?.data?.turn)
    if (!sessionId || !Number.isFinite(turn)) return
    const plan = pending.get(sessionId)?.get(turn)
    const buf = buffers.get(sessionId)
    buffers.delete(sessionId)
    pending.get(sessionId)?.delete(turn)
    if (!plan) return
    // 只有成功轮才结算：失败轮的半截回答不构成「没用到记忆」。
    if (event?.data?.reason?.kind !== 'completed') return
    const messageId = buf?.messageId
    if (!messageId) return

    const toolCalls = buf?.toolCalls ?? []
    const items = plan.items
    // 展开 tokens 按条目归属：先把 tool 结果里的 path/name 对回条目。
    const expansions = []
    for (const row of buf?.expansions ?? []) {
      const target = items.find((item) => normalizeForMatch(row.args).includes(normalizeForMatch(item.id)))
      if (!target) continue
      expansions.push({ itemKey: itemKeyOf(target), tokens: row.tokens })
    }

    const { record, evidence } = buildTurnRecord({
      messageId,
      sessionId,
      turn,
      scopeKey: plan.scopeKey,
      scope: plan.scope,
      items,
      segments: plan.segments,
      recallTokensInjected: plan.noticeTokens,
      expansions,
      promptTokens: promptTokensOf(session),
      replyText: buf?.text ?? '',
      toolCalls,
      at: plan.at,
    })
    rememberRecord(messageId, { record, evidence })
    store.recordTurn(record)
  }

  const onSessionEvent = (session, event) => {
    const sessionId = session?.id
    if (!sessionId) return
    const type = event?.type
    if (type === 'turn/start') {
      buffers.set(sessionId, {
        turn: event?.data?.turn,
        messageId: '',
        text: '',
        textTruncated: false,
        toolCalls: [],
        expansions: [],
      })
      return
    }
    if (type === 'assistant/message') {
      const body = event?.data?.message ?? event?.data ?? {}
      const buf = bufferFor(sessionId)
      if (body?.id) buf.messageId = String(body.id)
      const text = assistantTextOf(body?.content)
      if (text && !buf.textTruncated) {
        const next = buf.text ? `${buf.text}\n${text}` : text
        if (next.length > TURN_TEXT_MAX_CHARS) {
          buf.text = next.slice(0, TURN_TEXT_MAX_CHARS)
          buf.textTruncated = true
        } else {
          buf.text = next
        }
      }
      for (const call of toolCallsOf(body?.content)) {
        if (buf.toolCalls.length >= TURN_TOOL_CALL_MAX) break
        buf.toolCalls.push(call)
      }
      return
    }
    if (type === 'tool/result') {
      const buf = buffers.get(sessionId)
      if (!buf) return
      const data = event?.data ?? {}
      const body = data.message ?? data
      const part = Array.isArray(body?.content)
        ? body.content.find((row) => row?.type === 'tool-result' || row?.type === 'tool_result')
        : undefined
      if (!part) return
      const callId = String(part.toolCallId ?? part.tool_call_id ?? body?.source?.callId ?? '')
      const call = buf.toolCalls.find((row) => row.id && row.id === callId)
      const toolName = String(part.tool_name ?? part.toolName ?? call?.name ?? '')
      if (toolName !== 'tdai_read_scene' && toolName !== 'tdai_skill_view') return
      const text = toolResultText(body?.content)
      if (!text) return
      buf.expansions.push({ tool: toolName, args: call?.arguments ?? '', tokens: priceText(text) })
      return
    }
    if (type === 'turn/end') finalize(session, event)
  }

  const turnView = (messageId) => {
    const memory = records.get(messageId)
    const persisted = store.turnOf(messageId)
    if (!memory && !persisted) return undefined
    const record = memory?.record ?? persisted
    const evidence = memory?.evidence ?? {}
    const items = (record.items ?? []).map((row) => {
      const key = String(row.k ?? '')
      const stored = store.itemOf(record.sc, key)
      const found = evidence?.[key]
      return {
        kind: key.split(':')[0],
        id: key.slice(key.indexOf(':') + 1),
        type: stored?.type ?? '',
        label: stored?.label || key.slice(key.indexOf(':') + 1),
        status: row.st ?? null,
        clue: row.c ?? '',
        found: found?.found ?? '',
        snippet: found?.snippet ?? '',
        expandTokens: row.xp ?? 0,
        totals: stored
          ? { recalls: stored.recalls, strong: stored.strong, weak: stored.weak }
          : undefined,
      }
    })
    return {
      messageId: record.m,
      sessionId: record.s,
      turn: record.t,
      at: record.at,
      recallTokens: record.rt,
      promptTokens: record.pt ?? null,
      sharePct: record.sh ?? null,
      segments: record.seg,
      counts: {
        items: items.length,
        decidable: record.counts?.decidable ?? 0,
        strong: record.counts?.strong ?? 0,
        weak: record.counts?.weak ?? 0,
      },
      items,
    }
  }

  /** 设置页汇总：按 scope 出轮次、占比均值、Top/Bottom-5 L2、零引用类型。 */
  const stats = () => {
    const snap = store.snapshot()
    const scopes = []
    let totalTurns = 0
    let totalRecall = 0
    for (const [key, scope] of Object.entries(snap.scopes ?? {})) {
      const rows = Object.entries(snap.items?.[key] ?? {}).map(([itemKey, row]) => ({
        id: itemKey.slice(itemKey.indexOf(':') + 1),
        key: itemKey,
        ...row,
      }))
      const turns = (snap.turns ?? []).filter((turn) => turn?.sc === key)
      const shares = turns.map((turn) => turn.sh).filter((value) => Number.isFinite(value))
      const { top, bottom } = rankL2(rows)
      const cited = rows.reduce((sum, row) => sum + (row.strong ?? 0) + (row.weak ?? 0), 0)
      const recalls = rows.reduce((sum, row) => sum + (row.recalls ?? 0), 0)
      totalTurns += scope.turns ?? 0
      totalRecall += recalls
      scopes.push({
        key,
        workspace: scope.workspace ?? '',
        teamId: scope.teamId ?? '',
        agentId: scope.agentId ?? '',
        turns: scope.turns ?? 0,
        recalls,
        citations: cited,
        citeRatePct: recalls > 0 ? Math.round((cited / recalls) * 100) : null,
        recallTokens: scope.recallTokens ?? 0,
        promptTokens: scope.promptTokens ?? 0,
        avgSharePct: shares.length > 0
          ? Math.round((shares.reduce((sum, value) => sum + value, 0) / shares.length) * 10) / 10
          : null,
        items: rows.map((row) => ({
          kind: row.kind,
          type: row.type,
          id: row.id,
          label: row.label || row.id,
          recalls: row.recalls ?? 0,
          strong: row.strong ?? 0,
          weak: row.weak ?? 0,
          undecidable: row.undecidable ?? 0,
          expandTokens: row.expandTokens ?? 0,
          lastRecalledAt: row.lastRecalledAt ?? null,
          lastCitedAt: row.lastCitedAt ?? null,
          zeroCite: (row.recalls ?? 0) >= ZERO_CITE_MIN_RECALLS && (row.strong ?? 0) + (row.weak ?? 0) === 0,
        })),
        topL2: top.map(pickL2),
        bottomL2: bottom.map(pickL2),
        zeroTypes: zeroCitationTypes(rows),
      })
    }
    scopes.sort((a, b) => (b.turns ?? 0) - (a.turns ?? 0))
    return {
      generatedAt: new Date().toISOString(),
      updatedAt: snap.updatedAt,
      storePath: snap.path,
      storeSize: snap.size,
      storeBlocked: snap.blocked,
      storeBlockReason: snap.blockReason,
      turnRecords: (snap.turns ?? []).length,
      totals: { scopes: scopes.length, turns: totalTurns, recalls: totalRecall },
      scopes,
    }
  }

  return {
    setMeter(value) { meter = value },
    noteInjection,
    onSessionEvent,
    turnView,
    stats,
    store,
    /** 事件侧清场（会话销毁）：丢掉未结算的计划与缓冲。 */
    disposeSession(sessionId) {
      if (!sessionId) return
      pending.delete(sessionId)
      buffers.delete(sessionId)
    },
    flush() { return store.flush() },
  }
}

/** 浏览器侧路径（绝对）：`connection.fetch.register` 要求 `/api` 之下。 */
export const TURN_ROUTE_PATH = '/api/tdai-memory/recall-roi/turn'
export const STATS_ROUTE_PATH = '/api/tdai-memory/recall-roi/stats'

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/**
 * 接线：事件监听 + 可选服务（tokenMeter / connection）。
 *
 * 两个服务都用 `ctx.inject` 拿，而不是写进插件顶层 `inject`：宿主没有
 * token-meter 或不是 web（没有 client-connection）时插件仍必须能加载。
 */
export function wireRecallRoi(ctx, runtime) {
  const roi = runtime?.roi
  if (!roi) return

  ctx.on?.('session/event', (session, event) => {
    try { roi.onSessionEvent(session, event) } catch (error) {
      runtime.log?.(`recall-roi: session event failed: ${error?.message ?? error}`)
    }
  })

  ctx.on?.('session/disposed', (session) => { roi.disposeSession(session?.id) })
  ctx.on?.('session/flush', () => { void roi.flush?.() })

  ctx.inject?.(['tokenMeter'], (child) => {
    try { roi.setMeter(child.tokenMeter) } catch {}
  })

  ctx.inject?.(['connection'], (child) => {
    let connection
    try { connection = child.connection } catch { return }
    if (typeof connection?.fetch?.register !== 'function') return
    const routes = [
      {
        path: TURN_ROUTE_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: (request) => {
          const messageId = new URL(request.url).searchParams.get('messageId') ?? ''
          const turn = messageId ? roi.turnView(messageId) : undefined
          if (!turn) return json({ ok: false, error: 'not-found' }, 404)
          return json({ ok: true, turn })
        },
      },
      {
        path: STATS_ROUTE_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: () => json({ ok: true, ...roi.stats() }),
      },
    ]
    for (const route of routes) {
      try {
        if (typeof child.effect === 'function') {
          child.effect(() => connection.fetch.register(route), `tdai-memory: ${route.path}`)
        } else {
          connection.fetch.register(route)
        }
      } catch (error) {
        runtime.log?.(`recall-roi: route ${route.path} 注册失败：${error?.message ?? error}`)
      }
    }
  })
}
