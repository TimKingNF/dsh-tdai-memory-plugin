# Claude Code / opencode / Codex / dsh：四种 harness 的机制对比与 dsh 改进方案

> 取数日期 **2026-12-11**（Asia/Hong_Kong）。产出目录 `docs/research/harness-teardown/`。
> 本报告是八份取数文件的合流稿；凡是数字，要么带外部链接，要么带本机源码 `file:line`。

---

## 〇、取数与口径说明

| 对象 | 版本锚点 | 证据来源 | 强度 |
|---|---|---|---|
| Claude Code | `2.1.345`（2026-12-10，CHANGELOG） | 官方文档（`code.claude.com/docs`）+ 官方工程博客 + **单一二手逆向**（`claude-code-re` v2.1.287） | 无公开源码。机制层为一手文档；"块清单/参数表"级细节只有一家二手 |
| opencode | `dev@f7c122cc` / `@opencode/core 2.5.1` | 源码（shallow+sparse clone，`packages/core`、`ai`、`codemode`、`schema`、`specs/v2`） | 源码直读；`packages/core/src` 约 200 处 `路径:行` |
| Codex | `rust-v0.177.1` / `68bee04` | 源码（53 个 `.rs` + 3 个 `.md`，curl 直取） | 源码直读；**未覆盖全仓**（app-server / 服务端侧未读） |
| dsh | `0.2.2-rc.5`（本机 `node_modules/@deepseek-ai/dsh/`） | 源码（各插件包自带 `src/*.ts`）+ 官方 `docs/` | 源码直读；运行期未实测 |

**五条口径约定，贯穿全文：**

