# Claude Code / Anthropic harness 九轴机制拆解

- **取数日期**：2026-12-11（Asia/Hong_Kong），本文所有链接均在该日实际拉取（`docs.claude.com/en/...` 已 302 到 `code.claude.com/docs/en/...`，正文链接统一用后者，实际以 `<page>.md` 变体拉取）。
- **版本快照**：Claude Code CHANGELOG 最新条目 **2.1.345（2026-12-10）**；文档中大量行为标注了 `v2.1.xxx` 门槛，与该版本区间一致。
- **与 00a 的关系**：`00a-claude-highlights.md` 是亮点与"值得抄的候选"；本文是细节层，按九个机制轴给机制、参数、代价与证伪条件。两文共用同一套来源分级，冲突时以本文的一手引用为准。
- **来源分级**：`一手` = Anthropic 官方文档 / 官方工程博客 / 官方访谈记录；`二手` = 社区逆向（标明版本）、trace 分析、第三方整理。二手证据只用于"官方未文档化但影响机制判断"的空白处。
- **三态标记**：`有资料支撑` / `推断`（写清推翻条件）/ `未闭合`（见文末清单）。
- **阶段约束**：Claude Code 无公开源码，本文不读实现源码；二手逆向量（社区从 Bun 单文件产物切模块）只作证据，不当结论。

---

## 轴 1｜系统提示词与上下文构建

### 机制

**① 请求按"变化频率"分三层**（一手）。缓存按前缀精确匹配，"前缀里任何一处变化都会重算它之后的全部内容"，且"没有 per-file 或 per-segment 缓存"：

| 层 | 内容 | 何时变化 |
|---|---|---|
| System prompt | 核心指令、工具定义 | 已加载工具定义集合变化时 |
| Project context | CLAUDE.md、auto memory、unscoped rules | 会话开始，或 `/clear`、`/compact` 之后 |
| Conversation | 你的消息、Claude 的回复、工具结果 | 每一轮 |

