# 03 · dsh 本地实现拆解：agent loop / 系统提示词 / 压缩 / 状态与记忆

> 取证对象：本机安装 `@deepseek-ai/dsh@0.2.2-rc.5`，根目录 `<全局 npm root>/@deepseek-ai/dsh/`（本机路径已隐去用户名与 node 版本前缀）。
> **路径约定**：下文所有包路径省略前缀 `node_modules/@deepseek-ai/`，写作 `dsh-agent-loop/src/agent.ts:441`；`⟨dsh⟩/docs/...` 指安装目录自带的机制文档。
> **证据分级**：`【码】` 源码直读；`【档】` 文档/注释如此写但未在代码中逐步验证；`【推】` 我的推断；`【外】` 来自 00d 汇总的外部说法（仅作待验证假设）。
> 全程只读：未修改 dsh 安装目录，未修改本仓库任何代码，只新增本文件。

---

## 结论摘要（10 行）

1. **dsh 没有「一份大 system prompt」**：请求由 4 条注入线拼成——sections（按显式 order 排序、可被 shadow/complete 替换）、runtime context（user 角色快照，变化才追加）、canonical tool schemas（按名字典序）、以及 `agent/pre-step` 阶段以 user 消息身份追加的动态块（AGENTS.md / 时间 / skill 目录 / 记忆类插件）。【码】
2. **系统提示词是 surface node 0 的一条 `system/message`，不是请求字段**；DeepSeek 路由把它序列化到顶层 `system`（`dsh-llm-deepseek/src/serialize.ts:151-157`），所以它变更时（mode 切换/preset 换 persona/model 插值）会就地替换 node 0 → **整段前缀缓存失效**。【码】
3. **loop 是两层循环**：`kick()` 里 `while (await this.turn()) {}`（`:274-287`），`turn()` 里 `while(true)` 逐 step（`:350-407`）；一个 step = 一次模型调用 + 一批工具执行。【码】
4. **终止条件不是 1 条而是 7 类**：`completed` / `max-tokens` / `blocked`（pre-step reject）/ `aborted` / `error` / 数据驱动 `concludesTurn` / 空消息步，另有 `agent/turn-stopping` serial 钩子可「反悔」（steer 续命）。外部「只有 `toolCalls.length===0`」的说法只覆盖其中一条。【码】
5. **压缩有 4 套互不相同的机制**，常被混谈：spill（工具结果 → 文件，默认 `maxInlineTokens: 12500`）、tool-result pruner（`thresholdChars: 8192` 字符，留头 4096 + 标记 + 尾 1024）、conversation compaction（`thresholdRatio: 0.8` / `retainRatio: 0.16` / `headroomTokens: 65536`）、image offload。【码】
6. **阈值真式**：`thresholdTokens = floor(min(contextWindow × 0.8, contextWindow − maxTokens − 65536))`；128K 窗口 + 8K 输出上限时实际触发点 ≈ **42%**，不是 80%。`8192` 是**字符（Unicode code point）**不是 token；`16%` 的分母是 `contextWindow − maxTokens`，不是窗口。【码 `dsh-compaction-basic/src/config.ts:20,23,75,172,181,191-197`】
7. **压什么不压什么**有硬边界：system node 0 永不进 range；tool-call/result 配对不拆；尾部按 token 预算从最新往回累加保 verbatim；`context-overflow` 触发时保留尾部预算被显式传 `0`。【码 `region.ts:131-155`、`index.ts:302-308`】
8. **压缩是「log 记账锁 + 一次 replace」的两阶段事务**：`compaction/start` → 摘要（复用对话前缀的 KV cache，指令作为最后一条 user 消息）→ `compaction/summary` → `compaction/end`；崩溃留下孤立 `start` 会**阻断该会话后续所有压缩**。【码 `region.ts:210-239`；`⟨dsh⟩/docs/subsystems/compaction.md:19-21`】
9. **状态只有一处真相**：append-only session log（`~/.dsh/sessions/<escaped-cwd>/session-<id>/session.v4.jsonl.zstd` + `session.lock`），message history 由 surface（`surfaceOp` 标记）派生，所有投影（token 计量、inbox、plan mode、时间）都是 log 的折叠函数；恢复=重放 log + 关闭崩溃遗留 turn。【码】
10. **dsh 本身没有「长期记忆」**：跨会话记忆不属于内核，只有 AGENTS.md 文件注入 + goal（持久任务）+ session 历史；「记忆」是插件层能力（外部记忆插件只能通过 section 或 pre-step user 消息接入）。【码，见 §5.5】

---

## 1. 一次用户输入 → 一次模型响应：端到端时序

### 1.1 输入先落到两个队列

`AgentLoop` 由 `dsh-agent-loop` 提供（`index.ts:290-291`，注入 `agents/sessions/llm/tools/systemPrompt/sessionProjections`）。输入入口 4 个，全部落到同一个 durable inbox，但目标队列不同（`agent.ts:171-190`）：

| 方法 | 目标队列 | 是否唤醒 |
|---|---|---|
| `send(msg, target, wakeup)` | 由调用方指定 | 由调用方指定 |
| `followup(input)` | `next-turn` | 唤醒 |
| `steer(input)` | `next-step` | 唤醒 |
| `inject(input)` | `next-step` | 不唤醒 |

`claim()` 的语义决定了两个队列的真实差别（`inbox.ts:108-113`）：**每次 step 都把 `next-step` 全量取走**，而 `next-turn` 每 turn 只取 **1 条**。
- 换来：steering（用户中途插话）能在下一步立刻生效，而 followup 严格串行成 turn。
- 放弃：一条 `next-step` 消息如果在本 turn 内没被消费，只能等下一个 step —— 它不能单独开 turn（`steer` 会唤醒 driver，但 driver 至少要走一个 step）。

### 1.2 turn / step 骨架

```
send/steer → wakeDriver()                       agent.ts:235-257
  └ 置 phase = running{turn, step:0}            :249-255
  └ kick()                                      :274-287
      while (await this.turn()) {}              :276
        ├ append 'turn/start' {turn}            :342
        ├ while(true):                          :350
        │   ├ step = phase.step + 1             :352
        │   ├ decision = preStep(target, …)     :353
        │   ├ append 'step/start'               :367
        │   ├ stepEnd = step(decision)          :376
        │   ├ append 'step/end'                 :394
        │   ├ if (turnEnds && nextStep 空) → emit serial 'agent/turn-stopping'  :401-404
        │   └ if (turnEnds && nextStep 空) break                                :405
        └ append 'turn/end' {turn, reason}      :428
```

`preStep()`（`agent.ts:289-323`）在**一次 step 真正开始前**做 4 件事，顺序不可换：

1. `inbox.claim(target, turn)`（`:293`）—— 取走消息，并 emit `agent/inbox/claimed`。
2. `this.model.current()` 取本步 model selection；为空直接抛 `has no provider/model`（`:294-297`）。
3. `tools.resolve({agent, modelSelection, signal})`（`:298`）—— **工具准入**先于提示词装配，本步的 `ResolvedToolSet` 会一直用到工具执行完（`:398` dispose）。
4. `systemPrompt.assemble({...assembleContextFor(agent, signal), modelSelection, toolSet})`（`:300`）—— 真正装配。
5. `dispatch.waterfall('agent/pre-step', …)`（`:302-312`）—— 默认 `next()` 内把 runtime context 投影成一条 user 消息接到 claimed 后面（`:305-310`）。
   拿到 `{kind:'reject'}` 就 `toolSet.dispose()` 并让 turn 以 `blocked` 收尾（`:314-317`）。

### 1.3 单个 step 内部（`step()`，`agent.ts:441-616`）

