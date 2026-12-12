/**
 * 设置接入（DSH 0.1.7-rc.1 模型）。
 *
 * ── 为什么这里只剩「schema + 页面策略」两件事 ────────────────────────────────
 *
 * 0.1.2-rc.1 的模型是插件**运行时注册**一个设置命名空间：
 *
 *   settings.register(NS, schema, { base, applies: 'live' }) → scope.get()/watch()
 *
 * 0.1.7-rc.1 把这个 API 整个删掉了：live `settings` 服务只剩
 * `configure / prepareDocument / describe / update / replace / mutate`。新模型是
 * **声明式**的（见 @deepseek-ai/dsh-settings 的 JSDoc 与 dsh-agent-default-model 的写法）：
 *
 *   1. 插件导出 `Config`（schemastery schema）——settings 服务把它投影成表单；
 *      命名空间 key 就是 profile patch 的 **entry id**（本插件约定 `tdai-memory`）。
 *   2. 配置读写由宿主完成（`describe/update/mutate`）：
 *      **非 volatile** 字段变化 → Loader 带着新 config **重新 apply**（`applies: 'live'`）；
 *      **volatile** 字段变化 → 只原地更新 `{ get() }` 访问器（`_commitVolatile`），**不重新 apply**。
 *      所以插件侧不再需要"自己 merge + rebuild"，但仍必须按实时值读配置（见下面第 3 条与
 *      `config.mjs` 的 `liveValue`）。
 *   3. 配置层叠顺序不变：schema 默认 ← 组合层（本插件的 cordis.patch.yml，env 派生）
 *      ← 用户层（profile patch）。`unset` 一个字段 = 回落到组合层，等价于旧模型的
 *      "面板留空 = 回落 env"。
 *   4. 自定义设置页要显式关掉自动生成页：`settings.configure({ auto: false }, fiber)`。
 *
 * ⚠️ **`.volatile()` 是"设置页可见性开关"，不是性能选项**：面板上的每个字段**必须**标
 * `.volatile()`（否则不进表单，见下面 55–76 行的两条硬规则），部署期字段（`apiKeyEnv` 等）
 * **不要**标。代价是 volatile 变更不会重新 apply 插件，所以插件侧必须按"实时值"读配置。
 */
import z from '@deepseek-ai/schemastery'

/** 设置命名空间 = profile patch 的 entry id（必须与 cordis.patch.yml 的 `id` 一致）。 */
export const SETTINGS_NAMESPACE = 'tdai-memory'

/**
 * 布尔字段：**必须接受字符串**。
 *
 * 组合层（cordis.patch.yml）的值来自 `!!js process.env.X`，env 里只能是字符串
 * （`"false"`）；用户层来自设置面板，是真正的 JSON 布尔。裸 `z.boolean()` 遇到 `"false"`
 * 会直接抛 `expected boolean but got false`，**整个 entry 加载失败** —— 这是升级后
 * 最容易踩的坑（已实测）。归一化仍由 config.mjs 的 `boolOpt` 负责（它对布尔/字符串/数字
 * 都成立），schema 只做"值的形状"这一层。
 *
 * 为什么不用 `z.transform(...)`：schemastery 的 `toJSON()` 会把 transform 的**回调源码**
 * 序列化进 schema 包络，客户端 rehydrate 时重新求值；回调里只要引用外部常量（如 FALSEY）
 * 就会在浏览器侧抛 `FALSEY is not defined`（已实测）。union 没有这个问题。
 */
const boolField = (dflt) => z.union([z.boolean(), z.string()]).default(dflt)

/**
 * 数字字段：同理接受字符串（env 的 `"8"`），越界/非数字由 config.mjs 的 `numOpt`
 * /`numOptZero` 回落默认值；面板写入的是真数字，`z.natural().min().max()` 约束仍然生效。
 */
const numField = (min, max, dflt) => z.union([z.natural().min(min).max(max), z.string()]).default(dflt)

