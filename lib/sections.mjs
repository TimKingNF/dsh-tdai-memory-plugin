/**
 * systemPrompt section 注册 + 动态内容注入。
 *
 * 动态内容（session_context / L2L3 / Skill / Knowledge）统一在
 * `system-prompt/assemble` waterfall 里注入：这是**可 await** 的组装钩子
 * （preStep 内 await 于 model 请求之前），在此 await assets.ensure 后用
 * 渲染函数覆盖对应 section 的 text。这样即使首轮 session 快速恢复、缓存仍
 * 未就绪（同步 section text 求值发生在 ensure 完成之前），也能在发出 model
 * 请求前把内容补齐，彻底解决「首轮仍是默认提示词、记忆未注入」的竞态。
 *
 * ⚠️ 这里是**整条链路上唯一允许等资产的地方**，而它的等待有两道闸门
 * （`assetLoadBudgetMs` 总预算 + `assetRetryCooldownMs` 失败冷却，见 assets.mjs）：
 *   - 网关慢 → 最多等一个预算，然后降级注入（缺 L2/L3/Skill，主链路照走）；
 *   - 网关挂 → 只付一次代价，冷却期内所有步骤都不再等。
 * 没有这两道闸门时，"网关不可达 + 每一步都重拉整包资产"会把每一轮都拖成
 * 几十秒（现象就是"一开召回，发消息一直阻塞等待"）。
 *
 * 五个 system section 的同步 text 恒为空占位（2026-12 起不再有不依赖资产的静态块：
 * 原「插件总述」与「标签图例」两段（都已删）的职责已并入 `tdai:preamble`），真正的文本
 * 全部由 assemble 兜底统一覆盖，因此是单一注入路径、幂等、不会重复追加。
 *
 * ⚠️ **唯一的例外是 persona 槽**（`deployment:persona-prefix`，见下面的
 * PERSONA_PREFIX_SECTION）：那一段不是本插件注册的，本插件只在 assemble 里**改它的文本**
 * —— 放一句英文指引（`SESSION_CONTEXT_POINTER`），告诉模型身份 / 角色 / 规则在下面的
 * `<tdai_agent_session_context>` 里、回答时按它来。角色与规则本体在 `tdai:session-context`
 * 的 `[Your Role]` / `[Your Rules]`（见 prompts.mjs 的 renderSessionContext）。
 * 相关开关任一关掉时不动该段，等价于回到 DSH 原行为。
 *
 * ── order 分带（不要随意改动）────────────────────────────────────────────
 *
 * DSH 的中心 order 表（`@deepseek-ai/dsh-system-prompt` 的 SECTION_ORDERS）：
 *
 *   -1000 harness:identity      -900 harness:source     -800 app:web-surface
 *       0 deployment:persona-prefix  ← 本插件只覆盖其文本，不注册
 *     500 plan:policy          600 team:policy           800 tools:ptc-only
 *     900 context:file-reference      1000+ tool:*（bash/read/write/…/subagent）
 *  10200 deployment:persona-suffix（`personaSuffix`，如 cwd 说明）
 *
 * 本插件主段占 **519–522**（连续）：紧跟 deployment:persona-prefix、位于 plan:policy 与
 * team:policy 之间。这一段在 DSH 里没有其他所有者，语义上属于「agent 的会话上下文」。
 * **例外：`tdai:session-context` 单独在 10300** —— 2026-12-09 从 520 挪到 `deployment:persona-suffix`
 * （10200，cwd 说明）之后，成为 system prompt 的最后一段、紧贴 user turn。它不参与 519–522 的连号。
 *
 * 历史上插件用的是 610–640，那落在 team:policy(600) 与
 * tools:ptc-only(800) 之间的「策略带」（plan-mode / agent-teams 之类插件的区），
 * 属于占错位。
 *
 * 改 order 前先跑 `node test/section-registry.test.mjs`：它把上面这张表抄成常量，
 * 会断言插件没有占用任何 DSH 保留 order、且插件内部 order 不重复。
 */
import {
  renderPreamble,
  renderSessionContext,
  renderUserL3,
  renderUserL2,
  renderKnowledgeRouteBlock,
  renderKnowledgeSkillContent,
  SESSION_CONTEXT_POINTER,
  KNOWLEDGE_SKILL_NAME,
  KNOWLEDGE_SKILL_DESCRIPTION,
  KNOWLEDGE_SKILL_WHEN_TO_USE,
} from './prompts.mjs'
import { subagentReadPolicy } from './subagent.mjs'

