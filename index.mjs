/**
 * dsh-tdai-memory-plugin — DSH 进程内的 TencentDB Agent Memory 插件。
 *
 * 读侧（enabled 总开关）：
 *   - system prompt 注入：<tdai_agent_session_context>（身份 + [Your Role] / [Your Rules]）、
 *     <tdai_user_L3_core_memory>（当前用户的长期档案）；L2 场景索引随每轮召回消息注入
 *     <tdai_knowledge_tools>，以及无标签的开篇总纲（按能力面裁剪）
 *   - L1 自动召回：agent/pre-step 按本轮用户输入做单 agent top-K 检索
 *   - 只读工具（10 个）：tdai_memory_search / tdai_conversation_search / tdai_skill_search /
 *     tdai_read_scene / tdai_skill_view / tdai_memory_query / tdai_conversation_query / tdai_scenario_ls
 *     + 知识工具 tdai_knowledge_tools / tdai_knowledge_call
 *   - slash 命令：/tdai-sync /tdai-status /tdai-archive /tdai-help
 *
 * 写侧（captureEnabled，独立开关）：
 *   - 每轮结束旁路回流 /v3/conversation/add（L0）+ /v3/skill/conversation/add（Skill 归档）
 *
 * 写侧（taskWriteEnabled，独立开关，**默认关**）：
 *   - 对话内待办写入 TDAI task（4 个工具）：tdai_task_add / tdai_task_list /
 *     tdai_task_update / tdai_task_delete；走 meta 面，另需 userKey。
 *     只在用户明确说"记一下"时写，失败原样回给模型（不 fail-open）。
 *     口径与设计见 docs/task-capture-design.zh-CN.md。
 *
 * 子 agent 会话（DSH 派出去的子会话，session.header.origin === 'subagent'）默认
 * **只保留知识库与工具**：不注入身份（`tdai:session-context`）与记忆（`tdai:user-l3`
 * / `tdai:user-l2` / L1 召回 / `tdai:state` 快照）、不预热这些资产、不回流；但知识资产、`tdai:knowledge-tools`
 * 路由、`tdai-team-knowledge` skill 与全部 10 个只读工具照常可用。`subagentInjectionEnabled=true`
 * 恢复"全量继承"（连身份与记忆一起给子会话）。能力面定义见 lib/subagent.mjs。
 *
 * 身份与开关来源（优先级高→低）：
 *   1. Web 设置面板（「设置 → TDAI Memory」页）
 *   2. 组合层（本插件 cordis.patch.yml，值来自 TDAI_MEMORY_* env）
 *   3. schema 默认值（`export const Config`）
 *
 * ── DSH 0.1.7-rc.1 的配置模型 ────────────────────────────────────────────────
 *
 * 插件**导出 `Config`**（schemastery schema），由宿主 settings 服务负责表单、校验、
 * 层叠与写盘。写入后分两种：
 *   - **非 volatile** 字段变化 → Loader 带着新 config **重新 apply** 本插件（`applies: 'live'`）；
 *   - **volatile** 字段（= 面板上的字段）变化 → 只原地更新 `{ get() }` 访问器，**不重新 apply**，
 *     插件靠 `config.mjs` 的 `liveValue()` 与下面的 `live()` 惰性重建派生对象。
 * 两种情况下"当前生效配置"都从 `live()` 取，不再有"自己 merge 设置 + rebuild"的逻辑。
 * 详见 lib/settings.mjs 顶部。
 *
 * 所有远端调用 fail-open，不阻断 DSH。
 */
