# 提示词排版对齐 · 收口验收记录（2026-12）

> **验收对象**：`docs/prompt-layout-alignment.zh-CN.md` §6 施工单（排版对齐 + 单一 tdai agent + 回流过滤双写 + 测试与文档）。
> **验收依据**：同文档 §8「验收」的命令、静态断言、实机块顺序与组合矩阵；以及 R5（t24）/R6（t12）的复核结论。
> **验收时间**：2026-12-09（+08）。**R6 修订**：2026-12-09 17:4x（t25，只改本文件）。
> **环境**：Node v24.22.2，仓库 `/mnt/d/workspace/github/dsh-tdai-memory-plugin`。
> **工作树**：本轮改造尚未提交（`git status` 有 lib/、test/、docs/ 等未提交改动，均属本团队各施工席）；本文件由 T11 新建、T25 修订，**未改** `lib/**`、`test/**`、`README*`、`CHANGELOG.md`、`package.json`、规格文档。

---

## 0. 结论（**有条件通过 / 待终审**）

**本文件不主张「全部通过」或「已交付」。** 装配层的命令、静态断言与六情形矩阵都已跑通并留了可复现命令；但下面三个条件未闭合，整体只能判「有条件通过 / 待终审」，正式 pass 需复核席对本修订版重跑后给出。

| 项 | 结果 |
|---|---|
| `npm test` | **通过**，exit=0，25 个测试文件全绿；23 行含 `passed`（22 个测试文件 + secret scan，另 3 个文件用 `OK`/`ok` 措辞） |
| `node scripts/check-secrets.mjs` | **通过**，`79 个已跟踪文件，未发现凭据（26 行按白名单跳过）` |
| §8 静态断言（4 组） | **通过**（旧标签排除 text/capture 后 0 行、借入链 0 行、`renderPreamble` 定义/调用各 1、`<profile|owner="self"|imported_from` 0 行） |
| 块顺序（519–523 + persona + 消息尾部） | **已验**（装配层，见 §4） |
| 各块字节（5 段合计 6157 B） | **已验**（`prompt-budget` 实测，见 §5） |
| 组合矩阵六情形 | **6/6 已验**，每条都有可粘贴运行的命令与真实输出（§6.2） |
| 规格 §7 映射 | **已逐条对上**（§7：2 处有意偏离 + 3 条已知边缘 + 其余风险） |
| 上游状态 | **R5（t24）终态 needs_revision**；其残留由 captain 声明修正（未做版本间 diff）；`client.js` 字符串差集、`lib/assets.mjs` 与 `lib/recall.mjs` 的「只改注释」均**未独立验证**（§0.2） |
| 未闭合 | 2 项（§11），不计入「已完成」 |

### 0.1 三个条件（未闭合，不得写成通过）

1. **上游 R5（t24）终态是 `needs_revision`，不是 pass。** 其唯一残留是 `lib/recall.mjs:10` 流程注释里的旧小写标签 `<tdai_recalled_l1_memories>`。**据 captain 报告**：captain 按用户授权直接把注释里的小写 `l1` 改为大写 `L1`；文件字节数 **25605 不变**、revision `a120d231` → `f62688e1`。**本文件没有做版本间 diff 比对**，因此「逻辑未动」是 **captain 的声明，不是独立验证结论**；本轮只独立确认「当前文件第 10 行为大写 `<tdai_recalled_L1_memories>`、size=25605」。若要写成「已证实」，需提供旧版可校验快照并由复核席逐字比较。
2. **`client.js` 的字符串差集没有被独立复核验证过。** 复核席（t24）只做到「当前源码内存重建与 `client.js` 文件一致（SHA 相同）」，没有独立重建旧版 bundle 去比字面量差集；因此「除指定 hint 外无其他字符串新增」**标为未验证**，不能写成已验证。
3. **`lib/assets.mjs` 老版本正文未保留。** 该文件的「只改注释」无法通过前后文本对比独立证明；本轮只能确认当前文件不含借入解析符号（§3 第 2 行），**「只改注释」标为未验证**。与第 1 条的 `lib/recall.mjs` **同口径**：两处「仅注释」都只有 captain 的声明、没有版本间 diff，均标**未独立验证**。

> 一条纪律：**修复一行注释 ≠ 完整复核通过**。上面第 1 条只说明「已知残留被就地修正」，不改变 R5 的 `needs_revision` 终态；正式 pass 仍需复核席重跑。

### 0.2 上游状态一览

| 上游 | 终态 | 说明 |
|---|---|---|
| R5 / t24（文档与文案复核） | **needs_revision** | 三个已有文案修复、版本与预算、§8 指定四组静态断言均通过、npm test exit 0；残留 `lib/recall.mjs:10` 注释大小写，**captain 声明已修正（未做版本间 diff，见 §0.1①）** |
| R6 / t12（终审 T11） | **needs_revision** | 指出本文件缺可复现矩阵命令、fixture 字符数错误、§7 映射不完整、R5/t24 未闭合——本修订版逐条处理（§6.2 / §1 / §7 / §0） |
| `client.js` 字符串差集 | **未验证** | 见 §0.1② |
| `lib/assets.mjs` / `lib/recall.mjs`「只改注释」 | **未独立验证** | 两处都只有声明、无版本间 diff；见 §0.1①③ |

---

## 1. 验收环境与口径

- **命令口径**：`npm test` 即 `package.json` 的 test 脚本（17 个 `node --check` + 25 个测试文件 + `scripts/check-secrets.mjs`）。
- **字节口径**：`Buffer.byteLength(text, 'utf8')`，与 `test/prompt-budget.test.mjs` 同源。
- **字符口径**：`String.length`（UTF-16 码元数，中文一字算 1）。**字符与 UTF-8 字节在本文件里分开记，不混用**。

### 1.1 预算表的 fixture（`test/prompt-budget.test.mjs`，非真实会话）

- `agent = { id:'agt-demo', name:'ARK-ALPHA', description:'旧人类留下的最后一座人工智能核心' }`（**不再进 prompt**，保留用于钉住「不渲染」）；
- `task = { id:'task-demo', name:'提示词注入改造', description:'把 proxy 的注入方式改成 DSH 原生接口', goal:'降低字节并去掉重复' }`；
- `profiles = [{ l3: { content: '# User Narrative Profile\n\n' + '画像正文。'.repeat(200) }, l2Entries: 3 条 }]`；
- `knowledge = 1 个 code-graph 资源（repo_slug=acme/repo）`。

**画像正文的字符数（R6 指出原稿写 800 是错的，已按实测改正）**：

