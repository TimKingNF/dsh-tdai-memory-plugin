# 00c · Codex（OpenAI）文献阶段亮点

> **阶段**：阶段一（文献）。**只读了文章、官方文档、仓库 README / release notes**，未读 `codex-rs` 实现源码。
> **抓取日期**：2026-12-11（除非另注）。**当前版本锚点**：`codex-cli 0.177.1`（GitHub release `rust-v0.177.1`，published 2026-12-11T05:52:49Z）。
> **写作纪律**：每条都标「一手 / 二手 / 推断」；早期行为与当前行为分开写；抓不到就写「不可得」。
> **不适用本阶段的**：仓库里 `gpt-5.x-codex_prompt.md`、`codex-rs/core/src/compact*.rs` 等实现细节一律留到阶段二，本文件不引用其内容。

---

## 0. 时间线与版本锚点（先把「早期」和「当前」钉住）

| 时间 | 版本 / commit | 当时的行为（原文可查） | 证据 |
|---|---|---|---|
| 2025-04-16 | npm `@openai/codex@0.1.2504161551` | `--approval-mode` 三档 **Suggest（默认）/ Auto Edit / Full Auto**；沙箱只有 **macOS Seatbelt**；**Linux 官方建议用 Docker + iptables**；项目指令文件是 `~/.codex/instructions.md` + `codex.md`（不是 AGENTS.md）；`--no-project-doc` 可关 | 一手（该版本 README）[E1] |
| 2025-05-16 | Codex 云版发布 | 官方发布文已明确介绍 **`AGENTS.md`**：「Codex can be guided by AGENTS.md files placed within your repository」（是否更早已在 CLI 侧引入：不可得，见 §3） | 一手（OpenAI 发布博文）[E2] |
| 2025-11-09 | `docs/sandbox.md` @ `487be897`（commit date） | 已改为 **sandbox mode × approval policy 双层**：`read-only` / `workspace-write` / `danger-full-access` × `on-request` / `never`；有 **read-only** 与 **Auto** 两个「preset」；`--full-auto` 等价于 `workspace-write + on-request`；`--yolo` 已存在 | 一手（仓库文档）[E3] |
| 2026-01-23 | 无 CLI 版本号（文中未写） | OpenAI 官方第一次系统讲 **agent loop / prompt 装配 / 缓存 / compact** | 一手（OpenAI 工程博客，作者 Michael Bolin）[E4] |
| 2026-02-11 | 无 CLI 版本号 | 「Harness engineering」：0 行手写代码建产品，**「给 map，不给 1000 页手册」**；agent-to-agent review；~100 行 AGENTS.md | 一手（OpenAI 工程博客，作者 Ryan Lopopolo）[E5] |
| 2026-07-21 | `rust-v0.145.0` | **multi-agent V2 稳定（opt-in）**：可配 sub-agent 模型、推理档位、并发数、角色恢复 | 一手（GitHub release notes）[E6] |
| 2026-11-18 | 无 CLI 版本号 | 「Inside the Codex sandbox」：Seatbelt / bwrap+seccomp / Windows 原生；统一 network proxy | 一手（OpenAI 工程博客）[E7] |
| 2026-12-11 | `rust-v0.177.1` | 当前文档态：`/permissions`、permission profiles、`approvals_reviewer = "auto_review"`、`network_proxy`、`unified_exec` 稳定 | 一手（官方 docs 站，2026-12-11 抓取）[E8] |

> ⚠️ 变更提示：早期文档里的 `/approvals` picker 在 2026-12 文档中已变成 **`/permissions`**，并新增 **permission profiles**（`[permissions.<name>] extends = ":workspace"`）。所以任何「Codex 用 `read-only/workspace-write/danger-full-access` 三档」的说法，在 2026-12 都已不完整——三档还在，但上面多了一层 profile。

---

## 1. 十条亮点

### H1 · 刻意「无状态」的 agent loop：每轮重发全量 input，靠 exact prefix 吃 prompt cache

| 字段 | 内容 |
|---|---|
| **亮点** | Codex CLI 每轮把**完整 `input` 数组**重发给 Responses API，**不用** `previous_response_id`（官方理由：保持 request 全 stateless + 支持 Zero Data Retention）；旧 prompt 是新 prompt 的**精确前缀**，靠 prompt caching 把「采样」从 quadratic 变 linear |
| **链接** | https://openai.com/index/unrolling-the-codex-agent-loop/ |
| **一手/二手** | 一手（OpenAI 工程博客，2026-01-23） |
| **年月与版本** | 2026-01-23 发布；文中**未标 CLI 版本号**，只点名支撑 ZDR 的 PR `#642` / `#1641`。2026-12-11 的 0.177.1 文档仍是同一套 stateless 语义 |
| **代价** | ① 网络传输是 **quadratic**（博客原文自己承认：「isn't the agent loop quadratic… And you would be right」）；② 缓存命中是性能前提，**换 tools / 换 model / 改 sandbox 配置 / 改 cwd 都会 cache miss**；③ 客户端要自己维护 item 级历史，不能把状态外包给服务端 |