1. **「有资料支撑 / 推断 / 未闭合」三态**：推断必须写推翻条件；「dsh 没有 X」一律附证伪命令或 grep 结果。
2. **版本错配是本轮最大陷阱**：公开材料的 dsh 版本横跨 `0.1.1-rc.2` / `0.1.6-alpha.2` / 未标，本机是 `0.2.2-rc.5`。凡跨版本数字一律不进结论。
3. **压缩阈值必须按路由写**：它不是常数（见 §三.2）。
4. **opencode 有大量机制在 flag 之后、默认值随渠道变**（`schema/src/config/flag.ts:10-54`）；表中凡涉默认行为的，均已按源码确认默认态。
5. **未找到「四方机制级横向对比」的公开材料**。Freehand（arXiv [`2612.02442v2`](https://arxiv.org/abs/2612.02442)）Table 1 是唯一同时覆盖四方的，但只到三列（prefix 大小 / 工具数 / 压缩策略），且作者自建 harness 参赛、dsh 审计版本未标。dsh 的公开深度分析**存在**（GitHub Discussion [#110](https://github.com/deepseek-ai/deepseek-harness/discussions/110)、[#2578](https://github.com/deepseek-ai/deepseek-harness/discussions/2578)、第三方 handbook、元宝 PM 实测），但**没有任何一条拆过 dsh 的「结果回传编码 / 并行语义 / 错误回传」**——这三块在本轮之前是空白。

**本机部署事实（所有数字的前提）**：profile `web` 默认路由 `opencode-go/deepseek-v4.1-flash`，`contextWindow: 1000000`、`maxTokens: 384000`（`~/.dsh/profiles/web/cordis.patch.yml:65-66`）；`compaction` / `spill` / `pruner` 未被 profile 覆盖，走出厂默认。

---

## 一、结论摘要

四种 harness 共享同一个骨架（装配 → 采样 → 执行工具 → 回填 → 判断续跑），分歧全部落在骨架外围的三件事上：**谁决定前缀边界、谁决定终止、谁决定「结果怎么变成模型能读的东西」**。三家外部实现已经把「前缀要稳、易变内容只追加」这条做到工程化（Claude 按缓存域分三层、opencode 用 epoch + 5 条测试不变量守着、Codex 把配置变更折叠成请求侧一次更新），而 **dsh 是四家里唯一把 system prompt 做成 surface node 0 一条消息的**：切 plan mode、换 persona、换模型都会**就地替换 node 0**，整段前缀失效——这是它在提示词维度最贵的一处缺陷，且恰好发生在最频繁的动作上。

dsh 的真正短板不是「缺机制」，而是**三处「机制在、没接线」**：有精确 token 计量却不做任何预算；压缩阈值有两个绝对量减法项，导致本机默认路由只用到 **55% 的窗口**就摘要；子代理结果只能回最后一条 assistant 文本，且绕开所有工具级预算。三处都是**配置或插件层可修**，不需要重写内核。

同时 dsh 有五处比另三家都严，**不能为了对齐而拆掉**：值/渲染双契约（工具 body 只准返回无损 JSON、模型 schema 是白名单投影）、重试与工具执行结构性隔离（工具执行在 finish 判定之后，失败 attempt 不进 surface，**结构上不可能二次执行工具**）、持久化 fail-closed（进工具体前必 flush）、并行严格 model-order 连续提交（call/result 必配对、日志可重放）、fork seed 到 `turn/end` 且委派深度单调不可降。这五条共同指向一条公理：**模型看到的内容必须已经记进日志**。任何省钱的改动都不能以破坏这条为代价。

**最该动的三件事**：给 turn 加预算与止损（插件即可，零内核改动）；把压缩触发点的两个绝对量改成「窗口比例 + 上限」（本机 55% → 80%）；让压缩锁可回收、事务外失败可观测（一次崩溃 = 该会话永久失去自动压缩，是可用性问题不是性能问题）。

---

## 二、四方 × 十维对比表

> 每格写机制要点，不写「支持/不支持」。`#C2` 等为上游冲突裁决编号（见 `05-comparison.md` §四）。

| 维度 | Claude Code（2.1.345，无源码） | opencode（f7c122cc / 2.5.1） | Codex（0.177.1 / 68bee04） | dsh（0.2.2-rc.5） |
|---|---|---|---|---|
| **① 提示词组装** | 按**变化频率**分三层（system / project / conversation），缓存按前缀精确匹配、无分段缓存。CLAUDE.md 与 output style **不进 system prompt**，走 `<system-reminder>`。MCP 工具定义默认不进上下文（tool search 只加载 names + server instructions） | 请求里 **system 只有两段**（`model-request.ts:126-136`）；第②段内部 **12 个指令源按「跨会话共享度」排序，agent 源在最后**（`context.ts:244-261`，注释明说为 cache 前缀）。内容寻址 `sha256(canonicalJson)` + `epoch_start/through_seq`，指令变更下发 unified diff，5 条不变量由测试守着 | 请求里**已无 `instructions` 字段**：base 指令是 `input[0]`、`role=developer`、id＝内容哈希。AGENTS.md：`.git` 为 root → 逐层拼 → **一条** user 消息；untrusted **不加载**；逐条扣字节预算 | **四条注入线**：sections（`SECTION_ORDERS` −1000…10200）/ runtime context（6 项，变化才追加）/ tools（名字典序白名单投影）/ **`agent/pre-step` 追加的 user 消息**（AGENTS.md / 时间 / skill 目录）。system 是 **surface node 0 的一条消息**，DeepSeek 路由序列化到顶层 `system` |
| **② 压缩** | 触发点是**模型级窗口**：1M 原生默认 `auto`＝400K 窗口、实际 ~367K 触发。存活清单 13 行：**path-scoped rules 与子目录 CLAUDE.md 会被摘要掉**；文件只回 5 个最近修改；thrashing 熔断 | 阈值 `W − max(0.15W, 16k)`（`compaction.ts:1229-1237`），默认 `{auto, keep:15_000, background}`。**三态**：native / summary（8 段模板）/ background 预写（`PRECOMPUTE_LEAD 60k`）。摘要模板**明令不复述 AGENTS.md**（压缩后 epoch 前推会重渲染基线） | 两档入口共用一条实现；**压缩后不是只剩摘要**：初始上下文作 prefix 重灌到最前 + 保留最近用户消息到 **20 000 token**。prompt 原文在 `prompts/templates/compact/prompt.md` | **四套机制、单位不同**：ⓐ spill（执行期 **12 500 token** 落盘）ⓑ pruner（压缩期 **8 192 code point**，头 4096 + marker + 尾 1024）ⓒ compaction（`floor(min(W×0.8, W−reserved−65536))`，本机 **55.0%**）ⓓ image offload。system node 0 永不进；tool-call/result 配对不拆 |
| **③ loop 与终止** | `stop_reason` 驱动；7 类终止信号（含 Stop hook 连续续跑 8 次封顶、子代理 `maxTurns` 标 partial 可 resume）。**主会话无文档化 maxTurns** | 两层循环（`drain` + `runStep`）；7 个 `Outcome` 分支；`length` 连续 3 次才判失败；**软步数上限**＝注入 `MAX_STEPS_PROMPT` + `toolChoice:none` 但**保留工具定义**（不破缓存前缀） | 单 `loop {}`，`needs_follow_up = model_needs_follow_up ∨ has_pending_input`（用户插话也算）。**无 turn/step 上限**，注释直陈「只要压缩够狠就不担心无限循环」（`turn.rs:820`） | `kick()` 外层 + `turn()` 内层逐 step；**7 类 turn 出口** + 6 类 step 出口（含两个"不烧请求"出口）；`agent/turn-stopping` 可 steer **反悔续命**；inbox 双队列（`next-turn` 每轮取 1、`next-step` 每步全取）。**全仓无 `maxTurns/maxSteps/maxIterations/maxTurnTokens`** |
| **④ 工具协议** | 三类工具（客户端执行 / Anthropic-schema / 服务端执行）；`strict:true` 走 grammar-constrained sampling；**描述即提示词**（Todo 描述从 9 100 字符压成一句 + 枚举） | `Tool.Service` 用 `snapshot(policy)` 按权限过滤；`execute` 是保留名（只有 Code Mode 能注册）；**按模型分叉**（Code Mode 隐藏 glob/grep；GPT-5+ 用 patch） | 三种 spec 形态；`defer_loading` + `tool_search`；`ToolExposure::Hidden`（存在但不 advertised）；**MCP 工具序列化硬上限 8 000 B** | `ToolDefinition = schema + output{schema,render} + execute`；**body 只准返回无损 JSON**（`snapshotJsonValue`→`validate`→`deepFreeze`）；**校验与渲染分离**；model schema 是白名单投影（`execute/output/timeoutMs` 结构上不可能泄漏到 wire） |
| **⑤ 结果回传** | 下一条 user message 的 `tool_result`：**每个 `tool_use` 恰好一个、全部置前于文本、未执行也要 `is_error`**；单次响应 **25 000 token** 预算；Bash 成功 ~30 000 字符 / 失败 ~10 000；Read 超限返 `PARTIAL view` + `offset/limit` | 硬上限 **2 000 行 / 50 KiB**；超限**只留开头** + 全文落盘 + 尾部 marker（`tool-output.ts:83-124`）；**错误信息吃同一上限**；结果只有文本，无结构化指针 | 固定人类可读骨架（`Exit code / Wall time / Total output lines / Output`）；`call_id` 是配对唯一键；截断走 `TruncationPolicy`；exit code 在正文里 | **三层「变小」**；错误同编码 `Error: ${msg}` + `isError` + `error.info{name,code}`（**只有 `HarnessError` 带 code**）；三个可改内容点顺序不可换（`projectContent`→`post-execute`→`finalizeContent`）；`additionalContexts` 挂在整批之后、**放弃逐 call 对齐** |
| **⑥ 并行** | API 默认开，只能从 `tool_choice.disable_parallel_tool_use` 关；**执行顺序是客户端责任**；`PostToolBatch` 是官方唯一"批"事件；子代理并发 ≥20 | 流事件到达**即 fork 执行**；`raceAll` 任一失败取消兄弟（理由：等全部会把 decline 藏在活着的兄弟后面）；**无 per-tool 并发安全声明**；并行权限弹窗按批结算 | 请求级 `parallel_tool_calls` + **逐工具授予**：可并行拿读锁、其余写锁独占；结果按序在流结束后收集 | 只有 `isConcurrencySafe() === true` 才进并行池（其余 exclusive）；上限 10，但同一数字在**三处互不联动**；**严格 model-order 连续提交** ⇒ 队头阻塞；`prepare`（pre-execute + approval）串行，只有 dispatch/body 重叠 |
| **⑦ 错误与重试** | 传输层最多 10 次指数退避；**幂等红线**：已产出文本或工具调用后中途失败**不重试**（"could execute the same tool calls twice"）；不重试清单明确 | **三层重试叠**；网络不可达单独预算（封顶 30s、最多撑 1h）；超时单独限额 3 次；结构性失败走修复动作（overflow→压缩一次 / 媒体超限→recoverMedia） | 唯一策略中枢 `responses_retry.rs`，四条原则；**不可重试终局错误枚举**（理由：新一代生成修不了上一代的账单）；内容过滤器不是重试而是「写进上下文再重试」 | **工具绝不重试**：抛错/超时/被拒都变成一条 `isError` 结果交给模型。重试只在 LLM 层（`agent/request-error` → `{kind:'retry'}`）；**结构上不可能二次执行工具**（工具执行在 finish 判定之后，失败 attempt 不进 surface）；超时是**协作式**，pipeline 自陈「cannot hard-kill same-process code」，`bash` 未声明 `timeoutMs` |
| **⑧ 权限与沙箱** | **六步固定顺序**（hooks→deny→ask→mode→allow→canUseTool），**具体性不改变顺序**；hook 的 allow 越不过 deny/ask；OS 沙箱**只管 Bash**；`allowedDomains` 初始为空、默认不检查 TLS | 一条规则 = `{action,resource,effect}` 三态；**最后一条匹配胜出**；托管 `policies` **只能收紧**；基座是一条兜底 `* * allow`；**无 OS 级沙箱**（shell 就是宿主权限） | `SafetyCheck` + 5 种 approval 策略；patch 判定＝逐路径写权限 + 沙箱可用性双重门；沙箱三套（seatbelt / bwrap / windows-mxc），**无 Landlock**；**只覆盖被 spawn 的命令**（不包 MCP） | **六道闸，stock 只有三道真在场**：`pre-execute` 的 ask 分支**无生产者**（唯一生产者 `dsh-experimental-auto-review` 默认未挂载，但它是官方可选 bundle）、`tools.guard()` 只有 3 个非默认包；**approval 在 guards 之前**（先问人再跑 guard）；**stock 下 approval 唯一触发场景是"沙箱加宽"**——不存在"写文件前先问" |
| **⑨ 子代理** | 五种并行形态；隔离是**上下文级**；**不传**主对话历史 / output style / auto memory；撞 `maxTurns` 标 partial 可续跑 | 调用即返回、后台执行；返回 `sessionID` 并告知 idle 时收 `<background-result>`；深度默认 **1** | 子代理 = 一个命名空间下的工具集；产物回流是**上下文碎片**（`inter_agent_message` 等），不是结构化对象 | 两个 provider：`spawn` 零父上下文 / `fork` seed 到父级最后一个 `turn/end`；深度默认 1 且**单调不可降**；**结果不走 tool result**：工具只返 `{kind:'activation'}` 票根，真结果以 `source.kind='subagent-settled'` 的 user 消息异步投递，**仅含最后一条 assistant 文本**；文件系统不隔离 |
| **⑩ 状态与记忆** | 平铺 JSONL；checkpoint＝**文件级快照**（100 个、~30 天 retention、远端副作用不可回滚）；rewind 四种粒度；记忆三层（CLAUDE.md / rules / auto memory，索引前 200 行或 25KB） | **SQLite + Drizzle**，会话是事件溯源投影；记忆三类落点，含**每小时最多一次的维护会话**读近期对话写 `memory/`；LSP **只剩配置面**（core 三处 TODO "after LSP runtime exists"） | `SessionState{history}`——**历史一换就 cancel 掉所有绑在旧历史上的异步工作**（静默）；`CompactHistoryMetadata` 让压缩可审计可复现；记忆是**有界碎片**（8 900 B 硬截断） | **唯一真相是 append-only session log**；surface 由 `surfaceOp` 折叠，所有投影都是 log 的折叠函数；恢复＝重放 + 补写 `turn/end{interrupted}` + `TOOL_OUTCOME_UNKNOWN` ⇒「assistant tool-call 必有 result」永不破；持久化 fail-closed；**无跨会话记忆服务** |

---

## 三、分节差异分析

### 3.1 提示词组装：问题不是"写什么"，而是"哪一段可以变"

**共同问题**：四家都把提示词当前缀而不是一段文字。承认前缀要稳，就必须回答：哪些内容允许变、变了往哪放、怎么让模型知道"这条不是用户在说话"。

**各家解法**。Claude 按变化频率分三层，把**用户可改的东西全部赶出 system prompt**（CLAUDE.md、output style、hook 的 additionalContext 都走 `<system-reminder>`）；代价是指令会随压缩被摘要掉，所以"规则写在哪层"变成隐性约束。opencode 把指令源变成内容寻址的 typed source，按"谁变得更慢"排序（**agent 源放最后**，因为切 agent 就变），变更下发 unified diff，用 5 条不变量（prefix-stable / view-equals-truth / no-op-silence / revert-fork 无矛盾 / restart-determinism）守住"只有 compaction 与工具集变化允许 rebuild"。Codex 把 system prompt 降级成一条 developer 消息、靠内容哈希做身份，AGENTS.md 合并成**一条** user 消息、带 root marker、untrusted 不加载、逐条扣字节预算。

**dsh 的差距（最贵的一处）**：system 是 surface node 0 的一条消息，DeepSeek 路由把它序列化到顶层 `system`。文本一变就**就地替换 node 0，整段前缀失效**。而"文本变"恰好是最频繁的动作：切 plan mode（policy 段变）、换 model（runtime context 里的 provider/model 变）、换 persona。opencode 的 epoch + 只追加增量、Codex 的请求侧 `ConfigurationUpdate` 折叠，都是为了避免这一刀。

**dsh 更严的地方**：`SECTION_ORDERS` 用"显式 order + code-unit 名字序"兜底，**跨机器确定**，且允许插件在表内占位；另三家的顺序要么靠文档、要么是硬编码数组字面量。

*推断*：dsh 的 `complete: true` + persona 组合等价于 opencode 的 `agent.system` 覆盖基座，但 dsh 的 `complete` 仍会跑完 waterfall（tools/context/variables 照常解析），因此能保证"工具定义与 persona 解耦"。推翻条件：若 opencode 的 `agent.system` 替换后仍注入工具指南，则两者等价。

### 3.2 压缩：四家都在付"改历史 ⇒ 缓存必废"的账

**共同问题**：上下文满了必须丢东西；丢东西等于改写历史；历史是缓存前缀的载体。真问题于是变成——**付几次全量 miss、丢什么、丢错了怎么知道**。

| | 丢什么 | 付几次 miss | 失败可见性 |
|---|---|---|---|
| Claude | 早期详细指令（path-scoped rules、子目录 CLAUDE.md 会被摘要掉）；文件只回 5 个最近修改 | 摘要 1 次；`clear_tool_uses` 另付 1 次（"清够多才划算"） | thrashing 熔断 + 报错文本 |
| opencode | 摘要 8 段；epoch 前推使基线重渲染；五级降级（**最新一轮永不省略**） | 摘要 1 次；后台预写按 cache 生命周期计时，**cache 过期就不写** | `settleStaleCompactions` 把 running 标 interrupted |
| Codex | prefix 重灌 + 最近用户消息到 20 000 token | 压缩点集中支付 1 次 | `CompactHistoryMetadata` 可审计可复现 |
| dsh | system node 0 永不进；配对不拆；尾部按 16% 预算保 verbatim | **可能付 2 次**（pruner 先就地 replace 一批 tool/result，摘要再 replace 中段） | pre-step 压力压缩**吞掉一切异常**只 warn；压缩锁崩溃留孤立 start → **永久阻断** |

**本报告最重要的一处更正**：dsh 的压缩触发点**不是"80% 窗口"**。真式（`dsh-compaction-basic/src/config.ts:172/181/191-197`）：

```
messageBudget = W − reservedCompletionTokens      // reserved 取 header.maxTokens ?? adapter 默认 ?? 0
pressureBudget = messageBudget − headroomTokens   // headroom 默认 65 536
threshold = floor(min(W × 0.8, pressureBudget))
```

代入本机路由（`W=1 000 000`、`reserved=384 000`）：`min(800 000, 550 464) = 550 464`，即 **55.0%**。`0.8` 要 binding 需 `W ≥ 5×(reserved+headroom)`，本机路由要 `W ≥ 2 247 680`。同一份配置里另一条路由（1 000 000 / 128 000）算出来才是 80%。**所以任何跨 harness 的"压缩阈值"对比都必须钉住路由，否则是错位比较。**

顺带把两个流行数字钉死：`8192` 是 **Unicode code point 不是 token**（`dsh-compaction-tool-result-pruner/src/config.ts:11`）；`16%` 的分母是 `W−reserved`，语义是"从最新往回累加的 verbatim 尾部"。

**dsh 的差距（按可修收益排序）**：① 两把刀单位不同、互不联动（spill 12 500 token 与 pruner 8 192 code point），一个 8k token 的结果先躲过 spill、再被 pruner 按 2k token 口径剪一刀；② 压缩失败在事务外完全不可观测；③ 崩溃留孤立 `compaction/start` 会永久阻断该会话压缩（放行条件只有 `session/end-seed`，而它只在 fork/seed 时写）。

### 3.3 loop 与终止：四家都没有硬上限，差别在"到限之后怎么办"

**共同问题**：什么时候停、谁有权停、停不下来怎么办。

Claude 用 `stop_reason` 驱动，把"额外的续跑"单独计数（Stop hook 8 次封顶）——只惩罚"该停不停"，不惩罚"活多"；主会话无 maxTurns。Codex 明确不设上限，理由写在注释里："只要压缩够狠就不担心无限循环"——这是把风险押在压缩上。opencode 是唯一有软上限的：到限后注入 `MAX_STEPS_PROMPT` 当上一条 assistant 消息 + `toolChoice:none`，**但保留工具定义**（为了不破缓存前缀），给模型一次收尾机会。

dsh 的处境与三家都不同：`kick()/turn()` 两层循环、7 类 turn 出口 + 6 类 step 出口、还有 `agent/turn-stopping` 可 steer 反悔续命，结构比三家都细；但它**有精确计量却没有任何预算**——`dsh-token-meter` 在 stock 里已挂载，README 自陈 "adds no model-visible content and makes no loop decisions"。所以 dsh 的问题不是"没上限"（三家都这样），而是**"有尺子不用"**。

### 3.4 工具协议与结果回传：dsh 最硬的一处结构性优势

**共同问题**：工具结果怎么进入模型可见的上下文，超限怎么办，错误怎么表达。

Claude 的约束最硬也最值得抄：**每个 `tool_use` 恰好一个 `tool_result`、全部置前于文本、未执行也要回 `is_error`**——这不是风格，是消息序列化契约。它的截断是"给下一步"：Read 超限返首页 + `PARTIAL view` + `offset/limit` 用法。opencode 只留开头 + 全文落盘 + 尾部 marker。Codex 用固定人类可读骨架，`call_id` 是配对唯一键。

dsh 这边有两点比三家都硬：**值/渲染双契约**（body 只准返回无损 JSON，渲染独立，模型 schema 是白名单投影，`execute/output/timeoutMs` 结构上不可能泄漏到 wire）；**回填顺序不可换**（`projectContent`→`post-execute`→`finalizeContent`），并且日志无损（`sourceEventSeqs` 可回溯）——代价是**模型可见的是替换后的版本**，读日志复现时要意识到这一点。

**dsh 的差距是"截断不给下一步"**：剪枝只留 head/tail，核心层 `nextAction` 零命中（本仓库的 `ops_*` 才有那套说法，属插件层）。模型只知道"被截断了"，不知道该怎么接着读。

### 3.5 并行：三种收敛路线，dsh 选了最保守的一条

opencode 最激进：流事件到达即 fork 执行，任一失败取消兄弟。Codex 居中：逐工具授予锁，读并发、写独占，结果按序在流结束后收集。dsh 最保守：只有 `isConcurrencySafe() === true` 才进并行池，上限 10，**严格 model-order 连续提交**，abort 也合成 `ABORTED_BEFORE_DISPATCH` 保对齐。

代价写在明处：**队头阻塞**（一个慢调用挡住后面全部），而且 `prepare`（pre-execute + approval）是串行的——一次审批能拖慢整批。收益是 call/result 一一配对、日志可重放。这条属于"dsh 更严、别拆"的清单。

### 3.6 错误与重试：dsh 用结构解决了 Claude 用纪律解决的问题

Claude 的幂等红线是一条**纪律**：一旦已产出文本或工具调用，中途失败就不重试，理由"could execute the same tool calls twice"。dsh 把这件事做成了**结构**：工具执行在 finish 判定之后，失败 attempt 不是 SurfaceEventType、不进历史，因此不可能二次执行。这比纪律可靠——纪律要靠每个调用点记得遵守。

**唯一的残余口子**：流里没有 finish chunk 时被默认成 `stop`（`assembler.ts:186-188`），于是走成功路径去执行那个半截的 `tool-call`。成因不是重试，是**断流不报错**。这条单列为 P2-3。

### 3.7 权限与沙箱：表达力与硬度是两条轴

表达力：opencode（三态规则表，最后匹配胜出，只能收紧）> Codex（逐路径 + 分档）≈ Claude（六步流水线 + 模式）> dsh（sandbox × approval 二维，**没有工具维度**）。硬度反过来：Codex 与 Claude 有内核级沙箱，dsh 只有 bash 是真隔离（fs 沙箱自陈是"策略围栏、接受 TOCTOU"），opencode **完全没有沙箱**。

dsh 最值得改的一处不是"加规则"，而是**文档与实现不符**：六道闸在 stock 里只有三道在场，`pre-execute` 的 `ask` 分支没有生产者——而唯一的生产者 `dsh-experimental-auto-review` 是**官方可选 bundle，默认关**。所以修法可能是"挂上它"，而不是"写一个新的"，这两种修法成本差一个数量级。

**另一处是自相矛盾**：`danger-full-access`（approval=never）会话里，模型同时看到"不要请求沙箱提权"和"用 `sandbox_permissions` 重试"，后者必然被自动拒绝——白烧一轮 token。另三家都靠"策略切换时同步改文案"避免了这件事。

### 3.8 子代理：dsh 回传的信息量最少

Claude 的返回体**结构上不给"结果"字段**（只有 `status` / `agentId` / `outputFile`），结果以带 `[SYSTEM NOTIFICATION - NOT USER INPUT]` 抬头的通知回传，并明令父代理不得预测；官方自己说"worker 的总结是它打算做什么，不一定等于它做了什么"，所以验收要看 diff。opencode 是"调用即返回 + idle 收 `<background-result>`"。Codex 的产物回流是上下文碎片。

dsh：工具只返 `{kind:'activation'}` 票根，真结果以 `source.kind='subagent-settled'` 的 user 消息异步投递，**只含最后一条 assistant 文本 + stopReason**，且**绕开所有工具级预算**（spill/pruner 都管不到）。这不是"没有能力"：`SubagentActivationSpec.outputSchema` 存在、`structured.ts` 有实现，但 stock 的 `subagent` 工具**从不传它**。所以修法是"补默认值 + 给结果加 locator"。

**这条对验收的直接含义**：父代理能收到的只有子代理的自述。"done 只能来自人"落到机制上就是一句——**验收看产物，不看汇报**。

### 3.9 状态与记忆：dsh 的地基最强，上层最薄

dsh 把"唯一真相是 append-only log"做到了极致：surface 只是 log 的折叠函数，恢复通过重放 + 补写 `turn/end{interrupted}` + `TOOL_OUTCOME_UNKNOWN`，使"assistant tool-call 必有 result"这条适配器不变量永不破；持久化 fail-closed。三家都没有这个强度（Codex 的 `history_reset` 会静默 cancel 掉绑旧历史的异步工作）。

但**没有跨会话记忆服务**：只有 AGENTS.md 文件注入 + `dsh-goal` 持久任务 + session 历史。记忆必然是插件能力。opencode 那边有 `home_memory` 工作区 + **每小时一次维护会话**；Claude 有三层记忆 + 压缩后从磁盘重建。这条是"薄"，不是"缺"——tdai 那套记忆插件正是在补这个洞。

---

## 四、可执行改进清单（按优先级）

> 每条八项：问题 / 借鉴 / 改动点 / 收益 / 风险与回滚 / 成本 / 优先级 / 排期拆分。
> 路径约定：`$P = <dsh 安装目录>/node_modules/@deepseek-ai`，`$D = <dsh 安装目录>/docs`。
> 非目标：不改 dsh 上游仓库、不重写内核、不拆 §一 里的五处"更严"。

### P0-1 预算执行：给 turn 加「步数 + token」双档止损

**问题**：`agent-loop` 配置面只有 `maxParallelToolCalls`（`$P/dsh-agent-loop/src/index.ts:294-306`）；`turn()` 是 `while(true)`（`:333-438`）；全仓 `maxTurns|maxSteps|maxIterations|maxTurnTokens` 零命中。唯一带轮次上限的是 `dsh-tool-goal` 的 `maxGoalRounds`（必填无默认），只管 goal 续跑。反差：`dsh-token-meter` 已挂载（`$P/dsh-base/cordis.patch.yml:352-353`），README 自陈 "makes no loop decisions"。

**借鉴**：opencode 的软上限（注入收尾消息 + `toolChoice:none` 但保留工具定义，[tools 文档](https://opencode.ai/docs/tools/)）解决"误伤长任务"；Claude 的 Stop hook 8 次封顶解决"只惩罚该停不停"（[hooks](https://code.claude.com/docs/en/hooks)）；Codex 的反面教材是"无止损线，只能靠外部 timeout"（`turn.rs:820`）。

**改动点**：新增插件 `dsh-agent-budget`，挂 `agent/pre-step`，**必须在 `await next()` 之后判定**（这样读到的是压缩后的计量）。软着陆：追加一条固定文案 user 消息 + 临时 `tools/pre-execute` 对非只读工具返回 `deny`（`BUDGET_SOFT_LIMIT`）。硬止损：`agent.cancel({kind:'hook', reason:'budget-exhausted:...'}, {keepInbox:true})`——`AgentCancelCause` 有 `hook` 变体（`$P/dsh-session/src/types.ts:194-198`），`cancel()` 在 `Agent` 接口上公开（`$P/dsh-agent/src/runtime-types.ts:213`），loop 映射成 `turn/end{kind:'aborted', reason:{kind:'hook'}}`（`$P/dsh-agent-loop/src/agent.ts:94-108`）。**零内核改动**。默认开步数档（40/60）、关 token 档；`DSH_AGENT_BUDGET=off` 旁路。

**收益**：单 turn step 数 P99 从"无上限"变为 ≤ 硬限（用 `dsh-session-query` 按 `turn/start`→`step/start` 计数）；token 用 `tokenUsage` 投影；止损率灰度期 1–5%，稳定后 <1%；止损后 5 min 内继续同会话的比例 ≥70%。

**风险与回滚**：最大风险是误伤合法的 80 步重构——默认给宽、plan preset 豁免、软着陆先给一次收尾机会、`keepInbox` 保住排队消息；回滚删插件条目即可，**无持久化副作用**（预算状态只在进程内）。注意 `hardTurnTokens` 必须低于修好后的压缩触发点，否则"刚要压缩就被杀"。

**成本**：2–2.5 人日，1 个新包（+1 人日若做内核 `TurnEndReason` 抛光）。

**优先级 P0**：不做则无人值守场景**没有止损线**，成本与时长不可控；四家里 dsh 是唯一"有计量、无预算"的。

**排期**：① 基线脚本（扫 30 个会话出 step/token 分布，与 `sessionStats` 对齐误差 0）② 骨架 + 软着陆消息（41 步用例出现 `[budget]` 消息）③ 临时 pre-execute 门（软限后 write 被 deny、read 仍 allow，10 路并行全部收到 deny）④ 硬止损（日志出现 `turn/end{kind:'aborted',reason:{kind:'hook'}}` 且 inbox 非空）⑤ 配置校验 + 豁免 + 旁路 + 文档。

### P0-2 压缩触发点：把两个绝对量改成「窗口比例 + 上限」

**问题**：本机默认路由只用 **55.0%** 窗口就摘要（250K token 永不被使用）；`0.8` 要 `W ≥ 2 247 680` 才 binding。真凶是两个绝对值减法项 + `reserved` 取适配器 `maxTokens` 全量（384K）。

**借鉴**：opencode `threshold = W − max(0.15W, 16k)`（[compaction 文档](https://opencode.ai/docs/compaction/)）——预留是窗口比例、带最小值下限；Codex 把"留给输出"与"留给压缩自身"分档；Claude 用模型级窗口而非固定比例（[context-window](https://code.claude.com/docs/en/context-window)）。四家共有的一条原则：**`reserved` 取实际请求的 `max_tokens`，不是适配器上限**。

**改动点**：阶段 A（零代码）：按路由写 `modelPolicies`，覆盖 `headroomTokens` 或显式给 `thresholdRatio`（`$P/dsh-compaction-basic/src/config.ts:38-45`、`:122-137`）。阶段 B（1 个内核包）：新增 `headroomRatio`（默认 0.1，`effectiveHeadroom = min(headroomTokens, floor(W×ratio))`）与 `reservedCompletionTokensCap`（默认 65 536），两键缺省时**行为逐字节不变**。

**收益**：触发点占比 55.0% → 80.0%（`min(800000, 1000000−65536−65536)=800000`）；单会话压缩次数下降 ≥30%；同等任务可用上下文 +30~45%（用 `tokenUsage` 的 `uncachedInputTokens` / `cacheReadTokens` 量）。

**风险与回滚**：更晚压缩 = 溢出概率上升，溢出分支会把保留预算置 0（"一定降下来但可能只剩最后一条"）；`headroomRatio` 不要设 0（要留 10% 给摘要调用本身）；灰度先动一条路由，一周内压缩次数降 ≥20% 且溢出不升 → 保留，否则回滚（删两个键即回旧行为）。

**成本**：阶段 A 0.25 人日、0 个包；阶段 B 1–1.5 人日、1 个内核包。不确定项：`minimax-cn` / `openai-codex` / `kimi-coding` 三条路由的 `contextWindow`/`maxTokens` 未逐个核对，阶段 A 前要补一张路由表。

**优先级 P0**：不做则默认路由白扔 25% 窗口，且换一个输出上限更大的模型会恶化；它是"压缩太频繁"与"长任务被摘要打断"两个体感问题的共同根因，改动面最小。

**排期**：① 路由表盘点（本机默认路由须复现 55.0% ±0.1%）② 给 2–3 条主力路由写 `modelPolicies`（日志打印的触发点与离线表一致）③ 阶段 B 两键 + 缺省行为不变的单测 ④ 溢出路径与 `retainTokens < thresholdTokens` 回归 ⑤ 一周灰度对比。

### P0-3 压缩锁可回收 + 事务外失败可观测

**问题**：`compaction/start` 一旦落盘就是 durable 锁，只有更晚的 `session/end-seed` 才放行；而它只在 fork/seed 时写（`$P/dsh-session/src/index.ts:716-731`、`fork.ts:24`）。事务**内**失败已经会写 `compaction/end{error}`；真正不可观测的是**事务开启前**的失败（`assertNoActiveCompaction` / `TargetPressureConfigError` / `no safe compaction range` / `still above threshold` 全部 `catch → logger.warn → next()`，`$P/dsh-compaction-basic/src/index.ts:160-172`），以及崩溃留下的**孤立 start**。结果是**一次崩溃 = 该会话永久失去自动压缩**，`/compact` 也只回 busy。

**借鉴**：opencode 的 `settleStaleCompactions`（启动时结算残留状态）；Codex 的 `CompactHistoryMetadata`（压缩结果自带可审计元数据）；通用 lease + TTL；Claude 把压缩失败做成一等事件（[errors](https://code.claude.com/docs/en/errors)）。

**改动点**：阶段 A（插件）：新增 `dsh-compaction-health`，会话启动时用 `dsh-session-query` 配对 `start`/`end`，发现孤立 start 就追加一条 `source.kind='notice'` 的可见提示并上报 telemetry；同时用"占用超阈值但无 `compaction/start`"作为静默失败的替代观测量。阶段 B（内核，2–3 个包）：新增 log-only 事件 `compaction/abandon{compactionId, stage, error?}`，`assertCompactionInactive` 把 abandon 视同 end；resume 路径按"**可证明无进展**"两种情形写入（start 之后无 `step/start`，或 start 所在 turn 已闭合）。

**收益**：孤立 start 检测率 100%、回收后归零；"超阈值却无压缩"从不可见变为每会话 ≤1 且带原因；压缩 `busy` 错误降至 0。

**风险与回滚**：最大风险是**误杀活跃压缩**（会导致同会话两次替换、surface 冲突）——只在"进程独占会话"的 resume 路径做，且要求上述两条判据之一；新事件类型会让旧版本 replay 拒绝，先做"只写不读"灰发。回滚：`reclaimOrphans:false`。

**成本**：阶段 A 1.5 人日、1 个新包；阶段 B 2.5–3.5 人日、2 个内核包 + 1 个格式迁移包。

**优先级 P0**：这不是性能问题，是**会话可用性问题**——用户侧表现为"怎么突然不能压缩了"，且没有任何日志可查。

**排期**：① 配对扫描脚本（对现有会话统计孤立 start 数）② 插件阶段 A + 提示消息 ③ 内核事件 + 判据 ④ 格式迁移与旧日志 replay 回归 ⑤ 灰发两周。

### P1-1 两把刀统一单位：spill 与 pruner 都用 token

**问题**：spill 用 token 估算（12 500，部署级常量），发生在进 surface 之前；pruner 用 Unicode code point（8 192 ≈ 2K token），发生在到达压缩阈值之后**并就地 replace 历史节点**。一个 8K token 的结果先躲过 spill、再被 pruner 剪一刀，两道闸各剪一次、剪法不同，且 pruner 会改写历史字节（从该节点起前缀全废）。

**借鉴**：Claude 只有一条 25 000 token 总预算 + `clear_at_least` 原则（"清得不够就不清"）；opencode 只有一条 2 000 行 / 50 KiB 上限；Codex 只有一条 `TruncationPolicy`。**三家都是单一预算。**

**改动点**：`dsh-compaction-tool-result-pruner` 的 `thresholdChars` 增加 token 口径（保留旧键兼容）；`spill` 与 `pruner` 的阈值合并到一个 `toolResultBudgetTokens`，spill 在"单条超限"、pruner 在"整段超限"两处复用同一常量；pruner 落盘后写回 locator 而不是原地删。

**收益**："剪两次"与"剪完再被摘要"两笔重复成本可归因（用 `compaction/start` 前后 `contextPressure` 差值）；单会话压缩次数下降；前缀失效次数下降（可统计第一个被 replace 的节点之后的重放 token）。

**风险**：pruner 阈值抬高会让更多内容进入摘要，摘要质量下降——用"摘要后再问同一问题"的回归集守。回滚：保留 `thresholdChars`。

**成本**：2–3 人日，2 个包。**优先级 P1**：收益真实但依赖 P0-2 先做完（阈值改了才好看清两刀叠加）。

**排期**：① 统一常量 + 兼容旧键 ② pruner 落盘 locator ③ 重复成本归因脚本 ④ 摘要质量回归集。

### P1-2 子代理结果显性化 + 纳入预算

**问题**：工具只返 `{kind:'activation'}`，结果以 `source.kind='subagent-settled'` 的 user 消息异步投递，**只含最后一条 assistant 文本 + stopReason**；且这条 user 消息绕开 spill/pruner（它们只管 tool result）。

**借鉴**：Claude 的返回体结构上不给结果字段 + 通知带 `status/summary/result/usage`，并明令不得预测；opencode 的 `background-result` 同样带 kind。

**改动点**：stock `subagent` 工具传 `SubagentActivationSpec.outputSchema`（接口与 `structured.ts` 已存在，只是从未传）→ settlement 消息带 `Structured result:`；settlement 消息体过一遍 spill 策略（超限落盘 + locator）；给 settlement 加 `status`/`usage`/`artifactPaths` 三个字段。

**收益**：父代理能区分"完成/失败/超预算"（现在只有 stopReason）；子代理输出不再绕过预算（用 settlement 消息字符数分布量）；"父代理凭空转述子代理结果"的案例数下降。

**风险**：outputSchema 强制会让部分子代理任务失败——默认不强制，只加 `structured` 提示。回滚：删插件的 `outputSchema` 注入。

**成本**：1.5–2 人日，1 个包（插件层透传 + 1 处 settlement 组装）。

**优先级 P1**：直接改善"验收只能看汇报"这条结构性弱点。

**排期**：① settlement 加 status/usage/locator ② 过 spill ③ 默认 outputSchema 提示（不强制） ④ 回归：一个失败子代理必须给出可区分状态。

### P1-3 权限表达力：加一层「工具 × 动作 × 资源」规则表

**问题**：preset 只有 sandbox × approval 二维，**没有工具维度**；stock 下 approval 的唯一触发场景是"沙箱加宽"，**不存在"写文件前先问"**；`pre-execute` 的 `ask` 分支在 stock 里没有生产者。

**借鉴**：opencode 的三态规则表 + 最后匹配胜出 + 托管策略只能收紧；Claude 的六步固定顺序 + 返回 stage（让"哪一层决定的"可回答）。

**改动点**：新增 `dsh-permission-rules` 插件，从 `tools/pre-execute` 返回 `ask`（该分支接口完整、`ask` 会走既有 approval 通道）；规则表 `{tool, action, resource, effect}`，**只允许收紧不允许放宽**；判定结果带 `stage` 写进 telemetry。

**收益**：能表达"写 `~/.ssh` 前必须问"这类规则（现在做不到）；每次放行/拦截可归因到层。

**风险**：`pre-execute` 返回 ask 会让审批弹窗变多，可能拖慢整批（`prepare` 是串行的）；默认规则集必须为空。回滚：卸插件。

**成本**：2–2.5 人日，1 个新包。**优先级 P1**：表达力缺口真实，但可通过"挂上 auto-review bundle"部分替代，先评估那条路再决定是否自建。

**排期**：① 规则表解析与匹配 ② 接 pre-execute 返回 ask ③ 与 approval 通道对接的端到端用例 ④ 空规则集下行为不变的单测。

### P2-1 错误结构化：给 `ToolErrorInfo` 加 `nextAction`

**问题**：错误走 `Error: ${msg}` + `isError` + `error.info{name,code}`，但**只有 `HarnessError` 带 code**，其余错误没有结构化身份，也没有"下一步"。

**改动点**：`ToolErrorInfo` 增 `nextAction?: string`；沙箱拒绝、超时、路径不存在三类先填（分别给"如何申请加宽""如何缩小范围""如何确认路径"）；渲染层统一模板。

**收益**：模型的重试方向从"猜"变成"读"；同类错误的重复往返次数下降（用连续两次相同错误的日志计数）。

**成本**：1–1.5 人日，1 个内核包（类型 + 3 处填充 + 渲染）。**风险**：新增字段被下游当作必填——设为可选。**优先级 P2**：收益中等，但改动小、无行为变更。

### P2-2 stock 权限链的「空转层」：要么挂上要么删掉

**问题**：文档说六道闸，stock 只有三道在场（`pre-execute` 的 ask 无生产者、`executor source.reject` 无人用、`tools.guard()` 只有 3 个非默认包）。文档流程图与实现不符。

**改动点**：二选一——挂上 `dsh-experimental-auto-review`（官方可选 bundle，`$P/dsh-official-bundles/src/bundles.ts:66/70`）让 ask 分支有生产者；或在文档里显式标"这几层在 stock 下不生效"。

**收益**：文档与实现一致（这是审计问题，不是性能问题）。

**成本**：0.5–1 人日（挂 bundle 需评估其对延迟的影响）。**优先级 P2**：不影响正确性，影响可信度。

### P2-3 断流归一化：没有 finish chunk 时不要默认 `stop`

**问题**：`assembler.ts:186-188` 在流没有 finish chunk 时默认 `finish='stop'`，于是走成功路径去执行那个半截的 `tool-call`。**这是唯一"半截调用被执行"的口子**。

**改动点**：无 finish chunk 时归一到 `error`（或新增 `transport-incomplete`），由 P0-1 的失败路径接管；若已产出 tool-call，按"未执行，回 `is_error`"补齐。

**收益**：消除"截断的 tool-call 被执行"这一类事故；与 Claude 的"流后无 message 不重试"对齐。

**成本**：1 人日，1 个包。**风险**：把原本"能跑完"的边界流判成失败——用会话日志回放统计命中率再定。**优先级 P2**：概率低但后果重（可能写错文件），建议随 P0-1 一起做。

---

## 五、已排除（这些不要做）

| 候选 | 为什么排除 |
|---|---|
| provider 原生加密压缩（opencode `native` 态） | 与 dsh「append-only log 可重放」的公理冲突：压缩结果不可读即不可审计 |
| Code Mode 收编 MCP/高基数工具 | dsh 已有 PTC executor，再加一套执行语义是重复造 |
| 文件级 `/undo` 快照（Claude checkpoint / opencode git 对象） | 与 session log 的 surface 语义正交，且远端副作用不可回滚，收益是"后悔药"不是"正确性" |
| LSP 运行时 | opencode V2 已把 LSP 退到配置面（core 三处 TODO）；dsh 引入等于引入一个语言服务生命周期 |
| 把 `tools.guard()` 铺满全包 | 每个 guard 都是同步开销；stock 的三处已覆盖真正的边界 |
| 给 spill 加行数上限 | 行数不是成本单位，token 才是；加了会和 pruner 形成第三把刀 |
| 把 system prompt 从 wire 字段改成 `input[0]` 消息（Codex 做法） | 改协议层，影响 provider 适配/缓存/日志回放，收益只是"前缀可审计" |
| auto mode 分类器（Claude） | 每个待审动作一次模型调用，把确定性换成概率；单用户场景不划算 |

---

## 六、审计结论与未覆盖项

审计席（`07-verification.md`）实抽：外部链接 17 个（17/17 可达、16/17 内容相符）、dsh `file:line` 40 处（40/40 支持结论、0 错指）、opencode 源码 6 处、06 的八项 72/72 齐备、子任务 48/48 带判据；并**独立复跑**了 4 条「dsh 没有 X」（`maxTurns|maxSteps|maxIterations|maxTurnTokens` 零命中、`nextAction` 零命中、`{kind:'ask'}` 唯一生产者在 auto-review、`tools.guard()` 仅 3 个非默认包）——4 条全部成立。

**本报告已修正的审计硬伤**：

1. 原稿写「`docs.claude.com` 302 → `code.claude.com`」，实测 4 条路径均为 301 → `platform.claude.com/docs/en/*`；本报告不写这一段域跳转，统一以 `code.claude.com/docs` 为引用面。
2. `05` 的冲突表与部分材料缺 URL；本报告只引用能定位到链接或 `file:line` 的条目，`05` 的 6 份材料改由 `01/02/02b/04` 的口径承接。
3. `06` 把 `03` 已限定「非 in-history 路由」的断言引成无条件；本报告在 §3.1 直接写明限定条件（DeepSeek 路由是 in-history，故 replace node 0 的影响面限于 leading-only 路由与新 series 起点）。
4. 成本口径：`06` 摘要写 21–27 人日，逐条相加为 21.25–25.25，加 2 人日测量基建实为 **23.25–27.25**；本报告按逐条口径引用，不再用旧区间。
5. 一处行数笔误（`782` vs `783`）不进入本报告。

**未覆盖，别当已证**：

- Codex 只读了 53 个文件；「无 turn 上限」「并发/深度上限」两条的适用范围仅限已抓文件，app-server 与服务端侧未读。
- opencode 的约 200 处 `路径:行` 只抽核 6 处；`psychoscript` 沙箱强度、后台预写命中率未测。
- Claude 的块清单、参数表级细节来自**单一二手逆向**（v2.1.287）；「warm-up 是为了预热缓存」是推断，「源码泄露 51 万行」不采信，「leaner prompt +10~15%」是 OpenAI 数据被转引、不是 Anthropic 结论。
- **所有方案的收益数字都是"待测基线"**：本机没有跑过任何一项改动，§四 里的"现在"列全部来自代码推算（压缩触发点 55.0% 是唯一可离线复算的）。
- 运行时行为未实测：并行批里临时 `tools/pre-execute` 的命中面、`session/end-seed` 是否还有第三条写入口、`headroomTokens` 设为 0 的连锁反应，都是纸面结论。

---

## 附：文件清单

| 文件 | 内容 |
|---|---|
| `00a-claude-highlights.md` | Claude 文献层：10 条亮点 + 5 条候选 + 10 项未证实 |
| `00b-opencode-highlights.md` | opencode 文献层：10 条亮点 + 5 条抄用候选 |
| `00c-codex-highlights.md` | Codex 文献层：10 条亮点 + 时间线锚点 + 12 条未证实 |
| `00d-landscape-and-public-dsh.md` | 横向材料盘点 + dsh 公开资料检索（含渠道与检索式） |
| `01-claude.md` / `02-opencode.md` / `02b-codex.md` | 三家九轴源码/文档拆解 |
| `03-dsh-loop-prompt.md` | dsh loop / 提示词 / 压缩 / 记忆（含阈值真式与两问结论） |
| `04-dsh-tools-perms.md` | dsh 工具 / 协议 / 权限沙箱 / 子代理（517 处 file:line） |
| `05-comparison.md` | 四方十维表 + 16 条冲突裁决 + 分节差异 |
| `06-improvements.md` | 9 条方案全文（八项齐备、72 个编号项）+ 已排除 20 条 |
| `07-verification.md` | 审计：链接、file:line、标注纪律、可排期性 |