/**
 * 本插件占用的 order —— 单一事实来源，测试直接 import 这张表断言。
 *
 * 两条规则（依据 docs/prompt-injection-redesign.md §5.1）：
 *   1. 命名统一 `tdai:` 前缀，与 DSH 的 `tool:` / `app:` / `plan:` / `context:` 风格对齐。
 *   2. **order 必须连号**。DSH 的排序是「先比 order，order 相同才比 name」
 *      （dsh-system-prompt/lib/index.js:93-95），因此任何第三方插件把 order 落在
 *      两个号之间，就会物理插进我们两段中间、把 TDAI 内容切成两半。留间隔
 *      等于主动留出被插入的空间。
 */
export const SECTION_ORDERS = {
  /**
   * 开篇总纲（无标签）：身份指针、记忆分层、标签职责清单、工具说明。
   * 取代旧的标签图例段，并且按能力面裁剪（见 prompts.mjs 的总纲渲染函数）。
   */
  preamble: 519,
  /**
   * agent / task 身份（`<tdai_agent_session_context>`）。
   *
   * 2026-12-09：从 520 挪到 **10300** —— 排在 `deployment:persona-suffix`（10200，cwd 说明）
   * 之后，成为 system prompt 的最后一段、紧贴 user turn。角色的权重与位置强相关，
   * 越靠后越“新”；这是有意偏离本插件 519–523 连号带的一处，测试里单列断言。
   */
  sessionContext: 10300,
  /** 当前用户的长期档案（`<tdai_user_L3_core_memory>`）。 */
  userL3: 520,
  /** L2 场景索引（`<tdai_recalled_L2_scene_index>`）。 */
  userL2: 521,
  /** 团队知识资源（wiki / code-graph）指引，默认关。 */
  knowledgeTools: 522,

  /**
   * 运行时状态快照。**注意：它不在 system 分段带里** —— `context()` 与 `section()`
   * 是 DSH 的两张不同的表（dsh-system-prompt/lib/index.js:185-186），context 产出的是
   * user 角色消息。取 560 只是为了和 section 的连号段明显区分开。
   */
  stateContext: 560,
}

/**
 * DSH 部署 persona 的前缀段名（order 0），**本插件不注册它、只改它的文本**。
 *
 * 这不是我们自己的段：`dsh-system-prompt` 在构造时无条件注册
 * `deployment:persona-prefix`（text = config.personaPrefix），agent preset 里的
 * `dsh-persona` 用**同名段**把它在自己的作用域里 shadow 掉（dsh-persona 的头部注释：
 * "both sides naming the same section is what makes the replacement work rather than
 * duplicate"）。所以「本插件决定 persona 槽写什么」与 preset 覆盖 persona 是同一个机制，
 * 只是我们改在 assemble 之后（见下面 assemble 兜底）。
 *
 * 槽里放的**不是**角色 / 规则全文：那两段住进 `<tdai_agent_session_context>`，
 * 这里只放一句指向该块的英文指引（`SESSION_CONTEXT_POINTER`）。
 *
 * 字面量而非 `import { PERSONA_PREFIX_SECTION }`：本插件对 DSH 内部包零运行时依赖
 * （唯一依赖是 schemastery），DSH 的内部表以本地抄本 + 测试断言的方式对齐。
 * 常量名与 dsh-system-prompt/lib/index.js 的导出保持一致，便于升级时比对。
 *
 * ⚠️ 一个已知的 DSH 行为：若某个 preset 把 persona 段标成 `complete: true`，DSH 会在
 * waterfall **之后**用 pre-waterfall 的快照把 sections 收成 `[completeSection]`
 * （dsh-system-prompt/lib/index.js:335-360）—— 那种情况下本插件的覆盖会被丢掉。
 * 本机 profile 的 preset 没标 complete（所以覆盖生效）；这是 DSH 自己的语义，不另做兜底。
 */
export const PERSONA_PREFIX_SECTION = 'deployment:persona-prefix'