补充事实（同一篇）：
- 工具结果回传是 **item 化**的：`type=reasoning`（带 `summary` + 不透明 `encrypted_content`）、`type=function_call`（`name` / `arguments` / `call_id`）、`type=function_call_output`（`call_id` + `output`），靠 `call_id` 配对。
- 流式走 SSE，`response.output_text.delta` 只喂 UI；`response.output_item.added` 会被转成对象**追加回 `input`**，供下一次请求。
- 一轮（turn/thread）**总以 assistant message 结束**才回到用户，这就是 loop 的终止条件。
- MCP 工具顺序不稳定曾导致 cache miss（官方自述的 bug）。

**早期 vs 当前**：这条是「一直是这么设计的」，不是新变化；变化在于压缩从「客户端自己摘要」迁到了服务端 endpoint（见 H5）。

---

### H2 · 首轮 prompt 是「五段式」装配，且前三段的最终顺序服务端说了算

| 字段 | 内容 |
|---|---|
| **亮点** | `instructions`(system) ← `model_instructions_file`（`~/.codex/config.toml`）否则模型自带 `base_instructions`（随 CLI 打包的 `gpt-5.2-codex_prompt.md` 之类）；`input` 依次追加：① `role=developer` 的 `<permissions instructions>` ② `role=developer` 的 `developer_instructions` ③ `role=user` 的「user instructions」（AGENTS 聚合）④ `role=user` 的 `<environment_context>` ⑤ 真正的用户消息 |
| **链接** | https://openai.com/index/unrolling-the-codex-agent-loop/ ；AGENTS 侧：https://learn.chatgpt.com/docs/agent-configuration/agents-md |
| **一手/二手** | 一手（博客 + 官方 docs） |
| **年月与版本** | 博客 2026-01-23（未标版本）；AGENTS 文档 2026-12-11（对应 0.177.1） |
| **代价** | ① 博客明说「前三项的顺序由 **服务端** 决定，不由客户端决定」——客户端无法完全掌控最终 prompt 布局；② `instructions` 与 `tools` 都在前缀区，**任何一处变动都毁掉整条缓存**；③ 权限说明、环境说明、项目说明分散在 4 条不同 role 的消息里，调试时得逐条对 |

补充事实：
- 沙箱说明不是硬编码字符串，而是由 CLI 内置的 Markdown 片段拼出来（博客点名 `workspace_write.md`、`on_request.md`）。
- `<environment_context>` 只有 `<cwd>` 和 `<shell>` 两个字段，极简。
- AGENTS 聚合顺序：`$CODEX_HOME` 的 `AGENTS.override.md` → `AGENTS.md`；再从 git/project root 逐层走到 cwd，每层 `AGENTS.override.md` → `AGENTS.md` → `project_doc_fallback_filenames`；**越靠后越具体**（覆盖前者）。

**早期 vs 当前**：2025-04 的等价物是 `~/.codex/instructions.md` + repo root `codex.md` + cwd `codex.md`（[E1]），2025-05 起改为 AGENTS.md 体系（[E2]），语义从「三份固定文件」变成「按目录树发现 + override 优先 + 字节上限」。

---

### H3 · 沙箱权限说明被显式限定作用域：只管 Codex 自家的 shell 工具，MCP 不管

| 字段 | 内容 |
|---|---|
| **亮点** | 那条 `<permissions instructions>` developer 消息**明确声明只作用于 Codex 提供的 `shell` 工具**；博客原文：其他工具（如 MCP server 提供的）**不被 Codex 沙箱约束，需自行实施 guardrail** |
| **链接** | https://openai.com/index/unrolling-the-codex-agent-loop/ ；配套 https://openai.com/index/inside-the-codex-sandbox/ |
| **一手/二手** | 一手（两篇官方博客） |
| **年月与版本** | 2026-01-23 / 2026-11-18（均未标版本号）；2026-12-11 docs 的「Traffic outside the command network proxy」一节口径一致：web search、app/connector、MCP、browser、cloud 任务都**不走命令网络代理** |
| **代价** | ① 信任边界被切成两半：装了 MCP 就等于在沙箱外开洞，威胁模型要另行评估；② 提示词里必须持续重申「你只管 shell」，否则模型会误以为 MCP 也受限；③ 企业侧只能靠 `approved mcp_servers` 之类的策略层补 |

