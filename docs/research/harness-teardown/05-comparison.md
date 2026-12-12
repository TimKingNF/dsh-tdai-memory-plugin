# 05 · claude / opencode / codex / dsh 四方对比与差异分析

> **本文的定位**：文献阶段（00a–00d）与源码阶段（01/02/02b/03/04）的合流点。**不新取任何证据**，只做四件事：建四方十维表、裁定上游冲突、分节写差异、标出 dsh 的差距与 dsh 更严的地方。
> **取数日期**：2026-12-11。四家的版本锚点分别为：Claude Code **2.1.345**（文档口径，无源码）、opencode **dev@f7c122cc / @opencode/core 2.5.1**（源码）、Codex **rust-v0.177.1 / 68bee04**（源码）、dsh **0.2.2-rc.5**（源码）。
> **引用缩写**：`01#轴3`＝`01-claude.md` 轴 3；`02#五`＝`02-opencode.md` 第五节；`02b#轴5`＝`02b-codex.md` 轴 5；`03#§4.2`＝`03-dsh-loop-prompt.md` §4.2；`04#§6.2`＝`04-dsh-tools-perms.md` §6.2；`00d#§2.1`＝`00d-landscape-and-public-dsh.md` §2.1。上游给的 `file:line` 本文原样传递，不二次加工。
> **证据强度差异必须先讲清**：claude **无公开源码**，其机制全部来自一手文档 + 单一二手逆向；另外三家有源码。所以「claude 列」的强度天然低于其余三列，**任何跨列对比都隐含这个不对称**。

---

## 一、结论摘要（10 行）

1. 四家共享同一个骨架（assemble → 采样 → 执行工具 → 回填 → 判断续跑），**分歧全部发生在骨架外围的三件事上**：谁决定前缀边界、谁决定终止、谁决定「结果怎么变成模型能读的东西」。
2. **只有 dsh 把「工具返回值」与「模型可见文本」拆成两份契约**（值必须无损 JSON + 独立 `render`），另三家都是「结果即文本」。这是 dsh 最硬的一处结构性优势，也是它唯一一处「比另三家都严」的协议设计。
3. **四家都没有主 loop 的硬迭代上限**；opencode 是唯一有「软步数上限」（注入 assistant 消息 + `toolChoice:none`）的，Claude 只有子代理 `maxTurns` 与 Stop hook 8 次封顶，codex 与 dsh 明确无上限。dsh 的独特问题不是「没上限」，而是**它自己有 token-meter 计量服务却不做预算执行**。
4. **压缩是四家共同撞的同一堵墙**：改历史 ⇒ 前缀缓存必废。差异在「付几次」：codex 压缩时一次付清；opencode 用 epoch + 5 条测试不变量守；Claude 明确「清够多才划算」（`clear_at_least`）；**dsh 是唯一「两把刀」（spill 12500 token / pruner 8192 字符）叠在同一个会话里、单位不同、互不联动的**。
5. **dsh 的压缩触发点被外部普遍误读**：`thresholdRatio: 0.8` 不是「80% 窗口」，真式是 `min(W×0.8, W−maxTokens−65536)`，128K 窗口下实际 ≈**42%**（`03#§4.2`）。这条直接影响方案席调参，已单列为冲突 #2 并裁决。
6. **权限的表达力：opencode 最宽（三态规则表）> codex 最细（逐路径 + 分档）≈ Claude（六步流水线 + 模式）> dsh 最窄（sandbox × approval 二维，无工具维度）**；但**执行边界的硬度反过来**：codex / Claude 有内核级沙箱，dsh 只有 bash 是内核层、fs 是自陈「策略围栏、接受 TOCTOU」，opencode **完全没有沙箱**。
7. **子代理结果回传是 dsh 信息量最少的一处**：工具只返 `{kind:'activation'}` 票根，真结果以 **user 消息**异步投递、**只含最后一条 assistant 文本**，且**绕开所有工具级预算**（spill/pruner 都管不到）。
8. **dsh 有三处「比另三家都严」且值得保留**：持久化 fail-closed（进工具体前必 flush）、重试与工具执行结构性隔离（不可能二次执行工具）、并行结果严格 model-order 连续提交（call/result 必配对、日志可重放）。代价分别是 IO、误判、队头阻塞。
9. **上游 5 份文件之间有 16 处实质冲突**，其中 6 处影响机制结论（不是措辞问题），已逐条裁决；**5 处无法裁定，保留并列**（含 Claude 的 `−13000`、codex 的「无上限」范围、dsh 的 static prefix token 数）。
10. 公开横向材料只覆盖四家的**三列**（prefix 大小 / 工具数 / 压缩策略，见 Freehand Table 1），**loop 终止、结果回传编码、并行语义、错误回传这四块在公开材料里是空白**——这四块正是本文与 03/04 席的原创部分，也是方案席唯一没有「外部标准答案」可抄的地方。

---

## 二、四方 × 十维对比表

> 单元格写机制要点；确实没有的写「无此机制」并注明依据。同一格里若有版本/口径分歧，指向第四节冲突编号（`#C2` 等）。

### 2.1 维度 1–5