| # | 动作 | 位置 |
|---|---|---|
| 1 | `renderPrompt(assembly)`：插值 + 丢空 section + 空行连接 | `:448`；`dsh-system-prompt/src/index.ts:297-299` |
| 2 | `prepareRequest()`：seed config → `agent/request` waterfall → 校验 provider/model/effort 不被改 → `llm.prepareCall()` | `:451`、`:618-659` |
| 3 | `refreshContext(assembly)`：只重解 runtime context，sections/tools 沿用已接受的装配 | `:452-456`；`system-prompt:589-609` |
| 4 | `SystemPromptProjection.project()` → 决定 node 0 是**追加**（首步/新 series/in-history 追加）还是**就地替换** | `:459-464`；`runtime-context.ts:99-114` |
| 5 | commit `system/message` | `:465-467` |
| 6 | 首次 attempt 才提交 `decision.messages`（user 消息） | `:469-480` |
| 7 | runtime context 若还没落地，补一条 user 消息 | `:481-483` |
| 8 | `buildRequest()`：canonicalHeader、必要时 append `request/header`、工具增删发 `developer/message`、`request/context`、`deriveMessages()` 冻结 | `:485`、`:661-750` |
| 9 | `llm.stream(request)` 流式产出；失败分「已开始/未开始」两种结算 | `:486-546` |
| 10 | 终态：`max-tokens` 直接返回；`error/aborted` 走 `agent/request-error` waterfall，可 `{kind:'retry'}` → 回到 #2（**同一 step 内重试**） | `:547-570` |
| 11 | 成功则落 `assistant/message`；无 tool-call → `completed` | `:572-593` |
| 12 | 有 tool-call → `tools.execute({calls, maxParallelToolCalls, toolSet})`；`additionalContexts` 塞进 `next-step`；`result.concluded` → `completed` | `:592-603` |

`maxParallelToolCalls` 默认 **10**（`dsh-agent-loop/src/constants.ts:6`，schema `index.ts:294-295`）。
- 换来：同一 step 内并行工具省墙钟时间；放弃：并行批里任一工具失败会整体抛 `ToolBatchExecutionError`，但**已产生的 `additionalContexts` 仍会被塞回 inbox**（`agent.ts:604-610`）—— 部分成功被显式保留。

### 1.4 真正发出去的请求载荷

`buildRequest()` 返回的 `GenerateOptions`（`agent.ts:741-748`）：

```
{ ...header.config,            // provider / model / maxTokens / reasoningEffort / temperature …
  messages: deriveMessages(),  // surface 顺序：system(0) → user/assistant/tool …
  toolHistory: session.toolHistory(),
  tools: header.tools,         // 本步装配出的 schema
  sessionId, signal }
```

`deriveMessages()`（`dsh-session/src/index.ts:1079-1100`）是**唯一的 history 来源**：它遍历 `surface.nodes`，每个节点过 `deriveEventMessage`，`surfaceOp: replace` 会从派生里删掉被遮蔽节点。空内容的 assistant 消息（只带 usage 的 max-tokens step）派生为 `null` 不入历史（`:1093-1096`）。
- 换来：压缩/剪裁/图片下放都只改 surface，**不用重写历史数组**，派生结果永远一致；放弃：每次读 history 都要走一遍 surface（有 `contentGeneration` 增量缓存，`:1082-1087`）。

---

## 2. 系统提示词：装配顺序、可替换点、注入层

### 2.1 四条注入线（不是一条）

| 线 | 落点 | 机制 | 代码 |
|---|---|---|---|
| ① sections | system/message 节点 0 的文本 | 注册时给显式 `order`，升序拼接；同名 scope 覆盖 global | `system-prompt/src/index.ts:485-494`、`:637-674` |
| ② runtime context | 一条 user 角色 `<system-reminder>` 快照 | 只有内容变了才投影新消息；带 supersession 说明 | `runtime-context.ts:164-180` |
| ③ tools | 请求的 `tools` 字段 | provider 收集 → 按 `toolOrder` 或名字典序排序 | `system-prompt:641-658`、`:233-247` |
| ④ pre-step user 消息 | messages 尾部 | 任意插件在 `agent/pre-step` 里往 `decision.messages` 追加 | `agent.ts:302-312`、`runtime-types.ts:339-351` |

第 ④ 条是外部材料（Discussion #110 的「三条装配线」）**没写到的**：AGENTS.md、时间上下文、skill 目录都在这一层，见 §2.4。

### 2.2 sections 全序表（`SECTION_ORDERS`，`system-prompt/src/index.ts:136-173`）

| order | 名字 | 谁注册 | 文本来源 |
|---|---|---|---|
| -1000 | `harness:identity` | system-prompt 自己 | 常量 `You are an AI agent powered by DeepSeek Harness.`（`:456-462`） |
| 0 | `deployment:persona-prefix` | system-prompt / `dsh-persona` | config 或 preset；`{{model}}` 可插值 |
| 500 | `plan:policy` | `dsh-plan-mode` | **动态 provider**：非 plan 模式返回 `''`（渲染时丢弃）（`plan-mode/src/index.ts:197-204`） |
| 600 | `team:policy` | agent-team | — |
| 800 | `ptc:only` | ptc 运行时 | — |
| 900 | `file-reference` | dsh-file-reference | — |
| 1000–3100 | 各 `tool:*`（bash/pwsh/read/write/edit/apply_patch/glob/grep/jobs/pty/web/lsp/session_query/goal/schedule/workflow/ralph/subagent/report/computer_use） | 对应插件 | 多为**常量 guidance 文本**（如 `dsh-tool-bash/src/index.ts:272-273`） |
| 3100 | `mcp:servers` | dsh-mcp-resources | — |
| 5000 | `tools:sdk` | — | — |
| 9000 | `deliverable:file-references` | dsh-deliverable-file-references | — |
| 9900 | `structured:output` | — | — |
| 10000 | `harness:source` | `dsh-harness-dev-context` | section 是稳定散文，`interpolate:false`（`:134-139`） |
| 10100 | `web:surface` | 同上 | 同上（`:146-151`） |
| 10200 | `deployment:persona-suffix` | system-prompt / persona | 默认空 → 渲染时丢弃 |

排序规则：`order` 升序，相同 order 用 **code-unit 名字序**（`comparePromptSections`，`:254-257`）——跨机器确定。
- 换来：插件随便加 section 也不会让提示词抖动；放弃：想让两段文本「挨着」必须占相邻数字，语义耦合在常量表里（表在 core 包里，第三方插件只能取表内位置或用 5000/9000 之间的空隙）。

### 2.3 runtime context 全序表（`CONTEXT_ORDERS`，`:178-186`）

| order | 名字 | 注册者 | 内容 |
|---|---|---|---|
| 100 | `working-directory` | `dsh-working-directory/src/index.ts:111` | 当前 cwd 及其语义 |
| 110 | `sandbox-policy` | `dsh-sandbox-policy/src/index.ts:185` | 沙箱模式/限制 |
| 115 | `approval-policy` | `dsh-user-approval/src/index.ts:192` | 审批策略 |
| 120 | `subagent-delegation` | `dsh-subagent/src/child-agent.ts:208`、`dsh-tool-subagent/src/index.ts:381`、`dsh-tool-subagent-control/src/index.ts:87` | 委派说明 |
| 200 | `harness-source` | `dsh-harness-dev-context/src/index.ts:140-145` | checkout 绝对路径（**价值放在这里，不放 section**） |
| 210 | `web-surface` | 同上 `:152-157` | GUI URL |

设计意图写在注释里（`:183-184`）：**「进程相关的路径与端点不进被缓存的 system prompt」**。`interpolate:false` 保证目录名里的 `{{...}}` 不被当变量。
- 换来：换 cwd / 换沙箱 / 换 GUI 端口不会污染系统提示词前缀；放弃：同一条事实在两处出现（section 讲规则、context 讲值），需要插件作者自己守住纪律。

`refreshContext()`（`:589-609`）只重解 context，不动 sections/tools/variables —— 这是「同一步内 section 文本与 context 文本可能来自不同求值时刻」的根源（见 §7 P2-1）。

### 2.4 第 ④ 条线：以 user 消息身份进来的东西

| 内容 | 生产者 | 形态 | 证据 |
|---|---|---|---|
| AGENTS.md / 仓库规则 | `dsh-agent-instructions` | `user/message`，`source.kind='agent-instructions'`，默认 `maxBytes: 65536` | `agent-instructions/src/index.ts:85-180`；base bundle `cordis.patch.yml:307-310` |
| 技能目录 | `dsh-tool-skill` | `user/message`，`source.form='catalog'`，带 `<available_skills>` 包裹 | `dsh-tool-skill/src/index.ts:217-287` |
| 时间上下文 | `dsh-time-context` | `user/message`，默认 ≥10 min 一条（`refreshIntervalMs: 600_000`） | `dsh-time-context/src/index.ts:135`、`:199-240` |
| 重复工具提醒 | `dsh-repeat-tool-reminder` | `tools/post-execute` 折进 `additionalContexts` → 下一步进 inbox | `dsh-repeat-tool-reminder/src/index.ts:220-225` |
| 目标轮次提示 | `dsh-goal-round-driver` | `followup()` 开新 turn | `dsh-goal-round-driver/src/index.ts:182-208` |