推断（含推翻条件）：dsh 若把「权限/沙箱说明」混进通用 system prompt 而不声明作用域，模型很可能把沙箱语义外推到所有工具。**推翻条件**：若 dsh 的工具集全部走同一个沙箱后端（无外部 MCP 直连），这条代价不成立。

---

### H4 · 会话中改配置 = 在尾部追加新消息，绝不回改旧消息

| 字段 | 内容 |
|---|---|
| **亮点** | sandbox 配置或 approval mode 变化 → **新插一条 `role=developer`** 的 `<permissions instructions>`（格式同首次）；cwd 变化 → **新插一条 `role=user`** 的 `<environment_context>`。目的只有一个：不破坏前缀缓存 |
| **链接** | https://openai.com/index/unrolling-the-codex-agent-loop/ |
| **一手/二手** | 一手（博客） |
| **年月与版本** | 2026-01-23（未标版本） |
| **代价** | ① 上下文里会**堆叠多份权限快照**，模型必须自己判断「最后一份生效」，早期那份仍在上下文里构成干扰；② 长会话反复切权限会让 context 稳定膨胀；③ 引入「同一事实多个版本」的一致性风险，压缩时可能被摘要合并错 |

**判断**：这是「缓存不变量 > 上下文洁净度」的明确取舍，官方选了前者。对 dsh 的启示是——权限状态必须**单调追加**且**带序号/时间**，否则模型会读到过期权限。

---

### H5 · 压缩两档演进：手动 `/compact` → 服务端 `/responses/compact` 自动压缩

| 字段 | 内容 |
|---|---|
| **亮点** | 早期实现：**用户手动** `/compact`，把现有对话 + 自定义摘要指令再打一次 Responses API，用返回的 assistant 摘要**替换 `input`**；当前：Responses API 提供 `/responses/compact` endpoint，返回一组可替换 `input` 的 item，其中含 `type=compaction` 的**不透明 `encrypted_content`**，Codex 在超过 `auto_compact_limit` 时**自动**调用 |
| **链接** | https://openai.com/index/unrolling-the-codex-agent-loop/ ；旋钮：https://learn.chatgpt.com/docs/config-file/config-reference |
| **一手/二手** | 一手（博客 + 官方配置参考） |
| **年月与版本** | 博客 2026-01-23 明确把「手动 /compact」称作 *early implementation*，把 `/responses/compact` 称作 *since then*；配置参考 2026-12-11 已有 `model_auto_compact_token_limit` / `model_auto_compact_token_limit_scope`（`total` \| `body_after_prefix`）/ `model_post_turn_compact_threshold_percent` / `compact_prompt` / `experimental_compact_prompt_file` / `model_providers..capabilities.remote_compaction`（`unsupported` \| `v2`） |
| **代价** | ① 压缩结果**用户不可审计**（只有密文 blob）；② 绑定该 endpoint，第三方 Responses 兼容实现只能退回本地压缩；③ 「压缩即改历史」必然引发一次缓存重建；④ 官方措辞是「preserves the model's **latent understanding**」，与「用 LLM 写摘要」不是同一件事（见 §3 第 3 条） |

补充事实：`task.compact` 计数器区分 `remote` / `local` 两种压缩类型（配置参考，2026-12-11），说明**两条路径并存**，`remote_compaction = "unsupported"` 时走本地。

**早期 vs 当前**：手动 → 自动；客户端摘要 → 服务端不透明压缩；单旋钮 → 6 个以上旋钮（阈值、作用域、turn 末压缩、prompt 覆盖、provider 能力）。

---

### H6 · 沙箱用 OS 原生机制而非容器：Seatbelt / bwrap+seccomp / Windows 原生，外加统一网络代理

| 字段 | 内容 |
|---|---|
| **亮点** | 明确拒绝 VM/容器路线（理由：Docker 里跑不了 iOS 工具链和模拟器），改用各平台内核级机制，并抽出统一 API `spawn_command_under_sandbox(program_and_args, cwd, env, permission_profile, network_proxy)`；网络限制由**跨平台共享的 network proxy**（仓库 `codex-network-proxy`，默认同时开 HTTP 与 SOCKS5）执行 |
| **链接** | https://openai.com/index/inside-the-codex-sandbox/ ；前置条件：https://learn.chatgpt.com/docs/sandboxing |
| **一手/二手** | 一手（官方博客 + 官方 docs） |
| **年月与版本** | 2026-11-18（博客，未标版本）；docs 2026-12-11 |
| **代价** | ① **三套平台实现 + 三套失败模式**要长期维护；② 用户态依赖脆弱：Linux 要 `bubblewrap`，缺失时回退到内置 helper（需 unprivileged userns），Ubuntu 24.04 还要额外 AppArmor profile 或改 `sysctl`；③ 只约束「被 sandbox 的进程」，**MCP / 浏览器 / 搜索 / 云端任务全在范围外**（官方明确列举）；④ 代理策略再严也只是 L7，官方自己承认 DNS 通配与 DNS 服务仍可被用于外泄 |