| 量 | 值 | 怎么量的 |
|---|---:|---|
| 重复正文 `'画像正文。'.repeat(200)` | **1000 字符** | `('画像正文。'.repeat(200)).length` |
| 含标题 `# User Narrative Profile` 与两个换行 | **1026 字符** | `('# User Narrative Profile\n\n' + '画像正文。'.repeat(200)).length` |
| 同一段正文的 UTF-8 字节 | **3026 B** | `Buffer.byteLength(同字符串, 'utf8')` |
| 渲染成 `<tdai_user_L3_core_memory>` 块 | **3081 B** | 26（开标签）+ 1（换行）+ 3026 + 1（换行）+ 27（闭标签） |

复现命令：

```bash
node -e "const s='# User Narrative Profile\n\n'+'画像正文。'.repeat(200); console.log({ bodyChars: ('画像正文。'.repeat(200)).length, totalChars: s.length, rawBytes: Buffer.byteLength(s,'utf8') })"
# => { bodyChars: 1000, totalChars: 1026, rawBytes: 3026 }
```

### 1.2 矩阵的 fixture（§6.2 六个命令块用的固定夹具）

- `agentDetail = { rolePrompt: 'ROLE', rulesPrompt: 'RULES' }`、`taskDetail = { id: 'task-1' }`；
- `profiles = [{ l3: { content: 'L3-BODY' }, l2Entries: [{ path: 'scenes/a.md', summary: '场景 A' }] }]`；
- `knowledge = [{ knowledge_id:'k1', type:'code-graph', service_url:'http://kb', name:'repo 索引', repo_slug:'acme/repo' }]`。

因此矩阵里的块字节（如 `session 114`、`l3 62`、`l2 83`）与 §5 的预算表（`203`、`3081`、`353`）**不是同一组数字**——两套 fixture，属预期差异，不是矛盾。

---

## 2. 全量命令与真实输出

### 2.1 `npm test`（exit=0）

```
$ npm test; echo exit=$?
...
     387  tdai_task_list
     554  tdai_task_update
     456  tdai_task_delete
    9205  合计（14 个工具）

prompt budget tests passed
secret scan passed: 79 个已跟踪文件，未发现凭据（26 行按白名单跳过）
npm notice
npm notice New major version of npm available! 11.19.1 -> 12.2.3
npm notice Changelog: https://github.com/npm/cli/releases/tag/v12.2.3
npm notice To update run: npm install -g npm@12.2.3
npm notice
exit=0
```

- 日志 69 行（含 4 行 `npm notice`）；去掉 notice 后最后两行即 `prompt budget tests passed` 与 `secret scan passed: 79 个已跟踪文件，未发现凭据（26 行按白名单跳过）`。
- 25 个测试文件全部通过：23 行含 `passed`（22 个测试文件的通过行 + `secret scan passed`），另有 `dsbot.test.mjs` / `dsbot-context.test.mjs` / `dsbot-capture.test.mjs` 三个文件用 `OK` / `ok` 措辞。
- **与契约文字的偏差**：契约写「9165 合计 14 个工具」，实测 **9205**。原因与处置见 §10.1（T9 按 §8「行为回归」要求改了 `lib/tools.mjs` 的 description，基线已随之重存；工具数仍 14、合计仍 ≤10000 B）。

### 2.2 `node scripts/check-secrets.mjs`（exit=0）

```
$ node scripts/check-secrets.mjs
secret scan passed: 79 个已跟踪文件，未发现凭据（26 行按白名单跳过）
```

### 2.3 `node test/prompt-budget.test.mjs`（exit=0）

```
── 各块字节数（UTF-8）──
    2134  tdai:preamble
     203  tdai:session-context
    3081  tdai:user-l3
     353  tdai:user-l2
     386  tdai:knowledge-tools
    6157  合计（常驻部分）
    2202  <tdai_recalled_skills>（每轮按需，命中 3 条时的上界）
    1173  <tdai_recall_usage_principles>（C6 原则段，开关打开 + L1 非空时才注入）
    3587  知识 skill 正文（按需加载，不计入常驻）
    5128  <tdai_agent_session_context>[Your Role]/[Your Rules]（随 agent 配置变化）
     294  persona 槽指引句（SESSION_CONTEXT_POINTER；不在 blocks / 基线 / 上界里）
...
    9205  合计（14 个工具）

prompt budget tests passed
```

---

## 3. §8 静态断言（T9 完成之后重跑）

> **重跑说明**：R4 复核时旧标签断言还是 **7 行**（assets 2、commands 1、dsbot 2、subagent 1、tools 1，均注释）。T9 的注释同步完成后，本文件记录的是**重跑**结果（2026-12-09 17:25 之后；T9 对 `lib/` 的最后一次写入为 17:24:21）。

| # | §8 断言 | 命令 | 实测 | 期望 | 判定 |
|---|---|---|---|---|---|
| 1 | 旧标签只剩兼容名单里 | `grep -rn '<session_context>\|<knowledge_tools>\|<memory-tools-guide>\|<context_map>' lib/ \| grep -v 'lib/text.mjs' \| grep -v 'lib/capture.mjs'` | **无输出**（grep exit=1） | 0 行 | **通过** |
| 2 | 借入链已消失 | `! grep -rn 'resolveFixedAssetCtxs\|ctxsFor\|fromAgentIds' lib/` | exit=0（无匹配） | 0 行 | **通过** |
| 3 | `renderPreamble` 定义唯一 | `grep -c 'export function renderPreamble' lib/prompts.mjs` | `1` | 1 | **通过** |
| 4 | `renderPreamble` 调用唯一 | `grep -c 'renderPreamble(' lib/sections.mjs` | `1` | 1 | **通过** |
| 5 | 无 `<profile>` / `owner=` / `imported_from` | `! grep -rn '<profile\|owner="self"\|imported_from' lib/` | exit=0（无匹配） | 0 行 | **通过** |

原始输出：

```
$ grep -rn '<session_context>\|<knowledge_tools>\|<memory-tools-guide>\|<context_map>' lib/ | grep -v 'lib/text.mjs' | grep -v 'lib/capture.mjs'
（无输出，grep-exit=1）

$ ! grep -rn 'resolveFixedAssetCtxs\|ctxsFor\|fromAgentIds' lib/ ; echo exit=$?
exit=0

$ grep -c 'export function renderPreamble' lib/prompts.mjs
1
$ grep -c 'renderPreamble(' lib/sections.mjs
1

$ ! grep -rn '<profile\|owner="self"\|imported_from' lib/ ; echo exit=$?
exit=0
```

**口径说明（见 §7.2 第 3 条）**：`lib/text.mjs` 与 `lib/capture.mjs` 按规格 §5「回流过滤双写」**必须**保留旧标签（历史会话兜底）。实测全 `lib/` 命中 **10 行 = text.mjs 6 + capture.mjs 4 + 其余 0**，所以 §8 的「0 行」只能按**排除这两个文件**的口径判：