两条纪律值得抄：AGENTS.md 用 `baseline` + `baselineIdentity` 判断「工作区没变就不重复注入」（`agent-instructions:129-138`）；技能目录用 digest 比较，变了才追加**替换声明**而不是重写旧消息（`tool-skill:232-254`）。
- 换来：这三类内容永远落在 messages 尾部，前面全部前缀保持命中；放弃：它们不会随压缩一起被优雅改写，只能等 compaction 把整段吞进摘要。

### 2.5 可替换点清单（外部插件/部署真正能改什么）

| # | 替换点 | 语义 | 代码 |
|---|---|---|---|
| 1 | `systemPrompt.section({name, order, text})` | 同名 scope section **覆盖** global；同层重名抛错（错误信息直接提示「用 agent.ctx」） | `:485-494`、`:413-423` |
| 2 | `complete: true` | 该 section 成为**唯一**系统提示；装配仍跑完 waterfall（tools/context/variables 照常解析），然后把 sections 收敛成这一条；两个 complete 同时生效直接抛错 | `:660-674`、`:688-695` |
| 3 | `dsh-persona` 行 | preset 里用 `prefix(+suffix, complete, includeRuntimeContext)` 覆盖部署 persona —— 这是 preset 唯一的身份入口 | `dsh-persona/src/index.ts:62-75` |
| 4 | `suppressRuntimeContext()` | 只关「可选」context，`required:true` 的仍在 | `:537-543`、`:593-607` |
| 5 | `systemPrompt.variable(name, provider)` | 严格 `{{name}}` 插值；未定义即渲染失败（不是静默空串） | `:568-577`、`:340-384` |
| 6 | `system-prompt/assemble` waterfall | 能整体改写 sections/contexts/variables（**但不能改 tools**，tools 由 provider 拥有） | `:684-687` |
| 7 | `toolOrder` config | 工具顺序白名单，必须含 `<unlisted-tools>` 占位 | `:209`、`:215-247` |
| 8 | `agent/pre-step` waterfall | reject 整个 step，或增删本步 user 消息（`startsRequestSeries` 可强制开新 series） | `runtime-types.ts:139-146` |

> `{{model}}` 真的被用到了：standard preset 的 persona 是 `You are a coding agent powered by the {{model}} model.`（`⟨dsh⟩/node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml:11-17`），变量由 agent-loop 注册（`agent.ts` 同包 `index.ts:336-337`）。

### 2.6 从字符串到 surface node 0

`renderPrompt()` 之后，`SystemPromptProjection.project(rendered, {inHistory, startsSeries})` 决定走哪条路（`runtime-context.ts:99-114`）：

| 条件 | 行为 | 结果 |
|---|---|---|
| 还没有 system 节点 | append | 首个节点，**即使文本为空也占位**（`:102-104`） |
| 非 in-history 路由 / 文本变空 / 新 series 且文本不同 | **就地替换 node 0**，把后面的活跃 system 节点清空 | 改变请求最前面（`:106-110`） |
| in-history 路由 + 持续推进 + 文本不同 | 在历史之后 **append** 一条新 system 节点 | 只动尾部（`:113`） |
| 文本与最新节点相同 | 不产生任何提交 | 稳态零写入（`:112`） |

`startsSeries` 的判定（`agent.ts:458-464`）：pre-step 声明的新 series、surface `contentGeneration` 变过（压缩/剪裁发生）、或路由不支持 tool-update 而工具集变过。
路由能力 `systemPromptUpdate` 由适配器目录声明，DeepSeek 是 `in-history`（`dsh-llm-deepseek/src/models.ts:14`，校验 `config.ts:183-186`），序列化时放在**最后一条 user/tool 之后**（`serialize.ts:106-116`、`:85-89`）。
- 换来：DeepSeek 路由上「提示词更新」是尾部追加，不砸缓存；放弃：请求里出现多条 `role:'system'`，模型必须理解「后一条才是最新的」，这条约定只写在 harness 侧，provider 不保证语义。

### 2.7 逐段字节稳定性与缓存前缀边界（新增，对撞 codex 席的 stateless 结论）

dsh 与 codex 的差别是**结构性的**：dsh 请求是「session log 的派生」，所以天然是**每轮重传全量**；它不做 `previous_response_id` 之类的会话续传。于是缓存能不能命中，完全取决于「前缀是否逐字节稳定」。

| 段 | 在请求中的位置 | 逐字节稳定？ | 变化源 | 证据 |
|---|---|---|---|---|
| `system` 顶层字段（= node 0 渲染文本） | **最前**（DeepSeek 序列化为 `system` 字段） | 同一 mode/preset/model 下稳定 | plan mode 开关（section order 500）、model 切换（`{{model}}`）、preset 换 persona、任何 section provider 文本变化 | `system-prompt:452-475`；`serialize.ts:151-157`；`plan-mode:200-203` |
| `harness:identity` | node 0 内部 | **恒定** | 无 | `system-prompt:456-462` |
| 各 `tool:*` guidance | node 0 内部 | 恒定（config 常量） | 插件 config | `tool-bash:272-273` |
| `harness:source` / `web:surface` sections | node 0 内部 | 稳定 | 只受「已接纳的 legacy 段落」投影影响 | `harness-dev-context:134-151` |
| `tools` 数组 | 请求头部字段 | 同一集合下稳定（名字典序） | 工具集合增删 → 顺序重排 + `tools` 变 | `system-prompt:233-247`、`:675`；`serialize.ts:160-167` |
| runtime context 快照 | messages **尾部**（当步位置） | 只追加，不重写历史 | cwd / sandbox / approval / harness path / GUI URL | `runtime-context:164-180`；`agent.ts:481-483` |
| skill catalog | messages 尾部 | 只追加（变更时追加「替换声明」） | 技能发现结果 | `tool-skill:232-254` |
| AGENTS.md baseline | messages 尾部 | 只追加 | 文件内容/工作区变更 | `agent-instructions:129-153` |
| 时间上下文 | messages 尾部 | 每 ≥10 min 追加一条 | 时钟 | `time-context:135`、`:199-240` |
| 历史 user/assistant/tool 消息 | 中段 | **会被就地重写** | compaction replace、pruner、image offload | `region.ts:235`；`tool-result-pruner:165-171` |

**判断（可直接引用）**：稳态下，dsh 的缓存前缀能稳定命中到**上一次请求的最后一条消息**——每轮只追加，不重排；命中被打断只有 4 个来源，按破坏面从大到小：(a) `system` 字段变更（等价于**全量 miss**）；(b) `tools` 集合变更（取决于 provider 把 tools 放在前缀的哪一段，DeepSeek 把 tools 放请求头 → 全量 miss）；(c) 压缩把中段 replace 成摘要 → **从被替换点之后全废**；(d) 剪裁/图片下放就地改写某个 tool/result → 从该节点之后全废。其中 (c)(d) 只在已触发阈值时发生，(a)(b) 是人为动作的副作用。

另外两处「每轮重建」的候选（都不是 bug，但会让缓存少吃）：
- `refreshContext` 会在**每次 attempt** 重跑 context providers（`agent.ts:452-456`）；内置 provider 都是确定性字符串，所以不产生抖动。
- `deriveMessages()` 每次 `buildRequest` 都重新取一次数组（`:734`），但消息对象是**冻结共享**的，字节不变（`:735-740` 用 `WeakSet` 跳过重复冻结）。

---

## 3. loop：每轮做什么、何时停

### 3.1 phase 状态机（`agent.ts:53-61`、`:157-169`）

