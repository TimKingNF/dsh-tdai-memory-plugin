# Changelog

本文件记录 dsh-tdai-memory-plugin 的版本变更。格式参考
[Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

> **测试范围声明（0.8.1）**：本版是兼容性声明变更版。DSH **`0.2.2-rc.1`**（npm `latest`，本机当前运行版）
> 与 **`0.2.1-rc.5`** 上均为真机运行：读侧注入（`session_context` / L3 画像 / L2 索引 / knowledge 段）、
> L1 自有+借入召回、云端 skill 召回、14 个 `tdai_*` 工具均实际生效（本轮实测 `tdai_memory_search` 真返回数据）。
> 隔离宿主上 `--dump-config` 为 `EXIT=0`、无 skip / incompatible 告警；`--dump-config-schema` 的诊断
> 与"同一 profile 不装本插件"的基线**完全一致（差集 0）**。设置页保存后热更新、写侧回流、子 agent 抑制
> 三项仍未做真机冒烟，逐项状态见 [docs/dsh-0.2.2-adaptation.md](docs/dsh-0.2.2-adaptation.md) §6。
>
> **测试范围声明（0.8.0）**：ds-bot 适配在 **DeepSeek Harness `0.2.0-rc.2`** +
> **TencentDB-Agent-Memory `v2.0.1`** + **ds-bot 当前 main** 上实测：四态判定、lean 读侧（Bot 会话零身份
> 零记忆、skill 仅命中时注入）、群聊自蒸摘要回写、私聊「人话 + 终稿」回写、台账断点与幂等位均跑通。
> 端到端证据见 [minimal.md §11](docs/proposals/ds-bot-tdai-integration/minimal.md)。
>
> **测试范围声明（0.7.0）**：本版本在 **DeepSeek Harness `0.2.0-rc.2`**（本机当前运行版本）
> 与 **TencentDB-Agent-Memory `v2.0.1`** 上实操验证过：system 段注入、`agent/pre-step` 两段召回
> （L1 + skill）、14 个工具（10 只读 + 4 写侧待办，后者需另开开关与 User Key）、设置面板均已实际使用；
> 0.7.0 新增的 task 写侧另有真连内核的 E2E（`scripts/task-write-e2e.mjs`，跑完自清理）。
> 上一发布版（0.6.1）的验证基线是 DSH `0.2.0-rc.2` + MemoryCore `v2.0.1`；更早的 `0.1.7-rc.1`
> 迁移审计见 [docs/dsh-0.1.7-migration.md](docs/dsh-0.1.7-migration.md)。
> 其它 DSH / MemoryCore 组合未验证，
> 尤其 DSH 的 `SECTION_ORDERS` / `CONTEXT_ORDERS` 两张表、`agent/pre-step`、
> `system-prompt/assemble`、以及设置页的 `Config` + `configForms` 契约变化会影响本插件
> （见 README「兼容性与测试范围」，以及 [docs/dsh-0.1.7-migration.md](docs/dsh-0.1.7-migration.md)）。

---

## [Unreleased]

### 兼容 DSH 0.3.0-rc.2（双线：0.2.1-rc.5 ～ 0.3.x）

- **engines.dsh**：`>=0.2.1-rc.5 <0.3.0-0` → `>=0.2.1-rc.5 <0.4.0-0`。0.3.0-rc.2 下官方闸门
  `evaluatePluginCompatibility` 由返回冲突改为通过；0.2.2-rc.5 仍通过。
- **assemble 会话解析**：DSH 0.3 把 `AssembleContext` 的公开会话字段从 `agent.session` 改为
  `session`（运行时两份都给）。`lib/sections.mjs` 新增并导出 `assembleSession(context)`，优先
  `session`、回落 `agent.session`，`tdai:state` 与 `system-prompt/assemble` 两处改走它。
- **工具 host**：0.3 起 `ToolDefinition` 缺省只允许本地 host，远端/SSH 目标会话调用会
  `HOST_UNSUPPORTED`。14 个 `tdai_*` 工具在 `lib/tools.mjs` 三处注册点都显式声明
  `host: 'independent'`（工具只做本机 HTTP，不随目标机器走；0.2 宿主忽略该字段）。
- **schemastery**：依赖 `^3.18.4` → `^3.20.0`（对齐 0.3 宿主的 3.20.x），并用重水合测试锁住
  `toJSON()` → 宿主 `new z()` 的语义。
- **测试**：新增 `test/dsh-0.3-contract.test.mjs`；`test/sections.test.mjs` 增加 session-only
  `AssembleContext` 用例。隔离 0.3.0-rc.2 宿主实测 `--dump-config` 出现 `tdai-memory` 行、
  `--dump-config-schema` 诊断与无插件基线差集为 0、隔离 web 启动页面 bundle 清单含
  `dsh-tdai-memory-plugin/client.js`。证据与仍未冒烟的项见
  [docs/dsh-0.3.0-adaptation.md](docs/dsh-0.3.0-adaptation.md)。

### 读侧：召回 ROI 面板改为 portal + 不透明表面（与用量面板观感一致）

- **两轮根因**：① 宿主的菜单底色 `--dsw-specific-menu` 是半透明的（浅色 `#fcfdfeb3` /
  深色 `#303136a3`），第一版漏了 `backdrop-filter` 与 `--dsw-elevation-prominent` 的
  0.5px 描边；② 补上之后浅色仍会透字 —— 因为用量面板背后是页面背景，而本面板浮在
  聊天正文上方，30% 的透明把正文透上来；容器内的 `backdrop-filter` 还会被 backdrop
  root 吃掉。
- **解法**：面板 `createPortal` 到 `document.body`（`react-dom` 加入客户端 bundle 的
  外部依赖，与 shell 共用同一实例），定位改成视口内 fixed：宽 `min(420, vw-24)`、左右夹
  12px、上下按可用空间翻边并限高；滚动时跟着重算而不是关闭。
- **表面改为不透明**：`background-color: var(--dsw-alias-bg-layer-1)` 打底 + 叠一层
  `linear-gradient(var(--dsw-specific-menu), …)` 保住宿主色系 —— 浅色≈纯白、深色≈`#2b2c30`，
  背后是什么都透不上来；描边 / 抬升阴影 / 圆角 / 12-18 字号行高与用量面板一致，
  面板里不写死任何颜色。
- 核验：深色真机截图（`docs/recall-roi-panel-dark.png`）；浅色做的是数值核验
  （`bg-layer-1` 在不透明底上合成，结构上不可能透字），未留像素截图。
- 测试：`test/recall-roi-pill.test.mjs` 的皮肤断言改成「必须有不透明底面 + 菜单色调叠层 +
  描边/阴影 + 不出现写死颜色」，并保留翻边断言。

### 读侧：召回 ROI 自审计（每轮图标 + 设置页统计）

- 新增 `lib/recall-roi.mjs`（口径 / 接线 / 两条只读路由）与 `lib/recall-roi-store.mjs`（落盘）。
  两个指标：**召回 token 成本与占比**、**强/弱引用与引用率**；范围是 L2 场景 + 云端 skill
  （2026-12-12 决定：L1 原子记忆不建条目统计，只计成本）。
- 成本口径含**按需拉起的正文**：本轮 `tdai_read_scene` / `tdai_skill_view` 的结果 tokens 也计入
  召回成本与占比 —— 只算注入块会系统性低估（单条 L2 摘要实测最长 8,530 字符，比整块索引还贵）。
- 引用分档：强引用 = 工具调用命中条目 path / name（正文进过上下文）；弱引用 = 回答正文出现该条
  的结构性 clue（场景路径 / skill 名 / 文件路径 / 反引号片段）。抽不出 clue 的条目记「不可判定」，
  不进分母。面板给命中原句片段 —— 这是「点名 / 取正文率」，**不是**语义使用率，盲区写进文档。
- 展示：`conversation.chat.assistant-actions` 插槽注入每轮图标（`order:999` 排到用量之后；
  宿主无「用量之后」插槽，结构变化时退回 copy/branch 之间）；设置页新增「召回 ROI」Tab，
  按工作区×agent 给召回最多 Top-5 / 最少 Bottom-5 L2 与零引用类型清单（≥10 次召回 0 引用 →
  **建议**降权/停注，不自动执行）。
- 落盘：`<DSH_HOME>/storages/tdai-memory-plugin/recall-roi.json`；turns 环 300、items 上限 1500、
  800ms 合并 + tmp/rename 原子写；损坏备份 `.corrupt-<ts>` 后从空表继续（与 ds-bot 台账的
  「损坏即停写」相反，因为审计数据可再生）。只落 id / 类型 / ≤80 字标签 / 计数 / 时间戳。
- 两条只读路由：`/api/tdai-memory/recall-roi/turn`、`/api/tdai-memory/recall-roi/stats`
  （`no-store`；无 `client-connection` 时不注册，采集照常）。
- `lib/recall.mjs`：`budgetedRecalledL1()` 改返回 `{block, kept}`；折叠行摘要的 L1 条数改用
  **真正进块**的条数（预算砍掉的不再算进摘要）；注入后上报审计，`recallRoiEnabled=false` 时不上报。
- 新开关 `recallRoiEnabled`（volatile，默认开，`TDAI_MEMORY_RECALL_ROI_ENABLED`）；关 = 不采集 /
  不落盘 / 不出图标，**召回行为逐字节不变**。
- 测试：新增 `test/recall-roi.test.mjs`（clue 口径 / 强弱势 / 展开成本 / 不可判定 / Top-Bottom /
  零引用样本下限 / 环形上限 / 损坏备份 / 服务层结算）与 `test/recall-roi-route.test.mjs`
  （两条路由 404/no-store、每轮一次上报、只报 L2+skill、开关关闭不上报）；
  `settings-card(-render)` 两处夹具跟着转 `client.recall-roi.tsx`；`recall.test.mjs` 锁摘要按 kept 计数。
- 口径与未闭合清单见 [docs/recall-roi.zh-CN.md](docs/recall-roi.zh-CN.md)。

### 工具输出契约：14 个工具的失败统一抛出，错误与拒绝都带 `next:` 行

- 新增 `TdaiToolError` / `fail()`：失败**抛出**而不是返回说明文本 —— 宿主只把
  throw 标成 `isError:true`（`dsh-tools/lib/pipeline.js:705-731` / `868-880`），
  返回字符串永远是「成功」，模型只能靠措辞分辨。至此外覆 14/14 工具：只读 8、
  写侧 4、知识 2。`（无结果）` 仍是成功（真的查到了空），不跟着抛。
- 写侧：`taskWriteFailure` 改为返回 `{message, nextAction}`；401/403/404/网络四类
  各给一条可执行的 next；开关/身份/User Key/异常四类 wrapper 拒绝也改抛；回调内的
  本地拦截（缺 title、缺 task_id、至少要给 note 或 status、status 枚举、删除失败）
  逐个改抛。
- 只读：`readFailureText` 改为 `{message, nextAction}`；未启用/无身份/`ok:false`/
  内部异常四类改抛。
- `tdai_knowledge_call` 输出改为对象 `{ status: 'ok' | 'empty', content, nextAction? }`，
  `render` 输出「正文 + 末行 `next: …`」；七处失败分支（未启用 / 策略关闭 / 无绑定资源 /
  未绑定 id / 缺 `tool_name` / 服务端 isError / 内部异常）各带一条可执行的 next。
- `tdai_knowledge_tools` 同步：未绑定 id、清单拉取失败也抛。
- 顺手修一个真机试出来的假告警：`annotateEmptyRefs` 靠 `items` 猜形状，`list_pages` 的目录条目
  （ `{id,title,path}`，本就没有 `content`）被当成「引用没取到内容」，末尾多一行
  「40 个引用没取到内容：?、?、…」。现在只认带 `ref` / `content` 键的条目；
  回归在 `test/knowledge-retry.test.mjs` 第 7 段。
- 测试：`knowledge-tools` / `task-write` / `tools-render` 的失败断言改
  `assert.rejects` 或 `failureText()` 并锁 `^next: `；`tools-failure` 的只读 24 格 +
  写侧 12 格改成「必须抛出、分类词不变」；新增用例 12 锁 `status:'empty'` 与
  render 末行；`subagent` 三处、`tools-failure` 一处的返回值形状跟进。
- 顺手修一个「测试本来是绿的但是空的」：`tools-render` 的 fixture 写 `client.searchL1`，
  工具实际调 `attemptSearchL1`；旧 catch 把 TypeError 吞成通用文案，用例 1 拿那段
  文案自己跟自己比。改成抛出后立刻暴露，fixture 已修。
- 机制四条与推广清单（先错误语义、后结构化；写侧优先于只读）见
  [docs/tool-output-contract.md](docs/tool-output-contract.md)。

### 读侧：删除 `tdai:user-l2` system 段（L2 只走动态召回）

- `tdai:user-l2`（order 521）删除：L2 场景索引从 2026-12 起随每轮召回消息注入，该段默认恒空，
  只有 `l2Ranking=false` 的逃生舱才会渲染内容。
- 逃生舱一并删除：`l2Ranking` 配置项（含 `TDAI_MEMORY_L2_RANKING` env 映射、schema 与
  PATCH_ONLY 白名单、`renderUserL2` 渲染函数）全部下线——段没了，“退回 system” 无处可退。
  如需“关掉 L2”，用「记忆召回」总开关。
- order 压实：主段 519（总纲）/ 520（L3）/ 521（knowledge）；`tdai:session-context` 仍在
  10300（system 最后一段）。
- 测试：`load` 段数 5→4、`section-registry` 段表与端到端断言、`sections` / `subagent` /
  `dsbot-readside` 段名列表、`prompt-budget` blocks 表与基线、`settings-card` PATCH_ONLY 白名单。

### 读侧：召回改为每轮一份（turn 级去重）、材料前置、session-context 移到 system 末尾

- **turn 级去重**：同一 turn 的多步（工具续步）只召回一次，会话级 Map 记 `payload.turn`。
  实测"单轮最多 41 份、其中 7 份不同文本"的爆量消失。
  **跨轮替换做不到**：pre-step 拿到的是本步 claimed 的新输入，历史由 `session.deriveMessages()`
  从 surface 派生，dsh-session 没有 remove / replace 单条消息的接口（`SurfaceOp.replace` 只支持
  连续区间压缩）。历史里的旧 notice 插件删不掉，需宿主提供请求期过滤（未闭合项）。
- **query 收紧**：`lastUserText`（倒着找第一条有文本的）→ `recallQueryText`
  （排除 tool / runtime-context / 本插件 notice）。多步之后不再拿工具输出当查询词；
  保留 ds-bot relay（`kind = bot`）与老格式回落，总闸关闭后行为不变。
- **材料前置**：notice 从"真人消息之后"改为"真人消息之前"，阅读顺序变成「材料 → 问题」。
- **session-context 移到最后**：order `520 → 10300`（排在 `deployment:persona-suffix` 之后），
  主段压实为 519–522；`tdai_recalled_L2_scene_index` 的 system 兜底 order 随之 `522 → 521`。
- 测试：`recall` 5f 改写为 turn 级去重（同 turn 不重复 / 换 turn 重新注入）、13 同改；
  5 / 5d 的位置与"无真人消息不召回"断言、`section-registry` 10300 单列例外、`gateway-timeout` 位置同步。

### 读侧：L2 场景归入「记忆召回」开关，面板文案对齐

- **行为**：L2 的开关归属从 `profileMemoryEnabled` 改为 `recallEnabled`。L2 已随每轮召回消息
  注入、与 L1 同一条消息同一个 query，却仍挂在「长期记忆」下 —— 结果是关掉召回开关后 L2 照旧注入。
  现在关「记忆召回」= L1 与 L2 一起停。
- **资产**：`assets` 的 profile 拉取条件改为 `profileMemoryEnabled || recallEnabled`
  （L3 与 L2 同居一次拉取；只开召回、关画像时 L3 白拉一次但不渲染）。
- **面板**：「L1 自动召回」→「记忆召回（L1 + L2）」；「长期记忆（L3 画像 + L2 索引）」→
  「L3 长期画像（常驻）」；「召回原则段（八条）」→「召回记忆使用原则（八条）」；
  `l2Limit` 的置灰改为同时受读侧总开关与召回开关约束。
- **状态行**：`/tdai-status` 的「L1 自动召回」改为「记忆召回（L1 上限 / L2 上限）」。
- **回归**：`test/recall.test.mjs` 新增 (c2)：关掉召回后不注入任何召回块。

### 读侧：L2 场景块改名 `<tdai_recalled_L2_scene_index>`

- 标签由 `<tdai_user_L2_scene_index>` 改为 `<tdai_recalled_L2_scene_index>`：块的内容是**每轮按当前问题
  召回的前 K 条**，与 `<tdai_recalled_L1_memories>` / `<tdai_recalled_skills>` 同族；`tdai_user_` 前缀
  保留给常驻的 L3 画像（`<tdai_user_L3_core_memory>`）。
- 连带同步：总纲里的 L2 行、`tdai_read_scene` / `tdai_scenario_ls` 的工具描述与参数说明（「路径必须来自
  `<tdai_recalled_L2_scene_index>`」）、`lib/text.mjs` 与 `lib/capture.mjs` 的剥离清单、README 双语、
  提示词设计/排版规格文档。
- **兼容**：剥离清单里旧名 `<tdai_user_L2_scene_index>` 与新名**双写一版**（历史会话里的旧块仍会被剥掉，
  不写回 L0）；注入侧只出新名。
- 字节：总纲 2,262 → 2,266 B（+4）；L2 块 353 → 361 B（开闭标签各 +4）；工具 schema 合计
  9,205 → 9,221 B（`tdai_read_scene` +12、`tdai_scenario_ls` +4）。

### 读侧：会话上下文块收窄为只装角色 / 规则（删 `[Task]`、合并开关、下线 `taskId`）

**动机**：块里原本装三样东西（`[Agent]` 身份小块、`[Your Role]` / `[Your Rules]`、`[Task]`），
三者生命周期不同，逼出了两个并列开关（`sessionContextEnabled` / `agentPromptEnabled`）——
面板上看起来像重复项。而 `[Task]` 与 `taskId` 在实际使用中没有承载任何判断（本机所有会话都未配置）。

**改动**

- `<tdai_agent_session_context>` 只装 `[Your Role]` / `[Your Rules]`；`[Agent]`（2026-12-09 早些时候）
  与 `[Task]`（本次）都已删除。
- 删除 `agentPromptEnabled`：块与角色 / 规则同生共死，开 = 块 + 两段 + persona 指引句，
  关 = 三者一起消失。
- 删除 `taskId` 配置项与 `TDAI_MEMORY_TASK_ID` env 映射；资产层不再拉 task 详情，
  L1 检索与工具调用不再携带 `taskId`（`baseIdentity` 去 `task_id`）。
- 文案同步：persona 指引句改为 "Your role and rules are defined in..."（去掉 identity）；
  总纲身份行改为「你的角色与规则（[Your Role] / [Your Rules]）。」（去掉「及当前任务 [Task]」）；
  面板项改名「会话上下文（角色 / 规则）」。
- 测试：`sections` / `smoke` / `prompt-budget`（总纲 2,314 → 2,262 B）/ `assets-budget` /
  `settings-card-render` / `section-registry` / `workspace-agents` 同步。

**兼容性**：旧配置里残留的 `agentPromptEnabled` / `taskId` 会被忽略（schemastery 的 object 保留未知键，
但没有读者）。若旧配置把 `agentPromptEnabled` 设为 false，升级后该块会重新出现 —— 这是本次语义
（块不再有"只留 task"这一态）。

**未验证**：删除 `taskId` 对 L1 检索范围的影响未实测（服务端是否用 `task_id` 做过滤没有契约证据）；
本机历史实测 `task_id` 全为空串（`lib/text.mjs:159`），预期无差异。

### 读侧：L2 场景改成按相关性召回（BM25，客户端实现）

**动机（取证）**：`/v3/scenario/ls` 返回全量条目，但**不排序**（MemoryCore
`src/gateway/v2-router.ts` 的 `handleScenarioLs` 直接返回 `backend.listObjects()` 的顺序）。
所以旧行为「取前 3 条」本质是存储列举顺序的前 3 个，既不是最近更新、也不是最相关。

**改动**

- 新增 `lib/bm25.mjs`（~110 行，纯函数、零依赖）：中文二元组 + 英文小写词分词、倒排索引、
  `k1=1.2 / b=0.75`。不使用 jieba（本插件只依赖 schemastery）。
- 新增 `lib/l2-recall.mjs`：`rankL2Entries(entries, query, { limit, minRatio, budgetChars })`。
  文档 = `path 词 ×3` + **完整 summary**；只收 `score ≥ 最高分 × l2MinRatio`（默认 0.1）；
  **零分条目不拿来凑数**，零命中时退化为原顺序前 K（保底，避免模型以为没有 L2）。
- **注入通道迁移**：`<tdai_recalled_L2_scene_index>` 从 system section（order 522）搬到
  每轮召回消息（与 L1 同一条、排在 L1 之前）。两条硬理由：
  1. `systemPrompt.assemble()` 在 `preStep()` 开头跑，而本轮 user 消息在 `step()` 里才
     `session.append("user/message")`（`dsh-agent-loop/lib/index.js:692` 早于 `:875`）——
     section 里**拿不到本轮问题**，只能拿上一轮；
  2. 每轮变化的 system 段会打掉整段前缀缓存（本插件自己立过的规则，见 `lib/assets.mjs` 顶部）。
- **摘要不再截 200 字符**：打分用全文、渲染也原文。成本改由 **`l2BlockBudgetChars`**
  （默认 6,000 **字符**）在选条阶段整条控制：装不下就整条跳过（绝不切半句），
  **第一名无条件保留**。典型 3 条中/小块约 1–3 千字符（≈ 0.8–2.3K tokens）；
  最坏情形（第一名就是现状那条 8,530 字符的大块）约 8.5 千字符 ≈ 6K tokens/轮。
  换算留在这里是为了让“要不要动那个大块”有数字可看：**预算只管不失控，降成本靠压缩 summary**。
- 候选上限 200（`L2_CANDIDATE_LIMIT`；`maxScenes` 默认 100 留一倍余量）：在拉取阶段就切到 K
  会提前丢掉最相关的块。⚠️ 它是**防御上限、不是全量**：场景数超过 200 时，超出部分按
  `/v3/scenario/ls` 存储顺序被截掉且不参与排序，这种情况会打一行日志（不静默失准）。`l2Limit` 只在注入时生效，且**上了设置页**（1–20，默认 3）。
- **参数不是拍脑袋定的**：4 类真实风格文档（**摘要字符数实测 88 / 570 / 3,319 / 186**）× 5 组
  中文查询的离线实测——全量 `b=0.75` 与 `b=0.9` 排序**逐条一致**（不做调参），而「段级 max-pooling」
  5 问错 2 问（3/5，短段落靠高 idf 抢分），所以**不做段落切分**。
  两项都可复现：`node test/eval/bm25-params.mjs`（手工跑，断言写在里面）；
  顶端那五问已固化为 `test/l2-recall.test.mjs` 的长度偏置回归（5/5 Top-1）+ b 不变量断言。
- **逃生舱**：`l2Ranking`（仅部署期，默认 `true`）。置 `false` 时回到改造前形态——
  system section（order 522）+ `/v3/scenario/ls` 原顺序取前 K，唯一差异是摘要不截断。
- 另两个部署期旋钮：`l2BlockBudgetChars`（0 = 不限）、`l2MinRatio`（0 = 不闸）。
- 观测：只在退化/截断时打一行 `[l2] …` 日志；召回消息的 `summary` 头会带「L2 场景索引 N 条」。
- 总纲里 L2 那一行同步改写（「本轮按当前问题选出的最相关 K 条，不是全量；摘要为完整内容」），
  全开字节数 **2,134 → 2,314 B**（上界 2,400 B 仍成立）。

**代价与边界**（实测，非估值）：BM25 在 200 条 × 1,140 字符摘要上的开销是**冷启动 26 ms**
（首次建索引）、**热路径 0.17 ms**（缓存命中，资产数组不变）、**换资产重建 16 ms**；纯 CPU，无额外 HTTP。
每轮注入块从 ~700 B 涨到**约 1–3 千字符**（≈ 0.7–2K tokens），大块在场时最高约 8.5 千字符（≈ 6K tokens）；
块预算按**字符**计（中文 1 字符 ≈ 3 字节），量的是实际渲染后的块长度，不是逐条估算。
零额外往返：候选来自会话资产缓存（同一轮的 assemble 已 `ensure`）。

### 读侧：召回块来源标记 + 可选八条原则段（A/B 评测未完成）

- `<tdai_recalled_l1_memories>` 每行带 `[src=xxxx·n=N]`，块头多一行「N 组内容相同」统计；多个 agent 命中
  同一 `id` 时按 `id` 合并（同一条记忆不再渲染两遍）。
  `src=` 是**内容指纹**，不是来源 ID —— `/v3/atomic/search` 不返回来源字段（2026-12-06 本机实测），
  所以这一项做的是「同文分组」，不是「按来源去重」。
- 新增 `<tdai_recall_usage_principles>` 八条原则段，`recallPrinciplesEnabled` **默认 false**；打开后插在
  召回块之前、不占 4000 字符预算（两臂记忆内容逐字节相同，便于单变量 A/B）。
- 代价实测：8 条查询 × `limit=20` 下，4000 字符预算内 112 条 → 106 条（少 6 条）；单条块固定开销 +77 字符。
- **已移除：同源软上限 `recallPerSourceMax`（C3）。** 2026-12-06 全量取证后删除：L1 全集枚举 **1133 条**，
  同文组规模分布 `{1:1131, 2:1}`、规模 ≥3 的组 **0 个**；28 查询 × `limit=20` 的单查询口径（C3 真实生效场景）同样 0。
  触发条件是「≥3 条同文、不同 id」，在本机从未成立；且它是「降权不删除」——即使触发也只重排、交给
  `recallLimit` / 预算去裁。故整项删除（`capPerSource`、面板项、env、schema 与夹具）。由它自己引入的
  “同源软上限”这个名称本身就是误设：来源维度做不到（端点不返回来源字段），它数的是内容指纹。
  内容分组与 `src=` 渲染不变，仍由 20c / 21) / 22b) 钉住。
