# Claude Code / Anthropic harness 亮点速览（文献调研，不读源码）

- **取数日期**：2026-12-11（Asia/Hong_Kong）。本文所有链接均在该日实际拉取成功。
- **版本快照**：Claude Code CHANGELOG 最新条目 **2.1.345（2026-12-10）**；文档站现在把 `docs.claude.com/en/...` 302 到 `code.claude.com/docs/en/...`（本文统一用后者，正文链接给人类可读版，实际以 `<page>.md` 变体拉取）。
- **阶段约束**：本文件只做文献调研，不读 Claude Code / Agent SDK 的实现源码。文章里引用的代码片段只转述，不下结论。
- **来源分级**：`一手` = Anthropic 官方文档 / 官方工程博客 / 官方访谈记录；`二手` = 社区逆向、trace 分析、第三方整理。二手一律标注其对应版本与可信度缺口。
- **三态标记**：`有资料支撑`（一手可直接引用）/ `推断`（有观察、无一手确认）/ `未闭合`（查到说法但无法证实，见第三节）。

## 结论摘要（10 行，≤10 行要求）

1. Claude Code 的上下文是**按缓存域装配**的：稳定块在前、易变块在后，system prompt / project context / conversation 三层，前缀一改就全量重算（一手）。
2. 上下文削减有**四条独立路径**（auto-compact、`/compact`、tool-result 清理、prompt-too-long 兜底），外加**thrashing 熔断**：连续打满就停下来报错而不是无限压缩（一手 + 二手）。
3. 工具结果的**预算与截断是一等设计**：Claude Code 默认把单次 tool response 限制在 25,000 token，Bash 内联 ~30,000 字符、失败 ~10,000 字符，超限落盘并给"怎么继续读"（一手）。
4. 工具接口本身被当提示词写：`old_string` 精确替换、绝对路径、enum 替代示例、`ResponseFormat` 粗细两档（一手）。
5. 工具定义默认**延迟加载**（tool search）：会话开始时只占 tool names + server instructions（一手）。
6. 权限是**六步固定流水线**，deny 优先且"规则具体性不改变顺序"，hook 返回 allow 也越不过 deny/ask（一手）。
7. `auto mode` 用分类器替人审动作（默认 classifier = Claude Sonnet 5），把"是否安全"从确定性规则换成概率判断（一手）。
8. 子代理是**独立上下文 + 异步契约**：spawn 返回体不含结果，结果以带 status 的通知回传，父代理被明令禁止预测结果（一手 + 二手）。
9. 最反直觉的一条：**删结构本身是 harness 的一等维护动作**——新模型代际下 Claude Code 删掉 >80% 系统提示词、编码评测无可测损失（一手）。
10. 代价的总主题：每一条都在拿"确定性/可读性/首轮延迟"换"token 经济性/长跑能力/模型自由度"，没有一条是免费的。

---

## ① 亮点（10 条，每条四要素齐全）

> 本节所有链接均于 **2026-12-11** 实际拉取（同一取数日期，不再逐条重复）。

### H1 系统提示词是"装配"出来的，且块划分直接服务 prompt cache