`idle{lastTurn}` / `maintenance{abort, lastTurn, wakeRequested}` / `running{abort, turn, step, wakeRequested}`。
`status` 只有 `idle|running` 两个对外值（`runtime-types.ts:136`）；`maintenance` 对外也算 `idle`（`agent.ts:157-159`）——手工 `/compact` 期间 UI 认为 agent 空闲，但 `runMaintenance` 会拒绝第二份工作（`:205`）。
- 换来：压缩/清点这类「不产出消息的后台工作」不进 turn 计数；放弃：外部无法区分「真空闲」与「正在压缩」。

### 3.2 `turn()` 逐行（`:333-439`）

1. `signal.throwIfAborted()`；`turn = phase.turn + 1`；append `turn/start`（`:339-342`）。
2. 内层 `while(true)` 逐 step；`target` 初值 `next-turn`，之后变 `next-step`（`:348`、`:406`）。
3. reject → `turnEnds = {kind:'blocked'}`，`return false`（`:354-357`）——**不进入 finally 之外的任何请求**，turn 仍会写 `turn/end`。
4. `turnEnds && decision.messages.length === 0` → break（`:359`）。
5. `phase.step === 0 && decision.messages.length === 0` → `completed` + `return false`（`:362-365`）——空 turn 不烧模型调用。
6. 正常路径见 §1.3；`step()` 返回 `max-tokens` 或 `completed` 或 `null`（工具已执行但未收敛）。
7. **max-tokens 粘性**：`if (turnEnds === null || turnEnds.kind !== 'max-tokens') turnEnds = stepEnd`（`:379`）——先到顶不会被后续正常 step 覆盖。
8. 错误路径：有 abort cause → `aborted{reason}`；否则 `error{LlmFailure}`，`ToolActivationError` 保留 code，其余压成 `UNKNOWN` + `errorChain` 文本（`:408-424`）。
9. `finally` 必写 `turn/end`（`:425-432`）。
10. 收尾：`if (!this.inbox.hasPending) return false`；否则换新 `AbortController`、`step=0`、`return true` → 再开一个 turn（`:433-438`）。

### 3.3 `step()` 内的重试循环（`:450-615`）

`while(true)` 里每次 attempt 都重跑 `prepareRequest` + `refreshContext` + `project` + `commit`，只有 `firstAttempt` 会提交 `decision.messages`（`:469`）。
`agent/request-error` 返回 `{kind:'retry'}` 才 `continue`（`:554-570`）；谁会给 retry：`dsh-llm-retry`（按适配器 retryPolicy）与 `dsh-compaction-basic` 的 overflow 恢复（`compaction-basic/src/index.ts:213-257`）。
- 换来：同一 step 里换一次请求形状（剪掉上下文）重试，不改 turn 语义；放弃：重试次数由多个插件各自记账（compaction 用 `WeakMap<Agent, number>`，`:133`），没有统一上限。

### 3.4 终止条件穷举

**A. turn 级出口（写进 `turn/end.reason`，`TurnEndReason` 见 `dsh-session/src/types.ts:206-238`）**

| # | 条件 | reason | 代码 |
|---|---|---|---|
| A1 | step 正常完成且无 tool-call | `completed` | `agent.ts:593` |
| A2 | step 正常完成且工具 `concluded`（工具声明 `concludesTurn`） | `completed` | `agent.ts:603`；`dsh-tools/src/batch.ts:147` |
| A3 | 任一 step 到输出上限 | `max-tokens`（粘性） | `agent.ts:379`、`:590` |
| A4 | pre-step 返回 `reject` | `blocked` | `agent.ts:354-357` |
| A5 | 信号被取消（user/parent/hook/disposed） | `aborted{reason}` | `agent.ts:410-413`；cause 复制规则 `:94-109` |
| A6 | 任何步骤抛错 | `error{LlmFailure}` | `agent.ts:415-424` |
| A7 | 崩溃遗留 turn 在 resume 时补写 | `interrupted` | `dsh-session/src/repair.ts:209`；调用 `agent-loop/src/index.ts:803` |

**B. step 级 / 循环级出口（不写 reason，直接决定还进不进下一个 step）**

| # | 条件 | 效果 | 代码 |
|---|---|---|---|
| B1 | `turnEnds` 已定且 `inbox.nextStep` 空 | break 出 while | `agent.ts:405` |
| B2 | `turnEnds` 已定且本步 claimed 消息为空 | break（不再烧请求） | `agent.ts:359` |
| B3 | 首 step 且消息为空 | `completed` + 立即返回 | `agent.ts:362-365` |
| B4 | `turnEnds` 已定、`nextStep` 空 → 先跑 serial `agent/turn-stopping` | 监听方可 `agent.steer()` 续命；**数据决定**，不看监听顺序 | `agent.ts:401-404`；`runtime-types.ts:401-418` |
| B5 | step 返回 `null`（工具已跑但未收敛） | 继续下一个 step | `agent.ts:603` |
| B6 | `step()` 内 retry | 不结束 step，重发请求 | `agent.ts:554-570` |

**C. 不再起新 turn 的出口**：`inbox.hasPending === false`（`agent.ts:433`）；driver 析构 `lifetimeSignal` 已 abort（`wakeDriver` 首行 `:236`）。

外部说法（`toolCalls.length === 0` → completed，0.1.6 的 `agent.ts:487-488`）对应本机 **A1**，位于 `agent.ts:592-593`。**它只是 7 个 turn 出口之一，且遗漏了 B2/B3 这两个「不烧请求就结束」的出口**。

#### 3.4.1 LLM 层重试的安全边界（对 t4 的追问）

**结论：安全 —— dsh 的重试在结构上只能发生在「本 attempt 尚未执行任何工具」之前，不会二次执行工具。**

| 环节 | 事实 | 证据 |
|---|---|---|
| 触发条件 | 只有适配器归一化出的**终止 finish**（`error` / `aborted`）才进这条分支；流内抛出的异常走 `catch`，**不重试**，直接让 step 失败 | `agent.ts:549` vs `:505-545` |
| 守门顺序 | `settle('assistant/attempt')` → `waterfall('agent/request-error')` → `if (action?.kind !== 'retry') throw` → `continue` | `:550-553`、`:554-564`、`:566-569` |
| 是否检查「本轮已有 tool_call」 | **不需要**：工具执行在 `:592-603`，位于 `finish` 判定之后，同一 attempt 只要 finish 是 error/aborted 就走不到那里 | `:547-593` |
| 部分产物进不进历史 | **不进**。`assistant/attempt` 不在 `SurfaceEventType` 里，失败尝试的文本/tool-call 只留在 log 供 UI/遥测，不进 `deriveMessages()` | `dsh-session/src/types.ts:447-453`；`dsh-session/src/index.ts:1079-1100` |
| 已执行过的工具从哪来 | 只能来自本 turn **更早的 step**，它们已是 surface 上的 `assistant/message`+`tool/result`，重试时作为**历史**回放，不会被执行第二次 | `agent.ts:734`、`:741-748` |
| 中止路径 | 用户取消时把部分文本落成 `assistant/message{interrupted:true}`，但 `interruptedBlocks()` **显式丢弃 tool-call 块**（注释：interruption precedes dispatch，保留它就得伪造结果） | `agent.ts:508-525`；`dsh-llm/src/assembler.ts:162-179` |

所以「同一批 write/edit/bash 被跑两遍」在 dsh 里**不可能由重试引起**；重试请求的前缀除 runtime context 可能刷新外与失败那次逐字节相同（这同时意味着它吃得到缓存，只是白烧了失败那次的 token）。

残余风险（与重试无关，但同一族）：
- **R1（低）**：流**正常结束但没有 finish chunk** 时，`assembler.finish` 默认 `{kind:'stop'}`，会被判成功并进入工具执行；若截断恰在 tool-call JSON 中间，是否丢块取决于 `blocks()` 的 max-token 分支（`dsh-llm/src/assembler.ts:186-188`、`:154-156`）。**本轮未读到「非 max-token 截断也丢弃半截 tool-call」的明确保证**（【推】），是唯一可能「半截调用被执行」的口子。
- **R2（低）**：`agent/request-error` 是共享瀑布，compaction 的 overflow 恢复也在这里返回 `retry`（`compaction-basic/src/index.ts:213-257`）；它 retry 前已 durable 改过 surface，因此重发的是**新前缀**，不是原请求。

#### 3.4.2 主会话有没有 turn / step 上限（对 t4 的追问）

