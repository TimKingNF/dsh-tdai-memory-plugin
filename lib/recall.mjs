/**
 * 每轮注入（agent/pre-step waterfall）：L1 记忆召回 + 云端 skill 按需召回。
 *
 * ── 两段召回，一条消息 ──────────────────────────────────────────────────────
 *
 *   L1 记忆   （移植自 MemoryProxy tdai-l1-recall-injector.ts）
 *     1. 取本轮进入 step 的最后一条真人 user 消息，清洗后作 query
 *     2. 用**唯一身份**（会话有效配置解析出的 team/agent）一次 /v3/atomic/search
 *     3. 合并命中：先按 `id` 去重（C2）→ score 降序 → 取 top `recallLimit` →
 *        `<tdai_recalled_L1_memories>`（行内带 `src=` / `n=` 内容指纹标记，C4）
 *     4. `recallPrinciplesEnabled`（C7，默认关）时在召回块**之前**插八条原则段
 *        `<tdai_recall_usage_principles>`（C6）；它不计入 RECALL_BUDGET_CHARS
 *
 *   云端 skill（2026-10 改版，替代原来的常驻目录）
 *     1. 取**最近几条真人消息**拼成滚动窗口作 query（截 SKILL_QUERY_CHARS）
 *     2. /v3/skill/search（FTS5：name + description + 正文，中文走 jieba 分词）
 *     3. 命中按分数过滤取前 N 条 → `<tdai_recalled_skills>`（名字 + **完整描述**，正文按需取）
 *
 * 两段都是"这一问的背景材料"，所以**共用一条 plugin 消息**（插在真人消息之后）：
 * 分开两条只会让客户端的折叠行变多，而它们本来就是同一件事的两半。
 *
 * 为什么要按需召回而不是常驻目录：常驻目录（`/v3/skill/listing` 的 top-20 全描述）
 * 本机实测 15,300 B 常驻 system，却只覆盖 77 个自有 skill 里的 20 个，且排序依据是
 * agent prompt、与当前这一轮说的话无关 —— 贵、不全、不准；而且它依赖的 query 有
 * 2048 字符上限，历史上因为没截断而永久 40001（见 client.mjs 的 searchSkills 注释）。
 * 按需召回：零命中零成本，命中时约 0.3–0.5 KB，直接跟着用户说的话走。
 *
 * ── 健壮性（作为 `agent/pre-step` 最外层守卫 { prepend: true }）───────────────
 *   - 先 await next() 落定整条链，再做事后召回；绝不在 next() 前 await HTTP
 *   - next() 抛异常 / 返回 undefined / 缺 messages 时统一兜底，绝不向链上
 *     再传播，避免其它不设防的 pre-step listener 读 `d.kind` 崩溃
 *   - 资产**不等待**（只读缓存 + 后台预热）：检索身份来自会话有效配置，不依赖资产
 *   - 两段召回共用同一个硬超时（recallTimeoutMs），超时即放弃本轮注入，
 *     绝不让一步卡住
 *
 * 单用户静态身份场景不实现 ACL 过滤（proxy 的 acl/check 服务于多用户配置；本插件的
 * 读写只有一个 team/agent，没有"借入来源"可判权）。
 */
import { randomUUID } from 'node:crypto'
import { cleanUserQuery, safeText } from './text.mjs'
import { renderRecalledL1, renderRecallPrinciples, renderRecalledSkills, renderL2Entries } from './prompts.mjs'
import { rankL2Entries } from './l2-recall.mjs'
import { subagentReadPolicy } from './subagent.mjs'
import { buildBotSkillQuery } from './dsbot.mjs'

const PLUGIN_NAME = 'dsh-tdai-memory-plugin'

function lastUserText(messages) {
  if (!Array.isArray(messages)) return ''
  for (let i = messages.length - 1; i >= 0; i--) {
    const text = safeText(messages[i]?.content)
    if (text) return text
  }
  return ''
}

/**
 * 找到本轮"真人发的那条" user 消息。
 *
 * `decision.messages` 里排在最后的 user 消息往往是宿主自己注入的 —— runtime context
 * 快照（`source.kind === 'runtime-context'`，dsh-agent-loop 的 `SOURCE`）、工具结果
 * （`source.kind === 'tool'`）。召回块
 * 要挂在**真人那条**之后，不能挂到这些消息后面：挂到快照后面会插进宿主的
 * "状态快照 → 本轮提问" 之间，挂到工具结果后面会插进 tool_call ↔ tool_result 的配对里。
 * 缺 `source` 的老格式/测试夹具按真人消息处理（`kind === undefined`）。
 */