| 维度 | Claude Code（2.1.345，无源码） | opencode（f7c122cc / 2.5.1） | Codex（0.177.1 / 68bee04） | dsh（0.2.2-rc.5） |
|---|---|---|---|---|
| **① 系统提示词组装** | 按**变化频率**分三层（system prompt / project context / conversation），缓存按前缀精确匹配、无 per-file 缓存。**CLAUDE.md 与 output style 不进 system prompt**，走 `<system-reminder>` 注入 conversation；MCP 工具定义默认不进上下文（tool search 只加载 names + server instructions）。SDK 三起手式：`minimal`（**不含安全指令**）/ `claude_code` preset / 自定义。二手（v2.1.287）：6 静态块 + ~27 动态块，用哨兵 `__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__` 切静态/动态段，块名进缓存 key。`01#轴1` | 基座 **16 行**（`system.txt:1-16`，自带两条元规则：`<system-update>` 是 harness 指令、`<background-result>` 不是我说话）。请求里 **system 只有两段**（`model-request.ts:126-136`：①agent.system ?? 基座+工具指南 ②Instructions 基线）；官方说的「六层」是第②段内部的渲染顺序。第②段 **12 个指令源按「跨会话共享度」排序**（codemode→…→entries→**agent 最后**），注释明说为 prompt-cache 前缀。内容寻址 `sha256(canonicalJson)` + `epoch_start/through_seq` 状态机；指令文件变更下发 **unified diff**；5 条不变量由 782 行 harness 测试守着（**只有 compaction 与工具集变化允许 rebuild**）。`02#一` | 请求里**已无 `instructions` 字段**：base 指令降级为 **`input[0]`、role=developer**、id＝内容哈希。正文来自模型元数据 `instructions_template()`，**空模板合法**。AGENTS.md：向上找 `.git` 为 root → root→cwd 逐层拼接 → **一条** user 消息（marker `# AGENTS.md instructions`…`</INSTRUCTIONS>`，目录在正文 ` for {dir}`）；untrusted 项目**不加载**；`project_doc_max_bytes` 逐条扣；20 个哨兵前缀**靠文本前缀白名单**识别（老消息无 kind 元数据）。`ConfigurationUpdate` 在请求副本上**折叠只留最新**。`02b#轴1` | **四条注入线**（不是三条）：①sections（`SECTION_ORDERS` −1000…10200，升序 + code-unit 名字序，跨机确定）②runtime context（**6 项**：cwd/sandbox/approval/subagent/harness-source/web-surface，以 user 角色 `<system-reminder>` 快照，**变化才追加**）③tools（名字典序白名单投影）④`agent/pre-step` 追加的 user 消息（AGENTS.md / 时间 / skill 目录 / 记忆插件）。system 是 surface **node 0 的一条 `system/message`，不是请求字段**；DeepSeek 路由序列化到顶层 `system` ⇒ 文本变更即**就地替换 node 0 = 全段前缀失效**。`complete:true` 可让某 section 成为唯一系统提示。`03#§2.1-2.6` |
| **② 上下文压缩** | 触发点是**模型级窗口**而非固定比例：Sonnet4.6/Opus4.6 未开 extended＝200K；原生 1M 默认 `auto`＝窗口 400K、**实际 ~367K 触发**；`/autocompact 1M`→**~967K**。五级可配（命令/设置/启动参数/环境变量/子代理 frontmatter）+ `idleCompaction`。压缩后存活有 **13 行清单**：项目根 CLAUDE.md / unscoped rules / auto memory / plan 从磁盘重载；**path-scoped rules 与子目录 CLAUDE.md 会被摘要掉**；读过的文件最多回 **5 个**最近修改。平台侧另有「清理而非摘要」一路：`clear_tool_uses`（trigger **100k** / keep **3** / `clear_at_least`）+ `clear_thinking`。thrashing 熔断。`01#轴2` | 默认 `{auto, keep:15_000, background}`（`compaction.ts:275`）；阈值 `W − max(0.15W, 16k)`（`:1229-1237`）。**三态**：`native`（存 provider 加密窗口）/ `summary`（8 段固定模板）/ `background` 预写（`PRECOMPUTE_LEAD 60k`、`CACHE_LIFETIME 5min`、`CACHE_MARGIN 30s`、带 ≤40% 尾部）。摘要模板**显式禁止复述 AGENTS.md**（「下一个 agent 会单独收到最新版本」）。`SHRINK_STEPS 0.85/0.7/0.5/0.35` + `TRANSCRIPT_LEVELS` 五级降级（**最老先掉细节、最新一轮永不省略**）。**overflow 只恢复一次**。压缩后 `advanceEpoch` 前推基线。`02#二` | 两档入口（auto/manual）**共用一条实现**（`compact.rs:126-270`）；prompt 原文在 `prompts/templates/compact/prompt.md`（`include_str!`）。压缩后**不是「只剩摘要」**：初始上下文作 **prefix 重灌到历史最前**，且保留最近用户消息到 **20 000 token** 预算（超预算单条被截断而非丢弃）。触发在 turn 循环：`token_limit_reached` → `MidTurn`/`PostTurn`；另有 `async_compaction::maybe_start` 预压缩。`02b#轴2` | **四套机制，单位不同**：ⓐ spill（执行期，**12 500 token** → 落盘 + 首尾 + locator 页脚）ⓑ tool-result pruner（压缩期，**8 192 字符 / code point**，头 4 096 + marker + 尾 1 024）ⓒ conversation compaction（`min(W×0.8, W−maxTokens−65536)`，**128K 下 ≈42%**；保留＝**从最新往回累加**至 16% 预算）ⓓ image offload。区间规则：system node 0 **永不进**、tool-call/result **配对不拆**、`context-overflow` 时保留预算**置 0**。摘要**复用对话前缀做 warm cache**，指令挤在最后一条 user 消息。`compaction/start` 是 **durable 锁**：崩溃留孤立 start → **永久阻断该会话压缩**；pre-step 压力压缩**吞掉一切异常**只 `warn`。`03#§4`、`04#§3.4` |
| **③ loop 迭代与终止** | `stop_reason` 驱动 while（`tool_use` 续、其余退出：`end_turn/max_tokens/stop_sequence/refusal`）；服务端工具撞上限返 `pause_turn`，**重发含 paused 响应**续跑。**7 类终止信号**：模型不再产 tool_use／子代理 `maxTurns`（标 **partial** 可 resume）／**Stop hook 连续续跑 8 次封顶**（`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` 可提）／压缩 thrashing／用户 `Esc`（排队消息在**当前批结束后同 turn 内**读取）／`EndConversation`（极窄）／**权限拒绝不退出 loop**。任务追踪工具**按模型代际裁剪**（新模型不给，理由是「定义与提醒占上下文」）。`01#轴3` | **两层循环**：外层 `drain` 取 durable 输入，内层 `runStep` `while(true)`。每步固定顺序：`estimatePrompt`→自动压缩→`precompute`→**步数上限判定**→`baseTranscript`→请求→`Outcome`。**7 个 Outcome 分支**（Completed / Retry / OutputLimit / Compacted / TrimMedia / RequireSignature / RecoverFull）。`length` **连续 3 次**才判失败，否则注入 `CONTINUE_AFTER_OUTPUT_LIMIT` 继续。**步数上限＝注入 `MAX_STEPS_PROMPT` 当上一条 assistant + `toolChoice:none`，但保留工具定义**（为不破坏缓存前缀），属**软限制**。`settleStaleCompactions/ToolCalls` 收尾。`02#三` | **单 `loop {}`**，一次迭代＝一个 step；终止 `next.is_finished()`；续跑 `needs_follow_up = model_needs_follow_up ∨ has_pending_input`（**用户插话也算 follow-up**），`worker_self_stop` 抑制一次。**无 turn/step 上限**：源码注释直陈「as long as compaction works well… we shouldn't worry about being in an infinite loop」（`turn.rs:820`），53 个已抓文件 `max_turns` **零命中**。退出路径分散在 `is_finished / should_retry / worker_self_stop / 中断` 四处。`02b#轴3` | `kick()` 外层 `while(turn())` + `turn()` 内 `while(true)` 逐 step（step＝一次模型调用 + 一批工具）。**7 类 turn 出口**：`completed` / `max-tokens`（**粘性**：先到顶不被后续覆盖）/ `blocked`（pre-step reject）/ `aborted` / `error` / `concludesTurn`（工具声明）/ `interrupted`（resume 补写）。**6 类 step 级出口**，含两个「不烧请求就结束」：`turnEnds && 无 claimed 消息`、首 step 空消息。`agent/turn-stopping` serial 钩子可 `steer` **反悔续命**。**无 turn/step/token 预算**（全量 grep `maxTurns|maxSteps|maxIterations` 零命中）。inbox **双队列**：`next-turn` 每 turn 取 **1** 条、`next-step` 每 step **全取**。`03#§3` |
| **④ 工具定义与协议** | 三类：**user-defined**（客户端执行）/ **Anthropic-schema**（客户端执行，官方称 schema 是 "trained-in"、调用更可靠）/ **server-executed**（Anthropic 侧跑自己的 loop）。`strict:true` 走 **grammar-constrained sampling**；JSON schema 只缓存 24h。工具输入可增量流式，流内可出现 `overloaded_error`。**描述即提示词**：Todo 描述从 ~9 100 字符压成一句 + 枚举 + 一条规则。`01#轴4` | `Tool.Service` 用 `snapshot(policy)` 按权限过滤；schema 用 Effect Schema 内联；`execute` 是**保留名**（只有 Code Mode 能注册）；**Code Mode 会把 MCP/非 direct 工具折进 catalog**，只对外暴露 `execute` + direct 工具。`model-policy.ts` **按模型分叉**（Code Mode 下隐藏 `glob/grep/webfetch`；GPT-5+ 用 `patch`，其他用 `edit`+`write`）。**权限请求由每个工具自己发**，registry 不注入 helper。`02#四` | 三种 spec 形态：`ResponsesApiTool`（含 **`strict` 字段但注释自认 TODO 未实现**）/ `FreeformTool`（apply_patch 这类）/ `ResponsesApiNamespace`（分组）。`defer_loading` + `tool_search`（先不注入、检索到再加载）；`ToolExposure::Hidden`（存在但不 advertised）。**MCP 工具序列化硬上限 8 000 B**。`02b#轴4` | `ToolDefinition = ToolSchema + output{schema, render, presentationMeta?} + execute`；**body 只准返回无损 JSON**（`snapshotJsonValue` → `validate` → `deepFreeze`，`undefined/NaN/循环引用` 一律 `INVALID_TOOL_OUTPUT`）；**校验与渲染分离**。model schema 是**白名单投影**（只出 `name/description/parameters/deferLoading`，`execute/output/timeoutMs/isConcurrencySafe` **结构上不可能泄漏到 wire**）。ScopedLayers 就近遮蔽 + 同层重名抛错 + `run_code` 永久保留。`when` 条件 → **step 级 admission**（每步一次异步求值，慢条件拖慢整个 step）。`04#§2` |
| **⑤ 结果回传** | 走下一条 user message 的 `tool_result`：**每个 `tool_use` 必须恰好一个 `tool_result`**、`tool_use_id` 配对、**全部挤在同一条 user message 且排在文本之前**；没执行也要回 `is_error:true`。具体预算：`Bash` 成功内联 ~**30 000 字符** / 失败 ~**10 000** 头尾摘要；`Read` 超限返首页 + `PARTIAL view`；`Glob` 上限 **100** 文件；`WebSearch` 上限 **200** 次。**单次工具响应总预算 25 000 token**；截断与错误文案都要「steer the agent」。权限拒绝是**反馈不是错误**（`PermissionDenied` hook 可 `retry:true` 反转）。`01#轴4` | 统一 `Tool.NormalizedResult`。**硬上限 2 000 行 / 50 KiB / 保留 7 天**（`tool-output.ts:13-16`）；超限**只留开头**（`end = min(afterLines, byteBoundary)`）+ **全文落盘** + 尾部 marker `[showing lines 1-N of M; full output saved to <path>]`。**错误信息同样受此上限**（长栈会被截掉）。结果只有文本，无结构化指针。`02#四` | **固定人类可读文本骨架**：`Exit code: / Wall time: / Total output lines:（仅截断时）/ Output:`；超时前置 `command timed out after N milliseconds`。`call_id` 是**输入/输出配对的唯一键**。截断统一走 `TruncationPolicy`。**exit code 在正文里，不在 metadata**。`02b#轴4` | **三层「变小」各管一段**（见 ② 维）。`ToolResultMessage = {role:'tool', toolCallId, content, isError, source:{kind:'tool',callId}}`；**错误走同一编码**：`Error: ${msg}` + `isError:true` + `error.info{name,code}`——**只有 `HarnessError` 带 code**。有三个「可改内容」的点、顺序不可换：`projectContent`（工具自预置）→ `tools/post-execute`（任意插件，`accept` 可换 value/content、`block` 变 isError）→ `finalizeContent`（只改 content）。`additionalContexts` **挂在整批之后**进 `next-step`，**明确放弃逐 call 对齐**。日志无损（`sourceEventSeqs` 可回溯）但**模型可见的是替换后版本**。`04#§3` |

### 2.2 维度 6–10