**结论：没有。本机 shipped 包里查无任何 turn/step/token 级预算，跑飞靠「反应式」兜底而非「预算式」上限。**

- grep 全量 `@deepseek-ai/*/src` 对 `maxTurns|maxSteps|max_turns|maxIterations|turnLimit` **零命中**；`turn()`（`agent.ts:350-407`）与 `step()`（`:450-615`）都没有计数器，`turn` 只是自增编号（`:340`）。
- 真正起作用的边界，逐条如下：

| 兜底物 | 限的是什么 | 默认/取值 | 证据 |
|---|---|---|---|
| `maxParallelToolCalls` | 单 step 内并发工具数 | 10 | `constants.ts:6`；`agent.ts:594` |
| 工具级 `timeoutMs` | 单次工具调用墙钟 | 由工具声明（bash 常见 300 s） | `dsh-tool-call-timeout-policy/src/index.ts:57-74` |
| `repeat-tool-reminder` | 只提醒，**不 veto** | `[3,5,8]` | `repeat-tool-reminder/src/index.ts:216-225` |
| goal `maxGoalRounds` | 自动续跑轮次 | **必填、无默认**（创建方给值） | `dsh-tool-goal/src/index.ts:97`（`required: true`）；`dsh-goal/src/index.ts:70` |
| `subagent maxDepth` | 委派深度 | 配置项 | `dsh-subagent/src/child-agent.ts:49-54` |
| `agent-team maxTasks` | 团队任务队列长度 | 256 | `dsh-base/cordis.patch.yml:366-369` |
| 用户 `cancel()` | 整轮取消 | — | `agent.ts:192-202` |

与 Claude 的对照：主会话都没有文档化 maxTurns（一致）；差异在子代理——Claude 有 turn 上限且撞上限标 partial 可 resume，dsh 的子代理**只有深度限制，没有轮次限制**。

### 3.5 外层继续机制（比 turn 更高一层）

| 层 | 谁驱动 | 边界 | 代码 |
|---|---|---|---|
| goal rounds | `dsh-goal-round-driver`：`agent/status` 变 idle 且 goal 仍 armed 时 `agent.followup()` | `goal.roundsStarted >= goal.maxGoalRounds` | `goal-round-driver/src/index.ts:182-208`、`:274-299` |
| subagent | 父 agent 的 tool 调用 → 子 AgentLoop 实例（独立 session） | 委派深度/工具策略 | `dsh-subagent/src/child-agent.ts` |
| workflow | `dsh-workflow` 脚本内多次 `agent()` 调用 | 脚本自身 | `dsh-workflow` |
| schedule | 到期 occurrence 作为 followup 投递 | 任务配置 | `dsh-schedule` |

goal 轮次在 `agent/pre-step` 里做**预留校验**，`sameQueued` + `goal.revision` 不匹配即 `reject`（`goal-round-driver:387-409`），并在下游 reject 时把 goal 置为 blocked（`:426-436`）。
- 换来：自动续跑不会在用户改过 goal 之后还按旧轮次跑；放弃：goal 的推进依赖一个**进程内** driver 状态机（`stateFor(agent)`），进程重启后要靠 log 重放才恢复。

---

## 4. 压缩：阈值、压什么、半途失败

### 4.1 四套机制先分清

| 机制 | 何时 | 作用对象 | 默认预算 | 是否改历史字节 |
|---|---|---|---|---|
| spill（`dsh-spill-policy`） | 工具执行后 `tools/post-execute` | 单条 tool result | `maxInlineTokens: 12500`（base bundle 显式配置） | 是（替换为头/尾 + notice，落文件） |
| tool-result pruner | compaction 判定到阈值**之后**、选 range 之前 | 单条 tool result | `thresholdChars 8192 / head 4096 / tail 1024` | 是（就地 replace） |
| conversation compaction | `agent/pre-step` 压力、模型切换、`agent/request-error` 溢出、`/compact` | surface 的一段连续区间 | `thresholdRatio 0.8 / retainRatio 0.16 / headroomTokens 65536` | 是（整段 replace 成一条摘要） |
| image offload | 路由报图片预算超限 | 单条消息里的图片块 | 无阈值，按错误驱动 | 是（换占位符） |

证据：`dsh-spill-policy/src/index.ts:26-35`、`dsh-base/cordis.patch.yml:424-427`；`tool-result-pruner/src/config.ts:10-14`；`compaction-basic/src/config.ts:19-23`；`compaction-image-offload/src/projection.ts`。
- 换来：不是「一刀切摘要」，能先用无损（可回放）手段省 token；放弃：四套预算单位不同（token / 字符 / 字节 / 图片个数），运维时很难回答「现在到底省了多少」。

### 4.2 触发阈值的确切算法

```
messageBudgetTokens = contextWindow - reservedCompletionTokens        config.ts:172
pressureBudgetTokens = messageBudgetTokens - headroomTokens           :181
thresholdTokens = floor(min(contextWindow * thresholdRatio,           :191-194
                            pressureBudgetTokens))
retainTokens    = retainTokens ?? floor(messageBudgetTokens * retainRatio)   :195-197
断言 retainTokens < thresholdTokens                                   :198-204
```

- `thresholdRatio` 默认 **0.8**（`:20`），`retainRatio` 默认 **0.16**（`:23`），`headroomTokens` 默认 **65 536**（`:75`），`maxTokens` 默认取 `headroomTokens`（`:76`）。
- `reservedCompletionTokens = header.config.maxTokens ?? 适配器 defaultMaxTokens ?? 0`（`compaction-basic/src/index.ts:65-67`）。
- 比较点：`if (measurement.totalTokens < spec.thresholdTokens) return null`（`:342`、`:350`、`:364` 三处同一判据）。
- **分母澄清（给方案席）**：0.8 乘的是 `contextWindow`，但结果再与 `contextWindow − maxTokens − 65536` 取 min。以 128K 窗口、8K 输出为例：`min(102400, 54272) = 54272 ≈ 42.4%`。谁 binding 的分界点解方程 `0.8W = W − maxTokens − 65536` 得 `W = 5 × (maxTokens + 65536)`；maxTokens=8K 时约 **369K**。所以只有窗口 ≳369K 时「80%」才是真的触发点；128K 窗口下是 42%。
- **单位澄清**：`8192` 是 `thresholdChars`，比较用 `Array.from(text).length`（Unicode code point，`pruner/src/config.ts:27-29`、`index.ts:84-85`），**不是 token**。按 token-meter 的 4 chars/token 估算，约 2K token。
- **16% 保哪一段**：不是「保留前 16%」，而是**从最新节点往回累加，累计 ≥ retainTokens 就停**，那之前的全部进压缩区间（`region.ts:133-140`）。即「保 verbatim 的最近尾部」。

### 4.3 压什么、不压什么

`selectCompactableRange(session, measurement, retainTokens)`（`region.ts:117-155`）：

| 规则 | 代码 |
|---|---|
| surface 节点 0 若是 `system/message`，**永不进区间**（`firstIdx = 1`）；否则从 0 开始 | `:131` |
| 从最新往回累加 token，达到 `retainTokens` 即停 → 之后的全保 | `:133-140` |
| 若保留下来的起点切断了 tool-call/result 配对，**向前退到配对平衡处** | `:143-147` |
| 起点 ≤ firstIdx → 返回 `null`（无可压） | `:141`、`:148` |
| 不按 turn 对齐（允许压掉一个超大 turn 的前几个已闭合 step） | `⟨dsh⟩/docs/subsystems/compaction.md:101`【档】 |

`context-overflow` 触发时保留预算被显式置 0：`selectCompactableRange(session, measurement, 0)`（`compaction-basic/src/index.ts:305`）—— 只留最后一条，**故意违反常规尾部策略**去换「一定降下来」。
- 换来：溢出恢复有硬保证；放弃：极端情况下摘要吃掉几乎所有上下文，只剩最后一条消息，可读性崩。

