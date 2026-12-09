/** 纯函数工具：文本截断、消息分片、查询清洗、内容指纹、Scene Navigation 剥离。 */

import { createHash } from 'node:crypto'

export const TEXT_LIMIT = 12000

/** 与 adapter 一致的安全文本化：字符串截断 12K，blocks 数组拼接。 */
export function safeText(value) {
  if (typeof value === 'string') return value.length > TEXT_LIMIT ? `${value.slice(0, TEXT_LIMIT)}…` : value
  if (Array.isArray(value)) return value.map((item) => safeText(item?.text ?? item?.content ?? '')).filter(Boolean).join('\n').slice(0, TEXT_LIMIT)
  return ''
}

export function truncate(s, max) {
  return s.length > max ? `${s.slice(0, max)}\n...[truncated ${s.length - max} chars]` : s
}

const MESSAGE_CONTENT_MAX_CHARS = 8192
export const CONVERSATION_BATCH_SIZE = 100

function isHighSurrogate(code) {
  return code >= 0xD800 && code <= 0xDBFF
}

function isLowSurrogate(code) {
  return code >= 0xDC00 && code <= 0xDFFF
}

/**
 * 对话消息分片（移植自 MemoryProxy src/tdai/client.ts）：
 * 单条 content 超过 8192 code units 时切分，避免截断 UTF-16 surrogate pair。
 * gateway 按 string.length 校验，因此这里用 JS code units 而非 UTF-8 字节。
 */
export function chunkConversationMessages(messages) {
  return messages.flatMap((message) => {
    if (message.content.length <= MESSAGE_CONTENT_MAX_CHARS) return [message]
    const chunks = []
    let start = 0
    while (start < message.content.length) {
      let end = Math.min(start + MESSAGE_CONTENT_MAX_CHARS, message.content.length)
      if (
        end < message.content.length
        && isHighSurrogate(message.content.charCodeAt(end - 1))
        && isLowSurrogate(message.content.charCodeAt(end))
      ) {
        end -= 1
      }
      chunks.push({ role: message.role, content: message.content.slice(start, end) })
      start = end
    }
    return chunks
  })
}

/**
 * 剥离 persona 尾部的「Scene Navigation (Scene Index)」段
 * （移植自 MemoryProxy tdai-profile-memory-injector.ts）。
 * L2 索引由 <l2_scene_index> 单独注入，persona 内嵌的一份必须去掉，避免重复。
 */
export function stripSceneNavigation(personaContent) {
  const idx = personaContent.indexOf('## 🗺️ Scene Navigation')
  if (idx === -1) return personaContent
  let cut = personaContent.slice(0, idx)
  cut = cut.replace(/\s*-{3,}\s*$/, '')
  return cut.trimEnd()
}

/** 检索 query 清洗：剥掉 system-reminder 等噪声包裹，压缩空白，截断 2048。 */
const NOISE_TAGS = ['system-reminder', 'user_info', 'additional_data', 'question_answer']

export function cleanUserQuery(text) {
  let t = String(text ?? '')
  for (const tag of NOISE_TAGS) {
    t = t.replace(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, 'g'), ' ')
  }
  return t.replace(/\s+/g, ' ').trim().slice(0, 2048)
}

/**
 * 剥离插件注入的哨兵块，只保留真人正文。**现在是兜底判据，不是主判据。**
 *
 * ── 主判据已经换成 `source` ────────────────────────────────────────────────
 * L1 召回改为**独立消息**注入（`source: { kind: 'plugin:dsh-tdai-memory-plugin', form: 'notice' }`，
 * 见 lib/recall.mjs；v4 格式不接受 `kind:'plugin'`），因此结构判据（lib/capture.mjs 里
 * `source.kind !== 'user'` → 整条丢弃）就能认出它，不需要再猜文本。
 *
 * ── 那这个函数还留着干什么 ───────────────────────────────────────────────
 * 历史会话里存量的正文仍然带着注入块（prepend 时代的消息，`source` 是 `{kind:'user'}`，
 * 结构上认不出来）。另外外部写入的种子消息、以及别的插件转发过来的文本可能丢掉
 * `source`。这些情况下只能按文本哨兵剥离：删掉哨兵块本身，保留其余正文。
 *
 * 用非贪婪匹配，只吃到对应闭合标签为止，避免把用户正文一起吞掉。
 */