| 维度 | Claude Code | opencode | Codex | dsh |
|---|---|---|---|---|
| **⑥ 并行调用** | API 侧**默认开**，只能从 `tool_choice.disable_parallel_tool_use` 关（不是顶层参数）。**执行顺序是客户端责任**（API 不规定）；因前一个失败没跑后面的**仍要回 `is_error`**，模型下轮会重发。官方建议在 system prompt 写「Only batch tool calls that are independent」。`PostToolBatch` hook 是官方最明确的**「批」一等事件**（整批 resolve 后、下一轮模型调用前）。子代理并发 **≥20**（`CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`），撞上限报错并**明说不要重试**。二手：工具上有 `isReadOnly()` 与 `isConcurrencySafe()` 两个**独立布尔**，`Bash` 委托 `isReadOnly`。`01#轴5` | **流事件到达即 `forkScoped` 一个 fiber 立刻执行**，不等 stream 结束；`Effect.raceAll`：**任一失败即取消兄弟**（注释理由：等全部会把 decline 藏在还活着的兄弟后面）。提示词层强制「**并行是默认**」（基座第 7 行 + Code Mode 版要求一个脚本里 `Promise.allSettled`）。**没有 per-tool 并发安全声明**——全部并行，靠取消兄弟收敛。并行权限弹窗**按批次结算**。**`claude-agent` provider 例外：必须串行**（一次只记一个 call ID）。`02#五` | 请求级 `parallel_tool_calls && !use_responses_lite`；调用级**逐工具授予**：可并行的拿**读锁**并发、其余拿**写锁独占**（默认 false）；**`Hidden` 工具一律不并行**。**结果按序在流结束后收集**（`// collects results in order only after its stream ends`）。`ToolAbort::BeforeDispatch` 取消路径。**并发上限未见**（`02b` 未证实 #3）。`02b#轴5` | 一批多 call 成 batch；**只有 `isConcurrencySafe() === true` 才进并行池**（省略/抛错/非 `true`/非法 `defineTool` 一律 **exclusive**）。默认上限 **10**，但同一数字在**三处互不联动**（loop `constants.ts:6` / native executor `()=>10`（死默认）/ PTC `maxParallelSubCalls:10`（真约束））。**滚动池 + 屏障 + 栅栏处重新分类**。**严格 model-order 连续提交**（`commitReady()` 遇 `undefined` slot 就停）⇒ **队头阻塞**。**`prepare`（pre-execute + approval）串行 `await`**，只有 dispatch/body 重叠。abort 合成 `ABORTED_BEFORE_DISPATCH` 保证 call/result 一一配对。`04#§4` |
| **⑦ 错误与重试** | 传输层：**最多 10 次**指数退避（529 起始 500ms、上限 32 000ms），`CLAUDE_CODE_MAX_RETRIES` 上限 15。**幂等红线**：一旦已产出文本块**或**工具调用，中途失败**不再重试**（原文理由 "could execute the same tool calls twice"）——保留已完成内容、从结果继续。上下文超限→**降 `max_tokens` 重试**。**不重试清单**：TLS 校验失败 / 组织策略拒绝（**且不切 fallback**）/ Bedrock content-type / 流后无 message。watchdog 无人值守档（越 `MAX_RETRIES` 持续重试）。fallback 链（认证/计费/限流/请求过大/传输/组织策略**从不**触发）。MCP 掉线最多**重连 5 次**。`StopFailure` hook 带 **error 枚举**。`01#轴6` | **三层重试叠**（provider 包 → 会话 runner → 压缩 send 循环）：2s 起指数、单间隔封顶 10s、最多 10 次；`Retry-After` 尊重但**上限 15 min**。**网络不可达单独预算**（`ENOTFOUND/EAI_AGAIN/...`，封顶 30s，**最多撑 1 小时**，不吃通用配额；`connection refused` 被排除）。**超时单独限额 3 次**。结构性失败走**修复动作**而非盲重试：overflow→压缩一次／媒体超限→`recoverMedia`／签名被拒→`RequireSignature`／续写被拒→`RecoverFull`。一次性生成更保守（`retryOneShot`）。`02#六` | 唯一策略中枢 `responses_retry.rs`；模块文档给出四条原则（含「**Server advice controls timing without extending configured retry limits**」）。**不可重试终局错误枚举**：`ResponseIncomplete / UsageAccountingFailed / SessionBudgetExceeded / APISpendLimitExceeded / InferenceHookDenied`（理由：新一代生成修不了上一代的账单）。**内容过滤器不是重试而是「写上下文再重试」**（把错误转成提示词）。连接失败在 feature 开关下**无限重试**（5s 起翻倍封顶 60s）。**重试预算来自 provider 配置**（`stream_max_retries()`），**不是 harness 常量**。传输回退 WebSocket→HTTPS 并发一条 Warning。`02b#轴6` | **工具绝不重试**：抛错/超时/被拒都变成一条 `isError` 的 `tool/result` 交给模型。重试只在 **LLM 请求层**（`agent/request-error` 返回 `{kind:'retry'}` → **同一 step 内**重试）。**结构上不可能二次执行工具**：工具执行在 finish 判定**之后**，失败 attempt 不进 surface（只留 log 供 UI/遥测）。超时是**协作式**：只有声明 `timeoutMs` 且老实转发 `exec.signal` 的工具才有 deadline，pipeline 自陈「**cannot hard-kill same-process code**」；`bash` **没声明** `ToolDefinition.timeoutMs`（模型可控）。`03#§3.4.1`、`04#§5` |
| **⑧ 权限与沙箱** | **六步固定顺序**：`hooks → deny rules → ask rules → permission mode → allow rules → canUseTool`；规则内部 deny>ask>allow，**第一个命中即决定、具体性不改变顺序**（`Bash(aws *)` 的 deny 压得住更细的 allow）；**返回 allow 的 hook 不跳过 deny/ask**；`exit code 2` 的 hook 在规则评估**之前**终止。模式是**前置状态**不是规则（`auto` 默认 classifier＝**Sonnet 5** / manual / acceptEdits / plan / dontAsk / bypassPermissions）。OS 沙箱**只管 Bash**（macOS Seatbelt；Linux bubblewrap+socat + proxy）；网络：沙箱内无直连路由、`allowedDomains` **初始为空**、**默认不检查 TLS**、拒绝解析到本地地址、`strictAllowlist` 硬锁、`unsandboxed retry` 逃逸口。`01#轴7` | **一条规则 = `{action, resource, effect}`** 三态；`override` 层「默认 → agent → session，**最后一条匹配胜出**」；`fallback` 层 saved approvals **只在主策略给 ask 时生效**（allow/deny 不被覆盖）；**无任何规则命中 → ask**；多资源取格 `deny > ask > allow`。基座是**一条兜底 allow**（`* * allow`），所以写 `* * deny` 会**连带关掉外部目录**。shell 靠**内置解析器**：无法静态分析（eval/语法残缺）时，**只要配了任何 shell deny 就 `UnverifiableError` 直接失败**。托管 `policies` **只能收紧**（allow/ask 降 deny，从不授予）。**无 OS 级沙箱**：shell 就是宿主用户权限。`02#七` | `SafetyCheck{AutoApprove, AskUser, Reject}` + 5 种 approval 策略（`UnlessTrusted` 上挂着**作者自疑的 TODO**，与官方「untrusted 已退休」呼应但枚举仍在）。patch 判定＝**逐路径写权限 + 沙箱可用性两重门**，**全盘写策略直接 `return Ok(true)`**；注释承认「即使 patch 限制在可写路径，路径也可能是指向外部文件的硬链接」。平台沙箱**三套**：seatbelt / bwrap+linux / windows+mxc，**无 Landlock**。**沙箱只覆盖被 spawn 的命令**（不包 MCP）。`02b#轴7` | **六道闸，但 stock 组合只有三道真在场**：executor `source.reject`（无人用）／`tools/pre-execute` 的 **ask 分支无生产者**（唯一生产者 `dsh-experimental-auto-review` 未挂载）／`ctx.approval`（**只在工具体内 escalation 时被调用**）／`tools.guard()`（只有 3 个非默认包）／工具体内 escalate／沙箱后端。**approval 在 guards 之前**（先问人再跑 guard）。approval 只有 `ask`/`never` 两值、四结局三码。**stock 下 approval 的唯一触发场景是「沙箱加宽」**——**不存在「写文件前先问」**。fs 沙箱**自陈是策略围栏不是内核边界、接受 TOCTOU**；bash 沙箱是真隔离。preset 只有 **sandbox × approval 二维、无工具维度**；改预设是**三次连续 append、无事务**。`04#§6` |
| **⑨ 子代理** | **五种并行形态**（subagents / agent view / agent teams / projects / dynamic workflows）。隔离是**上下文级**：初始＝自己 system prompt（+环境细节）+ 委派消息 + **完整 CLAUDE.md 层级** + git status + 预载 skill + 兄弟名单；**不传**主对话历史/已调 skill/已读文件/output style/主会话 auto memory/父窗口大小。`fork` 继承整段对话并**强制继承父模型**。工具是子集（`disallowedTools` + 正文 READ-ONLY + `omitClaudeMd`）。`isolation:"worktree"` 给独立 git checkout；agent teams **不做** worktree 隔离（要求 partition the work）。撞 `maxTurns` 标 **partial** 可 `SendMessage` 续跑并复用 prompt cache。`01#轴8` | **调用即返回、后台执行**：返回 `sessionID` 并告知「idle 时会收到 `<background-result kind="subagent">`」；新子会话 **fresh context**（prompt 必须自包含），带 `sessionID` 可续聊且**可切 agent/模型**。**深度默认 1**（`experimental.subagent_depth ?? 1`）。可调用清单（`id: description`）写进工具描述供父模型挑。结果与生命周期解耦（崩溃恢复时 Job 拥有子会话）。`general` 的描述原文就是「并行执行多个工作单元」。`02#八` | 子代理 = **一个命名空间下的工具集**（`multi_agent_tool.rs`）。`spawn_agent` 参数含 `model`/`service_tier`/`environment_ids`，catalog 可覆盖默认值但**不能把 selector 变必填**。角色（custom agent）注入的是 **`developer_instructions`**。产物回流是**上下文碎片**（`inter_agent_message` / `inter_agent_completion_message` / `subagent_notification`），不是结构化对象。**并发与深度上限不在已抓文件中**（未证实 #4）。`02b#轴8` | 两个 provider：`spawn` **零父上下文**（「never sees the parent conversation」）/ `fork` seed 到父级**最后一个 `turn/end`**（当前 turn 排除、**一次性**、之后重放子代理自己日志）。工具面可 `tools.restrict()` **再收窄**（全安装包**唯一**调用点）。深度默认 **1 且单调不可降**（`max(session.header.delegationDepth, options)`，header 权威），到顶**不删工具**而是注入 runtime context（**为保缓存稳定**）。**结果不走 tool result**：工具只返 `{kind:'activation'}` 票根，真结果以 `source.kind='subagent-settled'` 的 **user 消息**异步投递，**仅含最后一条 assistant 文本** + stopReason。**文件系统不隔离**；审批可在委派时 seed 覆盖（**可能比父级更宽**）。`04#§7` |
| **⑩ 状态与记忆** | 会话＝**平铺 JSONL**（`~/.claude/projects/`），`--continue` 同 ID 追加 / `--fork-session` 拷贝到新 ID；**同 session 双终端 resume 会丢消息**（官方警告）。checkpoint＝**文件级快照、与 git 无关**：一会话保留最近 **100** 个、随对话保存、**~30 天 retention**、只覆盖文件改动（**远端副作用不可回滚**）、symlink/hardlink restore 时跳过。rewind **四种粒度**（Restore code / conversation / both / **Summarize from here 或 up to here**）。记忆三层：CLAUDE.md（managed/user/project/local，工作目录及上层启动加载、**子目录按需加载**，目标 <200 行、>4 MiB 跳过）+ `rules`（`paths:` frontmatter，**会被压缩摘要掉**）+ auto memory（`MEMORY.md` 索引**前 200 行或 25KB**，topic **不在启动加载**、由模型按需读、子代理默认不继承）。压缩后状态重建走**磁盘**。`01#轴9` | **SQLite + Drizzle**，会话是**事件溯源投影**（`session / session_message / session_part / session_inbox / instruction_entry / instruction_blob / instruction_state`）；进程全局 `SessionExecution` + Location 作用域 runner + **write-ahead claim 恢复**。记忆三类落点：指令文件（diff 增量）/ **个人记忆工作区 `home_memory`**（建 `memory/` `memory/projects/<name>/` `docs/` `scripts/`，以名为 `files` 的 reference 暴露给模型；**每小时最多一次的维护会话**读「自上次以来的对话」写 memory/固化成 skill）/ 会话历史本体（**压缩后旧消息仍持久保留**，只从模型可见历史里去掉）。文件快照是**独立 git 对象库**（按 model step 抓，`/undo` 同步回滚会话与文件），只在 git 仓库启用。todo **默认关闭**（flag）。**LSP 只剩配置面**（core 三处 TODO「after LSP runtime exists」）。`02#九` | `SessionState{history: ContextManager, history_reset: CancellationToken}`——**历史一换就 `cancel()` 掉所有绑在旧历史上的异步工作**（静默、无回调）。ContextManager 负责 token 记账（**真实 usage 与估算两套并存**）+ 入历史时按 `TruncationPolicy` 截断 + `replace/replace_compacted/drop_last_n_user_turns`。记忆＝**有界双角色上下文碎片**：读指令 `developer` / 抽取证据 `user`，按 **8 900 B** 硬截断。持久化在 ContextManager 之外（rollout JSONL + thread store）。`CompactHistoryMetadata`（含 `compaction_response_id` / `compaction_model_hash` / `window_number`）让压缩**可审计可复现**。`02b#轴9` | **唯一真相是 append-only session log**（`~/.dsh/sessions/<escaped-cwd>/session-<id>/session.v4.jsonl.zstd` + `.lock`，格式代 **v4**、逐代 migration）；**surface**（当前可见节点序）由 log 上 `surfaceOp` 折叠，所有投影（token 计量 / inbox / plan mode / 时间 / legacy prompt）都是 **log 的折叠函数**。恢复＝重放 log + 补写 `turn/end{interrupted}` + `TOOL_OUTCOME_UNKNOWN` 补未知工具结果 ⇒ **「assistant tool-call 必有 result」这条适配器不变量永不破**。持久化**fail-closed**：`llm/stream` 在**拿到第一个 chunk 之前** flush、顶层 `tools/execute` 在**进入工具体之前** flush。**没有跨会话记忆服务**：只有 AGENTS.md 文件注入 + `dsh-goal` 持久任务 + session 历史；记忆必然是插件能力（section / pre-step user 消息 / `systemPrompt.context` 三条路径）。`03#§5` |