摘要本身（`summarizer.ts:32-67`）：**不是独立的 summarizer system prompt**，而是把对话前缀（system + tools + messages）原样重放，再把压缩指令作为**最后一条 user 消息**（`:145-151`），目的是复用 provider 的 warm prefix cache（注释 `:25-31`）。产出必须是固定 8 段 Markdown 结构，空段写 `(none)`；若历史里已有 `<compacted-summary>`，要求「保留仍为真的事实、丢弃过期的、合并新信息」（`:66`）。
落地时用 `CHECKPOINT_PREAMBLE` + `<compacted-summary>` 包裹成一条 user 消息（`:70-71`、`:188-194`）—— 摘要**冒充既有上下文**，不向模型暴露「你被压缩了」。
- 换来：摘要调用本身也吃缓存；放弃：摘要 prompt 与业务 prompt 共用同一套 system prompt，压缩指令只能挤在最后一条 user 消息里，结构约束靠自然语言。

### 4.4 半途失败与边界

`compactSurfaceRegion()` 的事务边界（`region.ts:173-239`）：

1. 选区间、`validateSurfaceRegion`、`assertCompactionInactive`（`:183-189`）—— 有未闭合 `compaction/start` 直接拒绝。
2. `append('compaction/start')`（`:210`）—— **durable 锁**，之后不可并发。
3. `prepareCompaction` → `summarizeCompaction`（`:222-231`）。
4. `assertStable`：自动路径校验**整个 surface**（`whole-surface`），手工路径只校验**选中的 span**（`selected-span`）（`:211-213`、`:394`、`:432`）。
5. `commitCompactionBody` → `append('compaction/end')`（`:235-238`）；commit 抛错时 `closing` 标记让 `end` 仍尝试写一次，失败则**故意留下孤立 start**（注释 `:161-163`）。

失败分级（`ManualCompactionErrorCode`，`⟨dsh⟩/docs/subsystems/compaction.md:86-99`；实现 `region.ts`）：
- `summary`（摘要不合格/空）、`changed`（span 失真）：**不落摘要替换**，但保留此前已生效的图片下放/剪裁。
- `commit`：可能已部分 mutate。
- `persistence`：内存里 bracket 已闭合，flush 失败。
- `busy`：session 有未闭合 turn（`:193-196`）或 agent 非 idle（`index.ts:452-458`）。

自动路径的重试预算：`compactionRetries` 默认 **1**（最多 2 次尝试，`index.ts:353-365`），仍高于阈值就抛 `compaction still above threshold`（`:367-370`）；`maxOverflowRetries` 默认 **1**（`:223`），每次成功响应重置（`:207-211`）。
- **关键软化**：`agent/pre-step` 里的压力压缩**吞掉所有异常**，只 warn 然后 `next()`（`index.ts:165-172`）—— 压缩失败不会中止对话，但也不会留下 durable 记录；随后多半靠 `context-overflow` 二次恢复（`:213-257`）。溢出恢复只要 `surface.replaceGeneration` 前进过就算成功（`:235-241`、`:252-256`），即使后续摘要失败。
- 换来：对话不会因为压缩失败而卡死；放弃：阈值失效在重启后完全不可观测（没有事件），只能从「又报 context overflow」反推。

### 4.5 压缩对缓存前缀的影响

`compactSurfaceRegion` 的 replace 语义是「用一条新 user 消息替换整段 surface 区间」（`⟨dsh⟩/docs/subsystems/compaction.md:11`），并且 `compaction/*` 三个事件**不进 surface**（log-only）。
- 换来：模型只看到摘要，不会看到「压缩元数据」；放弃：每次压缩都让**从被替换点开始**的缓存全部作废——这也是 dsh 把 compactor 绑在 `agent/pre-step`（step 边界）而不是任意时刻的原因：反正下一步就要付一次全 miss。

---

## 5. 状态与记忆

### 5.1 落盘位置与格式

| 对象 | 路径 | 文件 | 证据 |
|---|---|---|---|
| session log | `~/.dsh/sessions/<escaped-cwd>/session-<uuid>/` | `session.v4.jsonl.zstd`（默认压缩）+ `session.lock` | 本机实测：`~/.dsh/sessions/--home-tim-.dsh-bot-workspace--/session-03304b8f…/`；命名规则 `dsh-session-format/src/filename.ts:14-17` |
| 文件名 generation | 同上 | `session.jsonl`(v0) / `session.vN.jsonl`，可带 `.zstd`；当前格式代 = **v4**，压缩默认 **zstd** | `filename.ts:5-16`；`dsh-session-persistence-jsonl/src/index.ts:1690`、`:1714-1716`、`:69`（`DEFAULT_COMPRESSION='zstd'`）；`dsh-session-format-catalog/src/generated.ts:17`（`currentVersion: 4`） |
| 目录切分 | 同上 | 以 cwd 编码成 `--path--` 目录 + `encodeSegment(id)` | `dsh-session-persistence-jsonl/src/index.ts:1581` |
| 插件自有状态 | `~/.dsh/storages/<plugin>/` | JSON | `dsh-storage-json`（本机可见 `storages/tdai-memory-plugin` 等） |
| preset 声明 | `~/.dsh/.agent-presets/<name>/` | `preset.yml` + `agent.cordis.yml` | 本机实测 |
| profile 组合 | `~/.dsh/profiles/<name>/` | `cordis.yml`(空根) + `cordis.patch.yml`(用户层) + `package.json`(bundles) | 本机实测 |

### 5.2 事件信封

physical header（首行）：`{version, id, createdAt, cwd?, parentSession?, isSeeded, origin?, delegationDepth, agentPreset?}`（`dsh-session-format/src/types.ts:16-26`）。
每行一个事件：`{type, seq, time, data}`（`types.ts:29-34`）。
- 换来：格式可迁移（v0→v4 逐代 migration 包，`dsh-session-format-v0-to-v1` … `v3-to-v4`），旧会话永远能读；放弃：migration 是**逐相邻代**编译的，链上缺一环就整体不可读（`dsh-session-format/src/chain.ts`）。

### 5.3 恢复路径

`AgentLoop` 的 `restoreOrCreateConfigured`（`index.ts:408-430`）：
1. `waitForDrainingConfiguredIdentity(sessionId)` —— 等同一 id 的旧实例退干净（`:415`）。
2. `resumeWith(...)` 从 persistence 读 log。
3. **只有** `SessionPersistenceNotFoundError` 才回落到「首次创建」；损坏、租约冲突、后端故障一律上抛（`:424-429`，注释明确写「stay loud」）。
4. 配置驱动的启动失败通过 `agent-loop/config-start-failed` 事件告知身份绑定方（`:198`、`:386-405`），而不是静默等待。

恢复时对**崩溃遗留**的处理：`interruptedTurnClosers(persisted)` 补写 `turn/end{kind:'interrupted'}`（`dsh-agent-loop/src/index.ts:803`；`dsh-session/src/repair.ts:209`）；工具调用的未知结果用 `ToolCallRecovery` / `TOOL_OUTCOME_UNKNOWN` 补齐（`dsh-session/src/repair.ts`、`agent.ts:369-393`）。
- 换来：崩溃后历史仍满足「assistant tool-call 必有 result」的适配器约束，不会因一条孤儿调用永久读不出会话；放弃：崩溃时的工具副作用被记为「未知」，需要人或模型重新确认。

持久化时机（`dsh-session-checkpoint-policy/src/index.ts:63-82`）：`agent/pre-step` 前 flush 一次；`llm/stream` 在**拿到第一个 chunk 之前**flush（fail-closed，`:29-38`）；顶层 `tools/execute` 在**进入工具体之前**flush（`:70-75`），且 flush 后发现已 abort 就返回 `TOOL_ABORTED_BEFORE_DISPATCH`（`:41-50`、`:73`）。
- 换来：模型看到的每个请求前缀、每个工具副作用，都先落过盘；放弃：每步多一次同步 IO（本地 jsonl 追加，成本可接受）。

### 5.4 状态分层

| 层 | 位置 | 是否 durable | 谁拥有 |
|---|---|---|---|
| 事件 log | jsonl.zstd | ✅ append-only | `dsh-session` / persistence |
| surface（当前可见节点序） | 由 log 上的 `surfaceOp` 折叠 | ✅ 可重建 | `dsh-session/src/surface.ts` |
| 投影（inbox / model selection / token 计量 / plan mode / 时间 / legacy prompt） | 进程内 + 部分 `session_projcache` 磁盘缓存 | 半（可从 log 重建） | 各插件 `sessionProjections.register` |
| inbox 队列 | log 里的 `inbox/*` 事件 | ✅ | `agent-loop/src/inbox.ts` |
| goal 状态 | `dsh-goal` 的 storage | ✅ | `dsh-goal` |
| agent 预设/profile | `~/.dsh/.agent-presets`、`~/.dsh/profiles` | ✅ | `dsh-agent-preset-registry` / app-boot |