- 回流链路：写侧按 `tdai_*` 前缀再兜一层剥离，并去掉「剥完为空就回落原文」的兜底（注入块不得写回 L0）。
- **评测未完成**：A/B 预注册已就绪（[docs/recall-migration-eval.md](docs/recall-migration-eval.md)），但本机
  没有可用模型路由的凭据，**0 次模型调用**，两个判据的 A/B 计数均未取得。因此本条**不宣称「已验证有效」**，
  原则段保持默认关。验收报告：
  [docs/recall-migration/recall-sourceid-acceptance.zh-CN.md](docs/recall-migration/recall-sourceid-acceptance.zh-CN.md)。

## [0.9.0] - 2026-12-09

### 提示词排版对齐 + 单一 tdai agent（**breaking**）

按 [docs/prompt-layout-alignment.zh-CN.md](docs/prompt-layout-alignment.zh-CN.md) §6 施工单落地：开篇总纲（无标签，order 519）
取代旧的 `<context_map>` / `<memory-tools-guide>`，身份块与 L3/L2 拆成独立块，读写都只面向
`identityForWorkspace()` 解析出的**一个** tdai agent。**四条 breaking**：

- **标签名全换**：`<session_context>` → `<tdai_agent_session_context>`（Agent 身份小块删除，
  `[Role]` / `[Rules]` → `[Your Role]` / `[Your Rules]`）；`<tdai_profile_memory>` 拆成
  `<tdai_user_L3_core_memory>` + `<tdai_recalled_L2_scene_index>`（不再有 `<profile owner=…>` 分组）；
  `<knowledge_tools>` → `<tdai_knowledge_tools>`；`<tdai_recalled_l1_memories>` → `<tdai_recalled_L1_memories>`。
  system 段表变为 **519–523 连号五段**（preamble / session-context / user-l3 / user-l2 / knowledge-tools）。
- **`profiles` 结构去掉 `ctx`**：`[{ ctx, l3, l2Entries }]` → `[{ l3, l2Entries }]`（单 agent 后归属没有第二方）。
- **L1 行格式变化**：去掉 `[self]` / `[from …]` 来源标记，只留 `[type] [score=…] [src=…·n=…]`；
  `src=` / `n=` 仍是内容指纹语义（同指纹 ≠ 同源，块头统计行不变）。
- **借入（borrowed）能力下线**：不再解析 `agent-fixed-asset` 里 `chat_memory` 类型的借入绑定
  （不再支持跨 agent 借入画像与召回）、不再并发召回多个 ctx；**知识资产绑定（`llm_wiki` /
  `code_graph`）仍照常解析**，知识路由与知识工具不受影响。有借入配置的环境会少掉那部分
  L3/L2 与 L1 命中。回滚说明见该文档 §7。

兼容与回流：`lib/text.mjs` / `lib/capture.mjs` 的剥离名单**新旧标签双写**（历史会话里的旧块仍会被剥掉）；
`lib/tools.mjs` 的 `tdai_read_scene` / `tdai_scenario_ls` 描述改为指向 `<tdai_recalled_L2_scene_index>`
（工具 schema 字节数变化已随基线重生成）。设置面板与 README 的标签表同步换名，借入措辞删除。

## [0.8.1] - 2026-11-07

### 兼容性声明：补 `engines.dsh`、抬 `engines.node`（不改行为）