function findUserMessageIndex(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message?.role !== 'user') continue
    const kind = message?.source?.kind
    if (kind === undefined || kind === 'user') return i
  }
  return -1
}

/** 这个会话里"真人发过的话"，新的在前（跳过宿主/插件注入的 user 消息）。 */
function humanUserTexts(messages, max) {
  const out = []
  if (!Array.isArray(messages)) return out
  for (let i = messages.length - 1; i >= 0 && out.length < max; i--) {
    const message = messages[i]
    if (message?.role !== 'user') continue
    const kind = message?.source?.kind
    if (kind !== undefined && kind !== 'user') continue
    const text = safeText(message.content)
    if (text) out.push(text)
  }
  return out
}

/**
 * 取该会话的全量 L2 候选（不发请求：`peek` 只读缓存）。
 *
 * 为什么肯定已经就绪：同一轮的 `systemPrompt/assemble` 钩子在 `agent/pre-step` **之前**
 * 执行，并且已经 `await assets.ensure()`（lib/sections.mjs 的 assemble 尾段）。所以到这里
 * `peek` 拿不到东西只意味着资产拉取失败/处在冷却期——那时 L2 块就该为空（fail-open）。
 */
function l2EntriesOf(runtime, sessionId) {
  const profiles = runtime.assets?.peek?.(sessionId)?.profiles ?? []
  return profiles.flatMap((group) => group?.l2Entries ?? [])
}

/** skill 召回 query 的字符上限与回看轮数（见 buildSkillQuery 注释）。 */
export const SKILL_QUERY_CHARS = 512
export const SKILL_QUERY_MESSAGES = 3

/**
 * 用"最近几条真人消息"拼 skill 检索 query。
 *
 * 为什么不是只取最后一条（那是 L1 召回的取法）：真实对话里大量轮次本身没有信息量 ——
 * "继续"、"按你说的做"、"这个报错怎么修"。单条 query 在这些轮次上必然零命中，
 * 而它们的**上下文**（前一两轮）往往是明确的。所以这里拼一个滚动窗口，新的在最前，
 * 拼接后统一截断到 SKILL_QUERY_CHARS（**截断天然偏向最新一条**）。
 *
 * 不做的事：不掺 agent prompt / 任务描述（那是旧 listing 路径的做法，会把 query 冲淡成
 * 7000 字符的宏观文本，正是"贵而不准"的来源）。
 */
export function buildSkillQuery(messages, { chars = SKILL_QUERY_CHARS, window = SKILL_QUERY_MESSAGES } = {}) {
  const texts = humanUserTexts(messages, window)
    .map((t) => cleanUserQuery(t))
    .filter(Boolean)
  if (texts.length === 0) return ''
  return texts.join(' ').trim().slice(0, chars)
}

/**
 * 召回块的字符预算。
 *
 * 条数上限（`recallLimit`）只约束"几条"，不约束"多长" —— 单条记忆可能很长，
 * 5 条加起来仍可能吃掉大块上下文。这里再加一道字符闸门：超出预算时**按分数从低到高
 * 逐条丢弃**（merged 已按 score 降序），先保证最有价值的几条进得去。
 *
 * 返回值带 `kept`：召回 ROI 审计（lib/recall-roi.mjs）只能把**真正进块**的条目
 * 记成"被召回"，被预算砍掉的记进去会把统计变成假账。
 */
const RECALL_BUDGET_CHARS = 4000

function budgetedRecalledL1(merged) {
  let kept = merged
  while (kept.length > 0 && renderRecalledL1(kept).length > RECALL_BUDGET_CHARS) {
    kept = kept.slice(0, -1)
  }
  if (kept.length === 0) return { block: '', kept: [] }
  return { block: renderRecalledL1(kept), kept }
}

/**
 * C2 · 同一次检索结果内按 `id` 去重。
 *
 * 只合 `id`（真实记忆 id，`mapL1Items` 已保证非空），**不拿内容指纹当判重依据**：
 * 指纹是候选分组键，不是来源 ID（lib/text.mjs:128-170），拿它合并会把两条不同记忆
 * 当成一条隐掉。合并语义：正文 / 分数 / 类型取**分数高**的那条（并列时保留先到的，
 * 稳定排序不抖）。
 *
 * 只有一条检索链（单一 team/agent），所以这里不再有"跨 agent 合并"与来源累积：
 * 同一个 `id` 出现两次是检索结果自身的重复，留一条就够。没有 `id` 的条目不能判重，
 * 原样保留（宁多不少）；`mapL1Items` 已过滤这种条目，这里只是不让"缺字段"静默丢内容。
 */