### 5.5 「记忆」在 dsh 里到底有没有

**没有跨会话记忆服务。**【码】
- 内核只提供 3 个近似物：①AGENTS.md 类**文件**注入（每次装配读盘、按 `maxBytes` 截断，`agent-instructions`）；②`dsh-goal` 的**持久任务**（goal 有 revision/phase，跨 turn 但同会话）；③session log 本身（同 session 可 resume）。
- 会话之间的关联只有 `parentSession` / `origin:'subagent'` / `delegationDepth` 这几个 header 字段（`types.ts:16-26`），**没有内容级召回**。
- 所以「记忆」必然是插件能力：插件要么注册一个 section（静态，进了 node 0 → 一变全 miss），要么走 `agent/pre-step` 追加 user 消息（尾部，缓存友好），要么用 `systemPrompt.context`。本仓库的 tdai 记忆插件属于哪条路径，**本轮未取证**（记为「不可得」，不在本文结论内）。

---

## 6. 外部说法对撞表（四态）

> 外部说法来源见 `00d-landscape-and-public-dsh.md` §3.4；每条都标了材料版本。下表的「本机」一律指 0.2.2-rc.5。

| # | 机制点 | 外部说法 | 本机实测 | 四态 | 证据 |
|---|---|---|---|---|---|
| 1 | loop 终止判据 | step 结束后只看 assistant 消息里有没有 tool-call 块，`length === 0` 即 `completed`（0.1.6-alpha.2 的 `agent.ts:487-488`） | 同一判据存在，但只是 **7 个 turn 出口之一**；另有 `blocked`/`aborted`/`error`/`max-tokens`(粘性)/`concludesTurn`/`interrupted`，以及两个「不烧请求就结束」的 step 级出口 | **一致（局部）** —— 语义对，结论不完整 | `dsh-agent-loop/src/agent.ts:592-593`（判据）、`:354-357`、`:362-365`、`:379`、`:410-424`、`:603`；`dsh-session/src/types.ts:206-238` |
| 2 | 提示词三条装配线 | ①稳定 sections（显式 order）②runtime facts（provider/model/cwd，变化后以可持久化 user snapshot 追加）③独立 canonical tool schemas（0.1.1-rc.2） | 仍是三条，但**成员变了**：provider/model 变成 prompt **变量**（只有被 section 引用才生效），cwd 归入 runtime context 的 `working-directory`；runtime context 扩到 6 项（cwd/sandbox/approval/subagent/harness-source/web-surface）；另有第 ④ 条 line（pre-step user 消息：AGENTS.md/时间/skill 目录） | **版本漂移** | `dsh-system-prompt/src/index.ts:136-173`（sections）、`:178-186`（contexts）、`:233-247`（tools）、`:336-337`（variables 注册于 agent-loop `index.ts`）；`dsh-working-directory/src/index.ts:111` |
| 3 | preset 清单 | 只有 `cordis`/`minimal`/`ptc`/`standard`，无 `standard-offline` | 本机就是这 4 个（`⟨dsh⟩/node_modules/@deepseek-ai/dsh-web-app/presets/*.patch.yml`），注册 id 分别是 `preset-cordis/minimal/ptc/standard`；本地 display 表也只认这 4 个 | **一致** | `dsh-web-app/presets/`（4 个文件）；`dsh-agent-preset-registry/src/display.ts:40-45` |
| 4a | minimal 形态 | persona 即完整系统提示（`prefix + complete:true`、关 runtime context）、只挂一个持久 shell、**没有 compaction**、**没有 edit 工具** | persona/complete/runtime-context 三条全对；`tool-fs` 显式关掉 `read/write/edit`（`read:false, write:false, edit:false`）也对；但 **minimal 明确挂了 compaction**（`compaction-basic` + `command-compact`，在 `isolate.compaction` 的 group 里） | **矛盾**（很可能是 0.1.6→0.2.2 之间补上的） | `dsh-web-app/presets/minimal.patch.yml:15-33`（persona+fs）、`:34-42`（compaction group） |
| 4b | 8192 剪裁 | 「8,192 字符 tool 输出剪裁」（版本未标） | `thresholdChars: 8192`，比较单位是 **Unicode code point**；超阈值时保留 **头 4096 + 标记 + 尾 1024**，中间换成 `[... tool result middle pruned ...]`；只在 compaction 判定到阈值**之后**才跑 | **一致**（数值与「字符」都对，需补：头/尾预算与触发时机） | `dsh-compaction-tool-result-pruner/src/config.ts:7-14`、`:55-63`；`index.ts:83-122`；触发点 `dsh-compaction-basic/src/index.ts:346-349` |
| 4c | 80% 自动摘要 / 保留 16% 尾部 | 「80% 窗口自动摘要，保留 16% 尾部」 | 0.8 与 0.16 的常量确实存在，但 **0.8 的分母不是窗口**：`threshold = min(W×0.8, W − maxTokens − 65536)`；128K 窗口下实际 ≈42%（0.8 要到 W≳369K 才 binding）。**16% 的分母是 `W − maxTokens`**，且语义是「从最新往回累加到该预算为止保 verbatim」 | **矛盾（口径）** —— 数字对，公式与分母错 | `dsh-compaction-basic/src/config.ts:20,23,75,172,181,191-197`；`region.ts:133-140` |
| 5 | 重复工具提醒 | `[3,5,8]` 注入、只折进 `additionalContexts`、从不 veto（0.1.6 的 `repeat-tool-reminder/src/index.ts:46`、`:209-222`） | 默认 `thresholds: [3,5,8]`；`tools/post-execute` 里**先计数、再 `next()` 委派、最后把 reminder prepend 进 `additionalContexts`**，明确不 veto/不改写；用户插话时链清零 | **一致**（仅行号漂移：本机 `:53`、`:216-225`、`:230-233`） | `dsh-repeat-tool-reminder/src/index.ts:52-57`、`:196-214`、`:220-234`；base bundle `cordis.patch.yml:458-462` |

补充两条**不要当证据用**的（00d §7 已声明未核实）：公众号《拆解 dsh》的「Turn 可含零个 Step」「Inbox 有 next-turn/next-step 双队列」。本轮实测：Turn **可以**零 Step（`agent.ts:362-365`，空消息）；双队列**确实存在**且语义与传闻一致（`inbox.ts:108-113`）——但这是我在本机验证的，**不是**引用那两篇文章。

---

## 7. 可疑点 / 硬伤清单（给方案席，按可修收益排序）