/** 成对的哨兵块：非贪婪，只吃到自己的闭合标签。 */
const INJECTED_BLOCK_PATTERNS = [
  // 新标签（2026-12 排版对齐，见 docs/prompt-layout-alignment.zh-CN.md §5）：
  // 整块剥离；与下方旧名**并存一版**——历史会话里旧标签还躺着。
  /<tdai_agent_session_context>[\s\S]*?<\/tdai_agent_session_context>/g,
  /<tdai_user_L3_core_memory>[\s\S]*?<\/tdai_user_L3_core_memory>/g,
  /<tdai_recalled_L2_scene_index>[\s\S]*?<\/tdai_recalled_L2_scene_index>/g,
  /<tdai_knowledge_tools>[\s\S]*?<\/tdai_knowledge_tools>/g,
  /<tdai_recall_usage_principles>[\s\S]*?<\/tdai_recall_usage_principles>/g,
  /<tdai_recalled_L1_memories>[\s\S]*?<\/tdai_recalled_L1_memories>/g,
  // 旧名（兼容保留）：下一个小版本之后、确认历史会话不再被召回/写回才可删。
  /<tdai_recalled_l1_memories>[\s\S]*?<\/tdai_recalled_l1_memories>/g,
  /<tdai_user_L2_scene_index>[\s\S]*?<\/tdai_user_L2_scene_index>/g,
  /<tdai_recalled_skills>[\s\S]*?<\/tdai_recalled_skills>/g,
  /<tdai_profile_memory>[\s\S]*?<\/tdai_profile_memory>/g,
  /<memory-tools-guide>[\s\S]*?<\/memory-tools-guide>/g,
  /<session_context>[\s\S]*?<\/session_context>/g,
  /<knowledge_tools>[\s\S]*?<\/knowledge_tools>/g,
]

/**
 * 兜底：**只有开标签、没有闭标签**的残块。
 *
 * 为什么会残缺：消息在进入本函数前先过了 `safeText()`（12K 截断）。如果召回块正好被
 * 截断在中间，成对模式匹配不到，注入内容就会漏进 L0。所以成对清洗之后，再把"从开标签
 * 到文本末尾"整段切掉。
 *
 * 副作用：如果用户正文里**手写**了 `<tdai_recalled_l1_memories>` 字样，其后内容会被
 * 一起切掉。这是有意的取舍——宁可少记一句用户手写的字面量，也不能让注入内容污染长期记忆。
 */
const INJECTED_TRUNCATED_PATTERNS = [
  // 新标签：同样只有开标签（被 12K 截断）的残块，按「开标签 → 文本末尾」切掉。
  /<tdai_agent_session_context>[\s\S]*$/g,
  /<tdai_user_L3_core_memory>[\s\S]*$/g,
  /<tdai_recalled_L2_scene_index>[\s\S]*$/g,
  /<tdai_knowledge_tools>[\s\S]*$/g,
  /<tdai_recall_usage_principles>[\s\S]*$/g,
  /<tdai_recalled_L1_memories>[\s\S]*$/g,
  // 旧名（兼容保留），顺序与上方成对清单一致。
  /<tdai_recalled_l1_memories>[\s\S]*$/g,
  /<tdai_user_L2_scene_index>[\s\S]*$/g,
  /<tdai_recalled_skills>[\s\S]*$/g,
  /<tdai_profile_memory>[\s\S]*$/g,
  /<memory-tools-guide>[\s\S]*$/g,
  /<session_context>[\s\S]*$/g,
  /<knowledge_tools>[\s\S]*$/g,
  // 旧格式（proxy 时代的 historical context 标记）：是**前缀标记**，吃到表达式给出
  // 的范围为止（第二模式覆盖"标记后直接接正文"的写法）。
  /\[TencentDB historical context\][^\n]*/g,
]

/** 零宽/不可见字符：同一段文字从不同来源过来时，这几个字符会被随机插进来。 */
const ZERO_WIDTH_PATTERN = /[\u200b-\u200d\u2060\ufeff\u00ad]/g