---

## 三、② 横向对比核实结论（接 00d）

### 3.1 公开材料里哪些是真横向

| 材料 | 覆盖 | 机制深度 | 判定 |
|---|---|---|---|
| **Freehand（arXiv 2612.02442v2）Table 1** | claude / opencode / codex / **dsh** + Gemini CLI / Pi / Copilot CLI / Aider，共 8 个 | 只有 **3 列**：static prefix token 数、默认工具数、默认上下文管理策略 | **四方都在，但只到「三列」深度**。唯一能外部对照我们数字的材料；作者是对手方、**dsh 版本未标** |
| **What Does a Harness Buy（arXiv 2610.04433）** | claude / opencode / mini-SWE-agent | pass rate（含重跑对照）、cost、preamble token、compaction 频率 | 方法最严谨，**不含 codex / dsh**；v1→v2 结论被修订过 |
| **xiaonancs 第 24 章** | codex / claude / opencode | 实现栈、协议层、hook、沙箱层位、子代理拓扑、持久化、compaction | Codex 侧一手源码，**另两侧作者自陈为二手**；有 5 张 mermaid 图 |
| morphllm 对比页 | opencode / claude | stars、prompt 组件拆解、工具清单 | 商业内容站，逆向声明不可核 |
| 机智流《五把手术刀》 | claude / codex / Gemini CLI / opencode / Cursor | Agent loop 模式、停止条件、上下文策略 | **表格级拼贴，无 trace、无源码**，数值与其他源冲突（见 #C12） |
| Harness-Bench（arXiv 2605.27922） | v1：6 个可配置 harness + Codex；**v2 改称 native harnesses，出现 claude/codex/opencode 行** | harness 效应下的 score/completion/安全/过程/效率 | **版本漂移严重**，引用必须带版本 |

### 3.2 明确结论

1. **「claude / opencode / codex / dsh 四方机制级横向对比」在公开材料里不存在。** Freehand 是唯一四方都覆盖的，但只到三列；其余材料最多到三方且其中一方的机制深度必然降级（无源码）。
2. **dsh 的公开深度分析存在**，且不止一类：带 `file:line` 的 GitHub Discussion（#110 三条装配线、#2578 loop 终止判据）、第三方 handbook 与 system-prompt 调查报告、带真实 trace 的中文实测（元宝 PM）、以及学术审计（Freehand 把 dsh 当被审计对象）。→ 详见 `00d#§3`。**但没有任何一条公开材料拆过 dsh 的「结果回传编码 / 并行语义 / 错误回传」**——这三块在本文与 04 席之前是空白。
3. **因此本文的定位不是「复述公开对比」，而是「第一次把四方拉到同一套维度上」**；其中 dsh 一列的证据全部来自本地源码（`03`/`04`），公开材料只当**对照假设**。
4. **反向提醒**：00d 列了 12 条「广为传播但无一手来源」的元结论。本文对比表**刻意不写**其中任何一条的数字（Claude 工具总数、`26 种 hook`、`75–92%` 压缩阈值、dsh `6.5K prefix`、缓存命中 99%、插件数量）。凡本文出现的数字都带 `file:line` 或标注「口径未证实」。

---

## 四、③ 分节差异分析

> 每节三段式：**共同问题** → **各自解法与代价** → **dsh 的差距 / dsh 更严的地方**。凡我新加的判断标「推断」并写推翻条件。

### 4.1 系统提示词组装：问题不是「写什么」，而是「哪一段可以变」

**共同问题**：四家都把提示词当成**缓存前缀**而不是「一段文字」。一旦承认前缀要稳，就必须回答：哪些内容允许变、变了往哪放、怎么让模型知道「这条不是用户在说话」。

**解法分四派**：

- **Claude：按变化频率分三层，把「用户可改的东西」全部赶出 system prompt。** CLAUDE.md / output style / hook 的 `additionalContext` / skill 名单 / 任务催促 / 文件变更提示——**全部走 `<system-reminder>` 进 conversation**。代价：指令会随压缩被摘要掉（`01#轴1` 代价段），所以「规则写在哪一层」变成一条隐性的设计约束；而且模型必须被额外告知「这些标签是 harness 注入的」，否则会把注入内容当用户指令（官方文档明确提醒自写 system prompt 时要补这句）。
- **opencode：把「指令源」变成内容寻址的 typed source，按跨会话共享度排序，变更走 diff + epoch。** 请求里只有两段 system，第②段内部 12 个源按「谁变得更慢」排（agent 源**放最后**，因为切 agent 就会变）；指令文件改动下发 **unified diff** 而不是重述全文；还有 5 条不变量由 782 行测试守着。代价写在 `02#一` 代价段：任何一处渲染字节变化就算 cache miss，**只有 782 行 harness 守得住**；而且「工具集变化」已被列为**允许打破前缀**的例外，切 Code Mode 一定付一次全量 prefill。
- **codex：把 system prompt 降级成「一条 developer 消息」，靠内容哈希 id + 哨兵文本前缀做身份。** 请求里已无 `instructions` 字段；base 指令是 `input[0]`、`role=developer`、id＝`id_by_content(…bytes)`。AGENTS.md 是**一条** user 消息、目录写在正文；配置变更追加 `ConfigurationUpdate` 后在**请求副本上折叠只留最新**。代价（`02b#轴1` 代价）：碎片注册表 + 哨兵白名单 + 内容哈希 + 请求侧去重**四套并行机制**，新碎片忘了登记前缀就会被当成普通用户文本。
- **dsh：四条注入线 + 「值放 runtime context、规则放 section」的分工。** 最关键的分离是：**换 cwd / 换沙箱 / 换 GUI 端口不进被缓存的 system prompt**，而是进 runtime context 快照（`03#§2.3`，注释原文即此意）。第④条线（pre-step user 消息：AGENTS.md / 时间 / skill 目录）是外部材料**没写到的**。

**dsh 的差距**：`system` 是 **surface node 0 的一条消息**，DeepSeek 路由把它序列化到顶层 `system` 字段；一旦文本变（plan mode 开关、model 切换、preset 换 persona），就**就地替换 node 0 ⇒ 整段前缀失效**（`03#§2.7`、`04#§9` 第 4 条）。opencode 的做法（epoch + 只追加增量）与 codex 的做法（配置变更折叠成 fragment）都避免了这一刀。→ **这是 dsh 在提示词维度最贵的一处缺陷**，且它恰好发生在最频繁的动作上（切 plan mode）。

**dsh 更严的地方**：`SECTION_ORDERS` 用「显式 order + **code-unit 名字序**」兜底，**跨机器确定**（`03#§2.2`）——另三家的顺序要么靠文档、要么靠代码隐式顺序；opencode 的 `context.ts:244-261` 也是硬编码序，但它是**单一数组字面量**，第三方无法插入。dsh 允许插件在表内占位。代价是「想让两段文本挨着必须占相邻数字」，语义耦合在常量表里。

**推断 1**：dsh 的 `complete: true` + `dsh-persona` 组合，实际等价于 opencode 的「agent.system 覆盖基座」，但 dsh 的 `complete` **仍会跑完 waterfall**（tools/context/variables 照常解析），所以它能保证「工具定义与 persona 解耦」，而 opencode 的 agent.system 直接替换整段。**推翻条件**：若 opencode 的 `agent.system` 也在替换后仍注入工具指南，则两者等价。

### 4.2 上下文压缩：四家都在付「改历史 ⇒ 缓存必废」的账

**共同问题**：上下文满了必须丢东西；但丢东西等于改写历史，而历史是缓存前缀的载体。于是真正的问题变成：**付几次全量 miss、丢哪些东西、丢错了怎么知道**。

**解法与代价**：

| | 丢什么 | 付几次 miss | 失败可见性 |
|---|---|---|---|
| Claude | 早期详细指令（`paths:` rules、子目录 CLAUDE.md **会被摘要掉**）；文件只回 5 个最近修改 | 摘要 1 次；`clear_tool_uses` **另付 1 次**（官方明说「清够多才划算」，故有 `clear_at_least`） | thrashing 熔断 + 报错文本 |
| opencode | 摘要 8 段；`epoch` 前推使基线重渲染；`TRANSCRIPT_LEVELS` 五级降级（最老先掉细节，**最新一轮永不省略**） | 摘要 1 次（rebuild）；后台预写按 **cache 生命周期**计时（`CACHE_MARGIN 30s`），**cache 过期就不写** | `settleStaleCompactions` 把 `running` 标 `interrupted`；overflow **只恢复一次** |
| codex | prefix 重灌 + 最近用户消息到 **20 000 token** | 压缩点**集中支付 1 次**（H1 的 quadratic 代价） | `CompactHistoryMetadata` 让压缩**可审计可复现**；`MAX_POST_TURN_REMOTE_COMPACTION_RETRIES=2` |
| dsh | system node 0 **永不进**；tool-call/result **配对不拆**；尾部按 16% 预算保 verbatim；溢出时保留预算**置 0** | **可能付 2 次**：pruner 在压缩**之前**就地 replace 一批 tool/result（第一个被剪节点之后全废），随后摘要再把中段 replace（从替换点之后全废） | pre-step 压力压缩**吞掉一切异常**只 `warn`（无 durable 事件）；压缩锁崩溃留孤立 `start` → **永久阻断** |