`package.json` 之前既没有 `engines.dsh`，也没有任何 `@deepseek-ai/dsh*` 的 `peerDependencies`。
DSH 0.2.1-rc.1 起「第三方插件版本兼容性优先按 `engines.dsh` 判断」，两份声明都没有时
`evaluatePluginCompatibility()` 返回空对象 = **PASS，但那是没判**：装到任何版本都报通过，
真改坏契约时宿主也不会拦，只会表现为读侧不注入 / 设置页不可用的无声失效。

本版只改清单，让闸门真正生效：

```json
"engines": { "node": ">=24.9.0", "dsh": ">=0.2.1-rc.5 <0.3.0-0" }
```

- 上界写 `<0.3.0-0`：`<0.3.0` 会把 `0.3.0-rc.1` 放进来，负对照必须被 REJECT。
- 下界取 `0.2.1-rc.5`（本机真机跑过的那一档）；`0.2.0-rc.2` 不再是声明范围，实测被拒。
- `engines.node` 从 `>=22` 抬到 `>=24.9.0`，与 DSH `0.2.2` 的硬门槛一致。

闸门实测（官方 `evaluatePluginCompatibility()`，宿主安装树）：

| 运行时 | 结果 |
| --- | --- |
| `0.2.1-rc.4` | REJECT |
| `0.2.1-rc.5`、`0.2.2-alpha.3`、`0.2.2-rc.1`、`0.2.3` | PASS |
| `0.2.0-rc.2`、`0.3.0-rc.1` | REJECT（后者是负对照，用来证明上界没写错） |

契约面逐项核对与隔离彩排记录见 [docs/dsh-0.2.2-adaptation.md](docs/dsh-0.2.2-adaptation.md)。

### 修复：审查发现的 4 处静默缺陷（资产缓存 / 面板判重 / 保存锁 / 裸会话身份）

合入前审查（2026-11-04）复现并修掉的一批"不报错但行为不对"的问题：

1. **晚到的资产加载失败会踢掉已成功的新资产**（`lib/assets.mjs`）。`ensure()` 的失败
   回调无条件 `cache.delete(sessionId)`。同一个会话可能并发存在两次加载（预热用旧身份在飞、
   assemble 换成工作区身份后成功；或 `/tdai-sync` / 知识工具 refresh 顶掉旧的），旧请求
   晚到失败时会把**成功的那份**删掉，还给会话盖一个 15s 冷却 → `session_context` /
   L2L3 / 知识注入全部静默变空，日志只有一句 `asset load failed`。
   改法：只有"自己还是当前缓存条目"（`this.cache.get(id) === entry`）时才作废并记失败；
   日志里的"冷却"提示也跟着只在真进冷却时打印。
2. **面板判重与运行期归一不是同一套口径**（`client.card.tsx` ↔ `config.mjs`）。
   运行期按 `path.resolve` + 去尾分隔符 + win32 小写归一，且同路径**后者覆盖前者**；
   面板只比原始 trim 字符串，于是 `/repo/a/` 与 `/repo/a` 都能保存 —— 面板显示两条规则、
   运行期只有后来那条生效，第一行配置静默失效。
   改法：新增 `workspacePathKey()`（浏览器安全的同口径归一），`addWorkspaceRow` 与
   `sanitizeWorkspaceAgents` 都用它判重，错误信息点名"哪两个路径是同一个目录"。
   顺带补上**绝对路径校验**：相对路径会被运行期按插件进程 cwd 解析，规则永远不命中。
3. **保存期间切 Tab 会摘掉保存锁、并吞掉新编辑**（`client.card.tsx`）。旧写法
   `saving = note === '保存中…'`，而切 Tab 会 `setNote('')` → 输入框与保存按钮重新可编辑；
   保存成功后又整体 `setTouched(new Set())`，于是保存窗口内的编辑既不提交、也不再算未保存。
   改法：`saving` 用独立 state；成功后只清**本次真正提交**的键；`mutate` 返回 `false`
   （宿主拒绝写入）时不再当成功；调用放进微任务，避免同步抛错把面板锁死。
4. **裸会话拿不到身份**（`index.mjs`）。`lib/tools.mjs` 的 `sessionIdOf()` 一直支持
   `id ?? sessionId` 两种形状，但新的 `identityFor()` 只认 `session.id` —— 只有
   `sessionId` 的会话（老宿主 / 内部调用）会报"未取到当前会话身份"。同口径修掉，
   `sessionWithHeader()` 也一并支持，store 补到 cwd 后仍能命中工作区规则。

面板显示口径同时收紧：开关一律走 `boolOn()`（schema 是
`z.union([z.boolean(), z.string()])`，env 传的是字符串），修掉 `workspaceAgentsEnabled:
"true"` 被显示成"关"、`enabled: "false"` 被显示成"开"的问题；`useWorkspaces` 改为无条件调用
（条件调用会在 props 有无变化时改变 hook 数量，整页抛错）。

测试：`assets-budget` 增「晚到失败不踢新资产」；`load` 增裸会话 / store 补 cwd 的身份解析；
`settings-card` 增判重键与运行期归一逐条对齐、等价路径拦截、绝对路径校验、`boolOn`，
并把 client.js 新鲜度从"grep 文案"升级为与重新构建的产物**逐字节**比对
（逻辑改动不涉文案时旧口径漏得掉）；`settings-card-render` 增 env 字符串开关的显示断言。

### 新增：按工作区覆盖 Team / Agent（多工作区多 agent）

同一个 DSH 进程打开多个工作区时，原来只能共用一组 `team / agent`。新增工作区身份覆盖：

- `workspaceAgentsEnabled`（默认**关**，升级后行为不变）+ `workspaceAgents` 规则表：
  `工作目录（session.header.cwd）→ { teamId?, agentId? }`。
- 命中规则 → 用规则里的 team/agent 覆盖默认身份（空项回落默认）；未命中 / 总开关关 /
  规则两栏都空 → 默认身份。默认身份缺字段但规则补全了 → 该会话读侧仍可用。
- 判定只在 `config.mjs` 的 `identityForWorkspace()` 一处；会话级有效配置通过
  `runtime.configFor(session)` / `identityFor(session)` / `readEnabledFor(session)` 下发。
- `SessionAssets` 的缓存 key 带 `teamId|agentId`：同一会话切换有效身份时旧画像作废重载，
  不会把 A 的 L3/L2 当成 B 的资产。
- `/tdai-status` 增加身份来源 `workspace`、当前 cwd、命中的规则、规则总数。
- 面板新增「身份与工作区」Tab 的「工作区 Agent」：总开关、规则卡（Team / Agent 留空回落）、
  已登记工作区下拉（`useWorkspaces` 标准 props；缺失时手填绝对路径）、重复/空行拦截。
- env：`TDAI_MEMORY_WORKSPACE_AGENTS_ENABLED`、`TDAI_MEMORY_WORKSPACE_AGENTS`
  （JSON 字符串）。设计与回滚见
  [docs/proposals/workspace-agent-identity.zh-CN.md](docs/proposals/workspace-agent-identity.zh-CN.md)。

### 改版：设置卡片改为 4 个 Tab + 可折叠分组，修横向滚动条

- 顶层拆成「读侧 / 写侧 / Bot 与子 agent / 身份与工作区」四个 Tab；
- 每个 Tab 内用原生 `<details>` 折叠分组，群聊蒸馏等高级参数默认收起；
- 开关 / 数字项改为「标签一行、hint 下一行」，长说明 `overflow-wrap:anywhere`；
  输入框 `width:100%; min-width:0; box-sizing:border-box`，根容器与 flex/grid 容器补
  `min-width:0` —— 修掉旧版 `white-space:nowrap` 导致的设置面板横向滚动条；
- 顶部增加状态行：读侧 / 写侧 / 工作区覆盖状态 + 默认身份缺项点名；
- 读侧身份告警改为说明「工作区覆盖补全字段时该工作区仍可用」。

### 测试

- 新增 `test/workspace-agents.test.mjs`：路径归一、规则归一（数组 / JSON / 空串 / 坏条目 /
  同路径后者覆盖）、总开关关闭、全量与部分覆盖、未命中回落、补全身份、user/service/task 不被覆盖。
- `test/assets-budget.test.mjs` 增加「同一会话切换有效身份必须重载资产」。
- `test/settings-card.test.mjs` / `test/settings-card-render.test.mjs` 按新 Tab / 工作区 UI 重写，
  并断言横向溢出修复（`min-width:0` / `overflow-wrap:anywhere` / 长 hint 不再 `nowrap`）。

---

### 修复：L0 不再写入工具调用与工具结果

#### 为什么

L0 是 L1/L2/L3 后台抽取的唯一输入。旧实现沿用上游 `toMemoryMessages()` 的做法，
把每次工具调用折叠成 `[tool_call] name(args)`、结果折叠成 `[tool_result:name] …`
一并写进 L0。实测代价（本机 2026-10-24）：

- 当日 331 条 L0 里 assistant 占 313 条（94.6%），user 只有 18 条；
- assistant 正文合计 210,570 字符，其中同一条 `bash` 命令重复出现 19 次、另一条 17 次；
- L1 据此抽出的 135 条记忆清一色是 `work_fact` / `work_method` / `work_task` /
  `work_artifact`，一条 `persona` / `instruction` / `episodic` 都没有。

工具调用是执行过程，不是「人说了什么」，对长期画像没有信息量，还会持续稀释真人发言的占比。
它同时是 L2 场景块膨胀的主要原料——`技术开发-记忆插件项目` 已被撑到 233,046 字节
（占 L2 总量 35.4%），个人生活类九块合计被挤到 35% 以下。

#### 改了什么

- `lib/normalize.mjs` 的 `toL0Records()`：跳过 `role === 'tool_call'` 与 `'tool_result'` 的条目。
  纯工具调用的 record 产不出内容，由末尾的 `filter` 整条丢弃，不留空壳；同一 `recordKey`
  里 text 与工具混排时只保留 text，顺序不变。
- 删掉随之失效的 `TOOL_TEXT_MAX` 常量与 `collapse()` 折叠函数。
- skill 端点不受影响：`toSkillMessages()` 仍保留 5-role 与 `tool_call_id` 配对锚点
  （core 侧归档要求工具成对）。

#### 验证

`test/capture-normalize.test.mjs` 新增三组断言：工具不得折进 L0、纯工具 record 整条消失、
同 recordKey 混排只留 text；原「工具折叠成标记」断言改为反向断言（不得出现 `[tool_call]`、
不得夹带工具参数）。`npm test` 全绿。

## [0.8.0] - 2026-10-23

### 修复：读侧工具失败不再伪装成「（无结果）」（候选 1，P0）

#### 为什么

读侧工具此前有两个叠加的吞口，模型看到的失败全变成"记忆里没有"：

1. `client.mjs` 的 `safe()` 把 4xx / 超时 / 网络错误的原因吞进日志，回落 `{}` / `[]` / `null`；
2. `lib/tools.mjs` 把 `null` / `[]` / `{}` 一律说成「（无结果）」。

于是网关 403、请求超时、反代 200 错误页三种情况下，模型都对用户说"我不记得"。
0.6.1 已经在知识链路上修过同类事故（把 4xx 说成"不可达"→ 模型连试 4 种参数后
自己拼文档，见 [0.6.1] 一节）；本版把这套 `{ok, data|error}` 范式推广到普通读侧工具。

#### 设计

- `client.mjs` 新增私有 `#exchange()`：**一次请求 + 失败归一化，不重试、不抛**。
  产物 `{kind, brief, log, retryable, raw}`：`kind ∈ timeout | aborted | network |
  protocol | http | business`。`brief` 是白名单拼装（status / 业务 code / 服务端
  message / `cause.code`），**不含 base URL、路径、请求头、密钥**。
- 三条外层各自保留原有职责：`post()` 抛错（写侧 `taskWriteFailure` 的 message 格式
  逐字未变）、`safe()` 记日志回落（16 个调用点与注入链路零改动）、`#postTo()`
  保留 1 次重试；两套链路从此共用同一脱敏口径。
- 只读工具走新增的严格通道 `attemptXxx()`（`{ok, data|error}`，不抛），旧方法
  （`searchL1` 等）保留原返回形状，内部改成「严格通道 + fallback」两行。
- `protocol` 是**第四种失败形态**：旧代码 `resp.json().catch(() => ({}))` 把
  HTTP 200 + HTML/空 body 洗成 `{}` 当成"成功但无数据"，现在归为
  `响应无法解析（HTTP 200，不是 JSON）`。
- 工具层失败文案写明「这次没有取到结果，不等于记忆里没有相关内容」，堵住
  "失败 = 没有"的误读；合法空结果（200 + 空集合）仍严格回「（无结果）」。
- 写侧：`taskWriteFailure` 与四个写工具不动（它们本来就走 `post()` 直抛）。

#### 实现

| 文件 | 改动 |
| --- | --- |
| `client.mjs` | 新增 `#exchange` / `#request` / `#attemptCall` 与 8 个 `attemptXxx`；`#postTo` 改走同一底层；`post()` / `safe()` 对外行为逐字不变 |
| `lib/tools.mjs` | 8 个只读工具改走 `attemptXxx`；新增 `readFailureText`；`protocol` 失败不再塌成空结果 |
| `test/tools-failure.test.mjs` | 新增 14 组用例：4xx / 5xx / 超时 / 取消 / 网络（`ECONNREFUSED`）/ 协议错误 / 合法空结果 / 业务码 / `null` 双语义 / 注入链路 fail-open / 写侧错误格式 / 10 只读工具行为级完备性 / 4 写侧不假成功 / 脱敏（host+port 显式断言） |

### 测试：工具 schema 体积纳入 prompt 预算（候选 2）

- 新增口径（与本文档旧数不同源，旧数作废）：逐项
  `Buffer.byteLength(JSON.stringify({name, description, parameters}), 'utf8')`，
  合计 = 逐项之和，**不含** output schema。实证 14 个工具合计 **9165 B**
  （其中 name+description 5478 B；最大 `tdai_task_add` 1225 B）。
- `test/prompt-budget.test.mjs` 两道闸：逐项等值 `prompt-budget.baseline.json`
  的 `toolSchema` 段（由 `--save` 现场生成，不手填）+ 合计 ≤ 10000 B 政策上界
  （9165 × 1.09 取整）；baseline 自洽断言「逐项之和 === 合计」；另做变异验证
  （给任一 description 加 200 B，判定函数必须抛）。
- 订正过期数字：`CHANGELOG.md`（旧称"10 个 ≈6446 字节未覆盖"）与
  `docs/prompt-design.zh-CN.md` 的已知缺口表 d 行；README 补「六个键为何刻意
  不上面板」的说明。

### 新增：ds-bot 会话识别 —— lean 读侧 + 按人锚点写回合

方案：[docs/proposals/ds-bot-tdai-integration/minimal.md](docs/proposals/ds-bot-tdai-integration/minimal.md)
（人读稿权威）与 [minimal.agents.md](docs/proposals/ds-bot-tdai-integration/minimal.agents.md)（执行层）；
时序证据 [timing-probe.md](docs/proposals/ds-bot-tdai-integration/timing-probe.md)。

