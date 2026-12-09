/**
 * SessionAssets — 会话级资产加载与缓存。
 *
 * 每个 DSH session 首次使用时加载一次（`agent/created` 预热 + assemble 兜底，热路径只读缓存）：
 *   - agentDetail   meta 面（需 userKey，缺省降级为 null）；
 *                                agentDetail 另外带 `role` / `rules`（写进 <tdai_agent_session_context>
 *                                的 [Your Role] / [Your Rules]）与合并文本 `agentPrompt`（状态/观测用）
 *   - profiles                    唯一身份的 L3 persona（剥 Scene Navigation）+ L2 索引
 *   - knowledge                   团队/agent 绑定的知识资源列表（默认关）
 *
 * **只有一个 tdai agent**：team/agent 身份来自 `identityForWorkspace(cfg, cwd)`
 *（config.mjs；工作区规则命中则覆盖，未命中用全局），由 index.mjs 的 configFor /
 * identityFor 传进来。资产不再解析外部 agent（旧版的跨 agent 路径已删），profiles 恒为 0 或 1 段。
 *
 * 对应 MemoryProxy 的 prewarm + hook cache（session_init 缓存策略）。
 * 全部 fail-open：任一来源失败只降级对应块，不影响其它块与 DSH 主链路。
 *
 * ⚠️ 云端 skill 的 `skill listing` **不在这个文件里**（2026-10 改版）：那份"会话初始化
 * 一次、常驻 system 的 top-20 目录"已退役，改成每轮按用户原话检索、命中才注入
 * （lib/recall.mjs + prompts.mjs 的 renderRecalledSkills）。所以 assets 只管
 * "会话内稳定"的资产，每轮变的东西一律不进来。
 *
 * ── 按会话策略加载（子 agent 只拉知识面）─────────────────────────────────────
 * `ensure(sessionId, policy)` 的 `policy` 是 lib/subagent.mjs 的
 * `subagentReadPolicy()` 结果。子会话默认 `identity/memory/skills=false`、
 * `knowledge=true`，于是这里**跳过 meta 详情与 L3/L2**，
 * 只拉知识资源 —— 既省掉一整轮 HTTP，也避免"为用不到的资产预热"。
 * 同一会话的策略签名变了（面板开关切换）会让缓存失效重载；正常情况下一个会话的
 * 策略是稳定的（header 不变，配置变化会整体重建 SessionAssets）。
 *
 * ── 三条"不许卡住主链路"的硬约束（改这个文件前先读）─────────────────────────
 *   1. `peek()` 同步、绝不发请求 —— 热路径（pre-step 召回、同步 section text）只能用它；
 *   2. `warm()` 只负责把加载踢起来，调用方不该 await；
 *   3. `ensure()` 有**总预算**（assetLoadBudgetMs）与**失败冷却**（assetRetryCooldownMs），
 *      保证最坏情况下"第一步"最多等一个预算，且失败不会被每一步重复支付。
 *   为什么：这些 HTTP 全部指向 MemoryCore 网关，网关慢/挂时如果每一步都同步重拉，
 *   用户看到的就是"一开召回，发消息就一直阻塞等待"。
 */
import { stripSceneNavigation } from './text.mjs'
import { resolveAgentPrompts, resolveAgentPrompt } from './prompts.mjs'
import { L2_CANDIDATE_LIMIT } from './l2-recall.mjs'

/**
 * 知识服务地址改写：只换 scheme/host/port，path 原样保留。
 *
 * 场景：`/v3/knowledge/list` 返回的 `service_url` 是服务端视角的地址，容器化部署里
 * 常是 `http://host.docker.internal:8424/v3`；插件进程跑在宿主上时不可达。
 * 该情况下配 `knowledgeEndpoint`（如 `http://127.0.0.1:8424`），把 origin 换掉。
 *
 * 坏配置（非法 URL）一律**回落到原地址**，不抛：地址改写是尽力而为的补救，
 * 不该把整包资产加载拖成失败。
 */
export function withKnowledgeOrigin(serviceUrl, overrideEndpoint) {
  const base = String(serviceUrl ?? '').replace(/\/+$/, '')
  const target = String(overrideEndpoint ?? '').trim()
  if (!base || !target) return base
  try {
    const from = new URL(base)
    const to = new URL(target)
    from.protocol = to.protocol
    from.host = to.host
    return from.toString().replace(/\/+$/, '')
  } catch {
    return base
  }
}