/**
 * ── `.volatile()` 是**设置页可见性开关**，不是性能选项 ──────────────────────
 *
 * 0.1.7-rc.1 的 settings 服务用 `volatileForm(schema)` 给每个 entry 算一份"表单"：
 * 对象节点只保留**标了 volatile 的子字段**，一个都没有就返回 `undefined`，
 * 而 `describe()` 对 `undefined` 的 entry 直接 `return []`（`dsh-settings/lib/index.js:426`）。
 *
 * 于是有两条硬规则（2026-09-25 实测踩过第二条）：
 *   1. **面板上的每个字段都必须 volatile**，否则用户在面板里看不到它（`projectForm` 也只投影
 *      volatile 字段）；
 *   2. **整个 entry 至少要有一个 volatile 字段**，否则命名空间根本不出现在 `describe()` 里 ——
 *      客户端 `configForms.get(ns)` 恒为 `unavailable`，卡片渲染"设置当前不可用"。
 *
 * vol 与"用户可编辑"是同一件事：**部署期配置（patch / env 专属）保持非 volatile**，
 * 既不出现在表单里，也不受面板写入影响（例如 `apiKeyEnv` 是"环境变量名"而不是凭据）。
 *
 * ⚠️ 代价：volatile 字段变更时 cordis **不会重新 apply 插件**，只原地更新 `{ get() }` 访问器
 * （loader `_commitVolatile`）。所以插件侧必须按"实时值"读配置（`config.mjs` 的 `liveValue`
 * + `index.mjs` 里的 lazy rebuild），不能再把配置快照进 client/assets 就不管了。
 */
const volBool = (dflt) => boolField(dflt).volatile()
const volNum = (min, max, dflt) => numField(min, max, dflt).volatile()
/** 小数阈值（如 0.1）：union 的 string 分支同 numField 的理由（patch 里可能给空串）。 */
const numRatio = (dflt) => z.union([z.number().min(0).max(1), z.string()]).default(dflt)
const volStr = (dflt = '') => z.string().default(dflt).volatile()

/**
 * 插件 Config。与 client.card.tsx 的字段一一对应（除 PATCH_ONLY_KEYS）。
 *
 * 为什么要显式声明 `apiKeyEnv`：schemastery 的 object 会**保留**未知键，但把它写进
 * schema 才能被 `describe()` 看到、也避免以后换校验实现时被静默剥掉 —— 丢掉它的后果是
 * `process.env[cfg.apiKeyEnv]` 变成 `process.env[undefined]`，凭据静默失效。
 *
 * `userKey` 用 `.role('secret')`：跨 wire 时宿主会把它从 value 里删掉，只留
 * `secrets[{ path, set }]` 侧信道（见 dsh-settings 的 redact 模块）。设置面板因此
 * 只能"写入/清空"，永远拿不到明文。
 */