#### 为什么

ds-bot 把「Bot 私聊」「群聊房间」「群成员隐藏会话」都实现成普通 DSH 会话，插件从
`session.header` 看不出区别。实测两个代价：Bot 会话白背 7,339 字符 `<session_context>`
与 3,158 字符 `<tdai_profile_memory>`；群聊 129/129 个 completed 轮收尾步没有任何文本
（每轮都是一次 `group_relay`），按普通会话回流会把 74% 的 relay 字符当成真人记忆写进 L0。

#### 改了什么

- **读侧按会话分面**（`lib/dsbot.mjs` 的 `sessionPolicy()`）：Bot / 房间 / 群成员隐藏会话
  `identity=false`、`memory=false`、`skills` 受 `botSkillInjectEnabled` 约束、`knowledge=true`。
  普通会话与子会话的四个能力面逐项不变（`subagentReadPolicy()` 保持原样，`sessionPolicy()`
  返回它的超集）。
- **写侧按人锚点写回合**（`lib/capture.mjs`）：私聊一轮写「人话 + 最高 step 终稿」；群聊每条
  人消息写「自蒸前文摘要（assistant）+ 人话（user）」；relay、注入块、工具调用、纯 Bot 互投轮
  一条不写；群成员隐藏会话永不写；失败轮只写人话。
- **写入时机是 `agent/turn-stopping`**（不是消息到达）：真人消息实测 22/22 不带 `data.turn`，
  只能按 `currentTurn` 归属。
- **群聊锚点两阶段**：13 条锚点里 3 条晚 22–23 秒才进 room log，所以定位失败挂 pending，
  下一次轮末重试；超限（3 次 / 10 分钟）只写人话 + `anchor-timeout` skip，并把断点推到日志末尾。
- **蒸馏调用**（`lib/dsbot-context.mjs`）：主持 Bot 的模型（`rooms[*].admin` → `bots[admin].model`），超时与输出上限都可配
  （`botContextTimeoutMs` 默认 15,000、`botContextMaxTokens` 默认 5,000），摘要 3–5 条 bullet +
  `结论：`，整条 ≤1,200 字符。失败（超时/报错/
  空输出/无模型）一律只写人话，**不写任何兜底原文**。
- **台账**（`lib/dsbot-ledger.mjs`）：`<DSH_HOME>/storages/tdai-memory-plugin/dsbot-state.json`，
  原子写；索引快照、群聊断点与 pending、私聊幂等位、阶段机（`summary/human`）都在这一个文件。
  JSON 解析失败 / `version≠1` / 不可写 → **停写 + 告警**（不推断成"没有台账"）；路径指向
  `<DSH_HOME>/bot` 之下 → 拒绝并回退默认。`state.json` 读不到时用台账里的旧索引继续 lean，
  但写侧停写。
- **配置与面板**：10 个新键（`dsbotAwarenessEnabled` 总闸 / `botSkillInjectEnabled` /
  `botWritebackEnabled`（默认关）/ `botContextDistillEnabled` / `botContextMessages` /
  `botContextReuseMemory` / `botContextModel`（蒸馏模型覆盖，空 = 主持 Bot 的模型）/
  `botContextMaxTokens`（蒸馏输出上限，默认 5,000）/ `dsbotLedgerPath`），设置页新增「Bot 会话 · ds-bot」一组，
  用 `dimmedBy` 表达串联；`cordis.patch.yml` 同步 8 行 env 透传。/tdai-status 新增一行
  `dsbot=<bot|room|room-member|ordinary> skill=<on|off> write=<on|off> bot=<id|-> room=<id|-> ledger=<path>`，
  其中 skill / write 打的是**有效值**。

#### 刻意没做

- 身份与记忆**不给开关**（恒关）：角色权威归 ds-bot；本阶段没有「每 Bot 一个 tdai agent」，
  打开等于所有 Bot 共用一份人物画像。
- 不做历史会话全量回流、不写群聊 Bot 终稿原文、不做空闲补写、不按 cwd 推断 Bot 会话
  （实测 `ARK-Alpha` 的会话落在 `--mnt-d-workspace--`，按 cwd 会反向错判）。

#### 上线后现场修的两处

- **旁路蒸馏调用被 ds-bot 接管**：ds-bot 自己注册了 `llm/stream` 监听器，只要 `sessionId` 命中一个
  房间且没带 `purpose`，就把调用当成群聊 relay 轮，直接合成一个空的 `finish(stop)`——请求根本到不了
  模型。台账只能看到 `chunks={finish:1}`、L0 里只有 user 没有摘要。修法：蒸馏的 `sessionId` 改用按房间
  派生的合成 id `tdai-distill:<roomId>`（`roomOf()` 是精确键查表，查不到就放行），并补 `botContextTimeoutMs`
  ——思考型模型在 5,000 输出预算下 8 秒不够。
- **终稿里的 `dsh-ui` 卡片污染 L0**：Bot 回复可能内嵌 `\`\`\`dsh-ui {...}` 的 UI spec。原样写进 L0 会吃掉
  `RECORD_MAX_CHARS`（8,000）预算，并让 L1 把 `"type":"table"` 这类键名当对话内容。新增 `stripUiFences()`
  把整块换成一行 `[结构化卡片]`，未闭合的尾巴也剥，正文不动。

#### 测试

新增 4 个测试文件、约 150 条断言：`test/dsbot.test.mjs`（四态 / lean 策略 / 写侧许可矩阵 /
锚点定位 / 台账损坏语义 / stale 索引）、`test/dsbot-capture.test.mjs`（DM 正常轮与 relay 轮、
收尾步无 text、群聊即命中 / 晚一轮 / 永不命中、崩溃恢复、重复投递、多锚点、环覆盖、
蒸馏失败、回写开关三重 AND、失败轮只写人话、群成员会话不写、signal 停写）、
`test/dsbot-context.test.mjs`（蒸馏六条失败路径 + prompt 与上限）、
`test/dsbot-readside.test.mjs`（Bot 零身份零记忆、knowledge 面、skill 开关与 query 分流、
普通会话逐字节不变）。`npm test` 全绿（含 prompt budget golden）。

---

## [0.7.0] - 2026-10-15

### 新增：对话里说"记一下" → 待办直接写进 TDAI task（`taskWriteEnabled`，默认关）

#### 为什么

待办此前只活在三种地方，都不是长期档案：DSH 原生 `todo_write`（会话一关就没）、
团队任务板（随团队生命周期）、本地待办 md（**很容易跟踪丢失**）。目标载体是 MemoryCore
的 task —— 服务端持久、MemoryPanel 可见、其他 agent 可见、且带 `task_id` 归属。

#### 设计（**工具是手、模型是脑、skill 是口径**，不是三选一）

- 判定留给**模型**：待办判定是语义问题（"下周三前交报告" vs "最近在琢磨换电脑"），
  正则做不到；再起一路 LLM 抽取则是每轮重复付费。
- **插件出工具**：只有插件进程拿得到 `x-tdai-user-key`，凭据不进模型可见的 prompt。
- **口径写进工具 description**（工具 schema 本来每轮都在上下文里，不额外占注入预算），
  详细 SOP 留给云端 skill。
- 被否掉的：插件正则拦截自动写（无判定力）、每轮旁路 LLM 抽取（成本）、
  上游 `mem:create-task` 命令族（DSH 直连内核，不经过 MemoryProxy 的 LLM 转发）。

#### 触发口径：只在用户明确要求时写（保底档）

"记一下" / "帮我记下来" / "加到 task 里" 才算；推测出的待办不写（最多问一句要不要记），
自己提议的事、用户的提问都不写。同一轮里用户说过一次之后，他点出的多条待办都记。

#### 实现

| 文件 | 改动 |
| --- | --- |
| `client.mjs` | meta 面新增 `metaCreateTask` / `metaListTasks` / `metaUpdateTask` / `metaDeleteTasks`；**用 `post()` 不用 `safe()`** —— 写侧静默失败 = 假成功 |
| `client.mjs` | `post()` 的非 2xx 分支补上**响应体里的 `code`/`message`**（原先只抛 `HTTP 403`，把唯一能修的线索丢掉） |
| `lib/tools.mjs` | 新增 `registerTaskTools`：4 个工具 + 会话级「最近写入的 task_id」记录（供撤销） |
| `config.mjs` / `lib/settings.mjs` / `client.card.tsx` / `cordis.patch.yml` | 新开关 `taskWriteEnabled`（默认关，volatile，面板可见，env `TDAI_MEMORY_TASK_WRITE_ENABLED`） |
| `lib/commands.mjs` | `/tdai-task-undo [task_id]`（删本会话最近写入的那条，不依赖模型记住 id）；`/tdai-status` 与 `/tdai-help` 同步 |
| `test/task-write.test.mjs` | 新增：payload 形状 / 精确去重 / 开关与 userKey 缺失时零网络拒绝 / **失败必须 fail-loud** / 撤销 |
| `test/load.test.mjs` | 工具数 10 → 14，并断言 4 个写工具**无条件注册**（开关是 volatile，条件注册会延迟到重启才生效） |
| `scripts/task-write-e2e.mjs` | 可重复的真连 E2E（create → get → update → list → delete → 复核 404），跑完自清理 |

#### 验证（2026-10-14 实测，本机内核 `127.0.0.1:8420`）

- E2E 全绿：伪造 `creator_user_id` 被 403 拒绝；create/get/update/精确 title 查重/delete 全通过；
  删除后裸 post 得 `404 task_not_found`、`list` 回到 0 条、库中无残留。
- 单测：`npm test` 全绿（新增 15 组断言，含"写侧失败文案里不得出现读侧那句『暂时不可用』"）。
- 实现期踩到并修掉的两个坑：① `/tdai-task-undo` 的 rawInput 里命令名本身就含 `task-undo`，
  按 `task-[0-9a-z]+` 匹配会把它当成显式 id → "最近一条"兜底永不生效（已加"先摘命令名 + id ≥6 位"双保险）；
  ② E2E 脚本一开始拿 `metaGetTask` 等 404 异常 —— 它是读侧 fail-open（吞掉 404 返回 null），
  等不到异常，改裸 `post` 观察服务端真实响应。

#### 代价（明确记一笔）

4 个工具的 schema 是**常驻上下文**：实测 2872 B（`tdai_task_add` 一条就 1308 B），
工具 schema 总量 6543 B → **9415 B**。默认关也照付这笔钱 —— 因为不改注册机制就无法
"关着时注册、打开时生效"（volatile 字段变更不重新 apply 插件）。
`docs/prompt-design.zh-CN.md` 里"工具 schema 未纳入预算测试"那条缺口因此更值钱了。

### 修复：知识服务的失败被一律说成"不可达" —— 参数写错也看不出原因

#### 现象（2026-10-14 实测）

- 模型把 `read_page` 的 `refs` 写成了 `path`。服务端回得很清楚：
  `{"code":400,"message":"refs is required (non-empty array)"}`，
  但模型收到的是 **`知识工具调用失败：知识服务不可达。`**
- 拿到这个"对方挂了"的假诊断之后，它连试四种参数写法（`path` / 裸路径 / `id` / 另一个字段），
  五次全败，于是断定"知识库里没有"，改用本地文件自己拼了一份文档。
- 直连实测：`POST 127.0.0.1:8424/v3/tools/call` **200 / 3.8ms**，服务全程是好的；
  同一条 4xx 响应里那句 `refs is required` 一直都在，只是没人转达。

#### 根因

`GatewayClient.#postTo()` 把**所有**失败（网络错误 / HTTP 4xx / 5xx / 信封 `code != 0`）都归成
同一个 `null` 返回值，调用方（`knowledgeToolsCall` / `knowledgeToolsList`）只能回一句
"知识服务不可达"。真实原因（HTTP 状态、业务码、服务端 message）只写进插件日志，
而插件的 `log()` 走 `ctx.logger.warn`、**不落盘** —— 等于唯一能修它的那一方看不到。

#### 修复

- `#postTo` 改为返回 `{ ok: true, data }` / `{ ok: false, error }`：`error` 是**给模型看的一句话**，
  含 HTTP 状态 / 业务码 / 服务端 message；只有纯网络层失败才说"请求失败（… cause: …）"。
  重试判据不变（网络 / 5xx / 429 重试一次；4xx 与业务码不重试）。
- `knowledgeToolsList` 同步改成 `{ ok, tools }` / `{ ok: false, error }`，与"资源确实没有工具"
  （`tools: []`）分得开；`tdai_knowledge_tools` 的文案从"无法获取 X 的工具清单（知识服务不可达）"
  改成带上真实原因；`assets.mjs` 的工具清单预取与三处测试桩同步适配。
- 顺带补一个**静默失败点**：wiki 的 `read_page` 对取不到的引用回 `code=0` +
  `{ref, not_found:true}`（没有 `content`），模型分不清"页面不存在"和"这页是空的"。
  现在会在 JSON 之后追加一句
  `[tdai] N 个引用没取到内容（页面不存在、路径写错或本来就是空页）：…`。

#### 测试

- `test/knowledge-retry.test.mjs`：新增 4xx / 5xx / 业务码的错误转达断言（含事故现场那条
  `HTTP 400 · refs is required (non-empty array)`）、"只有纯网络失败才说请求失败"、
  `tools/list` 的三态（成功 / 失败 / 空清单）、空引用注解；原先断言"一律 知识服务不可达"的
  用例全部改成新语义。
- 变异验证：把 `error.brief` 退回写死的"知识服务不可达。" → 用例 2 立刻挂。
- **用真实服务跑了一遍**（不打桩、不改运行中的 dsh）：错参数 → 服务端原话；
  正确 `refs` → 正文正常返回；不存在的页 → 空引用注解；`tools/list` → 7 个工具。

---

## [0.6.1] - 2026-10-14

### 修复：知识 skill 正文被进程级冻结 —— 新绑定/新同步的知识资源拿不到 `knowledge_id`

#### 现象（2026-10-14 实测）

- 用户新建了一个知识资源（自建 wiki《自制力》，40 页，含 `wiki/sources/链式启动协议.md`，即 RSIP）
  并绑到 agent。system 里的 `tdai:knowledge-tools` 路由行**已经**列出它（"自制力（wiki）"），
  但模型加载 `tdai-team-knowledge` 拿到的正文里**只有另外两个资源**：
  它只有名字、没有 `knowledge_id`，`tdai_knowledge_call` 无从下手，
  最后对用户宣称"记忆和技能里都没有…我把手上这三个知识资源和你的 vault 都扫过了"（实际只扫了两个）。
- **换新会话没用、`/tdai-sync` 也没用**：路由行会更新（它每轮从实时资产渲染），
  正文不会——只有重启 dsh 才会变。
- 铁证：同一个会话、同一分钟里，路由行写"已绑定 3 个资源"，skill 正文写 2 个
  （`session-a7e6a413` 01:47:44 的 system 与 01:47:52 的 `skill` 工具返回）。

#### 根因