/**
 * 总纲的四个能力面：每一面开 ⇔ 本轮真有一个块/指引会被注入。
 *
 * 这是 §4.0「按面裁剪」的唯一判定点（总纲文本只按这四个布尔裁剪，内部不判配置）：
 *   - identity：身份面 + 身份开关（`sessionContextEnabled`）；
 *   - memory：L3/L2 画像或 L1 召回任一开（两者都关时记忆段落没有可指的内容）；
 *   - knowledge：知识面 + 知识总开关（与 `tdai:knowledge-tools` 段同一条件）；
 *   - skills：`tdai_recalled_skills` 的注入条件（能力面 + `skillsEnabled`）。
 *
 * **四个面都不看资产是否拉到**：§8 明确要求「资产拉取失败时各块降级为空、总纲不受
 * 影响（它不依赖资产）」。子会话 / Bot 会话的 lean 策略也是靠它把总纲裁短的：
 * `identity=false` 时既无身份段，也无身份那一行。
 */
function preambleFaces(cfg, policy) {
  return {
    identity: Boolean(policy.identity && cfg.sessionContextEnabled),
    memory: Boolean(policy.memory && (cfg.profileMemoryEnabled || cfg.recallEnabled)),
    knowledge: Boolean(policy.knowledge && cfg.knowledgeEnabled),
    skills: Boolean(policy.skills && cfg.skillsEnabled),
  }
}

/**
 * 各动态 section 名 → 渲染后的文本；渲染异常时降级为空串（fail-open）。
 *
 * `policy` 是该会话的读侧能力面（lib/subagent.mjs）：子会话默认只有 `knowledge`，
 * 于是身份段与记忆段渲染为空 —— 空段会被 DSH 的 renderPrompt 整个丢掉，子会话
 * system prompt 里连标签都不会出现。
 */
function buildRenderers(asset, cfg, policy) {
  const allow = policy ?? { identity: true, memory: true, skills: true, knowledge: true }
  const guard = (fn) => {
    try { return fn() || '' } catch { return '' }
  }
  // 会话上下文块先渲染一次：指引句要"有的可指"才写（见下面 personaPointer 的条件）。
  // 块里只有 `[Your Role]` / `[Your Rules]` 两段，所以"块非空"等价于"角色或规则配了"。
  const sessionContextText = cfg.sessionContextEnabled && allow.identity
    ? guard(() => renderSessionContext(asset.agentDetail))
    : ''
  /**
   * persona 槽（`deployment:persona-prefix`）里写什么。
   *
   * 槽里只放**一句英文指引**（`SESSION_CONTEXT_POINTER`，见 prompts.mjs）—— 告诉模型
   * 身份 / 角色 / 规则都在下面的 `<tdai_agent_session_context>` 块里、回答时按它来。
   * 角色与规则的**本体**搬到该块的 `[Your Role]` / `[Your Rules]`（renderSessionContext），
   * 语义上本来就是同一件事。
   *
   * 依赖链：`injectionEnabled`（assemble 开头已判）→ `sessionContextEnabled`
   * （角色 / 规则住在这个块里，块关掉就没得指）→ 身份面 → **块本身非空**
   * （资产没加载出来 / 两段都为空时块是空的，DSH 会把它整段丢掉，这时写指引句等于
   * 指一个不存在的东西；宁可不写，persona 保持 DSH 原样）。
   */
  const personaPointer = sessionContextText ? SESSION_CONTEXT_POINTER : ''
  // 总纲的四个面（§4.0）：只按能力面与开关裁剪，不看资产（见 preambleFaces）。
  const faces = preambleFaces(cfg, allow)
  return {
    // 总纲按面裁剪（§4.0）：能力面 + 开关，不依赖资产。
    'tdai:preamble': guard(() => renderPreamble(faces)),
    'tdai:session-context': sessionContextText,
    // L3 / L2 各是一个裸标签块：记忆面关掉、或画像开关关掉时都不注入。
    'tdai:user-l3': allow.memory && cfg.profileMemoryEnabled
      ? guard(() => renderUserL3(asset.profiles))
      : '',
    // L2：相关性召回打开时这一段**恒空** —— 内容改随每轮召回消息注入（lib/recall.mjs）：
    // assemble 拿不到本轮问题（它比 `session.append("user/message")` 更早），而且
    // 每轮变化的 system 段会打掉整段前缀缓存。空段由 DSH 整段丢掉，标签不会泄漏。
    // `l2Ranking=false` 是逃生舱：回到 system + ls 顺序（唯一差别：摘要不再截 200 字符）。
    'tdai:user-l2': allow.memory && cfg.profileMemoryEnabled && cfg.l2Ranking === false
      ? guard(() => renderUserL2(asset.profiles, { limit: cfg.l2Limit }))
      : '',
    // 只留一行路由信息；完整判据与 curl 配方在 skill 正文里按需加载（见 prompts.mjs 顶部注释）
    'tdai:knowledge-tools': allow.knowledge && cfg.knowledgeEnabled
      ? guard(() => renderKnowledgeRouteBlock(asset.knowledge))
      : '',
    /**
     * 这个渲染器是**函数**：它返回整段（不只是文本）—— 替换 persona 时要一起带
     * `interpolate: false`，见下面的注释。
     */
    [PERSONA_PREFIX_SECTION]: personaPointer
      ? (section) => {
        if (cfg.agentPromptKeepBase && section.text) {
          // 保留原句时**不能**关插值：DSH 的 personaPrefix 里可能有 {{model}}/{{cwd}}
          // （本机 profile 就是 "You are a coding agent powered by the {{model}} model."）。
          return { ...section, text: `${section.text}\n\n${personaPointer}` }
        }
        // 纯替换（默认）：把插值关掉。两个理由
        //   1. `interpolate: false` 的段按字面发出（dsh-system-prompt/lib/index.js:113-114）。
        //      指引句自己不含变量，但"关插值"是这个槽的既定语义：以后若把任何用户内容
        //      （如 agent 名字）拼进来，也不会因为一个字面 `{{...}}` 让 DSH 抛错、每轮全挂
        //      （同上 :160-170，"宁可失败也不要发一份坏 prompt"）；本插件承诺 fail-open。
        //   2. 关掉 DSH 对 personaPrefix 的变量依赖 = 该段文本完全由我们决定，好核对。
        return { ...section, text: personaPointer, interpolate: false }
      }
      : '',
  }
}