export function mergeHitsById(rows) {
  const byId = new Map()
  const anonymous = []
  for (const item of rows) {
    if (!item || typeof item !== 'object') continue
    const id = String(item.id ?? '')
    if (!id) {
      anonymous.push({ ...item })
      continue
    }
    const prev = byId.get(id)
    if (!prev) {
      byId.set(id, { ...item })
      continue
    }
    // 保留高分那条的正文：同 id 理论上正文相同，真不同时高分那条更可能被本轮需要。
    if ((item.score ?? -Infinity) > (prev.score ?? -Infinity)) byId.set(id, { ...item })
  }
  return [...byId.values(), ...anonymous]
}

/**
 * 候选 → 最终注入顺序：C2 去重 → 按 score 降序 → 条数上限。
 *
 * 顺序很重要：`recallLimit` 必须按**去重后**的条数算（否则 5 条里 3 条是同一个 id，
 * 用户只看到 3 条）。
 */
function recallRowsFrom(rows, cfg) {
  const merged = mergeHitsById(rows)
    .sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity))
  // 条数上限容错：非正数 / 未配置时退回“不限”，不能变成“全丢”。
  // （旧实现是 `.slice(0, cfg.recallLimit)`，`undefined` 在那里等于“不限”；
  //   这里必须保持同一个语义，否则少一个字段就会静默清空召回。）
  const limit = Number(cfg.recallLimit)
  return merged.slice(0, Number.isFinite(limit) && limit > 0 ? limit : merged.length)
}

/** 命中过滤：去重（同 skill_id 只留分数最高的一条）→ 分数闸门 → 条数上限。 */
export function pickSkillHits(items, { limit = 3, minScore = 0 } = {}) {
  const seen = new Set()
  const rows = []
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item !== 'object') continue
    const name = String(item.name ?? '').trim()
    if (!name) continue
    const key = String(item.skill_id ?? name)
    if (seen.has(key)) continue
    if (minScore > 0) {
      const score = Number(item.score)
      if (!Number.isFinite(score) || score < minScore) continue
    }
    seen.add(key)
    rows.push(item)
  }
  rows.sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
  return rows.slice(0, Math.max(0, limit))
}

/**
 * 召回块自己的消息形态（`source` 声明 `form: 'notice'`）。
 *
 * 客户端把这条消息渲染成**一行折叠的"上下文注入"**（`ContextInjectionRow`），
 * 而不是塞进用户气泡 —— 这正是"前端只展示用户发的那句话"的实现方式。
 *
 * `summary` 是折叠行的那一行说明（`CONTEXT_SUMMARY_MAX_CHARS = 120`，宿主会截断，
 * 这里自己先截）。**只放条数与分数，不放正文**：折叠状态下不该泄露内容。
 *
 * ── source.kind：必须是"生产者自己的 kind"，不能用 `'plugin'` ─────────────────
 *
 * `'plugin'` 是 **v3 会话格式的万能包装**，v4 已废弃，而且入库时是**硬拒绝**：
 *
 *   - `dsh-session-format-v3-to-v4/lib/index.js:126` 的 `source()`：
 *     `... || value["kind"] === "plugin"` → 抛
 *     `format v4 message requires a producer-owned source kind`。
 *     真机表现（2026-09-25）：开关一开、发消息即
 *     `本轮运行失败 format v4 message requires a producer-owned source kind`。
 *     ⚠️ 注意：`dsh-session` 的 `assertMessageEventShape` 只要求 kind 是非空字符串，
 *     **拦不住** `'plugin'` —— 审计时只看了那一道校验，漏了这道，才让 bug 上到真机。
 *   - 同一包的 `producerKind(plugin, role)` 给出旧日志的规范映射：未知第三方插件 →
 *     `` `plugin:${plugin}` ``，并且 `rewritePluginSource` 会丢掉旧的 `plugin` 字段。
 *
 * 所以新消息直接用"迁移后本应得到"的同一个 kind —— 老会话（v3 迁移过来）与新消息的 kind
 * 一致，客户端渲染/分组不会出现两套。宿主自己注入 runtime context 用的也是生产者身份
 * （`dsh-agent-loop` 的 `SOURCE = "runtime-context"`）。
 */