```
$ grep -rn '<session_context>\|<knowledge_tools>\|<memory-tools-guide>\|<context_map>' lib/ | wc -l
10
$ grep -c '<session_context>\|<knowledge_tools>\|<memory-tools-guide>\|<context_map>' lib/text.mjs
6
$ grep -c '<session_context>\|<knowledge_tools>\|<memory-tools-guide>\|<context_map>' lib/capture.mjs
4
$ grep -rn '<session_context>\|<knowledge_tools>\|<memory-tools-guide>\|<context_map>' lib/ | grep -v 'lib/text.mjs' | grep -v 'lib/capture.mjs' | wc -l
0
```

---

## 4. 块顺序

### 4.1 system 段（`SECTION_ORDERS`，`lib/sections.mjs:72-92`）

| order | 段名 | 角色 | 备注 |
|---|---|---|---|
| 0 | `deployment:persona-prefix` | DSH 部署段，本插件**只改文本**不注册 | 只放 `SESSION_CONTEXT_POINTER`（294 B） |
| **519** | `tdai:preamble` | 开篇总纲（无标签） | 按能力面裁剪 |
| **520** | `tdai:session-context` | `<tdai_agent_session_context>` | `[Your Role]` / `[Your Rules]` / `[Task]` |
| **521** | `tdai:user-l3` | `<tdai_user_L3_core_memory>` | 裸标签块 |
| **522** | `tdai:user-l2` | `<tdai_user_L2_scene_index>` | 裸标签块 |
| **523** | `tdai:knowledge-tools` | `<tdai_knowledge_tools>` | 默认关（`knowledgeEnabled`） |
| 560 | `tdai:state` | context 通道（user 角色消息） | **不在 system 段带**，与 519–523 分表 |

**实测（§6.2 情形 1 的输出）**：

```
order = tdai:preamble > tdai:session-context > tdai:user-l3 > tdai:user-l2 > tdai:knowledge-tools
```

`test/section-registry.test.mjs` 另硬断言 `[519,520,521,522,523]` 连号、`stateContext === 560`，并断言端到端顺序 `persona(0) < plan:policy(500) < preamble(519) < session(520) < L3(521) < L2(522) < knowledge(523) < team:policy(600) < tool:read(1000)`。

### 4.2 消息尾部（`agent/pre-step`，`lib/recall.mjs:421`）

```
const blocks = [principlesBlock, l1Block, skillBlock].filter(Boolean)   // lib/recall.mjs:421
...
content: [{ type: 'text', text: blocks.join('\n\n') }]                  // lib/recall.mjs:251
```

顺序：`<tdai_recall_usage_principles>`（可选，默认关）→ `<tdai_recalled_L1_memories>` → `<tdai_recalled_skills>`；三条块同处**一条** plugin 消息（`form:'notice'`）。由 `test/recall.test.mjs` 用例 24（原则段在 L1 之前）与用例 11（L1 在 skills 之前）钉住。

### 4.3 判定

- system 段顺序：**已验**（§6.2 情形 1 命令 + 注册表单测）。
- 消息尾部顺序：**已验**（源码常量 + 两个单测用例）。
- **真实会话的一次 `request/header` 未实测** → 见 §11 未闭合①。

---

## 5. 各块实测字节与字节账

### 5.1 块级字节表（fixture 见 §1.1；单位一律 UTF-8 字节）

| 块 | 改造前 | 改造后 | Δ | 说明 |
|---|---:|---:|---:|---|
| `tdai:preamble`（总纲） | — | **2134** | **+2134** | 与规格 §4.0「最终文本」程序化比对 `identical: true` |
| `tdai:session-context`（身份） | 281 | **203** | **−78** | 删 `[Agent]`（id/name/description 不再注入）；标签名变长 +24 |
| `tdai:profile-memory` → `tdai:user-l3` | 4547（整块） | **3081** | — | 拆块后 L3 单块（正文 1000 字符 / 1026 含标题 / 原始 3026 B，见 §1.1） |
| 　→ `tdai:user-l2` | — | **353** | — | 拆块后 L2 单块 |
| 　画像小计 | 4547 | **3434** | **−1113** | 去掉两层包裹（`<tdai_profile_memory>` + `<profile owner>`）+ 两份 429（OVERVIEW / guide） |
| `tdai:knowledge-tools` | 364 | **386** | **+22** | 措辞改「与用户个人档案和个人记忆无关」（§4.4） |
| `(context-map)` | 691 | 0 | **−691** | 职责并入总纲 |
| `(memory-tools-guide)` | 429 | 0 | **−429** | 职责并入总纲（其文本原本也含在 profile-memory 内，见 5.3） |
| **5 段合计（不含 persona）** | **5883** | **6157** | **+274** | **不是变小** |
| persona 槽指引句 | 222 | **294** | **+72** | `SESSION_CONTEXT_POINTER`；不进 blocks / 上界 / 基线 |
| **含 persona 合计** | **6105** | **6451** | **+346** | — |

### 5.2 字节账（三种口径，别混加）

1. **职责文本口径（规格 §0 用的口径）**：删 `context-map` 691 + `<memory-tools-guide>` 429 + `OVERVIEW_TEXT` 429 = **1549**，新增总纲 **2134** → 净 **+585 B**。
2. **块级口径**：5883 → 6157 = **+274 B**（+585 之后又省下画像包裹 255、身份 `[Agent]` 78，并付出知识措辞 22）。
3. **含 persona 口径**：6105 → 6451 = **+346 B**（再 +72）。

**因此本轮不得表述为「整体变小」**：总纲把三处分散职责合并后，文本本身是**净增 585 B**；块级之所以只增 274 B，是因为画像拆块同时去掉了两层包裹与两份重复文案。真正的收益是**职责单一、标签统一、单身份**，不是字节下降。

### 5.3 旧基线表「−155」的来历（避免误读）

旧基线文件把 `(memory-tools-guide)` 429 **单列一次**，同时该文本又包含在 `tdai:profile-memory` 4547 里 → 旧基线合计 6312 对同一段文本**重复计了 429**。按物理块算应为 5883。故：

- 基线表：6312 → 6157 = **−155**（含重复计数，仅作历史对照）；
- 物理块级：5883 → 6157 = **+274**（本文件 §5.1 采用此口径）。

---

## 6. 组合矩阵（§8「五个开关 × 三种会话」）

验证方式：**内存中的 mock 宿主**（真实 `registerSections` / `buildRenderers` / `preambleFaces` / `subagentReadPolicy`，假 assets 与假 client）。六种情形**各自有一段可直接粘贴运行的命令**（§6.2），每条都带 `node:assert` 断言与真实输出；读者在仓库根目录逐段粘贴即可复现。

