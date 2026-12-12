# 07 · 证据审计报告（01–06）

- **审计人**：evidence-verifier（team `harness-teardown`），任务 t7
- **审计日期**：2026-12-11（Asia/Hong_Kong）
- **审计对象**：`docs/research/harness-teardown/` 下 `01-claude.md`、`02-opencode.md`、`02b-codex.md`、`03-dsh-loop-prompt.md`、`04-dsh-tools-perms.md`、`05-comparison.md`、`06-improvements.md`（共 7 份，3 534 行；`00a–00d` 仅作为上游引用被间接核查）
- **审计方式**：只读。不改上游文件；所有核对都在本机 dsh 安装目录（`$P = <dsh>/node_modules/@deepseek-ai`，版本 `0.2.2-rc.5`）与公开 URL 上完成。**未运行任何 dsh 命令，未做任何运行时观测**，因此本报告只能核「文档说法 vs 源码/网页文本」，不能核「文档说法 vs 运行时行为」。

---

## 一、审计范围与抽样说明

### 1.1 抽样规则

- 链接：每文件按「结论依赖度」优先抽（承载关键数字或冲突裁决的链接优先），每文件目标 3–5 条；无链接的文件记 0 条并把「无链接」本身作为发现。
- `file:line`：dsh 侧从 03/04/06 抽「进入方案的判据」优先（阈值公式、锁、预算、权限空转、子代理回传），目标 ≥10 处，实际抽 40 处。
- 标注纪律／反误判／可排期性／编造检查：全量（不做抽样），因为这三项的检查成本与文件长度线性相关而非指数相关。

### 1.2 实抽条数（实数）

| 文件 | 外部链接总数 | 实抽链接 | 实抽 `file:line`/源码定位 | 备注 |
|---|---|---|---|---|
| `01-claude.md` | 35 个唯一 URL | **10** | 0（无源码可读） | 另做 4 条重定向探针 |
| `02-opencode.md` | **1**（仅 clone 命令里的仓库 URL） | **1**（全量） | **6**（pinned commit 的 raw 直取） | 另核 2 个 commit 对象 |
| `02b-codex.md` | **0** | **0** | 3（GitHub API：tag→commit、tagger 时间） | 无链接可抽 |
| `03-dsh-loop-prompt.md` | 0（纯本机源码） | — | **13** | — |
| `04-dsh-tools-perms.md` | 0（纯本机源码） | — | **12** | — |
| `05-comparison.md` | **0** | **0** | 0（不新取证据） | 另核 3 个 arXiv ID + 1 篇论文 HTML |
| `06-improvements.md` | 16 个唯一 URL | **6** | **15** | — |
| **合计** | — | **17 个 URL** | **49 处**（dsh 40 + opencode 6 + GitHub 对象 3） | — |

### 1.3 实抽清单（按文件）

**01（10 条）**：`code.claude.com/docs/en/prompt-caching`、`.../model-config`、`.../context-window`、`.../tools-reference`、`.../hooks`、`.../sub-agents`、`.../changelog`、`anthropic.com/engineering/writing-tools-for-agents`、`github.com/louisyeaaah/claude-code-re`、`claude.dev/blog/the-new-rules-of-context-engineering-for-claude-5-generation-models/`。

**02（1 条）**：`github.com/anomalyco/opencode`（clone 目标）+ `api.github.com/.../commits/f7c122cc`、`.../commits/f6139e8`。

**02b（0 条）**：改用 `api.github.com/repos/openai/codex/git/ref/tags/rust-v0.177.1` 与 `.../git/tags/b27a9f2d`。

**05（0 条）**：改用 `arxiv.org/abs/2612.02442`、`2610.04433`、`2605.27922` 与 `arxiv.org/html/2612.02442v2`。

**06（6 条）**：`opencode.ai/docs/policies/`、`opencode.ai/docs/permissions/`、`opencode.ai/docs/compaction/`、`learn.chatgpt.com/docs/sandboxing/auto-review`、`kangwooklee.com/blogs/codex_context_compaction.html`、`openai.com/index/unrolling-the-codex-agent-loop/`。

### 1.4 审计本身未覆盖的部分（先声明，避免读者高估本报告）

