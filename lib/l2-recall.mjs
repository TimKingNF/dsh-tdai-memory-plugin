/**
 * L2 场景索引的相关性召回：从全量 L2 条目里挑出与本轮问题最相关的 K 条。
 *
 * ── 触发条件与位置 ──────────────────────────────────────────────────────────
 *
 * 由 lib/recall.mjs 在 `agent/pre-step` 里调用（那里能拿到本轮真人原文），结果并进
 * 同一条 plugin 消息、排在 L1 之前。**不走 system section**：`systemPrompt.assemble()`
 * 早于本轮 user 消息的 `append`，section 里拿不到本轮问题；而且每轮变化的 system 段
 * 会打掉整段前缀缓存（见 docs/prompt-layout-alignment.zh-CN.md）。
 *
 * ── 排序口径 ────────────────────────────────────────────────────────────────
 *
 *   - 文档 = `path 词 ×3` + **完整 summary**；路径是人工起的话题名，信息密度远高于
 *     摘要里的正文，所以加重（×3 是权重而不是三次元数据，见 lib/bm25.mjs）。
 *   - 相对分差闸门：只留 `score ≥ top × minRatio`（默认 0.1）。BM25 原始分跨 query
 *     不可比，绝对阈值没有意义；留一条相对线既能挡住"某块偶然提到一个词"的弱命中，
 *     又不至于把次相关整块丢掉。
 *   - 零分条目**不当填充物**：付了 token 却把模型引去 read 一个无关场景，比少给几条更差。
 *     真的零命中时退回"原顺序前 K 条"保底，避免块整个消失、让模型以为没有 L2。
 *
 * ── 预算装箱（不切断条目）────────────────────────────────────────────────────
 *
 * 摘要不截断，所以单条可能很长（现状最长 8,530 字符）。整块受 `budgetChars` 约束：
 * 从高分到低分装，装不下就**整条跳过**（绝不切半句，半句摘要比没有更容易误导）。
 * **第一名无条件装**：预算挡掉的必须是最不相关的尾巴，不能把最相关的那条挡掉。
 */

import { buildIndex, search } from './bm25.mjs'
import { renderL2Entries } from './prompts.mjs'

/**
 * 一次拉取多少条候选。
 *
 * `maxScenes`（MemoryCore 侧 L2 生成上限）默认 100，这里留一倍余量；不做分页，
 * 因为 `/v3/scenario/ls` 本来就不分页，切太多反而会漏掉相关块。
 */
export const L2_CANDIDATE_LIMIT = 200

/** 默认取几条进注入块。 */
export const DEFAULT_L2_LIMIT = 3

/** 默认的相对分差闸门：低于最高分 10% 的命中视为弱命中。 */
export const DEFAULT_L2_MIN_RATIO = 0.1

/** 按**输入数组**缓存语料与索引：资产重载会换一个新数组，旧缓存随 WeakMap 回收。 */
const corpusCache = new WeakMap()

/** 去重（单 agent 下 profiles 恒为 1 段，这里是防御性保留）并按 path 保留首个。 */
function uniqueEntries(entries) {
  const seen = new Set()
  const out = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    const path = String(entry?.path ?? '').trim()
    if (!path || seen.has(path)) continue
    seen.add(path)
    out.push({
      path,
      summary: typeof entry?.summary === 'string' && entry.summary ? entry.summary : undefined,
    })
  }
  return out
}

/**
 * 取（缓存的）候选列表与倒排索引。
 *
 * 缓存键是**调用方传进来的那个数组**（assets 里的 `l2Entries`，一次会话加载内不变），
 * 不是排序前的去重副本 —— 后者每次调用都是新数组，WeakMap 永远不可能命中（验收发现：
 * 旧写法实际上每轮都在重建索引）。
 *
 * 前提：资产数组在会话内不改写。确实写了原地修改（push/splice）的需求时，必须先换数组
 * 或清缓存，否则会拿到旧索引。
 */