| # | 严重度 | 问题 | 证据 | 为什么是问题 | 可能的修法（不计成本） |
|---|---|---|---|---|---|
| P0-1 | 高 | 阈值被 `headroomTokens=65536` **绝对量**截断：128K 窗口下实际触发点 ≈42%，与文档/外部口径的「80%」差一倍；headroom 不随窗口缩放 | `compaction-basic/src/config.ts:75`、`:181`、`:191-194` | 用户/评测按「80%」预期行为，实际早得多地触发摘要，白丢上下文 | headroom 改成「窗口比例 + 上限」双约束，或按 `min(0.8W, W−maxTokens−min(0.1W, 65536))` |
| P0-2 | 高 | `agent/pre-step` 里的压力压缩**吞掉一切异常**，只 `logger.warn` 后 `next()`，没有 durable 事件 | `compaction-basic/src/index.ts:165-172` | 阈值失效在重启后不可观测；只能靠后续 context-overflow 反推 | 失败也 append 一条 log-only `compaction/failed` 事件，UI/统计可读 |
| P0-3 | 高 | 压缩锁是 log 记账的；崩溃留下孤立 `compaction/start` 会**阻断该会话后续所有压缩**（含 `/compact` 的 busy），直到新的 lifecycle 写入 `session/end-seed` | `region.ts:183-189`、`:327`；`⟨dsh⟩/docs/subsystems/compaction.md:19-21` | 一次崩溃 = 该会话永久失去自动压缩能力（只能新开会话） | 加「锁超时 + 可证明无进展则允许 reclaim」；或在 resume 的 repair 阶段自动关闭孤立 start |
| P0-4 | 高 | 非 `in-history` 路由上，任何 section 文本变化都**就地替换 node 0** → 整段前缀缓存失效；DeepSeek 路由把 node 0 序列化到顶层 `system` 字段（更靠前） | `runtime-context.ts:106-110`；`dsh-llm-deepseek/src/serialize.ts:110-116`、`:151-157` | plan mode 开关、model 切换、preset 换 persona 都是「改一个字，全量 miss」 | 把 section 变更也走「追加更新」通道（像 `harness-dev-context` 那样把值挪进 runtime context），或按 section 计算 digest 只在必要时替换 |
| P0-5 | 中高 | pruner 在 pressure 阶段**就地重写历史 tool/result**（`surfaceOp: replace`），第一个被剪节点之后全部前缀作废 | `tool-result-pruner/src/index.ts:136-182`；调用点 `compaction-basic/src/index.ts:346-349` | 临近阈值时的一次性成本极高；且它发生在**压缩之前**，可能与摘要叠加两次全 miss | 剪裁改为「只剪最近 N 条」或延迟到压缩时一并做；或改用 tail-only 策略（不动早期节点） |
| P1-1 | 中 | `max-tokens` 是 turn 级粘性：任一步到顶 → 整个 turn 记为 `max-tokens`，后续正常 step 无法覆盖 | `agent.ts:374-379`、`:590` | turn 粒度丢失「哪一步被截断」，UI 只能显示 turn 被截断 | 在 `turn/end` 里带 `steps: [{step, reason}]`，或允许 `completed-continued` 之类的复合 reason |
| P1-2 | 中 | `turnEnds && decision.messages.length === 0` → 直接 break，**没有专属诊断事件**；pre-step 监听把 messages 改成空数组就会静默结束 turn | `agent.ts:359` | 插件 bug 表现为「模型没回话就结束了」，日志里只有一条正常 `turn/end{completed}` | 该分支 emit 一个 `agent/turn-empty` 事件 |
| P1-3 | 中 | `tools` 集合变化既改请求 `tools` 字段、又追加 `developer/message`（tool-addition/removal）；`toolHistory` 里按 header seq 反查工具定义，header 已被覆盖时**抛错** | `agent.ts:689-712`；`dsh-session/src/tool-history.ts:43-51` | 长会话里工具集动态增减（MCP 上线/下线、plan mode、subagent）是常态，这是唯一的失败点 | 定义按 name→schema 的持久映射，而不是按 header seq 反查 |
| P1-4 | 中 | 两套工具输出预算单位不同：spill 用 **token**（12500），pruner 用 **字符**（8192≈2K token） | `dsh-base/cordis.patch.yml:424-427`；`pruner/src/config.ts:11` | 实际「先省谁、省多少」不可预测，运维口径混乱 | 统一到 token-meter 估算；或至少让 pruner 也按 token 计 |
| P1-5 | 中 | 时间注入无预算、无去重上限：每 ≥10 min 一条 user 消息，永久增长 | `time-context/src/index.ts:135`、`:199-240` | 长会话里它和 runtime context 快照是两条**单调增长**的尾巴，只能等压缩 | 加到 runtime context 的快照里（变化才追加、旧的可被 replace），或设条数上限 |
| P2-1 | 低 | `refreshContext` 每次 attempt 重解 context providers，而 `preStep` 已用同一 assembly 求过一次值；若某 provider 非确定性，同一步会出现两条快照消息 | `agent.ts:305-310` 与 `:452-456`、`:481-483` | 内置 provider 都是确定性字符串，暂不触发；这是**插件可触发**的重复注入路径 | 把 preStep 求出的 context 文本传进 `step()`，只做一次求值 |
| P2-2 | 低 | goal 轮次状态是**进程内** `stateFor(agent)`，重启后靠 log 重放恢复 | `goal-round-driver/src/index.ts:380-409`、`:456-459` | 重启后若 goal 已 armed，驱动时序依赖恢复顺序 | 把 driver 状态也做成 log 投影（像 plan mode / time context 那样） |
| P2-3 | 低 | `agent/request` waterfall 禁止改 provider/model/effort（抛错），而 compaction 的「模型切换前先压缩」是**prepend** 监听 | `agent.ts:641-646`；`compaction-basic/src/index.ts:183-203` | 扩展点顺序成了隐式契约：任何第三方再 prepend 就可能破坏「拿到最终 selection」的前提 | 给 `agent/request` 加显式的 phase/priority，或在文档里把顺序写成契约 |
| P2-4 | 低 | `compactionRetries`/`maxOverflowRetries` 各自 `WeakMap` 记账，没有全局上限 | `compaction-basic/src/index.ts:132-134`、`:223`、`:353` | 极端情况下「压缩→仍超阈值→溢出→重试」会绕多圈，只有各插件自己的计数兜着 | 统一一个 per-turn 的「恢复预算」 |
| P0-6 | 高 | **主会话没有任何 turn / step / token 预算**：`turn()` 与 `step()` 只有自增编号，唯一硬边界是单个工具的 `timeoutMs`；`repeat-tool-reminder` 只提醒；goal 的 `maxGoalRounds` 只覆盖自动续跑且必填无默认 | `agent.ts:350-407`、`:450-615`；`constants.ts:6`；`repeat-tool-reminder/src/index.ts:216-225`；`dsh-tool-goal/src/index.ts:97` | 跑飞只能靠人取消或工具超时；脚本化/无人值守场景没有止损线，与「有 token 计量服务却没预算执行」形成反差 | 在 `turn()` 加 `maxSteps`/`maxTurnTokens`（读 token-meter 的 `measure()`），到限写一条 `turn/end{kind:'budget-exhausted'}` 并允许 resume |
| P1-6 | 中 | 流**无 finish chunk 就结束**时被判成 `stop`（成功），随之执行其 tool-call；「半截调用」是否被丢弃只对 max-token 截断有明确保证 | `dsh-llm/src/assembler.ts:186-188`、`:154-156`；消费点 `agent.ts:549`、`:592` | 断流（代理掐连接、server 静默 EOF）会表现为「工具莫名执行/参数缺失」，且不进错误统计 | 把「无 finish 的流」归一化成 `finish{kind:'error'}`（或至少标记 `unknown`），让它走 `agent/request-error` 而不是成功路径 |

---

## 附录 A · 取证方式与未核实项

**取证方式**：`rg`/逐文件读取安装目录源码与 `⟨dsh⟩/docs/**`；本机运行时状态只读观察（`~/.dsh/sessions/*` 目录结构、`session.v4.jsonl.zstd` 文件名、`~/.dsh/profiles/web/cordis.patch.yml`、`~/.dsh/.agent-presets/*`）。**未执行任何 dsh 命令，未解压任何 session log**（本机无 `zstd` CLI，因此日志内部字段的格式结论全部来自 `dsh-session-format` 的类型与编解码源码，而不是解压实测）。

**未核实 / 不可得**：

1. session log 的**真实解压内容**未抽样（无 zstd 工具；`JSON.stringify` 的键序、`data` 内嵌 stream 帧的实际形态未眼见）。
2. `128K/1M` 等具体 `contextWindow` 来自适配器目录，本轮**未逐一核对**各模型的实际 `contextWindow` 与 `defaultMaxTokens`；§4.2 的 42% 是按 128K/8K 假设计算的示例。
3. 本机 profile（`cordis.patch.yml`，53KB）里用户自定义行**未逐条通读**；本文的默认值均取自随包 `dsh-base`/`dsh-web-app` 的出厂 patch，本机是否覆盖了 `compaction`/`pruner`/`spill` 的具体 config **未验证**。
4. 第三方记忆插件（含本仓库的 tdai 插件）通过哪条注入线接入 **未取证**；§5.5 只给机制，不给该插件的结论。
5. `dsh-llm-pi-ai` 等同源适配器的 `systemPromptUpdate` 处理只看了两处调用点，未逐个适配器比对。
6. 本机 lsp/office/mcp 等工具的实际 section 文本未逐条读取，§2.2 的「常量文本」结论只抽样了 `tool-bash`。