/** 缺省策略 = 全开（顶层会话；也是老调用点不传 policy 时的向后兼容行为）。 */
const FULL_POLICY = { subagent: false, inherit: true, identity: true, memory: true, skills: true, knowledge: true }

/** 能力面签名：用于在策略变化时让同一会话的旧缓存失效。
 *
 * `skills` 不参与：云端 skill 已改按需召回，资产内容与它无关（见文件头）。 */
function facetKey(policy) {
  const p = policy ?? FULL_POLICY
  return [p.identity, p.memory, p.knowledge].map((on) => (on ? '1' : '0')).join('')
}

/** 唯一的检索身份：会话有效配置解析出的 team/agent（config.mjs 的 identityForWorkspace）。 */
function selfCtx(cfg) {
  return { teamId: cfg.teamId, userId: cfg.userId, agentId: cfg.agentId, agentName: cfg.agentId, isSelf: true }
}

export class SessionAssets {
  constructor(client, config, logger = () => {}) {
    this.client = client
    this.config = config
    this.log = logger
    /** Map<sessionId, { promise, value, key }>；key = 能力面签名，见 facetKey()。 */
    this.cache = new Map()
    /** Map<sessionId, 上次失败时刻>：失败后的冷却期，见 ensure()。 */
    this.failedAt = new Map()
  }

  /** 同步读取（systemPrompt section 的 text 函数是同步的，只能读缓存）。 */
  peek(sessionId) {
    return sessionId ? this.cache.get(sessionId)?.value : undefined
  }

  /**
   * 后台预热：保证加载被发起，但**调用方不该 await 它**（热路径上用 peek 即可）。
   *
   * 与 ensure 的差别只在语义/意图上（同一个 promise 缓存）：热路径（pre-step 召回、
   * 同步 section text）不应该把整包资产加载挡在模型请求前面 —— 那些位置用
   * `peek()` 拿「已就绪就用」，再用本方法把加载踢起来。
   */
  warm(sessionId, policy, config = this.config) {
    return this.ensure(sessionId, policy, config)
  }

  /**
   * 幂等加载：并发调用共享同一 promise；**失败后有冷却期**，冷却期内立刻返回 null。
   *
   * `config` 是**该会话的有效配置**（默认身份 + 工作区覆盖）。缓存 key 里带
   * team/agent：同一个 SessionAssets 实例服务整个进程，不同工作区的会话会传入
   * 不同的身份；只按 sessionId 缓存时，一旦会话 id 复用（fork / restore）或
   * 面板切换了覆盖规则，旧 agent 的画像会被当成新身份的资产返回。
   *
   * 冷却期（`assetRetryCooldownMs`）是修"一开召回就卡"的关键一环：早先失败即删缓存，
   * 于是每一步 pre-step / assemble 都会把整包资产重新拉一遍（meta 面 + 各 agent 的
   * L3/L2 + 知识资源，每个请求最多 5s 超时）。网关慢或某个端点一直
   * 失败时，每步都在重付这份代价，表现就是**一直阻塞等待、像死循环**。
   * 现在失败只记一个时间戳：冷却期内一律走降级路径（无 L2/L3 注入；召回不受影响，
   * 它只用配置身份检索），冷却期过后下一次 ensure 才重试。
   *
   * 另外整包加载还有一个**总预算**（`assetLoadBudgetMs`）：超过预算按失败处理。
   * 单个请求有 timeoutMs，但请求是**串行分组**的（meta → 画像 → knowledge），
   * 没有总闸门时最坏情况是所有分组各自吃满超时。
   */
  ensure(sessionId, policy, config = this.config) {
    if (!sessionId) return Promise.resolve(null)
    const key = `${facetKey(policy)}|${config?.teamId ?? ''}|${config?.agentId ?? ''}`
    const cached = this.cache.get(sessionId)
    if (cached) {
      // 同一会话的策略 / 有效身份变了（面板换工作区覆盖、或换了子 agent 继承开关）：
      // 旧资产按旧面装的，直接作废重载。
      if (cached.key === key) return cached.promise
      this.cache.delete(sessionId)
    }
    if (this.#coolingDown(sessionId)) return Promise.resolve(null)

    const entry = { promise: null, value: null, key }
    entry.promise = this.#loadBounded(sessionId, policy ?? FULL_POLICY, config)
      .then((value) => {
        entry.value = value
        // 同样只看"是否还是当前条目"：被取代的旧请求晚到成功，不该把新请求刚记下的
        // 失败冷却抹掉（否则下一次 ensure 会立刻再打一遍网关）。
        if (this.cache.get(sessionId) === entry) this.failedAt.delete(sessionId)
        return value
      })
      .catch((error) => {
        // 只有"自己还是当前缓存条目"时才作废并记失败。
        //
        // 为什么：同一个会话可能**并发**存在两次加载 —— 换了有效身份（工作区覆盖）、
        // 或 `/tdai-sync` / 知识工具 refresh 顶掉旧的。后发起的若已成功并占住 cache，
        // 晚到的失败再删一次就会把**成功的那份**踢掉，还会给会话盖一个冷却期：
        // 用户看到的是"这一轮起注入全空"，而日志只有一句 asset load failed。
        // 实测路径：预热用旧身份在飞 → assemble 用新身份成功 → 预热超时晚到。
        const owner = this.cache.get(sessionId) === entry
        if (owner) {
          this.failedAt.set(sessionId, Date.now())
          this.cache.delete(sessionId) // 不留毒缓存；重试由冷却期闸门控制
        }
        const cooldownMs = Number(this.config.assetRetryCooldownMs) || 0
        // 只有真的进了冷却期才那么说：被后发起的加载取代时，这个会话并没有被降级。
        this.log(`asset load failed for session ${sessionId}: ${error?.message ?? error}`
          + (owner && cooldownMs > 0 ? `（${Math.round(cooldownMs / 1000)}s 内不再重试，降级运行）` : ''))
        return null
      })
    this.cache.set(sessionId, entry)
    return entry.promise
  }

  refresh(sessionId, policy, config = this.config) {
    this.cache.delete(sessionId)
    this.failedAt.delete(sessionId) // 显式刷新（/tdai-sync）无视冷却期
    return this.ensure(sessionId, policy, config)
  }

  dispose(sessionId) {
    if (sessionId) {
      this.cache.delete(sessionId)
      this.failedAt.delete(sessionId)
    }
  }

  /** 是否在上次失败的冷却期内（期内不重试，走降级路径）。 */
  #coolingDown(sessionId) {
    const cooldownMs = Number(this.config.assetRetryCooldownMs) || 0
    if (cooldownMs <= 0) return false
    const failedAt = this.failedAt.get(sessionId)
    return failedAt !== undefined && Date.now() - failedAt < cooldownMs
  }