function corpusFor(entries) {
  const cacheable = entries !== null && typeof entries === 'object'
  const cached = cacheable ? corpusCache.get(entries) : undefined
  if (cached) return cached
  const candidates = uniqueEntries(entries)
  // 路径重复 3 次当权重：BM25 的 tf 会饱和，所以重复 3 次的效果是"路径命中分量级
  // 高于摘要正文命中"，而不是 3 倍分。
  const bare = (path) => path.replace(/\.md$/, '')
  const docs = candidates.map((entry) => ({
    text: `${bare(entry.path)} ${bare(entry.path)} ${bare(entry.path)} ${entry.summary ?? ''}`,
  }))
  const corpus = { candidates, index: buildIndex(docs) }
  if (cacheable) corpusCache.set(entries, corpus)
  return corpus
}

/**
 * 选条目。
 *
 * @param {Array<{ path: string, summary?: string }>} entries 全量候选（`/v3/scenario/ls`）
 * @param {string} query 本轮真人原文（已清洗）
 * @param {{ limit?: number, minRatio?: number, budgetChars?: number }} [options]
 * @returns {{ entries: Array<{ path: string, summary?: string }>, scores: number[],
 *   dropped: number, mode: 'ranked' | 'fallback' }}
 *   - `entries` 已在注入顺序上（高分优先），且已按预算装箱；
 *   - `scores` 与 `entries` 等长（fallback 时为全 0）；
 *   - `dropped` 被预算挡掉的条数；
 *   - `mode` 供日志/状态观测：`ranked` 是 BM25 选出的，`fallback` 是原顺序保底。
 */
export function rankL2Entries(entries, query, options = {}) {
  const rawLimit = Number(options.limit)
  // 0 是**合法值**（= 不注入），不能被 `|| DEFAULT` 当成"没配" —— 那样 `limit:0` 会
  // 静默变回 3，测试里"limit=0 返回空"会挂在一个看不出原因的地方。
  const limit = Number.isFinite(rawLimit) ? Math.max(0, rawLimit) : DEFAULT_L2_LIMIT
  const minRatio = Number.isFinite(options.minRatio)
    ? Math.max(0, options.minRatio)
    : DEFAULT_L2_MIN_RATIO
  const budgetChars = Number(options.budgetChars) > 0 ? Number(options.budgetChars) : 0

  const corpus = corpusFor(entries)
  const candidates = corpus.candidates
  if (candidates.length === 0 || limit === 0) {
    return { entries: [], scores: [], dropped: 0, mode: 'fallback' }
  }

  const scored = String(query ?? '').trim() ? search(corpus.index, query) : []
  const list = []
  if (scored.length > 0) {
    const top = scored[0].score
    const floor = top * minRatio
    for (const hit of scored) {
      if (list.length >= limit) break
      if (hit.score < floor) continue
      list.push({ entry: candidates[hit.docId], score: hit.score })
    }
  }
  const mode = list.length > 0 ? 'ranked' : 'fallback'
  if (mode === 'fallback') {
    for (const entry of candidates.slice(0, limit)) list.push({ entry, score: 0 })
  }

  // 预算装箱：第一名必装，其余装不下整条跳过。
  //
  // 量的是**实际渲染后的块字符数**（直接调渲染器），不是逐条估算 —— 估算漏掉了
  // 首尾标签、每行分隔符这些固定开销，验收实测差出 ~40 字符。
  const packed = []
  let dropped = 0
  for (const item of list) {
    const isFirst = packed.length === 0
    const fits = budgetChars === 0 || isFirst
      || renderL2Entries([...packed, item].map((entry) => entry.entry)).length <= budgetChars
    if (!fits) {
      dropped++
      continue
    }
    packed.push(item)
  }

  return {
    entries: packed.map((item) => item.entry),
    scores: packed.map((item) => item.score),
    dropped,
    mode,
  }
}