**dsh 的差距（三条，按可修收益排序）**：

1. **两把刀单位不同、互不联动**：spill 是 **12 500 token**（部署级常量，会话/模型不可调），pruner 是 **8 192 字符 ≈ 2k token**（`04#§3.4`）。一个 8k token 的结果**先躲过 spill（12.5k 以下不落盘）**，再被 pruner 按 2k token 口径剪一刀 —— 两道闸各剪一刀、剪法不同。claude 只有一个 25k token 总预算 + 一条 `clear_at_least` 原则；opencode 只有 `tool-output` 一个 2 000 行/50 KiB 硬上限；codex 只有一条 `TruncationPolicy`。**dsh 是四家里唯一「两道闸、两种单位、且都可能改历史字节」的。**
2. **压缩失败不可观测**：pre-step 压力压缩吞异常只 `warn`，重启后**没有任何事件可查**（`03#P0-2`）。opencode 有 `settleStaleCompactions`，codex 有 `CompactHistoryMetadata`，claude 有 thrashing 报错。**dsh 是唯一「失败后不可观测」的。**
3. **压缩锁不可回收**：`compaction/start` 是 durable 锁，崩溃留下孤立 start 就**永久阻断该会话后续所有压缩**（含 `/compact` 的 busy），只能新开会话（`03#P0-3`）。另三家都没有这个失败模式（codex 的 compact 失败会「compaction death spiral」但可 resume；opencode 有 interrupted 结算；claude 有熔断）。

**dsh 更严的地方**：区间选择的三条硬规则（system node 0 永不进、配对不拆、溢出时置 0）比另三家都明确。opencode 有「最新一轮永不省略」，codex 有「最近用户消息 20k」，claude 有 13 行存活清单 —— 但**只有 dsh 把「tool-call/result 配对不得被切断」写成区间选择的硬约束**（`region.ts:143-147`）。这条保护的是适配器不变量，另三家靠的是「别切」的默契。

**推断 2**：dsh 的 `headroomTokens = 65536` 绝对量，是「为 128K 窗口设计的」，一旦跑到 32K 上下文的模型上，`min(W×0.8, W−maxTokens−65536)` 会**退化成负数或极小值**，压缩几乎每步都触发。**推翻条件**：若 `config.ts:191-197` 对 `pressureBudgetTokens ≤ 0` 有显式保护（本轮未读到），则压缩退化为「按 retainRatio 保守压」而非每步触发。

### 4.3 loop 迭代与终止：四家都把「什么时候停」交给模型，但没有一家敢完全交出去

**共同问题**：ReAct 循环的终止判据天然是「模型不再请求工具」。但这个判据有两个洞：模型可能永远请求工具（跑飞），也可能在错误的状态下停止（早停）。四家的差别是**各自堵哪个洞**。

**解法与代价**：

- **Claude**：堵「早停」和「被 hook 无限续命」。7 类终止信号里最有信息量的是 **Stop hook 连续 8 次封顶**（这是唯一一家明确给「hook 把 turn 续命」设上限的）与**权限拒绝不退出 loop**（拒绝是反馈不是终止）。代价：**主 loop 无文档化硬上限**（`01#推断3`），成本控制外包给「模型判断 + 用户中断 + hook 熔断」；任务清单脚手架还按模型代际撤掉，等于把 loop 稳定性押在模型代际上。
- **opencode**：唯一**有步数上限**的。做法很讲究：达到 `agent.info.steps` 后注入 `MAX_STEPS_PROMPT` 当上一条 assistant + `toolChoice:none`，但**保留工具定义**——注释明写是为不破坏 provider 缓存前缀（`02#三.5`）。代价：这是**软限制**（模型仍可能写出工具调用文本）；`length` 连续 3 次才判失败是启发式。
- **codex**：**明确拒绝设上限**，并把理由写进注释（「只要压缩够狠就不担心无限循环」）。代价（`02b#轴3` 代价）：退出路径分散在四处，行为难以静态推理；一旦压缩失效，一个 turn 可以长时间烧 token。
- **dsh**：**出口最多**（7 turn + 6 step），且有两个「不烧请求就结束」的出口与一个「数据决定的反悔钩子」（`agent/turn-stopping` 可 steer 续命）。代价：**无任何预算**，跑飞只能靠人取消或工具超时。

**dsh 的差距**：**它自己有 token-meter 计量服务，却不做预算执行**（`03#P0-6`）。这不是「没能力」，是「没接线」——`measure()` 已经在跑（压缩阈值判定就用它），但 `turn()` 与 `step()` 都没有读它。对比：opencode 的 `agent.info.steps` 是同一个思路的**已接线版本**；Claude 至少有 Stop hook 封顶与子代理 `maxTurns`；codex 至少把「无上限」写成了**明确的设计主张**（并有压缩兜底）。**dsh 处在最尴尬的位置：既没有上限，也没有「无上限是设计」的自觉**。

**dsh 更严的地方**：`max-tokens` 是 **turn 级粘性**（先到顶不被后续正常 step 覆盖），这保证「被截断」这个事实不会被一次幸运的后续 step 抹掉（`03#P1-1` 认为这是缺陷，我认为是取舍：代价是丢失「哪一步被截断」的粒度，收益是 turn 级终态单调）。→ 这条我标为**判断分歧**，不写进「更严」清单，只在未决清单里保留。

### 4.4 工具定义与协议：只有 dsh 把「值」和「文本」当两件事

**共同问题**：工具的返回值最终要变成模型能读的 token；但「日志要无损」「模型要省 token」「插件要能改措辞」三个诉求互相冲突。四家的差别是**在哪一层让步**。

**解法与代价**：

- **Claude**：靠 **schema 的 trained-in 性与 strict 模式**换可靠性。三类工具（user-defined / Anthropic-schema / server-executed），官方明说 Anthropic-schema「模型调用得更可靠、从错误里恢复得更优雅」；`strict:true` 用 grammar-constrained sampling 保证 input 合 schema。代价：**结果侧没有等价约束**——`tool_result` 就是内容块，靠「截断与错误文案要 steer the agent」这条写作纪律。
- **opencode**：靠**按模型分叉 + Code Mode 折叠**换工具面经济。`patch` vs `edit/write` 按模型选，Code Mode 把 MCP/非 direct 工具收进 catalog 只暴露 `execute`。代价（`02#四` 代价）：同一个修复在不同模型上走不同工具，**评测时不可直接比较**；`execute` 是保留名，第三方不能注册。
- **codex**：靠 **`defer_loading` + `Hidden` exposure** 换工具面经济，靠 `FreeformTool` 支持 apply_patch 这类非 JSON 工具。代价：**`strict` 字段的校验是 TODO 未实现**（作者自己写在注释里）、MCP 工具序列化 8 000 B 硬上限 —— 工具契约的严谨性**由各 handler 自己保证**。
- **dsh**：靠**双契约**换可验证性。`output.schema` 必须过 `validateJsonSchemaValue` + `deepFreeze`，body 返回非无损 JSON 直接 `INVALID_TOOL_OUTPUT`；模型看到什么由 `output.render()` 单独决定。于是 `post-execute` 可以**替换 value 再重渲染**，而不必撒谎改文本（`04#§1` 第 1 条）。

**dsh 更严的地方（本文认为这是 dsh 最值得保留的一处设计）**：

1. **值无损 + 渲染自由**：另三家都是「结果即文本」，改措辞就是改事实。dsh 让「改措辞」与「改值」分成两条路，且 `accept` 不允许同时给 value 和 content（`04#§3.3`，是刻意的「不许反悔」约束）。
2. **model schema 是白名单投影**：`execute/output/timeoutMs/isConcurrencySafe/present*` **结构上不可能泄漏到 wire**（`schema.ts:641-646`）。codex 靠 `ToolExposure::Hidden` + registry、opencode 靠 `snapshot(policy)` + Code Mode、claude 靠 tool search —— 都是**过滤**，只有 dsh 是**投影**（默认不出现，而不是「筛掉」）。
3. **`presentCall/presentResult`** 这类呈现层钩子，让 UI 视图与模型视图各自独立，另三家没有等价物（claude 的 UI 消费同一份 content）。

**代价**：写一个工具要写两份 schema，且 output 必须是无损 JSON；`execute` 收到的 args 是 `deepFreeze(detached)` 快照，**不能改自己收到的参数对象**（`04#§2.1`）。

### 4.5 结果回传：四家的「四道闸」位置完全不同

**共同问题**：工具结果必须足够小（省 token）、足够真（能干活）、可配对（适配器不变量）。

**解法与代价**（这是本文认为**四家分歧最大的一格**）：

| | 闸在哪 | 单位 | 错误也受闸？ | 溢出后去哪 |
|---|---|---|---|---|
| Claude | **工具内部**（Bash 30k 字符 / Glob 100 文件 / WebSearch 200 次）+ **响应级 25k token** | 字符与 token 混用 | 是（失败内联 ~10k 头尾） | 落盘给路径 + 预览 |
| opencode | **runner 统一**（`tool-output.ts`，2 000 行 / 50 KiB） | 行 + 字节 | **是**（`step.ts:168-184` 按同样规则转文本） | 落盘 + marker `[showing lines 1-N of M; full output saved to <path>]`，**只留开头** |
| codex | **`TruncationPolicy`**（统一函数） | 字节/行 | 是（同一函数） | 无落盘，正文里带 `Total output lines:` |
| dsh | **执行期 spill（12 500 token）+ 压缩期 pruner（8 192 字符）两层** | **token 与字符** | 是（错误走同一编码） | spill 落盘 + head/tail + locator 页脚 |

**dsh 的差距**：

1. **层位错位被外部普遍误读**：`8 192` 不是 executor 截断，是**压缩期**对 surface 上已存在的 `tool/result` 做 replace（`04#§8` 第 3 条，判为「矛盾（层位与单位都错）」）。opencode 是**执行期就拦**，claude 是**工具内部 + 响应级**，codex 是**统一函数**。dsh 是唯一「当时不拦、等压缩才拦」的 ⇒ 巨型结果在剪枝前的那几步**完整躺在上下文里**。
2. **pruner 只数 text block**：图片/附件计 0（`04#§9` 第 7 条），多图会话的体积控制实际只有 spill 一层。
3. **pruner 只处理当前 surface 节点**：一旦结果被替换过（spill 或前一次 prune），后续压缩看到的是替换后版本，**原始体积不再参与判断** ⇒ 长会话可压缩空间**逐轮缩小**（`04#§9` 第 8 条）。
4. **错误编码缺结构化身份**：只有 `HarnessError` 带 code，普通 `Error` 抛出来只有 message（`04#§3.2`）⇒ 第三方工具的错误在插件边界丢身份。claude 有 `StopFailure` 的 error 枚举、codex 有 `CodexErrorDetails` 十几种枚举。