/**
 * 把团队知识注册成 DSH **运行时 skill**（`ctx.skills.register`）。
 *
 * 为什么做成 skill 而不是常驻 system：那段"判据 + 资源清单 + curl 用法"有 4KB 以上，
 * 而多数轮次根本用不到。做成 skill 后：
 *   - system 里只剩 `tdai:knowledge-tools` 的一行路由信息；
 *   - DSH 的原生 skill 目录会出现一条 name + description 的条目（宿主自己负责摘要去重）；
 *   - 模型真要用时，用 `skill` 工具加载，正文才进上下文。
 * 宿主没有 skills 服务时静默跳过。
 *
 * ── 幂等与热更新：为什么是"正文级"而不是"session 级"───────────────────────────
 *
 * 最早的实现是**每个 session 只注册一次**（一个 `Set<sessionId>`）。这个幂等判据
 * 建立在一个错误前提上："skill 正文在注册时冻结，而同一 session 内资产不会变"。
 * 事实是：
 *
 *   1. `ctx.skills.register` 登记的是**进程级、按名 first-wins** 的 runtime skill
 *      （dsh-skill/lib/index.js:193-200：同名重复注册只 logger.warn 一句，然后返回
 *      **no-op disposer**，既不覆盖也不报错）。所以"每个 session 各注册一次"里，
 *      只有第一个 session 真正写进去了，其余全部被静默丢弃；
 *   2. 正文里含**每个资源的 knowledge_id**，而模型只能从这里拿到 id
 *      （system 里那行路由只有名字）。正文一旦被冻结到进程结束，
 *      **后来新绑定/新同步的知识资源就永远拿不到 id** ——
 *      事故现场：新绑的 wiki 在路由行里出现了，skill 正文里没有，
 *      模型只能说"我扫过了"然后满世界找词。
 *
 * 所以幂等判据改成**正文指纹**，并且内容变了就 `dispose` 旧的再注册新的：
 *   - 正文没变 → 什么都不做（零开销，也不制造注册抖动）；
 *   - 正文变了 → 先摘旧、再挂新（同一个同步块里完成，别的会话看不到中间态）。
 *
 * ── 单调闸门：为什么还要比 `loadedAt` ──────────────────────────────────────────
 * 正文来自**各会话自己的资产快照**，不同会话的快照新旧可以差很多（旧会话在整个
 * 生命周期里都不会重新拉资产）。如果只比正文，一个还开着的老会话下一轮 assemble
 * 就会把正文刷回旧的 —— 两个会话互相覆盖，谁最后 assemble 谁说了算。
 * `SessionAssets` 每次成功加载都盖了 `loadedAt = Date.now()`，用它当单调闸门：
 * 只有**严格更新**的快照才允许替换（首次注册不受闸门约束；没有时间戳的资产不许
 * 覆盖有时间戳的）。解绑资源时同样成立——后加载的才是真相。
 *
 * ── 为什么必须走 `ctx.inject(['skills'], …)`，不能直接读 `ctx.skills` ──────────
 * `skills` 是**别的插件（dsh-skill）在自己的 fiber 里 provide 的**服务，而本插件的
 * `inject` 只声明了 `['tools','systemPrompt','sessions']`。cordis 的 ctx 是 Proxy，
 * 读一个**没写进 inject、又不在本 fiber 祖先链上**的服务名时，**取值动作本身就抛**
 * `cannot get property "skills" without inject`（cordis/lib/index.js:675）。
 * `ctx.skills?.register` 里的 `?.` 一点用都没有 —— 它拦的是 `undefined.register`，
 * 而这里连 `ctx.skills` 都取不到。
 *
 * 两个看起来像解法、其实不是的写法：
 *   - `ctx.get('skills')`：不抛，但同样拿不到兄弟 fiber 的服务，实测返回 `undefined`
 *     （静默失去 knowledge skill）；
 *   - 把 `skills` 加进插件顶层 `inject`：变成**硬依赖**，宿主没挂 dsh-skill 时插件直接挂载失败。
 *
 * 唯一正确的姿势是 `ctx.inject(['skills'], cb)`：cordis 等服务可用后在**带依赖的子 ctx**
 * 上回调，宿主没有 skills 时回调永不执行 —— 天然的 fail-open。这也是本插件对
 * `commands` 的既有写法（见 index.mjs 里 `ctx.inject(['commands'], …)` 的接线）。
 *
 * 回归护栏见 test/knowledge-skill.test.mjs：那里的假宿主按 cordis 语义做成了
 * "未声明的服务名一读就抛" 的 Proxy，避免这个 bug 再溜回单测全绿的状态。
 */