1. `ctx.skills.register` 登记的是**进程级、按名 first-wins** 的 runtime skill
   （dsh-skill `lib/index.js:193-200`）：同名重复注册只 `logger.warn` 一句，然后返回一个
   **no-op disposer**，既不覆盖也不报错。宿主里只有一份正文，**第一个注册的会话赢了**，
   之后所有会话（含新会话）读到的都是它。
2. 插件的幂等判据原本是 `Set<sessionId>`（"每个 session 注册一次"），前提假设是
   "正文在注册时冻结、同一 session 内资产不变"。这个前提漏掉了"注册本身是进程级的"：
   每个新 session 的那次注册都只是撞在 first-wins 上被静默丢弃，**连一条日志都没有**。
3. 正文里含每个资源的 `knowledge_id`，而模型只能从这里拿到 id（路由行只有名字）。
   于是"后来新增/新同步的资源"永远拿不到 id —— 资产绑好了、路由可见了、正文里没有。

#### 修复（`lib/sections.mjs` · `registerKnowledgeSkill`）

- 幂等判据从 **session** 改成**正文指纹**；正文变了就 `dispose` 旧的、再注册新的
  （同一个同步块内完成，别的会话看不到中间态）。
- 进程级槽位保存**赢家那次**注册返回的 disposer（重复注册拿到的是 no-op，必须留住第一次的，
  否则摘不掉旧条目）；同时记住正文与它来自哪次资产加载。
- **单调闸门**：正文来自各会话**自己的**资产快照，旧会话在整个生命周期里都不会重新拉资产。
  用 `SessionAssets.loadedAt` 做闸门，只允许**严格更新**的快照替换（首次注册不受约束；
  没有时间戳的资产不许覆盖有时间戳的）——否则一个还开着的老会话下一轮 assemble
  就会把正文刷回旧的，两个会话互相覆盖。
- 换新失败时尽量把旧正文挂回去（宁可暂时陈旧，也不要整段消失），槽位不提交，下一轮 assemble 重试。
- 顺带：成功换新会记一条日志（这个 bug 之前是完全静默的），并删掉 `session/disposed`
  里那个只服务于旧幂等 Set 的清理分支。

#### 测试

- `test/knowledge-skill.test.mjs`：假宿主的注册表按 dsh-skill 语义重写
  （**first-wins + no-op disposer + warning**），新增 `body()` 返回"模型真正会读到的正文"。
  新增用例 7/8/9：资产变化 → 正文热更新（旧实现在这里被 first-wins 吞掉）、
  旧快照不得回滚新正文、无时间戳不许覆盖、换新失败要回滚并可重试。
  两处变异验证：去掉 dispose → 用例 7 挂；去掉 `loadedAt` 闸门 → "旧快照不得覆盖新正文"挂。
- `test/subagent.test.mjs`：断言口径从"子会话也注册一次"改成"子会话拿到刷新后的知识资产时，
  正文跟着更新"（正文级幂等之后，同内容不再重复注册才是正确行为）。

### 修复：知识工具的 allowlist 与会话资产对齐（skill 正文 / 会话快照之间的时间差）

#### 现象

上一条修好之后，正文是**进程级最新**的，而 `tdai_knowledge_call` 的 allowlist 取的是
**会话级资产缓存**，于是又多出一种失败：正文里列着新资源的 id，模型照着调，
被回一句"未绑定的知识资源"——明明正文里就有。它和上一条同源，也会把模型推到
"知识库里没有"这个结论上。

#### 修复（`lib/tools.mjs` · `registerKnowledgeTools`）

- 目标 id 不在当前清单里、且手上这份资产**够老**（超过 `ASSET_FRESH_MS = 10s`）时，
  先 `assets.refresh(sessionId, policy)` 强制刷一次再判；刷完仍然没有，才回
  "未绑定 + 当前可用清单"。命中就直接走原路径（零额外开销）。
- 两个刻意留的边界：**没有资产**时不在工具里强制刷新——那条路已由上面的 `ensure` 处理
  （带失败冷却），不该再打一遍网关；**资产够新**时直接拒绝——刚查过，没必要再查。
  刷新成功后 `loadedAt` 变新 → 10s 内不会重复刷新，模型连喂几个不存在的 id 也打不穿网关。

#### 测试

`test/knowledge-tools.test.mjs` 新增用例 8–11：陈旧资产 + 正文新 id → 刷新后真调通
（`tdai_knowledge_call` / `tdai_knowledge_tools` 都覆盖）、资产够新 → 零刷新直接拒绝、
刷新后仍没有 → 只刷一次不循环、无资产 → 走既有提示且不刷新。
两处变异验证：删掉刷新块 → 用例 8 挂；去掉"够老"闸门 → 用例 9 挂。


---

## [0.6.0] - 2026-10-11

### 变更：云端 skill 从「常驻目录」改成「每轮按需召回」

原来每轮请求的 system 里常驻一份 `/v3/skill/listing` 的 top-20 目录（`tdai:available-skills` 段）。
它有三个毛病，实测数据如下：

- **贵**：本机 20 条自有 skill 的完整描述 = **15,300 字节**（占当时常驻注入的绝大部分），
  而且是每一步都随请求发送（缓存命中也要占上下文窗口）；
- **不全**：本机 agent 名下实际有 **77 个** active skill（`/v3/skill/list` 实测 `total=77`），
  top-20 只覆盖四分之一；
- **不准**：它的检索 query 是 agent 的**合并 prompt**（本机 7,162 字符），跟用户这一轮说的话无关；
  而且这条 query 没截断，撞上 core 的 `query ≤ 2048` 校验，**永久返回 `code=40001`、静默降级为空段**
  （连状态快照都只是老老实实写着"云端 Skill（未加载）"，没人看）。

替代方案：**每轮按当前对话检索、命中才注入**。

- query：**最近 3 条真人消息**拼窗口、截 512 字符（只取最后一条会死在"继续"这类无信息轮次；
  不掺 agent prompt，那是把 query 冲淡成宏观文本的老毛病）；
- 检索：`/v3/skill/search`（FTS5 索引 `name` + `description` + 正文截断 4000 字符，中文走 jieba
  `cutForSearch` 分词；实测"睡眠体检"这类连写也能命中）；
- 注入：默认 top-3（面板可调，1–10），渲染成 `<tdai_recalled_skills>`，与 L1 召回**共用一条
  plugin 消息**（同一条尾部消息、同一个硬超时、同样 fail-open）；**描述原样返回、不截断** ——
  只折叠空白（换行→空格），因为本机描述普遍 100–900 字符，砍到 80 字符只剩半句、
  模型只能靠名字猜用途；正文仍按需 `tdai_skill_view` 取；
- 去重：同一会话内命中集与"上一次注入"完全相同则跳过，不往历史里堆重复块；
- 两段召回**各自 fail-open**：skill 检索抛错不影响同一条消息里的 L1 块。

**字节账**（`test/prompt-budget.test.mjs` 实测）：

| | 改造前 | 改造后 |
| --- | --- | --- |
| system 常驻（示例规模） | 5,768 B（含 skill 目录段 424 B） | **5,344 B** |
| skill 相关载荷 | 真实目录 **15,300 B**（本机全量描述，每步） | 命中时 2.5–4.5 KB（实测：3 条 2,541 B / 4 条 3,456 B / 5 条 4,486 B），零命中 0 |
| 覆盖 | 20 / 77 | 按需检索全库（77 条自有 + 团队共享） |

删除的部件（少一个部件就少一类静默失效）：

- `tdai:available-skills` system 段（order 522 释放；`tdai:knowledge-tools` 从 523 收成 522 保持连号）；
- `client.skillListing()`、`lib/assets.mjs` 的 skills 面（资产加载少一轮 HTTP）、
  `lib/prompts.mjs` 的 `renderSkillsBlock` / `wrapAvailableSkillsBlock` / `buildListingQuery`；
- 那条 `40001` 路径整体退役（**新路径复用已经截断到 2048 的 `searchSkills`**）。

配套：

- **开关与旋钮**：复用 `skillsEnabled`，语义收窄为「云端 skill 召回」，卡片上移到读侧（挂在读侧总开关
  下，**不受「System prompt 注入」总闸约束** —— 它与 L1 召回一样走消息尾部）；紧跟两个数字输入
  **`skillRecallLimit`（条数上限，默认 3，1–10）** 与 **`skillRecallMinScore`（分数下限，默认 4，
  0 = 关掉闸门）**——**实际注入条数 = 过分数闸门后的前 N 条**，两个旋钮共同决定；
  描述不截断后这块的体量就是"条数 × 描述长度"，**想省就调小条数，不要砍描述**；
  同样可用 env 配置（`TDAI_MEMORY_SKILL_RECALL_LIMIT` / `TDAI_MEMORY_SKILL_RECALL_MIN_SCORE`）。
  默认 4 的依据是本机实测分带：无信息轮次（"继续"、"今天天气不错，随便聊聊"）top 分 1.9–3.6，
  真相关轮次（"RRG 日评 skill"、"这个报错怎么修"）4.1–15.4 —— 闸门落在 3.6 与 4.1 之间；
- **工具描述改准**：`tdai_skill_search` 原来写"检索本会话目录**之外**的 skill" —— 目录没了以后这句话
  会让模型以为自有 skill 已可见、反而不检索；`tdai_skill_view` 的 `skill_name` 来源同步改成
  `<tdai_recalled_skills>` / 检索结果；
- **状态快照 / `/tdai-status`**：`云端 Skill 未加载` 改为 `云端 skill 召回=开/关（上限 N 条）`；
- **测试**：`test/recall.test.mjs` 新增 7 组用例（命中注入 / 零命中不注入 / 同集合去重 / 开关 /
  分数闸门 / skill 失败不影响 L1 / query 窗口只收真人消息）；`test/subagent.test.mjs` 断言子会话
  一次 skill 检索都不发；`test/prompt-budget.test.mjs` 给召回块加 1000 B 硬上界；
  `test/capture-filter.test.mjs` 的标记清单纳入 `<tdai_recalled_skills>`。

**待观测**（留给真实使用验证，不在这里下结论）：每轮命中率、命中后真的调 `tdai_skill_view` 的转化率、
以及零命中轮次里"本该有 skill"的比例。

### 新增：TDAI agent 的「角色定位 prompt + 规则固定 prompt」注入

起因：更早一轮改造把 `agent.prompt` 从 `tdai:session-context` 里删掉，理由是"persona 已由 DSH preset
的 `deployment:persona` 段注入"。实测这条假设对 TDAI 的 agent prompt **不成立** —— 本机 profile
的 preset persona 只有一句 `You are a coding agent powered by the {{model}} model.`
（`cordis.yml` 的 `personaPrefix`），MemoryCore 里那份 7162 字符的 ARK-ALPHA 角色 / 规则定义
**没有任何通道进入模型上下文**。

- **字段口径**（本插件自己确定，来源是 MemoryCore 本体）：人格拆在两个字段里 ——
  `metadata_json.ui.role_prompt`（MemoryPanel 的「角色定位 prompt」）与
  `metadata_json.ui.rules_prompt`（「规则固定 prompt」）；服务端另把二者按
  `[role, rules].filter(Boolean).join('\n\n')` 合并进 `prompt` 列。
  依据：`MemoryCore/src/metadata/service/metadata-service.ts:104-117`、
  `MemoryPanel/web/src/components/team/AgentEditDialog.tsx:184-193`、
  `MemoryPanel/web/src/i18n/zh-CN.ts:844,847`。本机实测：`role_prompt` 7162 字符 / 19090 字节，
  `rules_prompt` 空，`prompt` == 合并结果（逐字节相同）。
- `lib/prompts.mjs` 新增 `resolveAgentPrompts(agentRaw)`：**以拆分字段为准、`prompt` 兜底**
  （兜底时整段算 role），坏 JSON / 空值不抛；`resolveAgentPrompt()` 保留为合并视图，
  只给状态快照 / `/tdai-status` / 预算观测用。
- **注入位置（prompt 模板先经用户确认）**：角色 / 规则**住进 `<session_context>`**，
  按 `[Agent]`（id / name / description）→ `[Role]` → `[Rules]` → `[Task]` 的顺序带标签注入
  （空的那个字段连标签都不出现）；persona 槽（`deployment:persona-prefix`，order 0）只放一句
  英文指引：

  > Your identity, role and rules are defined in the <session_context> block below; follow it when replying to the user.

  实测渲染顺序：`harness:identity` → persona 槽（指引句）→ `tdai:session-context`（信封 + 三段）。
- `lib/sections.mjs`：persona 槽文本改为指引句（**替换** DSH 部署 / preset 的 persona，与
  `dsh-persona` 覆盖同一段名是同一个机制，区别是本插件改在 `system-prompt/assemble` 之后，
  不在注册表里抢段名）；该段标 `interpolate: false`。指引句只在**块非空**且开关链全开时写 ——
  资产拉不出来时块是空的、DSH 会把空段整个丢掉，这时写指引句等于指一个不存在的东西，
  宁可不写（persona 保持 DSH 原样，fail-open）。
- **⭐ 全段关插值**：`tdai:session-context` / `tdai:profile-memory` / `tdai:available-skills` /
  `tdai:knowledge-tools` 注入时一律带 `interpolate: false`。这些段的正文全部来自 MemoryCore
  （画像、场景索引、skill 目录、知识资源、agent 的 role / rules）即**用户内容**，出现字面
  `{{...}}` 完全可能；DSH 对未知变量是抛错（`dsh-system-prompt/lib/index.js:160-170`），
  一个手写的 `{{foo}}` 就能让每轮请求都失败。关插值后按字面发出（同 `:113-114`），
  而这些文本本来也不使用 DSH 变量（`{{model}}` / `{{cwd}}` 只在 persona 段）。
- `lib/prompts.mjs` 的角色 / 规则正文会**中和 `</session_context>`**（转义成 `<\/session_context>`）：
  正文里手写闭合标签会提前闭合信封，也会把下游按哨兵剥离的逻辑切错。
- `lib/assets.mjs`：`agentDetail` 增加 `rolePrompt` / `rulesPrompt`（正文）与 `agentPrompt`（合并视图）；
  `needAgentDetail` 的判据改为 `policy.identity && cfg.sessionContextEnabled && cfg.agentPromptEnabled`。
- 「人格没生效」看两处：`/tdai-status`（`lib/commands.mjs`）报角色 / 规则 prompt 各多少字符，
  `tdai:state` 快照（`lib/sections.mjs`）只报**是否装载**；两者都不打印正文。
- **开关**：`agentPromptEnabled`（默认**开**）、`agentPromptKeepBase`（默认关 = persona 槽只放指引句；
  开 = 先保留 DSH 原 persona 行再接指引句）。归属**身份面**（子 agent 默认拿不到），并**挂在
  `sessionContextEnabled` 之下**（角色 / 规则住在那个块里，块关掉 → 标签与指引句一起消失），
  设置卡片上按同样层级置灰。两键进入 `Config` schema 与 `cordis.patch.yml` 的 env 透传
  （`TDAI_MEMORY_AGENT_PROMPT_ENABLED` / `TDAI_MEMORY_AGENT_PROMPT_KEEP_BASE`）。