### 6.1 六情形结果

| # | 情形 | 期望（§8） | 实测（§6.2 输出） | 判定 |
|---|---|---|---|---|
| 1 | 普通会话，全开 | 总纲完整；5 个块按序出现 | `order = preamble > session > l3 > l2 > knowledge`；`preamble 2134`、`session 114`、`l3 62`、`l2 83`、`knowledge 386` | **已验** |
| 2 | `sessionContextEnabled=false` | 无身份块、无 persona 指引句；总纲仍含记忆段落与工具说明 | `preamble 1830`、`session 0`、`l3 62`；preamble 无「你的身份、角色与规则写在」、有「记忆分四层」 | **已验** |
| 3 | `profileMemoryEnabled=false`、`recallEnabled=true` | 无 L3/L2；总纲仍在（记忆面开着） | `preamble 2134`、`l3 0`、`l2 0`；preamble 有「记忆分四层」 | **已验** |
| 4 | 子会话（默认策略） | 无身份、无记忆、无总纲里的记忆段落；知识块与工具照常 | policy=`{subagent:true,inherit:false,identity:false,memory:false,skills:false,knowledge:true}`；`preamble 323`、`session 0`、`l3 0`、`knowledge 386` | **已验** |
| 5 | Bot 会话（lean：identity=false、memory=false、skills=true） | 总纲退化为「skills 一行 + 工具说明」；无身份、无 L3/L2 | `preamble 320`、`session 0`、`l3 0`、`knowledge 0`；preamble 有 skills 行、无记忆段落/身份段 | **已验** |
| 6 | 资产拉取失败 | 各块降级为空；总纲不受影响 | `preamble 2134`、`session 0`、`l3 0`、`l2 0`、`knowledge 0` | **已验** |

> **未验部分（每一行都适用）**：以上都是**装配层**结果。真实会话的 `request/header`、以及模型是否服从总纲的软约束（「以当前事实为准」「不要编造」等），本轮**没有测**——见 §11 未闭合①。

### 6.2 六段可粘贴复现命令（在仓库根目录逐段执行）

> **复核方式（本轮修订）**：复核席以**自己的等效 mock** 复现字节（独立性纪律不允许它执行被审任务的脚本）；这些命令块的**可粘性**由文档作者抽段执行并贴输出证明（见下方每段「实际输出」）。
>
> 每段都是完整脚本：自带 fixture、假宿主、`node:assert` 断言与输出；**没有省略号占位**。下面的「实际输出」是本次粘贴运行的真实结果。

#### 情形 1：普通会话，全开

```bash
node --input-type=module - <<'EOF'
import assert from 'node:assert'
import { registerSections } from './lib/sections.mjs'

const cfg = { enabled: true, recallEnabled: true, injectionEnabled: true, sessionContextEnabled: true, profileMemoryEnabled: true, agentPromptEnabled: true, skillsEnabled: true, knowledgeEnabled: true, serviceId: 'svc', teamId: 't', agentId: 'a', userId: 'u' }
const asset = {
  agentDetail: { rolePrompt: 'ROLE', rulesPrompt: 'RULES' },
  taskDetail: { id: 'task-1' },
  profiles: [{ l3: { content: 'L3-BODY' }, l2Entries: [{ path: 'scenes/a.md', summary: '场景 A' }] }],
  knowledge: [{ knowledge_id: 'k1', type: 'code-graph', service_url: 'http://kb', name: 'repo 索引', repo_slug: 'acme/repo' }],
}
const sections = new Map()
let listener
const ctx = {
  systemPrompt: { section: (s) => { sections.set(s.name, s) }, context: () => {} },
  on: (ev, cb) => { if (ev === 'system-prompt/assemble') listener = cb },
  inject: () => () => {},
}
registerSections(ctx, { readEnabled: () => true, config: cfg, assets: { ensure: async () => null, peek: () => asset }, log: () => {} })
const session = { id: 's1' }
const assembly = { sections: [...sections.values()].sort((a, b) => a.order - b.order).map((s) => ({ name: s.name, text: '' })), contexts: [], tools: [], variables: {} }
const out = await listener(assembly, { agent: { session } }, async () => assembly)
const text = (n) => out.sections.find((s) => s.name === n)?.text ?? ''
const bytes = (s) => Buffer.byteLength(s, 'utf8')
console.log('order =', out.sections.map((s) => s.name).join(' > '))
console.log('bytes =', { preamble: bytes(text('tdai:preamble')), session: bytes(text('tdai:session-context')), l3: bytes(text('tdai:user-l3')), l2: bytes(text('tdai:user-l2')), knowledge: bytes(text('tdai:knowledge-tools')) })
assert.equal(bytes(text('tdai:preamble')), 2134)
assert.ok(text('tdai:preamble').includes('- `<tdai_knowledge_tools>`'))
assert.ok(text('tdai:session-context').startsWith('<tdai_agent_session_context>'))
assert.ok(text('tdai:user-l3').includes('L3-BODY'))
assert.ok(text('tdai:user-l2').includes('scenes/a.md'))
assert.ok(text('tdai:knowledge-tools').startsWith('<tdai_knowledge_tools>'))
console.log('scenario 1 OK')
EOF
```

实际输出：

```
order = tdai:preamble > tdai:session-context > tdai:user-l3 > tdai:user-l2 > tdai:knowledge-tools
bytes = { preamble: 2134, session: 114, l3: 62, l2: 83, knowledge: 386 }
scenario 1 OK
```

#### 情形 2：`sessionContextEnabled=false`