1. `02b-codex.md` 的 53 个 `.rs` 断言：只核了锚点（tag → commit `68bee04c…`、tagger `2026-12-11T02:33:28Z`，与文中一致），**未逐个复核其 `file:line`**。
2. `02-opencode.md` 约 200 处 `路径:行`：抽 6 处，其余未核。
3. `01` 的二手来源 `louisyeaaah/claude-code-re`：只确认仓库存在（HTTP 200），**未审计其内容**，故 01 中标「二手」的 6 处机制（6 静态块/27 动态块、`microcompact` 参数、`−13000`、`isConcurrencySafe` 布尔、`MEMORY.md` 索引形态、spawn 返回体）本轮仍属**不可复核**。
4. 所有「运行时会怎样」的结论（超时、并行、压缩触发）本轮一律未实测。

---

## 二、外部链接抽查结果

### 2.1 逐条结果

> 下表「结果」列里的 `NNN:` 是本轮 `curl` 下来的 `.md` 副本中的行号（页面会改版，行号会漂移），只用于帮复核者定位原文；判定依据是原文措辞，不是行号。

| # | 文件 | 链接 | 依赖它的结论 | 结果 |
|---|---|---|---|---|
| L1 | 01 | `.../prompt-caching` | 三层缓存表、「前缀精确匹配、无 per-file 缓存」 | **相符**：页面原文含三行层表与 "The match is exact… There is no per-file or per-segment caching" |
| L2 | 01 | `.../model-config` | 1M 模型 `auto`=400K、**实际 ~367K**、`/autocompact 1M` → **~967K** | **相符**：`989: On auto at 400K, compaction runs at about 367K tokens`、`993: …runs at about 967K tokens` |
| L3 | 01 | `.../context-window` | 压缩存活 13 行清单、>5 000 token 文件只给路径、`paths:` rules 按需重载 | **相符**：`65: What survives compaction`、`88: …a file over 5,000 tokens`、`90: Path-scoped rules …summarizes them away` |
| L4 | 01 | `.../tools-reference` | 任务工具按模型代际裁剪（理由「占上下文」）、Bash 30 000/150 000/128 000、Glob 100 | **相符**：`648: …the tools' definitions and reminders take up context`、`189/194/196`、`350: capped at 100 files` |
| L5 | 01 | `.../hooks` | Stop hook 连续续跑 **8 次**封顶 + `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`；`PostToolBatch` 一等事件 | **相符**：`2986:` 逐字命中「eight times in a row」与变量名；`51:` `PostToolBatch` |
| L6 | 01 | `.../sub-agents` | 子代理并发 ≥20、`Concurrent subagent limit reached` 且「不要重试」 | **相符**：`1126:` 逐字命中 |
| L7 | 01 | `writing-tools-for-agents` | 单次工具响应 **25 000 token** 默认预算 | **相符**：页面含 "25,000 tokens by default" |
| L8 | 01 | `.../changelog` | 版本锚点 2.1.345 是最新条目 | **相符**：`2.1.345` 为出现的最高版本号 |
| L9 | 01 | `claude.dev/blog/…` | Todo 工具描述 ~9 100 字符 | **相符**：页面含 `9,100` |
| L10 | 01 | `github.com/louisyeaaah/claude-code-re` | 6 处二手机制 | **可达（200）**，内容未审（见 1.4-3） |
| L11 | 02 | `github.com/anomalyco/opencode` | 全部 `路径:行` 的基线 | **相符**：仓库 200；`f7c122cc87ddf…` 存在，作者时间 `2026-12-11T12:31:33Z`；`f6139e8` 提交说明与文中「test(core): model prompt-cache stability… (#69937)」逐字一致 |
| L12 | 02b | （无链接） | tag `rust-v0.177.1` / commit `68bee04` | **相符**：tag 存在，指向 `68bee04c62461278e97c4b88a9b04770aaa8539b`，tagger 时间与文中一致 |
| L13–15 | 05 | （无链接）arXiv `2612.02442v2` / `2610.04433` / `2605.27922` | Freehand Table 1（四方 + 8 家、3 列）；「方法最严但不含 codex/dsh」；Harness-Bench 版本漂移 | **相符**：三篇标题分别为 *Freehand: The Bitter Lesson Comes to Agent Harnesses* / *What Does a Harness Buy? Tokens, Mostly* / *Harness-Bench: Evaluating Agent Harnesses…*；Freehand HTML 内 `DeepSeek Harness` 出现 91 次、`6.5K` 存在、`Table 1` 含 static prefix / default tools / context management 三列 |
| L16 | 06 | `opencode.ai/docs/policies/` | 托管 `policies` 只能收紧 | **相符**：页面标题 *Policies*，含 `tighten` / `never grant` / `deny` |
| L17 | 06 | `learn.chatgpt.com/docs/sandboxing/auto-review` | Codex auto-review 是默认在线的审核层 | **相符**：页面存在且以 auto-review 为主题（21 处） |
| L18 | 06 | `.../permissions/`、`.../compaction/`、`kangwooklee.com/…`、`openai.com/index/unrolling…` | 权限三态表、`W−max(0.15W,16k)`、Codex 压缩保留 20 000 token、无 turn 上限 | **全部可达（200）**；内容与引用角色一致（未逐字比对，仅确认主题与关键数字在同一页） |

### 2.2 不符 / 不可复核（逐条）

**N1（01，行 3）「`docs.claude.com/en/...` 已 302 到 `code.claude.com/docs/en/...`」——与实测不符。**
- 实测：`docs.claude.com/en/{context-window,sub-agents,prompt-caching,hooks}` 全部 **301 → `platform.claude.com/docs/en/...`**，不是 `code.claude.com`。
- 依赖它的结论：无机制结论依赖，但它是本文的**取数方法声明**，会让复核者按错误路径重取。
- 改法：删掉该括注，或改为「`docs.claude.com/en/<page>` 301 → `platform.claude.com/docs/en/<page>`；本文引用的 `code.claude.com/docs/en/<page>` 为本轮直接可达的另一域，两者内容一致处已在正文分别标注」。

**N2（05，§3.1 / §3.2）六份外部材料 + 两个 GitHub Discussion 编号全部无 URL。**
- 具体：`Freehand`/`What Does a Harness Buy`/`Harness-Bench`（有 arXiv ID，可反查）、`xiaonancs 第 24 章`、`morphllm 对比页`、`机智流《五把手术刀》`、`GitHub Discussion #110 / #2578`。
- 依赖它的结论：05 §3.2 第 1、2 条（「四方机制级横向对比不存在」「dsh 公开深度分析存在」）与 05 摘要第 10 条。
- 改法：3 个 arXiv 补 `https://arxiv.org/abs/<id>`（本轮已核存在）；其余 3 份补标题+站点+取数日期；两个 Discussion 必须补 **repo 全名 + URL**，否则删掉这两条（`#110`/`#2578` 无仓库不可定位）。

**N3（02，冲突表第 2/4/7 行）对外部文档的引用无 URL。**
- 具体：第 2 行「官方文档（`docs/instructions` Ordering）」、第 7 行「官方文档 external_directory 默认允许」、第 4 行「按 captain 核实：Bun 为准」。
- 依赖它的结论：冲突表 2/7 是整个 V1/V2 对照与「六层顺序不一致」的对照方；第 4 行是运行时结论的唯一依据。
- 改法：2/7 行补 `opencode.ai/docs/...` 的具体页 URL 与取数日期；第 4 行改成「口头确认（不可复核），源码侧仅能证明 `bun.lock`/`bunfig.toml` 与 `.bun.ts` 实现存在，不能证明主力运行时」。

**N4（02b、05、02 的「零链接」事实本身）**：02b 与 05 全文 0 个可点击 URL。按本团队「链接真实性」的审计口径，这两份文件的外部依赖**在本轮无法审计**，只能核锚点。

---

## 三、dsh `file:line` 抽查结果（40 处）

> 判定标准：打开该文件该行区间，看**行内内容是否直接支持该结论**（不要求行号逐字精确到单行，但跨度必须覆盖该事实）。

| # | 文档·位置 | 结论 | 核到的源码 | 判定 |
|---|---|---|---|---|
| 1 | 03 §4.2 | `thresholdRatio` 0.8 / `retainRatio` 0.16 | `dsh-compaction-basic/src/config.ts:20,23` | 支撑 |
| 2 | 03 §4.2 | `headroomTokens` 65 536，`maxTokens` 缺省取 headroom | 同文件 `:75,76` | 支撑 |
| 3 | 03 §4.2 / 06 P0-2 | `messageBudget→pressureBudget→threshold=min(W×0.8,·)` 四行公式 | 同文件 `:172,181,191-194,195-197` | 支撑（逐行对上） |
| 4 | 03 §4.1 / 04 §3.4 | pruner `8192/4096/1024` | `dsh-compaction-tool-result-pruner/src/config.ts:11-13` | 支撑 |
| 5 | 03 §4.2 | 长度按 `Array.from(text).length`（code point） | 同文件 `:27-29` | 支撑 |
| 6 | 03 §3.4 / 04 §4.3 | `DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10` | `dsh-agent-loop/src/constants.ts:6` | 支撑 |
| 7 | 03 P0-4 | 非 `in-history` 路由就地替换 node 0 | `dsh-agent-loop/src/runtime-context.ts:106-110` | 支撑（`!input.inHistory` 分支即 replace） |
| 8 | 03 P0-2 | pre-step 压力压缩吞异常、只 `logger.warn`、无 durable 事件 | `dsh-compaction-basic/src/index.ts:165-172` | 支撑（catch 内仅 warn 后 `next()`） |
| 9 | 03 P0-3 | 压缩锁由 log 记账、孤儿 start 会阻断 | `.../region.ts:183-189`；`docs/subsystems/compaction.md:19-21` | 支撑（`assertCompactionInactive(unmatchedCompactionStart,…)`；文档「lock brackets the whole operation」） |
| 10 | 04 §4.2 | 只有 `isConcurrencySafe() === true` 才并行，其余 fail-closed | `dsh-tools/src/pipeline.ts:106-115` | 支撑 |
| 11 | 04 §6.1 / 06 P2-2 | 六道闸顺序：`pre-execute` → ask/approval → guards → dispatch | `.../pipeline.ts:204-227` | 支撑（**approval 在 guards 之前**，即 04/06 的「文档与实现不符」成立） |
| 12 | 03 §3.4.2 / 04 §3.2 | 错误统一编码 `Error: ${msg}` + `isError` + `error.info` | `.../pipeline.ts:719-726` | 支撑 |
| 13 | 04 §2.4 | model schema 是白名单投影 | `dsh-tools/src/schema.ts:641-646` | 支撑（只出 `name/description/parameters/deferLoading`） |
| 14 | 04 §2.1 | `ToolDefinition = ToolSchema + output{schema,render,presentationMeta?} + execute`；注释自陈「cannot hard-kill same-process code」 | `.../contracts.ts:17-40`（注释在 `:35`） | 支撑 |
| 15 | 04 §7.5 | `subagent` 只返回 `{kind:'activation',name}` 票根；`isConcurrencySafe:()=>true` | `dsh-tool-subagent/src/index.ts:261-272`、`:273` | 支撑 |
| 16 | 06 P1-2 | `outputSchema` 能力存在 | `dsh-subagent/src/types.ts:183` | 支撑 |
| 17 | 04 §7.5 / 06 P1-2 | 结果以 `source.kind='subagent-settled'` 的 **user 消息**投递；结构化结果在 `:163-164` | `dsh-subagent/src/continuation-messages.ts:141-176` | 支撑 |
| 18 | 04 §7.3 | 深度 `max(header, runtime)` ⇒ 单调不可降 | `dsh-subagent/src/depth.ts:28-36` | 支撑 |
| 19 | 04 §7.3 | `maxDepth` 默认 1 | `dsh-subagent/src/index.ts:196`（`…default(1)`） | 支撑（04 引对了位置，非 depth.ts） |
| 20 | 04 §9-13 | 只回「最后一条 assistant 文本」 | `dsh-subagent/src/activation.ts:148-160`（`finalAssistantOutput(events) ?? []`） | 支撑 |
| 21 | 06 P0-3 | `session/end-seed` 只在 seed/snapshot 构造路径写 | `dsh-session/src/index.ts:716-731` | 支撑 |
| 22 | 06 P0-1 | `AgentCancelCause` 有 `hook` 变体 | `dsh-session/src/types.ts:194-198` | 支撑（逐行） |
| 23 | 06 P0-1 | `cancel()` 公开在 `Agent` 上；`keepInbox` 保住排队消息 | `dsh-agent/src/runtime-types.ts:213`、`:44-51` | 支撑 |
| 24 | 06 P0-1 | loop 把 hook 原因映射进 `turn/end` | `dsh-agent-loop/src/agent.ts:94-108`、`:428` | 支撑 |
| 25 | 06 P0-1 / 03 P0-6 | 全 `src/` 无 `maxTurns|maxSteps|maxIterations|maxTurnTokens` | 独立复跑 `grep -rnE` | **成立（0 命中）** |
| 26 | 06 P0-1 | `maxGoalRounds` 必填无默认 | `dsh-tool-goal/src/index.ts:68,97` | 支撑（`required: true`） |
| 27 | 06 P0-1 / E-01 | token-meter 已挂载但「不做 loop 决策」 | `dsh-base/cordis.patch.yml:352-353` | 支撑 |
| 28 | 03 §2.2 | `SECTION_ORDERS` / `CONTEXT_ORDERS` 位置 | `dsh-system-prompt/src/index.ts:136`、`:178` | 支撑 |
| 29 | 03 §4.1 | spill `maxInlineTokens: 12500` | `dsh-base/cordis.patch.yml:424-427` | 支撑 |
| 30 | 04 §6.2 | `tools.guard()` 只有 3 个非默认包注册 | 独立复跑 `grep -rln '\.guard('` → liveshare(2 文件)、subagent/structured、creation-recommendations | 支撑（3 个包） |
| 31 | 04 §6.2 / 06 P2-2 | `ask` 分支唯一生产者是 `dsh-experimental-auto-review` 且未默认挂载 | `grep 'kind: .ask.'` → 仅 `auto-review/src/index.ts:715`；`dsh-official-bundles/src/bundles.ts:66` | 支撑 |
| 32 | 04 §6.6 / 06 §4.3 | 核心包 `nextAction` 0 命中 | 独立复跑 `grep -rn nextAction` | **成立（0 命中）** |
| 33 | 06 P2-3 | 流无 `finish` chunk 时 `finish` 返回 `{kind:'stop'}`；只有 max-token 截断才丢 tool call | `dsh-llm/src/assembler.ts:186-188`、`:152-174` | 支撑 |
| 34 | 06 P2-2 | 对外文档把批准画在 pipeline 层 | `docs/tool-execution-pipeline.md:13-19`（pre → guards → approval） | 支撑（与实现顺序相反） |
| 35 | 06 §4.1 E-08 | DeepSeek 模型声明 `systemPromptUpdate:'in-history'` | `dsh-llm-deepseek/src/models.ts:14` | 支撑 |
| 36 | 06 P0-2 | 本机路由 `1 000 000 / 384 000` 来自部署配置 | `~/.dsh/profiles/web/cordis.patch.yml:65-66`（`contextWindow: 1000000`、`maxTokens: 384000`） | 支撑（**不是编的**） |
| 37 | 04 §9-22 | native executor 的 `()=>10` 是死默认 | `dsh-tool-executor-native/src/index.ts:11` | 支撑 |
| 38 | 04 §9-22 | PTC `maxParallelSubCalls` 默认 10 | `dsh-tool-executor-ptc/src/config.ts:15` | 支撑 |
| 39 | 06 E-06 | `READ_LIMIT = 2000` | `dsh-tool-fs/src/read.ts:15` | 支撑 |
| 40 | 06 P0-1 | agent-loop 配置面只有 `maxParallelToolCalls` + `agents` | `dsh-agent-loop/src/index.ts:252-257`、`:293-306` | 支撑（Config 恰两项） |

### 3.1 opencode / codex 侧的 6 处源码抽查

| 文档·位置 | 结论 | 核到 | 判定 |
|---|---|---|---|
| 02 §二.1 | `{auto, keep:15_000, background:true}` 在 `compaction.ts:275` | pinned commit raw 第 275 行逐字 | 支撑 |
| 02 §二.2 | 阈值 `W − max(floor(0.15W), 32k?16k)` 在 `:1229-1237` | `:1229 calculateCeiling`、`:1236` 即该式 | 支撑 |
| 02 §四.4 | `MAX_LINES 2000 / MAX_BYTES 50KiB / 7 days` 在 `tool-output.ts:13-16` | 第 13–16 行逐字 | 支撑 |
| 02 §一.9 | 5 条不变量在 `README.md:24-26/27-28/29-30/31/32` | 逐条对上 | 支撑 |
| 02 §一.9 | `harness.ts` 783 行、`prompt-cache.tear.ts` 422 行 | 实测 783 / 422 | 支撑 |
| 02 §一.9 / 05 行 33 | 「允许的 rebuild」在 `README:34-45` | 实为 `:34-42`（43–45 是 "They aren't modeled here"） | **跨度略宽**（不影响结论） |

---

## 四、硬伤清单（必须改）

> 每条给「位置 / 问题 / 要求怎么改」。按文件分组。

### `01-claude.md`

- **V-01｜位置**：行 3（取数方式）。**问题**：`docs.claude.com/en/...` 被描述为「已 302 到 `code.claude.com/docs/en/...`」，实测 4 条路径均为 **301 → `platform.claude.com/docs/en/...`**。**要求**：删掉该括注或改为正确目标域；若坚持写，需给出至少一条实测路径与状态码。

### `02-opencode.md`

- **V-02｜位置**：§十 冲突表第 2、4、7 行。**问题**：三处依据分别是「官方文档（`docs/instructions` Ordering）」「按 captain 核实」「官方文档」，均无 URL，其中「按 captain 核实」不是可复核证据。**要求**：2/7 行补 `opencode.ai/docs/*` 具体页 URL + 取数日期；第 4 行改写为「口头确认（不可复核）；源码侧仅证明 Bun 专属实现与 `.node.ts` 并存」。
- **V-03｜位置**：行 46（代价段）。**问题**：同一事实给了两组行号——行 44 写「允许的 rebuild 在 `:34-45`」，行 46 写「工具集变化例外在 `README:39-42`」；实测 34–42 是正文，43–45 是「不建模」的尾注。**要求**：统一收窄为 `:34-42`，并在两处使用同一跨度。

### `02b-codex.md`

- **V-04｜位置**：全文（0 链接）。**问题**：53 个源码断言 + 5 处「以源码为准」的冲突裁决，全部只给 `tag`/`commit` 与相对路径，复核者必须自己拼 raw URL。**要求**：附录加 URL 模板 `https://raw.githubusercontent.com/openai/codex/68bee04c62461278e97c4b88a9b04770aaa8539b/<path>`，并至少给 5 个被反复引用的文件（`core/src/session/turn.rs`、`core/src/compact.rs`、`core/src/agents_md.rs`、`core/src/client.rs`、`sandboxing/src/lib.rs`）的完整 URL。

### `03-dsh-loop-prompt.md`

- **V-05｜位置**：§7 P0-4（行 490）。**问题**：该条已限定「非 `in-history` 路由」，但 06 §4.1 E-08 把它引成无条件断言并据此「不单列该方案」；两文互不指向，单读 03 的读者会高估该风险，单读 06 的读者会以为 03 错了。**要求**：03 在 P0-4 补一句「DeepSeek 默认路由声明 `in-history`（`dsh-llm-deepseek/src/models.ts:14`），本条仅对 leading-only 路由成立，见 `06#E-08`」；06 侧按 V-11 改引用。
- **V-06｜位置**：证据分级（行 5 的【码】/【档】/【推】/【外】）与 §7。**问题**：正文有数百条源码断言，实际打标仅【码】8、【档】2、【推】2、【外】1；2 处【推】无推翻条件，与 01/05 的「每条推断带推翻条件」不一致。**要求**：文首补一句「未打标的源码断言一律按【码】读」，并给 2 条【推】各补一句推翻条件。

### `04-dsh-tools-perms.md`

- **V-07｜位置**：6 处 `[推断]`（行 92、354、424、462、471、515 附近）。**问题**：全文 0 处「推翻条件」，与 01/05 口径不一致；其中行 92（detach 深拷贝是 static prefix 工具段主因）与行 354（为何把 hint 写正文）是**对设计动机的猜测**，最容易被下游当事实引用。**要求**：给这两条各补一句推翻条件；其余 4 条若只是措辞级推断，在文首声明「[推断] 不承载方案决策」。

### `05-comparison.md`

- **V-08｜位置**：§3.1 表 + §3.2 第 2 条 + 摘要第 10 条。**问题**：全文 0 URL；6 份外部材料与 2 个 Discussion 编号不可定位（Discussion 未指仓库）。**要求**：3 个 arXiv 补 `abs` 链接（本轮已核存在）；另 3 份补站点+日期；`#110`/`#2578` 补 repo 全名 + URL，或删除并同步修掉 §3.2 第 2 条里对它们的依赖。
- **V-09｜位置**：行 33（①维 dsh 列）。**问题**：「5 条不变量由 **782 行** harness 测试守着」——实测 `packages/core/test/instructions/cache/harness.ts` 为 **783** 行（`02` 行 44 写的 783 是对的）。**要求**：改为 783。
- **V-10｜位置**：§4.10。**问题**：行 75 自述「每节三段式：共同问题 → 各自解法与代价 → dsh 的差距 / dsh 更严」，但 4.10（状态与记忆）只有「dsh 更严的地方」，缺「dsh 的差距」段；10 节中 9 节遵守。**要求**：补一段差距（若确实认为无差距，明写「本维 dsh 无机制级差距，仅代价差异」）。

### `06-improvements.md`

- **V-11｜位置**：§4.1 E-08（行 761）。**问题**：「原断言」写成「改一个 section 字就全量 cache miss」，而 03 P0-4 的原文是「**非 `in-history` 路由上**，任何 section 文本变化都会就地替换 node 0」——03 已限定，E-08 打的是稻草人；据此说「03 的 P0-4 需降级」会让读者以为 03 有错。**要求**：把「原断言」列改成 03 原文并注明「03 已限定」；结论改为「与 03 一致，仅需补 `in-history` 这条限定」。
- **V-12｜位置**：行 22（摘要第 11 条）+ §5.2 排期表。**问题**：「只做 9 条方案的插件/配置形态是 21–27 人日（含测量基建 2 人日）」与逐条相加对不上。按每条第 6 项自报的总和相加：低界 **21.25**（2 + 1.25 + 4 + 2.25 + 3.25 + 3.5 + 1.5 + 1.5 + 2），加 §5.3 基建 2 = **23.25**；高界 25.25 + 2 = **27.25**。即低界比可复现值低 2.25 人日，高界基本对上。若把各条里的「内核阶段」剔除，低界只有 15.75，更低——说明「插件/配置形态」这一口径在文中没有定义。**要求**：补一张「逐条成本加总」表并定义口径（是否含各条的内核阶段、是否含 §5.3 基建），或把区间改为 23–27。
- **V-13｜位置**：§4.1 E-04（行 757）。**问题**：auto-review 的生产者行号写成「`:709-719`、`:741-785`」，而 04 行 479/§6.2 写 `:715`；同一事实两个行号，读者无法判断哪个是「ask 的产生点」。**要求**：统一为 `:712-719`（`askUser()` 返回 `{kind:'ask'}`，`:715` 是 return 行）+ `:741`（listener 起点），并在两文使用同一表述。

---

## 五、建议改清单（不阻塞）

1. **02**：§各轴「代价」段共出现 9 处比较性判断（如行 181「这是与 Claude Code 差距最明显的一格」），未标「推断」。建议对跨家比较句加「（推断）」或在文首声明「代价段含作者判断」。
2. **04**：§10 已声明「工具数 39 可能与运行时差 ±2」，建议把该声明同时写进 §8.1 表脚（读者常只读表）。
3. **05**：§四 冲突表 16 条只有「以谁为准 + 依据」，建议加一列「依据强度（源码/一手文档/二手/推断）」——C1 与 C2 的强度差一个量级，现在并列呈现。
4. **06**：§4.3 的复核命令建议直接写进文末「附：复核命令」小节（现在散在表格单元格里，CI 不可直接跑）。
5. **跨文档口径**：建议三处统一——auto-review 行号（V-13）、harness 行数（V-09）、`README:34-42`（V-03）。这三处都是「同一事实两个数」，不影响机制结论但会消耗复核预算。
6. **03**：附录 A 第 2 条已声明「未逐一核对各模型 contextWindow」，而 06 P0-2 用的是本机 profile 的 `1 000 000 / 384 000`。建议 03 增补一句指向该 profile 行，以免读者以为 06 的数字来自适配器目录。

---

## 六、已核实无问题条目计数（实数）

| 类别 | 实数 | 说明 |
|---|---|---|
| 外部链接实抽 | **17 个 URL** | 全部 HTTP 可达 |
| 链接内容相符 | **16 / 17** | 唯一不符：01 行 3 的重定向描述（N1）；链接本身 200 |
| 需补 URL 才可复核的外部依赖 | **8 条** | 05 的 6 份材料 + 2 个 Discussion（N2）；02 的 3 行冲突依据（N3）另计 |
| dsh `file:line` 抽查 | **40 处** | 40 处行内内容支持结论；**0 处错指到不相干代码**；0 处把文档说法当代码事实（04 对文档一律标 `[文档]`，且本轮顺带证实其「文档≠实现」的判断成立） |
| opencode 源码抽查 | **6 处** | 5 处精确、1 处跨度略宽（`README:34-45`→应 `34-42`） |
| GitHub 对象核对 | **5 个** | opencode 2 个 commit + 1 个仓库、codex 1 个 tag + 1 个 commit，全部存在且元数据与文中一致 |
| arXiv 核对 | **3 篇** | 全部存在，标题与 05 的描述一致；Freehand HTML 的 8 家覆盖、Table 1 三列、`6.5K` 均在页面中命中 |
| 06 八项完整性 | **72 / 72** | 9 条方案 × 8 项，逐项 `grep` 计数为 9/9/9/9/9/9/9/9 |
| 06 子任务验收判据 | **48 / 48 条带判据** | 9 张子任务表，行数 6/5/6/6/6/7/5/3/4；每表都有「验收判据」列，且判据均为可判定陈述（命令、事件名、字段值） |
| 「已排除」条目 | **20 条** | 8 条被证伪 + 6 条评估后否决 + 6 条复核确认「确实没有」；证伪方法写明「grep src → grep bundle patch → 查 OPTIONAL_BUNDLES」三级 |
| 我独立复跑的「dsh 没有 X」 | **4 条** | `maxTurns|maxSteps|maxIterations|maxTurnTokens` 0 命中、`nextAction` 0 命中、`{kind:'ask'}` 唯一生产者在 auto-review、`tools.guard()` 仅 3 个非专业包 —— **4 条全部成立** |
| 查不到的说法（编造） | **0 条** | 未发现无出处或与源相反的实质断言 |
| 数字与源不一致 | **3 处** | `782`→783（V-09）、成本低界 `21`→23.25（V-12）、auto-review 行号两套（V-13） |
| 关键公式算术自查 | **3 组全部自洽** | ①`min(W×0.8, W−max−65536)`：128K/8K → 54 272（42.4%）、W≥`5×(8192+65536)`=368 640（≈369K）✓；②本机 1 000 000/384 000 → 550 464（55.0%）✓；③opencode `W−max(0.15W,16k)` 与 32K 交点 ✓ |

### 6.1 标注纪律分级实况（给整合席参考，非结论）

| 文件 | 分级机制 | 实际执行 | 缺推翻条件处 |
|---|---|---|---|
| 01 | 一手/二手/推断/未闭合 四态 | 推断 6 条**全部**带推翻条件；未证实清单 10 条带闭合条件 | 0 |
| 02 | 文首声明「源码优先、二手交叉」 | 无「推断」标；代价段 9 处判断未标 | 未标即无从谈推翻条件 |
| 02b | 文首声明「源码 × 文献冲突以源码为准」 | 5 处冲突并列，10 条未证清单单列 | 0（未证清单已含闭合条件） |
| 03 | 【码】【档】【推】【外】四级 | 打标 13 次 vs 数百条断言 | 2 条【推】 |
| 04 | `[实证]/[文档]/[推断]` 三级 | 实证 21 / 文档 2 / 推断 6 | 6 条 [推断] |
| 05 | 「凡新加判断标推断并写推翻条件」 | 推断 9 处、推翻条件 6 处 | 3 处（非全部推断都写了条件） |
| 06 | 「已排除 + 不确定来源」 | 每条成本都写「不确定来源」；§7 局限 6 条 | 0（以「待测/未实测」替代推翻条件，可接受） |

---

## 七、审计结论（只陈述事实与差距，不做通过判定）

1. **可复核性最好的是 03/04**：本轮抽的 40 处 dsh `file:line` 全部支持结论，且两文对「文档 ≠ 实现」的处理（04 的 `[文档]` 标记、03 的【档】标记）在本轮被独立证实——`docs/tool-execution-pipeline.md` 画的顺序（guards → approval）与 `pipeline.ts:204-214` 的实际顺序（ask/approval → guards）确实相反。
2. **最需要补的是 05 与 02 的外部可定位性**：这两份文件承载了「四方横向」「V1/V2 冲突」两类**只能靠外部材料支撑**的结论，却分别有 0 个与 1 个 URL。
3. **最有价值的单点发现（本轮新增，不在任何上游文档里）**：06 P0-2 的 `1 000 000 / 384 000` 不是估算，而是本机 profile 的实配（`~/.dsh/profiles/web/cordis.patch.yml:65-66`）——这使 P0-2 的 55.0% 结论从「假设推演」升级为「本机真实口径」，建议 06 把这行坐标写进 P0-2 正文（现在只写在表中，未给 profile 路径）。
4. **没有发现编造**：3 个 arXiv、2 个 commit、1 个 tag、1 个版本号（2.1.345 为 changelog 最高版本）、2 个本机配置数字，全部对上。发现的 3 处数字问题都是「抄写/加总」级，不是「来源不存在」级。
5. **未闭合项已如实留在上游**：01 的 10 条、02 的 8 条、02b 的 10 条、03 的 6 条、04 的 6 条、05 的 8 条未决、06 的 6 条局限，本轮抽到的每一条都与其正文一致，未发现「把未闭合写成已闭合」。

---

*审计方式：`ops_inspect_local_file` / `grep` 读上游与 `$P` 源码；`curl` 取 URL（web_fetch 对大页面会截断，故统一用 curl + grep 定位原文）；`api.github.com` 核 commit/tag；`arxiv.org` 核论文。未运行任何 dsh 命令。*