function registerKnowledgeSkill(ctx, runtime, log) {
  // 服务就绪后由 cordis 回调灌入；宿主没有 skills 时恒为 undefined。
  let skills
  ctx.inject(['skills'], (skillsCtx) => { skills = skillsCtx.skills })

  const definition = (content) => ({
    name: KNOWLEDGE_SKILL_NAME,
    description: KNOWLEDGE_SKILL_DESCRIPTION,
    whenToUse: KNOWLEDGE_SKILL_WHEN_TO_USE,
    source: 'runtime',
    content,
  })

  /**
   * **进程级**槽位（不是 session 级）：宿主里的 runtime skill 只有一份，
   * 所以插件这边也只维护一份"当前挂的是哪段正文"。
   *
   * - `disposer`：**赢家那次**注册返回的 disposer。重复注册拿到的是 no-op，
   *   所以必须保存第一次的成功返回值，之后才有办法把旧条目摘掉；
   * - `content`：当前生效的正文指纹，`''` = 还没注册过；
   * - `loadedAt`：这份正文来自哪次资产加载，单调闸门用（见函数头注释）。
   */
  const slot = { disposer: null, content: '', loadedAt: 0 }

  return (session, asset, policy) => {
    const sessionId = session?.id
    if (!sessionId) return
    // 先判开关、再判能力面与资源，最后才碰服务：关掉的路径上不该发生任何服务访问。
    if (!runtime.config.knowledgeEnabled) return
    // 知识面关掉时不注册（子会话默认**是**注册的：它拿得到知识库，见 lib/subagent.mjs）。
    if (policy && !policy.knowledge) return
    const resources = asset?.knowledge ?? []
    if (resources.length === 0) return

    // 幂等判据是正文本身：内容一致 → 宿主里挂的就是它，不必再碰服务。
    const content = renderKnowledgeSkillContent(resources)
    if (content === slot.content) return

    // 单调闸门：旧快照不许覆盖新快照（首次注册 slot.content 为空，不受约束）。
    const loadedAt = Number(asset?.loadedAt) || 0
    if (slot.content && loadedAt <= slot.loadedAt) return

    try {
      // 服务尚未就绪（inject 回调还没跑）时不写槽位，留给下一步重试。
      if (typeof skills?.register !== 'function') return
      const previous = slot.content
      // 先摘旧的：同名 runtime skill 是 first-wins，不 dispose 就注册等于什么都没发生。
      if (slot.disposer) {
        try { slot.disposer() } catch {}
        slot.disposer = null
      }
      try {
        slot.disposer = skills.register(definition(content))
        slot.content = content
        slot.loadedAt = loadedAt
        log(`knowledge skill updated: ${resources.length} 个资源（${resources.map((r) => r.knowledge_id).join(', ')}）`)
      } catch (error) {
        // 换新失败 → 尽量把旧正文挂回去（宁可暂时陈旧，也不要整段消失）；
        // 挂不回去也不慌：槽位没提交，下一轮 assemble 会从头再试一次。
        if (previous) {
          try { slot.disposer = skills.register(definition(previous)) } catch {}
        }
        throw error
      }
    } catch (error) {
      // fail-open：skill 注册失败不影响注入与 DSH 主链路
      log(`knowledge skill register failed: ${error.message}`)
    }
  }
}