补充事实（平台实现，均出自 2026-11-18 博客）：
- macOS：**Seatbelt**，策略用 SBPL（Scheme 系），通过 `sandbox-exec` 调用；官方说明尽管 Apple 有弃用警告，仍计划长期用。
- Linux/WSL2：**bubblewrap**（Codex 自带一份 vendored `bwrap`）+ **seccomp-bpf**（`codex-linux-sandbox --apply-seccomp-then-exec`，用 `seccompiler` crate 生成过滤）；能与代理通信靠「namespace 内 loopback listener + 沙箱外进程转发」。
- Windows：原生 Windows sandbox，博客点名 **MXC**（Microsoft 提供的跨平台 containment 后端）。

**早期 vs 当前**：2025-04 只有 macOS Seatbelt，**Linux 官方推荐 Docker**（[E1]）；2025-11-09 的 `docs/sandbox.md` 已在 Docker 场景里提到宿主/容器需暴露 **Landlock/seccomp**，说明当时 Linux 原生隔离已存在（[E3]）；2026-11-18 的博客则明确为 **bwrap + seccomp-bpf**（[E7]）。「Landlock 阶段 → bwrap 阶段」的确切切换版本与时间本阶段**不可得**（见 §3）。

---

### H7 · 权限是「sandbox mode × approval policy」两层，且默认值按「目录是否受版本控制」分档

| 字段 | 内容 |
|---|---|
| **亮点** | 两层正交：sandbox mode 决定「技术上能做什么」，approval policy 决定「什么时候必须问人」。启动时探测目录是否 version-controlled：**是 → Auto（`workspace-write` + `on-request`）；否 → `read-only`**；未显式信任的 workspace 也先 `read-only` |
| **链接** | https://learn.chatgpt.com/docs/agent-approvals-security ；旧版对照 https://raw.githubusercontent.com/openai/codex/487be89708ddc32e70c14f44c547f9d6dd2ba6b3/docs/sandbox.md |
| **一手/二手** | 一手（官方 docs + 仓库文档） |
| **年月与版本** | 当前 2026-12-11（0.177.1）；**2025-11-09 的 `docs/sandbox.md` 已是同一套双层模型**（当时叫「preset」+ `/approvals`），说明这是 2025 年内的改造结果 |
| **代价** | ① 默认保守 → 装依赖 / 联网必须审批，长任务会被打断；② 把安全决策外包给 **git 状态**（`git init` 一下就自动升档到可写），这个启发式有边界风险；③ protected paths 是**白名单式补丁**（`.git` / `.agents` / `.codex` / `.aws`），清单外的敏感路径照写不误 |

补充事实（2026-12-11 docs）：
- `workspace-write` 下 **network 默认关闭**（`[sandbox_workspace_write] network_access = true` 才开）。
- `web_search` **默认 `cached`**（用 OpenAI 维护的索引而非实时抓取），官方理由是「降低被任意实时内容 prompt injection 的面」；`--yolo` 下自动变 live。
- `network_proxy` 的域名规则是 **allowlist-first**：`deny` 永远赢、`*` 只能做 allow、`allow_local_binding = false` 默认封 loopback/link-local/私网、解析到私网的主机名即使命中 allowlist 也封。
- 工作区包含 cwd **和 `/tmp`**（`/status` 可查）。

**早期 vs 当前**：2025-04 是 `--approval-mode` 三档（Suggest / Auto Edit / Full Auto）+ **没有** sandbox mode 维度（[E1]）；2025-11 起已是两层正交（[E3]）；2026-12 在两层之上又加了 permission profiles（`[permissions.<name>] extends = ":workspace"`）与 `granular` approval policy。

---

### H8 · Auto-review：把「要不要批」交给一个 reviewer agent，且失败一律 fail-closed