export const SOURCE_KIND = `plugin:${PLUGIN_NAME}`

function topScore(rows) {
  let top
  for (const row of rows) {
    if (typeof row.score === 'number' && (top === undefined || row.score > top)) top = row.score
  }
  return top
}

/**
 * 是不是本插件注入的召回通知（`source.kind` + `form: 'notice'`）。
 *
 * 用途：`recallQueryText` 取查询词时把它排除（否则会拿上一份召回块去检索）。
 * 注意**不是**用来「剔除历史」的——历史由 `session.deriveMessages()` 从 surface 派生，
 * 插件侧没有删除接口，历史里的旧 notice 删不掉。
 */
function isRecallNotice(message) {
  return message?.source?.kind === SOURCE_KIND && message?.source?.form === 'notice'
}

/**
 * 本周召回用的 query 文本。
 *
 * 与 skill 同口径：只取 **user 角色且不是工具结果 / 宿主快照 / 本插件通知** 的消息。
 * 2026-12-09 之前用的是 `lastUserText`（倒着找"第一条有文本的"，不分 role），多步之后会漂到
 * 工具返回上，召回内容跟着漂。
 *
 * 为什么不用 `humanUserTexts`：它只认 `kind === 'user'`（或缺省），会把 ds-bot 的 relay 消息
 * （`kind === 'bot'`、总闸关闭时按普通会话处理）排掉，使"总闸关闭 = 回到改动前"不成立。
 * 这里采用**黑名单**：只排 tool / runtime-context / 本插件 notice。
 */
function recallQueryText(messages) {
  if (!Array.isArray(messages)) return ''
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message?.role !== 'user') continue
    const kind = message?.source?.kind
    if (kind === 'tool' || kind === 'runtime-context' || isRecallNotice(message)) continue
    const text = safeText(message.content)
    if (text) return text
  }
  return ''
}

function injectedNotice(blocks, { l1Count = 0, l1Top, skillCount = 0, l2Count = 0 }) {
  const parts = []
  if (l2Count > 0) parts.push(`L2 场景索引 ${l2Count} 条`)
  if (l1Count > 0) parts.push(`TDAI L1 召回 ${l1Count} 条${l1Top === undefined ? '' : `（最高分 ${l1Top.toFixed(3)}）`}`)
  if (skillCount > 0) parts.push(`skill 命中 ${skillCount} 条`)
  const head = parts.join(' · ') || 'TDAI 上下文注入'
  return {
    id: randomUUID(),
    role: 'user',
    // ⚠️ content 必须是**块数组**：DSH 的消息契约恒为 ContentBlock[]
    //（dsh-llm/lib/types/message.d.ts:126）。写成裸字符串会在发请求时
    //（serializeMessages 里 content.filter）与持久化边界（assertMessageEventShape）
    // 同时炸掉 —— 早先的 prepend 实现踩过这个坑。
    content: [{ type: 'text', text: blocks.join('\n\n') }],
    // 不带 `plugin` 字段：那是 v3 的包装，v4 只认 kind（producerKind 映射时也会丢掉它）
    source: { kind: SOURCE_KIND, form: 'notice', summary: head.slice(0, 120) },
  }
}