/**
 * TDAI 运行时状态快照（走 `systemPrompt.context()`，**不是 section**）。
 *
 * ── 为什么不用 section ──────────────────────────────────────────────────────
 * 见 docs/prompt-injection-redesign.md §1.1：DSH 的 `context()` 产出的是**一条
 * user 角色的消息**，由宿主投影进消息列表，而不是拼进 system 文本。沙箱策略、
 * 审批策略都走这条通道（dsh-sandbox-policy / dsh-user-approval）。把"当前状态"
 * 塞进 system 属于错位：system 是前缀，状态变了就打穿缓存。
 *
 * ── 内容选择的硬约束：**只能放会话内稳定的东西** ────────────────────────────
 * context 的 text 每一步都被求值（dsh-agent-loop 在 preStep 里调 assemble），而
 * 宿主对它是"内容变了才追加一条新消息"（RuntimeContextProjection.project 里的
 * `if (this.retained?.text === snapshot) return;`）。
 * 所以一旦把"本轮召回命中 3 条"这种每轮都变的量放进来，就会**每一步都往对话里
 * 追加一条新消息**，白白膨胀上下文。
 *
 * 这里只放：身份、各资产是否装载、两个开关。它们在一次会话内基本不变。
 */
function renderState(asset, cfg) {
  if (!asset) return ''
  const p = (v) => (v === undefined || v === null || v === '' ? '未配置' : String(v))
  const loaded = (ok) => (ok ? '✓' : '（未加载）')
  const groups = asset.profiles ?? []
  const l3Count = groups.filter((g) => g.l3?.content).length
  const l2Count = groups.reduce((n, g) => n + (g.l2Entries?.length ?? 0), 0)
  const knowledgeCount = asset.knowledge?.length ?? 0
  const agentPromptHit = Boolean(String(asset.agentDetail?.agentPrompt ?? '').trim())

  return [
    'TDAI memory 状态：',
    `- 身份：instance=${p(cfg.serviceId)} team=${p(cfg.teamId)} agent=${p(cfg.agentId)}`,
    `- 已装载资产：L3 画像 ${l3Count} 段 ${loaded(l3Count > 0)}、L2 场景索引 ${l2Count} 条 ${loaded(l2Count > 0)}、知识资源 ${knowledgeCount} 个、Agent 角色/规则 prompt ${loaded(agentPromptHit)}`,
    // 口径与设置面板一致：读侧开关管召回+注入+工具，注入另有自己的总闸；回流是独立写侧开关
    `- 开关：读侧总开关=${cfg.enabled ? '开' : '关'}、系统提示词注入=${cfg.injectionEnabled ? '开' : '关'}、记忆召回=${cfg.recallEnabled ? '开' : '关'}（L1 上限 ${cfg.recallLimit} 条 / L2 上限 ${cfg.l2Limit} 条）、云端 skill 召回=${cfg.skillsEnabled ? '开' : '关'}（每轮按需，上限 ${cfg.skillRecallLimit} 条）、回流=${cfg.captureEnabled ? '开' : '关'}（写侧独立）`,
    '上述内容由 TDAI 插件维护，仅描述记忆系统的装载状态，不是用户输入。',
  ].join('\n')
}