**dsh 更严的地方**：**call/result 一一配对 + 日志可回溯**。abort 时给未开始的 call 合成 `ABORTED_BEFORE_DISPATCH` 结果（`04#§4.5`），`sourceEventSeqs` 指向被替换节点。claude 用「恰好一个 tool_result + 成组置前」的协议约束达到同样效果，但那是**协议层纪律**；dsh 是**运行时保证**（`batch.ts:271-280`）。

**推断 3**：`additionalContexts` 统一挂在整批之后（而不是逐 call 对齐），与 claude 的「tool_result 必须成组且置前」是**同一个保护动机**（保住 call/result 相邻性）。**推翻条件**：若实测发现 claude 允许在 tool_result 之间插入 reminder，则两者动机不同（claude 是协议强制、dsh 是主动放弃）。

### 4.6 并行调用：四种「并发安全」哲学

**共同问题**：哪些调用可以同时跑？谁保证结果顺序？失败怎么办？

**解法**：

- **Claude：客户端自由 + 批事件。** API 默认开、顺序责任在客户端；`PostToolBatch` 给了一个「批结束、下轮模型调用前」的拦截点。并发安全靠工具上的二手 `isConcurrencySafe()` 布尔 + 提示词写「只批独立调用」。
- **opencode：全并行 + 失败即取消兄弟。** 流事件到达即 fork，**没有 per-tool 并发声明**；`raceAll` 任一失败即取消兄弟（理由：等全部会把 decline 藏在活着的兄弟后面）。
- **codex：逐工具授予 + 读写锁。** 默认 false，可并行的拿读锁、其余拿写锁独占；`Hidden` 工具一律不并行；结果按序在流结束后收集。
- **dsh：严格 opt-in + 屏障 + 严格连续提交。** 只有 `=== true` 才并行（省略/抛错/非 true 一律 exclusive），其余是屏障；`commitReady()` 只推进连续 slot ⇒ **队头阻塞**。

**dsh 的差距**：

1. **`prepare` 串行、只有 `dispatch/body` 重叠**（`04#§4.4`）⇒ 10 路并行里只要一个要审批，其余 9 个的准备全排队。**「并行」的粒度是执行不是准备**。
2. **队头阻塞**：最慢的那个并行调用决定整批结果的可见时间（`04#§4.5` 代价）。opencode 是「谁先完成谁先 publish」，codex 是流结束后统一收，claude 是客户端自由 —— **只有 dsh 让「顺序严格」直接牺牲「延迟」**。
3. **上限 10 在三处互不联动**（loop / native executor / PTC），改一处不影响另两处，且 native executor 的 `()=>10` 实际是**死默认**（`04#§4.3` 代价）。

**dsh 更严的地方**：**结果顺序 = 调用顺序，且只在「连续有序」时提交**（`batch.ts:139-150`）。这保证了 `ToolExecutor.execute` 契约「Return one outcome per input call in input order」的可验证性，也让**日志可重放**成为可能。另三家的顺序保证要么弱（opencode 谁先完成谁先发）、要么靠事后收集（codex）、要么完全交给客户端（claude）。

**判断**：这是**确定性与延迟的直接交换**。dsh 选了确定性。是否值得，取决于「日志可重放」对 dsh 是不是一等需求 —— 从 `03#§5` 看它是（surface 由 log 派生），所以这个取舍在 dsh 的架构里是**自洽**的。

### 4.7 错误与重试：谁重试、重试什么、敢不敢重

**共同问题**：LLM 调用会失败、工具会失败、上下文会溢出。三类失败的最优策略完全不同，而**唯一不能让步的约束是「工具不能被执行两次」**。

**解法与代价**：

| | 谁重试 | 怎么保证不重复执行工具 | 代价 |
|---|---|---|---|
| Claude | 传输层重试 10 次；**幂等红线**：已产出文本或工具调用后**不再重试** | **靠一条人的纪律**（官方把理由写成 "could execute the same tool calls twice"），并主动放弃 turn 原子性 | 一次坏网络可耗几分钟；旋钮一堆（`API_TIMEOUT_MS`、首字节、watchdog） |
| opencode | 三层重试叠；网络不可达单独 1 小时预算 | 靠「overflow 只恢复一次」+ 结构性失败走修复动作；**并行失败即取消兄弟**（已成功结果不复用） | 最坏等待分钟级；15 min 的 `Retry-After` 上限可能占住整个会话 |
| codex | `responses_retry.rs` 唯一中枢；**重试预算来自 provider 配置不是 harness 常量** | 靠终局错误枚举（`ResponseIncomplete` 等）挡掉「重试也修不了」的一类 | `UnboundedConnectionRetries` 打开后断网让 turn 无限等待；退避曲线在未抓的 `codex_protocol::error` |
| dsh | **只有 LLM 请求层**（`agent/request-error` → `{kind:'retry'}` → 同一 step 内） | **靠结构**：工具执行在 finish 判定**之后**，失败 attempt 不进 surface ⇒ **结构上不可能二次执行工具** | 工具失败永远交给模型判断；重试对模型不可见（成本是 3 次输入 token）；超时协作式、不能硬杀 |

**dsh 更严的地方（本文认为这是 dsh 最硬的一条）**：`03#§3.4.1` 把这条论证得很完整——重试触发条件是「适配器归一化出的终止 finish（error/aborted）」，而工具执行在同一次 attempt 的 finish 判定**之后**；失败 attempt 的文本/tool-call 只留在 log、**不进 surface**，所以 `deriveMessages()` 里根本不会出现它们；已执行过的工具只可能来自本 turn 更早的 step，重试时作为**历史**回放。**结论：claude 要靠一条纪律（幂等红线）达成的事，dsh 靠代码结构达成了。**

**dsh 的差距**：**错误分类粒度最粗**。claude 有 `StopFailure` 的 error 枚举（rate_limit / authentication_failed / server_error / max_output_tokens / …）、codex 有 5 类终局 + 十几种 `CodexErrorDetails`、opencode 有七分支 Outcome；dsh 只有 `error.info.code`（且只有 `HarnessError` 带）。加上**没有 `nextAction`**（`04#§6.6`，核心全包 0 命中），「拒绝之后该怎么办」只能靠自然语言 ⇒ **插件无法程序化路由**。这是一处**协议缺口**而非实现遗漏。

### 4.8 权限与沙箱：表达力与执行力是两个正交的轴

**共同问题**：模型会说谎、会绕过提示词，所以「不许做」必须由代码而不是提示词保证；但「什么算不许」又要让用户能表达。

**先把两件事分开**（这是本文认为最容易被混淆的一处）：

| | 表达力（用户能表达多细的策略） | 执行力（谁最终拦） |
|---|---|---|
| Claude | 高：六步流水线 + 规则 specificity 无关 + 模式 + hook 可阻断 | **强**：hooks 在规则评估前可终止 + OS 沙箱（只管 Bash） |
| opencode | **最高**：`{action,resource,effect}` 三态表 + last-match-wins + 多资源取格 + 托管 policies 只能收紧 | **弱**：**无 OS 级沙箱**，shell 就是宿主权限 |
| codex | 中高：5 种 approval 策略 + **逐路径写权限 + 沙箱可用性两重门** + 全盘写特判 | **强**：seatbelt / bwrap / windows+mxc 三套平台沙箱（但只覆盖被 spawn 的命令，MCP 不受约束） |
| dsh | **最窄**：sandbox × approval **二维**，**无工具维度**；preset 改不动 `additionalWritableRoots` | **分裂**：bash 是真隔离（内核层），fs 是**自陈非安全边界的策略围栏、接受 TOCTOU** |

**dsh 的差距（三条）**：

1. **stock 组合有三道闸是「空转的层」**：`tools/pre-execute` 的 **ask 分支没有生产者**、`tools.guard()` 只有 3 个非默认包、executor `source.reject` 无人用（`04#§6.2`）。文档流程图（`docs/tool-execution-pipeline.md:13-42`）画的 `pre → ask → approval` 主干，**在 stock 里大部分不生效**。⇒ 读者会误判「批准发生在 pipeline 层」，实际在**工具体内**。
2. **不存在「写文件前先问」**：`workspace-write` 下工作区内写**不问**；**approval 唯一触发场景是「沙箱加宽」**（模型带 `sandbox_permissions` 重试）。对比 claude 的 `acceptEdits`/ask 语义、codex 的 approval 分档，dsh 的默认行为是**最宽松的**。
3. **改预设不是事务**：三次连续 `session.append`，中途失败会留下 sandbox 与 approval **不一致的会话**（例如沙箱已放宽而审批仍 `never`）（`04#§9` 第 20 条）。

**dsh 更严的地方**：

1. **沙箱模式进 runtime-context 而非稳定前缀** ⇒ 换沙箱模式**不砸缓存**（`04#§6.5`，注释自陈「without rewriting the stable system prompt」）。claude 与 codex 都没有这个分离（claude 的模式是前置状态但不进提示词；codex 的配置变更会追加 `ConfigurationUpdate` 碎片）。
2. **`never` 策略会明确告诉模型「别请求加宽」**（`user-approval:73-81` 的 runtime context 文案）—— 这是「把策略意图告诉模型」而不是「让模型撞墙」。但这条**与 escalation hint 自相矛盾**（见下）。

**dsh 的一处自相矛盾（值得单列）**：`danger-full-access`（approval=never）会话里，模型会**同时**看到「Approval prompts are disabled… do not request sandbox escalation」与沙箱拒绝信息里无条件拼接的「retry this exact operation once with `sandbox_permissions`」（`04#§6.3` 代价）。那次重试**必然被自动拒绝** ⇒ 白烧一轮 token。这是**唯一一处「两段提示词互相打架」**，claude/codex/opencode 都通过「策略切换时同步改文案」避免了它。

### 4.9 子代理：隔离维度不同，回传信息量差一个数量级

**共同问题**：子代理要么共享上下文（省重读、脏上下文），要么隔离（干净、要重复付 CLAUDE.md/git status）。而不管哪种，**结果怎么回父级**决定了父级能不能验收。