import { resolveConfig, identityComplete, baseIdentity, identityForWorkspace, str } from './config.mjs'
import { GatewayClient } from './client.mjs'
import { SessionAssets } from './lib/assets.mjs'
import { registerSections } from './lib/sections.mjs'
import { wireRecall } from './lib/recall.mjs'
import { createRecallRoi, wireRecallRoi } from './lib/recall-roi.mjs'
import { wireCapture } from './lib/capture.mjs'
import { registerTools, registerKnowledgeTools, registerTaskTools } from './lib/tools.mjs'
import { registerCommands } from './lib/commands.mjs'
import { buildSettingsSchema, applySettings, identitySourceOf, SETTINGS_NAMESPACE } from './lib/settings.mjs'
import { isSubagentSession } from './lib/subagent.mjs'
import { DsbotIndex, resolveDshHome } from './lib/dsbot.mjs'
import { DsbotLedger } from './lib/dsbot-ledger.mjs'

export const name = 'dsh-tdai-memory-plugin'
export const inject = ['tools', 'systemPrompt', 'sessions']

/**
 * 插件 Config：settings 服务据此校验 entry config 并生成表单。
 *
 * 命名空间 key 是 profile patch 的 entry id（`tdai-memory`，见 cordis.patch.yml），
 * 不是这里声明的任何字符串 —— `SETTINGS_NAMESPACE` 只用于在 describe() 里定位本 entry。
 */
export const Config = buildSettingsSchema()