```bash
node --input-type=module - <<'EOF'
import assert from 'node:assert'
import { registerSections } from './lib/sections.mjs'

const cfg = { enabled: true, recallEnabled: true, injectionEnabled: true, sessionContextEnabled: false, profileMemoryEnabled: true, agentPromptEnabled: true, skillsEnabled: true, knowledgeEnabled: true, serviceId: 'svc', teamId: 't', agentId: 'a', userId: 'u' }
const asset = {
  agentDetail: { rolePrompt: 'ROLE', rulesPrompt: 'RULES' },
  taskDetail: { id: 'task-1' },
  profiles: [{ l3: { content: 'L3-BODY' }, l2Entries: [{ path: 'scenes/a.md', summary: '场景 A' }] }],
  knowledge: [{ knowledge_id: 'k1', type: 'code-graph', service_url: 'http://kb', name: 'repo 索引', repo_slug: 'acme/repo' }],
}
const sections = new Map()
let listener
const ctx = {
  systemPrompt: { section: (s) => { sections.set(s.name, s) }, context: () => {} },
  on: (ev, cb) => { if (ev === 'system-prompt/assemble') listener = cb },
  inject: () => () => {},
}
registerSections(ctx, { readEnabled: () => true, config: cfg, assets: { ensure: async () => null, peek: () => asset }, log: () => {} })
const session = { id: 's1' }
const assembly = { sections: [...sections.values()].sort((a, b) => a.order - b.order).map((s) => ({ name: s.name, text: '' })), contexts: [], tools: [], variables: {} }
const out = await listener(assembly, { agent: { session } }, async () => assembly)
const text = (n) => out.sections.find((s) => s.name === n)?.text ?? ''
const bytes = (s) => Buffer.byteLength(s, 'utf8')
console.log('bytes =', { preamble: bytes(text('tdai:preamble')), session: bytes(text('tdai:session-context')), l3: bytes(text('tdai:user-l3')) })
assert.equal(bytes(text('tdai:preamble')), 1830)
assert.equal(text('tdai:session-context'), '')
assert.ok(!text('tdai:preamble').includes('你的身份、角色与规则写在'))
assert.ok(text('tdai:preamble').includes('记忆分四层'))
assert.ok(text('tdai:user-l3').includes('L3-BODY'))
console.log('scenario 2 OK')
EOF
```

实际输出：

```
bytes = { preamble: 1830, session: 0, l3: 62 }
scenario 2 OK
```

#### 情形 3：`profileMemoryEnabled=false`、`recallEnabled=true`

```bash
node --input-type=module - <<'EOF'
import assert from 'node:assert'
import { registerSections } from './lib/sections.mjs'

const cfg = { enabled: true, recallEnabled: true, injectionEnabled: true, sessionContextEnabled: true, profileMemoryEnabled: false, agentPromptEnabled: true, skillsEnabled: true, knowledgeEnabled: true, serviceId: 'svc', teamId: 't', agentId: 'a', userId: 'u' }
const asset = {
  agentDetail: { rolePrompt: 'ROLE', rulesPrompt: 'RULES' },
  taskDetail: { id: 'task-1' },
  profiles: [{ l3: { content: 'L3-BODY' }, l2Entries: [{ path: 'scenes/a.md', summary: '场景 A' }] }],
  knowledge: [{ knowledge_id: 'k1', type: 'code-graph', service_url: 'http://kb', name: 'repo 索引', repo_slug: 'acme/repo' }],
}
const sections = new Map()
let listener
const ctx = {
  systemPrompt: { section: (s) => { sections.set(s.name, s) }, context: () => {} },
  on: (ev, cb) => { if (ev === 'system-prompt/assemble') listener = cb },
  inject: () => () => {},
}
registerSections(ctx, { readEnabled: () => true, config: cfg, assets: { ensure: async () => null, peek: () => asset }, log: () => {} })
const session = { id: 's1' }
const assembly = { sections: [...sections.values()].sort((a, b) => a.order - b.order).map((s) => ({ name: s.name, text: '' })), contexts: [], tools: [], variables: {} }
const out = await listener(assembly, { agent: { session } }, async () => assembly)
const text = (n) => out.sections.find((s) => s.name === n)?.text ?? ''
const bytes = (s) => Buffer.byteLength(s, 'utf8')
console.log('bytes =', { preamble: bytes(text('tdai:preamble')), l3: bytes(text('tdai:user-l3')), l2: bytes(text('tdai:user-l2')) })
assert.equal(bytes(text('tdai:preamble')), 2134)
assert.equal(text('tdai:user-l3'), '')
assert.equal(text('tdai:user-l2'), '')
assert.ok(text('tdai:preamble').includes('记忆分四层'))
console.log('scenario 3 OK')
EOF
```

实际输出：

```
bytes = { preamble: 2134, l3: 0, l2: 0 }
scenario 3 OK
```

#### 情形 4：子会话（默认策略）

```bash
node --input-type=module - <<'EOF'
import assert from 'node:assert'
import { registerSections } from './lib/sections.mjs'
import { subagentReadPolicy } from './lib/subagent.mjs'

const cfg = { enabled: true, recallEnabled: true, injectionEnabled: true, sessionContextEnabled: true, profileMemoryEnabled: true, agentPromptEnabled: true, skillsEnabled: true, knowledgeEnabled: true, serviceId: 'svc', teamId: 't', agentId: 'a', userId: 'u' }
const asset = {
  agentDetail: { rolePrompt: 'ROLE', rulesPrompt: 'RULES' },
  taskDetail: { id: 'task-1' },
  profiles: [{ l3: { content: 'L3-BODY' }, l2Entries: [{ path: 'scenes/a.md', summary: '场景 A' }] }],
  knowledge: [{ knowledge_id: 'k1', type: 'code-graph', service_url: 'http://kb', name: 'repo 索引', repo_slug: 'acme/repo' }],
}
const session = { id: 's-child', header: { id: 's-child', parentSession: 's-parent', origin: 'subagent', delegationDepth: 1 } }
const policy = subagentReadPolicy(cfg, session)
const sections = new Map()
let listener
const ctx = {
  systemPrompt: { section: (s) => { sections.set(s.name, s) }, context: () => {} },
  on: (ev, cb) => { if (ev === 'system-prompt/assemble') listener = cb },
  inject: () => () => {},
}
registerSections(ctx, { readEnabled: () => true, config: cfg, assets: { ensure: async () => null, peek: () => asset }, log: () => {}, readPolicyFor: () => policy, dsbotReady: async () => {} })
const assembly = { sections: [...sections.values()].sort((a, b) => a.order - b.order).map((s) => ({ name: s.name, text: '' })), contexts: [], tools: [], variables: {} }
const out = await listener(assembly, { agent: { session } }, async () => assembly)
const text = (n) => out.sections.find((s) => s.name === n)?.text ?? ''
const bytes = (s) => Buffer.byteLength(s, 'utf8')
console.log('policy =', JSON.stringify(policy))
console.log('bytes =', { preamble: bytes(text('tdai:preamble')), session: bytes(text('tdai:session-context')), l3: bytes(text('tdai:user-l3')), knowledge: bytes(text('tdai:knowledge-tools')) })
assert.equal(bytes(text('tdai:preamble')), 323)
assert.equal(text('tdai:session-context'), '')
assert.equal(text('tdai:user-l3'), '')
assert.ok(text('tdai:knowledge-tools').startsWith('<tdai_knowledge_tools>'))
assert.ok(text('tdai:preamble').includes('- `<tdai_knowledge_tools>`'))
assert.ok(!text('tdai:preamble').includes('记忆分四层'))
console.log('scenario 4 OK')
EOF
```

实际输出：