| | 上下文 | 工具面 | 文件系统 | 深度/并发 | 结果回传形态 | 信息量 |
|---|---|---|---|---|---|---|
| Claude | 上下文级隔离；`fork` 继承整段并**强制继承父模型** | 子集（三层钉死只读） | **worktree 隔离**可选 | 子代理 `maxTurns`；并发 ≥20 | summary + agentId + `outputFile`；续跑保留完整历史并复用 prompt cache | **高**（可 `SendMessage` 续聊、partial 标记） |
| opencode | fresh context；`sessionID` 可续聊 | 可切 agent/模型 | 不隔离（共享 cwd） | **深度默认 1** | `<background-result kind="subagent">`，idle 回报、每轮工作再报一次 | 中（可续聊、可切模型） |
| codex | 未明（`spawn_agent` 有 model/service_tier/environment_ids） | 可 catalog 覆盖 | 未见 | **上限不在已抓文件** | **上下文碎片**（inter_agent_message / completion / notification） | 中（有结构化碎片） |
| dsh | `spawn` **零父上下文** / `fork` seed 到父级**最后一个 turn/end**（一次性） | 可 `tools.restrict()` 再收窄 | **不隔离** | **深度 1 且单调不可降**；并发池 10 | **票根 `{kind:'activation'}` + 异步 user 消息**（`source.kind='subagent-settled'`），**仅最后一条 assistant 文本** | **最低** |

**dsh 的差距（三条，按严重度）**：

1. **结果只回最后一条 assistant 文本** ⇒ 子代理的**全部工具输出、中间推理、失败重试痕迹都不进父上下文**。父级无法审计「它是怎么得出结论的」，也无法引用它读过的文件。要结构化必须显式 `outputSchema`（`04#§7.5`）。
2. **结果走 user 消息 ⇒ 绕开所有工具级策略**（spill / pruner / `post-execute` 都管不到）。一个 8 万字的子代理最终答案会**原样**进父上下文，只受整体摘要约束 —— 与工具结果的 12.5k token / 8192 字符双重预算**完全不对称**（`04#§9` 第 14 条）。
3. **跨 turn 才拿得到结果** ⇒「并行 10 个子代理然后立刻汇总」在协议上**不成立**，必须结束 turn 等通知。claude 的 `SendMessage` 续跑与 opencode 的 idle 回报都允许「同一轮内继续互动」。

**dsh 更严的地方**：

1. **深度单调不可降**：深度来源是 `max(session.header.delegationDepth, options)`，**header 权威**，运行时只能加深不能降低 —— 否则 resume 回来的子代理会当自己是顶层（`04#§7.3`）。另三家未见等价保护。
2. **到顶不删工具、改注入 runtime context**（保缓存稳定）—— 这与 dsh 整体的「前缀稳定性优先」一致。代价是模型可以照样调用，被拒绝在**执行时**，又是一次往返。这是**自洽的取舍**，与 opencode 的「切 agent 就换指令源」是两条路。
3. **`fork` 的 seed 是「最后一个 `turn/end`」而不是「当前历史」**：进行中的 turn 被排除（理由「unbalanced and cannot be replayed」）。这是**四家里唯一对「fork 时历史必须可重放」提出要求的**。

### 4.10 状态与记忆：四家的「真相源」数量不同

**共同问题**：会话要能 resume / fork / rewind；文件副作用要能回滚；跨会话要能记住东西。四家在**「几个真相源」**上分歧最大。

| | 真相源 | resume 靠什么 | 文件回滚 | 跨会话记忆 |
|---|---|---|---|---|
| Claude | **三套**（对话 JSONL / checkpoint 文件快照 / memory 文件），保留期各自独立 | 同 ID 追加 / 新 ID 拷贝 | 最近 **100** 个 checkpoint，**~30 天过期则 rewind 失败**（对话还在） | CLAUDE.md 四层 + `paths:` rules + auto memory（索引 200 行/25 KB + topic 按需读） |
| opencode | **事件溯源投影**（SQLite）+ **独立 git 对象库** | write-ahead claim 恢复 | `/undo` 同步回滚会话与文件 | 指令文件 diff + `home_memory`（每小时维护会话）+ 历史本体（压缩后仍保留） |
| codex | ContextManager（内存）+ rollout JSONL + thread store | `history_reset` 取消旧历史绑定的异步工作 | 未见 | 有界双角色碎片（8 900 B 硬截断） |
| dsh | **一处**：append-only log，其余全是折叠 | 重放 log + 补 `turn/end{interrupted}` + `TOOL_OUTCOME_UNKNOWN` | 无文件快照机制（只有 log 可重放） | **无**（只有 AGENTS.md 注入 + goal + session 历史；记忆属插件层） |

**dsh 的差距（两条）**：

1. **没有跨会话记忆服务**（`03#§5.5` 明确结论）。claude 有 auto memory + 四层 CLAUDE.md，opencode 有 `home_memory` 维护会话，codex 有记忆碎片 —— dsh 把这件事完全留给插件，且**三条接入路径的代价差异巨大**：走 section ⇒ 一变全 miss；走 pre-step user 消息 ⇒ 缓存友好但**不受压缩管理**；走 `systemPrompt.context` ⇒ 进 runtime context 快照。
2. **没有文件级快照/回滚**。claude 有 100 checkpoint + 4 种 rewind 粒度，opencode 有 `/undo` 同步回滚会话与文件，codex 有 rollout 可 resume。dsh 只有「log 可重放」——**重放会重放工具副作用吗？不会**（工具已执行、副作用已发生）。所以 dsh 的 resume 是「历史一致」而不是「世界一致」。

**dsh 更严的地方（本文认为这是 dsh 的另一处结构性优势）**：

1. **持久化 fail-closed**：`llm/stream` 在**拿到第一个 chunk 之前** flush、顶层 `tools/execute` 在**进入工具体之前** flush（`03#§5.3`）。⇒ **模型看到的每个请求前缀、每个工具副作用，都先落过盘**。四家中只有 dsh 把「日志先于副作用」写成策略。
2. **恢复时补写不变量**：`turn/end{interrupted}` + `TOOL_OUTCOME_UNKNOWN` 保证「assistant tool-call 必有 result」这条适配器约束永不破 —— 否则一条孤儿调用会让会话**永久读不出来**。claude 有 partial 标记、opencode 有 `settleStaleToolCalls`、codex 有 `history_reset`（但会**静默中止**绑在旧历史上的异步工作，`02b#轴9` 代价）。
3. **格式代逐代 migration**（v0→v4 每代一个包）⇒ 旧会话永远能读。代价是**链上缺一环就整体不可读**（`03#§5.2`）。

---

## 五、④ 上游冲突裁决（16 条）

> 口径：**裁决**＝能定，写明以谁为准与依据；**并列**＝不能定，两边都留，写缺什么证据。**不私自抹平。**

| # | 冲突 | 甲方说法 | 乙方说法 | 裁决 / 并列 | 依据 |
|---|---|---|---|---|---|
| **C1** | dsh 工具数 | `04#§8.1`：stock web+standard 静态枚举 **39**，剔除 `plugin_manager`(1)+team(4) 恰为 **34** | `00d`/Freehand Table 1：**34**（dsh 版本未标） | **以 04 为准**（本地可复核），34 降级为「口径对齐值」 | 04 给了逐包 `defineTool` 枚举与剔除项；Freehand 未标版本、未说是否计 team/plugin-manager。**必写**：「stock web+standard 静态枚举 39；剔除 team 与 plugin-manager 两个可选族为 34，与 Freehand 数值可对齐但口径无法互证（推断）」 |
| **C2** | **dsh 压缩触发点** | `04#§3.4(c)`：「`thresholdRatio` 默认 0.8…0.8 是**窗口比例**，所以何时压缩随模型窗口变化」 | `03#§4.2`：真式 `floor(min(W×0.8, W−maxTokens−65536))`，**128K/8K 下 ≈42%**，`0.8` 要到 **W≳369K** 才 binding | **以 03 为准**（实质裁决）。04 的常量值对、触发点表述不完整 | 03 读了 `config.ts:172/181/191-197` 的**计算函数与断言**；04 只引 `types.ts:15-25` 的**默认值**。二者不是同一层。**这是本文最重要的一条裁决**：方案席若按 80% 调参，方向会完全错 |
| **C3** | dsh 压缩默认常量坐标 | `03`：`compaction-basic/src/config.ts:20,23,75` | `04`：`compaction-basic/src/types.ts:15-25` | **并列（坐标差异，非冲突）** | 两处可能各有默认值定义；需方案席确认是否重复定义。记入未决 #U1 |
| **C4** | dsh minimal 是否有 compaction | `00d`/Discussion #2578（**0.1.6-alpha.2**）：minimal **没有 compaction** | `03#§6 4a`（**0.2.2-rc.5**）：minimal **明确挂了** `compaction-basic` + `command-compact` | **以 03 为准**，标**版本漂移** | 03 给了 `minimal.patch.yml:34-42` 的 group；且 03 自己判「很可能是 0.1.6→0.2.2 之间补上的」 |
| **C5** | dsh 提示词装配线数 | `00d`/Discussion #110（**0.1.1-rc.2**）：**三条**（sections / runtime facts / tool schemas） | `03#§2.1`（**0.2.2-rc.5**）：**四条**（+ pre-step user 消息） | **以 03 为准**，标**版本漂移** | 03 给了 `agent.ts:302-312` + `runtime-types.ts:339-351`；且指出 provider/model 已变成 prompt **变量**、cwd 归入 runtime context |
| **C6** | codex Linux 沙箱 | `00c`：可能用 Landlock/seccomp | `02b#轴7`：**无 landlock 实现**，Linux 是 `bwrap.rs` + `linux*.rs` | **以 02b 为准**（源码） | `sandboxing/src/lib.rs:1-16` 无 landlock 模块；早期文档的 Landlock 只是「容器内 sandbox 可能不工作」的**降级提示** |
| **C7** | codex `previous_response_id` | `00c`（2026-01 博客）：**不使用**（为 ZDR/stateless） | `02b#轴9`：0.177.1 **在用**（续跑复用），`store:false` 仍在 | **以 02b 为准**（源码） | `client.rs:470-560, 2625-2713` 有续跑路径与 9 类不可复用原因；博客描述的是**当时**状态 |
| **C8** | codex AGENTS.md 消息粒度 | `00c`：文档摘要称**每文件一条** user 消息 | `02b#轴1`：**一条** user 消息，全部文件拼进同一 `text` | **以 02b 为准**（源码） | `user_instructions.rs:13-41` + `agents_md.rs:583-596`；文档摘要只对了一半（marker 确实是 `# AGENTS.md instructions`，` for {dir}` 在正文不在 marker） |
| **C9** | **opencode 系统提示「六层」** | `00b`（采信官方文档）：按固定 **6 层**顺序拼装并按 epoch 冻结 | `02#一.3-4` + 冲突表 #2：请求里 **只有两段 system**；第②段内部 12 源按缓存稳定性排，**agent 在最后、日期/环境不在最后** | **以 02 为准**（源码）。`00b` 的「六层顺序」是**文档口径**，下游必须改写 | `model-request.ts:126-136` + `context.ts:244-261`（注释 `:241-243` 明说是为 cache 前缀）。官方文档描述的是**语义分层** |
| **C10** | opencode 运行时 | `00b`：二手互斥（MartianLee 记 Bun；中文媒体说迁 Node），列未闭合 | `02#冲突表 #4`：**Bun 为准**，`.node.ts` 是兼容层 | **以 02 为准**，但标**二级证据** | `02` 引用的是「按 captain 核实」，不是自己读源码；一级证据应为 `packages/core` 构建配置。记入未决 #U2 |
| **C11** | Claude 压缩阈值 | `00d#§4.3`/机智流：**75–92%** | `01#轴2`（一手 docs）：**模型级窗口**，原生 1M 默认 auto=400K、实际 **~367K** 触发 | **以 01 为准**；机智流的 92% **不采信** | 01 引 `model-config#default-auto-compact-thresholds` 的四行情景表；机智流无出处、无版本、与其他源冲突 |
| **C12** | Claude 工具总数 | `00d#§4.1`：三说并存 **20+ / 22 / ~12** | `01#轴4`：**一手文档根本没给总数**，只给逐个工具行为 | **以 01 为准** ⇒ 本文**不写数字** | 写绝对数字就是继承别人的口径错误。本文只写「20 余个 + MCP 工具默认不进上下文」 |
| **C13** | Claude `auto-compact = 有效窗口 − 13000` | `01#轴2 ⑦`：二手（v2.1.287）给出精确公式 | `01#轴2 ①`：一手给的是「模型级窗口 + ~367K / ~967K 触发点」 | **并列（未闭合）** | 01 自己判「可能是另一个减法项（output/thinking 预留）」，需**一次带 `cache_control` 断点的原始请求体**才能闭合。我不裁剪成一边 |
| **C14** | codex「无 turn 上限」 | `02b#轴3`：**无上限**，源码注释自陈 | `02b` 未证实 #8：仅在 **53 个已抓文件**中 `max_turns` 零命中，**非全仓结论**，需 app-server / 服务端侧复核 | **并列（限定范围）** | 本文写「codex 在已审的 core 路径中无 turn/step 上限；app-server / 服务端侧未核」。**不写「codex 没有上限」** |
| **C15** | dsh 工具数的「本机当前会话」 | `04#§8.1`：stock 组合 **39** | 本机当前 workspace profile 装了多套 bundle，**会话工具数远高于 39** | **以 04 为准**并加警示 | 拿「某个会话的工具数」当 stock 数，就是重复 `00d#§4.4` 的错误 |
| **C16** | opencode 工具输出截断策略 | `00b`/二手（MartianLee, v1.17.11）：「头尾各留一段」 | `02#冲突表 #1`：V2 **只留开头** + 全文落盘 + marker | **以 02 为准**（V2 源码），二手按 V1 理解 | `tool-output.ts:101-104`；V1 运行时不在本树 |