export function apply(ctx, config = {}) {
  const log = (message) => {
    try { ctx.logger?.warn?.(`[tdai-memory] ${message}`) } catch {}
  }

  /**
   * 实时配置 + 派生对象的惰性重建。
   *
   * `config` 是**混合形态**：volatile 字段是 `{ get() }` 访问器（设置面板写入时由 loader 原地
   * 更新，**不会重新 apply 插件**），非 volatile 字段是部署期普通值。所以：
   *   - 每次都重新 `resolveConfig()` → 面板改完立刻生效（见 config.mjs 的 liveValue）；
   *   - `client` / `assets` 构造时抓的是**快照**，因此按配置签名比对，变了就整体重建
   *     （顺带丢弃会话资产缓存 —— 资产内容本身就依赖 sessionContextEnabled / knowledgeEnabled 这些开关，
   *     改动后本来就该失效）。
   */
  let built
  const live = () => {
    const cfg = resolveConfig(config)
    const sig = JSON.stringify(cfg)
    if (!built || built.sig !== sig) {
      const client = buildClient(cfg, log)
      built = { sig, cfg, client, assets: new SessionAssets(client, cfg, log) }
    }
    return built
  }

  /**
   * ds-bot 索引层（`DsbotLedger` + `DsbotIndex`），按「DSH_HOME + 台账路径」惰性重建。
   *
   * 为什么不跟着上面 `built` 的配置签名整体重建：索引层的构造只取决于磁盘位置
   *（读哪份 `state.json`、台账落哪），识别总闸 / skill 注入 / 回写这些 volatile 开关
   * 都是**读时判定**（每次调用都把当前 cfg 传进 `sessionPolicy()` /
   * `writebackAllowedFor()`，见 lib/dsbot.mjs）。反过来，若跟着任意开关重建，就会为一次
   * 无关的面板改动 new 一份台账，把还没落盘的群聊 pending / 断点丢掉 —— 那是写侧状态，
   * 不该被读侧开关影响。
   *
   * 首次构建即异步预热（`load()` → `refresh()`），**不 await**：插件加载不能被一次
   * 磁盘读阻塞。预热完成前 `lookup()` 返回 ordinary（fail-open），普通会话不受影响；
   * Bot 会话的首个 `assemble` / `pre-step` 会经 `dsbotReady()` 等它一次。
   */
  let dsbotLayer
  const layerFor = (cfg) => {
    const dshHome = resolveDshHome(process.env.DSH_HOME)
    const key = `${dshHome}\u0000${cfg.dsbotLedgerPath ?? ''}`
    if (!dsbotLayer || dsbotLayer.key !== key) {
      const ledger = new DsbotLedger({ path: cfg.dsbotLedgerPath, dshHome, log })
      const dsbot = new DsbotIndex({ dshHome, ledger, log })
      dsbotLayer = { key, ledger, dsbot }
      // 先读台账、再刷索引：`DsbotIndex` 构造时会从台账恢复上一次成功的索引，
      // 供 `state.json` 读不到时兜底（stale）。两步内部都已 fail-open，这里再兜一层，
      // 避免异步链上的拒绝变成 unhandledRejection。
      void Promise.resolve()
        .then(() => ledger.load())
        .then(() => dsbot.refresh())
        .catch((error) => log(`[dsbot] 索引初始化失败：${error?.message ?? error}`))
    }
    return dsbotLayer
  }

  /** settings 服务句柄（宿主没有该服务时恒为 undefined）。仅用于读用户层判断身份来源。 */
  let settings
  applySettings(ctx, log, (handle) => { settings = handle })

  /**
   * 取带 `header` 的完整会话。工具执行上下文有时只给 `{ id }`（lib/tools.mjs 的
   * `identityFor({ id })`），这里补一次 store 查找，保证能读到 `header.cwd`。
   *
   * `ctx.sessions` 是顶层 `inject` 声明的服务，正常都在；查找失败按"没有 cwd"处理，
   * 回落默认身份 —— 这是 fail-open，不会因为一次会话查询失败把读侧打挂。
   */
  const sessionWithHeader = (session) => {
    if (session?.header) return session
    // 裸会话可能只有 `sessionId`（老宿主/内部调用），与 tools 的 `sessionIdOf()` 同口径。
    const sessionId = str(session?.id) ?? str(session?.sessionId)
    if (!sessionId) return undefined
    try { return ctx.sessions.get(sessionId) } catch { return undefined }
  }

  /**
   * 会话级有效配置 = 默认配置 + 命中的工作区覆盖。
   *
   * 每次调用都重新解析：面板改完立刻生效（volatile 字段不会重新 apply 插件），
   * 且同一个进程里不同工作区的会话互不污染。
   */
  const effectiveFor = (session) => {
    const cfg = live().cfg
    const cwd = sessionWithHeader(session)?.header?.cwd
    return identityForWorkspace(cfg, cwd)
  }

  const runtime = {
    get client() { return live().client },
    get assets() { return live().assets },
    get config() { return live().cfg },
    log,
    readEnabled() { const cfg = live().cfg; return cfg.enabled && identityComplete(cfg) },
    /**
     * 会话级读侧开关：全局总开关 AND **该会话的有效身份**齐全。
     *
     * 为什么不能复用 `readEnabled()`：默认 team / agent 可能留空，而某个工作区
     * 的覆盖规则把它们补全了；那种会话的读侧应当可用。反之，某个工作区规则把
     * 身份覆盖成空（不会——空字段回落默认）也不会误开。
     */
    readEnabledFor(session) {
      const cfg = effectiveFor(session).cfg
      return cfg.enabled && identityComplete(cfg)
    },
    /** 当前会话的有效配置（默认 + 工作区覆盖）。读侧各模块都该用它，而不是 `runtime.config`。 */
    configFor(session) { return effectiveFor(session).cfg },
    /** 当前会话命中的工作区规则；未命中时 undefined（/tdai-status 与面板状态用）。 */
    workspaceBindingFor(session) { return effectiveFor(session).rule },
    /** 当前会话的 cwd（面板/状态展示用；不是判定来源）。 */
    workspacePathFor(session) { return sessionWithHeader(session)?.header?.cwd ?? '' },
    /**
     * 有没有配 user key（meta 面鉴权）。
     *
     * 为什么单独暴露：`identityComplete` 只覆盖四元组，user key 是**另一个维度**——
     * 缺它时读侧（召回 / 注入）照常工作，只有 meta 面（agent/task 详情、知识资源、
     * task 写入）会 401。写侧工具必须先判它，否则模型会拿到一句"HTTP 401"去猜。
     */
    hasUserKey() { return Boolean(str(live().cfg.userKey)) },
    /** 待办写入开关（独立写侧；不在 readEnabled 之下）。 */
    taskWriteEnabled() { return Boolean(live().cfg.taskWriteEnabled) },
    /**
     * 该会话的读侧能力面（身份 / 记忆 / 云端 skill 召回 / 知识）。
     *
     * 单一计算点是 `DsbotIndex.sessionPolicy()`（lib/dsbot.mjs）：
     *   - 普通会话：返回 `subagentReadPolicy()` 的超集（多 bot/kind/botId/roomId/sessionId/
     *     skillInject/writeback 几个只读字段），四个能力面的取值与原逻辑逐项相同；
     *   - Bot / 房间 / 群成员隐藏会话：lean（identity=false、memory=false），
     *     skills 受 `botSkillInjectEnabled` 约束、knowledge 恒 true。
     * 调用方**只读四个面**（以及 Bot 分支的 `skillInject`），不要在这里另做 AND。
     */
    readPolicyFor(session) {
      const cfg = live().cfg
      return layerFor(cfg).dsbot.sessionPolicy(cfg, session)
    },
    /**
     * ds-bot 索引（只读 `state.json`；四态判定、room log、主持 Bot 模型都从这里取）。
     *
     * ⚠️ 每次调用都取当前层：调用点不要把这个对象缓存进长生命周期结构（配置里改
     * DSH_HOME / 台账路径时会整体重建）。读侧只用它算策略；写侧另有台账。
     */
    get dsbot() { return layerFor(live().cfg).dsbot },
    /** ds-bot 台账（写侧断点 / pending / 幂等位；读侧不依赖它，见文件头）。 */
    get ledger() { return layerFor(live().cfg).ledger },
    /**
     * 宿主的 llm 服务（群聊前文蒸馏用主持 Bot 的模型）。
     *
     * 为什么是 `ctx.get` + try/catch 而不是写进 `inject`：llm 是**可选**服务，
     * 宿主没挂 llm 插件时本插件也必须能加载（写侧按"没有 llm"降级为只写人话）。
     * cordis 的 ctx 是 Proxy，读一个没声明的服务名**取值动作本身就会抛**，
     * 所以这里必须兜住；取不到 = undefined，不向上抛。
     */
    llm() {
      try { return ctx.get('llm') } catch { return undefined }
    },
    /**
     * 确保 ds-bot 索引已经尝试刷新过（`agent/pre-step` / `system-prompt/assemble`
     * 在算策略前 await 一次）。
     *
     * 幂等：`refresh()` 自带 5 秒 mtime 缓存，只做本地 stat/读，不碰网络。
     * 判定为什么必须等它：索引是 apply 时异步预热的，Bot 会话的首个回合很容易
     * 赶在它前面 —— 那一刻会话会被当成 ordinary，白注入身份与画像。
     */
    dsbotReady() { return layerFor(live().cfg).dsbot.refresh() },
    /**
     * `/tdai-status` 的 `dsbot=` 行数据。
     *
     * `skillInject` / `writeback` 是**有效值**（已在 `sessionPolicy()` 里与全局
     * enabled / skillsEnabled / captureEnabled 做过 AND），不是配置值：用户问的
     * 往往是"开关明明开着，为什么没注入 / 还在写"，打印配置值只会误导。
     */
    dsbotStatus(session) {
      const cfg = live().cfg
      const layer = layerFor(cfg)
      const policy = layer.dsbot.sessionPolicy(cfg, session)
      return {
        kind: policy.kind,
        bot: policy.bot,
        skillInject: policy.skillInject,
        writeback: policy.writeback,
        botId: policy.botId,
        roomId: policy.roomId,
        ledgerPath: layer.ledger.path,
        index: layer.dsbot.status(),
      }
    },
    /** 这个会话是不是 DSH 派出去的子 agent 会话（/tdai-status 用它解释"为什么没注入"）。 */
    isSubagent(session) { return isSubagentSession(session) },
    identityFor(session) {
      // 与 lib/tools.mjs 的 `sessionIdOf()` 保持同口径：老宿主/内部调用给的裸会话
      // 可能只有 `sessionId` 而没有 `id`，只认 `id` 会让这些会话拿不到身份。
      const sessionId = str(session?.id) ?? str(session?.sessionId)
      const cfg = effectiveFor(session).cfg
      if (!identityComplete(cfg) || !sessionId) return undefined
      return { ...baseIdentity(cfg), session_id: sessionId }
    },
    /**
     * 身份来自哪一层：工作区覆盖 > 设置面板 > 组合层（env 派生的 patch config）。
     *
     * 为什么需要它：绕开 proxy 之后（docs/prompt-injection-redesign.md §6.1 决定 A），
     * 默认身份完全来自本地配置；再加上工作区覆盖后，"当前会话到底用了哪个 agent"
     * 必须一眼可见，否则改了面板没生效时会误判成插件坏了。
     *
     * 判定方式（0.1.7-rc.1）：读 `settings.describe()` 里本 entry 的**用户层**——
     * 身份键出现在用户层才算面板改过。老实现比较"当前值 vs env 值"，用户把某个字段
     * 改回与 env 相同的值时会被误判成 env。
     */
    identitySource() {
      try {
        const descriptors = settings?.describe?.()
        if (descriptors) return identitySourceOf(descriptors, SETTINGS_NAMESPACE)
      } catch (error) {
        log(`settings.describe failed: ${error.message}`)
      }
      // 宿主没有 settings 服务（或 describe 不可用）：只剩组合层一条来源。
      return 'env'
    },
    /** 会话级身份来源：命中工作区规则时是 'workspace'，否则沿用默认身份的来源。 */
    identitySourceFor(session) {
      return effectiveFor(session).rule ? 'workspace' : runtime.identitySource()
    },
    /** 该会话有效身份缺哪些字段（用于日志点名与 /tdai-status）。 */
    missingIdentityFields(session) {
      const cfg = effectiveFor(session).cfg
      return [
        ['TDAI_MEMORY_INSTANCE_ID', cfg.serviceId],
        ['TDAI_MEMORY_TEAM_ID', cfg.teamId],
        ['TDAI_MEMORY_AGENT_ID', cfg.agentId],
        ['TDAI_MEMORY_USER_ID', cfg.userId],
      ].filter(([, v]) => !str(v)).map(([name]) => name)
    },
  }

  /**
   * 召回 ROI 自审计（读侧旁路，默认开）。
   *
   * 必须在 `wireRecall` **之前**建好：`lib/recall.mjs` 注入完召回块就调
   * `runtime.roi.noteInjection()` 记账。审计自身 fail-open —— 没有 tokenMeter
   * 就退化成固定启发式，没有 client-connection 就不挂路由，写盘失败只告警。
   */
  const roi = createRecallRoi(runtime)
  runtime.roi = roi

  wireCapture(ctx, runtime)
  registerSections(ctx, runtime)
  wireRecall(ctx, runtime)
  wireRecallRoi(ctx, runtime)
  registerTools(ctx, runtime)
  registerKnowledgeTools(ctx, runtime)
  registerTaskTools(ctx, runtime)
  // commands 服务可选（缺省时优雅降级，不影响其它能力）；用注入后的 ctx 而非外层 ctx
  ctx.inject(['commands'], (commandsCtx) => registerCommands(commandsCtx, runtime))

  // 会话建立后的资产预热。
  //
  // 0.1.7-rc.1 里 `agent/session-start` **已不存在**（全源码 grep 为 0），事件改为
  // `agent/created`（serial，payload `{ agent, source, signal? }`）。旧监听是静默死代码。
  ctx.on('agent/created', async (payload) => {
    const session = payload?.agent?.session
    const sessionId = session?.id
    if (!sessionId || !runtime.readEnabledFor(session)) return
    // 策略依赖 ds-bot 索引（Bot / 房间会话只预热知识面）。索引是 apply 时异步预热的，
    // 首个会话很可能赶在它前面 —— 先等一次，否则 Bot 会话会白拉一整包画像资产。
    // refresh 自带 mtime 缓存，命中时只是一个同步返回。
    try { await runtime.dsbotReady() } catch {}
    // 只预热它真会用到的那几面：子会话默认只有知识面；Bot 会话只有 skill 面
    // （云端 skill 不占资产）与知识面，都不该为一份用不到的画像打网关。
    // 能力面定义见 lib/subagent.mjs 与 lib/dsbot.mjs。
    //
    // 云端 skill 召回**不在预热范围内**：它每轮直接查 core，不依赖会话资产（2026-10 改版）。
    //
    // ⚠️ cfg 必须是**该会话的有效配置**（含工作区覆盖）：预热时用的 agent 若与
    // 后续 assemble / 召回用的不一致，资产会按错的 agent 拉一遍，命中缓存后
    // 整场会话都在用别的 agent 的画像。
    const cfg = runtime.configFor(session)
    const policy = runtime.readPolicyFor(session)
    const needsAssets = (policy.identity && cfg.injectionEnabled && cfg.sessionContextEnabled)
      || (policy.memory && ((cfg.injectionEnabled && cfg.profileMemoryEnabled) || cfg.recallEnabled))
      || (policy.knowledge && cfg.knowledgeEnabled)
    if (!needsAssets) return
    // 后台预热，不 await：会话刚建立时把整包资产拉起来，
    // 让第一次 pre-step / assemble 尽量命中缓存（加载本身有总预算与失败冷却）。
    live().assets.warm(sessionId, policy, cfg)
  })
  ctx.on('session/disposed', (session) => {
    live().assets.dispose(session?.id)
  })

  if (!runtime.readEnabled()) {
    if (identityComplete(live().cfg)) {
      log('disabled (TDAI_MEMORY_ENABLED=false 或设置面板已关闭); capture-only')
    } else {
      const missing = runtime.missingIdentityFields()
      const ws = live().cfg
      const overrideNote = ws.workspaceAgentsEnabled && ws.workspaceAgents.length > 0
        ? `已启用工作区覆盖（${ws.workspaceAgents.length} 条规则）：命中规则且补全缺失字段的会话仍可用读侧。`
        : ''
      log(`default identity incomplete — 缺 ${missing.join(', ')}；未命中工作区覆盖的会话读侧（召回 / 注入 / 工具）停用，写侧不受影响。`
        + overrideNote
        + '配置来源：TDAI_MEMORY_* 环境变量，或 Web「设置 → TDAI Memory」页。')
    }
  }
  const boot = live().cfg
  // ds-bot 索引预热：首次 apply 就把台账读起来、`state.json` 刷一次（**不 await**，
  // 别阻塞插件加载）。构造时即触发 load → refresh，见上面的 layerFor()。
  layerFor(boot)
  log(`enabled: endpoint=${boot.endpoint} instance=${boot.serviceId} team=${boot.teamId} agent=${boot.agentId}`
    + ` workspaceAgents=${boot.workspaceAgentsEnabled ? `${boot.workspaceAgents.length} 条` : 'off'}`
    + ` recall=${boot.recallEnabled} inject=${boot.injectionEnabled} capture=${boot.captureEnabled}`
    + ` taskWrite=${boot.taskWriteEnabled} roi=${boot.recallRoiEnabled}`)
}

function buildClient(cfg, log) {
  const apiKey = process.env[cfg.apiKeyEnv] || ''
  return new GatewayClient({
    endpoint: cfg.endpoint,
    apiKey,
    serviceId: cfg.serviceId,
    userKey: cfg.userKey,
    timeoutMs: cfg.timeoutMs,
  }, log)
}