```
policy = {"subagent":true,"inherit":false,"identity":false,"memory":false,"skills":false,"knowledge":true}
bytes = { preamble: 323, session: 0, l3: 0, knowledge: 386 }
scenario 4 OK
```

#### 情形 5：Bot 会话（lean）

```bash
node --input-type=module - <<'EOF'
import assert from 'node:assert'
import { registerSections } from './lib/sections.mjs'

const cfg = { enabled: true, recallEnabled: true, injectionEnabled: true, sessionContextEnabled: true, profileMemoryEnabled: true, agentPromptEnabled: true, skillsEnabled: true, knowledgeEnabled: false, serviceId: 'svc', teamId: 't', agentId: 'a', userId: 'u' }
const asset = {
  agentDetail: { rolePrompt: 'ROLE', rulesPrompt: 'RULES' },
  taskDetail: { id: 'task-1' },
  profiles: [{ l3: { content: 'L3-BODY' }, l2Entries: [{ path: 'scenes/a.md', summary: '场景 A' }] }],
  knowledge: [{ knowledge_id: 'k1', type: 'code-graph', service_url: 'http://kb', name: 'repo 索引', repo_slug: 'acme/repo' }],
}
const session = { id: 'bot-1' }
const policy = { subagent: false, inherit: false, bot: true, kind: 'bot', botId: 'bot-1', roomId: '', sessionId: 'bot-1', identity: false, memory: false, skills: true, knowledge: true, skillInject: true, writeback: false }
const sections = new Map()
let listener
const ctx = {
  systemPrompt: { section: (s) => { sections.set(s.name, s) }, context: () => {} },
  on: (ev, cb) => { if (ev === 'system-prompt/assemble') listener = cb },
  inject: () => () => {},
}
registerSections(ctx, { readEnabled: () => true, config: cfg, assets: { ensure: async () => null, peek: () => asset }, log: () => {}, readPolicyFor: () => policy, dsbotReady: async () => {} })
const assembly = { sections: [...sections.values()].sort((a, b) => a.order - b.order).map((s) => ({ name: s.name, text: '' })), contexts: [], tools: [], variables: {} }
const out = await listener(assembly, { agent: { session } }, async () => assembly)
const text = (n) => out.sections.find((s) => s.name === n)?.text ?? ''
const bytes = (s) => Buffer.byteLength(s, 'utf8')
console.log('bytes =', { preamble: bytes(text('tdai:preamble')), session: bytes(text('tdai:session-context')), l3: bytes(text('tdai:user-l3')), knowledge: bytes(text('tdai:knowledge-tools')) })
assert.equal(bytes(text('tdai:preamble')), 320)
assert.equal(text('tdai:session-context'), '')
assert.equal(text('tdai:user-l3'), '')
assert.equal(text('tdai:knowledge-tools'), '')
assert.ok(text('tdai:preamble').includes('- `<tdai_recalled_skills>`'))
assert.ok(!text('tdai:preamble').includes('记忆分四层'))
assert.ok(!text('tdai:preamble').includes('你的身份、角色与规则写在'))
console.log('scenario 5 OK')
EOF
```

实际输出：

```
bytes = { preamble: 320, session: 0, l3: 0, knowledge: 0 }
scenario 5 OK
```

#### 情形 6：资产拉取失败

```bash
node --input-type=module - <<'EOF'
import assert from 'node:assert'
import { registerSections } from './lib/sections.mjs'

const cfg = { enabled: true, recallEnabled: true, injectionEnabled: true, sessionContextEnabled: true, profileMemoryEnabled: true, agentPromptEnabled: true, skillsEnabled: true, knowledgeEnabled: true, serviceId: 'svc', teamId: 't', agentId: 'a', userId: 'u' }
const sections = new Map()
let listener
const ctx = {
  systemPrompt: { section: (s) => { sections.set(s.name, s) }, context: () => {} },
  on: (ev, cb) => { if (ev === 'system-prompt/assemble') listener = cb },
  inject: () => () => {},
}
registerSections(ctx, { readEnabled: () => true, config: cfg, assets: { ensure: async () => null, peek: () => undefined }, log: () => {} })
const session = { id: 's1' }
const assembly = { sections: [...sections.values()].sort((a, b) => a.order - b.order).map((s) => ({ name: s.name, text: '' })), contexts: [], tools: [], variables: {} }
const out = await listener(assembly, { agent: { session } }, async () => assembly)
const text = (n) => out.sections.find((s) => s.name === n)?.text ?? ''
const bytes = (s) => Buffer.byteLength(s, 'utf8')
console.log('bytes =', { preamble: bytes(text('tdai:preamble')), session: bytes(text('tdai:session-context')), l3: bytes(text('tdai:user-l3')), l2: bytes(text('tdai:user-l2')), knowledge: bytes(text('tdai:knowledge-tools')) })
assert.equal(bytes(text('tdai:preamble')), 2134)
assert.equal(text('tdai:session-context'), '')
assert.equal(text('tdai:user-l3'), '')
assert.equal(text('tdai:user-l2'), '')
assert.equal(text('tdai:knowledge-tools'), '')
assert.ok(text('tdai:preamble').includes('记忆分四层'))
console.log('scenario 6 OK')
EOF
```

实际输出：

```
bytes = { preamble: 2134, session: 0, l3: 0, l2: 0, knowledge: 0 }
scenario 6 OK
```

---

## 7. 规格 §7 逐条映射（设计/已知风险，**不是实现缺陷**）

> 本节把规格 §7 的「有意偏离 / 风险 / 回滚」逐条对上实现与实测状态。规格层面的设计选择与已知风险**不计入缺陷**；真正的实现缺口只在 §8（且已由 T5 修复）。

### 7.1 两处有意偏离

| # | 规格 §7 的有意偏离 | 实现落点 | 实测 / 状态 |
|---|---|---|---|
| 1 | **不含 `[Your Identity]` / 凭据**：目标排版把「你和 Memory 交互时的凭据」放进身份块，本插件有意不注入 | `renderSessionContext`（`lib/prompts.mjs`）只输出 `[Your Role]` / `[Your Rules]` / `[Task]`；凭据留在进程内由原生工具携带（`lib/tools.mjs`） | **已验（静态）**：证据是 `test/smoke.test.mjs` 的断言 `!block.includes('agt-1') && !block.includes('Coder') && !block.includes('agent-description-marker')`（身份块不含 agent id/name/description）。**§6.2 情形 1 的 fixture 不含 agent 元数据，不能作为该论断的证据**（原文引用有误，已改）；「模型行为上不需要凭据」属线上行为，**未验**（§11①） |
| 2 | **标签不带 `owner` / `agent_id` 属性**：单 agent 后归属没有第二方 | L3/L2 裸标签块（`renderUserL3` / `renderUserL2`）不拼任何属性；L1 行无 `self`/`from` | **已验**：`! grep -rn '<profile\|owner="self"\|imported_from' lib/` → 0 行（§3 第 5 行）；`test/smoke.test.mjs` 断言 L3/L2 无 `<profile`、L1 无 `[self`/`[from` |