  /** 给 #load 加一个总预算；超时按失败处理（迟到的失败自己吞掉，不外溢）。 */
  async #loadBounded(sessionId, policy, config) {
    const budgetMs = Number(this.config.assetLoadBudgetMs) || 0
    const load = this.#load(sessionId, policy, config)
    if (budgetMs <= 0) return load
    // 超时后 load 还在跑：它的失败必须有人接住，否则会变成 unhandled rejection。
    load.catch(() => {})
    let timer
    try {
      return await Promise.race([
        load,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`整包资产加载超过 ${budgetMs}ms 预算`)), budgetMs)
          timer.unref?.()
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  async #load(sessionId, policy, config) {
    // config = 该会话的有效配置（默认 + 工作区覆盖）；this.config 只用来读预算等部署参数。
    const cfg = config ?? this.config
    const client = this.client
    const identity = {
      space_id: cfg.serviceId,
      team_id: cfg.teamId,
      agent_id: cfg.agentId,
      user_id: cfg.userId,
      session_id: sessionId,
    }

    // 能力面（lib/subagent.mjs）：只拉这个会话真会用到的那几块。
    // 注意 `policy.skills` 不在这里 —— 云端 skill 已改按需召回，不占会话资产。
    const wantIdentity = policy.identity && cfg.sessionContextEnabled
    const wantMemory = policy.memory
    const wantKnowledge = policy.knowledge && cfg.knowledgeEnabled

    // agent 详情服务 <tdai_agent_session_context> 的 `[Your Role]` / `[Your Rules]`
    // （见 prompts.mjs 的 resolveAgentPrompts）。块里只有这两段，所以拉取判据与
    // `wantIdentity` 完全同一条件 —— 不再需要单独的 `wantRoleRules`。
    // 2026-12 起不再拉 task 详情（块里没有 `[Task]`）。
    const agentRaw = wantIdentity ? await client.metaGetAgent(cfg.agentId) : null
    const agentDetail = agentRaw
      ? {
        id: agentRaw.agent_id,
        name: agentRaw.name,
        description: agentRaw.description,
        prompt: agentRaw.prompt,
        /** [Role] / [Rules] 两段正文（各自 trim；空串 = 该标签不出现）。 */
        ...resolveAgentPrompts(agentRaw), // → rolePrompt / rulesPrompt
        /** 合并文本，只给状态快照 / `/tdai-status` / 预算观测用。 */
        agentPrompt: resolveAgentPrompt(agentRaw),
      }
      : null