- **测试**：`test/smoke.test.mjs` 覆盖 `resolveAgentPrompts` 拆分 / 兜底 / 空值与
  `renderSessionContext` 的标签顺序、`includePrompts=false`、闭合标签转义；
  `test/sections.test.mjs` 覆盖"指引句替换 / 保留原行 / 关开关不动 / 会话上下文关掉时一起消失 /
  资产不可用时不写指引句 / 正文带 `{{}}` 与伪造闭合标签 / 子会话不继承"；
  `test/settings-card-render.test.mjs` 覆盖新的多级依赖置灰矩阵。
- **文档**：README / README_CN 的「人格注入」小节按确认后的模板重写，
  `docs/prompt-injection-redesign.md` 就地更正阶段 2"persona 由 preset 注入"这条假设。

**子 agent 策略从"读侧一刀切降级"改为"能力面拆分"；知识端点加 1 次重试。** 起因是一次真实事故：
四人调查团队的子 agent 全部被策略闸门挡在知识库之外（`tdai_knowledge_call` 直接返回
"本会话是子 agent 会话，读侧已按子 agent 策略降级"），wiki 原文只能由父会话逐页投喂。

### 修复：子 agent 默认保留知识库与工具

- `lib/subagent.mjs` 新增 `subagentReadPolicy(config, session)`，把读侧拆成四个能力面：
  `identity`（`tdai:session-context`）、`memory`（画像 / L1 召回 / `tdai:state` 快照）、
  `skills`（`tdai:available-skills` 云端目录）、`knowledge`（知识资产 / 知识路由 /
  `tdai-team-knowledge` skill / 知识工具）。子会话默认 `knowledge=true`，其余三个 false；
  `subagentInjectionEnabled=true` 仍是"全量继承"逃生门（`readSideAllowed()` 语义不变）。
- 接线全部按面判定：`index.mjs`（`agent/created` 预热只预热用得着的面）、`lib/sections.mjs`
  （section 渲染 + 知识 skill 注册）、`lib/recall.mjs`（L1 召回）、`lib/tools.mjs`
  （删掉子会话拒绝分支，改为"知识面 + 缓存未就绪时按面补一次 `ensure`"）、`lib/commands.mjs`
  （`/tdai-status` 现在打印本会话的能力面矩阵）。
- `lib/assets.mjs`：`ensure/warm/refresh(sessionId, policy)` 按能力面加载 —— 子会话不再为 meta
  详情、借入 agent、L3/L2、skill listing 各打一轮 HTTP；策略签名变化会让同会话旧缓存失效。

### 修复：知识服务调用 1 次重试 + 日志

- `client.mjs` 的 `#postTo` 从"单次尝试"改为"最多 2 次"：网络 / 超时 / HTTP 5xx / 429 重试；
  HTTP 4xx 与业务 `code != 0` 直接返回（确定性失败不重试，只白等一个 timeout）。
- 每次尝试分开打日志，带失败原因（含 `error.cause` 的 code）与耗时；重试成功也留痕，
  否则看不见这条链路是抖的。主网关的 `safe()` 失败日志同样带上 cause。

### 文档与注释更正

- README / README_CN / `docs/prompt-design.zh-CN.md` §3.4 / 设置卡片文案与注释：按能力面重写
  子 agent 一节，并标明那组缓存实测数字属于"连知识侧一起关"的初版配置（现默认多回一块
  307 B 的知识路由）。
- 修正 `source.kind === 'plugin'` 的写法：v4 硬拒绝笼统的 `plugin`；宿主 runtime context 是
  `runtime-context`，本插件召回消息是 `plugin:dsh-tdai-memory-plugin`。
- 新增 `test/knowledge-retry.test.mjs`（6 组真 HTTP 断言：连接层/5xx 重试、4xx 与业务码不重试、
  cause 日志）；`test/subagent.test.mjs` 改为"知识面保留 + 身份与记忆不注入"的成对断言，
  并锁住"子会话的资产加载只带知识面"。

---

## [0.5.0] - 2026-09-25

**DSH `0.1.2-rc.1` → `0.1.7-rc.1` 兼容性迁移。** 起因是一次真实升级后的兼容性审计：
在本机把 DSH 升到 `0.1.7-rc.1` 后，0.4.0 仍然能挂载、召回与回流都正常，但**设置页整条链
失效**，启动日志里留下一行

```
[tdai-memory] settings unavailable: settingsCtx.settings.register is not a function
```

完整审计过程（每一项契约的核对方式与现场证据）见
[docs/dsh-0.1.7-migration.md](docs/dsh-0.1.7-migration.md)。这里只记结论与修复。

### 变更（DSH 侧删掉的 API）

#### 1. host 设置命名空间：`settings.register()` → `export const Config`

- **现象**：面板命名空间不存在；`settings.register` 抛 `TypeError`，被插件的 try/catch 吞掉，
  只留一行日志。
- **根因**：0.1.7-rc.1 的 live `settings` 服务只剩
  `configure / prepareDocument / describe / update / replace / mutate`，`register` 被整体删除；
  新模型是**声明式**的：插件导出 `Config`（schemastery schema），settings 服务据此校验 entry
  config 并投影表单，命名空间 key 就是 profile patch 的 entry id。
- **修复**：`index.mjs` 导出 `export const Config = buildSettingsSchema()`；
  `lib/settings.mjs` 改为只做两件事——提供 schema、`settings.configure({ auto: false })`（本插件
  自带设置页，别让宿主再生成一个）。插件不再自行 merge 配置：**非 volatile** 字段写入后
  Loader 带着新 config **重新 apply**（`applies: 'live'`），`client` / `assets` 随之整体重建，
  旧的 `rebuild()` 删除；**volatile** 字段（面板字段）写入只原地更新访问器，走下面的
  「连带改造」。
- **踩坑记录（已用测试锁住）**：`cordis.patch.yml` 的 `!!js process.env.X ?? ''` 在 env 未设置时给
  **空字符串**，而裸 `z.boolean()` / `z.natural()` 遇到 `''` 会抛
  `expected boolean but got` → **整个 entry 加载失败**。所以布尔/数字字段用
  `z.union([z.boolean(), z.string()])` / `z.union([z.natural().min().max(), z.string()])`，
  归一化仍交给 `config.mjs` 的 `boolOpt` / `numOpt`。
  另：**不用 `z.transform()`** —— 它的回调会被 `toJSON()` 按源码序列化进 schema 包络，
  客户端 rehydrate 时重新求值，回调引用外部常量（如 FALSEY）就会在浏览器侧抛
  `FALSEY is not defined`（已实测）。
- **顺带修好的一处静默缺陷**：`apiKeyEnv` 原先不在 schema 里。schemastery 的 object 会保留未知
  键，所以它侥幸能用；但现在显式声明，避免换校验实现时被剥掉（丢了就是
  `process.env[undefined]` → 凭据静默失效）。

#### 2. client 设置页：`settingsScope` → `configForms`，`settings.plugin.item` → `settings.section`

- **现象**：卡片静默不挂载（不报错、不占位）——`inject = ['settingsScope', 'slots']` 的服务
  永远不出现，cordis 就不会执行 apply。
- **根因**：0.1.7-rc.1 **整个装机里没有 `settingsScope`**（覆盖全部 `@deepseek-ai/dsh-*`、
  预构建前端 `dsh-web-frontend/dist`、profile 的 `node_modules`；唯一命中是 `dsh-context` /
  `dshmarket` 的客户端**消费**代码），槽位 `settings.plugin.item` 也不存在了。
- **修复**：`client.card.tsx` 改用
  - `ctx.configForms.get('tdai-memory')` 取表单（`getSnapshot/subscribe/mutate/set/unset`）；
  - 注册进 **`settings.section`** —— 设置面板左侧的**顶层导航页**，与 profile 里其它第三方
    插件（`dsh-better-sidebar` / `dsh-workspace-drag` / `dshmarket`）一致；
  - **无条件注册**（不用 `whileServed` 包）：命名空间缺失时卡片渲染一条可见的自解释说明，
    而不是静默消失——故障可诊断性优先；
  - secret 字段（`userKey`）明文跨 wire 就被 redact 删掉，卡片改为从 `describe()` 的
    `secrets` 侧信道显示「已设置（留空表示不改动）」。
- **踩坑记录**：最初挂的是 `settings.plugins.tab`（「内置插件」分区里的二级 tab，官方
  inventory 用那个）。实测用户**在设置导航里根本看不到**，直接反馈"没有设置项"——藏在二级
  tab 等于没有。改挂 `settings.section` 后与其它第三方插件同层可见。
- **外观不变**：分组、依赖置灰、身份告警、草稿式提交全部保留（渲染测试原样通过）。

#### 3. `agent/session-start` → `agent/created`

- **现象**：会话建立的资产预热是**静默死代码**（监听永不触发）。
- **根因**：0.1.7-rc.1 全源码 grep `session-start` 为 0 处；对应事件是 `agent/created`
  （serial，`{ agent, source, signal? }`）/ `session/created`。
- **修复**：改听 `agent/created`；测试同时断言**不再**监听已不存在的旧名。

#### 4. `agent/pre-step` 改写 decision 必须 spread

- **现象**：注入召回块时返回 `{ kind: 'enter', messages }`（新建对象），会吞掉内层 listener 设的
  字段。
- **根因**：0.1.7-rc.1 的 `PreStepDecision.enter` 多了可选 `startsRequestSeries`（"在本步准入的
  消息之前开一段新的 model 消息序列"），官方 practices 明确要求不拥有决策的 listener 用
  `{ ...decision, messages }`。
- **修复**：改为 spread，并加回归测试（断言自定义字段存活、内层 messages 不被原地修改）。

#### 5. 设置页可见性：`Config` 必须有 `.volatile()` 字段（且 schemastery ≥ 3.18.4）

- **现象**：设置导航里出现了「TDAI Memory」，但内容写「设置当前不可用：宿主没有暴露本插件的
  设置命名空间（tdai-memory）」。
- **根因**：`dsh-settings` 的 `describe()` 对每个 loader entry 先算 `volatileForm(schema)`：
  对象节点只保留**标了 volatile 的子字段**，一个都没有就返回 `undefined`，而 `describe()` 对
  `undefined` 的 entry **直接 `return []`**。本插件最初**故意没有给任何字段加 `.volatile()`**
  （以为配置变更走"重新 apply"更干净），于是这个 entry 在 `describe()` 里根本不存在，
  客户端 `configForms.get('tdai-memory')` 恒为 `unavailable`。
- **修复**：`volatile` = **"用户可在设置页编辑"**（0.1.7-rc.1 的约定，官方
  `dsh-client-ui-conversation` / `dsh-agent-default-model` 都只把用户可编辑字段标 volatile）：
  - 面板上的 19 个字段全部 `.volatile()`（新增导出 `VOLATILE_KEYS`）；
  - 部署期字段（`apiKeyEnv` / `l2Limit` / 各类预算与冷却）保持**非 volatile**，
    既不出现在设置页，也不受面板写入影响；
  - **依赖升到 `@deepseek-ai/schemastery@^3.18.4`**：`.volatile()` 与"校验后生成
    `{ get() }` 访问器"都是 3.18.4 才有的；3.18.2 里只认 meta 标记、不会生成访问器，
    而 loader 的 `_commitVolatile` 靠访问器原地更新配置（跨副本安全：标记是
    `Symbol.for("cosmokit.volatile.write")`）。
- **连带改造（volatile 变更不会重新 apply 插件）**：
  - `config.mjs` 新增 `liveValue()`，`resolveConfig` 对 volatile 访问器和普通值都能归一化；
  - `index.mjs` 的 `client` / `assets` 改为**按配置签名惰性重建**——每次都重新
    `resolveConfig()`（所以面板改完立即生效），签名变了就重建派生对象（顺带丢弃会话资产缓存，
    因为资产内容本身就依赖 `skillsEnabled` / `knowledgeEnabled` 这些开关）。
- **诊断加固**：`applySettings` 在启动后自检一次并写**宿主日志**
  （`settings: namespace "tdai-memory" served/NOT served`）——这正是本次唯一无法从客户端
  看清、只能靠宿主日志定位的一环。

#### 6. 召回注入的 `source.kind:'plugin'` 会让**整轮运行失败**（v4 会话格式硬拒绝）

- **现象**：读侧开关打开后，发消息即
  `本轮运行失败 format v4 message requires a producer-owned source kind`；把开关关掉
  （`enabled=false`）就正常 —— 故障被精确定位在**注入路径**，而不是请求链路。
- **根因**：召回块是独立注入的一条 `user/message`，其 `source` 用了 **v3 的万能包装**
  `{ kind: 'plugin', plugin: 'dsh-tdai-memory-plugin', form: 'notice', summary }`。
  v4 会话格式在入库处直接拒绝这个 kind
  （`dsh-session-format-v3-to-v4/lib/index.js:126` 的 `source()`：`value["kind"] === "plugin"` → 抛错）。
- **审计判断错在哪**：只验了 `dsh-session` 的 `assertMessageEventShape`（它对 `user/message`
  仅要求 `source.kind` 是非空字符串），于是把这一项记成"类型层漂移、运行时可用"。
  真正的门在**会话格式层**（`assertV4RowAdmission`），审计没覆盖到 —— 这是本次唯一一处
  "审计结论错误、并因此把 bug 放到真机上"的地方。
- **修复**：`lib/recall.mjs` 改用 v4 的 producer kind
  `SOURCE_KIND = 'plugin:dsh-tdai-memory-plugin'`（正是 v3→v4 迁移对未知第三方插件
  `producerKind(plugin, role)` 给出的规范取值），并**去掉 v3 的 `plugin` 字段**。
  这样老会话（迁移后）与新消息的 kind 完全一致。
- **验证**：用真校验器 `assertV4RowAdmission` 跑过 —— 旧形态
  `REJECT: format v4 message requires a producer-owned source kind`（复现线上报错），新形态 `PASS`。
  测试侧钉死三条：kind 非空、`!== 'plugin'`、无残留 `plugin` 字段。
- 顺带把测试夹具里的旧形态改成 v4 真实形态（`kind:'runtime-context'` 对应宿主的 runtime context；
  `plugin:dsh-tdai-memory-plugin` 对应本插件）。

#### 7. 审计确认「未变」的部分（因此没有改动）

`tools.register`（`output:{schema,render}` 仍必填）、`systemPrompt.section/context`、
`system-prompt/assemble`、`skills.register`（`source:'runtime'` 仍合法）、`commands.register`
及 `{kind:'success'|'error',text}`、`tools/skills/commands/sessions` 服务名、
`session/event` / `agent/error` / `agent/turn-stopping` / `session/flush` / `session/disposed`、
durable 事件名（`user/message` / `assistant/message` / `tool/result` / `turn/start` /
`step/start` / `turn/end`）、`SessionHeader.origin/delegationDepth`、客户端模块格式
（`__ModuleLoader__.load({id:包名, factory})`）、`dsh.bundle.patch` / `dsh.client.platform`、
patch 的 `!!js`。