（来源：[prompt-caching](https://code.claude.com/docs/en/prompt-caching)）

**② CLAUDE.md 与 output style 不在 system prompt 里**（一手）。官方术语表明确："CLAUDE.md 文件与 output style 的指令不属于 system prompt，Claude Code 以 system reminder 的形式在对话里传递它们"；在 API 请求日志里它们"包在 user message 内的 `<system-reminder>` 标签中，或在部分模型上是独立的 `system` role 消息"。（[glossary#system-reminder](https://code.claude.com/docs/en/glossary)、[agent-sdk/modifying-system-prompts](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts)）

**③ system reminder 是"注入总线"**（一手）。以下内容都以 reminder 进入对话而非 system prompt：CLAUDE.md、output style 指令、commit/PR attribution、hook 的 `additionalContext`、可用 skill 名单、可用 subagent 名单、任务清单催促、文件已变更提示。（同上）

**④ SDK 的三种起手式**（一手）：`minimal default`（只覆盖 tool calling，**不含安全指令**）/ `claude_code` preset（CLI 用的那套，含工具用法与安全说明）/ 自定义字符串（只发你写的）。`append` 只在 preset 后追加、"Nothing is removed"。官方还提醒：自写 system prompt 时要自己补一句"应用会在对话里加 system reminder"，否则模型会把 CLAUDE.md 内容当成用户输入。（同上）

**⑤ 子代理有自己的 system prompt**（一手）："the agent's own prompt plus environment details that Claude Code appends, **not the Claude Code system prompt**"；但 CLAUDE.md 全层级（managed/user/project/local/AGENTS.md）照传，可用 `omitClaudeMd` 关掉（Explore/Plan/web-fetch 默认跳过）。（[sub-agents](https://code.claude.com/docs/en/sub-agents)）

**⑥ 装配有账可查**（一手）：会话开始前的示意账（**均为官方标注"illustrative"的示意值**）——system prompt 4,200 / auto memory 680 / 环境信息 280 / MCP tool names 120 / skill descriptions 450 / 用户级 CLAUDE.md 320 / 项目 CLAUDE.md 1,800 token；`/context` 看实际分类账，fullscreen 下 `/context all` 出 per-file 明细。（[context-window](https://code.claude.com/docs/en/context-window)）

**⑦ MCP 工具定义默认不进上下文**（一手）：经 tool search 只加载 tool names 与 server instructions，直到模型真的用到某个工具。（[how-claude-code-works](https://code.claude.com/docs/en/how-claude-code-works)）

**⑧ 二手补充（v2.1.287）**：装配函数返回 6 个静态块 + 约 27 个动态块，每块有名、可为 `null`（=不注入，不是空串），按 `shared`/`session` 两个缓存域分组，用一行哨兵 `__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__` 切静态段与动态段；块名进缓存 key 与遥测。（[claude-code-re](https://github.com/louisyeaaah/claude-code-re)，二手/非官方，单一来源、无第二方交叉验证）

### 代价

> **代价**：把指令塞进 conversation 层换来"改 CLAUDE.md 不必改 system prompt"的灵活性，但也意味着**指令会随压缩被摘要掉**（只有 project-root CLAUDE.md 与 unscoped rules 会在压缩后从磁盘重载），于是"规则写在哪一层"变成一条隐性的、官方只用一张表间接交代的设计约束；同时模型必须被额外告知"这些标签是 harness 注入的"，否则会把注入内容误当用户指令。

### 推断

- **推断 1**：CLAUDE.md 走 reminder ⇒ 它的 token 落在 conversation 层而非 system prompt 层，因此修改 CLAUDE.md 不应击穿 system prompt 缓存。**推翻条件**：抓到一次请求日志显示 CLAUDE.md 内容出现在 `system` 字段且发生在会话中途修改之后。
- **推断 2**（两处官方叙述的张力）：[prompt-caching](https://code.claude.com/docs/en/prompt-caching) 把 "Project context（CLAUDE.md…）" 列为**独立缓存层**，而 [glossary](https://code.claude.com/docs/en/glossary) 说它以 reminder 注入 conversation。两者可能只是"同一件事在缓存视角与消息视角下的两种描述"（即 reminder 被放在会话最前并单独标记缓存断点）。**判定所需的证据**：一次带 `cache_control` 断点的原始请求体。现状：`未闭合`。

---

## 轴 2｜上下文压缩（compact）

### 机制

**① 触发点是"模型级窗口"，不是固定比例**（一手）：

| 情形 | 触发点 |
|---|---|
| 默认 | 到达模型上下文上限 |
| Sonnet 4.6 / Opus 4.6 未开 extended context | 200K 边界 |
| `CLAUDE_CODE_DISABLE_1M_CONTEXT=1`（原生 1M 模型） | 200K 边界 |
| 原生 1M 模型（Fable 系、Sonnet 5+、Haiku 5.5、Opus 4.7+）默认 `auto` | 窗口 400K，**实际在约 367K 触发** |
| `/autocompact 1M` | 窗口 1M，**实际在约 967K 触发** |

（来源：[model-config#default-auto-compact-thresholds](https://code.claude.com/docs/en/model-config)）

**② 五级可配置**（一手）：`/autocompact <size>`（按模型存进 `modelSettings`，v2.1.288 前是全局 `autoCompactWindow`）/ 设置文件 `autoCompactWindow` / 启动参数 `--autocompact` / 环境变量 `CLAUDE_CODE_AUTO_COMPACT_WINDOW`（优先级最高）/ 子代理 frontmatter `autoCompactWindow`。另有 `idleCompaction`：会话空闲也会压。（[model-config](https://code.claude.com/docs/en/model-config)、[sub-agents](https://code.claude.com/docs/en/sub-agents)）

**③ 压缩后"什么活下来"是有清单的**（一手，这条对 dsh 最有参考价值）：

| 机制 | 压缩后 |
|---|---|
| system prompt + output style | 继续生效 |
| 项目根 CLAUDE.md、unscoped rules | 从磁盘重载 |
| auto memory | 从磁盘重载 |
| skill descriptions | 按当前 skills 重建（需 v2.1.304+） |
| git status 快照 | 若会话开始时就有，重读一份新的 |
| plan mode 里写的 plan | 从磁盘重载 |
| `paths:` 限定的 rules、子目录 CLAUDE.md | **按需重载**（不会自动回来） |
| Claude 读过/改过的文件 | 给回**最多 5 个最近修改**的文件：要么文本，要么只给路径（如 >5,000 token 的文件） |
| 已调用的 skill 正文 | 按 per-skill 与总量上限回灌，最老的先丢；截断保留文件开头 |
| 后台命令 / 后台子代理 | 继续跑，并提醒模型哪些还在跑，避免重复启动 |
| 早前 hook 加进来的上下文 | **随对话一起被摘要**（不重建） |
| `SessionStart` 且 source=`compact` 的 hook | 运行并把输出加进压缩后的上下文 |

（来源：[context-window#what-survives-compaction](https://code.claude.com/docs/en/context-window)）

**④ 手工路径与"带焦点压缩"**（一手）：`/compact focus on the auth bug fix`；在 CLAUDE.md 里加 "Compact Instructions" 段；`/rewind` 里选"Summarize from here / up to here"（部分压缩而不是全压）。（同上）

**⑤ 平台侧另一条路：清理而不是摘要**（一手）。`clear_tool_uses_20250919`（默认 `trigger` 100,000 input tokens、`keep` 3 个最近 tool use、可选 `clear_at_least` / `exclude_tools` / `clear_tool_inputs=false`）与 `clear_thinking_20251015`（按模型类决定保留全部 thinking 还是只保留当前 turn）。官方明确两条缓存后果：清 tool result **会击穿前缀缓存**，"所以一次清够多的 token 才划算"（→ `clear_at_least`）；thinking 被保留时缓存不失效，被清时在清理点失效。（[context-editing](https://platform.claude.com/docs/en/build-with-claude/context-editing)）

**⑥ 熔断**（一手）：若某次压缩"成功"但立刻又被单个文件/工具输出打满，"Claude Code 停止重试以避免把 API 调用浪费在没有进展的循环上"，报 `Autocompact is thrashing: the context refilled to the limit…`（[troubleshooting](https://code.claude.com/docs/en/troubleshooting)）。

**⑦ 二手补充（v2.1.287）**：auto-compact 阈值 = 有效窗口 − 13000，分 warn/compact/blocked 三档；另有三条独立路径 `microcompact`（空闲 + 工具调用规模，参数 `{minIdleSeconds:3900, keepToolUses:5, clearAtLeastTokens:20000, triggerToolUsesBelowCount:3, minTriggerToolUses:20}`，把 tool_result 替换为 `[Old tool result content cleared]`）与 `reactive compact`（收到 prompt-too-long 后丢消息重试 ≤3 次）；摘要提示词四段可插拔（禁工具的 CRITICAL 段 + 主体 + `<analysis>` 脚手架 + 末尾 REMINDER），并按"缓存前缀"切分而非按时间均分。（[claude-code-re](https://github.com/louisyeaaah/claude-code-re)，二手/非官方）

### 代价

> **代价**：压缩要丢的恰好是"会话早期的详细指令"，官方把补救责任交回使用者（把规则放 CLAUDE.md、写 "Compact Instructions" 段、用 `/compact focus`）；而**规则写在哪一层直接决定它能不能活过压缩**——`paths:` 限定的 rules 和子目录 CLAUDE.md 会被摘要掉，想要"永远在"只能放进项目根 CLAUDE.md。清理型压缩还要额外付一次缓存重写成本，于是"什么时候清"变成"清得够不够多"的算术题。

---

## 轴 3｜agent loop 的迭代与终止

### 机制

**① 循环的定义只有一句**（一手）："LLMs autonomously using tools in a loop"；Claude Code 把它叙述成三个混合的阶段 gather context → take action → verify results，模型"根据上一步学到的东西决定下一步要做什么"。（[effective-context-engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)、[how-claude-code-works](https://code.claude.com/docs/en/how-claude-code-works)）

**② 循环的规范形态是 `stop_reason` 驱动的 while**（一手，平台侧）：

1. 发请求（带 `tools` + user message）
2. 返回 `stop_reason: "tool_use"` 与一个或多个 `tool_use` block
3. 执行，格式化成 `tool_result`
4. 下一条请求 = 原消息 + assistant 回复 + 一条只含 tool_result 的 user message
5. `stop_reason` 仍是 `tool_use` 就回到 2

退出条件是"任何其他 stop reason"：`end_turn` / `max_tokens` / `stop_sequence` / `refusal`。（[how-tool-use-works](https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works)）

**③ 服务端工具自带上限与续跑语义**（一手）：`web_search` / `web_fetch` / `code_execution` / `tool_search` 在 Anthropic 侧跑自己的 loop，撞到迭代上限时返回 `stop_reason: "pause_turn"`，"重发对话（含这条 paused 响应）让模型接着做"。（同上）

**④ Claude Code 的终止信号是分层的**（一手，除非另标）：

| 终止/中断 | 语义 | 来源 |
|---|---|---|
| 模型不再产出 tool_use | 常态结束，turn 结束 | 平台侧规范 |
| 子代理 `maxTurns` | 到上限即停，输出**标记为 partial**，可 resume 续跑 | [sub-agents](https://code.claude.com/docs/en/sub-agents) |
| Stop hook 连续续跑 **8 次**封顶 | "after stop hooks have continued the turn eight times in a row, Claude Code overrides the next block and ends the turn"；可用 `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` 提高 | [hooks](https://code.claude.com/docs/en/hooks) |
| 压缩 thrashing | 连续几次"压缩后立刻打满"→ 停止 auto-compact 并报错（上下文维度的熔断，不是 loop 退出） | [troubleshooting](https://code.claude.com/docs/en/troubleshooting) |
| 用户中断 | `Esc` 取消正在跑的 tool call；排队消息在**当前 tool 批次结束后、同一 turn 内**被读取 | [how-claude-code-works](https://code.claude.com/docs/en/how-claude-code-works) |
| `EndConversation` 工具 | 极窄：持续滥用且警告无效，或用户明确要求并确认 | [tools-reference](https://code.claude.com/docs/en/tools-reference) |
| 权限拒绝 | **不退出 loop**，只否决该次调用（模型下轮可换做法） | [permissions](https://code.claude.com/docs/en/permissions) |

**⑤ 每一步都要拿环境里的 ground truth**（一手，设计原则）：官方强调执行期间"each step 从环境获得 ground truth（工具结果或代码执行）"来评估进展，并"常设停止条件（如最大迭代数）以保持控制"——注意这句在 2024-12 的博客里是**通用建议**，Claude Code 自己是否给主 loop 设了迭代上限，一手文档里查不到。（[building-effective-agents](https://www.anthropic.com/engineering/building-effective-agents)）

**⑥ 任务追踪工具是"按模型代际裁剪"的**（一手）：`TaskCreate/TaskGet/TaskUpdate/TaskList`（或 `TodoWrite`）默认**只**在 Opus 4.7、Sonnet 4.6、Haiku 4.5 及更早模型上提供；更新的模型上 Claude Code 直接不给，理由是"On newer models, Claude keeps track of multi-step work without a written checklist, and the tools' definitions and reminders take up context"。（[tools-reference#task-tool-availability](https://code.claude.com/docs/en/tools-reference)）

### 代价

> **代价**：主 loop 没有文档化的硬迭代上限，成本控制被外包给"模型的判断 + 用户中断 + hook 熔断"；而 Substop 的 8 次续跑上限本身是一把双刃——它防住了"hook 把 turn 无限续命"，同时也给合法的长任务续跑设了天花板。任务清单这种"自检脚手架"还被按模型撤掉，等于把 loop 的稳定性押在模型代际上。

### 推断

- **推断 3**：Claude Code 主会话没有全局 `maxTurns`/迭代上限，只有子代理有。依据：`settings-reference` 全表无对应键、`sub-agents` 明确只对子代理定义 `maxTurns`、官方对 loop 的"最大迭代数"建议出现在通用博客而非产品文档。**推翻条件**：在 `settings-reference` / `env-vars` 里发现任何"主会话轮次上限"的键，或官方文档出现"Claude Code stops after N turns"。

---

## 轴 4｜工具定义与调用协议

### 机制

**① 工具按"代码在哪跑"分三类**（一手）：

| 类别 | 例子 | 谁执行 | 结果如何回传 |
|---|---|---|---|
| user-defined（客户端执行） | 你自己的工具 | 你的应用 | 下一条 user message 里的 `tool_result` |
| Anthropic-schema（客户端执行） | `memory`、`bash`、`text_editor`、`computer`、`browser` | 你的应用 | 同上。官方给的理由：这些 schema 是"trained-in"的，"模型调用得更可靠、从错误里恢复得更优雅" |
| server-executed | `web_search`、`web_fetch`、`code_execution`、`tool_search` | Anthropic | 你**不用**构造 `tool_result`；响应里是 `server_tool_use` block |

（来源：[how-tool-use-works](https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works)）

**② 回传的硬约束**（一手）：每个 `tool_use` 必须有**恰好一个** `tool_result`，用 `tool_use_id` 匹配；所有 `tool_result` 必须放在同一条 user message 里、且**排在文本内容之前**；没执行的调用也要回一个 `is_error: true` + 简短说明。并发的多个结果必须"all together in the next user message"。（[parallel-tool-use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/parallel-tool-use)）

**③ Schema 可以硬约束**（一手）：`strict: true` 用 grammar-constrained sampling 保证 input 符合 JSON Schema（例：`passengers: 2` 而不是 `"two"`）；注意 JSON schema 只缓存 24 小时。（[strict-tool-use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/strict-tool-use)）

**④ 流式**（一手）：`tool_use` 的 input 可以增量流式（fine-grained tool streaming）；流内可能直接出现 `overloaded_error` 事件（HTTP 529 的流内形态）。（[fine-grained-tool-streaming](https://platform.claude.com/docs/en/agents-and-tools/tool-use/fine-grained-tool-streaming)、[streaming](https://platform.claude.com/docs/en/build-with-claude/streaming)）

**⑤ Claude Code 的具体工具行为（一手，细节都在 tools-reference）**：

| 工具 | 关键行为 |
|---|---|
| `Edit` | **精确字符串替换**：`old_string` 必须逐字命中、必须唯一，否则要么给更长上下文，要么 `replace_all: true`；文件在读过之后被改过但 `old_string` 仍唯一命中则允许编辑，并在结果里提示"文件还有其他改动" |
| `Read` | 超 token 上限 → 返回首页 + `PARTIAL view` 提示 + `offset`/`limit` 用法；超 256 KB → 直接报错要求分段读；`.ipynb` 全 cells（>256 KB 报错，>100 MB 拒绝） |
| `Bash` | 成功内联 ~30,000 字符（超了给落盘路径 + 预览）；失败内联 ~10,000 字符的头尾摘要；`BASH_MAX_OUTPUT_LENGTH` 上限 150,000，`bashOutputMaxChars` 上限 128,000 |
| `Glob` | 结果按修改时间排序、**上限 100 个文件**，命中上限时给截断标记 |
| `Grep` | 基于 ripgrep 语法；`offset` 越界返回 `No entries at this offset`（防"误判为无匹配"） |
| `WebSearch` | 交互会话**上限 200 次**，主会话与子代理共享额度 |

（来源：[tools-reference](https://code.claude.com/docs/en/tools-reference)）

**⑥ 单次工具响应有总预算**（一手）："For Claude Code, we restrict tool responses to 25,000 tokens by default." 且截断与错误文案都要"steer the agent"，错误响应要写成"具体、可执行的改进"而不是错误码或 traceback。（[writing-tools-for-agents](https://www.anthropic.com/engineering/writing-tools-for-agents)）

**⑦ 描述即提示词**（一手）：Todo 工具的描述从约 9,100 字符的"何时使用 + 示范"压成一句描述 + `pending|in_progress|completed` 枚举 + 一条规则（"同时只有一个 in_progress"）；`ResponseFormat` 两档把 206 token 的响应压到 72 token。（[new rules of context engineering](https://claude.dev/blog/the-new-rules-of-context-engineering-for-claude-5-generation-models/)、[writing-tools-for-agents](https://www.anthropic.com/engineering/writing-tools-for-agents)）

### 代价

> **代价**：协议要求"每个 `tool_use` 必须有对应 `tool_result`、且全部挤在一条 user message 的前部"——即使你选择不执行，也必须造一个 `is_error` 结果，于是"跳过"在协议层被建模成"失败"；任何做消息压缩、裁剪、重排的实现，都必须在结构上保住"结果成组 + 置前"这条约束，否则模型侧行为会退化（这点属推断，见推断 4）。另一头，25k token 的响应预算把"信息完整性"变成可配置项：调大就吃上下文，调小就逼出更多往返。

### 推断

- **推断 4**：把 `tool_result` 拆散到多条消息、或在结果前插入文本，会让模型对工具结果的解析质量下降。**推翻条件**：官方文档明确允许拆散，或在实测中拆散后无差异。

---

## 轴 5｜并行工具调用

### 机制

**① API 侧默认开、只能从 `tool_choice` 里关**（一手）：并行调用"on by default"；关闭方式是在 `tool_choice` 对象里设 `disable_parallel_tool_use: true`（**不是**顶层参数）。语义随 `tool_choice` 类型变化：`auto` 下关掉 = 每轮最多一个调用；`any`/`tool` 下关掉 = 恰好一个。（[parallel-tool-use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/parallel-tool-use)）

**② 执行顺序是客户端的责任**（一手）：API 不规定顺序，可以 `Promise.all` / 串行 / 混合；但"如果因为前一个失败而没跑后面的，仍要为它回 `is_error: true`"，且"Claude 会在下一轮重新发起这个调用"。官方建议在 system prompt 里写一句"Only batch tool calls that are independent of each other"来减少依赖型调用被凑成一批。（同上）

**③ Claude Code 把"批"做成一等事件**（一手）：`PostToolBatch` hook 的触发时机是"a full batch of parallel tool calls resolves, before the next model call"——这是官方文档中最明确承认“存在批（batch）概念”的地方之一，它给了一个“批次结束后、下一轮模型调用前”的拦截点。（[hooks](https://code.claude.com/docs/en/hooks)）

**④ 并发上限**（一手）：子代理"by default, at least 20 subagents can run at once"，`CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` 可调；撞上限报 `Concurrent subagent limit reached`，并**明确告诉模型不要重试**。（[sub-agents](https://code.claude.com/docs/en/sub-agents)）

**⑤ 二手：并发安全性是工具上的显式布尔**（v2.1.287）：工具对象字段含 `isReadOnly()` 与 `isConcurrencySafe()`，两者独立；`Read/Glob/Grep/WebFetch/WebSearch` 都是 `RO=CS=true`；`Bash` 动态判定（`isConcurrencySafe` 直接委托 `isReadOnly`）；`Edit/Write/NotebookEdit` 两者都不声明，落到逐文件权限判定。（[claude-code-re](https://github.com/louisyeaaah/claude-code-re)，二手/非官方）

### 代价

> **代价**：并行把"执行顺序"和"结果顺序"解耦，错误归因随之变难——一个批次里谁先失败只能靠逐个 `PostToolUseFailure` 事件还原；而并发写的安全性**不在 harness 里**：它靠上层纪律（worktree 隔离、或"同一批文件一次一个"的提示词约定），harness 本身不提供事务语义。子代理并发上限还会以"硬报错"形式出现，等于把"排队"这件事推给调用方。

### 推断

- **推断 5**：Claude Code 只把 concurrency-safe 的工具放进同一批并行执行，写类工具落回逐文件判定（因此同批出现多个 Edit 时应被串行化或分文件放行）。依据：二手逆向的两个布尔字段 + Bash 的动态判定 + `PostToolBatch` 的存在。**推翻条件**：观测到同一批里多个写类工具被真正并行执行且未做文件冲突检查。

---

## 轴 6｜错误处理与重试

错误分两层：**传输层**（API / 流）与**工具层**（工具执行与权限）。两层的最优策略不同，Claude Code 的取舍也不同。

### 机制（传输层，一手）

- **总预算**：暂时性失败"重试最多 10 次，指数退避"；`CLAUDE_CODE_MAX_RETRIES` 默认 10、上限 15。529 的退避起始 500 ms、上限 32,000 ms（`CLAUDE_CODE_OVERLOADED_RETRY_BASE_DELAY_MS` / `..._MAX_DELAY_MS`）。（[errors#automatic-retries](https://code.claude.com/docs/en/errors)）
- **幂等红线（最重要的一条）**：一旦 Claude 已经产出了文本块**或**工具调用，中途的 server error / 断流 / 停滞**不再重试**，官方理由原文："because that could execute the same tool calls twice"。处理方式是保留已完成内容、执行已完成的工具调用、从它们的结果继续这一轮。（同上）
- **上下文超限**：不是直接报错，而是"用更小的 `max_tokens` 重试"；两种情况停止重试改为压缩——怎么减都装不下，或 `max_tokens` 已减到底。（同上）
- **"声称在调工具但没有 tool call"**：重试时主动要求模型给出 tool call，最多 2 次；两次都失败则报 `The model's tool call could not be parsed (retry also failed).` 并结束本轮（v2.1.307 前是重试 1 次）。（同上）
- **明确不重试**：TLS 证书校验失败（直接报，让人去修证书）、组织策略拒绝（`API Error:` 带拒绝信息，且**不切 fallback 模型**，因为"denial 是关于请求内容的，不是关于模型的"）、Bedrock 异常 content-type、流后 body 无 message。（同上）
- **无人值守档**：`CLAUDE_CODE_RETRY_WATCHDOG=1` 让 429/529 越过 `MAX_RETRIES` 持续重试，并遵守 `x-should-retry: false`；`CLAUDE_CODE_RETRY_WATCHDOG_MAX_WAIT_MS` 等给等待设上限。（同上）
- **模型降级**：primary 模型过载/不可用/非可重试 server error 时可切 fallback 链；但认证、计费、限流、请求过大、传输错误与"组织策略拒绝"**从不触发**切换。（[model-config#fallback-model-chains](https://code.claude.com/docs/en/model-config)）
- **MCP 连接**：远端 server 掉线后"最多重连 5 次，指数退避，1 s 起逐次翻倍"。（[mcp](https://code.claude.com/docs/en/mcp)）
- **失败事件化**：`StopFailure` hook 带 `error` 枚举（`rate_limit` / `authentication_failed` / `server_error` / `max_output_tokens` / …，HTTP 529 归入 `server_error`，并带 `429 Too Many Requests` 这类 detail）。（[hooks](https://code.claude.com/docs/en/hooks)）

### 机制（工具层）

- **错误即提示词**（一手）：截断与校验错误要写成"具体、可执行的下一步"，甚至给出正确格式示例。（[writing-tools-for-agents](https://www.anthropic.com/engineering/writing-tools-for-agents)）
- **权限拒绝是"反馈"不是"错误"**（一手）：`PreToolUse` hook 拒绝后，"denial 成立、模型收到原始的拒绝消息"；`PermissionDenied` hook 可以用 `hookSpecificOutput.retry: true` **显式**告诉模型"可以重试这个调用"，反过来若不返回就是不许重试。（[hooks](https://code.claude.com/docs/en/hooks)）
- **子代理的 API 错误分前后台**（一手）：前台——若已有文本输出，Agent 工具返回该部分输出 + "被截断未完成"的说明；若没有任何输出或只有 tool call，则失败为 `Agent terminated early due to an API error`。后台——子代理标记 failed，结束时把 API 错误与最后输出一起发给 Claude。（[sub-agents](https://code.claude.com/docs/en/sub-agents)）
- **并发超限**：错误消息里直接写"不要重试"。（同上）
- **二手补充**：reactive compact 丢消息重试 ≤3 次；"同一失败方案最多重试一次"写在给 worker 的提示词里。（[claude-code-re](https://github.com/louisyeaaah/claude-code-re)，二手/非官方）

### 代价

> **代价**：整套策略把"重试"和"副作用"绑死——为了不重复执行工具，宁可在半途结束一轮并让模型从半成品继续，**turn 的原子性被主动放弃**（换来的是"工具最多执行一次"）。同时 10 次重试 + 32 s 级退避意味着一次坏网络可能耗掉几分钟，于是又需要 `API_TIMEOUT_MS`、首字节超时、watchdog 这一串旋钮来兜；这些旋钮的默认值对交互会话合理，对 CI 则要靠环境变量重配。

---

## 轴 7｜权限与沙箱

### 机制

**① 六步流水线，顺序固定**（一手）：`hooks → deny rules → ask rules → permission mode → allow rules → canUseTool 回调`。规则内部顺序是"deny, then ask, then allow"，**第一个命中即决定，且规则的具体性不改变顺序**（`Bash(aws *)` 的 deny 压得住更细的 `Bash(aws s3 ls)` allow）。"返回 allow 的 hook 不会跳过 deny/ask 规则"；"exit code 2 的 hook 在规则评估之前终止调用"，因此**阻塞型 hook 也压得住 allow 规则**。（[agent-sdk/permissions](https://code.claude.com/docs/en/agent-sdk/permissions)、[permissions](https://code.claude.com/docs/en/permissions)）

**② 模式是"前置状态"，不是规则**（一手）：`auto`（分类器审）/ `manual` / `acceptEdits` / `plan` / `dontAsk`（把每个本该询问的调用自动拒绝）/ `bypassPermissions`。auto 的默认 classifier 是 **Claude Sonnet 5**，`CLAUDE_CODE_AUTO_MODE_MODEL` 可换（v2.1.302+）；v2.1.283+ 起是交互终端与 VS Code 的默认起始模式。plan mode 下文件编辑工具通常被挡，但"planning 期间跑的 shell 命令仍可能改文件"（官方明说）。（[permission-modes](https://code.claude.com/docs/en/permission-modes)）

**③ 沙箱是给 Bash 的 OS 级边界，不替代权限**（一手）：

| 维度 | 机制 |
|---|---|
| 平台 | macOS 用内置 **Seatbelt**；Linux/WSL2 用 **bubblewrap + socat**（缺依赖时 `/sandbox` 的 Dependencies 页会列出来） |
| 文件系统 | 限制到指定目录；受保护路径、关键路径删除仍走常规权限流 |
| 网络 | 沙箱内**没有直连路由**：Linux 走独立 netns，macOS 由 Seatbelt 只放行到本机 proxy；proxy 通过 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` 注入，按 hostname 比对 `allowedDomains`（**初始为空**）/ `deniedDomains` |
| TLS | 内置 proxy **默认不终止、不检查 TLS**（这是官方列出的 security limitation）；`network.tlsTerminate`（实验）才会终止 TLS，`mask` 凭据需要它 |
| 出网协议 | UDP、HTTP/3 over QUIC、ICMP（如 `ping`）**出不去**；忽略 proxy 变量的工具（plain `ssh`、多数数据库驱动）即使域名被允许也连不上 |
| SSRF 防护 | hostname 过白名单后还要解析，若只解析到本地地址（`127.0.0.1`、`169.254.169.254` 云元数据、本机地址）则拒绝；`localhost`/`*.localhost` 例外 |
| 两种模式 | `auto-allow`（沙箱内命令直接放行）vs `regular permissions`（沙箱内也走常规提示）；即使 auto-allow，deny 规则命中的命令形式、关键路径 `rm`、内容级 ask 规则仍生效 |
| 硬锁 | `strictAllowlist`（白名单外一律拒，不再提示）、`allowManagedDomainsOnly`（只认 managed 设置里的白名单），且写进仓库级 settings 无效 |
| 逃逸口 | `unsandboxed retry`（沙箱内失败后请求在沙箱外跑，匹配的 allow 规则同样放行）、`excludedCommands`；strict sandbox mode 可关掉 retry |

（来源：[sandboxing](https://code.claude.com/docs/en/sandboxing)；以上全部为一手）

**④ auto mode 与沙箱的耦合**（一手）：auto mode + 沙箱时，命令可以**在命令自身上携带本次需要的主机名**（域名 / `*.通配` / IP，可带 `:port`），由分类器连同命令一起审；批准的清单只对那一条命令、那一次运行有效，不写进会话或设置（v2.1.271+）。（同上）

**⑤ 权限语义的边界案例**（一手）：`allowed_tools` 在 `bypassPermissions` 下**不构成约束**；被 allow 命中的调用**永远不会进 `canUseTool`**（放在回调里的自定义校验会被静默绕过）；`Bash` 有一批内置只读命令（`ls`/`cat`/`grep`/`find`/只读 git 等）在所有模式下不询问，且"这个集合不可配置"。（[permissions](https://code.claude.com/docs/en/permissions)、[agent-sdk/permissions](https://code.claude.com/docs/en/agent-sdk/permissions)）

### 代价

> **代价**：安全边界被拆成四套语义——OS 沙箱（只管 Bash）、权限规则（管所有工具）、分类器（管不确定的动作）、提示词（管模型意图）。任何两处语义不一致就会留下"文档说拦、实际放行"的缝（`bypassPermissions` 下 `allowed_tools` 失效、进程内 `WebFetch` 不受沙箱约束、默认不检查 TLS 都属于这类缝）。而 auto mode 把"是否安全"变成概率判断，回归只能靠 red team 与 eval，无法用单元测试证伪。

### 推断

- **推断 6**：Claude Code 的 sandbox 与 permission 是"AND"关系而非"OR"——沙箱只决定命令能否联网/写盘，是否执行仍由权限流水线决定。依据：官方"Sandboxed commands still go through the regular permission flow unless you choose auto-allow mode"。**推翻条件**：发现某类命令在沙箱开启后跳过权限流水线（除 auto-allow 模式外）。

---

## 轴 8｜子代理与任务分解

### 机制

**① 并行有五种形态，协调者不同**（一手）：subagents（一个会话内派活）/ agent view（你派、后台跑）/ agent teams（Claude 计划+派+监督，实验性、默认关）/ projects（云端 threads，跨天）/ dynamic workflows（脚本持有计划，跑很多 subagent 并交叉校验）。（[agents](https://code.claude.com/docs/en/agents)）

**② 子代理的隔离是"上下文级"的**（一手）：

- 初始上下文 = 自己的 system prompt（+环境细节）+ 委派消息 + 完整 CLAUDE.md 层级 + git status 快照 + 预载 skill + 兄弟名单（仅当它有 `SendMessage` 且存在其他命名 agent）。
- **不传**：主对话历史、已调用 skill、已读文件、output style、主会话的 auto memory、父的窗口大小（窗口由子代理自己的模型决定）。
- `fork` 例外：继承整段对话，并**强制继承父模型**（`model` 参数被忽略）。
- 工具是子集：只读角色可以三层钉死（`disallowedTools` + 正文 READ-ONLY 段 + 装配层 `omitClaudeMd`）。

（来源：[sub-agents](https://code.claude.com/docs/en/sub-agents)）

**③ 任务分解的两套工具互斥且按模型裁剪**（一手）：`TaskCreate/TaskGet/TaskUpdate/TaskList`（可寻址）与 `TodoWrite`（整表替换）二选一（`CLAUDE_CODE_ENABLE_TASKS=0` 时退回 `TodoWrite`）；默认只给 Opus 4.7 / Sonnet 4.6 / Haiku 4.5 及更早模型，新模型不给（理由见轴 3）；后台会话与云会话**在所有模型上都给**。子代理只有在你这个会话有时才有。（[tools-reference](https://code.claude.com/docs/en/tools-reference)）

**④ 结果回传与续跑**（一手 + 二手）：父代理拿到子代理的 summary 与 agentId；`SendMessage` 可以按 id/name 续跑，续跑保留完整历史（含此前工具调用、结果、推理），并可以复用原来的 prompt cache；撞 `maxTurns` 的输出标 partial 且可续。二手补充：spawn 的返回体只有 `status`/`agentId`/`outputFile`，结果以 `<task-notification>`（含 `task-id`/`status`/`summary`/`result`/`usage`）经 user-role 消息回传，并加 `[SYSTEM NOTIFICATION - NOT USER INPUT]` 抬头。（[sub-agents](https://code.claude.com/docs/en/sub-agents)、[claude-code-re](https://github.com/louisyeaaah/claude-code-re)，二手）

**⑤ 隔离的物理形态**：`isolation: "worktree"` 给子代理独立 git checkout；agent view 派发的会话"在改文件前会先移进自己的 worktree"；agent teams **不做** worktree 隔离，官方要求"partition the work"让每个 teammate 拥有不同文件集。（[agents](https://code.claude.com/docs/en/agents)）

**⑥ 大任务再往上走一层**：dynamic workflows 用一段脚本编排大量子代理并交叉校验结果（"a codebase-wide audit, a 500-file migration, cross-checked research"）。（[workflows](https://code.claude.com/docs/en/workflows)）

### 代价

> **代价**：隔离换来了干净上下文，也换来了"父代理无法验证子代理做了什么"——验收只能落到产物（diff、文件、命令输出）；每个子代理还要重复读一遍 CLAUDE.md 与 git status，并行度越高这份重复开销越大。任务板在新模型上被撤掉，意味着"任务状态"的持久化责任回到会话或文件，跨会话只能靠 plan 文件与 memory 兜。

---

## 轴 9｜状态与记忆

### 机制

**① 会话持久化是"平铺 JSONL"**（一手）：每条消息、每个 tool use 与结果都写进 `~/.claude/projects/` 下的 plaintext JSONL，因此可以 rewind / resume / fork。`--continue`/`--resume` 用**同一 session ID 追加**，`--fork-session`/`/branch` **拷贝历史到新 ID**。官方明确警告：同一 session 在两个终端 resume 会写同一个文件，"其中一边的消息可能缺失"。（[sessions](https://code.claude.com/docs/en/sessions)、[how-claude-code-works](https://code.claude.com/docs/en/how-claude-code-works)）

**② checkpoint 是文件级快照，与 git 无关**（一手）：自动跟踪 Claude 的文件编辑；**一个会话保留最近 100 个 checkpoint 的快照**；随对话保存（resume 后仍能 `/rewind`）；默认约 30 天后被 retention sweep 删除（`cleanupPeriodDays`），过期后再 rewind 会报 `No files were restored`；只覆盖文件改动，**远端副作用（数据库/API/部署）不可回滚**；symlink/hardlink 文件在 restore 时跳过。（[checkpointing](https://code.claude.com/docs/en/checkpointing)）

**③ rewind 有四种粒度**（一手）：Restore code / Restore conversation / Restore both / **Summarize from here 或 up to here**（也就是"局部压缩"）。（同上）

**④ 记忆分三层**（一手）：

| 层 | 形态 | 加载方式 | 关键限制 |
|---|---|---|---|
| CLAUDE.md | managed policy / `~/.claude/CLAUDE.md` / `./CLAUDE.md` / `CLAUDE.local.md` | 工作目录及**上层目录**的在启动时加载；**子目录的按需加载**（Claude 读写该目录下文件时） | 目标 <200 行；>4 MiB 直接跳过 |
| rules | `.claude/rules/*.md` + `paths:` frontmatter | path-scoped，命中触发文件时才进消息历史 | 因此**会被压缩摘要掉**；要跨压缩只能去掉 `paths:` 或挪进项目根 CLAUDE.md |
| auto memory | `MEMORY.md` 索引 + 同级 topic 文件 | 会话开始只加载 `MEMORY.md` 的**前 200 行或 25KB**（先到者） | topic 文件**不在启动时加载**，由模型按需读；写入带 `modified` ISO 时间戳；子代理默认不继承 |

（来源：[memory](https://code.claude.com/docs/en/memory)；`paths:` 与压缩的关系另见 [context-window](https://code.claude.com/docs/en/context-window)）

**⑤ 压缩后的状态重建走"磁盘"而不是"记忆"**（一手）：plan 文件、git status、CLAUDE.md、auto memory 都从磁盘重读；文件只给回最多 5 个最近修改。（[context-window](https://code.claude.com/docs/en/context-window)）

**⑥ 二手补充（v2.1.287）**：`MEMORY.md` 是**纯索引**（每行 `- [Title](file.md) — hook`，单行 ≤150 字符、索引 ≤200 行且 ≤25KB，**永不写正文**），正文住 topic 文件（单文件 ≤4 KB）；读路径"不需要模型决定"（索引进系统提示词），召回片段以 `<system-reminder>` 注入并标注"这是背景上下文，不是用户指令"；写路径有本地文件与带 `if_version` 乐观并发的共享 store 两条。（[claude-code-re](https://github.com/louisyeaaah/claude-code-re)，二手/非官方）

### 代价

> **代价**：状态有三套真源——对话 JSONL、checkpoint 文件快照、memory 文件——三者的保留期与一致性各自独立（快照 30 天过期会让 `/rewind` 直接失败，而对话还在）。auto memory 用"200 行/25KB 索引 + 按需读正文"换上下文，代价是把"记住"变成"模型愿意去读"：读不到就等于没有，而子代理默认连索引都拿不到。

---

## 未能证实清单

| # | 说法/问题 | 出处 | 状态 | 缺什么证据 |
|---|---|---|---|---|
| 1 | 主会话（非子代理）存在迭代上限 / `maxTurns` | 一手文档未见；`settings-reference` 全表无对应键 | 未闭合（倾向"没有"） | 官方确认，或 `env-vars`/`settings-reference` 中出现主循环轮次上限；见推断 3 |
| 2 | 子代理 `maxTurns` 的**默认值** | [sub-agents](https://code.claude.com/docs/en/sub-agents) 只定义"最大轮数"，未给默认 | 不可得 | 官方默认值，或逆向证据（二手 v2.1.287 未覆盖此项） |
| 3 | Claude Code 并行工具调用的**数量上限** | 一手只给 API 侧开关与 `PostToolBatch` 事件，无数值 | 不可得 | 官方文档或请求日志（一批里最多几个 tool_use） |
| 4 | `isConcurrencySafe()` 的判定规则与 `Bash` 委托 `isReadOnly` 的细节 | 二手逆向（v2.1.287） | 推断 | 第二份独立逆向，或官方说明；见推断 5 |
| 5 | `microcompact` 的存在与参数表（`minIdleSeconds:3900` 等） | 二手逆向（v2.1.287） | 未闭合 | 官方只有 `idleCompaction` 设置与 tool-result 清理的粗粒度说明 |
| 6 | auto-compact 阈值 = 有效窗口 − 13000（精确公式） | 二手逆向（v2.1.287） | 未闭合且**与一手口径不同** | 一手给的是"模型级窗口 + 约 367K / 约 967K 触发点"，"−13000"可能是另一个减法项（如 output/thinking 预留），需要请求日志验证 |
| 7 | CLAUDE.md 作为 system reminder 的注入位置（对话层）与 prompt-caching 把 Project context 列为独立缓存层，两者是否指同一件事 | [glossary](https://code.claude.com/docs/en/glossary) 与 [prompt-caching](https://code.claude.com/docs/en/prompt-caching) | 未闭合 | 一次带 `cache_control` 断点的原始请求体；见推断 2 |
| 8 | 沙箱"默认不检查 TLS"的实际影响面（能否看到明文、`mask` 凭据的强度） | [sandboxing](https://code.claude.com/docs/en/sandboxing) 列为 limitation，未量化 | 未闭合 | 官方威胁模型文档，或抓包验证 |
| 9 | Linux 沙箱的可选 seccomp 过滤是否默认启用 | [sandboxing](https://code.claude.com/docs/en/sandboxing) 提到"optional seccomp filter"与依赖检查，未给默认 | 不可得 | 官方默认值说明或 `--debug` 输出 |
| 10 | 主 loop 的"停止条件（最大迭代数）"在 Claude Code 里究竟怎么落地 | [building-effective-agents](https://www.anthropic.com/engineering/building-effective-agents)（2024-12，页首已注明工具landscape 变化） | 未闭合 | 该文为通用设计建议，不能当产品行为证据 |

---

## 附：本文引用的一手来源（按轴）

- **轴 1**：[prompt-caching](https://code.claude.com/docs/en/prompt-caching)、[glossary](https://code.claude.com/docs/en/glossary)、[agent-sdk/modifying-system-prompts](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts)、[sub-agents](https://code.claude.com/docs/en/sub-agents)、[context-window](https://code.claude.com/docs/en/context-window)、[how-claude-code-works](https://code.claude.com/docs/en/how-claude-code-works)
- **轴 2**：[model-config](https://code.claude.com/docs/en/model-config)、[context-window](https://code.claude.com/docs/en/context-window)、[context-editing](https://platform.claude.com/docs/en/build-with-claude/context-editing)、[troubleshooting](https://code.claude.com/docs/en/troubleshooting)、[sub-agents](https://code.claude.com/docs/en/sub-agents)
- **轴 3**：[how-claude-code-works](https://code.claude.com/docs/en/how-claude-code-works)、[how-tool-use-works](https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works)、[sub-agents](https://code.claude.com/docs/en/sub-agents)、[hooks](https://code.claude.com/docs/en/hooks)、[tools-reference](https://code.claude.com/docs/en/tools-reference)、[building-effective-agents](https://www.anthropic.com/engineering/building-effective-agents)
- **轴 4**：[how-tool-use-works](https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works)、[parallel-tool-use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/parallel-tool-use)、[strict-tool-use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/strict-tool-use)、[fine-grained-tool-streaming](https://platform.claude.com/docs/en/agents-and-tools/tool-use/fine-grained-tool-streaming)、[streaming](https://platform.claude.com/docs/en/build-with-claude/streaming)、[tools-reference](https://code.claude.com/docs/en/tools-reference)、[writing-tools-for-agents](https://www.anthropic.com/engineering/writing-tools-for-agents)
- **轴 5**：[parallel-tool-use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/parallel-tool-use)、[hooks](https://code.claude.com/docs/en/hooks)、[sub-agents](https://code.claude.com/docs/en/sub-agents)
- **轴 6**：[errors](https://code.claude.com/docs/en/errors)、[model-config](https://code.claude.com/docs/en/model-config)、[mcp](https://code.claude.com/docs/en/mcp)、[hooks](https://code.claude.com/docs/en/hooks)、[sub-agents](https://code.claude.com/docs/en/sub-agents)、[writing-tools-for-agents](https://www.anthropic.com/engineering/writing-tools-for-agents)
- **轴 7**：[permissions](https://code.claude.com/docs/en/permissions)、[permission-modes](https://code.claude.com/docs/en/permission-modes)、[sandboxing](https://code.claude.com/docs/en/sandboxing)、[agent-sdk/permissions](https://code.claude.com/docs/en/agent-sdk/permissions)
- **轴 8**：[agents](https://code.claude.com/docs/en/agents)、[sub-agents](https://code.claude.com/docs/en/sub-agents)、[tools-reference](https://code.claude.com/docs/en/tools-reference)、[workflows](https://code.claude.com/docs/en/workflows)
- **轴 9**：[sessions](https://code.claude.com/docs/en/sessions)、[checkpointing](https://code.claude.com/docs/en/checkpointing)、[memory](https://code.claude.com/docs/en/memory)、[context-window](https://code.claude.com/docs/en/context-window)
- **官方博客**：[new rules of context engineering](https://claude.dev/blog/the-new-rules-of-context-engineering-for-claude-5-generation-models/)、[unhobbling agent harnesses](https://claude.dev/blog/unhobbling-agent-harnesses/)、[harnessing Claude's intelligence](https://claude.com/resources/articles/harnessing-claudes-intelligence)
- **二手（仅用于补空白，均已标版本）**：[claude-code-re v2.1.287](https://github.com/louisyeaaah/claude-code-re)、[lmcache trace 分析](https://blog.lmcache.ai/en/2025/12/23/context-engineering-reuse-pattern-under-the-hood-of-claude-code/)