export function wireRecall(ctx, runtime) {
  // 每个会话上一次注入的 turn（turn 级去重）。session/disposed 时清理。
  const lastRecallTurn = new Map()

  // prepend:true 让本 handler 成为 `agent/pre-step` waterfall 的**最外层守卫**。
  //
  // 背景：DSH 内置（dsh-plan-mode / dsh-tool-cordis / dsh-time-context 等）及
  // 第三方插件（modlens / agent-teams 等）的 pre-step listener 普遍写成
  // `const d = await next(); if (d.kind === ...)`，**不防御 next() 返回 undefined**。
  // 一旦链上某个更内层的 listener 返回 undefined（首轮时序竞态、插件边界 bug），
  // 这些外层 listener 读 `d.kind` 就抛出
  // "Cannot read properties of undefined (reading 'kind')"，整轮直接 error。
  //
  // 我们插件「fail-open、不阻断 DSH」的承诺要求它站在链最外层：用 try/catch +
  // undefined 兜底吸收整条链的任何异常/undefined，保证 waterfall 永远返回一个
  // 合法的 decision，从而不再把错误甩给其它默认不设防的 handler。
  //
  // 同一个会话里"上一次注入过哪些 skill"的 Map 已删除（2026-12-09）：改为 turn 级去重后，
  // 历史里的 notice 每步都会被剔除、整份重建；保留"同签名跳过"反而会让某一步缺掉 skill 块
  //（旧块被删、新块因签名相同没渲染）。签名去重本来就只是为了防堆积，现在由替换本身解决。

  ctx.on('agent/pre-step', async (payload, next) => {
    // 1) 先落定整条链，同时兜住内层抛出的异常与返回的 undefined。
    let decision
    try {
      decision = await next()
    } catch (error) {
      runtime.log(`pre-step chain threw: ${error?.message ?? error}`)
      decision = { kind: 'enter', messages: Array.isArray(payload.messages) ? payload.messages : [] }
    }

    // 2) 防御：链上任何一环返回 undefined / 非对象都不崩溃、不向链上再传播。
    if (!decision || typeof decision !== 'object') {
      decision = { kind: 'enter', messages: Array.isArray(payload.messages) ? payload.messages : [] }
    }
    // 兜底后的 decision 仍可能缺 messages（例如 reject）；后续统一按 enter 处理。
    if (decision.kind === 'enter' && !Array.isArray(decision.messages)) {
      decision = { ...decision, messages: Array.isArray(payload.messages) ? payload.messages : [] }
    }

    // 先让 ds-bot 索引到位再算策略（Bot / 房间 / 群成员隐藏会话的判定依赖 state.json）。
    // 索引是 apply 时异步预热的，首个回合可能赶在它前面；refresh 自带 5 秒 mtime 缓存，
    // 幂等且只做本地 stat/读。读侧关着时不必为它读盘。
    //
    // ⚠️ 读侧是否启用要按**当前会话**判（默认身份可能被工作区覆盖补全），不能只看
    // 进程级 `readEnabled()`。cfg 也必须是会话级有效配置，后面的 agent / team 都用它。
    const session = payload.agent?.session
    const cfg = runtime.configFor?.(session) ?? runtime.config
    const readOn = runtime.readEnabledFor?.(session) ?? runtime.readEnabled()
    if (readOn) {
      try { await runtime.dsbotReady?.() } catch {}
    }
    // 策略单一计算点：index.mjs 已换成 DsbotIndex.sessionPolicy（普通会话是
    // subagentReadPolicy 的超集，四个能力面取值不变）；老夹具没有该钩子时退回原函数。
    //   记忆面关（默认就是子 agent 会话）→ 不召回 L1；
    //   skill 面关 → 不召回云端 skill。两段都不做时连预热都不必。
    const policy = runtime.readPolicyFor?.(session)
      ?? subagentReadPolicy(cfg, session)
    const wantL1 = policy.memory && cfg.recallEnabled
    // L2 场景索引：与 L1 同属「本轮召回」——同一条消息、同一个 query，同受 `recallEnabled`
    // 控制。2026-12-09 之前它挂在 `profileMemoryEnabled` 下（从 system 常驻迁到召回消息时的遗留）；
    // 更早还有 `l2Ranking=false` 退回 system 段的逃生舱，那段 section 已删、逃生舱随之删除。
    const wantL2 = policy.memory && cfg.recallEnabled
    // skill 面走**有效值**：Bot 会话还要 AND 识别总闸与 botSkillInjectEnabled
    // （见 lib/dsbot.mjs 的 sessionPolicy）。老夹具没有 skillInject 时退回四 facet 口径。
    const wantSkills = policy.skillInject ?? (policy.skills && cfg.skillsEnabled)

    // 3) 读侧关闭 / 三段都关 / 非 enter：原样透传（守卫职责到此为止）。
    if (!readOn || (!wantL1 && !wantL2 && !wantSkills)) return decision
    if (decision.kind !== 'enter') return decision

    const sessionId = session?.id
    if (!sessionId) return decision
    // 本轮已被取消（abort/steer 打断）：不做网络检索，也不注入。
    if (payload.signal?.aborted) return decision
    // turn 级去重（2026-12-09）：同一个 turn 的多步（工具续步）只召回一次。
    // 只能做到"每轮一份"而不是"跨轮替换"：pre-step 拿到的是本步 claimed 的**新输入**，
    // 历史由 `session.deriveMessages()` 从 surface 派生，dsh-session 没有 remove/replace
    // 单条消息的接口（`SurfaceOp.replace` 只能按连续区间压缩）。
    if (typeof payload.turn === 'number' && lastRecallTurn.get(sessionId) === payload.turn) return decision
    if (typeof payload.turn === 'number') lastRecallTurn.set(sessionId, payload.turn)

    // 一次取本轮真人原文：L1 检索与 L2 排序用同一份，避免两处各自取、各自漂。
    // 它只能是**本轮**消息 —— system section 拿不到本轮问题（assemble 早于 append），
    // 只能拿上一轮，这就是 L2 必须走消息通道的原因（见 docs/prompt-layout-alignment.zh-CN.md）。
    // 只取"用户这一问"的文本（工具结果 / 宿主快照 / 本插件通知都排除）：
    // `lastUserText` 倒着找“第一条有文本的”，多步之后会漂到工具返回上，召回内容跟着漂。
    const humanQuery = wantL1 || wantL2
      ? cleanUserQuery(recallQueryText(payload.messages))
      : ''
    const l1Query = wantL1 ? humanQuery : ''
    // Bot 会话的 query 不能用普通口径：会话里没有"真人最近几条"，每轮进来的是
    // ds-bot 的 relay 包，`buildSkillQuery([relay])` 实测返回空串（skill 召回形同关闭）。
    // buildBotSkillQuery 取最后一条 kind='bot' 消息并剥信封 / 抽群聊本轮正文。
    const skillQuery = wantSkills
      ? (policy.bot ? buildBotSkillQuery(payload.messages) : buildSkillQuery(payload.messages))
      : ''
    // Bot 会话的可观测性：这两行是"到底有没有尝试召回"的唯一现场证据。
    // 之前查一次真实会话只能靠 core 的 `/v3/skill/search` 请求时间去猜，太费劲。
    if (policy.bot && wantSkills && !skillQuery) {
      runtime.log('[dsbot] skill 召回跳过：query 为空（messages 里没有可用的 user/bot 消息）')
    }
    // L2 只在有本轮 query 时注入：纯工具续步没有新问题，上一轮那一块仍在历史里，
    // 重复注入只是把同样的字再付一次 token（L1 也是同一个约束）。
    const l2Query = wantL2 ? humanQuery : ''
    if (!l1Query && !skillQuery && !l2Query) return decision

    // 4) 资产只读缓存 + 后台预热：**不 await**。历史上这里 `await assets.ensure()`，
    //    "第一步"被整包资产加载（meta 面 + L3/L2 + 知识资源，逐个 5s 超时）挡在模型
    //    请求之前；网关慢或某个端点一直失败时（失败不留缓存 → 每一步重试），表现就是
    //    "一开召回，发消息就一直阻塞等待"。现在缓存只供 L3/L2 注入用，L1 检索不等它。
    //    预热必须带会话级 cfg：否则会按默认 agent 拉一整包画像，之后命中缓存，
    //    整场会话都在用别的 agent 的资产。
    if (wantL1) {
      try { runtime.assets.warm?.(sessionId, policy, cfg) } catch {}
    }
    // 检索身份只有一个：会话有效配置（index.mjs 的 configFor / identityFor，最终来自
    // config.mjs 的 identityForWorkspace）解析出的 team/agent。冷启动没有缓存也照搜，
    // 因为身份本来就不依赖资产。
    const ctx = {
      teamId: cfg.teamId,
      userId: cfg.userId,
      agentId: cfg.agentId,
      agentName: cfg.agentId,
    }

    // 5) 检索必须有硬超时：否则网关不响应时，这一步会一直挂着（"发消息一直阻塞等待"）。
    //    超时/失败都 fail-open —— 少一次召回，不影响本轮回答。
    const timeoutMs = Number(cfg.recallTimeoutMs) > 0 ? Number(cfg.recallTimeoutMs) : 3000

    try {
      // 超时信号与宿主本轮的取消信号取交集；任一失效即放弃本轮召回（safe() 记为失败）。
      const signal = payload.signal
        ? AbortSignal.any([payload.signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs)

      const [l1Rows, skillItems] = await Promise.all([
        // L1：唯一身份一次检索（同 id 重复命中在 recallRowsFrom 里去重）
        wantL1
          ? runtime.client.searchL1(ctx, l1Query, {
            sessionId,
            limit: cfg.recallLimit,
            signal,
          })
          : Promise.resolve([]),
        // skill：团队共享库检索（自有 skill 也在检索池里，见 core 的 search 实现）。
        // **单独 catch**：两段召回各自 fail-open —— skill 检索炸了不该把同一条消息里的
        // L1 块一起带走（client 内部已 fail-open，这里是防御性兜底，也覆盖测试替身）。
        wantSkills
          ? runtime.client.searchSkills(
            { team_id: cfg.teamId, agent_id: cfg.agentId, user_id: cfg.userId },
            skillQuery,
            cfg.skillRecallLimit,
            signal,
          ).catch((error) => {
            runtime.log(`skill recall failed: ${error?.message ?? error}`)
            return null
          })
          : Promise.resolve(null),
      ])

      const merged = recallRowsFrom(l1Rows, cfg)
      // 预算可能把低分记忆全砍掉（块为空），所以 `kept` 与 `block` 一起返回：
      // 审计只认 kept，否则"被砍掉的条目"也会被记成被召回。
      const l1Render = merged.length > 0 ? budgetedRecalledL1(merged) : { block: '', kept: [] }
      const l1Block = l1Render.block

      // L2 相关性召回：**纯本地计算**，不发请求 —— 候选来自资产缓存，排序用 BM25
      // （lib/l2-recall.mjs）。选中的是块，不是内容：模型要不要读全文仍由它自己决定。
      const l2Selection = l2Query
        ? rankL2Entries(l2EntriesOf(runtime, sessionId), l2Query, {
            limit: cfg.l2Limit,
            minRatio: cfg.l2MinRatio,
            budgetChars: cfg.l2BlockBudgetChars,
          })
        : { entries: [], scores: [], dropped: 0, mode: 'fallback' }
      const l2Block = l2Selection.entries.length > 0 ? renderL2Entries(l2Selection.entries) : ''
      // 只在退化/截断时说话：正常命中不刷日志（静默只认探针）。
      if (wantL2 && l2Query && (l2Selection.mode === 'fallback' || l2Selection.dropped > 0)) {
        runtime.log(`[l2] ${l2Selection.mode === 'fallback' ? '零命中或无候选，退回原顺序' : '超过块预算'}`
          + `：注入 ${l2Selection.entries.length} 条，跳过 ${l2Selection.dropped} 条`)
      }

      const hits = pickSkillHits(skillItems?.items ?? skillItems?.hits ?? [], {
        limit: cfg.skillRecallLimit,
        minScore: Number(cfg.skillRecallMinScore) || 0,
      })
      // turn 级去重之后不再需要"连续同签名跳过"：每 turn 只注一次、整份重建。
      const skillBlock = hits.length > 0 ? renderRecalledSkills(hits) : ''

      if (policy.bot) {
        runtime.log(`[dsbot] skill 召回：query=${skillQuery.length} 字符 / 命中=${hits.length}`
          + ` / 注入=${skillBlock ? 'yes' : 'no'}`)
      }

      // C6/C7：原则段**只**在 L1 块非空时生成，位置在召回块**之前**；它不参与
      // RECALL_BUDGET_CHARS（预算函数只量 l1Block，见 budgetedRecalledL1），
      // 所以开关 true / false 两臂的 l1Block 逐字节相同，A/B 只差这一段。
      const principlesBlock = cfg.recallPrinciplesEnabled && l1Block ? renderRecallPrinciples() : ''

      const blocks = [principlesBlock, l2Block, l1Block, skillBlock].filter(Boolean)
      if (blocks.length === 0) return decision

      // ── 注入形态：**独立**一条 plugin 消息，每 turn 一份 + 插在本轮真人消息之前 ──
      //
      // 为什么不再 prepend 进用户消息（历史实现，见 docs/prompt-injection-redesign.md §5.3）：
      //   宿主会把 decision.messages **原样持久化**（dsh-agent-loop/lib/index.js:557
      //   `session.append("user/message", message, { surfaceOp: "append" })`）。prepend 之后，
      //   用户那条消息的**正文里就永久带着召回块**，于是：
      //     1. 前端把整段当用户发言回显（用户看到的"回显里混着召回内容"就是这么来的）；
      //     2. 回写 L0 时只能靠文本哨兵把块剪掉（source 仍是 `user`，结构上认不出），
      //        用户的原文一旦被 safeText 截断就会漏；
      //     3. 任何按 `source.kind === 'user'` 判"真人发言"的宿主/插件都会把它当用户输入。
      //   独立消息把这三件事一次解决：正文干净、capture 按 `source.kind !== 'user'`
      //   整条丢弃、宿主所有"真人发言"判据都自动忽略它。
      //
      // 位置（2026-12-09 改）：插在本轮**真人消息之前**，作为这一问的前置背景，
      // 让“材料 → 问题”的阅读顺序与它作为上下文材料的身份一致。
      // 注意仍是**独立消息**，不拼进用户正文 —— 拼正文会让前端把召回块当用户发言回显、
      // 并让 capture 只能靠文本哨兵剪（下面 466-475 的旧坑）。
      // 每 turn 只插一条（turn 级去重见上面的 lastRecallTurn）。
      // ⚠️ 不要写"剔除历史旧 notice"：`decision.messages` 只是本步 claimed 的新输入，
      //    历史由 `session.deriveMessages()` 从 surface 派生，插件侧没有删除接口。
      //    跨轮累积是 DSH 当前 API 的硬限制，见 CHANGELOG 的未闭合项。
      // 只改“发给模型的消息视图”：宿主仍会持久化每一份（前端历史可见），
      // capture 按 source.kind !== 'user' 整条丢弃，不受影响。
      const history = [...decision.messages]
      // 空消息说明本轮没有进入任何消息（宿主要靠 `length === 0` 判定轮次结束，
      // dsh-agent-loop/lib/index.js:551）。此时绝不能塞东西进去，否则轮次永远不结束。
      if (history.length === 0) return decision
      const index = findUserMessageIndex(history)
      const noticeText = blocks.join('\n\n')
      history.splice(index >= 0 ? index : history.length, 0, injectedNotice(blocks, {
        // 条数按**真正注入的块**算：预算可能把记忆全丢掉（l1Block 为空），
        // 那时摘要不该还报"L1 召回 N 条"。
        // 条数按**真正进块**的条目算：字符预算会从尾部砍掉低分记忆，用 merged.length
        // 会把"被砍掉的"也算进来（摘要数字与实际块不一致）。
        l1Count: l1Render.kept.length,
        l1Top: l1Render.kept.length > 0 ? topScore(l1Render.kept) : undefined,
        skillCount: skillBlock ? hits.length : 0,
        l2Count: l2Block ? l2Selection.entries.length : 0,
      }))
      // ── 召回 ROI 审计（旁路，fail-open）──────────────────────────────────────
      //
      // 只上报**真正进了块**的 L2 / skill 条目：L1 原子记忆不建条目统计
      //（2026-12-12 决定），但它的字符成本照样通过 `segments.l1` 与
      // `noticeText` 计入总成本。预算砍掉的 L1 不在 `l1Render.kept` 里，
      // 所以也不会被记成"被召回"。
      if (cfg.recallRoiEnabled !== false) {
        try {
          runtime.roi?.noteInjection?.({
            sessionId,
            turn: payload.turn,
            items: [
              ...(l2Block ? l2Selection.entries.map((entry) => ({
                kind: 'l2',
                id: entry.path,
                type: 'l2:scene',
                label: entry.path,
                content: entry.summary ?? '',
              })) : []),
              ...(skillBlock ? hits.map((hit) => ({
                kind: 'skill',
                id: String(hit.name).trim(),
                type: 'skill',
                label: String(hit.name).trim(),
                content: String(hit.description ?? ''),
              })) : []),
            ],
            segments: {
              principles: principlesBlock.length,
              l2: l2Block.length,
              l1: l1Block.length,
              skills: skillBlock.length,
            },
            noticeText,
            scope: {
              workspace: runtime.workspacePathFor?.(session) ?? '',
              teamId: cfg.teamId ?? '',
              agentId: cfg.agentId ?? '',
            },
          })
        } catch (error) {
          runtime.log(`recall-roi note failed: ${error?.message ?? error}`)
        }
      }
      // ⚠️ **必须 spread decision**，不能新建 `{ kind: 'enter', messages }`。
      // 0.1.7-rc.1 的 `PreStepDecision.enter` 除 messages 外还有可选 `startsRequestSeries`
      // （"在本步准入的消息之前开一段新的 model 消息序列"），未来还可能再加字段。
      // 官方 practices 明确要求不拥有决策的 waterfall listener 用 `{ ...decision, messages }`
      // 改消息，否则会把内层 listener 设的字段静默吞掉。
      return { ...decision, messages: history }
    } catch (error) {
      runtime.log(`recall failed: ${error?.message ?? error}`)
      return decision
    }
  }, { prepend: true })

  // 会话结束：清掉 turn 去重记录，避免长跑进程里 Map 无限增长。
  ctx.on?.('session/disposed', (session) => {
    const id = session?.id
    if (id) lastRecallTurn.delete(id)
  })
}