| 字段 | 内容 |
|---|---|
| **亮点** | `approvals_reviewer = "auto_review"` 时，**本来就需要审批**的动作先送 reviewer agent（它看到「紧凑 transcript + 精确的审批请求」）再决定放行；审查维度固定四类：data exfiltration / credential probing / persistent security weakening / destructive actions。风险分级处理：low/medium 可按策略放行，high 需「足够用户授权且无命中 deny 规则」，**critical 一律拒绝**；prompt 构建、review session、解析任一失败 → **fail closed**；超时单独上报但**动作仍不执行** |
| **链接** | https://learn.chatgpt.com/docs/agent-approvals-security ；生命周期细节 https://learn.chatgpt.com/docs/sandboxing/auto-review |
| **一手/二手** | 一手（官方 docs） |
| **年月与版本** | 2026-12-11（0.177.1）。本阶段未见该机制在 2025 年文档中的踪影（2025-04 / 2025-11 两份材料都没有），故判定为 2026 年新增——**但确切引入版本不可得**（见 §3） |
| **代价** | ① **额外模型调用 = 额外成本与延迟**（官方明说「uses extra model calls, so it can add to Codex usage」）；② 审批环节自身成了新的攻击面（reviewer 也会读不可信内容）；③ 只在**交互式**审批策略下生效（`on-request` / granular），`never` 下无意义；④ 失败语义是「拒绝」，可用性换安全 |

**为什么值得单独列**：这是把「人工审批」这个瓶颈**产品化**的一步——不是让模型更安全，而是让「谁来判」从人换成另一个受策略约束的 agent，且**默认不信任**（fail closed）。dsh 目前没有对应物。

---

### H9 · AGENTS.md：分层发现 + 一次性快照 + 32KiB 硬上限；OpenAI 自己反过来说「别写大手册」

| 字段 | 内容 |
|---|---|
| **亮点** | 发现规则确定且可预测：启动时**构建一次**指令链（TUI 通常一次会话一次）；`$CODEX_HOME` 只用**第一个非空**文件（override 优先）；project 从 root 走到 cwd，**每层最多一个**文件；root→cwd **拼接**，越近越后（覆盖）；累计到 `project_doc_max_bytes`（默认 **32 KiB**）就停。而官方自己的实践结论是：**大而全的 AGENTS.md 会失败**，应写成 ~100 行的「目录（map）」，把 `docs/` 变成 system of record |
| **链接** | https://learn.chatgpt.com/docs/agent-configuration/agents-md ；反面教训 https://openai.com/index/harness-engineering/ |
| **一手/二手** | 一手（官方 docs + 官方工程博客） |
| **年月与版本** | docs 2026-12-11（0.177.1）；harness engineering 2026-02-11（未标版本） |
| **代价** | ① **静态快照**：一次 run 只读一次，长任务里仓库规范变了不会被重读；② 32KiB **静默截断**，撞上限后后面的目录指令直接丢失，模型不会报错；③ 「map 而非手册」要求团队持续维护 `docs/` 索引与 `AGENTS.md` 的指针有效性，**组织成本高于写文件成本**；④ 官方列出的四条失败模式（挤占上下文 / 全员重要=都不重要 / 立刻腐烂 / 难以机械校验）没有一条被工具解决，全靠流程 |

补充事实（harness engineering，2026-02-11）：
- 一个 3 人小队 5 个月约 1500 个 PR、约百万行代码，全部由 Codex 写；人均 3.5 PR/天。
- 关键反馈回路：让 Codex 自审 → 请求本地/云端其他 agent 复审 → 对反馈迭代，直到所有 agent reviewer 满意（原文称之为 **Ralph Wiggum Loop**）；评审几乎全部 **agent-to-agent**。
- 把应用做成**每个 git worktree 可启动**，接 **Chrome DevTools Protocol** + DOM 快照/截图/导航 skills，让 agent 自己复现 bug、验证修复、录两段视频。
- 用**定期后台 Codex 任务**扫「golden principles」偏离、开重构 PR，当作「垃圾回收」——因为每周五 20% 时间人工清理 AI slop 不可扩展。

---

### H10 · 子代理是「上下文隔离」原语；multi-agent V2 在 0.145.0 才 opt-in 稳定

| 字段 | 内容 |
|---|---|
| **亮点** | 子代理的立论不是「并行更快」，而是**保护主线程上下文**：探索笔记、测试日志、stack trace、命令输出这类噪声不该进主对话，否则「session becomes less reliable over time」（文档引用 Chroma 的 **context rot** 研究）。可自定义 agent（每 agent 一个文件，可设 `model` / `model_reasoning_effort`）、`[agents]` 全局默认、并发与角色恢复可配；主线程**等全部结果到齐**再合并成一条回复 |
| **链接** | https://learn.chatgpt.com/docs/agent-configuration/subagents ；版本证据 https://github.com/openai/codex/releases/tag/rust-v0.145.0 |
| **一手/二手** | 一手（官方 docs + GitHub release notes） |
| **年月与版本** | 文档 2026-12-11；**`rust-v0.145.0`，2026-07-21**，原文：「Stabilized the opt-in multi-agent V2 experience with configurable sub-agent models, reasoning levels, concurrency, restored roles…」 |
| **代价** | ① **token 明显更贵**（每个 subagent 自己做模型与工具工作，文档连说两次）；② 只适合 read-heavy 任务（探索、测试、triage、摘要），写操作并行要谨慎；③ **本地客户端不会主动 spawn**——只在用户直接要求或项目/skill 指令要求时才派（`Current local Codex releases spawn agents after a direct request or applicable project or skill instruction`）；④ 编排（spawn / 路由 / 等待 / 关闭）在客户端侧，是实打实的工程负担 |