export function buildSettingsSchema() {
  return z.object({
    // ── 面板可见（volatile）：与 client.card.tsx 的 CARD_FIELDS 一一对应 ──────
    enabled: volBool(true),
    captureEnabled: volBool(true),
    taskWriteEnabled: volBool(false),
    recallEnabled: volBool(true),
    /**
     * 召回 ROI 自审计（2026-12-12）：把「召回被引用了没有 / 吃了多少 token」
     * 记到本机 `<DSH_HOME>/storages/tdai-memory-plugin/recall-roi.json`，并在
     * 每轮末尾给出图标与设置页面板。
     *
     * 关掉 = 不采集、不落盘、不出图标（召回行为本身完全不变：这个开关不参与
     * 任何注入判定，只决定记不记账）。
     */
    recallRoiEnabled: volBool(true),
    injectionEnabled: volBool(true),
    sessionContextEnabled: volBool(true),
    agentPromptKeepBase: volBool(false),
    profileMemoryEnabled: volBool(true),
    skillsEnabled: volBool(true),
    knowledgeEnabled: volBool(false),
    subagentInjectionEnabled: volBool(false),
    subagentCaptureEnabled: volBool(false),
    // ── ds-bot 会话（minimal.md §1 / agent 稿 §3.1）：总闸 + 两个子开关 + 群聊蒸馏 ──
    // 身份与记忆对 Bot 会话**恒关**，所以这里只有 skill 注入与回写两个子开关。
    dsbotAwarenessEnabled: volBool(true),
    botSkillInjectEnabled: volBool(true),
    botWritebackEnabled: volBool(false),
    botContextDistillEnabled: volBool(true),
    botContextMessages: volNum(0, 20, 5),
    botContextReuseMemory: volBool(false),
    /** 蒸馏模型覆盖（'' = 主持 Bot 的模型）；见 config.mjs 的同名注释。 */
    botContextModel: volStr(''),
    botContextMaxTokens: volNum(100, 32000, 5000),
    botContextTimeoutMs: volNum(2000, 60000, 15000),
    dsbotLedgerPath: volStr(''),
    endpoint: volStr(''),
    serviceId: volStr(''),
    teamId: volStr(''),
    agentId: volStr(''),
    userId: volStr(''),
    userKey: z.string().role('secret').default('').volatile(),
    /**
     * 多工作区多 agent：总开关 + 规则表。
     *
     * 为什么整个数组标 `.volatile()`（而不是给每个子字段标）：settings 服务的
     * `volatileForm()` 只递归 object 节点，array 节点要么整体可见、要么整体不可见；
     * 面板按"整表替换"提交（`{ op:'set', path:['workspaceAgents'], value:[…] }`），
     * 正好与 `mutate` 的数组语义一致（数组是整体替换，不逐项合并）。
     * 子字段仍保留在 schema 里，由插件自己的 `normalizeWorkspaceAgents()` 做二次归一。
     */
    workspaceAgentsEnabled: volBool(false),
    /**
     * 数组节点整体 volatile（见上）。union 的 string 分支只服务组合层：
     * `cordis.patch.yml` 的 `!!js process.env.X ?? ''` 在 env 未设置时给的是空串，
     * 裸 `z.array()` 遇到 `''` 会让整个 entry 加载失败（与布尔/数字字段同一个坑）。
     * 真正的归一化在 `config.mjs` 的 `normalizeWorkspaceAgents()`：空串 / JSON 字符串 /
     * 数组三种形态都接受，坏值丢弃。
     */
    workspaceAgents: z.union([
      z.array(z.object({
        workspace: z.string().default(''),
        title: z.string().default(''),
        teamId: z.string().default(''),
        agentId: z.string().default(''),
      })),
      z.string(),
    ]).default([]).volatile(),
    knowledgeEndpoint: volStr(''),
    recallLimit: volNum(1, 20, 5),
    /**
     * C7 · 八条手写原则段（<tdai_recall_usage_principles>）。**默认关**，
     * 它本来就是 A/B 的那个变量；开着时原则段不占 4000 字符预算。
     */
    recallPrinciplesEnabled: volBool(false),
    /** 每轮最多注入几条 skill 命中（面板可改；见 config.mjs 的 skillsEnabled 注释）。 */
    skillRecallLimit: volNum(1, 10, 3),
    /** skill 召回分数下限；默认 4（实测分带：噪声 1.9–3.6 / 真相关 4.1–15.4），0 = 关掉闸门。 */
    skillRecallMinScore: volNum(0, 100, 4),
    /**
     * 本轮注入几条 L2 场景（BM25 选出的前 K 条）。
     *
     * 面板可改。注意它只管**注入条数**：候选总是全量拉（`/v3/scenario/ls` 不分页，
     * 先取回再排序，见 lib/l2-recall.mjs），在拉取阶段就砍成 K 会提前丢掉最相关的块。
     */
    l2Limit: volNum(1, 20, 3),

    // ── 仅部署期（非 volatile）：不进设置页，只由 patch / env 管理 ─────────────
    /** 密钥所在的环境变量名（面板里不该让用户填这个）。 */
    apiKeyEnv: z.string().default('TDAI_MEMORY_API_KEY'),
    /** 整块预算（字符）。0 = 不限。超预算时整条跳过，绝不切半句；第一名无条件保留。 */
    l2BlockBudgetChars: numField(0, 100000, 6000),
    /** 相对分差闸门：低于最高分 ×该值的命中丢弃。0 = 不闸。 */
    l2MinRatio: numRatio(0.1),
    timeoutMs: numField(100, 60000, 5000),
    recallTimeoutMs: numField(100, 60000, 3000),
    assetLoadBudgetMs: numField(100, 60000, 5000),
    assetRetryCooldownMs: numField(0, 600000, 15000),
  })
}