/**
 * 把渲染结果写回 assemble 的 sections。
 *
 * 两条路径共用（正常渲染 / 只剩 skills 面时用空壳资产、不拉资产），避免同一段映射逻辑
 * 写两遍。渲染器两种形态：
 *   - 字符串（静态文本）：整段替换，并带 `interpolate: false`；
 *   - 函数（persona 槽）：返回整段，插值策略由它自己决定。
 *
 * ⚠️ 本插件注入的**每一段**都带 `interpolate: false`。
 *
 * 这些段的正文全部来自 MemoryCore（画像 / 场景索引 / 知识资源 / agent 的 role / rules），
 * 也就是**用户内容**，里面出现字面 `{{...}}` 完全可能（模板、代码片段、示例）。而 DSH 的
 * 变量插值对未知变量是**抛错**（dsh-system-prompt/lib/index.js:160-170，"宁可直接失败也
 * 不要发出一份坏 prompt"），一个手写的 `{{foo}}` 就能让每一轮请求都失败。关插值的段按
 * 字面发出（同 :113-114）。
 *
 * 代价为零：这些文本本来就不使用 DSH 变量（`{{model}}` / `{{cwd}}` 只出现在 persona 段，
 * 本插件不往这些段里放变量）。
 */
function applyRenderers(result, renderers) {
  const sections = result.sections.map((section) => {
    const render = renderers[section.name]
    // 渲染器两种形态：字符串（静态文本）与函数（整段覆盖，可带 interpolate 之类附加字段）。
    if (typeof render === 'function') return render(section) ?? section
    return render ? { ...section, text: render, interpolate: false } : section
  })
  return { ...result, sections }
}