补充事实（2026-12-11 配置参考）：
- `agents.default_subagent_model`、`agents.interrupt_message`（被中断也留一条模型可见消息）等开关存在。
- MCP 服务器级 `supports_parallel_tool_calls` **默认 `false`**，需显式打开——即「并行」在工具层是**逐 server 授予**的，不是全局默认。
- `features.unified_exec`（可恢复的命令执行，`write_stdin` 轮询，稳定且全平台默认开）——工具层把「一次性命令」与「可续 shell」分开。

---

## 2. 值得 dsh 抄的 5 条（按性价比排序）

### S1 · 把「提示词分层」当缓存不变量来设计（含「map 而非手册」）
**抄什么**：把 system/instructions、工具定义、权限说明、项目指令、环境上下文分成**固定的层**，并规定：**任何会话中变化只能追加到尾部**，绝不回改前缀；同时把项目指令定位成「目录/索引」而非「百科」。
**理由**：Codex 用两篇官方文章 + 一堆 bug fix 反复证明——前缀一变，缓存全废，成本直接翻倍（H1/H2/H4）。而「大 AGENTS.md 会失败」的四条原因是**结构性的**（H9），换模型不会消失。
**dsh 现状差距（推断，待阶段二用本地源码验证）**：dsh 的 system prompt 若每轮重建（含动态时间戳、动态工具列表、动态权限文案），就会稳定 miss 缓存。**验证方法**：抓两轮相邻请求的 prompt 前缀做 diff。
**照抄会踩的坑**：追加式权限快照会让上下文里出现多份互相矛盾的权限说明（H4 的代价），dsh 必须在文案里带「版本/序号 + 以最后一条为准」的显式约定。

### S2 · 权限说明独立成段，并显式声明作用域（含「MCP 不受此沙箱约束」）
**抄什么**：`<permissions instructions>` 作为独立段落，开头就写清「本约束只适用于 X 工具；Y/Z 工具有自己的 guardrail」。
**理由**：这是 Codex 唯一一处主动**缩小自己安全承诺**的写法（H3），而它同时是 prompt 里最容易被模型过度外推的部分。dsh 的工具集里同样有「受沙箱的本地工具」和「不受沙箱的外部工具」两类，不写清就是给模型留幻觉空间。
**dsh 现状差距**：dsh 的权限/沙箱文案是否声明了作用域边界，本阶段未核验（不在文献范围）。

### S3 · 双层权限模型 + 「目录是否受版本控制」的默认分档 + protected paths
**抄什么**：① sandbox mode 与 approval policy **正交拆开**；② 默认值随环境自动降级（不可信 → read-only）；③ 可写根内仍保留一批**强制只读**路径（`.git`、`.codex`、`.agents`、`.aws`）。
**理由**：正交拆分让「能做什么」和「什么时候问」可以独立演进（H7）；protected paths 用极小成本挡掉了最高频的自伤（改 git hooks、改自己的配置）。这两条都不依赖 OS 沙箱能力，**纯策略层就能抄**。
**代价提醒**：protected paths 是白名单，别当成完备防护；「git 一初始化就升档」这个启发式对 dsh 未必合适（dsh 的工作目录常常不是 git repo）。

### S4 · 自动审批复核（reviewer agent）+ fail-closed 语义
**抄什么**：把「需要人工批准」的动作先过一个受策略约束的 reviewer；**任何构建/解析/超时失败都按拒绝处理**；风险分四级，critical 直接拒。
**理由**：这是 Codex 在「审批疲劳」与「安全」之间唯一给出的**可扩展**答案（H8），而且它的失败语义是明确的（不执行），工程上可测。dsh 若已有 approval 流程，加这一层是纯增量。
**代价提醒**：多一次模型调用（钱 + 延迟）；reviewer 自身读不可信内容 → 必须给它独立的最小上下文（Codex 给的是「紧凑 transcript + 精确请求」，不是全量历史）。

### S5 · 压缩做「两档 + 多旋钮」，且保留可审计的本地路径
**抄什么**：① 手动命令 + 阈值自动两条入口；② 阈值有作用域概念（全量 vs 「压缩窗口之后的增量」，即 `total` / `body_after_prefix`）；③ 支持 turn 结束后按百分比压缩；④ **provider 不支持远端压缩时能退回本地摘要**。
**理由**：Codex 的压缩不是「一个 if」，而是一组正交旋钮（H5）——这正说明单阈值方案会在长任务里反复抖动。第 ④ 点对 dsh 尤其重要：dsh 要接多 provider，不能把压缩绑死在某个 endpoint 上。
**代价提醒**：Codex 选了「不透明 blob」，代价是用户不可审计（H5 代价①）。dsh 抄机制但**不要抄不透明**——本地摘要 + 显式 handoff 文案至少可 debug。