    // 单一身份：画像只拉这一个 team/agent 的 L3 + L2（记忆面关掉时不拉）。
    const ctx = selfCtx(cfg)
    // L3 与 L2 同居一次 profile 拉取（#loadAgentProfile 同时取 persona 与场景索引），
    // 所以任一面要就得拉：L3 看 profileMemoryEnabled，L2 属于「本轮召回」看 recallEnabled。
    // 只开召回、关画像时会白拉一次 L3（不渲染、不泄漏），换拉取路径只有一条。
    const profiles = wantMemory && (cfg.profileMemoryEnabled || cfg.recallEnabled)
      ? [await this.#loadAgentProfile(ctx, cfg)]
      : []

    const knowledge = wantKnowledge ? await this.#loadKnowledge(cfg) : []

    return { identity, agentDetail, profiles, knowledge, loadedAt: Date.now() }
  }

  /**
   * 单身份画像：L3 persona + L2 条目；不再带 `ctx`（没有第二身份可标归属）。
   *
   * ⚠️ L2 要的是**尽可能多的候选**，不是最终的注入条数：相关性召回在渲染层做（
   * `lib/l2-recall.mjs` 的 BM25），先砍到 `l2Limit` 等于在排序前就丢掉了可能最相关的块。
   * `cfg.l2Limit` 只在注入时生效。
   *
   * `L2_CANDIDATE_LIMIT`（200）是**防御上限**，不是"全量"：场景数真的超过它时，超出部分
   * 按 `/v3/scenario/ls` 的存储顺序被截掉、不参与排序，并打一行日志（不能静默失准）。
   */
  async #loadAgentProfile(ctx, cfg) {
    const [l3, l2Entries] = await Promise.all([
      this.client.readL3(ctx),
      this.client.listL2(ctx, L2_CANDIDATE_LIMIT),
    ])
    if (Array.isArray(l2Entries) && l2Entries.length >= L2_CANDIDATE_LIMIT) {
      this.log(`L2 候选达到防御上限 ${L2_CANDIDATE_LIMIT} 条：更靠后的场景本轮不参与排序`
        + `（按 /v3/scenario/ls 存储顺序截断，不是相关性）`)
    }
    const l3Stripped = l3 ? stripSceneNavigation(l3.content) : ''
    return { l3: l3Stripped.trim() ? { content: l3Stripped } : null, l2Entries: l2Entries ?? [] }
  }

  /** per-agent 绑定优先（需 userKey）；无绑定/无 userKey → team 全量（过渡兼容，对齐 proxy）。 */
  async #loadKnowledge(cfg) {
    // per-agent 绑定优先（需要 userKey）；无绑定或没有 userKey 时退回团队全量
    let ids = []
    if (cfg.userKey) ids = await this.client.metaAgentKnowledgeIds(cfg.agentId)
    const items = await this.client.knowledgeList(cfg.teamId, ids)
    // 地址改写在"进入任何下游调用之前"完成：工具与 skill 正文都只认 asset 里的 service_url
    const normalized = items.map((item) => ({
      ...item,
      service_url: withKnowledgeOrigin(item.service_url, cfg.knowledgeEndpoint),
    }))
    return this.#enrichKnowledgeWithTools(normalized)
  }

  /**
   * 给每个知识资源附上它的可用工具清单（`tools/list`）。
   *
   * 为什么在会话开始时预取、而不是让模型自己发现：知识服务是
   * **progressive-exposure** 设计（先 tools/list 再 tools/call，doc:507-510）。
   * 预取之后，这份清单会写进 `tdai-team-knowledge` skill 的正文 —— 模型
   * **加载 skill 的那一刻就拿到了可用工具名与参数**，省掉一次往返；
   * 而原生工具 `tdai_knowledge_call` 只负责执行。
   *
   * 失败不抛：拿不到清单的资源 tools 为 undefined，skill 正文会退回
   * "先用 tdai_knowledge_tools 查一次"的指引。全部 fail-open。
   */
  async #enrichKnowledgeWithTools(items) {
    if (!Array.isArray(items) || items.length === 0) return []
    return Promise.all(items.map(async (item) => {
      const result = await this.client.knowledgeToolsList(item.service_url, item.knowledge_id)
      return result.ok && result.tools.length > 0 ? { ...item, tools: result.tools } : item
    }))
  }
}