export function registerSections(ctx, runtime) {
  const log = (message) => { try { runtime.log?.(message) } catch {} }
  // 幂等与热更新都在这个闭包内部按"正文指纹 + loadedAt 闸门"处理（见 registerKnowledgeSkill）
  const ensureKnowledgeSkill = registerKnowledgeSkill(ctx, runtime, log)

  // ── 动态 section：同步 text 恒为空占位，内容由 assemble 兜底统一注入 ────────
  // 段名与顺序 = docs/prompt-layout-alignment.zh-CN.md §1 的 T0–T4
  // （T5–T7 随消息尾部走，不是 system section）。
  const emptyText = () => ''
  ctx.systemPrompt.section({ name: 'tdai:preamble', order: SECTION_ORDERS.preamble, text: emptyText })
  ctx.systemPrompt.section({ name: 'tdai:session-context', order: SECTION_ORDERS.sessionContext, text: emptyText })
  ctx.systemPrompt.section({ name: 'tdai:user-l3', order: SECTION_ORDERS.userL3, text: emptyText })
  ctx.systemPrompt.section({ name: 'tdai:user-l2', order: SECTION_ORDERS.userL2, text: emptyText })
  ctx.systemPrompt.section({ name: 'tdai:knowledge-tools', order: SECTION_ORDERS.knowledgeTools, text: emptyText })

  // ── 运行时状态：走 context 通道（user 角色消息），不进 system ────────────────
  //
  // `ctx.systemPrompt.context` 只在宿主确实提供该接口时存在；老版本/裁剪过的宿主
  // 没有它，此时静默跳过——状态快照是锦上添花，不该让插件挂载失败。
  if (typeof ctx.systemPrompt.context === 'function') {
    ctx.systemPrompt.context({
      name: 'tdai:state',
      order: SECTION_ORDERS.stateContext,
      text: (context) => {
        const session = context?.agent?.session
        // 会话级读侧判定：默认身份可能不完整，但当前工作区的覆盖规则把它补全了。
        const readOn = runtime.readEnabledFor?.(session) ?? runtime.readEnabled()
        if (!readOn) return ''
        const sessionId = session?.id
        if (!sessionId) return ''
        // 状态快照描述的是"记忆装载情况"，属记忆面：子会话 / Bot 会话默认不注入
        // （能力面见 lib/subagent.mjs，Bot 会话的 lean 策略见 lib/dsbot.mjs）。
        //
        // 策略优先走 runtime.readPolicyFor（index.mjs 已换成 DsbotIndex.sessionPolicy）；
        // 老测试夹具没有这个钩子时退回纯子会话策略，行为不变。
        const cfg = runtime.configFor?.(session) ?? runtime.config
        const policy = runtime.readPolicyFor?.(session) ?? subagentReadPolicy(cfg, session)
        if (!policy.memory) return ''
        // 只读缓存：这一步在热路径上，绝不发请求。
        return renderState(runtime.assets.peek(sessionId), cfg)
      },
    })
  }

  // ── assemble 兜底：await ensure 后整体覆盖动态 section text ─────────────────
  ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const result = await next()
    const session = context?.agent?.session
    const sessionId = session?.id
    // 会话级读侧判定 + 会话级有效配置（工作区覆盖会换 team/agent）。
    const cfg = runtime.configFor?.(session) ?? runtime.config
    const readOn = runtime.readEnabledFor?.(session) ?? runtime.readEnabled()
    if (!readOn || !cfg.injectionEnabled) return result
    if (!sessionId || !result || !Array.isArray(result.sections)) return result

    // 先让 ds-bot 索引到位再算策略：Bot / 房间 / 群成员隐藏会话的判定依赖 state.json，
    // 而索引是 apply 时异步预热的，首个会话可能赶在它前面（refresh 自带 5 秒 mtime
    // 缓存，幂等，只做本地 stat/读）。老测试夹具没有 dsbotReady 时直接跳过。
    try { await runtime.dsbotReady?.() } catch {}
    // 单一策略计算点：普通会话返回 subagentReadPolicy 的超集，四个能力面取值不变；
    // Bot 会话 lean（见 lib/dsbot.mjs）。保留原函数的兜底路径给老夹具。
    const policy = runtime.readPolicyFor?.(session) ?? subagentReadPolicy(cfg, session)

    // 这个会话一个段都用不上（例如子会话 + 知识总开关关）：**直接不改写 section**。
    //
    // 五个 system section 注册时的同步 text 本来就是空占位（内容只在这里覆盖），所以
    // "不改写"= 段文本保持为空 = DSH 的 renderPrompt 会把空段整个丢掉 → 连标签都
    // 不会出现。顺带这里也跳过了 `assets.ensure()`：不为一份用不到的资产打 HTTP
    // （并发扇出时这是 N 份）。
    // 角色 / 规则住在 session-context 段里，所以身份面只需要看 sessionContextEnabled：
    // 该段关掉时 `[Your Role]` / `[Your Rules]` 与 persona 槽的指引句一起消失。
    // 云端 skill 召回**不在这里**：它每轮直接查 core，不依赖会话资产（见 lib/recall.mjs）。
    const wantsAny = (policy.identity && cfg.sessionContextEnabled)
      || (policy.memory && (cfg.profileMemoryEnabled || cfg.recallEnabled))
      || (policy.knowledge && cfg.knowledgeEnabled)
    if (!wantsAny) {
      // 只剩 skills 面（Bot lean + 知识总开关关）时，总纲仍有「skills 一行 + 工具说明」。
      // 总纲不依赖资产（§8），所以用空壳资产渲染、不为它走 assets.ensure；其余段在这个
      // 组合下本来就渲染为空，空段会被 DSH 整段丢掉。
      const renderers = buildRenderers({ profiles: [], knowledge: [] }, cfg, policy)
      if (!renderers['tdai:preamble']) return result
      return applyRenderers(result, renderers)
    }

    // 首轮缓存未就绪时，此处才真正 await 资产加载（发 model 请求之前完成）。
    // 等待被 assets 的总预算与失败冷却封顶：详见文件头与本文件 assemble 注释。
    // 只加载该会话的能力面（子会话默认只有知识面，见 assets.mjs）。
    try { await runtime.assets.ensure(sessionId, policy, cfg) } catch {}

    // 资产拉取失败时**不能直接 return result**：总纲只按能力面裁剪、不依赖资产
    // （§8：资产拉取失败时总纲不受影响），身份块 / L3 / L2 / 知识块则随资产降级为空。
    // 用一个空壳资产继续渲染，让不依赖资产的块照常输出，依赖资产的降级为空。
    const asset = runtime.assets.peek(sessionId) ?? { identity: {}, profiles: [], knowledge: [] }

    // 把团队知识挂成运行时 skill（正文变了就热更新；宿主没有 skills 服务时自动跳过）
    ensureKnowledgeSkill(session, asset, policy)

    return applyRenderers(result, buildRenderers(asset, cfg, policy))
  }, { prepend: true })
}