> 备选（若只想要 3 条）：S1 / S3 / S4。这三条不依赖模型能力，纯 harness 工程，落地成本最低。

---

## 3. 未能证实清单

| # | 未能证实的点 | 现状 | 为什么不算证据 |
|---|---|---|---|
| 1 | 2025-04 的 `--approval-mode suggest/auto-edit/full-auto` → 2025-11 的 `sandbox_mode × approval_policy` 是**纯重命名**还是**语义变更** | 两端行为都有原文（[E1] vs [E3]），但**没找到官方迁移说明或对应 changelog 条目** | 中间的 PR/issue 属源码与 issue 追踪，本阶段未查；只能确认「两端形态不同」 |
| 2 | 本地压缩 prompt / handoff prompt 的**原文**（如「You are performing a CONTEXT CHECKPOINT COMPACTION…」「Another language model started to solve this problem…」） | 只见于二手：Kangwook Lee 博客（2026-03-13）与中文转述（2026-11-14） | 一手 docs 与博客都没写这些字符串；二手博客自称「可见于源代码」，但本阶段禁止读源码 → **阶段二必须回源码核验** |
| 3 | 服务端 `/responses/compact` 内部是否「用 LLM 写摘要」 | 官方只说保留 *latent understanding* + 返回不透明 `encrypted_content`；二手用 prompt injection 论证「确有 compactor LLM，prompt 与开源版几乎一致」 | 两者**不矛盾也不等价**；二手结论依赖一次注入实验的可复现性，本阶段无法独立验证 |
| 4 | AGENTS.md 到底是「聚合成一条 user 消息」还是「每个文件一条独立 user 消息（带 `# AGENTS.md instructions for <dir>` 头）」 | 2026-01 博客说「aggregated across multiple sources」的一条 `role=user`；搜索引擎返回的 developers.openai.com 模型指南片段说「每个文件单独一条 user 消息」 | 我**没能抓到**那页模型指南的正文（developers.openai.com 返回的是导航壳），只见到搜索摘要 → 两条一手说法冲突，**不定论**，阶段二用源码定 |
| 5 | 主流程是否开启 Responses API 的 `parallel_tool_calls`（模型层一次多函数调用） | 文档只有 MCP **服务器级** `supports_parallel_tool_calls`（默认 false） | 未见 CLI 主流程的并行工具调用开关或说明 → **不可得** |
| 6 | `auto_compact_limit` / `model_auto_compact_token_limit` 的**默认数值** | 配置参考写「unset uses model defaults」 | 具体 token 数取决于模型元数据，未公开 → **不可得** |
| 7 | auto-review 用的是**哪个模型**、是否与主模型同源 | docs 只说「uses extra model calls」 | 未标模型 → **不可得** |
| 8 | 错误处理与重试策略（429 / 5xx / SSE 中断 / 工具超时的分类与退避） | 公开文档、两篇官方博客、release notes 均无系统性说明 | 只能零散看到「超时单独上报」这类单点；**系统策略不可得**，阶段二看源码 |
| 9 | 「Overpatch」沙箱逃逸：`apply_patch` 按补丁里每个路径的**父目录**推导写权限，导致 `workspace-write` 可扩到整盘；影响 Codex CLI **0.149.0**；2026-08-12 报给 OpenAI，8 天内修复 | 只有第三方安全研究：CSA 研究简报（2026-09-21）、provintell advisory；另有中文技术博客转述 | **未见 OpenAI 官方公告/安全公告链接** → 标二手；机制描述有多个独立来源互相印证，但仍属第三方结论 |
| 10 | Windows 沙箱就是 **MXC**（Microsoft 的 containment 库） | 出自 2026-11-18 官方博客正文（一手） | 但博客未展开具体产品/版本/后端差异 → **部分证实**，细节不可得 |
| 11 | 「Codex CLI 与 Codex Cloud 共用完全相同的 harness」 | 博客说 harness 是「所有 Codex 体验的基础，并通过 CLI 呈现」 | 「共用 loop/执行逻辑」≠「完全相同的 prompt 与工具集」；CLI 的 `base_instructions` 是按模型打包的 → **不外推** |
| 12 | Linux 原生沙箱从 **Landlock/seccomp** 切到 **bubblewrap+seccomp-bpf** 的版本与时间 | 2025-11-09 文档只把 Landlock/seccomp 当作 Docker 场景的前提条件提及，2026-11-18 博客才明确写 bwrap；中间的切换没有官方说明 | 两端的「存在」有证据，**切换时点不可得**；且早期文档那段是「容器内 sandbox 可能不工作」的降级建议，不等于「Codex 用 Landlock 实现沙箱」——此点本阶段**尤其不能当定论** |