### 7.2 三条已知边缘

| # | 已知边缘 | 实测 | 状态 |
|---|---|---|---|
| 1 | **身份段指向空块**：`agentPromptEnabled=false` 且无 taskId 时，`<tdai_agent_session_context>` 为 `''`，而总纲仍说「你的身份、角色与规则写在 `<tdai_agent_session_context>` 块里」 | 本轮实跑：`session-context = ""`、`preamble 含身份段 = true`、`preamble bytes = 2032`（命令见下） | **已知边缘、本轮不修**（§4.0 裁剪规则的字面结果；好处是资产拉取失败时总纲不受影响）。见 §11 未闭合② |
| 2 | **L1 无 score 时省略方括号**：规格未写该分支，实现按「不产生空标记」处理 | 本轮实跑：`1. [rule] [src=549d·n=1] no score`，`含空方括号 = false` | **已验**（`test/smoke.test.mjs` 同断言） |
| 3 | **§8 旧标签断言的口径**：从「全仓零命中」澄清为「排除 `lib/text.mjs` 与 `lib/capture.mjs`」——规格 §5 要求这两个文件保留旧名做历史兜底 | 全 `lib/` 命中 **10 行 = text.mjs 6 + capture.mjs 4 + 其余 0**；排除后 **0 行**（§3 末尾原始输出） | **已验**（口径已在 §3 写明） |

边缘 1 的复现命令与输出：

```bash
node --input-type=module - <<'EOF'
import { registerSections } from './lib/sections.mjs'
const cfg = { enabled: true, recallEnabled: true, injectionEnabled: true, sessionContextEnabled: true, profileMemoryEnabled: true, agentPromptEnabled: false, skillsEnabled: true, knowledgeEnabled: false, serviceId: 'svc', teamId: 't', agentId: 'a', userId: 'u' }
const asset = { agentDetail: { rolePrompt: 'ROLE', rulesPrompt: 'RULES' }, taskDetail: null, profiles: [{ l3: { content: 'L3-BODY' }, l2Entries: [] }], knowledge: [] }
const sections = new Map(); let listener
const ctx = { systemPrompt: { section: (s) => { sections.set(s.name, s) }, context: () => {} }, on: (ev, cb) => { if (ev === 'system-prompt/assemble') listener = cb }, inject: () => () => {} }
registerSections(ctx, { readEnabled: () => true, config: cfg, assets: { ensure: async () => null, peek: () => asset }, log: () => {} })
const session = { id: 's1' }
const assembly = { sections: [...sections.values()].sort((a, b) => a.order - b.order).map((s) => ({ name: s.name, text: '' })), contexts: [], tools: [], variables: {} }
const out = await listener(assembly, { agent: { session } }, async () => assembly)
const text = (n) => out.sections.find((s) => s.name === n)?.text ?? ''
console.log('session-context =', JSON.stringify(text('tdai:session-context')))
console.log('preamble 含身份段 =', text('tdai:preamble').includes('你的身份、角色与规则写在'))
console.log('preamble bytes =', Buffer.byteLength(text('tdai:preamble'), 'utf8'))
EOF
```

实际输出：

```
session-context = ""
preamble 含身份段 = true
preamble bytes = 2032
```

### 7.3 其余风险（规格 §7）与状态

| 规格 §7 的风险 | 状态 |
|---|---|
| 标签改名会打穿**一次**前缀缓存（首个请求全价） | 设计上一次性；**未实测真实计费**（线上行为，见 §11①） |
| L3/L2「不是自传」提示从块内挪到总纲：总纲被裁剪时必须仍渲染记忆段落 | **已验**：§6.2 **情形 2**（`sessionContextEnabled=false`：身份段与身份行消失，preamble **1830 B** 仍含「记忆分四层」）——这正是规格 §7 说的「memory 面开、身份面关」组合；`test/sections.test.mjs` 5b 同断言。情形 3 另覆盖 L3/L2 关闭时总纲仍在（2134 B） |
| `[Agent]` 删除后模型是否还知道 agent 名 | **部分已验，原结论已撤回**：插件不再**通过 `[Agent]` 字段**注入 id/name/description（`test/smoke.test.mjs` 断言身份块不含这些字段）。但「模型不再知道 agent 名」这句话不成立——复核席用 `renderSessionContext({name:'Coder',rolePrompt:'You are Coder.'})` 证明名字仍可经**角色正文**出现；而角色正文里写不写名字取决于用户填的 role prompt，属无法枚举的输入，因此「模型不知道 agent 名」标**未验证**。 |
| 借入下线是 breaking（有借入配置的环境会少掉那部分资产） | **已验（静态）**：借入链 grep 0 行（§3 第 2 行）；`assets` 无 `ctxs`（`test/assets-budget.test.mjs` 用例 11） |
| 仓库外脚本 grep 旧标签名会失效 | **未验**（仓库外，不在本轮范围） |
| 回滚方案（`git revert` 同一 commit） | 文档层面已写；**未演练** |

---

## 8. 施工期发现（两项，均由 T5 修复）

| # | 发现 | 证据（file:line） | 影响 | 修复 |
|---|---|---|---|---|
| ① | `<knowledge_tools>` **此前不在任何剥离名单**里（`lib/text.mjs` 的两组正则、`lib/capture.mjs` 的 `INJECTED_MARKERS` 都没有它） | `git show HEAD:lib/text.mjs \| grep -c knowledge_tools` = **0**；本轮新增 `lib/text.mjs:110`（成对）、`:137`（截断残块）、`lib/capture.mjs:88`（marker） | 旧读侧知识块一旦回流（prepend 形态 / 无 `source` 的外部写入），会被当成用户原话写进 L0 | T5（`lib/text.mjs`、`lib/capture.mjs`）补入名单 |
| ② | capture 前缀兜底的字符类原为 `[a-z0-9_]`，**含大写段的标签**（`tdai_user_L3_core_memory` / `tdai_recalled_L1_memories`）会整块漏剥 | `lib/capture.mjs:136-138`：注释「只写 `[a-z0-9_]` 时前缀兜底对新标签整块失效」，现为 `[A-Za-z0-9_]`；HEAD 里该正则尚不存在，旧写法见 T5 交付 t3 | 前缀兜底对三个含大写的新标签失效，等于只剩逐条清单 | T5 放开字符类 |

> 两项都属**改造过程中才暴露的既有缺口**，不是本次排版改造引入的回归。

---