/**
 * 内容指纹：把「归一化后字面相同」的记忆收成一组。**这是近似分组，不是同源判定。**
 *
 * ── 它是什么 / 不是什么 ──────────────────────────────────────────────
 * 是：同文聚合键 —— 两段文字归一化后逐字相同 → 同键。
 * 不是：来源 ID。同键**不能**推出「来自同一会话 / 同一轮对话 / 同一个源」；反过来，
 * 不同键也**不能**推出「来自不同来源」（换措辞就不同键，但可能仍是同一次对话的重复抽取）。
 *
 * ── 为什么只能退化成内容指纹（本次样本的事实）───────────────────────────
 * `/v3/atomic/search` 的 item，本机 2026-12-06 样本（5 次调用 × `limit=20`，返回 100 条、
 * 去重 id 86 个）只有一种字段形状：`id / type / content / background / version / team_id /
 * user_id / agent_id / task_id / created_at / updated_at / score`。
 * `session_id` / `metadata` / `source` / `source_id` / `origin` / `conversation_id` /
 * `sessionId` **一条也没有**；`task_id` 100 条全为空串。`team_id/user_id/agent_id` 是发起
 * 检索时的身份作用域（值等于请求方自己的 id），不是「这条记忆来自哪次会话」。
 * 结论只到这一步：**本次样本未探到来源字段**；不等于该端点永远不返回来源字段 —— 换网关版本、
 * 换端点或换身份维度都必须重新取证。
 *
 * ── 能做什么 / 做不到什么 ────────────────────────────────────────────
 * 能做：把 content 归一化后逐字相同的记忆收成一组（同文折叠）。
 * 做不到：换措辞、换人称、被模型改写之后指纹就不同 —— 那是语义去重，不在这里承诺。
 * 也不承诺「上游一定存在同文重复」：本函数只在被调用时算指纹，是否真有重复要按样本单独取证。
 *
 * 因此**不要**把它当来源 ID 用，也不要拿它做跨会话归属判断。
 *
 * 归一化只抹「排版差异」，不抹「语义差异」：NFKC（全角/半角与兼容字符统一，顺带覆盖
 * `\u00a0`/`\u3000`）→ 去零宽字符 → 空白折叠成单空格 → trim。**不转小写**：大小写在
 * 英文标识符里可能是有意义的区分，宁可少合并也不误合并。
 *
 * ── 截断哈希的碰撞风险（下游必须知道）─────────────────────────────────
 * 只取 sha256 的**前 8 位十六进制 = 32 bit**，键空间 2^32。按生日界
 * `P ≈ 1 - exp(-n²/2^33)`：n=1e3 → 0.012%，n=1e4 → 1.16%，n=2e4 → 4.55%，
 * n=6.55e4 → 39%，n=7.7e4 → 约 50%。即**几万条量级上，不同文字撞同一个键是常态**。
 * 所以同键只当**候选**：真要去重（尤其要隐藏/删除记忆时），必须再做一次全量比对
 * （完整 sha256，或 `id` 不同 + 归一化文本逐字相等）才能认定「同一段文字」。
 * 仅凭这 8 位前缀删条目 = 会误删无关记忆。
 *
 * ── 下游（渲染 / 软上限）必须遵守的契约 ────────────────────────────────
 * 违反这三条，就把「同文」谎报成了「同源」：
 *   1. 渲染不得写「来自同一会话 / 同一来源 / 同源」，只能写「内容相同的 N 条」或
 *      「同一段文字出现 N 次」。
 *   2. 软上限不得把本键的**分组数**当「独立来源数」或「独立记忆数」；要计数就用真实
 *      `id`（同键不同 id 才是两条记忆，同 id 重复返回是检索重复）。
 *   3. 不得拿本键做跨会话归属、权限判定或「谁先说的」排序。
 *
 * @param {{content?: unknown}} item L1 召回项（任何带 `content` 的对象都行）
 * @returns {string} sha256 十六进制前 8 位（32 bit，有碰撞，见上）；`content` 缺失或空白时返回 `''`
 */
export function sourceKeyOf(item) {
  const raw = typeof item?.content === 'string' ? item.content : ''
  const normalized = raw
    .normalize('NFKC')
    .replace(ZERO_WIDTH_PATTERN, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!normalized) return ''
  return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 8)
}

export function stripInjectedBlocks(text) {
  if (typeof text !== 'string' || text.length === 0) return ''
  let out = text
  for (const re of INJECTED_BLOCK_PATTERNS) out = out.replace(re, '')
  for (const re of INJECTED_TRUNCATED_PATTERNS) out = out.replace(re, '')
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}