/**
 * schema 覆盖的全部字段。
 *
 * 导出给 test/settings-card.test.mjs：面板上出现的每个字段都必须在这里，
 * 否则用户改了面板值也落不进 config（静默失效）。
 */
export const SCHEMA_KEYS = [
  'enabled', 'captureEnabled', 'taskWriteEnabled', 'recallEnabled', 'recallRoiEnabled', 'injectionEnabled',
  'sessionContextEnabled', 'agentPromptKeepBase',
  'profileMemoryEnabled', 'skillsEnabled', 'knowledgeEnabled',
  'subagentInjectionEnabled', 'subagentCaptureEnabled',
  'dsbotAwarenessEnabled', 'botSkillInjectEnabled', 'botWritebackEnabled',
  'botContextDistillEnabled', 'botContextMessages', 'botContextReuseMemory', 'botContextModel', 'botContextMaxTokens', 'botContextTimeoutMs', 'dsbotLedgerPath',
  'endpoint', 'apiKeyEnv', 'serviceId', 'teamId', 'agentId', 'userId', 'userKey',
  'workspaceAgentsEnabled', 'workspaceAgents',
  'knowledgeEndpoint',
  'recallLimit', 'recallPrinciplesEnabled',
  'skillRecallLimit', 'skillRecallMinScore', 'l2Limit', 'l2BlockBudgetChars', 'l2MinRatio', 'timeoutMs',
  'recallTimeoutMs', 'assetLoadBudgetMs', 'assetRetryCooldownMs',
]

/**
 * 设置页**可见**的字段（= schema 里标了 `.volatile()` 的那些）。
 *
 * 数量必须 ≥1，否则整个 entry 不进 `describe()`（见上面的 volatile 说明）；
 * 且必须覆盖 client.card.tsx 面板上的每个字段。导出给测试断言这两条。
 */
export const VOLATILE_KEYS = [
  'enabled', 'captureEnabled', 'taskWriteEnabled', 'recallEnabled', 'recallRoiEnabled', 'injectionEnabled',
  'sessionContextEnabled', 'agentPromptKeepBase',
  'profileMemoryEnabled', 'skillsEnabled', 'knowledgeEnabled',
  'subagentInjectionEnabled', 'subagentCaptureEnabled',
  'dsbotAwarenessEnabled', 'botSkillInjectEnabled', 'botWritebackEnabled',
  'botContextDistillEnabled', 'botContextMessages', 'botContextReuseMemory', 'botContextModel', 'botContextMaxTokens', 'botContextTimeoutMs', 'dsbotLedgerPath',
  'endpoint', 'serviceId', 'teamId', 'agentId', 'userId', 'userKey',
  'workspaceAgentsEnabled', 'workspaceAgents',
  'knowledgeEndpoint', 'recallLimit', 'recallPrinciplesEnabled',
  'skillRecallLimit', 'skillRecallMinScore', 'l2Limit',
]