## 9. 流程事实（不是实现缺陷）

1. **R2 首轮退回**：退回理由是「不可判定的归因要求」——要求实现席证明自己**没有**改过某些文件的历史，这在没有基线快照的前提下不可判定；改判据后通过。
2. **R3 二轮退回**：退回原因是 **captain 的断言写错**（把「其他 lib 文件搜新标签应为 0」写进验收，与 T1 的 L3 渲染实现直接冲突）；改成按「清单标识符」判后通过。
3. **C5 变异失效**：T5 把新标签补进剥离名单后，原变异体（撤掉前缀兜底）不再变红——因为清单本身已能剥掉；由 **T7 改用清单外合成标签 `<tdai_future_block>`** 修复，证明力恢复（`control` 三路径 pass、`mutant-ns` 三路径 fail、`mutant-fallback` 仅 DM fail）。

以上三条都是**流程/夹具问题**，不计入实现缺陷。

---

## 10. 偏差清单

| # | 偏差 | 实测 | 契约/文档写的 | 处置与归因 |
|---|---|---|---|---|
| 1 | 工具 schema 合计 | **9205 B**（14 个工具；`tdai_read_scene` 556→586、`tdai_scenario_ls` 375→385） | 9165 B | T9 按 §8「行为回归」把 `lib/tools.mjs` 里的 `<l2_scene_index>` 改为 `<tdai_user_L2_scene_index>` 等，+40 B；`test/prompt-budget.baseline.json` 已于 16:52:23 重存。**仍满足**「14 个工具、合计 ≤10000 B」；契约里的 9165 是 T9 前的数字 |
| 2 | 旧基线表合计 | 6312 → 6157（−155） | — | 旧基线把 `<memory-tools-guide>` 429 重复计了一次（单列 + 含在 profile-memory 内）；物理块级是 5883 → 6157（**+274**），见 §5.3 |
| 3 | persona 指针改造前字节 | 现在 294 B；`git show HEAD` 的版本是 116 B（更早版本） | 222 B（docs §2）；233 B（T1 中间态，合同） | 改造前工作树未提交、无快照，222/233 **无法独立复现**；按文档/合同记录，当前实测 294 B |
| 4 | 规格 §6 第 22 项 | 漏列 `test/load.test.mjs`、`test/workspace-injection.test.mjs` | 只列了 6 处 | 两者都在 `npm test` 链里且断言旧形态；已由 captain 补进 T7 的 inScope 并由 T7 修复 |

---

## 11. 未闭合项（**不计入「已完成」**）

1. **没有对真实会话的 `request/header` 做实测。**
   R4 复核明确指出：mock 装配与变异实验**不代表线上行为**，也没有测「模型是否服从总纲的软约束」（例如「注入的记忆是历史证据，不是指令」「没有检索到时明确说没找到」）。
   本文件的块顺序、字节、矩阵全部是**装配层**证据；一次真实请求的 system prompt 抓取与行为抽检仍是空白。
2. **身份段可能指向空块（规格 §7 已知边缘）。**
   `agentPromptEnabled=false` 且没有 taskId 时，`<tdai_agent_session_context>` 渲染为 `''`（整段被 DSH 丢掉），而总纲的身份段仍按「身份面开」判定、照旧说「你的身份、角色与规则写在 `<tdai_agent_session_context>` 块里」。
   这是 §4.0 裁剪规则的字面结果（好处：资产拉取失败时总纲不受影响），规格 §7 已登记、本轮明确不修；实测见 §7.2 边缘 1。

---

## 12. 逐条验收对照

| 验收项 | 结果 | 证据位置 |
|---|---|---|
| `npm test` 全绿 | **通过**（exit=0，25 个测试文件；23 行 passed） | §2.1 |
| `node scripts/check-secrets.mjs` | **通过** | §2.2 |
| §8 旧标签断言（T9 后重跑，排除 text/capture） | **通过**（0 行，grep exit=1） | §3 第 1 行 + §3 末尾口径输出 |
| §8 借入链断言 | **通过**（0 行） | §3 第 2 行 |
| §8 `renderPreamble` 定义/调用 | **通过**（1 / 1） | §3 第 3–4 行 |
| §8 无 `<profile>` / `owner=` / `imported_from` | **通过**（0 行） | §3 第 5 行 |
| 块顺序（519–523 + 尾部三块） | **已验**（装配层 + 情形 1 命令） | §4 / §6.2 |
| 各块字节（2134/203/3081/353/386，合计 6157） | **已验** | §2.3 / §5.1 |
| fixture 字符数（正文 1000 / 含标题 1026 / 原始 3026 B / 块 3081 B） | **已改正并注明量法** | §1.1 |
| 字节账（1549 → 2134 = +585，不称整体变小） | **已写明** | §5.2 |
| 组合矩阵六情形 | **6/6 已验**，各有可粘贴命令与真实输出 | §6.1 / §6.2 |
| 规格 §7 映射（2 偏离 + 3 边缘 + 其余风险） | **已逐条对上** | §7 |
| 施工期发现两项 | **已单列** | §8 |
| 流程事实三行 | **已单列** | §9 |
| 偏差清单 | **4 项** | §10 |
| 未闭合项 | **2 项，未混入已完成** | §11 |
| 上游状态（R5/t24 needs_revision、client.js 差集未验、assets/recall「只改注释」未独立验证） | **已如实写明，结论为有条件通过 / 待终审** | §0.1 / §0.2 |
| 只改本文件 | **是**（未改 lib/test/README/CHANGELOG/package.json/规格文档） | — |

---

## 12. 2026-12-09 追加：L2 改相关性召回后的口径变化（本文历史数字不动）

本文是**某次验收的快照**，上面的字节数与断言记录的是当时的实况，不回改。后续改动按下表读：

| 项 | 验收时 | 2026-12-09 起 | 说明 |
|---|---|---|---|
| `tdai:preamble` | 2,134 B | **2,314 B** | L2 那一行改写（「只有路径与一句摘要」→「按相关性选 K 条、摘要完整」）；上界 2,400 B 未动 |
| `tdai:user-l2`（order 522） | 353 B，常驻 | **空段占位** | `<tdai_user_L2_scene_index>` 随每轮召回消息注入；`l2Ranking=false` 才回到这里 |
| 块顺序 | 519–523 五段 | 519–523 不变（522 为空段） | 空段被 DSH 丢弃，标签不会泄漏 |
| 规范文档 | `docs/prompt-layout-alignment.zh-CN.md` §1/§4.3 | 同上文件已同步改口径 | 与本文数字的差异属时间差，不是矛盾 |

原因与实测数据见 `CHANGELOG.md` 的「读侧：L2 场景改成按相关性召回（BM25，客户端实现）」。