> 例外：`source.kind` 一项原先被归到"未变/无害"，后被真机证明是硬失败，已按上面 §6 修复。

### 其它

- `test/section-registry.test.mjs` 的手抄 order 表同步到 0.1.7-rc.1，并把 `CONTEXT_ORDERS`
  也纳入断言（插件 Section 520–523 / context 560 仍然安全）。
- 新增护栏：patch 透传的 env 值必须能通过 `Config` 校验；pre-step 必须保留 decision 的额外字段；
  客户端产物不得再出现 `settingsScope` / `settings.plugin.item`，必须出现 `configForms` /
  `settings.section`；命名空间缺失时必须渲染可见的自解释说明；不再监听 `agent/session-start`；
  **注入消息的 `source.kind` 不得为 `'plugin'`**（v4 硬拒绝）。
- 设置页交互（2026-09-25 二次调整）：挂成**顶层设置导航页**（`settings.section`，与 profile 里其它
  第三方插件一致）之后，去掉了原来的二级折叠头（`aria-expanded` / chevron / `open` 状态）——
  进页面即见全部开关，少一次点击；渲染测试新增"不得再有折叠头部"的护栏。
- 真机验证（`0.1.7-rc.1`）：entry `include:tdai-memory` 以 `status: "schema"` 挂载；
  10 个 `tdai_*` 工具出现在 live Tool 目录；客户端产物进入 `__DSH_BOOT__` 并被
  `plugins/??…/client.js` 批次实际下发；身份恢复后 `tdai_memory_query` 返回真实记忆
  （26 条），运行态快照显示 L3 1 段 / L2 3 条 / 知识资源 1 个。

### 历史设置的找回（迁移操作，不是代码改动）

升级到 0.1.7-rc.1 时，DSH 的 settings 导入器把旧的 `~/.dsh/settings.yaml` 改名为
`settings.yaml.imported`，再**逐段** `settings.update(ns, values)`；**导入当刻本插件已被 profile
重建丢掉**，没有 `tdai-memory` 这个 entry，于是该段更新失败，只留在改名后的文件里
（`dsh-settings` 注释原文：*"a section the running composition rejects is logged and remains
only in the renamed file"*）。用户此前配置的身份与知识库设置因此**没有丢，只是没被迁移**。

找回办法（本次执行）：插件装回来后，把 `settings.yaml.imported` 复制回 `settings.yaml` 并重启
一次让导入器重跑 → `tdai-memory` 段的 `serviceId / teamId / agentId / userId / userKey /
knowledgeEnabled / knowledgeEndpoint` 全部落进 profile 的用户层，其余字段的 `!!js` env 表达式
原样保留（合并而非整段替换）。

> ⚠️ **一处未解释的异常（如实记录）**：该段里 `enabled: true` 与 `captureEnabled: true` 被导入器
> 写成了 `false`（同段的 `knowledgeEnabled: true` 正确）。已用**导入器自己的 `yaml` 包**复核：
> 解析结果是布尔 `true`；本插件 schema 对 `true → true` 也正确。无法从已读代码复现，暂记为待查。
> 处理：在 profile 用户层把这两个字段改回 `true`（`patchReload: live` 立即生效）。
> **再次导入后需复查这两个开关。**
>
> 对照：**面板保存路径已验证正常** —— 用户在设置页把开关改成 false 并保存后，profile 用户层
> 精确落盘（`enabled: false` / `captureEnabled: false`），说明 `configForms.mutate` → `settings.write`
> → 用户层这条链是通的。

---

## [0.4.0] - 2026-09-16

这一版是**提示词注入链路的重写 + 一批静默缺陷的修复**。核心目标的量化结果是：
system 段注入从 **9953 → 5768 字节（-42%）**，其中团队知识块从 4492 → 307 字节
（完整内容改为按需加载的 runtime skill）；同时把"开召回就卡住""工具结果被参数回显"
"召回块污染用户发言"三类线上可见的问题全部修掉。

**体积账要如实读**（详见 [docs/prompt-design.zh-CN.md](docs/prompt-design.zh-CN.md) §0）：
工具 schema 同期从 2774 → 6446 字节（新增 2 个知识工具 1497 字节；8 个记忆工具的描述
按"何时用 / 何时不必用"扩写，+2175 字节——这是把规则从 system 搬进工具描述的直接代价）。
因此**常驻合计 12727 → 12214 字节（-4%）**。真正的收益在结构上：4492 字节
"每轮付费、多数轮用不到"的知识配方，换成了 307 字节路由 + 3587 字节**按需加载**的 skill 正文。