- **亮点表述**：请求按"变化频率"排序——system prompt（核心指令 + 工具定义）→ project context（CLAUDE.md、auto memory、unscoped rules）→ conversation（消息、工具结果）。缓存按前缀精确匹配，"前缀里任何一处变化都会重算它之后的全部内容"，且"没有 per-file 或 per-segment 缓存"。二手逆向（v2.1.287）进一步说装配函数返回 6 个静态块 + 约 27 个动态块，每块有名、可为 `null`（=不注入，不是空串），并按 `shared`/`session` 两个缓存域分组，用一行哨兵 `__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__` 切静态段与动态段。
- **链接**：[prompt-caching（一手）](https://code.claude.com/docs/en/prompt-caching) ｜ [claude-code-re v2.1.287（二手）](https://github.com/louisyeaaah/claude-code-re)
- **来源等级**：分层顺序与"前缀精确匹配"= **一手**；"6 静态 + ~27 动态块 / 缓存域 / 哨兵"= **二手**（单一逆向来源，版本 v2.1.287，SHA-256 与分析日期均公开，方法可复现，但无第二方交叉验证）。
- **状态**：分层与失效规则 `有资料支撑`；块清单 `推断`。
- **代价**：工具定义坐在缓存前缀里，**连接/移除一个 MCP server、开关一个插件、加一条 deny rule 都可能让下一轮全量重算**（官方把这类动作逐条列了出来）。于是"改提示词"从文案工作变成缓存回归工作；二手来源还提到官方做了 15 类击穿归因（`[PROMPT CACHE BREAK]`）来区分"自己改的"与"TTL/服务端"——这本身就是一笔持续的工程开销。

### H2 会话开始先"预热"缓存（warm-up 请求）

- **亮点表述**：一次 SWE-bench 任务的完整 trace 显示，主任务之前先发了若干"什么都不做"的请求，分别把 **tool list、Explore 子代理提示词、Plan 子代理提示词**灌进缓存，之后真正调用这些工具/子代理时直接命中；该 trace 整体 prefix 复用率 92%，2M input token 的成本从 $6.00 降到 $1.152（作者按 Sonnet 4.5 价目算），TTFT 也显著下降。
- **链接**：[Context Engineering & Reuse Pattern Under the Hood of Claude Code（二手，2025-12-23）](https://blog.lmcache.ai/en/2025/12/23/context-engineering-reuse-pattern-under-the-hood-of-claude-code/)
- **来源等级**：**二手**。可信度：用 litellm 代理抓真实流量，方法与原始 `claude_code_trace.jsonl` 均公开；缺口是**未标注 Claude Code 版本**，且只有一次单任务 trace（模型为 `claude-sonnet-4-6`），"预热是为了缓存"是作者的归因而非官方说明。
- **状态**：`推断`（现象可信、动机未闭合）。
- **代价**：每个 session 开头多付 3 次请求的输入 token 与一次串行延迟；一旦 provider/网关丢掉 `cache_control`（官方文档明确说网关"移除标记但仍返回成功"时整段历史都按 uncached 计费），预热就变成纯亏损。也就是说这条机制**把 harness 的启动成本押在缓存可用性上**。

### H3 上下文削减有四条路径，并且有熔断

- **亮点表述**：四条独立削减路径——① `auto-compact`（接近 auto-compact window 时自动摘要）② `user /compact`（可带 focus，如 `/compact focus on the auth bug fix`）③ tool-result 清理（平台侧 `clear_tool_uses_20250919`：默认 `trigger` 100,000 input tokens、`keep` 3 个最近 tool use、可选 `clear_at_least` / `exclude_tools` / `clear_tool_inputs`）④ prompt-too-long 后的兜底重试。压缩后**不是全丢**：system prompt 与 output style 继续生效，project-root CLAUDE.md、auto memory、plan 文件、git status 从磁盘重建，文件给回"最多五个最近修改"（文本或仅路径），skill body 按 per-skill 与总 token 上限回灌、最老的先丢。熔断：若单个文件/工具输出大到"每次摘要后立刻又打满"，Claude Code **在几次尝试后停止 auto-compact 并报错**，而不是循环。
- **链接**：[context-window（一手）](https://code.claude.com/docs/en/context-window) ｜ [context-editing（一手，平台侧）](https://platform.claude.com/docs/en/build-with-claude/context-editing) ｜ [how-claude-code-works（一手）](https://code.claude.com/docs/en/how-claude-code-works) ｜ [claude-code-re 05-context（二手）](https://github.com/louisyeaaah/claude-code-re)
- **来源等级**：存活清单、触发条件、`clear_tool_uses` 参数、thrashing 报错 = **一手**；"阈值 = 有效窗口 − 13000"、"microcompact 参数表 `{minIdleSeconds:3900, keepToolUses:5, clearAtLeastTokens:20000, …}`"、摘要提示词四段结构 = **二手**（单一逆向，v2.1.287）。
- **状态**：`有资料支撑`（一手部分）；microcompact 参数 `未闭合`。
- **代价**：摘要不可逆丢信息——官方自己说"会话早期的详细指令可能丢失"，并把补救责任推给用户（"把持久规则放进 CLAUDE.md"、"在 CLAUDE.md 里写 Compact Instructions 段"）。清理 tool result 会**击穿缓存前缀**（官方明说），所以必须配 `clear_at_least` 才划算；`clear_at_least` 又意味着"清得不够就不清"，在边缘场景会退化成不清。此外还有一条隐性代价：**规则写在哪一层决定了它能不能活过压缩**（path-scoped rules 和子目录 CLAUDE.md 会被摘要掉）。

### H4 工具输出有预算、有分层截断、还有"结构化截断信号"

- **亮点表述**：官方明文："For Claude Code, we restrict tool responses to 25,000 tokens by default."；实现层面 Bash 成功输出内联约 30,000 字符（`BASH_MAX_OUTPUT_LENGTH` 上限 150,000；`bashOutputMaxChars` 上限 128,000），**失败**输出只内联约 10,000 字符的头尾摘要；Read 超 token 上限时返回首页 + `PARTIAL view` 提示与 `offset`/`limit` 用法，超 256 KB 则直接报错要求分段读。二手补充：多数工具 `maxResultSizeChars` ≈ 1e5、Bash 类 20000、Read 默认 2000 行，且 Read 分页时置 `truncatedByTokenCap` 布尔位（结构化信号比横幅文案更抗消息重建）。
- **链接**：[writing-tools-for-agents（一手）](https://www.anthropic.com/engineering/writing-tools-for-agents) ｜ [tools-reference（一手）](https://code.claude.com/docs/en/tools-reference) ｜ [claude-code-re 05-context（二手）](https://github.com/louisyeaaah/claude-code-re)
- **来源等级**：25,000 token 上限、Bash/Read 的字符与视图行为 = **一手**；`maxResultSizeChars` 数值与 `truncatedByTokenCap` 字段名 = **二手**。
- **状态**：`有资料支撑`。
- **代价**：大输出必须**落盘再二段读**，多一次工具往返，且要求模型会"继续读"（所以截断文案本身要写成指令）；阈值写死对大日志/大文件不友好，只能靠 per-tool 覆盖或调环境变量。更根本的是：**预算把"信息完整性"降级成可配置项**，调大就吃上下文，调小就逼出更多往返。

### H5 工具接口被当成提示词来设计（poka-yoke）

- **亮点表述**：四条可验证的做法——① 用 schema 把错误变不可能：SWE-bench 时代"模型在离开根目录后会用相对路径出错"，改成**强制绝对路径**后"模型用得毫无问题"；② 用 enum 替代示例：Todo 工具的 9,100 字符"何时使用 + 示范"被压成一句描述 + `pending|in_progress|completed` + "同时只有一个 in_progress"；③ 输出粗细两档：`ResponseFormat` enum（detailed 206 token → concise 72 token，约 ⅓），并把 UUID 换成语义名以降幻觉；④ 编辑工具用 `old_string`/`new_string` 精确字符串替换 + 必须唯一 + `replace_all`。
- **链接**：[building-effective-agents（一手）](https://www.anthropic.com/engineering/building-effective-agents) ｜ [writing-tools-for-agents（一手）](https://www.anthropic.com/engineering/writing-tools-for-agents) ｜ [new rules of context engineering（一手，2026-07-24）](https://claude.dev/blog/the-new-rules-of-context-engineering-for-claude-5-generation-models/) ｜ [tools-reference（一手）](https://code.claude.com/docs/en/tools-reference)
- **来源等级**：**一手**（全部四条的原文都在官方博客/文档里）。
- **状态**：`有资料支撑`。
- **代价**：为模型设计的接口对人类和其他 SDK 消费者并不自然（"精确字符串替换"对手写脚本不友好，还要处理"文件在读过之后被改过"的三档报错）；工具描述在缓存前缀里，**改一次描述就是一次全量重算**；精简过头会丢"会改变行为的事实"（二手来源提到 lean 版描述仍刻意保留"输出只有你看见"这类事实）。

### H6 工具定义默认延迟加载（渐进披露落到工具层）

- **亮点表述**：MCP tool definitions 默认**延迟**、按需经 tool search 加载，"所以在 Claude 用到某个工具之前，只有 tool names 与 server instructions 占上下文"；不支持 tool search 的环境退回 `WaitForMcpServers` 或"开局全量加载"。同一逻辑也用在 skill（会话开始只给 descriptions）和 Task 类工具上。
- **链接**：[how-claude-code-works（一手）](https://code.claude.com/docs/en/how-claude-code-works) ｜ [mcp#scale-with-mcp-tool-search（一手）](https://code.claude.com/docs/en/mcp) ｜ [new rules of context engineering（一手）](https://claude.dev/blog/the-new-rules-of-context-engineering-for-claude-5-generation-models/)
- **来源等级**：**一手**。
- **状态**：`有资料支撑`。
- **代价**：多一次 `ToolSearch` 往返；模型可能搜不到/搜错工具（所以 server instructions 从"可选说明"升级为"必须写好的检索线索"）；存在**能力不一致的 fallback 面**（文档点名 Azure 托管的 Foundry 部署会在服务端拒绝 tool search，只能开局全量加载），同一个 harness 因此有两套上下文预算行为。

### H7 权限是六步固定流水线，deny 优先且 hook 越不过规则

- **亮点表述**：判定顺序固定为 ① hooks → ② deny rules → ③ ask rules → ④ permission mode → ⑤ allow rules → ⑥ `canUseTool` 回调。规则顺序"deny, then ask, then allow"，**第一个命中决定结果，规则的具体性不改变顺序**（`Bash(aws *)` 的 deny 压得住更细的 `Bash(aws s3 ls)` allow）。"返回 `allow` 的 hook 不会跳过 deny/ask 规则"；"exit code 2 的 hook 在规则评估之前就终止调用"，因此阻塞型 hook 也压得住 allow 规则。
- **链接**：[agent-sdk/permissions（一手）](https://code.claude.com/docs/en/agent-sdk/permissions) ｜ [permissions（一手）](https://code.claude.com/docs/en/permissions)
- **来源等级**：**一手**。
- **状态**：`有资料支撑`。
- **代价**：策略空间是 hook × deny × ask × mode × allow × callback 的乘积，要一张流程图才说得清"谁否决谁"；**被 allow 命中的调用永远不会进 `canUseTool`**（官方 WARNING：放在回调里的自定义校验会被静默绕过）；`allowed_tools` 在 `bypassPermissions` 下不构成约束，只能改用 `disallowed_tools`——这是典型的"安全语义要靠文档而不是靠类型"的代价。

### H8 `auto mode`：用分类器替代逐次人工批准

- **亮点表述**：auto mode 下由一个独立 classifier 在动作执行前审查并拦掉"超出你请求、打到未识别基础设施、或被读到的不受信内容诱导"的动作；**默认 classifier 模型是 Claude Sonnet 5**（可按 session 覆盖，`CLAUDE_CODE_AUTO_MODE_MODEL`，v2.1.302+）；v2.1.283+ 起是交互终端与 VS Code 会话的内置起始模式。访谈里团队说法：分类器同时看 tool call **和对话上下文**（"你说 push 就放行，你说 don't push 就拒绝"），并与网络 sandbox 联动（需要越出 sandbox 的请求交给分类器判断）。
- **链接**：[permission-modes（一手）](https://code.claude.com/docs/en/permission-modes) ｜ [Cat & Thariq fireside 记录（二手转述一手访谈，2026-07-21）](https://simonwillison.net/2026/jul/21/cat-and-thariq/)
- **来源等级**：模式语义、默认 classifier 模型、版本门槛 = **一手**；"分类器也看对话上下文/与 sandbox 联动"= **二手**（Simon Willison 的现场记录，逐字引用可信，但属于访谈口径而非规范）。
- **状态**：`有资料支撑`（一手部分）；联动细节 `推断`。
- **代价**：每个待审动作多一次模型调用（延迟 + 钱，官方另设了 classifier 计费说明页）；判断从确定性规则变成**概率判断**，误判率只能靠 red team 与 eval 证明（团队自称"thousands of evals"、"几乎缓解了每一个攻击"，但同时承认"不抓 100%"）；对 provider 有可用性依赖，换模型/换 provider 会改变安全行为。

### H9 子代理：独立上下文 + 异步契约（结构上不给你"结果"字段）

- **亮点表述**：子代理**从干净上下文开始**，看不到主对话历史、已调用 skill、已读文件；初始上下文固定为"自己的 system prompt + 委派消息 + 完整的 CLAUDE.md 层级 + git status snapshot + 预载 skill + 兄弟名单"，而 output style 与 auto memory **不传**；fork 例外（继承整段对话，且强制继承父模型）。并发默认"至少 20 个"，`maxTurns` 截断时输出标记为 partial 且可 resume。二手补充关键一条：**Agent 工具的成功返回体只有 `status` / `agentId` / `outputFile`**，没有结果字段，并附一句"You know nothing about its results until that notification arrives — do not report, assume, or predict them"；worker 结果以 user-role 消息里的 `<task-notification>`（含 `task-id` / `status` / `summary` / `result` / `usage`）到达，并加 `[SYSTEM NOTIFICATION - NOT USER INPUT]` 抬头防止被当成用户确认。
- **链接**：[sub-agents（一手）](https://code.claude.com/docs/en/sub-agents) ｜ [claude-code-re 04-multi-agent（二手）](https://github.com/louisyeaaah/claude-code-re)
- **来源等级**：上下文构成、并发、fork、resume = **一手**；返回体字段与通知协议 = **二手**（v2.1.287，单一来源；与一手文档描述的"父代理收到 summary"方向一致，属于细节补充）。
- **状态**：`有资料支撑`（一手部分）；字段级协议 `推断`。
- **代价**：父代理**无法验证子代理做了什么**（官方验证文章自己说要看 actual diff，因为"worker 的总结描述的是它打算做什么，不一定等于它做了什么"）；子代理重复读文件、重复探索；两次交接都会丢细节且双方都察觉不到。隔离换来了干净的上下文，也换来了"必须靠产物而不是靠汇报"的验收纪律。

### H10 "删结构"是一等维护动作，而且被量化了

- **亮点表述**：Anthropic 对 Opus 5 / Fable 5 代模型删掉了 Claude Code **超过 80% 的 system prompt**，"在我们的编码评测上没有可测的性能损失"，并给出六条 then→now：规则→判断、示例→接口设计、全塞在前面→渐进披露、重复→简单工具描述、CLAUDE.md 当记忆→auto-memory、简单 spec→富引用（HTML artifact / 测试套件 / rubric）。紧接着的《Unhobbling agent harnesses》（2026-12-08）把反模式逐条量化：verification ritual（"再查一遍订单"）让每单成本 **+23%** 而无性能收益；一个审查"每一次 tool call"的 reviewer **+89%** 成本且准确率不升；**强制**把事实核查委派给专家子代理 **+55%**；booster（"be extra careful on every ticket"）**+11%**；把 token 预算从 40,000 压到 6,000 会让末班 5 单的解决率从 100% 掉到 **41%**。
- **链接**：[new rules of context engineering（一手，2026-07-24）](https://claude.dev/blog/the-new-rules-of-context-engineering-for-claude-5-generation-models/) ｜ [Unhobbling agent harnesses（一手，2026-12-08）](https://claude.dev/blog/unhobbling-agent-harnesses/)
- **来源等级**：**一手**。但注意口径：这些百分比来自 Anthropic 自己的 toy support-desk benchmark（44 单），作者自述"we planted these patterns ourselves, so treat this as illustrative"。
- **状态**：`有资料支撑`（结论方向）；具体百分比 `推断`（不可外推）。
- **代价**：删过头就没有兜底——同一篇文章明确说"保留强制边界的 narrow tool 要留"、"hard limit 留作 backstop"、"给 Claude 真实的时间/预算信号"；而且"该删什么"随模型代际翻转，harness 因此背上了**持续的回归测试债**（要能回答"删掉这条规则，评测掉了没有"）。

---

## ② 值得 dsh 抄的候选（5 条，落到机制）

> 说明：本节只给"机制 + 为什么这个机制值得抄 + 抄它的前置条件与反作用"。dsh 侧现状对照不在本任务范围内（本阶段不读 dsh 源码），落地时要先把 dsh 的对应模块找出来再判断是"新增"还是"改造"。

### C1 把"提示词拼接"重构成"带缓存域的块列表"

- **机制**：prompt 装配函数不再返回一个字符串，而是返回 `[{name, content, cacheScope: static|session|turn, nullable}]` 的块列表；稳定块（身份、工具定义、通用纪律）在前，session 块（CLAUDE.md、memory、env）居中，每轮易变内容一律**追加成消息**（system-reminder 式）而不是改写前缀。
- **为什么值得抄（机制理由）**：缓存是**前缀精确匹配**，"前缀里任何一处变化都会重算它之后的一切"。因此"把易变内容挪出前缀"是唯一能不改模型、不改工具就拿到成本收益的动作；而块化让"哪一块变了导致击穿"可归因（否则只能看到一个 `cache_creation` 飙升的数字）。
- **前置条件与反作用**：需要 provider 支持 `cache_control` 且网关不透传时要有降级路径（官方明说网关"移除标记但仍返回成功"会让整段历史按 uncached 计费）。代价是装配逻辑变复杂、块名要进遥测，且**任何块划分调整都要做一次缓存回归**。
- **可推翻条件**：若 dsh 的主流 provider 或网关不复用前缀缓存，本条收益归零，只剩复杂度。
- **依据**：H1（[prompt-caching](https://code.claude.com/docs/en/prompt-caching) 的三层顺序与"前缀精确匹配"）+ 官方 harness 文章的四条缓存原则（static first, dynamic last；用 messages 追更新而不是改 prompt；不要中途换模型；工具在缓存前缀里）见 [harnessing-claudes-intelligence](https://claude.com/resources/articles/harnessing-claudes-intelligence)。

### C2 工具结果序列化层加"预算 + 结构化截断 + 下一步"

- **机制**：per-tool `maxResultSizeChars` / token 上限；超限时把完整输出落盘，`tool_result` 里返回"摘要 + 落盘路径 + `truncated: true` + 一句话下一步（用 offset/limit 继续读 / 用 grep 缩小范围）"。截断与报错文案统一走一个"教模型下一步"的模板。
- **为什么值得抄（机制理由）**：把"截断"从丢失信息变成**可继续的操作**——模型的下一步由结果里的结构化字段决定，而不是靠猜；同时给单次 `tool_result` 一个硬上限，避免一个 `cat` 把上下文打满后触发压缩（H3 的 thrashing 就是这么来的）。
- **前置条件与反作用**：需要模型愿意"二段读"，否则只是多一次往返；阈值写死会误伤长日志任务，因此要 per-tool 覆盖而不是全局一个数。
- **可推翻条件**：若 dsh 的工具集里没有大输出型工具（纯 API 调用型），本条优先级下降。
- **依据**：H4（[writing-tools-for-agents](https://www.anthropic.com/engineering/writing-tools-for-agents) 的 25,000 token 默认上限与"截断要 steer 模型"）+ [tools-reference](https://code.claude.com/docs/en/tools-reference)（Bash 30,000/10,000 字符、Read 的 `PARTIAL view` 与 `offset`/`limit`）。

### C3 工具/技能注册表做成"可检索的延迟加载"，顶层只暴露检索入口

- **机制**：会话开始只注入 `name + description`（tool 侧再加 server instructions），完整 schema 与正文由一次检索调用拉取；检索键就是 `name/description`。
- **为什么值得抄（机制理由）**：工具定义坐在缓存前缀里，**加一个工具就是一次全量重算**；延迟加载把"工具数量"从"上下文成本"里解耦，同时把 MCP 动态更新的破坏面缩小到检索结果而不是前缀。
- **前置条件与反作用**：多一次往返；检索命中率完全取决于描述质量（描述写得含糊，模型就永远搜不到那个工具）；要准备"不支持延迟加载"的 fallback，否则同一套 harness 会出现两套上下文预算行为。
- **可推翻条件**：若 dsh 的工具数长期在十几个以内，全量注入的 token 成本低于检索往返成本，本条不值得做。
- **依据**：H6（[how-claude-code-works](https://code.claude.com/docs/en/how-claude-code-works) 与 [mcp#scale-with-mcp-tool-search](https://code.claude.com/docs/en/mcp) 的"只加载 tool names + server instructions"）+ [new rules](https://claude.dev/blog/the-new-rules-of-context-engineering-for-claude-5-generation-models/) 里"deferred loading + ToolSearch"的官方叙述。

### C4 权限判定改成"阶段固定"的单一入口

- **机制**：一个函数 `decide(toolCall, ctx) -> {decision: allow|deny|ask, stage, reason}`，阶段顺序写死：hook → deny → ask → mode → allow → 用户回调；并明确规定"hook 的 allow 不能跳过 deny/ask"、"阻塞型 hook 在规则之前生效"。
- **为什么值得抄（机制理由）**：现在的判定分散在多处时，"谁否决谁"只能靠读代码；固定顺序 + 返回 `stage` 让每一次放行/拦截都能回答"是哪一层决定的"，这对审计、对复现线上事故、对写回归用例都是直接收益。deny-first 且"具体性不改变顺序"还消除了"更细的规则能不能开洞"这个长期歧义。
- **前置条件与反作用**：要接受一条反直觉约束——**被 allow 命中的调用不再进用户回调**，放在回调里的自定义校验会被静默绕过；所以"需要每次校验"的动作必须做成 deny 或 ask，而不是 allow。
- **可推翻条件**：若 dsh 的权限模型是"全 ask"（无 allowlist、无 auto 模式），分层收益有限，只需保留 deny 优先一条。
- **依据**：H7（[agent-sdk/permissions](https://code.claude.com/docs/en/agent-sdk/permissions) 的六步流程图与"hook 的 allow 不跳过 deny/ask"；[permissions](https://code.claude.com/docs/en/permissions) 的"deny → ask → allow，首命中即定，具体性不改变顺序"）。

### C5 子代理改成异步契约：spawn 只回执，结果走通知

- **机制**：spawn 的返回体只有 `{agentId, status, outputFile}`；结果以一条带 `status: completed|failed|killed|blocked` 的通知消息回传（并显式标注"这是系统通知，不是用户输入"）；父代理侧禁止轮询、禁止在通知到达前转述结果。
- **为什么值得抄（机制理由）**：只要返回体里有"结果"字段，模型就有语法出口去编造结果；**结构上不给这个字段**，比在提示词里写"不要编造"更可靠。同时异步化让父代理能把等待时间用于别的工作，也让并发子代理不再串行阻塞。
- **前置条件与反作用**：父代理失去"同步拿到结果"的简单写法，编排逻辑要处理乱序、重复通知、子代理中途失败；验收必须落到产物（diff / 文件 / 命令输出），不能采信子代理的自述。
- **可推翻条件**：若 dsh 的子代理本来就是"工具调用同步返回 + 结果字符串"，那这是一次协议层改造，收益要用"编造结果的案例数"来衡量，不能只凭设计美感。
- **依据**：H9（[sub-agents](https://code.claude.com/docs/en/sub-agents) 的上下文隔离与并发；返回体字段与 `[SYSTEM NOTIFICATION - NOT USER INPUT]` 协议属二手，见 [claude-code-re](https://github.com/louisyeaaah/claude-code-re)，采信前需注意其单一来源性质）。

> 另一条不占候选位但成本最低的动作：把 **verification ritual / booster / 强制委派 / 过小 token 预算** 当作可度量的反模式清单，逐条在 dsh 的提示词与工具编排里做 A/B（依据见 H10）。它不需要改架构，只需要有 eval。

---

## ③ 未能证实清单

| # | 说法 | 出处 | 状态 | 缺什么证据 |
|---|---|---|---|---|
| 1 | Claude Code 系统提示词的逐字文本、块清单（6 静态 + ~27 动态、块名、`__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__`） | 单一二手逆向：[claude-code-re v2.1.287](https://github.com/louisyeaaah/claude-code-re) | 未闭合 | 第二份独立逆向或官方公开。访谈里 Simon 当面抱怨"你们不公开 Claude Code 的 tool/system prompt，我只能开代理去截"，团队回应只是"记下这个 feature request"——即官方当前**不发布**该文本 |
| 2 | "warm-up 请求是为了预热缓存" | 单一二手 trace：[lmcache 2025-12-23](https://blog.lmcache.ai/en/2025/12/23/context-engineering-reuse-pattern-under-the-hood-of-claude-code/) | 推断 | 该文未标 Claude Code 版本、只有一次单任务 trace；需在 ≥2 个版本复现同一现象，或官方说明 |
| 3 | `microcompact` 存在且参数为 `{minIdleSeconds:3900, keepToolUses:5, clearAtLeastTokens:20000, …}` | 二手逆向（v2.1.287） | 未闭合 | 官方文档只有 `idleCompaction` 设置与"tool result clearing"两个粗粒度说明，没有这张参数表 |
| 4 | auto-compact 阈值 = 有效窗口 − 13000，分 warn/compact/blocked 三档 | 二手逆向（v2.1.287） | 未闭合 | 官方只说"as you approach the auto-compact window"，per-model 阈值在 `model-config#default-auto-compact-thresholds` 小节（本任务未取该小节内容），需补取 |
| 5 | 2026-03-31 源码泄露（"512,000 行 TypeScript" / "query.ts 785 KB" / "1,884 文件"） | [CSDN 转述](https://blog.csdn.net/DK_Allen/article/details/159749877)、[某 GitHub 仓库自述](https://github.com/miloudbelarebia/claude-code-prompt-engineering-patterns) | 未闭合，**不采信** | 未找到 Anthropic 官方承认或 DMCA 记录；且两处数字互相矛盾（文件数/行数口径不一致）。本文件所有结论均**不依赖**该说法 |
| 6 | "更精简的 prompt 让评测 +10~15%、token −41~66%、成本 −33~67%" | [Simon Willison 访谈记录](https://simonwillison.net/2026/jul/21/cat-and-thariq/) 中**引用 OpenAI** 的 prompting best practices | 归属存疑 | 这不是 Anthropic 的数据，极易被误引。本文正文未把它当作 Anthropic 结论 |
| 7 | Claude Code 侧"并行工具调用"的数量上限 | — | 未闭合 | 官方只给了 API 侧总开关 `disable_parallel_tool_use` 与 `PostToolBatch` hook（"一整批并行工具调用解析完之后、下一次模型调用之前"触发），没有给出数值上限 |
| 8 | "删掉 80% 系统提示词"的评测口径（eval 集、样本量、模型版本） | [new rules（一手）](https://claude.dev/blog/the-new-rules-of-context-engineering-for-claude-5-generation-models/) | 部分闭合 | 一手只写 "no measurable loss on our coding evaluations"，未公开 eval 集与样本量 |
| 9 | hook 事件精确计数（二手称"33 个事件 / 21 个支持 matcher"） | 二手逆向（v2.1.287） | 不采信具体数字 | 官方 `hooks.md` 的事件表我取到 30+ 项，与二手口径不同（是否计入 `Setup`/`Elicitation` 等未说明），故只使用官方事件表，不用计数 |
| 10 | "MCP tool search 在所有 provider 上都可用" | — | 已否证（记录备查） | 官方文档点名 Azure 托管的 Foundry 部署会在服务端拒绝 tool search，只能开局全量加载 |

---

## 附：本文使用的一手来源清单（便于复核）

- 工程博客：`effective-context-engineering-for-ai-agents`（2025-09-29）、`writing-tools-for-agents`（2025-09-11）、`building-effective-agents`（2024-12-19，页首已标注"much of the tooling landscape has changed"）。
- claude.dev / claude.com 博客：`the-new-rules-of-context-engineering-for-claude-5-generation-models`（2026-07-24，Thariq Shihipar）、`unhobbling-agent-harnesses`（2026-12-08，Lance Martin）、`how-the-claude-code-team-thinks-about-verification`（2026-11-16，Addy Osmani）、`harnessing-claudes-intelligence`（Lance Martin，3 patterns）。
- 官方文档（code.claude.com/docs/en/）：`prompt-caching`、`context-window`、`how-claude-code-works`、`tools-reference`、`sub-agents`、`memory`、`hooks`、`permissions`、`permission-modes`、`mcp`、`agent-sdk/permissions`、`agent-sdk/modifying-system-prompts`、`changelog`。
- 平台文档（platform.claude.com/docs/en/）：`build-with-claude/context-editing`、`agents-and-tools/tool-use/how-tool-use-works`、`agents-and-tools/tool-use/parallel-tool-use`。
- 二手（均已在正文标注版本与缺口）：`blog.lmcache.ai` trace 分析、`github.com/louisyeaaah/claude-code-re`（v2.1.287）、`simonwillison.net/2026/jul/21/cat-and-thariq/`、`github.com/menotbobbybrown/system_prompts_leaks`（仅作为"存在泄漏整理"的事实记录，未采信其内容作为结论依据）。