---

## 4. 交给阶段二的核验清单（不展开，仅登记）

1. `codex-rs` 里 prompt 装配函数的**实际拼接顺序**与「追加式权限消息」实现，验证 H2/H4；同时解决 §3-4 的 AGENTS 消息粒度冲突。
2. `compact.rs` / `compact_remote_v2.rs`：本地压缩 prompt、handoff prompt、阈值判断、`total` vs `body_after_prefix` 的实现差异 → 验证 H5 与 §3-2/§3-3。
3. `apply_patch` 的权限推导路径（对应 Overpatch 修复前后），验证 §3-9 并提炼 dsh 的教训。
4. 工具定义与结果回传：`exec_command` / `write_stdin` / `apply_patch` / `update_plan` 的 schema 与错误字段 → 补 H1 的回传细节。
5. 重试与终止：是否有显式的 turn 上限、工具调用上限、流中断重连 → 填 §3-8 的空白。

---

## 附录 · 证据索引（E1–E8）

| 编号 | 来源 | 性质 | 日期 / 版本 | URL |
|---|---|---|---|---|
| E1 | `@openai/codex@0.1.2504161551` README（npm 发布包内 README，经 unpkg 取原始文件） | 一手（发布物） | 2025-04-16（版本号内嵌日期） | https://unpkg.com/@openai/codex@0.1.2504161551/README.md |
| E2 | OpenAI · Introducing Codex | 一手 | 2025-05-16 | https://openai.com/index/introducing-codex/ |
| E3 | `openai/codex` `docs/sandbox.md` @ commit `487be89708ddc32e70c14f44c547f9d6dd2ba6b3` | 一手（仓库文档） | 2025-11-09（commit date） | https://raw.githubusercontent.com/openai/codex/487be89708ddc32e70c14f44c547f9d6dd2ba6b3/docs/sandbox.md |
| E4 | OpenAI · Unrolling the Codex agent loop（Michael Bolin） | 一手 | 2026-01-23 | https://openai.com/index/unrolling-the-codex-agent-loop/ |
| E5 | OpenAI · Harness engineering: leveraging Codex in an agent-first world（Ryan Lopopolo） | 一手 | 2026-02-11 | https://openai.com/index/harness-engineering/ |
| E6 | `openai/codex` release `rust-v0.145.0` | 一手（release notes） | 2026-07-21 | https://github.com/openai/codex/releases/tag/rust-v0.145.0 |
| E7 | OpenAI · Inside the Codex sandbox（Michael Bolin） | 一手 | 2026-11-18 | https://openai.com/index/inside-the-codex-sandbox/ |
| E8 | 官方 docs 站（`learn.chatgpt.com/docs/*.md` 原始 Markdown，2026-12-11 抓取）：`agent-approvals-security`、`sandboxing`、`sandboxing/auto-review`、`agent-configuration/agents-md`、`agent-configuration/subagents`、`customization/overview`、`customization/memories`、`permissions`、`config-file/config-reference`、`codex/cli` | 一手（文档） | 2026-12-11，对应 `rust-v0.177.1` | https://learn.chatgpt.com/docs/agent-approvals-security.md （其余同站，`.md` 后缀取原文） |

二手来源（仅在标注处使用）：
- Kangwook Lee, *Investigating How Codex Context Compaction Works*, 2026-03-13 — https://kangwooklee.com/blogs/codex_context_compaction.html
- 阿里云开发者社区《刚说好别动这个文件，Agent 怎么又改了？聊聊上下文压缩》, 2026-11-14 — https://developer.aliyun.com/article/1783628
- CSA Research Note, *Two Codex Sandbox Escapes Reach the Host Machine*, 2026-09-21 — https://labs.cloudsecurityalliance.org/research/csa-research-note-openai-codex-sandbox-escapes-20260922-csa/
- Provintell advisory, *Codex Sandbox Escapes Allowed Unauthorized File Access and Command Execution* — https://provintell.com/advisories/codex-sandbox-escapes-allowed-unauthorized-file-access-and-command-execution/

> 备注：`web_fetch` 工具在本会话对 `openai.com` / `raw.githubusercontent.com` 返回 404（上游 fetch endpoint 问题），以上正文均用 `curl` 直取后本地去标签抽取，抓取日期 2026-12-11。`developers.openai.com` 的若干页面返回的是导航壳而非正文（见 §3-4），故未作为独立证据使用。