这一版还补上了**子 agent 会话的降级**（默认不继承注入、不回流，见
[修复 10](#10-子-agent-会话把父-agent-的记忆整套继承并把执行过程写进长期记忆)）：
子 agent 的任务通常范围明确，父 agent 的画像与召回是干扰，而它的执行过程更不该进长期记忆。

### 修复

按影响面从大到小排列。每条给出**现象 → 根因 → 修复 → 覆盖它的测试**。

#### 1. 工具调用返回的是模型自己的参数，而不是真实结果（静默数据丢失）

- **现象**：`tdai_memory_query {limit:3}` 的返回内容是 `{"limit":3}`——检索结果被丢掉，
  而且不报错，只表现为"结果看起来像回显"，极难发现。
- **根因**：`lib/tools.mjs` 的输出投影写成 `render(value)`，而 DSH 的
  `ToolOutputDefinition.render` 契约是 **`(args, value)`**：第一个形参是**参数**
  （`dsh-tools/lib/types/index.d.ts`）。于是每次工具调用的第一个参数被当成返回值渲染。
- **修复**：`render(_args, value)`，并给 `output.schema` 补 `{ type: 'string' }`。
- **测试**：`test/tools-render.test.mjs`（锁 `render(args, value)` 契约、
  拒绝文案可达、输出 schema 一致）。

#### 2. 工具在错误的会话上执行（"知识工具永远说没绑定资源"）

- **现象**：同一会话内 system prompt 注入显示"知识资源 1 个"，而知识工具连续 4 次
  都回"当前会话没有绑定团队知识资源"。
- **根因**：`lib/tools.mjs` 旧代码用 `ctx.agent?.session || ctx.sessions?.list?.()[0]`
  取会话。插件根 ctx 上没有 `agent` 服务（第一个分支恒 undefined），而
  `SessionStore.list()` 按插入序返回，`[0]` 是**进程里最早创建的那个 session**。
  资产按 session 缓存，查老 session 自然恒空。
- **修复**：改为 `sessionIdOf(exec, ctx)`——从 `exec.agent.session` 取（DSH 的
  scheduler 调 `tool.execute(args, exec)`，当前 agent 挂在第二参数上）。
  同时 `test/load.test.mjs` 断言每个工具的 `execute.length >= 2`，防止再有人
  把第二个形参删掉。
- **测试**：`test/knowledge-tools.test.mjs`（用例 7「会话解析」）、
  `test/load.test.mjs`。

#### 3. "一开召回，发消息就一直阻塞等待"（网关卡死时整轮被拖住）

- **现象**：MemoryCore 网关慢或不可达时，每一步都要等几十秒；用户观感是插件把
  DSH 主链路拖死了。
- **根因**（三处叠加）：
  1. `agent/pre-step` 里 `await assets.ensure()`——**整包资产加载挡在模型请求之前**
     （meta 面 + 自有/借入 agent 的 L3/L2 + skill listing + 知识资源，每个请求各自 5s 超时）；
  2. 资产加载**失败即删缓存**，于是每一步都重新付一次这份代价（看起来像死循环）；
  3. L1 检索没有硬超时，网关不响应时该步一直挂着。
- **修复**：引入**三道硬闸门**，并把"等待"限制在唯一允许等待的位置：

  | 闸门 | 参数（默认） | 作用 |
  | --- | --- | --- |
  | 检索硬超时 | `recallTimeoutMs`（3000ms） | 超时即放弃本轮召回，不卡住这一轮 |
  | 整包资产总预算 | `assetLoadBudgetMs`（5000ms） | 最坏情况"第一步"只等一个预算，超预算按失败降级注入 |
  | 失败冷却期 | `assetRetryCooldownMs`（15000ms） | 失败后一段时间内不再重试（`0` = 不冷却） |

  其余位置一律改成**只读缓存 + 后台预热**（`peek()` / `warm()`，绝不 await）；
  `/tdai-sync` 显式刷新可以打破冷却期。
- **测试**：`test/assets-budget.test.mjs`（总预算封顶 / 失败冷却 / refresh 破冷却 /
  并发幂等 / dispose 清理 / 知识地址改写）、`test/gateway-timeout.test.mjs`
  （起一个**真实卡死的 HTTP 服务**，断言 150ms 超时下整轮 <1500ms 返回；
  以及"慢但可用时照常召回"）、`test/recall.test.mjs`（不阻塞主链路）。

#### 4. L1 召回块被写进"用户发言"，污染回显与记忆写入

- **现象**：前端把召回内容当用户输入回显；写回 L0 时只能靠文本剪裁；
  任何按"真人发言"判断的宿主逻辑都误判。
- **根因**：召回块曾以 **prepend 语义**插进真人那条 user 消息，而宿主会把
  `decision.messages` **原样持久化**（`dsh-agent-loop` 的
  `session.append("user/message", …)`）——插进去的内容就永久留在用户消息正文里。
- **修复**：
  - 召回块改成**独立一条 plugin 消息**（`source: { kind: 'plugin', plugin, form: 'notice' }`），
    splice 到本轮真人消息**之后**；真人消息正文一个字节都不动（前端渲染成一行可折叠的
    "上下文注入"）。
  - 回写过滤的主判据由"看文本有没有某个标签"换成**结构判据 `source.kind`**；
    文本哨兵（`stripInjectedBlocks`）降级为兜底，只为**存量历史消息**与丢失 `source`
    的外部文本服务。
  - 顺带修掉两个边界：`content` 必须是 `ContentBlock[]`（裸字符串会在发请求与持久化
    两处炸）；`messages` 为空时绝不注入（宿主靠 `length === 0` 判定轮次结束）。
- **测试**：`test/recall.test.mjs`（防御兜底 / 独立 inject 消息 / 真人消息零改动 /
  不阻塞主链路）、`test/capture-filter.test.mjs`（`source` 主判据 / 按块剥离 /
  缺 `source` 降级 / 模型消息保留）。

#### 5. 内部思考（reasoning）被当成对话写进长期记忆

- **现象**：实测一轮 32 条 L0 记录里 **31 条是思考原文**，可见回复反而被夹在一条
  4600 字符的记录里。
- **根因**：DSH 的 assistant 消息把 `type:'reasoning'` 与可见回复放在同一个 content
  数组里，旧代码用 `safeText()` 一起拼成一条。L0 是 L1/L2/L3 抽取的**唯一输入**，
  思考噪音会顺着后台抽取污染长期记忆。
- **修复**：新增 `lib/normalize.mjs`，按端点 schema 做**两套投影**——
  skill 端点收 5-role（`tool_call`/`tool_result` 带配对锚点），L0 端点折叠成
  `[tool_call] name(args)` 文本；`reasoning` / `thinking` / 图片一律丢弃（对齐
  MemoryProxy 的 `normalize-conversation.ts`）。
- **测试**：`test/capture-normalize.test.mjs`（reasoning 丢弃 / L0 折叠 / skill 5-role /
  失败轮不回流）。

#### 6. 失败轮次（模型报错 / abort / pre-step reject）会被回流

- **根因**：宿主只在成功路径派发 `agent/turn-stopping`，失败轮的缓冲没人清理；
  而"半轮对话"进 L0 会被后台抽取当成完整一轮消费。
- **修复**：`agent/error` 与 `turn/end` 上兜底——记日志 + 丢弃该轮缓冲，**不写记忆**。
- **测试**：`test/capture-normalize.test.mjs`（失败轮不回流）、
  `test/capture-filter.test.mjs`。

#### 7. 知识服务 `tools/list` 预取失败（skill 正文里没有可用工具）

- **现象**：知识 skill 正文里只剩"可用工具：未取到"；容器化部署下
  `/v3/knowledge/list` 返回的是服务端视角地址（如 `http://host.docker.internal:8424/v3`），
  插件进程在宿主上访问不到，表现为 `fetch failed`。
- **修复**：
  - 新增配置 `knowledgeEndpoint`：只替换 scheme/host/port，**path 原样保留**，
    在"进入任何下游调用之前"完成改写，工具与 skill 正文都只认资产里的 `service_url`；
    非法 URL 一律回落原地址，不抛。
  - `GatewayClient` 新增 `#postTo` / `knowledgeToolsList` / `knowledgeToolsCall`，
    对"资源自己的 base"发请求，并显式判 `data.isError`（code-graph 失败时仍回
    `code=0`，只把错误放在 `isError` 里——不判就会把失败当成功结果喂给模型）。
- **测试**：`test/assets-budget.test.mjs`（知识地址改写）、
  `test/knowledge-tools.test.mjs`（参数透传 / `isError` 语义 / fail-open）。

#### 8. 知识 skill 静默丢失（cordis 服务获取姿势错误）

- **现象**：宿主明明挂了 `dsh-skill`，`tdai-team-knowledge` 却不出现。
- **根因**：`skills` 是**别的插件在自己的 fiber 里 provide 的服务**，而本插件的
  `inject` 只声明了 `['tools','systemPrompt','sessions']`。cordis 的 ctx 是 Proxy，
  读一个未声明又不是本 fiber 祖先链上的服务名时，**取值动作本身就抛**
  `cannot get property "skills" without inject`——`ctx.skills?.register` 里的 `?.`
  一点用都没有（它拦的是 `undefined.register`）。
- **修复**：改走 `ctx.inject(['skills'], cb)`——服务就绪后在带依赖的子 ctx 上回调，
  宿主没有 `skills` 时回调永不执行，天然 fail-open。
- **测试**：`test/knowledge-skill.test.mjs`（假宿主按 cordis 语义做成
  "未声明的服务名一读就抛"的 Proxy，避免这个 bug 再溜回"单测全绿"的状态）。

#### 9. 四个配置项在 env 里配置静默无效

- **现象**：README 把 `TDAI_MEMORY_RECALL_TIMEOUT_MS`、
  `TDAI_MEMORY_ASSET_LOAD_BUDGET_MS`、`TDAI_MEMORY_ASSET_RETRY_COOLDOWN_MS`、
  `TDAI_MEMORY_KNOWLEDGE_ENDPOINT` 写进了 env 表，实际配了没有任何效果——因为
  插件拿到的是 `cordis.patch.yml` **透传进来的对象**，这四个键当时根本没在 patch 里。
  默认值恰好等于文档里写的值，所以"看起来是对的"。
- **修复**：`cordis.patch.yml` 补齐这四个键的 env 透传；并给
  `assetRetryCooldownMs` 换用允许 `0` 的解析函数（`0` = 不冷却，用原来那个
  "必须 > 0"的解析器会被悄悄换成默认值 15000，而设置面板是允许 0 的，两侧语义必须一致）。
- **测试**：`test/load.test.mjs` 新增护栏——`resolveConfig` 输出的每个配置键都必须在
  `cordis.patch.yml` 里有对应行，且 `assetRetryCooldownMs` 的 `0` / `'0'` / `''`
  三种输入语义正确。

#### 10. 子 agent 会话把父 agent 的记忆整套继承，并把执行过程写进长期记忆

- **现象**（实测本机数据）：派一个子 agent 时，子会话的 system prompt 与父会话**逐字节相同**
  （13020 字节），其中本插件的 4 个注入段占 **6093 字节（47%）**；子会话还会各自做一轮 L1 召回
  （实测 2 条、共约 4.4KB）。更严重的是回写：`captureEnabled` 是进程级开关，
  `agent/turn-stopping` 对任何会话都生效 —— 一个 23 步的调查子 agent 把 **37 条消息**
  （任务 prompt、整份 diff、测试原始输出、每条工具调用）写进了 L0，会被后台抽取当成
  "关于用户的记忆"。子 agent 的任务通常范围明确，这些内容对长期记忆是工作噪音。
- **根因**：本插件注册的 section 在**全局层**，`agent/pre-step` 与 `session/event` 监听是进程级的，
  子会话天然一并继承；插件此前不区分会话类型。
- **修复**：新增两个开关，**默认都对子 agent 关闭**——
  `subagentInjectionEnabled=false`（子会话不注入 4 个段、不做 L1 召回、不注册知识 skill、
  **不预热资产**；只读工具仍在）、`subagentCaptureEnabled=false`（子会话不回流）。
  判定用 DSH 的 durable 标记 `session.header.origin === 'subagent'`（`delegationDepth` 兜底），
  spawn 与 fork 两种子会话都覆盖；**缺 header 一律按父会话处理**（fail-open 到"维持现状"）。
  见 `lib/subagent.mjs`。
- **缓存代价（实测，非估算）**：改前 / 改后各一个真实子会话首请求的 usage 对比 ——
  system prompt 13020 → **6925 字节**，总 token 13748 → **10594**（−23%），
  其中**全价 token 2214 → 797**（−1417），缓存命中 11264 → 9728。
  也就是说：**关掉子会话注入并没有让它多付缓存差价**，反而每步更小更便宜
  —— 大额命中来自请求最前面的工具数组（38 个 schema，位置没动），而被删掉的 6093 字节
  根本不再计价；唯一失去命中的只有 DSH 自己的尾部段（约 500–800 tokens，位置前移导致）。
  （初版 CHANGELOG 曾估算为"约 3.3K tokens 的未命中差价"，那个算法把被删掉的字节也算进了未命中项，
  已按实测修正。完整账与修正留痕见 docs/prompt-design.zh-CN.md §3.4。）
- **附带收益**：子会话不再预热资产 —— 每个子会话省掉一整轮资产请求（扇出 N 个子 agent 就省 N 份）。
- **测试**：新增 `test/subagent.test.mjs`，每个用例**成对**断言"子会话降级 + 父会话照旧"
  （防止把父会话一起降级这类事故）；已做变异验证：把判定改成恒 true 或恒 false，测试都会红。

#### 11. 其它小修

- `/tdai-help` 里残留了一段**旧版 8 工具清单**，与新写的 10 工具清单重复（`lib/commands.mjs`）。
- `.gitignore` 补 `test/.tmp/`（设置卡片测试会在这里生成临时 ESM）。
- 提示词体积软基线 `test/prompt-budget.baseline.json` 仍是改造前的快照
  （`tdai:knowledge-tools` 记的是 4492，而当前是 307），已按新版重跑 `--save`。

### 变更

#### 提示词注入（读侧）

- **段名与 order 规范化**：统一 `tdai:` 前缀；order 改为**连号 520–523**
  （DSH 先比 order、相同才比 name，留间隔等于主动留出被别人插入的空间），
  落在 `deployment:persona(0)` 与 `plan:policy(500)` 之间的空闲带；
  运行时状态段走 `systemPrompt.context()` 通道（user 角色消息，order 560），**不进 system**。
- **`tdai:overview` 并入 `tdai:profile-memory`**：段数 5 → 4；两者讲的是同一件事，
  合并后资产加载失败时该段仍非空。
- **不再重复注入 persona**：`<session_context>` 不再注入 `agent.prompt` 全文
  （那份已由 DSH preset 的 `deployment:persona` 段注入，再注一遍是同样几千字发两次）。
- **团队知识 skill 化**：原先把「判据 + 资源清单 + curl 配方」整段常驻 system（4492 字节，
  **每轮付费**）。现在拆成三处：system 只留一行路由（307 字节）→ 完整判据与资源清单进
  DSH **runtime skill** `tdai-team-knowledge`（按需加载，3587 字节）→ 执行交给两个原生工具。
  会话开始时预取每个资源的 `tools/list` 并写进 skill 正文，模型加载 skill 的那一刻
  就拿到可用工具名与参数，省掉一次自发现往返。
- **`<knowledge_tools>` 不再出现租户/会话字面值**：旧实现把 `x-conversation-id: <session_id>`、
  `x-tdai-user-id: <userId>` 这类**实际取值**写进 prompt，导致同一实例下每个用户、每个会话
  渲染出的字节都不同，这段 system 前缀无法跨会话复用上游前缀缓存；现改为不随会话变化的
  占位说明。整块 curl 配方（`renderKnowledgeToolsBlock`）已**下线**，仅保留为对照参考。
- **注入通道按"字节稳定性"分工**：会话内不变的进 system（section），会话内会变的走
  `context` / `agent/pre-step`；`<memory-tools-guide>` 瘦身到 342 字节，场景清单逐条搬进
  工具 description（工具 schema 本来就要发给模型，写在那里不额外占 prompt 预算）。

#### 只读工具（8 → 10）

- 新增 `tdai_knowledge_tools`（列某资源可用工具）与 `tdai_knowledge_call`（执行只读查询，
  如 code-graph 的 `explore` / `search` / `callers` / `impact`，wiki 的 `search` / `read_page`）。
- `tdai_knowledge_call` **只接受当前会话已绑定**的 `knowledge_id`：模型凭空编一个 id
  直接拒绝，不会拿它去请求服务端。
- 知识服务在 code-graph 失败时仍回 `code=0`（错误放在 `data.isError`），已显式判定，
  不再把失败当成功结果。

#### 配置与设置面板

- 新增配置项：`recallTimeoutMs`、`assetLoadBudgetMs`、`assetRetryCooldownMs`、
  `knowledgeEndpoint`（面板 + env 双通道）。
- 设置卡片重排为三组（**读侧** / **写侧** / **身份与地址**）：4 个注入子开关缩进显示，
  被上层开关关掉时置灰并给出原因 tooltip；新增「单轮召回条数上限」数字输入
  （空串 = 回落 env/默认，1–20 之外按区间收敛并在保存结果里说明）；身份不全时在读侧那组
  下面直接点名缺哪些字段；数值字段统一归一化成 number 再提交（宿主 schema 是
  `z.natural()`，字符串会被直接拒绝）。
- `/tdai-status` 输出补全：身份来源（env / settings）、缺哪些字段、L3/L2/知识资源的
  装载情况、每个知识资源的工具清单是否预取成功。

#### 子 agent 会话

- 默认不继承读侧、不回流（两个开关见上一条修复）。面板新增「子 agent · 委派出去的子会话」分组，
  环境变量 `TDAI_MEMORY_SUBAGENT_INJECTION_ENABLED` / `TDAI_MEMORY_SUBAGENT_CAPTURE_ENABLED`。
- `/tdai-status` 现在会报告两个开关、以及**当前会话是不是子 agent 会话**（含委派深度与父会话），
  用来解释"开关明明开着却什么都没注入"。
- 子会话里调 `tdai_knowledge_call` 会得到可解释的提示（"本会话是子 agent 会话，读侧已降级"），
  而不是容易被误解成配置问题的"当前会话没有绑定团队知识资源"。

#### 文档

- README 拆成英文（`README.md`）与中文（`README_CN.md`）两个版本。
- 新增 `docs/prompt-design.zh-CN.md`：讲清本插件的提示词优化思路、缓存视角下的风险
  （含"装别的插件会改提示词、导致前缀缓存失效"），以及尚未解决的潜在问题。
- `docs/prompt-design.zh-CN.md` §3.4 记录子 agent 会话的实测账（含缓存对比），
  并在 §0 / §5 的自检清单里加入"子会话会不会继承这段内容"这一问。
- README 双语版都新增了「子 agent 会话」小节与两个新开关的 env 条目。
- `docs/prompt-injection-redesign.md` 保留为施工图（含全部决策记录与引用出处）。

### 测试

`npm test` 覆盖 16 个测试文件 + 14 处 `node --check`，全部通过（≈3s，无网络依赖；
涉及网关的两个用例起本地 HTTP 服务）。新增/接入的测试与它们锁定的行为：

| 测试文件 | 锁定的行为 | 类型 |
| --- | --- | --- |
| `test/smoke.test.mjs` | 各渲染纯函数的基本契约（含"不再注入 agent.prompt"） | 契约 |
| `test/load.test.mjs` | 10 个工具 / sections / 命令注册；`execute.length >= 2`；面板字段 ↔ `SCHEMA_KEYS`；**配置键 ↔ `cordis.patch.yml` env 透传** | 契约 + 回归护栏 |
| `test/recall.test.mjs` | pre-step 防御兜底、独立 plugin 消息形态、真人消息零改动、不阻塞主链路、空 messages 不注入 | 回归护栏 |
| `test/assets-budget.test.mjs` | 资产总预算封顶 / 失败冷却 / refresh 破冷却 / 并发幂等 / dispose 清理 / 知识地址改写 | 回归护栏 |
| `test/gateway-timeout.test.mjs` | 真 HTTP 卡死时 pre-step 与资产加载都有界返回；慢但可用时照常召回 | 回归护栏 |
| `test/sections.test.mjs` | section 注入端到端装配、开关降级 | 契约 |
| `test/section-registry.test.mjs` | 分带 / order 唯一 / 不占 DSH 保留 order / 占位 / context 通道 | 契约 + 回归护栏 |
| `test/capture-filter.test.mjs` | `source` 主判据、按块剥离兜底、缺 source 降级、模型消息必须保留 | 回归护栏 |
| `test/capture-normalize.test.mjs` | reasoning 丢弃 / L0 折叠 / skill 5-role / 失败轮不回流 | 回归护栏 |
| `test/tools-render.test.mjs` | `render(args, value)` 契约、拒绝文案可达、输出 schema 一致 | 回归护栏 |
| `test/knowledge-skill.test.mjs` | runtime skill 注册 / 描述路由 / 正文完整 / 幂等 / fail-open / cordis inject 语义 / 路由块瘦身 | 回归护栏 |
| `test/knowledge-tools.test.mjs` | 越权拒绝 / 参数透传 / `isError` 语义 / 缺参 / fail-open / schema / 会话解析 | 回归护栏 |
| `test/settings-card.test.mjs` | 字段 ↔ schema 一致、数值归一化、身份判定、**`client.js` 与 `client.card.tsx` 同源** | 回归护栏 |
| `test/settings-card-render.test.mjs` | 面板分组 / 条数上限输入框 / 依赖置灰矩阵 / 身份告警 | 契约 |
| `test/subagent.test.mjs` | 子会话判定、system 不注入、L1 不召回、不预热资产、不回流、知识工具可解释；**每个用例成对断言父会话照旧** | 回归护栏 |
| `test/prompt-budget.test.mjs` | 各注入块字节数硬上界（`tdai:knowledge-tools` ≤ 600 等）+ 软基线不增长 | 契约 |

**自动化测试覆盖不到的部分**（如实记录）：

- 召回块在 Web 前端的"一行折叠上下文注入"渲染（`form: 'notice'` → `ContextInjectionRow`）
  由 DSH 客户端实现，本仓库无法覆盖；本仓库只断言消息形态与 `source` 字段。
- 前缀缓存（prompt cache）的实际命中由服务端决定，测试只能保证"同一会话内渲染出的字节稳定"
  （`test/prompt-budget.test.mjs`）。命中数本身是可观测的：宿主把上游缓存字段归一化进 usage
  （DeepSeek 走 `prompt_cache_hit_tokens`），挂在 `assistant/message` 事件的
  `usage.cacheReadTokens` / `inputTokens` 上，会话日志里可读。插件的**代码**目前不读它——
  那属于 §"潜在问题"里的待办。
- 借入资产（`chat_memory-*` 绑定解析）与 meta 面依赖真实 MemoryCore 数据，
  测试里用夹具替代。

### 未发布 / 已知限制

- 设置面板里 `apiKeyEnv` / `l2Limit` / `timeoutMs` / `recallTimeoutMs` / `assetLoadBudgetMs` /
  `assetRetryCooldownMs` **刻意不上面板**（面板只放日常会调的项；`apiKeyEnv` 是"环境变量名"而不是
  凭据本身，放进面板只会让人把密钥误填进一个期望变量名的格子），只能用 env 配置。
  这六个键 = `lib/settings.mjs` 的 `PATCH_ONLY_KEYS`。
- `lib/capture.mjs` 的 `INJECTED_MARKERS` 只用于文档化与测试断言（真正的剔除逻辑在
  `lib/text.mjs` 的 `stripInjectedBlocks`），运行时不读它；`capture-filter` 用例 6
  断言"清单里的每个标记都必须真能被剥掉"。
- `docs/prompt-injection-redesign.md` §9 决策表第 4 行仍写着"L1 召回改成 prepend 语义"，
  该决定已在 §11 回退，**以 §11 为准**。
- ~~工具 schema 尚未纳入 prompt 预算~~ → **已覆盖**（[Unreleased] 改动）：`test/prompt-budget.test.mjs`
  按「逐项 name+description+parameters 序列化字节」写入 baseline 等值断言（14 个工具实测 9165 B），
  另有 10000 B 政策上界与变异验证。旧数「10 个 ≈6446 字节」是 0.6.1 的口径，已作废。
- 子 agent 降级**不含工具**：10 个只读工具在子会话里仍然注册（约 6446 字节 schema）。
  要连工具一起对子 agent 收紧，用 DSH 原生的 `dsh-tool-subagent` 的 `toolFilter`
  （`tools.restrict()`）—— 那是部署级选择，且会让前缀在最前面分叉。

---

## [0.3.0] 及更早

0.3.0 之前的内容没有单独的 CHANGELOG 记录。历史版本可通过
`git log --oneline` 与 `git show <commit>` 查看；首个公开提交为
`e9ccc27 version 0.0.3`。