/**
 * 只由 cordis.patch.yml / env 管理、**不出现在设置面板**的字段（= 非 volatile）。
 *
 * `apiKeyEnv` 是"环境变量名"而不是凭据本身，把它放进面板只会让用户把秘密的值
 * 误填进一个期望变量名的格子；它属于部署期配置。
 */
export const PATCH_ONLY_KEYS = ['apiKeyEnv', 'l2BlockBudgetChars', 'l2MinRatio', 'timeoutMs', 'recallTimeoutMs', 'assetLoadBudgetMs', 'assetRetryCooldownMs']

/** 身份字段：用户层里出现其中任意一个，就说明身份来自设置面板而不是 env。 */
export const IDENTITY_KEYS = ['serviceId', 'teamId', 'agentId', 'userId', 'userKey']

/**
 * 注册设置页面策略。
 *
 * 为什么必须 `ctx.inject(['settings'], …)` 而不是直接读 `ctx.settings`：cordis 的 ctx 是
 * Proxy，读一个没写进 inject 的服务名**取值动作本身就抛**（见 lib/sections.mjs 顶部对
 * `ctx.skills` 的同类说明）。宿主没有 settings 服务时回调永不执行 —— 天然的 fail-open。
 *
 * @param ctx     插件 cordis 上下文（`ctx.fiber` 即本插件实例）
 * @param log     日志
 * @param onReady 拿到 settings 服务时回调（供 identitySource 读用户层）
 */
export function applySettings(ctx, log, onReady) {
  ctx.inject(['settings'], (child) => {
    let service
    try {
      service = child.settings
      onReady?.(service)
    } catch (error) {
      log(`settings handle unavailable: ${error.message}`)
    }
    try {
      // auto:false —— 本插件自带设置页（client 侧注册到 settings.section），
      // 不要让宿主再生成一个。
      child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
    } catch (error) {
      log(`settings.configure unavailable: ${error.message}`)
    }

    // ── 开机自检：本 entry 到底有没有进 describe() ──────────────────────────────
    //
    // 这是"设置页显示不可用"的唯一根因所在（describe() 跳过没有 volatile 字段的 entry），
    // 而它**只能在宿主日志里看见**——客户端那侧只会表现为一个笼统的 unavailable。
    // 延后一拍再查：本 fiber 此刻可能还没落定（describe() 只收录 state === 2 的 entry），
    // 立刻查会得到假阴性。
    setTimeout(() => {
      try {
        const row = service?.describe?.().find((d) => d.ns === SETTINGS_NAMESPACE)
        if (row) {
          log(`settings: namespace "${SETTINGS_NAMESPACE}" served (autoGenerate=${row.autoGenerate}, revision=${row.revision})`)
        } else {
          log(`settings: namespace "${SETTINGS_NAMESPACE}" NOT served —— 设置页会显示"当前不可用"；`
            + '先检查 Config 里是否还有 volatile 字段（dsh-settings 只收录至少含一个 volatile 字段的 entry）')
        }
      } catch (error) {
        log(`settings self-check failed: ${error.message}`)
      }
    }, 0)
  })
}

/**
 * 身份来自哪一层（纯函数，导出给测试）。
 *
 * `describe()` 的每个描述符带 `user`（原始用户层）：**字段在 user 里存在**才算"面板改过"，
 * 而不是比较值 —— 用户把某字段改回与组合层相同的值时，它仍然是 override。
 * 老实现是"当前值与 env 值不同则算 settings"，在"改回 env 同值"时会误判成 env。
 *
 * @param descriptors settings.describe() 的结果
 * @param ns          本插件的 entry id
 * @returns 'settings' | 'env'
 */
export function identitySourceOf(descriptors, ns = SETTINGS_NAMESPACE) {
  const entry = (Array.isArray(descriptors) ? descriptors : []).find((d) => d?.ns === ns)
  const user = entry?.user
  if (!user || typeof user !== 'object') return 'env'
  return IDENTITY_KEYS.some((key) => key in user) ? 'settings' : 'env'
}
