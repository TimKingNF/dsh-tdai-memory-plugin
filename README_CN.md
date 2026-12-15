# 🧠 dsh-tdai-memory-plugin

[English](README.md) · **中文**

DeepSeek Harness 的 [TencentDB Agent Memory](https://github.com/TencentCloud/TencentDB-Agent-Memory)
插件：在 DSH 会话内实现**上下文召回与注入**（读侧），并把每轮对话**旁路回流 MemoryCore**
做持久化（写侧）。

与 [DSH-TDAI-Memory-Adapter](https://github.com/Vocllum/DSH-TDAI-Memory-Adapter) 的关系：本项目
在其「自动 recall + turn 捕获 + 只读工具」的骨架上，把 MemoryProxy 的核心记忆能力（L2/L3 注入、
单 agent L1 召回、Skill/Knowledge 注入、会话上下文注入）以 **DSH 进程内原生方式**移植过来 ——
不需要 MemoryProxy 转发层，凭据不出进程。

> **当前版本 0.9.1** · 变更见 [CHANGELOG](CHANGELOG.md) · 文档：
> [DSH 0.3.0-rc.2 适配核对](docs/dsh-0.3.0-adaptation.md) ·
> [DSH 0.2.2 适配审计与验证](docs/dsh-0.2.2-adaptation.md) ·
> [DSH 0.1.7-rc.1 兼容性审计与迁移](docs/dsh-0.1.7-migration.md) ·
> [提示词注入优化说明](docs/prompt-design.zh-CN.md) ·
> [改造施工图](docs/prompt-injection-redesign.md)

## ⚠️ 兼容性与测试范围

**本版本只在下面这个组合上验证过，其它版本组合未经验证。**

| 组件 | 已验证版本 | 说明 |
| --- | --- | --- |
| DeepSeek Harness（DSH） | **`0.2.2-rc.5`** / **`0.3.0-rc.2`** | 0.2.2-rc.1 真机实测；0.2.2-rc.5 本机运行；0.3.0-rc.2 完成契约差分与隔离彩排（未做真机模型请求冒烟，见适配文档） |
| [TencentDB-Agent-Memory](https://github.com/TencentCloud/TencentDB-Agent-Memory) | **`v2.0.1`** | MemoryCore / MemoryKnowledge HTTP API |

0.8.1 起清单里声明 `engines.dsh`，0.9.1 起为 `">=0.2.1-rc.5 <0.4.0-0"`，`engines.node: ">=24.9.0"`。
在此之前既没有 `engines.dsh`、也没有任何 `@deepseek-ai/dsh*` 的 `peerDependencies`，宿主那道兼容闸门
**无从判起**，于是对任何版本都报通过 —— 包括从未跑过的版本。现在闸门是真在判：`0.2.1-rc.5` ～ `0.3.x`
通过，`0.2.0-rc.2` 与 `0.4.0` 起被拒。逐项契约证据与仍未做真机冒烟的项见
[docs/dsh-0.3.0-adaptation.md](docs/dsh-0.3.0-adaptation.md) 与
[docs/dsh-0.2.2-adaptation.md](docs/dsh-0.2.2-adaptation.md)。

0.5.0 把插件从 DSH `0.1.2-rc.1` 的 API 迁移到 `0.1.7-rc.1`。这次升级**删掉了本插件用的三处
API**（host 侧 `settings.register()`，加上 client 侧 `settingsScope` 服务与 `settings.plugin.item`
槽位），所以 0.4.0 在 0.1.7-rc.1 上虽然能挂载，但设置页整条链失效，并留下一行
`settings unavailable: settingsCtx.settings.register is not a function`。完整审计（每一项契约
都带现场证据）见 [docs/dsh-0.1.7-migration.md](docs/dsh-0.1.7-migration.md)。

为什么要写死版本：

- 读侧绑定的是 DSH 的内部契约：`systemPrompt.section()` / `systemPrompt.context()`、
  `system-prompt/assemble` waterfall、`agent/pre-step` waterfall、`agent/created`、
  `skills.register()`、`tools.register()`（含 `render(args, value)` 输出投影），以及插件的
  `export const Config` + `settings.configure()` 组合。DSH 重构其中任何一处都会改变插件行为。
- **设置页**同样是一份客户端契约：它把顶层页面注册进 `settings.section`，读写走 `configForms`
  客户端服务 —— 两个名字都是版本相关的。宿主侧还多一条：`Config` 里**用户可编辑的字段必须
  标 `.volatile()`**（`settings.describe()` 会跳过没有任何 volatile 字段的 entry），
  而这要求 `@deepseek-ai/schemastery` ≥ 3.18.4。
- 段 **order 分带**（500–599）是对着 DSH `SECTION_ORDERS` 与 `CONTEXT_ORDERS` 两张表的
  **本地副本**断言的（`test/section-registry.test.mjs`）。DSH 升级若调整了那两张表，测试
  **不会自动变红** —— 需要有人手工同步副本，否则插件可能悄悄占到保留位。
- 召回与回流调用 MemoryCore 的 `/v3/*` HTTP API（`/v3/core/read`、`/v3/scenario/ls`、
  `/v3/skill/search`、`/v3/knowledge/list`、`/v3/atomic/search`、`/v3/meta/*`、
  `/v3/conversation/add`、`/v3/skill/conversation/add`）与知识服务
  （`{service_url}/tools/list`、`{service_url}/tools/call`），Core 版本升级同样可能改动这些 schema。

## 功能

### 读侧（`enabled` 总开关）

全部通过 **DSH 原生接口**注入，不改写请求体（详见
[docs/prompt-injection-redesign.md](docs/prompt-injection-redesign.md)）。

| 注入块 | 通道 | DSH 接口 | order | 内容 |
| --- | --- | --- | --- | --- |
| `deployment:persona-prefix` | system section（**DSH 自己的段**） | `system-prompt/assemble` 覆盖文本 | 0 | **一句英文指引**：身份 / 角色 / 规则在下面的 `<tdai_agent_session_context>` 里、回答时按它来（见「人格注入」） |
| `tdai:preamble` | system section | 同上 | 519 | **开篇总纲**（无标签）：身份指针、L0–L3 记忆分层、标签职责清单、工具说明；按能力面裁剪 |
| `tdai:session-context` | system section | 同上 | **10300** | `<tdai_agent_session_context>` 信封：**`[Your Role]`（角色定位 prompt）+ `[Your Rules]`（规则固定 prompt）**；故意排成**最后**一段 system（排在 `deployment:persona-suffix` 之后），紧贴 user turn |
| `tdai:user-l3` | system section | 同上 | 520 | `<tdai_user_L3_core_memory>`：当前用户的长期档案（L3 正文） |
| `tdai:knowledge-tools` | system section | 同上 | 521 | `<tdai_knowledge_tools>`：团队知识资源的**一行路由**（默认关） |
| `tdai-team-knowledge` | DSH runtime skill | `skills.register` | — | 完整判据 + 资源清单 + 工具清单，**按需加载** |
| `tdai:state` | runtime context | `systemPrompt.context` | 560 | 运行时状态快照，作为 **user 角色消息**进消息列表，不进 system |
| `<tdai_recall_usage_principles>` | pre-step | `agent/pre-step`（与 L1 同一条消息） | — | 召回块**之前**的八条「怎么读这批记忆」约定（**默认关**；只约束读法、不改本轮任务；不占 4000 字符预算；没有 L1 召回时不生成） |
| `<tdai_recalled_L2_scene_index>` | pre-step | `agent/pre-step`（与 L1 同一条消息） | — | L2 **相关性召回**：拉一次场景列表（防御上限 200 条；`/v3/scenario/ls` 不分页，撞上限会打日志）在客户端用 BM25 选最相关的 K 条（默认 3，设置页可改），摘要**完整不截断**；整块受 `l2BlockBudgetChars` 限（按实际渲染长度计；超预算整条跳过，第一名保留）；零分条目不拿来凑数 |
| `<tdai_recalled_L1_memories>` | pre-step | `agent/pre-step` | — | L1 召回：一条**独立**的 plugin 消息（`form: 'notice'`），紧跟本轮真人消息之后；真人消息正文一个字节都不动；每行带 `[src=xxxx·n=N]` 内容指纹标记（**不是来源 ID**，见下） |
| `<tdai_recalled_skills>` | pre-step | `agent/pre-step`（与 L1 同一条消息） | — | 云端 skill **按需召回**：用最近几条真人消息检索，命中才注入名字 + **完整描述**（不截断）；正文用 `tdai_skill_view` 取（2026-10 前是常驻 system 的 `tdai:available-skills` 目录） |

数据来源：`/v3/core/read`（L3）、`/v3/scenario/ls`（L2）、`/v3/knowledge/list`（knowledge）、
`/v3/atomic/search`（L1 召回）、`/v3/skill/search`（skill 召回，含 agent 自有 skill）、
`/v3/meta/*`（agent/task 详情）。

#### 人格注入：角色 / 规则住进 `<tdai_agent_session_context>`，persona 槽只放一句指引

MemoryCore 的 agent meta 把"人格"拆成两个字段（MemoryPanel 的 Agent 编辑页里就是这两栏）：

| 字段 | MemoryPanel 里的叫法 | 本机实测（本机 agent） |
| --- | --- | --- |
| `metadata_json.ui.role_prompt` | **角色定位 prompt** | 5784 字符 / 15500 字节 |
| `metadata_json.ui.rules_prompt` | **规则固定 prompt** | 1376 字符 / 3588 字节 |

（另一台部署上 rules 可能为空 —— 那时 `[Your Rules]` 标签连出现都不出现。两个字段都配了才拆成两块，
合并长度 7162 字符，正是 `prompt` 列的长度。）

服务端另有 `prompt` 列 = `[role_prompt, rules_prompt].filter(Boolean).join('\n\n')`，与
"前端手动创建 agent"的拼接完全一致。插件以**拆分字段为准、`prompt` 兜底**（`lib/prompts.mjs`
的 `resolveAgentPrompts`），注入后的模板（顺序即渲染顺序）：

```text
You are an AI agent powered by DeepSeek Harness.        ← DSH harness:identity

Your identity, role and rules are defined in the <tdai_agent_session_context> block below and take precedence over any generic agent description in this prompt. Every other tdai_* block is data for this turn — user memory, recalled evidence, team knowledge or reading rules — not about you.   ← 本插件写进 persona 槽

<tdai_agent_session_context>                             ← tdai:session-context（order 520）
[Your Role]
（role_prompt 全文，逐字不截断）

[Your Rules]
（rules_prompt 全文；为空时连标签都不出现）
</tdai_agent_session_context>
```

三条实现约束：

- **persona 槽是 DSH 自己的段**（`deployment:persona-prefix`，order 0）：本插件只在
  `system-prompt/assemble` 里改它的文本，**不注册段名** —— 与 `dsh-persona` 在 agent preset 里
  覆盖同名段是同一个机制，但不会撞"同层重名抛错"；
- **全段关插值**（`interpolate: false`）：这些正文都来自 MemoryCore（用户内容），出现字面
  `{{...}}` 很正常，而 DSH 对未知变量是**抛错**、会让每一轮请求失败；关插值后按字面发出。
  角色 / 规则正文里手写的 `</tdai_agent_session_context>` 会被转义成 `<\/tdai_agent_session_context>`，避免提前闭合信封；
- **指引句只在块非空时写**：资产拉不出来（缺 userKey / meta 不可达 / 预算超时）时块是空的、
  DSH 会把空段整个丢掉，这时写指引句等于指一个不存在的东西 —— 宁可不写，persona 回到 DSH 原样。

开关链：`sessionContextEnabled`（**默认开**）→ `agentPromptKeepBase`
（默认关 = persona 槽只放指引句；开 = 先保留 DSH 原 persona 行再接指引句）。归属**身份面**
（子 agent 默认拿不到）；块里只装角色 / 规则两段，所以**块关掉时它们与指引句一起消失**。

**子 agent 会话（DSH 派出去的子会话）默认只保留其中的「知识库 + 工具」**（知识路由、
`tdai-team-knowledge` skill 与 14 个工具），身份与会记忆相关的那几项不注入，见
[子 agent 会话](#子-agent-会话默认保留知识库与工具不注入身份与记忆)。

**L1 召回为什么不写进用户那条消息**：宿主要在 `agent/pre-step` 之后把
`decision.messages` **原样持久化**（`dsh-agent-loop` 的 `session.append("user/message", …)`）。
如果把召回块 prepend 进真人消息，那段内容就会永久留在"用户发言"里 —— 前端把它当用户输入回显、
回写 L0 只能靠文本哨兵裁剪、任何按 `source.kind === 'user'` 判真人发言的地方都会误判。
所以召回块走独立消息：正文干净、`source.kind === 'plugin:dsh-tdai-memory-plugin'` 让回写整条丢弃、
前端渲染成一行可折叠的"上下文注入"（不塞进用户气泡）。

#### 召回块的来源标记与原则段（默认关）

`<tdai_recalled_L1_memories>` 每行形如 `1. [rule] [score=0.949] [src=9f3a·n=2] 正文`（命中无 score 时不出方括号），块头多一行统计。

- **`src=` 是内容指纹，不是来源 ID。** 取正文归一化（NFKC → 去零宽字符 → 空白折叠）后 sha256 的前若干位；
  `n=` 是本块内同指纹的条数。同指纹只代表**文字相同**，不代表同一会话、同一来源或"多次确认过"。
  `/v3/atomic/search` 的返回项里**没有** `session_id` 一类字段（2026-12-06 本机样本，5×`limit=20` = 100 条
  只有一种字段形状），所以"按来源去重"在本部署做不到，只能退化成按内容分组。
- **同组 ≠ 同源**：块头写的是「N 组内容相同（共 M 条）」，不是「N 个独立来源」。8 位候选键只有 32 bit、会撞，
  真正的分组用完整 sha256；块内 `src=` 撞了就自动加长（4→8→16→32 位）。
- **代价实测**（2026-12-06，8 条查询 × `limit=20`，4000 字符预算）：112 条 → 106 条（少 6 条）；
  单条块固定开销 +77 字符（行内 +15、块头统计行 +62）。20 查询超集口径：272 → 254。
- **`<tdai_recall_usage_principles>`（八条）默认关。** 打开后插在召回块之前，只约束"怎么读这批记忆"，
  不改本轮任务，且**不占** 4000 字符预算（预算只量召回块，所以开 / 关两臂的记忆内容逐字节相同）。
  注入顺序：**原则 → 召回 → skill**；没有 L1 召回时原则段也不生成。
- 它是**软约束**：写进提示词不等于约束住行为。这套开关的 A/B 评测**尚未取得真实输出**
  （[docs/recall-migration-eval.md](docs/recall-migration-eval.md)），所以默认关、不做效果承诺。
- **回滚开关**：`recallPrinciplesEnabled=false`（原则段），默认值就是关。

#### 云端 skill：按需召回，不再常驻目录

早先的做法是在 system 里常驻一份 `/v3/skill/listing` 的 top-20 目录（`tdai:available-skills`）。
它有三个毛病，实测如下：**贵** —— 20 条自有 skill 的完整描述 = 15,300 字节，每一步都随请求发送；
**不全** —— agent 名下实际有 77 个 active skill，top-20 只覆盖四分之一；**不准** —— 排序依据是
agent 的合并 prompt（7,162 字符），与用户这一轮说的话无关，而且这条 query 没截断，撞上 core 的
`query ≤ 2048` 校验后**永久返回 40001、静默降级为空段**。

现在改成每轮按当前对话检索、命中才注入（`<tdai_recalled_skills>`）：

| 环节 | 做法 |
| --- | --- |
| query | 最近 3 条**真人**消息拼窗口、截 512 字符（宿主注入的 runtime-context / tool 消息不算） |
| 检索 | `/v3/skill/search`：FTS5 索引 name + description + 正文（正文截 4000 字符），中文走 jieba 分词 |
| 闸门 | 分数 ≥ `skillRecallMinScore`（默认 4）才进候选 |
| 条数 | 取前 `skillRecallLimit` 条（默认 3）—— **实际注入条数 = 过闸门后的前 N 条** |
| 描述 | **原样返回、不截断**（只把换行折叠成空格）；正文按需 `tdai_skill_view` 取 |
| 位置 | 与 L1 召回**共用**一条 plugin 消息，插在本轮真人消息之后；命中集与上次注入相同则跳过 |

两个旋钮都在设置面板上（「云端 skill 召回」下面那两个数字框），也可用 env
`TDAI_MEMORY_SKILL_RECALL_LIMIT` / `TDAI_MEMORY_SKILL_RECALL_MIN_SCORE`（面板是实时的，
env 要重启）。体量：命中 3 条 ≈ 2.5 KB、5 条 ≈ 4.5 KB，零命中 0 —— **想省字节就调小条数，
不要砍描述**：描述被砍成半句之后，模型只能靠名字猜它是不是该用。

子 agent 会话默认**不做** skill 召回（要给它得打开「子 agent 全量继承读侧」）；
`tdai_skill_search` / `tdai_skill_view` 两个工具在子会话里照常可用。

**段 order 为什么连号**：DSH 先比 order、order 相同才比 name。插件各段用连号（520–522），
别人只能插在整块之前或之后，不会把 TDAI 内容切成两半。

**为什么有的块进 section、有的走 context/pre-step**：判据是"同一会话内字节会不会变"。
会变的（L1 召回）绝不进 system —— system 是前缀，抖一次就打穿上游的前缀缓存。
详见设计文档 §5.3。

### 召回 ROI 自审计（`recallRoiEnabled`，默认开）

召回块每轮都进尾部消息，是有成本的；但它有用没用，此前只能凭感觉。这一块把它变成可核对的数
（范围：**L2 场景 + 云端 skill**；L1 原子记忆只计成本、不建条目统计）：

| 指标 | 算式 |
| --- | --- |
| 召回成本 | 注入的通知块 tokens **+** 本轮 `tdai_read_scene` / `tdai_skill_view` 拉起的正文 tokens |
| token 占比 | 召回成本 ÷ 本轮最近一次请求的 prompt tokens（provider 报的 `pressureTokens`；取不到就是「不可得」，不显 0） |
| 引用（强 / 弱） | **强** = 调了 `tdai_read_scene{path}` / `tdai_skill_view{skill_name}` 命中该条；**弱** = 回答正文里点到该条的 distinctive clue（场景路径 / skill 名 / 文件路径 / 反引号片段） |
| 引用率 | (强 + 弱) ÷ 可判定条目数；抽不出 clue 的条目记「不可判定」，不进分母 |

- **展示**：每轮末尾一个图标（排在「用量」之后，`召回 4.4% · 2/3`），点击看逐条明细与命中原句；
  设置页新增「召回 ROI」Tab，按**工作区 × agent** 给出召回最多 Top-5 / 最少 Bottom-5 L2、
  零引用类型清单（召回 ≥10 次且 0 引用 → 建议降权/停注，**仅供建议，不自动执行**）。
- **落盘**：`<DSH_HOME>/storages/tdai-memory-plugin/recall-roi.json`，最近 300 轮明细 + 条目计数；
  损坏时备份成 `.corrupt-<ts>` 后从空表继续。只落 id / 类型 / 80 字标签 / 计数，
  **不落记忆正文、不落回答原文、不落 query**。
- **两条只读路由**：`api/tdai-memory/recall-roi/turn?messageId=…`、`api/tdai-memory/recall-roi/stats`。
- **它证明什么**：这是「点名 / 取正文率」，不是语义使用率 —— 意译复述会漏、写「查了但没用」也会
  命中；面板给命中原句让人一眼复核。
- **回滚**：`recallRoiEnabled=false`（或 `TDAI_MEMORY_RECALL_ROI_ENABLED=false`）= 不采集、不落盘、
  不出图标；**召回行为逐字节不变**。
- 口径、判据、阈值与未闭合清单见 [docs/recall-roi.zh-CN.md](docs/recall-roi.zh-CN.md)。

### 团队知识为什么做成 skill

wiki / code-graph 的「判断依据 + 资源清单 + curl 配方」原来整段常驻 system（4.4KB），
**每一轮都要付费**，而多数轮次根本用不到。现在拆成两半：

| 部分 | 位置 | 何时进上下文 | 体积 |
| --- | --- | --- | --- |
| 有哪些资源、什么场景该用 | `tdai:knowledge-tools`（system section） | 每轮 | ~300 字节 |
| 完整判据 + 资源清单 + **可用工具清单** | `tdai-team-knowledge`（DSH runtime skill） | **模型主动加载时** | ~3.6KB |
| 工具调用方式 | `tdai_knowledge_tools` / `tdai_knowledge_call`（原生工具 schema） | 工具目录里 | — |

三件事分别落在三个地方，各司其职：

1. **system** 只留一行路由（有哪些资源、要跨文件信息就去加载 skill）；
2. **skill 正文** 承载判据与资源清单 —— 会话开始时插件会预取每个资源的 `tools/list`
   并写进正文，所以模型**加载 skill 的那一刻就拿到了可用工具名与参数**，省掉一次自发现往返；
3. **原生工具** 负责执行：schema 由宿主校验，端点与租户请求头由插件处理，模型不用记 URL。

实现用 `ctx.skills.register()`（DSH 运行时 skill）注册，所以它和 DSH 自带的 skill 走同一套
机制：目录只带 name + description，宿主负责摘要去重，正文用 `skill` 工具加载。

实测：4 个 system 注入段从 **9953 → 5768 字节**（-42%）。但常驻总量要如实看：同版本工具
schema 从 2774 → 6446 字节（新增 2 个知识工具 + 记忆工具描述扩写），**常驻合计 12727 → 12214
字节（-4%）**；真正的收益是结构性的——4.4KB「每轮付费、多数轮用不到」的内容，变成了 307 字节
路由 + 3.6KB 按需加载的 skill 正文。完整账目见
[docs/prompt-design.zh-CN.md](docs/prompt-design.zh-CN.md) §0。

只有 `knowledgeEnabled=true` 且当前 agent 确实绑定了知识资源时才注册 skill。

### 只读工具 ×10

- 语义检索：`tdai_memory_search`（L1 原子记忆）、`tdai_conversation_search`（L0 对话原文）、
  `tdai_skill_search`（团队 Skill）
- 结构化查询：`tdai_memory_query`（L1 按 type/时间/分页）、`tdai_conversation_query`（L0 按 session/时间/分页）
- 资源读取：`tdai_read_scene`（L2 场景全文）、`tdai_scenario_ls`（L2 场景列表）、
  `tdai_skill_view`（Skill 全文 + manifest）
- 团队知识：`tdai_knowledge_tools`（列某资源可用工具）、`tdai_knowledge_call`（执行只读查询，
  如 code-graph 的 `explore` / `search` / `callers` / `impact`，wiki 的 `search` / `read_page`）

`tdai_knowledge_call` 只接受**当前会话已绑定**的知识资源 id：模型若凭空编一个 id，
工具直接拒绝，不会拿它去请求服务端。

### 写侧工具 ×4（`taskWriteEnabled`，**默认关**）

对话里说"记一下…"，待办直接写进 MemoryCore 的 task（服务端持久、MemoryPanel 可见、
其他 agent 可见），不再落到本地文件。走 meta 面，**另需 User Key**。

- `tdai_task_add` —— 写入。**只在用户明确要求记录时调用**（"记一下" / "帮我记下来" /
  "加到 task 里"）；推测出的待办不写，最多问一句要不要记。
  `title` 用用户原话压成 ≤40 字的可执行短句，`note` 存原话与上下文；
  默认按**精确同名**去重：命中同名 running 待办就追加描述，不新建。
- `tdai_task_list` —— 列本团队 task（默认 `running`），用于查重与"我现在有哪些待办"。
- `tdai_task_update` —— 改描述（**替换**，非追加）或状态（`running` / `completed`）。
- `tdai_task_delete` —— 撤销（物理删除），只允许删自己创建的。

回执里带 `task_id`，那是对外唯一的撤销把手；`/tdai-task-undo` 则删本会话最近一次写入的
那条（不依赖模型记住 id）。写侧**不用 fail-open**：401（user key 缺失/失效）、
403（改别人的 task）、404（task 已被删）都原样回给模型，绝不返回"看起来成功"的文案。
设计与实测见 [docs/task-capture-design.zh-CN.md](docs/task-capture-design.zh-CN.md)。

### Slash 命令 ×5

| 命令 | 作用 |
| --- | --- |
| `/tdai-sync` | 刷新当前会话的记忆资产缓存（session_context / L2L3 / Skill / Knowledge） |
| `/tdai-status` | 查看插件状态（身份来源、开关、已加载资产、知识工具清单是否预取成功） |
| `/tdai-archive` | 立即归档当前会话，触发后台 Skill 提取（对应 proxy 的 `mem:create-skill`） |
| `/tdai-task-undo [task_id]` | 撤销本会话最近写入的待办 task（物理删除；可带 id 指定） |
| `/tdai-help` | 命令与工具速查 |

### 写侧（`captureEnabled`，独立开关）

- 每轮真人对话结束：`/v3/conversation/add`（L0 短期记忆）+ `/v3/skill/conversation/add`（Skill 归档触发）
- 对齐 proxy：单条 >8192 code units 分片（surrogate 安全）、100 条/批、同 session 串行
- 自动剔除插件注入的召回块，避免污染记忆
- L1/L2/L3 提取由 MemoryCore 后台异步完成

**两套投影（对齐 MemoryProxy）**：两个端点的 schema 不同，所以同一轮消息按端点各投影一次
（`lib/normalize.mjs`）：

| 端点 | role | 工具怎么表示 |
| --- | --- | --- |
| `/v3/skill/conversation/add` | user / assistant / `tool_call` / `tool_result` / system | 独立消息 + `tool_call_id` 配对锚点 |
| `/v3/conversation/add`（L0） | 只有 user / assistant / system | **整条丢弃** —— 工具调用与结果不进 L0 |

- **内部思考（`reasoning`）与图片一律丢弃**，对齐
  `MemoryProxy/src/skill/normalize-conversation.ts`。reasoning 与可见回复在 DSH 里
  同属一条 assistant 消息的 content 数组，早先会被一起写进 L0（实测一轮 32 条里
  31 条是思考原文），而 L0 是 L1/L2/L3 抽取的唯一输入 —— 思考噪音会污染长期记忆。
- **失败轮不回流**：宿主只在成功路径派发 `agent/turn-stopping`，模型报错 / 被 abort /
  被 pre-step reject 的轮次走不到那里。插件在 `agent/error` 与 `turn/end` 上兜底：
  记日志 + 清缓冲，但**不写记忆** —— 半轮对话进 L0 只会被后台抽取当成"完整的一轮"消费。

### 子 agent 会话（默认：保留知识库与工具，不注入身份与记忆）

DSH 派子 agent（`subagent` / `subagent_fork` 工具）时，子会话会继承本插件注册在全局层的
section，并且同样触发进程级的监听。不设策略时的实测后果：

- 子会话的 system prompt 与父会话**逐字节相同**（当时实测 13020 字节，其中我们的 4 个段占 6093 字节 = 47%；
  现在身份面还多带角色 / 规则（约 19KB）与 persona 槽的指引句，所以这条差值更大），
  并且会各自做一轮 L1 召回（实测 2 条、约 4.4KB）；
- 由于 `captureEnabled` 是进程级开关，一个 23 步的调查子 agent 往 L0 写了 **37 条消息**
  （任务 prompt、整份 diff、测试原始输出、每条工具调用）——后台抽取会把这类工作噪音
  当成"关于用户的记忆"。

所以读侧按**能力面**拆成四块（`lib/subagent.mjs`）：子会话默认拿到**知识库与工具**，
**身份与记忆**不给：

| 能力面 | 子会话默认 | 它管什么 |
| --- | --- | --- |
| `identity` | 关 | `tdai:session-context`（**`[Your Role]` / `[Your Rules]`**），以及 persona 槽里那句英文指引 |
| `memory` | 关 | `tdai:user-l3`（L3 画像）、L1 召回、`tdai:state` 快照 |
| `skills` | 关 | 云端 skill **按需召回**（每轮 `<tdai_recalled_skills>`） |
| `knowledge` | **开** | 知识资产、`tdai:knowledge-tools` 路由、`tdai-team-knowledge` skill、知识工具 |

初版是"读侧一刀切"，落地后撞了真实事故：一个四人调查团队的所有 `tdai_knowledge_call`
都被策略闸门拒绝，谁都读不到 wiki，只能由父会话逐页投喂原文。**知识库恰恰是范围明确的
子任务干活要用的能力**，所以它留在子会话里；而只读工具本来就没被摘掉（写侧的 4 个待办工具是后加的）。

| 开关 | 默认 | 对子会话的效果 |
| --- | --- | --- |
| `subagentInjectionEnabled` | **关** | 不注入身份 + 记忆、不做 L1 召回与 skill 召回，也不为这些面预热资产；**知识资产、知识 skill 与 14 个工具照常可用** |
| `subagentCaptureEnabled` | **关** | 子会话的对话不回流 MemoryCore |

打开 `subagentInjectionEnabled` = 恢复"与父会话完全一致"（含身份与记忆）。

判定用 DSH 的 durable 标记 `session.header.origin === 'subagent'`（`delegationDepth > 0` 兜底），
spawn 与 fork 两种子会话都覆盖；**缺 header 一律按顶层会话处理**（fail-open 到"维持现状"）。
`/tdai-status` 会报告这两个开关、**本会话的能力面矩阵**，以及当前会话是不是子 agent 会话。

**缓存说明（实测，非估算）**：下面这组数字测于初版的"全量降级"（连知识侧一起关）——
system prompt 13020 → **6925 字节**，单次请求总 token 13748 → **10594**（−23%），
其中**全价 token 2214 → 797**，缓存命中 11264 → 9728。现在的默认策略只是把那 6093 字节里的
知识路由块（**307 字节**，由 `test/prompt-budget.test.mjs` 量出）加了回来，知识 skill 正文
不常驻、按需加载。结论不变：**关掉身份与记忆不会让子会话多付缓存差价** —— 大额命中来自请求
最前面的工具数组（38 个 schema，位置没动），被删掉的字节根本不再计价；唯一失去父缓存的只有
DSH 自己的尾部段（约 500–800 tokens，因为位置前移）。如果你用 DSH 原生的 `dsh-tool-subagent`
的 `persona` / `toolFilter` 定制子 agent，前缀本来就最先分叉。
完整账目见 [docs/prompt-design.zh-CN.md](docs/prompt-design.zh-CN.md) §3.4。

### 通用

- **fail-open**：Gateway 任何故障只记日志，不阻断 DSH
- **会话级资产缓存**：agent 建立时（`agent/created`）预热 + pre-step 懒加载兜底；section 同步读缓存，首轮即可注入
- **默认身份 + 工作区覆盖**（单人场景），不做多用户与 auth/verify

## 安装

```bash
cd dsh-tdai-memory-plugin
npm install          # 拉 schemastery（settings schema 依赖）
npm run build:client # 构建 Web 设置卡片 bundle（client.js）
```

然后把它作为 profile bundle 装进去。已在 DSH `0.1.7-rc.1` 上验证的路径是走 Plugin Manager 的
`install_bundle`（target 传本包目录）：它会加依赖、注册 bundle，并**即时生效**（无需重启，
返回 `application: applied`）：

```
plugin_manager { action: "install_bundle", target: "/path/to/dsh-tdai-memory-plugin" }
```

习惯命令行的等价做法：

```bash
dsh plugin --profile web add ./dsh-tdai-memory-plugin
# 若没有即时生效，重启目标 profile
```

## 配置

### 方式一：Web 设置面板（推荐，快捷切换）

「设置 → TDAI Memory」页（设置导航里的顶层一项），按 **读侧 / 写侧 / Bot 与子 agent /
身份与工作区** 四个 Tab 组织，可即时切换：

- **读侧**：读侧总开关、记忆召回（L1 + L2，含**单轮召回条数上限**）、**云端 skill 召回**
  （含**条数上限**与**分数下限**两个数字框 —— 实际注入条数 = 过分数下限后的前 N 条；
  描述完整返回，所以体量 = 条数 × 描述长度，想省就调小条数）、
  System prompt 注入，以及注入下的各段（会话上下文、**Agent 角色 / 规则 prompt** ——
  挂在会话上下文下面，可再选"保留原 persona 行"、长期记忆、知识库）；
  上层关掉时下层在卡片上置灰并说明原因
- **写侧**：对话回流（独立于读侧）、待办写入 task（独立，默认关；另需 User Key）
- **Bot 与子 agent**：ds-bot 总闸 / skill 注入 / 回写、群聊蒸馏（高级参数默认收起）、
  子会话是否**全量继承**读侧（默认关；知识库与 14 个工具在子会话里本就可用）
- **身份与工作区**：默认 MemoryCore 地址、实例 ID、Team / Agent / User / Task ID、
  User Key、知识服务地址改写；以及 **工作区 Agent** —— 按会话工作目录覆盖 Team / Agent
  （总开关默认关；规则为空或未命中时回落默认身份）

长说明统一放在标签**下一行**并允许换行，输入框占满容器；设置面板只出现纵向滚动条，
不再有旧版 `white-space:nowrap` 造成的横向滚动条。

开关的依赖关系（卡片上按同一层级分组、置灰显示"暂不生效"）：

```
读侧总开关 enabled ──┬─ 记忆召回 recallEnabled（L1 上限 recallLimit / L2 上限 l2Limit）
                     ├─ 云端 skill 召回 skillsEnabled（上限 skillRecallLimit 默认 3
                     │                  + 分数下限 skillRecallMinScore 默认 4）
                     ├─ System prompt 注入 injectionEnabled
                     │    ├─ 会话上下文 sessionContextEnabled
                     │    │    └─ 保留原 persona 行 agentPromptKeepBase
                     │    ├─ L3 长期画像 profileMemoryEnabled（只管 L3；L2 已归记忆召回）
                     │    └─ 知识库     knowledgeEnabled
                     └─ 只读工具（无独立开关）

写侧总开关 captureEnabled —— 独立，既不受 enabled 也不受 injectionEnabled 约束

写侧开关 taskWriteEnabled —— 同样独立（默认关，另需 User Key）：管 4 个待办工具
                             （add / list / update / delete）。工具**始终注册**
                             （它是 volatile 字段，改面板不会重新 apply 插件），
                             开关判据在调用时——所以关着时调用会得到明确的"未启用"。

工作区身份覆盖（默认关）
  workspaceAgentsEnabled —— 是否按会话 cwd 匹配规则；关掉 = 回到"一个进程一个身份"
  workspaceAgents        —— 规则表：cwd → { teamId?, agentId? }；空项回落默认，
                            未命中 / 总开关关 → 默认身份。判定只在 config.mjs 的
                            identityForWorkspace() 一处。路径必须是绝对路径；
                            面板按归一后的路径判重（`/repo/a/` 与 `/repo/a` 是同一条）

子 agent 会话（按会话判定，不受上面开关影响；能力面见 lib/subagent.mjs）
  subagentInjectionEnabled —— 子会话是否全量继承读侧（身份 + 记忆）  默认关
                              （知识库与工具在子会话里始终可用）
  subagentCaptureEnabled   —— 子会话是否回流                        默认关
```

三个容易踩的点：

1. **`injectionEnabled` 只管 system prompt 里的那几个注入段**，关掉它**不影响** L1 召回；
2. **回流不依赖读侧**：读侧全关时仍照常把对话写回 MemoryCore（capture-only）；
3. **身份不全是读侧失效的头号原因**（`readEnabled = enabled && 有效身份齐全`）：卡片会在顶部点名缺哪些字段。
   默认身份缺字段时，若某个工作区规则把它补全了，那个工作区的会话仍可用读侧；
   未命中规则的会话照旧停用（写侧不受影响）。

开关即时生效；身份字段与工作区规则变更后，**新会话**立即按新值解析，已有会话的资产缓存
会按 team/agent 变化自动失效重载。留空文本框 = 回落到 env；
「单轮召回条数上限」留空则回落到 env / 默认 5，填 1–20 之外的数字会按区间收敛并在保存结果里说明。

### 方式二：env

```bash
# ── 必填身份 ──
export TDAI_MEMORY_INSTANCE_ID=default      # memory 实例 id（x-tdai-service-id / space_id）
export TDAI_MEMORY_TEAM_ID=team-xxx
export TDAI_MEMORY_AGENT_ID=agt-xxx
export TDAI_MEMORY_USER_ID=usr-xxx
export TDAI_MEMORY_API_KEY=...              # serviceToken（Bearer，仅 env，不进设置面板）

# ── 推荐 ──
export TDAI_MEMORY_USER_KEY=sk-mem-xxx      # meta 面（agent 详情、知识资源）；缺省则这些能力降级

# ── 开关 ──
export TDAI_MEMORY_ENABLED=true             # 读侧总开关：召回 + 注入 + 工具
export TDAI_MEMORY_CAPTURE_ENABLED=true     # 回流（写侧），独立于读侧全部开关
export TDAI_MEMORY_TASK_WRITE_ENABLED=false # 对话内待办写入 task（写侧），独立；另需 USER_KEY
export TDAI_MEMORY_RECALL_ENABLED=true      # 记忆召回（L1 + L2）
export TDAI_MEMORY_INJECTION_ENABLED=true   # system prompt 注入总闸（只管下面那几个段）
export TDAI_MEMORY_SESSION_CONTEXT_ENABLED=true
export TDAI_MEMORY_AGENT_PROMPT_ENABLED=true        # 角色/规则 → <tdai_agent_session_context> 的 [Your Role]/[Your Rules] + persona 槽指引句
export TDAI_MEMORY_AGENT_PROMPT_KEEP_BASE=false     # true = persona 槽先保留 DSH 原 persona 行，再接指引句
export TDAI_MEMORY_PROFILE_MEMORY_ENABLED=true
export TDAI_MEMORY_SKILLS_ENABLED=true      # 云端 skill 按需召回（每轮 <tdai_recalled_skills>）
export TDAI_MEMORY_KNOWLEDGE_ENABLED=false  # 团队知识资源注入，默认关

# ── 子 agent（子会话）──
export TDAI_MEMORY_SUBAGENT_INJECTION_ENABLED=false  # 子会话是否全量继承读侧（默认关；知识库与工具本就可用）
export TDAI_MEMORY_SUBAGENT_CAPTURE_ENABLED=false    # 子会话是否回流（默认关）

# ── ds-bot 会话（识别 bot 私聊 / 群聊 / 群成员隐藏会话）──
# 身份与记忆对 Bot 会话**恒不注入**（角色权威归 ds-bot；本阶段没有每 Bot 一个 agent），
# 所以只有 skill 注入与回写两个子开关。有效值 = 总闸 ∧ 子开关 ∧ 对应全局闸。
export TDAI_MEMORY_DSBOT_AWARENESS_ENABLED=true          # 总闸；关掉 = 回到改动前（唯一回滚开关）
export TDAI_MEMORY_BOT_SKILL_INJECT_ENABLED=true         # Bot 会话注入云端 skill（每轮检索）
export TDAI_MEMORY_BOT_WRITEBACK_ENABLED=false           # Bot 会话回写 L0（按人锚点写回合）；默认关
export TDAI_MEMORY_BOT_CONTEXT_DISTILL_ENABLED=true      # 群聊前文蒸馏（关掉后群聊只写人话）
export TDAI_MEMORY_BOT_CONTEXT_MESSAGES=5                # 群聊窗口条数（0–20；0 = 不蒸）
export TDAI_MEMORY_BOT_CONTEXT_REUSE_MEMORY=false        # 摘要复用本群 MEMORY 条目（默认关，避免归因回环）
export TDAI_MEMORY_BOT_CONTEXT_MODEL=                     # 蒸馏用模型（空 = 主持 Bot 的模型；建议无思考档位的小模型，如 deepseek-official/deepseek-flash）
export TDAI_MEMORY_BOT_CONTEXT_MAX_TOKENS=5000            # 蒸馏输出上限（100–32000；思考 token 也从这里扣）
export TDAI_MEMORY_BOT_CONTEXT_TIMEOUT_MS=15000           # 蒸馏超时（2000–60000；思考型模型 8 秒不够）
export TDAI_MEMORY_DSBOT_LEDGER_PATH=                    # 台账路径；空 = <DSH_HOME>/storages/tdai-memory-plugin/dsbot-state.json

# ── 工作区身份覆盖（默认关；也可只在 Web 面板配置）──
export TDAI_MEMORY_WORKSPACE_AGENTS_ENABLED=false
# 规则表用 JSON 字符串；workspace 必须是绝对路径（服务端会做轻量规范化）
export TDAI_MEMORY_WORKSPACE_AGENTS='[{"workspace":"/mnt/d/repo/a","teamId":"team-a","agentId":"agt-a"}]'

# ── 调参 ──
export TDAI_MEMORY_ENDPOINT=http://127.0.0.1:8420
export TDAI_MEMORY_RECALL_LIMIT=5           # L1 合并 top-K（1–20，面板里也可改）
export TDAI_MEMORY_RECALL_PRINCIPLES_ENABLED=false  # 八条原则段（默认关；开了不占 4000 字符预算）
export TDAI_MEMORY_SKILL_RECALL_LIMIT=3      # 每轮最多注入几条 skill 命中（1–10；面板里也可改）
export TDAI_MEMORY_SKILL_RECALL_MIN_SCORE=4  # 分数下限，低于它不注入；0 = 关掉闸门（面板里也可改）
export TDAI_MEMORY_L2_LIMIT=3               # 本轮注入几条 L2 场景（1–20，面板里也可改）
export TDAI_MEMORY_L2_RANKING=true          # L2 相关性召回总闸；false = 退回 system 段 + ls 原顺序
export TDAI_MEMORY_L2_BLOCK_BUDGET_CHARS=6000  # L2 块总字符预算，0 = 不限；超预算整条跳过
export TDAI_MEMORY_L2_MIN_RATIO=0.1         # 相对分差闸门：低于最高分 ×此值的命中丢弃，0 = 不闸
export TDAI_MEMORY_TIMEOUT_MS=5000          # 单个 HTTP 请求超时
export TDAI_MEMORY_KNOWLEDGE_ENDPOINT=http://127.0.0.1:8424  # 改写知识服务 service_url 的 origin

# ── 主链路保护（别调大到"发消息会一直等"的程度）──
export TDAI_MEMORY_RECALL_TIMEOUT_MS=3000   # L1 检索硬超时：超时即放弃本轮召回
export TDAI_MEMORY_ASSET_LOAD_BUDGET_MS=5000  # 整包资产（meta+L3/L2+knowledge）加载总预算
export TDAI_MEMORY_ASSET_RETRY_COOLDOWN_MS=15000  # 加载失败后的冷却期：期内不重试（0=每次重试）
```

配置优先级：**Web 设置 > env > 内置默认值**。身份不完整时读侧按**每个会话的有效身份**判定
（未命中工作区覆盖的会话停用），写侧不受影响；`TDAI_MEMORY_API_KEY` 只从 env 读取，不写入设置面板。

**哪些键刻意不上面板**：`apiKeyEnv` / `l2Ranking` / `l2BlockBudgetChars` / `l2MinRatio` / `timeoutMs` /
`recallTimeoutMs` / `assetLoadBudgetMs` / `assetRetryCooldownMs` 八个键**故意**不放设置面板（= `lib/settings.mjs` 的
`PATCH_ONLY_KEYS`），只能用 env 配置。**注意 `l2Limit`（本轮注入几条 L2 场景）在面板里**，不在这个清单内。
原因：面板只放日常会调的项，这八个都是部署期 knob；
其中 `apiKeyEnv` 是「环境变量名」而不是凭据本身，放进面板反而会让人把密钥值误填进一个
期望变量名的格子。想改它们请改 env 并重启 profile —— 这是有意设计，不是缺功能。

**三个"主链路保护"参数说明**：读侧对 MemoryCore 的调用全部发生在模型请求**之前**
（`system-prompt/assemble` 注入资产、`agent/pre-step` 召回），网关慢或挂时如果无限等、
或者失败了每一步都重拉一次，用户看到的就是"一开召回，发消息一直阻塞等待"。
因此：资产加载有**总预算**（超预算按失败降级，缺 L2/L3/Skill 也照常回答）、
失败后有**冷却期**（不逐步重试）、召回检索有**硬超时**（超时少一次召回而不是卡住这一轮）。

**`TDAI_MEMORY_KNOWLEDGE_ENDPOINT` 说明**：`/v3/knowledge/list` 返回的 `service_url` 是
**服务端视角**的地址，容器化部署里常见 `http://host.docker.internal:8424/v3`，插件进程跑在
宿主上时不可达（现象：`fetch failed` → `tools/list` 全空 → skill 正文只剩"可用工具：未取到"）。
配置本项后只替换 scheme/host/port，**path 原样保留**；填了非法 URL 会回落原地址，不会把整包
资产加载拖成失败。

## 与 MemoryProxy 的差异（有意为之）

- **无代理层**：不转发 LLM 流量，不做限流/计费/存储抽象——那些是 proxy 基础设施，不属于插件职责
- **无 auth/verify**：数据面接受显式身份，meta 面用 `x-tdai-user-key`，单人场景下 verify 不必要
- **无 ACL 过滤**：meta 资产来自本人 agent 绑定，单用户场景不做 acl/check（proxy 的 fail-closed 设计面向多用户）
- **工具原生注册**：替代 skill-bridge/memory-bridge 的 curl 方案，serviceToken 不进 prompt
- **无 session-init 表单**：默认身份 + 工作区覆盖，跳过逐会话的 team/agent/task 选择流程

## 身份的语义（重要）

**默认身份是进程级的；工作区覆盖可以让不同工作目录的会话使用不同的 Team / Agent。**
默认身份来自 `TDAI_MEMORY_*` 环境变量或 Web 设置面板（面板优先）；每个会话再按自己的
`header.cwd` 命中 `workspaceAgents` 规则，命中时覆盖 team / agent（空项回落默认）。
`session_id` 每次调用时从当前会话取。

这是有意为之：proxy 的"每个会话选 Team/Agent/Task"表单，是它作为**多用户网关**才需要的能力；
本插件是 DSH 进程内的单用户组件，默认身份 + 显式工作区覆盖比每个会话弹表单更轻。
需要更多身份时，加一条工作区规则即可；关掉总开关就回到"一个进程一个身份"。

用 `/tdai-status` 可以确认当前生效的身份、它的来源（env / settings / workspace）、
当前会话的 cwd、命中的规则，以及缺哪些字段。

## 开发

```bash
npm install
npm run build:client   # 修改 client.card.tsx 后重新打 client.js
npm test               # 语法检查 + 纯函数/接线测试（不依赖网络）
npm run check:secrets  # 扫描已跟踪文件里的疑似凭据（也是 npm test 的最后一环）
```

凭据不进仓库 —— 所有密钥都在运行时从环境读（`TDAI_MEMORY_API_KEY` 只从 env 读、不进设置面板）。
`npm test` 最后一环就是密钥扫描，所以"顺手把 token 贴进文档"会让测试直接变红；
确属误报时，把那个字面串连同**理由**加进 `scripts/secret-scan-allowlist.txt`。

测试套件就是发版闸门。动提示词内容前，有两个护栏需要知道：

- `test/prompt-budget.test.mjs` —— 每个注入块的**字节硬上界** + 软基线
  （有意改动后跑 `node test/prompt-budget.test.mjs --save` 重记基线）；
- `test/section-registry.test.mjs` —— 断言插件的 order 分带不与 DSH 保留 order 撞车
  （DSH 的 order 表在这里是**本地抄本**，升级 DSH 后要手工同步）。

## 文档

| 文档 | 语言 | 内容 |
| --- | --- | --- |
| [CHANGELOG.md](CHANGELOG.md) | 中文 | 版本变更；0.6.1 记录知识 skill 的热更新（进程级冻结）与知识工具 allowlist 对齐，0.6.0 记录云端 skill 改按需召回与角色/规则注入模板，0.5.0 记录 DSH 0.1.7-rc.1 迁移，0.4.0 逐条列出修复、根因与覆盖它的测试 |
| [docs/dsh-0.1.7-migration.md](docs/dsh-0.1.7-migration.md) | 中文 | DSH 0.1.7-rc.1 兼容性审计：每项契约的核对方式与现场证据、迁移记录与真机验证结果 |
| [docs/dsh-0.3.0-adaptation.md](docs/dsh-0.3.0-adaptation.md) | 中文 | DSH 0.3.0-rc.2 适配核对：闸门前后、契约面差分、隔离彩排证据与未冒烟项 |
| [docs/prompt-design.zh-CN.md](docs/prompt-design.zh-CN.md) | 中文 | 提示词注入的优化思路、缓存视角下的风险（含"装别的插件会改提示词 → 前缀缓存失效"）与尚未解决的潜在问题 |
| [docs/prompt-injection-redesign.md](docs/prompt-injection-redesign.md) | 中文 | 改造施工图：每一条决策、每一处对 DSH / 插件 / proxy 源码的引用 |
| [docs/proposals/workspace-agent-identity.zh-CN.md](docs/proposals/workspace-agent-identity.zh-CN.md) | 中文 | 多工作区多 Agent：身份解析语义、面板交互方案、横向溢出修复、运行时链路与回滚 |
| [docs/recall-roi.zh-CN.md](docs/recall-roi.zh-CN.md) | 中文 | 召回 ROI 自审计：成本与占比口径、强/弱引用判据与已知盲区、落盘结构与隐私、两条只读路由、常量与未闭合清单 |

## License

MIT