### 5.1 两处「易误读」提醒（不是冲突，但会被写成冲突）

1. **`claude-agent provider 必须串行`** 是 **opencode 内部一个 provider 适配器的限制**（`specs/v2/claude-agent-provider.md:75`，一次只记一个 call ID），**不是 Claude Code 的并行机制**。写进 claude 列就是错的。
2. **`isConcurrencySafe` 这个词 dsh 与 claude 都有，但语义不同**：dsh 是**运行时逐批重新分类**（`pipeline.ts:106-115`，非 `true` 一律 exclusive），claude 是**工具对象上的静态布尔+动态委托**（二手）。codex 用 `supports_parallel_tool_calls()`（registry 侧），opencode **没有这个概念**。四家同名字段不可互译。

---

## 六、未决清单（并列保留，不抹平）

| # | 未决事项 | 两边说法 | 缺什么才能定 |
|---|---|---|---|
| U1 | dsh 压缩常量是否在两处重复定义 | `config.ts:20,23,75` vs `types.ts:15-25` | 读 `compaction-basic` 的 export 图，确认哪个是运行时真值 |
| U2 | opencode 主力运行时 | Bun（`02`，二级证据）vs Node（中文媒体） | 读 `packages/core` 的构建配置与 CI |
| U3 | Claude `−13000` 与「模型级窗口」的关系 | 二手精确公式 vs 一手情景表 | 一次带 `cache_control` 断点的原始请求体 |
| U4 | codex 是否有 turn/step 上限 | `02b` 在 53 文件内零命中 vs 未核 app-server/服务端 | 全仓检索（含 app-server 与服务端） |
| U5 | dsh static prefix 的实际 token 数 | Freehand 说 ≈**6.5K**（版本未标） vs `04` **本次未测** | 跑一次请求并读 `request/header` |
| U6 | dsh 子代理的 out-of-process provider（ACP / SDK）隔离边界 | `04` 的结论只对 `spawn`/`fork` 两个 in-process provider 成立 | 读 ACP / SDK provider |
| U7 | dsh `max-tokens` 粘性：缺陷还是取舍 | `03#P1-1` 判为「丢失哪一步被截断的粒度」 | 无技术证据可定；**取决于产品要「turn 级单调终态」还是「step 级诊断」**，属方案席决策 |
| U8 | claude 的 `CLAUDE.md 注入位置` 与 `Project context 独立缓存层` 是否同一件事 | `01` 推断 2，未闭合 | 同上 U3 的请求体证据 |

---

## 七、给方案席的交接：dsh 的 8 个差距 + 5 个「别动」

### 7.1 差距（本文认为可排期的，按「收益/成本」粗排）

| 优先 | 差距 | 一句话依据 | 参照物 |
|---|---|---|---|
| P0 | **无预算执行**（有 token-meter 却不接线） | `03#P0-6`；全量 grep 零命中 | opencode 的 `agent.info.steps` 是**已接线版本**，可照抄「注入消息 + `toolChoice:none` 但保留工具定义」这种做法 |
| P0 | **压缩触发点被 headroom 绝对量截断**（128K 下 42% 而非 80%） | `03#P0-1` | headroom 改「窗口比例 + 上限」双约束 |
| P0 | **压缩失败不可观测 + 锁不可回收** | `03#P0-2`、`03#P0-3` | codex 的 `CompactHistoryMetadata`（可审计）；opencode 的 `settleStaleCompactions`（结算残留） |
| P1 | **两把刀单位不同、互不联动** | `04#§9` 第 6 条；`03#P1-4` | claude 的「单预算 + `clear_at_least` 原则」或 opencode 的「单硬上限」二选一 |
| P1 | **子代理结果信息量最低 + 绕开工具预算** | `04#§9` 第 13–14 条 | claude 的 summary+agentId+outputFile；opencode 的 idle 回报 + 可续聊 |
| P1 | **权限表达力最窄**（无工具维度、无会话级可写根、preset 非事务） | `04#§9` 第 19–20 条 | opencode 的三态规则表；codex 的 approval 分档 |
| P2 | **错误缺结构化身份与 next-step** | `04#§6.6`、`04#§9` 第 4 条 | claude 的 `StopFailure` error 枚举；codex 的 `CodexErrorDetails` |
| P2 | **stock 组合的「空转层」+ 文档与实现不符** | `04#§6.2` | 要么删层、要么给 ask 分支接一个默认生产者、要么改文档 |

### 7.2 「别动」（dsh 比另三家严的地方，改了是退步）

1. **值/渲染双契约 + 白名单 schema 投影**（4.4）。
2. **重试与工具执行的结构性隔离**（4.7）——claude 要靠纪律，dsh 靠结构。
3. **持久化 fail-closed：日志先于副作用**（4.10）。
4. **并行结果严格 model-order 连续提交 + abort 合成结果**（4.6）——牺牲延迟换可重放，在 append-only log 架构里是自洽的。
5. **`fork` seed 到最后一个 `turn/end` + 深度单调不可降 + 到顶不删工具**（4.9）——三处都在保护「历史可重放」与「前缀稳定」。

**推断 4**：这五条共同指向同一个设计公理——**「模型看到的内容必须已经记进日志」**（`00d` 引元宝实测的表述）。若这条公理成立，则「为省 token 而不落盘」的所有优化（如 spill 的静默降级、pre-step 压缩吞异常）都是**在破坏自己的公理**，应优先修。**推翻条件**：若发现 `dsh-session` 里有「允许模型看到未落盘内容」的显式通道（如某个 `ephemeral` 标记），则公理不成立。

---

## 八、本文自身的局限

1. **claude 一列的证据强度最低**：无源码，全部来自一手文档 + 单一二手逆向（`claude-code-re v2.1.287`）。凡「二手」标记的机制（6 静态块/27 动态块、`microcompact` 参数、`isConcurrencySafe`）都**没有第二份独立逆向交叉验证**。
2. **三家的源码基线都在 `main`/`dev` 附近，不是发布 tag**：opencode 是 `dev@f7c122cc`（`02` 自己提示若 pin 到 `v2.5.1` 需复核行号）、codex 是 `rust-v0.177.1`、dsh 是 `0.2.2-rc.5`（含预发布）。
3. **对比表的「机制要点」是压缩后的表述**，每一格的完整证据在上游文件的对应章节，本文不复述 `file:line` 全表。
4. **没有做任何实测**：四家的并行度、static prefix token 数、压缩触发点全部是**读码/读文档**，没有一次真实请求的 dump。U5 因此仍未闭合。
5. **「dsh 更严/更差」是机制层判断，不是效果判断**：哪条更严不等于哪条更好。例如「严格 model-order 提交」在本文被列为「更严」，但它的代价（队头阻塞）在长工具链上可能抵消收益。
6. **本文不替代方案席的成本评估**：7.1 的 P0/P1/P2 只是「机制缺口严重度」，不含实现成本、兼容性风险与版本策略。

---

*取数日期 2026-12-11。本文所有数字均可追到上游文件的 `file:line` 或 `00d` 标注的公开链接；无一处为本文新测。凡标「推断」处均写了推翻条件。*
