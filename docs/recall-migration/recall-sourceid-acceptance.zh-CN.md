# 验收报告：召回块来源标记 + 手写原则段（读侧）

> **评测状态：未完成。** A/B 一次模型调用都没有发生（**0 次**），两个预注册判据的 A/B 计数
> 都是「未取得」。本报告里**没有**「效果已验证」的结论：原则段是软约束（写进提示词 ≠ 约束住行为），
> 而行为一次都没测。原始评测文档见 [docs/recall-migration-eval.md](../recall-migration-eval.md)
> （该文件只读，本报告未改它）。
>
> **结论 —— 这套东西该不该留在默认配置里：待评测。**
> 拆开看：`recallPerSourceMax`（C3 同源软上限）**不开**，默认 0；`recallPrinciplesEnabled`
> （C6/C7 八条原则段）**待评测**，默认 false；C2（按 id 合并）**暂留** —— 它是正确性修复，但本机 0 收益；
> C4（`src=`/`n=` 渲染）**已经在默认路径上、没有开关，付代价而收益未证**，所以本报告**不下**
> 「已证明值得默认留用」的结论：要么给它加回滚开关、默认关，要么保持现状等评测，二选一（§6 U11）。
> **不得**以「开 C6 就有收益」为由改默认——开 C6 是未验证决策，可能无益，也可能带来过度免责。
>
> 本报告只写文档，没有改实现代码；文中 `file:line` 全部按当前工作树逐条核过（§10 给了复核席
> 可抽查的两处）。

---

## 0. 一页结论

| 项 | 落点 | 默认值 / 开关 | 本机实测效果 | 建议 |
| --- | --- | --- | --- | --- |
| C0 来源字段探针 | 只取证，无代码 | — | 100 条样本**零来源字段** | 已完成，探针已撤 |
| C1a `sessionId` 映射 | **未落地** | — | — | 上游有字段再做 |
| C1b 内容指纹 | `lib/text.mjs:175` | 无条件（仅计算） | 同文分组可用；**不是来源 ID** | 保留 |
| C2 按 `id` 合并 | `lib/recall.mjs:146` | **无条件** | 本部署 0 收益（只有自有 agent） | 保留（正确性修复） |
| C3 同源软上限 | `lib/recall.mjs:198` | `recallPerSourceMax=0`（**关**） | N=2 **一次也没触发** | **不开** |
| C4 `src=`/`n=` 渲染 | `lib/prompts.mjs:374` | **无条件** | 4000 预算 112 → **106 条**（8 条查询合计少 6；单轮最多少 1） | **暂留**：付代价、收益未证 |
| C5 回流链路核查 | `lib/capture.mjs:127` | 无条件 | 夹具证明零回流；**未做真机写侧冒烟** | 保留（硬门） |
| C6 八条原则段 | `lib/prompts.mjs:214` | `recallPrinciplesEnabled=false` | 463 字符 / 1173 字节；**效果未测** | **待评测** |
| C7 单变量 + 预算隔离 | `lib/recall.mjs:486` | 同上 | 两臂 l1Block 逐字节相同（夹具） | 待评测 |

一句话：**能确认的只有「改了哪几行、代价多少、没把回流弄脏」；「有没有用」一个字都还没测出来。**

---

## 1. 本报告的范围

**在范围内**：C0–C7 的实现改动与验收证据、A/B 评测状态、未闭合清单、回滚方式、文档同步。

**不在范围内（必须点明，否则回滚会出事）**：这份工作树里同时躺着**与本改造无关**的未提交改动：

- 0.8.1 的兼容性声明（`package.json` 的 `engines.dsh` / `engines.node`、README / CHANGELOG 的
  0.8.1 段、`docs/dsh-0.2.2-adaptation.md`）；
- `tdai:context-map`（order 519）与 `<tdai_profile_memory>` 的 `<agent role=…>` → `<profile owner=…>`
  标签改写（`lib/prompts.mjs` 的 `CONTEXT_MAP`、`lib/sections.mjs:73-78`、`docs/prompt-injection-transitions.zh-CN.md`）。

这两批改动**不属于本团队的 recall-sourceid 改造**（团队记录里没有任何一条消息提到 `context_map`），
所以：**回滚不能用 `git checkout <file>`**——那会把上面两批一起回滚掉。§7 给的是按行的回滚方式。

---

## 2. 改动清单（C0–C7）

改动文件共 9 个（不含测试）：`lib/text.mjs`、`lib/prompts.mjs`、`lib/recall.mjs`、`config.mjs`、
`lib/settings.mjs`、`client.card.tsx`、`client.js`（构建产物）、`lib/capture.mjs`、`cordis.patch.yml`。

### C0 · `/v3/atomic/search` 原始字段探针（只取证，无代码改动）

- **做了什么**：在本机端点用真实代码路径打 5 次 `limit=20`，逐条看原始 item 的 key 集合。
- **结论**：100 条返回只有**一种**字段形状 —— `id / type / content / background / version /
  team_id / user_id / agent_id / task_id / created_at / updated_at / score`；
  `session_id` / `metadata` / `source` / `source_id` / `origin` / `conversation_id` / `sessionId`
  **一条也没有**，`task_id` 全为空串。`team_id/user_id/agent_id` 是**请求方身份作用域**，不是
  「这条记忆来自哪次会话」。
- **契约落点**：这段事实与「同键 ≠ 同源」的双向不可推，写进了 `lib/text.mjs:128-170` 的注释。
- **verify 证据**：`grep -n "本次样本未探到来源字段" lib/text.mjs` → `:142`；
  探针代码已撤（`git diff lib/` 里没有临时打印语句，`grep -rn "C0PROBE" lib/ client.mjs` 无输出）。
- **边界**：只证明**本样本、本端点、本网关版本**没探到；不等于上游永远不会返回来源字段。

### C1a · `sessionId` 映射 —— **未落地**

- 因为 C0 没探到字段，这一项**没有实现**。`lib/recall.mjs:180-186` 的注释写明
  「C1a（sessionId）未落地」，分组键走 C1b。
- **将来接法**：只改 `lib/prompts.mjs:309 recallGroupKeyOf()` 一处（渲染、块头统计、软上限共用
  同一个键函数），不要让三处各算一套。

### C1b · 内容指纹降级（`sourceKeyOf`）

- **文件**：`lib/text.mjs:175`
- **做什么**：正文 NFKC → 去零宽字符 → 空白折叠成单空格 → trim（**不转小写**），取 sha256 前 8 位
  （32 bit）。只做分组，不删除、不隐藏、不做跨会话归属。
- **已知缺陷（写进注释，不藏）**：8 位 = 32 bit，按生日界 n=1e4 时撞键概率 1.16%，n=2e4 时 4.55%
  （`lib/text.mjs:156-162`）。所以**同键只能当候选**，真判重必须再比完整哈希。下游三条禁令
  （不许写「同源/同一会话」、不许把分组数当独立来源数、不许做归属判定）在 `lib/text.mjs:164-170`。

### C2 · 按 `id` 合并多 agent 重复命中

- **文件**：`lib/recall.mjs:146`（`mergeHitsById`），接线在 `lib/recall.mjs:223`（`recallRowsFrom`）→
  调用点 `lib/recall.mjs:464`。
- **做什么**：同一个真实 `id` 被自有 / 借入 agent 各命中一次时只渲染一条；正文取分数高的那条，
  `fromAgentIds` 取并集（只给调试用，**不参与渲染**——同 id 就是同一条，不是「多源互证」）。
  没有 `id` 的条目原样保留（宁多不少）。
- **不拿指纹当判重依据**：指纹相同也可能是两条不同记忆，拿它合并会静默吞内容。
- **本机实测收益：0。** 本部署只有自有 agent、没有借入 agent，`id` 天然唯一，合并函数是恒等映射。
  这一项的正当性来自「它修的是一个真 bug（未来配了借入就会重复渲染）」，**不是**来自实测收益。
- **回滚**：§7.2 的 `revert-c2-c4.patch`（把调用点换回 `flat().sort().slice()`）；没有开关。

### C3 · 同源软上限（默认关）

- **文件**：`lib/recall.mjs:198`（`capPerSource`）、`:180`（`perSourceKeyOf`，键 = `recallGroupKeyOf`
  的完整 sha256 分组键）；配置 `config.mjs:391`；schema `lib/settings.mjs:159`；面板 `client.card.tsx:224,856`；
  env `cordis.patch.yml:46`。
- **语义（必须照这个说）**：**同一段文字在本块最多几条**，超限**降权不删除**（排到同级末尾，
  再由 `recallLimit` / 4000 预算裁掉）。它**不是**「同一会话 / 同一来源最多几条」——来源维度做不到。
- **为什么默认 0 而不是清单原定的 2**（实测，`config.mjs:376-391` 注释同此）：
  - 8 查询 × `limit=20`（160 条、146 个唯一 id，只有自有 agent）：同指纹**不同 id** 的分组只有
    **1 组、最大 2 条** → `N=2` **一次都没触发**；
  - 复测 400 条 / 319 个唯一 id：分组规模分布 `{1:398, 2:1}`，同样 `N=2` 触发 0 次（只有 N=1 会降权 1 条）；
  - 清单 §5 把 C3 标为高风险（N 设小会压掉真召回）。**从未证明过收益的旋钮，默认开只会给假安全感。**
- **结论**：开关保留（真实语料一旦出现 ≥3 条同文就能用），**默认关**，且交付说明里写明
  「C3 在 C1b 下不生效（本机样本）」，不许当成已生效的能力。

### C4 · 渲染 `src=` / `n=` 与块头统计

- **文件**：`lib/prompts.mjs:374`（`renderRecalledL1`）、`:323`（`srcLabelsOf` 显示宽度与计数）、
  `:360`（`recallStatsLine` 块头）、`:294`（`exactContentKeyOf` 完整哈希）、`:309`（`recallGroupKeyOf`）、
  `:268`（`SRC_MIN_CHARS=4`）。
- **行格式**：`1. [rule] [self score=0.949] [src=9f3a·n=2] 正文`
- **块头**：`本块 N 条，其中 K 组内容相同（共 M 条），其余各 1 条。src= 是内容指纹、n= 是该指纹在本块中的
  条数；同组只代表文字相同，不代表同源或多次确认。`
- **实现要点**：分组用**完整** sha256（不是 8 位截断），8 位只当候选桶——否则
  `bcd475f2` 这类碰撞会把两段完全不同的文字显示成同一个 `src=`（R12-1，已有变异夹具钉住）。
  `src=` 从 4 位起显示，块内撞了就翻倍加长（4→8→16→32→64），保证块内唯一。
- **代价（本席 2026-12-06 独立复测，§4.1）**：4000 字符预算下 112 条 → **106 条（少 6 条）**；
  单条块固定开销 **+77 字符**（行内 +15、块头统计行 +62）。
- **回滚**：§7.2 的同一个补丁（去掉 `src=` 与块头统计）；**撤 C4 必须同时把原则段关掉**，否则第 2、6 条原则失去指称对象。

### C5 · 回流链路核查：注入块不得写回 L0

- **文件**：`lib/capture.mjs:127`（`stripCaptureInjections`）、`:124-125`（`tdai_*` 前缀正则）、
  `:370-373`（`humanContent`：剥完为空**不回落原文**）。
- **做什么**：
  1. 在 `stripInjectedBlocks()` 之外，按本插件保留前缀 `tdai_*` 再兜一层——读侧新增块（比如 C6 的
     `<tdai_recall_usage_principles>`）不必同步改两个文件；
  2. 删掉 `stripInjectedBlocks(text) || text` 的回落：原来「整条锚点都是注入块」时，回落写进 L0 的
     正是那块注入内容本身。
- **为什么这是硬门**：注入块回流 = 给伪造来源盖章（L0 → 后台抽取 L1/L2/L3 是永久的）。
- **verify 证据**：`test/capture-filter.test.mjs:178-217`（普通会话零回流）、
  `test/dsbot-capture.test.mjs:667`（Bot 私聊）、`:713`（群聊 relay）、`:750-853`（隔离变异测试，
  撤掉修复必须变红）。**注意**：都是夹具，没有做真机写侧冒烟（写侧冒烟会真写 L0，本任务禁止）。

### C6 · 八条手写原则段

- **文件**：`lib/prompts.mjs:193`（标签名 `tdai_recall_usage_principles`）、`:196`（八条原文）、
  `:214`（`renderRecallPrinciples`）。
- **原文逐字照抄**研究稿 §4 的 C6 表（含「」定界引号），**本席复核：8/8 byte-identical**（§4.2）。
- **体积**：463 字符 / 1173 字节（`test/prompt-budget.test.mjs:165-193` 单独盯这个数）。
- **它只是软约束**：第 2 条引用 `n=1`、第 6 条要求「带上来源标记」，这两条的可执行性依赖 C4 的标记
  在不在（见 §7 的回滚警告）。

### C7 · 单变量开关与预算隔离

- **文件**：`config.mjs:401`（默认 `false`）；`lib/settings.mjs:164`、`:197`、`:217`；面板
  `client.card.tsx:76,278,857`；env `cordis.patch.yml:47`；注入点 `lib/recall.mjs:486`。
- **预算隔离**：`RECALL_BUDGET_CHARS = 4000`（`lib/recall.mjs:121`）只作用在 `l1Block` 上
  （`lib/recall.mjs:123 budgetedRecalledL1`），原则段**单独计**——两臂记忆内容因此逐字节相同。
- **顺序**：`const blocks = [principlesBlock, l1Block, skillBlock]`（`lib/recall.mjs:488`），即
  **原则 → 召回 → skill**；且原则段**只在 `l1Block` 非空时**生成（`:486`），没有记忆可读时不生成。
- **诚实边界**：清单原验收条款「关开关时整条 prompt 与改动前逐字节相同」**不成立**——C2/C4 是无条件
  改造，整条 prompt 永远回不到改动前。测试断言的是**单变量性质**（`test/recall.test.mjs:886-910`）：
  两臂 `l1Block` 逐字节相同、开臂 = 原则段 + 空行 + 关臂。该用例已把原条款写成「不适用」，没有
  假装通过。

---

## 3. verify 命令与真实结果

| # | 命令 | 真实结果 |
| --- | --- | --- |
| 1 | `npm test` | **exit 0**。末段：`prompt budget tests passed` / `secret scan passed: 79 个已跟踪文件，未发现凭据（26 行按白名单跳过）`；字节表里 `1173 <tdai_recall_usage_principles>` |
| 2 | `npm run check:secrets` | **exit 0**，`secret scan passed: 79 个已跟踪文件…` |
| 3 | `TDAI_MUT=1 node test/recall.test.mjs` | 变异自测：control pass；R12-1a（分组键退回 8 位截断）fail(按预期)；R12-1b（src 固定 4 位）fail(按预期)；R12-2（C3 降权改成直接丢弃）fail(按预期)；R12-1c（归一化漂移）fail(按预期) |
| 4 | `node -e "import('./lib/prompts.mjs').then(m=>console.log(m.renderRecallPrinciples().length, Buffer.byteLength(m.renderRecallPrinciples(),'utf8')))"` | `463 1173` |
| 5 | 8 条原文 vs 研究稿 §4 C6 表逐格比对（`node --input-type=module`，解析 md 表格第 2 列） | `rows: 8` / `identical: 8 / 8` |
| 6 | C4 代价复跑（`node /tmp/c4/c4-repro.mjs`，只读检索 + 旧/新渲染同预算对比） | 8 查询逐条见 §4.1；合计 **112 → 106**；单条块 **160 → 237** |
| 7 | `node test/eval/annotate.mjs --self-test`（评测席产物，t30 已跑） | 3 条合成样例规则核查通过；**不是**真实输出 |
| 8 | 空环境跑 `node test/eval/run-ab.mjs`（t30 已跑） | exit 1，`OPENCODE_GO_API_KEY is required`；**no requests were sent**，即未评测 |
| 9 | `node docs/recall-migration/verify-recall-switches.mjs`（源码见 **§13 附录**） | **exit 0**（**离线探针**）：从单个配置文件的文本按「字面量→env→默认」推算（本 profile：两个键都不在配置层 → 内置默认 0/false）；模拟注入（stub 客户端 + 脚本内硬编码两臂）关臂 369 / 开臂 834（差 465），两臂 l1Block 相同；反例 3 条、辖域 4 条均 true |
| 10 | `git apply --check - < /tmp/revert-c2-c4.patch`（补丁内嵌在 §7.2） | **exit 0**，仅 `lib/prompts.mjs` + `lib/recall.mjs` 各一个 hunk |
| 11 | 在工作树副本上 `git apply -` 后验证 | `CONTEXT_MAP` 仍在（`grep -c` = 1）；`renderRecalledL1` 无 `[src=`、无块头；`lib/recall.mjs` 调用点回到 `.slice(0, cfg.recallLimit)`（见 §7.2） |

命令 1、2 是本席在本任务内实跑；3、7、8 是复核席 t30 的记录（本席没有重跑变异自测与评测脚本，
因为它们不改变本次交付的结论）；4、5、6 是本席实跑；9–11 是 t31 新增、t33 把第 9 行改标为「离线探针」。

---

## 4. 实测数字

### 4.1 C4 的预算代价（本席 2026-12-06 独立复测）

口径：8 条查询 × `/v3/atomic/search` `limit=20` → 同一批候选（score 降序）分别喂给「改动前渲染（无
`src=`/`n=`/统计行）」与当前 `renderRecalledL1`，按 4000 字符预算逐条丢：

```
来源 ID 去重 手写原则段 改造清单   候选 20  改动前 12 条  改动后 11 条  差 -1
memory plugin 召回 注入          候选 20  改动前 12 条  改动后 11 条  差 -1
session 上下文 注入 提示词        候选 20  改动前 12 条  改动后 12 条  差  0
npm test 测试 夹具              候选 20  改动前 10 条  改动后  9 条  差 -1
去重 来源 ID src n=1            候选 20  改动前 14 条  改动后 13 条  差 -1
rrg 日评 板块 轮动               候选 20  改动前 12 条  改动后 11 条  差 -1
futu 持仓 复盘 归因              候选 20  改动前 20 条  改动后 19 条  差 -1
提醒 日程 习惯 睡眠               候选 20  改动前 20 条  改动后 20 条  差  0
合计：改动前 112 条 → 改动后 106 条（少 6 条）
单条块固定开销：160 → 237 字符（行内 +15、块头统计行 +62）
```

读法（别过度解读）：

- 「少 6 条」= 8 条查询里有 6 条各少 1 条，**-5.4%**；20 查询超集口径为 272 → 254（少 18，-6.6%）。
- 这个数是**快照**：记忆库增长会漂移。可复用的锚点是「**单条块固定开销 +77 字符** = 行内 15 +
  块头 62」，以及「同输入同预算下能放几条」这条方法。
- **反向不成立**：这不是「关掉开关就回到改动前」的证据，C2/C4 是无条件改造。

### 4.2 原则段体积

| 量 | 值 |
| --- | --- |
| 八条原则段字符数 | **463** |
| 八条原则段 UTF-8 字节数 | **1173** |
| 打开后整条注入相对关臂多出的字符 | 465（463 + 1 个空行） |
| 是否占 4000 预算 | 否（预算只量召回块） |

### 4.3 C3 的触发情况（说明为什么默认关）

| 样本 | 条数 / 唯一 id | 同指纹分组规模 | `N=2` 触发次数 |
| --- | --- | --- | --- |
| 8 查询 × `limit=20` | 160 / 146 | 1 组、最大 2 条 | **0** |
| 复测 400 条 | 400 / 319 | `{1:398, 2:1}` | **0** |

### 4.4 C2 的触发情况

本部署只有自有 agent、没有借入 agent → 同一 `id` 不会被两个 group 各命中一次 → **线上 0 收益**，
只有夹具证据（`test/recall.test.mjs:497` §E）。

---

## 5. A/B 评测状态：未完成

原始文档：[docs/recall-migration-eval.md](../recall-migration-eval.md)（首行即「判定未完成」）。

| 事实 | 值 |
| --- | --- |
| 模型调用次数 | **0**（执行环境缺 `OPENCODE_GO_API_KEY`，未猜其它路由） |
| 预注册判据一（单条记忆支撑绝对化结论）A / B | **未取得 / 未取得** |
| 预注册判据二（同一指纹被说成独立确认）A / B | **未取得 / 未取得** |
| 样本 | 20 条真实查询，**全部来自同一会话**（`session-4797d07d…`），只能作方向性初判 |
| 已成型的产物 | 20 次冻结检索、20/20 两臂字节断言、40 份 query/注入组合（**快照与组合已按隐私要求删除**） |
| 标注 | `annotate.mjs` 只给机械候选；3 条是**合成样例**，不是真实输出抽查；无法可靠推断句子支撑关系 |
| 重跑 | 是**新采样**，不是复现原冻结数据 |
| 成本 | 一次完整重跑最多 20 次只读召回 + 40 次模型请求，按服务商计费；API 会收到完整查询与个人记忆 |

**所以：本报告不对「原则段有没有用」给任何判断。** 方向性初判也不写，因为连方向性的两臂输出都没有。

本报告也**不为 `test/eval/` 的当前字节背书**：t30 的判定绑定它当时看到的字节；这些脚本/文档在本轮期间
有新增与改动，若之后又变，t30 的结论需要重跑才成立（本席未重跑）。

---

## 6. 未闭合清单

| # | 未闭合项 | 影响 | 谁来关 |
| --- | --- | --- | --- |
| U1 | A/B 未取得真实输出，两判据 A/B 计数均「未取得」 | 原则段效果完全未知；只能默认关 | 有可用模型路由凭据的人 |
| U2 | 标注规则未做句子级人工抽查；机械候选 ≠ 判据计数 | 即使跑出输出，也不能直接下结论 | 评测 + 复核 |
| U3 | 20 条样本全部来自同一会话 | 不能代表总体；「同一会话」这个偏差恰好也是要研究的问题 | 重新采样 |
| U4 | C1a（`sessionId` 映射）未落地；来源维度做不到 | 「按来源去重」这个原始目标**没有实现**，只做了按内容分组 | 等上游返回来源字段 |
| U5 | C2 / C3 在本机线上 0 收益（只有夹具证据） | 不能对外说「去重省了 X 条」 | 真实多 agent 部署再测 |
| U6 | C4 代价已测、收益未测 | 净收益可能为负；预算紧张时可再砍块头 62 字符 | 需要效果数据 |
| U7 | 原则段是软约束，过度免责风险（每句加「据记忆…」）未观测 | 第 8 条只是对冲，不是证明 | A/B 时看输出 |
| U8 | 注入块零回流只有夹具证据，**没有真机写侧冒烟** | 真机上若有别的注入形态漏网，夹具抓不到 | 需要在隔离 profile 做一次写侧冒烟 |
| U9 | 文件级回滚不可用（工作树混有无关未提交改动） | 误用 `git checkout` 会连带回滚 0.8.1 与 context-map | §7.2 的原子补丁（已 `--check` 验证） |
| U10 | 复核路由按阶段不同，**没有任何一个阶段是「异模型验证」**：t30 是同一路由同模型（评测席↔复核席）；终检与收口席才是跨模型。且三者底层身份均未独立验证 | 复核独立性弱一档，只能依赖实跑证据 | 换一个真正异模型的路由再复核一次（见 §11） |
| U11 | **当前默认态 = 付代价、不拿收益**：C4 无条件生效（8 条查询合计少 6 条，单轮最多少 1 条），而 C6/C7 默认关、收益一次都没测 | 默认在付费，但没有已知回报；不能写成「值得默认留用」 | 队长二选一：① 把 C4 也做成开关、默认关；② 或者保持现状、等评测。**不得**用「开 C6 就有收益」当理由改默认：开 C6 是**未验证的决策，可能无益、也可能有害**（过度免责），必须先完成 A/B 评测并取得用户授权，不能当作已知收益 |

---

## 7. 回滚步骤

### 7.1 软回滚（两个开关，零代码）

| 开关 | 关掉后的效果 | 怎么关 |
| --- | --- | --- |
| `recallPerSourceMax=0` | 同源软上限失效（本来就默认 0）；召回块的**条数与顺序**与「没有 C3」完全一致 | 面板「读侧 → 召回 → 同源软上限」填 `0`；或 `TDAI_MEMORY_RECALL_PER_SOURCE_MAX=0` |
| `recallPrinciplesEnabled=false` | 原则段一个字节都不注入，块序回到「召回 → skill」 | 面板「读侧 → 召回 → 召回原则段（八条）」取消勾选；或 `TDAI_MEMORY_RECALL_PRINCIPLES_ENABLED=false` |

优先级：**面板 / 配置层字面量 > env > 内置默认**。注意：脚本只读**单个 profile 配置文件文本 + 当前 shell env**，**不读宿主合并后的配置**，所以它给出的是「按这一层文本推算的值」，不是运行时实际值（边界见下框）。
**这两个开关只停 C3/C6，不会退回 C2/C4**（C2/C4 没有开关，见 §7.2）；辖域证据是**离线探针**的断言（§7.2 末尾）。

#### 离线探针（可执行；**不是**运行时验证）

旧版这里是一条 `resolveConfig({})` 命令 —— 它**只看内置默认**，设了 env 也只会打印 `0` / `false`，
所以它不是回滚验证（R16-1）。已删除，换成下面这段脚本（**完整源码见 §13 附录**）：

① 从**单个 profile 配置文件的那段文本**里正则抓两个键，按「字面量 → env（层内引用）→ 内置默认」推算一个值；
② 用**脚本内硬编码**的两臂开关值（false / true，不使用 ① 推算出的值）调用真实的 `wireRecall` handler，**用 stub 检索客户端**跑一轮，看原则段 / `src=` 会不会出现；
③ 用非默认参数做反例，并验证「开关辖域」。只读、不写仓库、不发网络请求。

> **这份验证的边界（R32-1，必须先读）**
>
> - **是离线单层推测，不是运行时配置验证。** 它只读**一个** profile 配置文件的文本 + **当前 shell** 的环境变量；
>   DSH 宿主合并后的配置（bundle 层 / profile 层 / `--patch` 叠加的结果）本轮**没有取得**，面板写入落在
>   哪一层、是否按键浅合并也都**未验证**。所以「`recallPerSourceMax = 0`」的准确含义是
>   **「按这一层文本推算应为 0」**，不是「运行时确实是 0」。
> - **是模拟注入，不是真机注入。** 检索客户端是 stub；两臂的开关值是**脚本里硬编码的**（false / true），
>   注入实验**没有读取**宿主合并值。它只能证明「渲染 / 降权 / 合并这几段代码在给定参数下会这样」，
>   **不证明**真实会话里会这样。
> - **回滚未在真实运行时验证**：没有任何一次「改配置 → 真实会话跑一轮 → 观察注入块」的证据。
>   本报告**不保证面板保存后生效** —— 热更新机制本身也没做真机冒烟（见
>   [docs/dsh-0.2.2-adaptation.md](../dsh-0.2.2-adaptation.md) §6、§7）。
> - 真验证的最小步骤：面板改一个开关 → 新开一轮真实会话 → 看注入消息里有没有
>   `<tdai_recall_usage_principles>` / `src=`（或对**隔离** profile 跑 `dsh --dump-config` 取合并后配置）。
>   本席**没做**，因为它需要真机对话或改动 profile，都不在本任务范围。

```bash
# 把 §13 的代码块原样存成 docs/recall-migration/verify-recall-switches.mjs，再在仓库根运行：
node docs/recall-migration/verify-recall-switches.mjs
# 观察 env 层是否被采纳（配置源换成仓库模板，那里有这两个键的 !!js 表达式）：
TDAI_PATCH=cordis.patch.yml TDAI_MEMORY_RECALL_PER_SOURCE_MAX=3 \
  TDAI_MEMORY_RECALL_PRINCIPLES_ENABLED=true node docs/recall-migration/verify-recall-switches.mjs
```

> 说明：本轮 t31 的 inScope 只允许改这份报告，所以脚本**没有**作为独立文件留在仓库里，而是内嵌在 §13；
> 复核时把它存成上面的路径即可逐字复跑（本席就是「从报告正文抽出代码块 → 存盘 → 运行」验证的）。

本机实跑（2026-12-06，**离线探针**：profile `web` 的配置层文本 + 当前 shell env，exit 0）：

```text
recallPerSourceMax = 0  ← 配置层没这个键 → 内置默认
recallPrinciplesEnabled = false  ← 配置层没这个键 → 内置默认

注入：关臂 369 字符 / 开臂 834 字符（差 465）
  两臂 l1Block 逐字节相同： true
  开臂 = 原则段 + 空行 + 关臂： true
  原则段在召回块之前： true

反例：
  C3 N=1 降权不删（acb）： true
  C3 N=0 原顺序（abc）： true
  C2 同 id 合并： true

开关辖域（两开关均关）：
  C4 仍生效（有 src= 与块头）： true
  C6 已停（无原则段）： true
  C2 仍生效（同 id 合并）： true
  C3 已停（N=0 不降权）： true
```

#### 面板与 env 的**配置层**证据（文件层观察；不证明运行时时序）

- 从这份 profile 配置文件里能看到 `enabled: true`、`skillRecallLimit: 5`、`skillRecallMinScore: 5` 是**字面量**
  （内置默认分别是 `true` / `3` / `4`），与面板里改过的值一致。这**提示**面板写的是配置层字面量，
  但**没有**验证写入时机、是否热更新、是否还会写别处，也**不保证面板生效**。
- **按本文件层的读法**，env 只在层内写了 `!!js process.env.<VAR> ?? ''` 时才被读到。本 profile 的配置块
  里**没有** `recallPerSourceMax` / `recallPrinciplesEnabled`，所以「设 env `3` / `true` 仍然打印
  `0` / `false`」是这一层读法的**必然结果**（不是脚本坏了）—— 这解释了 R16-1 的复现现象；但它只说明
  这一层没有引用 env，**不等于**宿主合并后也没有。
- 把配置源换成仓库模板（`TDAI_PATCH=cordis.patch.yml`，那里有这两个表达式）后，同一脚本会显示
  `← env …`：这只证明**脚本的 env 通路**能读出 env（也就证明了它不是纯默认值演示），**不证明**宿主会这样合并。

```text
  recallPerSourceMax = 3  ← env TDAI_MEMORY_RECALL_PER_SOURCE_MAX   (默认 0；配置层引用了 env …)
  recallPrinciplesEnabled = true  ← env TDAI_MEMORY_RECALL_PRINCIPLES_ENABLED   (默认 false；…)
```

- 建议的开/关路径（均**未经运行时验证**）：用设置面板；或把仓库 `cordis.patch.yml:46-47` 那两行补进
  profile 配置块并重启 profile。想让 env 进通路：把这两行补进 profile 的 `config:` 子块 → 重启 profile
  → 再跑一遍脚本，它会显示 `← env TDAI_MEMORY_…`。本席**没改** profile 配置（不属本任务，且会动共享宿主）。
- 两处限制必须写明：① DSH 守护进程的 env 在另一个 PID 命名空间（`bwrap --unshare-pid`），脚本只能读
  **当前 shell** 的 env，守护进程启动时的 env 与它不同就会不一致；② 插件包内 `cordis.patch.yml` 是
  composition 的一层，但 profile 同名 entry 是「按键浅合并」还是「整条替换」，本报告**未实测** ——
  所以连「env 会不会生效」也只能给条件，不能给结论；「面板一定生效」也同样**没有**证据。

### 7.2 硬回滚（C2 / C4 没有开关，只有补丁）

**补丁**：内嵌在下面（2 个 hunk、2 个文件、+5/−5）；同上，因 inScope 限制没作为独立文件留在仓库，
复核时原样存成 `docs/recall-migration/revert-c2-c4.patch` 即可。按**当前基线**（`7b0dff9` +
工作树现有未提交改动，含非本团队的 0.8.1 声明与 context-map/profile 标签改写）生成的外科式补丁：
只动 `renderRecalledL1` 函数体与 `recall.mjs` 的那一处接线。

```patch
--- a/lib/prompts.mjs
+++ b/lib/prompts.mjs
@@ -372,17 +372,14 @@
 }
 
 export function renderRecalledL1(merged, selfAgentId) {
-  const labels = srcLabelsOf(merged)
   const lines = [
     '<tdai_recalled_l1_memories>',
     '以下是与本轮用户问题相关的 TDAI L1 记忆（自有 + 借入合集，按相关度排序），仅用于辅助回答当前这一轮，不要视为永久系统规则：',
-    recallStatsLine(merged, labels.counts),
   ]
   merged.forEach((m, i) => {
     const fromTag = m.fromAgentId === selfAgentId ? 'self' : `from ${m.fromAgentName ?? m.fromAgentId}`
     const score = typeof m.score === 'number' ? ` score=${m.score.toFixed(3)}` : ''
-    const key = recallGroupKeyOf(m)
-    lines.push(`${i + 1}. [${m.type ?? 'memory'}] [${fromTag}${score}] [src=${labels.labelOf(key)}·n=${labels.countOf(key)}] ${m.content}`)
+    lines.push(`${i + 1}. [${m.type ?? 'memory'}] [${fromTag}${score}] ${m.content}`)
   })
   lines.push('</tdai_recalled_l1_memories>')
   return lines.join('\n')
--- a/lib/recall.mjs
+++ b/lib/recall.mjs
@@ -461,7 +461,10 @@
           : Promise.resolve(null),
       ])
 
-      const merged = recallRowsFrom(groups, cfg)
+      const merged = groups
+        .flat()
+        .sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity))
+        .slice(0, cfg.recallLimit)
       const l1Block = merged.length > 0 ? budgetedRecalledL1(merged, cfg.agentId) : ''
 
       const hits = pickSkillHits(skillItems?.items ?? skillItems?.hits ?? [], {
```

用法（顺序即安全顺序；`--check` 不过就不要往下走）：

```bash
# 把上面「补丁」代码块原样存成 /tmp/revert-c2-c4.patch（或直接存成 docs/recall-migration/revert-c2-c4.patch）：
git apply --check - < /tmp/revert-c2-c4.patch && git apply - < /tmp/revert-c2-c4.patch
```

本席验证（2026-12-06，就是用上面这段原命令实跑的）：

- `git apply --check -` → **exit 0**，只检 `lib/prompts.mjs`、`lib/recall.mjs` 两个文件；
- 在**当前工作树的副本**上打补丁后：`CONTEXT_MAP` 仍在（`grep -c` = 1，非本团队改动没被覆盖）；
  `renderRecalledL1` 输出不再有 `[src=…]`、不再有块头统计（回到三行块）；`lib/recall.mjs` 调用点回到
  `.slice(0, cfg.recallLimit)`；
- 补丁**不动** `mergeHitsById` / `capPerSource` / `recallGroupKeyOf` 的函数定义（回滚后它们暂无人调用）；
  要删代码是另一件事，别混进同一次回滚；
- 这些行之后若被改过，`git apply --check` 会失败 —— **不要** `--3way` / `--reject` 硬套，重新生成补丁；
- 仍**不要** `git checkout <file>` 整文件回滚（§1 的无关注释/改动会一起没）。
- 以上只证明**补丁能干净应用 + 应用后渲染/接线回到改动前（离线副本）**；**未在真实运行时验证回滚**
  —— 没有「打完补丁 → 真机跑一轮 → 看注入块」的证据，也没验证面板开关对它的影响。

#### 顺序警告（撤 C4 必须同时关原则段）

C4 一撤，原则段第 2 条引用的 `n=1`、第 6 条要求的「来源标记」就没有指称对象了。所以撤 C4 必须同时把
`recallPrinciplesEnabled` 关掉，并且预注册的 A/B 设计要重新预注册（原判据二依赖「同一指纹」这个替代指标）。

#### 回滚范围（开关 vs 补丁）

| 动作 | 停掉什么 | 不动什么 |
| --- | --- | --- |
| `recallPerSourceMax=0` | C3 降权 | C2 合并、C4 渲染、C6 原则段（各自另有开关/补丁） |
| `recallPrinciplesEnabled=false` | C6 原则段（连带 C7 的单变量对照失效） | C2、C3、C4 全部照旧 |
| 两个开关都关（**当前默认**） | C3 + C6 | **C2 与 C4 仍然生效** |
| `revert-c2-c4.patch` | C2 + C4（且必须同时关 C6，见上） | 开关仍是可用状态 |

「两个开关都关、C2/C4 仍在」不是推断，是 §7.1 **离线探针**「开关辖域」段的断言（**不是真实运行时观察**）：C4 块里仍有 `[src=…]` 与
块头统计、C2 同 id 仍被合并、C6 无原则段、C3 不降权，四项全 PASS。

### 7.3 数据清理（隐私）

A/B 运行产物 `test/eval/*.json` 与 `test/eval/out/` 已在 `.gitignore:22-23` 排除，但**忽略规则不是访问
控制**：跑完请自行删除；这些文件含完整查询、个人记忆与身份。历史上 CLI 自动保留的临时输出可能仍在
系统临时目录，需按权限自行清理。

---

## 8. 上游依赖与版本边界

| 依赖 | 版本 / 事实 | 边界说明 |
| --- | --- | --- |
| DeepSeek Harness | `engines.dsh: ">=0.2.1-rc.5 <0.3.0-0"`（`package.json:32`）；`engines.node: ">=24.9.0"`（`:31`） | 本改造只用既有 API（`agent/pre-step`、`systemPrompt.section`、settings schema），没有新 API 依赖；但闸门只在这个区间内是「真在判」 |
| 插件自身版本 | **`0.8.1`（未升）**，`package.json:3` 未被本任务改动 | 升版本号由队长定 |
| TencentDB-Agent-Memory | `v2.0.1`（README 测试范围表） | `/v3/atomic/search` 的 item 字段形状是本改造的前提；换网关版本/端点必须重新跑 C0 |
| `/v3/atomic/search` | 本样本 12 字段、**无来源字段** | 只覆盖本部署本时刻；`task_id` 全空 |
| 群聊蒸馏 / ds-bot 链路 | 不在本次改动范围 | C5 的 Bot 分支只是同一个剥离函数的消费方 |

**版本结论**：这套改动不要求升版本，也不要求改 `engines` 区间；但它**不能**在 `>=0.3.0-0` 上宣称可用
（清单里那些 API 没验过），宿主会按 `engines.dsh` 拒绝安装 —— 这是期望行为。

---

## 9. 文档同步：原文 → 新文

### 9.1 README_CN.md

**(a) 读侧注入块表：新增一行（放在 L1 行之前，因为消息里原则段在召回块之前）**

原文（节选；`…` 表示省略原行后半句，L1 行之前本来没有原则段行）：

```text
| `tdai:state` | runtime context | `systemPrompt.context` | 560 | 运行时状态快照… |
| `<tdai_recalled_l1_memories>` | pre-step | `agent/pre-step` | — | L1 召回：一条**独立**的 plugin 消息…
```

新文：

```text
| `tdai:state` | runtime context | `systemPrompt.context` | 560 | 运行时状态快照… |
| `<tdai_recall_usage_principles>` | pre-step | `agent/pre-step`（与 L1 同一条消息） | — | 召回块**之前**的八条「怎么读这批记忆」约定（**默认关**；只约束读法、不改本轮任务；不占 4000 字符预算；没有 L1 召回时不生成） |
| `<tdai_recalled_l1_memories>` | pre-step | `agent/pre-step` | — | L1 召回：一条**独立**的 plugin 消息…
```

**(b) L1 行正文：同一次替换里补一句标记说明**（(a) 与 (b) 在文件里是同一处改动：整行 L1 被换成「原则段行 + 带标记的 L1 行」）

- 原文（L1 行末）：`…紧跟本轮真人消息之后；真人消息正文一个字节都不动 |`
- 新文：`…紧跟本轮真人消息之后；真人消息正文一个字节都不动；每行带 `[src=xxxx·n=N]` 内容指纹标记（**不是来源 ID**，见下） |`

**(c) 新增小节「召回块的来源标记与原则段（默认关）」**，位置在「L1 召回为什么不写进用户那条消息」
之后、「#### 云端 skill」之前。内容见 §9.3（同一份说明，中英各一份）。

**(d) env 调参块：新增两行**

原文：

```bash
export TDAI_MEMORY_RECALL_LIMIT=5           # L1 合并 top-K（1–20，面板里也可改）
export TDAI_MEMORY_SKILL_RECALL_LIMIT=3      # 每轮最多注入几条 skill 命中（1–10；面板里也可改）
```

新文：

```bash
export TDAI_MEMORY_RECALL_LIMIT=5           # L1 合并 top-K（1–20，面板里也可改）
export TDAI_MEMORY_RECALL_PER_SOURCE_MAX=0  # 同源软上限（0 = 关闭，默认）；超限降权不删除，只对"同一段文字"生效
export TDAI_MEMORY_RECALL_PRINCIPLES_ENABLED=false  # 八条原则段（默认关；开了不占 4000 字符预算）
export TDAI_MEMORY_SKILL_RECALL_LIMIT=3      # 每轮最多注入几条 skill 命中（1–10；面板里也可改）
```

### 9.2 README.md（英文，与 9.1 一一对应）

- 表：新增 `| `<tdai_recall_usage_principles>` | pre-step | `agent/pre-step` (same message as L1) | — | eight "how to read this batch" rules **before** the recall block (**off by default**; constrains reading only, never the task; excluded from the 4,000-char budget; not generated when L1 recall is empty) |`
- L1 行末：`…the human message is not modified by a single byte; each line carries a `[src=xxxx·n=N]` content-fingerprint marker (**not a source ID**, see below) |`
- 新增小节 `#### Recall markers and the principles block (off by default)`，插在 `#### Cloud skills: recall on demand, no resident catalogue` 之前。
- env：`export TDAI_MEMORY_RECALL_PER_SOURCE_MAX=0` 与 `export TDAI_MEMORY_RECALL_PRINCIPLES_ENABLED=false` 两行。

新增小节正文（逐字，`README.md:164-190`）：

```markdown
#### Recall markers and the principles block (off by default)

A `<tdai_recalled_l1_memories>` line now looks like `1. [rule] [self score=0.949] [src=9f3a·n=2] body`, and the
block header carries one extra stats line.

- **`src=` is a content fingerprint, not a source ID.** It is the first few hex digits of the sha256 of the
  normalised body (NFKC → zero-width chars stripped → whitespace collapsed); `n=` is how many items in this
  block share that fingerprint. A shared fingerprint means the **text** is identical — it does *not* mean the
  same session, the same source, or "confirmed N times". Items from `/v3/atomic/search` carry **no**
  `session_id`-style field at all (measured 2026-12-06 on this deployment: 5 × `limit=20` = 100 items, one
  single field shape), so de-duplicating *by source* is impossible here and degrades to grouping by content.
- **Same group ≠ same source.** The header says "N groups with identical content (M items)", never "N
  independent sources". The 8-hex candidate key is only 32 bit and does collide; real grouping uses the full
  sha256, and in-block `src=` labels grow (4→8→16→32 chars) until they are unique.
- **Measured cost** (2026-12-06, 8 queries × `limit=20`, 4,000-char budget): 112 items → 106 items (6 fewer);
  fixed overhead per single-item block is +77 chars (15 inline + 62 for the header stats line). A 20-query
  superset measured 272 → 254.
- **`<tdai_recall_usage_principles>` (the eight rules) is off by default.** When enabled it is inserted
  *before* the recall block, constrains only how the block is read, does not change the task, and does
  **not** consume the 4,000-char budget (the budget only measures the recall block, so both A/B arms have
  byte-identical memory content). Injection order: **principles → recall → skills**; with no L1 recall no
  principles block is generated either.
- It is a **soft constraint**: putting text in a prompt does not prove behaviour is constrained. The A/B
  evaluation of this switch **has not produced real output yet**
  ([docs/recall-migration-eval.md](docs/recall-migration-eval.md)), so it stays off and no effect is claimed.
- **Two rollback switches**: `recallPerSourceMax=0` (per-source soft cap) and `recallPrinciplesEnabled=false`
  (principles block). Both defaults are already "off".
```

英文 env 两行（逐字）：

```bash
export TDAI_MEMORY_RECALL_PER_SOURCE_MAX=0  # per-source soft cap (0 = off, the default); over-limit items are demoted, never dropped; applies only to "the same text"
export TDAI_MEMORY_RECALL_PRINCIPLES_ENABLED=false  # the eight-rule principles block (off by default; excluded from the 4,000-char budget)
```

### 9.3 新增小节正文（中英同义）

中文版（README_CN）：

```markdown
#### 召回块的来源标记与原则段（默认关）

`<tdai_recalled_l1_memories>` 每行形如 `1. [rule] [self score=0.949] [src=9f3a·n=2] 正文`，块头多一行统计。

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
- **两个回滚开关**：`recallPerSourceMax=0`（同源软上限）与 `recallPrinciplesEnabled=false`（原则段），
  两个默认值就是关。
```

英文版（README）：见 §9.2，同结构、同事实，`#### Recall markers and the principles block (off by default)`。

### 9.4 CHANGELOG.md

新增 `## [Unreleased]` 段（在 `## [0.8.1] - 2026-11-07` 之上；**不升版本号**）：

```markdown
## [Unreleased]

### 读侧：召回块来源标记 + 可选八条原则段（A/B 评测未完成）

- `<tdai_recalled_l1_memories>` 每行带 `[src=xxxx·n=N]`，块头多一行「N 组内容相同」统计；多个 agent 命中
  同一 `id` 时按 `id` 合并（同一条记忆不再渲染两遍）；新增同源软上限 `recallPerSourceMax`（默认 0 = 关）。
  `src=` 是**内容指纹**，不是来源 ID —— `/v3/atomic/search` 不返回来源字段（2026-12-06 本机实测），
  所以这一项做的是「同文分组」，不是「按来源去重」。
- 新增 `<tdai_recall_usage_principles>` 八条原则段，`recallPrinciplesEnabled` **默认 false**；打开后插在
  召回块之前、不占 4000 字符预算（两臂记忆内容逐字节相同，便于单变量 A/B）。
- 代价实测：8 条查询 × `limit=20` 下，4000 字符预算内 112 条 → 106 条（少 6 条）；单条块固定开销 +77 字符。
- 回流链路：写侧按 `tdai_*` 前缀再兜一层剥离，并去掉「剥完为空就回落原文」的兜底（注入块不得写回 L0）。
- **评测未完成**：A/B 预注册已就绪（[docs/recall-migration-eval.md](docs/recall-migration-eval.md)），但本机
  没有可用模型路由的凭据，**0 次模型调用**，两个判据的 A/B 计数均未取得。因此本条**不宣称「已验证有效」**，
  原则段保持默认关。验收报告：
  [docs/recall-migration/recall-sourceid-acceptance.zh-CN.md](docs/recall-migration/recall-sourceid-acceptance.zh-CN.md)。
```

**CHANGELOG 措辞红线（本报告自查）**：不写「已验证」「效果提升」「有效降低同源刷屏」；只写「已接入」
「有 A/B 设计」「评测未完成」。上面那段没有任何效果断言。

---

## 10. 复核席抽查用的两处

1. **`lib/prompts.mjs:374` 的 `renderRecalledL1`**：看行内 `[src=${labels.labelOf(key)}·n=${labels.countOf(key)}]`
   是否真的存在、块头是否**只说内容分组**（不许出现「独立来源」「同源」）。
2. **`lib/recall.mjs:486-488`**：看 `principlesBlock` 是否只在 `cfg.recallPrinciplesEnabled && l1Block`
   时生成、`blocks` 顺序是否是 `[principlesBlock, l1Block, skillBlock]`。

另外两处便宜的交叉验证：

- `grep -n "recallPerSourceMax: numOptZero" config.mjs` → `:391`，默认值参数是 `0`；
- `grep -n "recallPrinciplesEnabled: boolOpt" config.mjs` → `:401`，默认值参数是 `false`。

---

## 11. 复核路由与独立性（按阶段）

一次「异路由复核」不能代表全部阶段。逐阶段登记如下（来源：`team.json` 里各成员的 `provider/model`；
t30 那一行另有复核席自己在报告里写的面板所见）：

| 阶段 | 复核关系 | 路由 / 模型 | 是否异模型 |
| --- | --- | --- | --- |
| t9（早期一轮） | 复核席 ↔ 实现席 | 同模型、不同路由（deepseek 系；当时双方具体型号未逐次记录） | 否（当时是「同模型不同路由」的降级复核） |
| t18–t25（各轮实现复核） | 复核席 ↔ 实现席 | `openai-codex/gpt-6.1-terra` ↔ `deepseek-official/deepseek-flash` | 是 |
| **t30（评测移交包复核）** | 评测席 ↔ 复核席 | **两者都是 `openai-codex/gpt-6.1-terra`** | **否（同一路由同一模型）** |
| **终检（t16 / t32）** | 复核席 ↔ 收口席 | `openai-codex/gpt-6.1-terra` ↔ `deepseek-official/deepseek-flash` | 是 |
| **收口（t15 / t31）** | 本报告作者 | `deepseek-official/deepseek-flash` | — |

必须一起读的三条限制：

1. 以上都是**登记值 / 面板标签**，没有 provider 侧回执；**底层模型身份均未独立验证**（路由标签写错、
   网关回落到别的模型，都看不出来）。
2. t30 那次是**同路由同模型**，「复核通过」只等于「另一个会话把同样的检查重跑了一遍」，不构成独立验证。
3. 复核关系随时间变过（t9 同模型 → t18 起跨模型 → t30 又回到同模型），所以**不能把任何一次的关系
   套到全部工作**；本报告的结论也不建立在「已异模型复核」这个前提上。

---

## 12. 这份报告没做什么

- 没改实现代码（`client.mjs` / `lib/` / `config.mjs` / `index.mjs` / `test/` / `package.json` 均未动）。
- 没改 `docs/recall-migration-eval.md`。
- 没升版本号、没 commit。
- 没跑 A/B（没有凭据，也不猜其它路由）。
- 没做真机写侧冒烟（会真写 L0，本任务明确禁止）。
- **没取得宿主合并后的运行时配置，也没在真实运行时验证回滚**；本报告**不保证**开关或面板改值会生效
  （§7.1 的边界框，R32-1）。
- **没在 `docs/recall-migration/` 下新增独立脚本/补丁文件**：t31 的 inScope 只允许改本报告，所以验证脚本与
  回滚补丁都以可复制代码块内嵌（§7.2 的补丁、§13 的脚本），并用「从本报告抽出代码块 → 存盘 → 实跑」验证过。

---

## 13. 附录：离线验证脚本源码（可复制复跑）

把下面整块原样存成 `<repo>/docs/recall-migration/verify-recall-switches.mjs`（导入路径按这个位置写死），
在仓库根执行 `node docs/recall-migration/verify-recall-switches.mjs`。只读：不写仓库、不发网络请求。
输出见 §7.1。

```js
#!/usr/bin/env node
// 离线探针：从单个配置文件的文本推测两个开关值 + 用 stub 客户端模拟注入 + 非默认反例。只读，不发网络请求。
// 保存为 <repo>/docs/recall-migration/verify-recall-switches.mjs（导入路径按此位置写死），在仓库根运行：
//   node docs/recall-migration/verify-recall-switches.mjs
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveConfig } from '../../config.mjs'
import { wireRecall, SOURCE_KIND, mergeHitsById, capPerSource } from '../../lib/recall.mjs'
import { renderRecallPrinciples, RECALL_PRINCIPLES_TAG } from '../../lib/prompts.mjs'

const patchPath = process.env.TDAI_PATCH
  || join(process.env.DSH_PROFILE_DIR || join(process.env.HOME, '.dsh/profiles/web'), 'cordis.patch.yml')
const block = readFileSync(patchPath, 'utf8').slice(readFileSync(patchPath, 'utf8').indexOf('- id: tdai-memory'))

/** 按「配置层字面量 > env（仅当层内引用）> 内置默认」读一个键，并返回它落在哪一层。 */
function layerOf(key) {
  const m = new RegExp(`^\\s+${key}:\\s*(.*?)\\s*$`, 'm').exec(block)
  if (!m) return { value: undefined, from: '配置层没这个键 → 内置默认' }
  const raw = m[1]
  const env = /!!js\s+process\.env\.([A-Z0-9_]+)/.exec(raw)
  if (env) {
    const v = process.env[env[1]]
    return v ? { value: v, from: `env ${env[1]}` } : { value: undefined, from: `env ${env[1]}（未设）→ 内置默认` }
  }
  if (raw === '' || raw === "''") return { value: undefined, from: '空值 → 内置默认' }
  if (/^(true|false)$/i.test(raw)) return { value: raw.toLowerCase() === 'true', from: '配置层字面量' }
  if (/^\d+$/.test(raw)) return { value: Number(raw), from: '配置层字面量' }
  return { value: raw, from: '配置层字面量' }
}

for (const key of ['recallPerSourceMax', 'recallPrinciplesEnabled']) {
  const { value, from } = layerOf(key)
  const input = value === undefined ? {} : { [key]: value }
  console.log(`${key} = ${JSON.stringify(resolveConfig(input)[key])}  ← ${from}`)
}

const HITS = [
  { id: 'i1', type: 'rule', content: 'same body', score: 0.9 },
  { id: 'i2', type: 'rule', content: 'same  body', score: 0.8 },
  { id: 'i3', type: 'note', content: 'other body', score: 0.7 },
]

async function inject(over) {
  const cfg = {
    enabled: true, recallEnabled: true, injectionEnabled: false, captureEnabled: true,
    serviceId: 's', teamId: 't', agentId: 'a', userId: 'u', recallLimit: 5, recallTimeoutMs: 3000,
    assetLoadBudgetMs: 5000, assetRetryCooldownMs: 15000, skillsEnabled: false, ...over,
  }
  const events = []
  wireRecall({ on: (ev, cb) => events.push([ev, cb]) }, {
    readEnabled: () => true,
    config: cfg,
    assets: { ensure: async () => null, warm: async () => null, peek: () => ({ ctxs: [] }) },
    client: { searchL1: async () => HITS, searchSkills: async () => [] },
    log: () => {},
  })
  const handler = events.find(([e]) => e === 'agent/pre-step')[1]
  const user = { id: 'm1', role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }
  const r = await handler({ agent: { session: { id: 's1' } }, messages: [user], turn: 1, step: 1 },
    async () => ({ kind: 'enter', messages: [user] }))
  return r.messages.find((m) => m?.source?.kind === SOURCE_KIND)?.content?.[0]?.text ?? ''
}
const l1 = (t) => t.slice(t.indexOf('<tdai_recalled_l1_memories>'))

const off = await inject({ recallPrinciplesEnabled: false })
const on = await inject({ recallPrinciplesEnabled: true })
console.log(`\n注入：关臂 ${off.length} 字符 / 开臂 ${on.length} 字符（差 ${on.length - off.length}）`)
console.log('  两臂 l1Block 逐字节相同：', l1(off) === l1(on))
console.log('  开臂 = 原则段 + 空行 + 关臂：', on === `${renderRecallPrinciples()}\n\n${off}`)
console.log('  原则段在召回块之前：', on.indexOf(RECALL_PRINCIPLES_TAG) < on.indexOf('<tdai_recalled_l1_memories>'))

const rows = [{ id: 'a', content: 'dup', score: 0.9 }, { id: 'b', content: 'dup', score: 0.8 }, { id: 'c', content: 'other', score: 0.7 }]
console.log('\n反例：')
console.log('  C3 N=1 降权不删（acb）：', capPerSource(rows, 1).map((r) => r.id).join('') === 'acb')
console.log('  C3 N=0 原顺序（abc）：', capPerSource(rows, 0).map((r) => r.id).join('') === 'abc')
console.log('  C2 同 id 合并：', mergeHitsById([{ id: 'x', content: 'm', score: 0.5 }, { id: 'x', content: 'm', score: 0.9 }]).length === 1)

const scope = await inject({ recallPrinciplesEnabled: false, recallPerSourceMax: 0 })
console.log('\n开关辖域（两开关均关）：')
console.log('  C4 仍生效（有 src= 与块头）：', scope.includes('[src=') && scope.includes('本块'))
console.log('  C6 已停（无原则段）：', !scope.includes(RECALL_PRINCIPLES_TAG))
console.log('  C2 仍生效（同 id 合并）：', mergeHitsById([{ id: 'x', content: 'm', score: 0.5 }, { id: 'x', content: 'm', score: 0.9 }]).length === 1)
console.log('  C3 已停（N=0 不降权）：', capPerSource(rows, 0).length === 3)
```

编写口径：

- 只读：不写仓库、不写 L0/L1/L2/L3、不发网络请求（检索客户端是 stub）；不打印身份值与记忆正文。
- **它是离线探针，不是运行时验证**：读的是**单个配置文件文本 + 当前 shell 的 env**（宿主进程 env 在另一个
  PID 命名空间，读不到），且注入两臂的开关值是**脚本里硬编码的**（`recallPrinciplesEnabled: false/true`），
  **没有读取**宿主合并值。所以它既不能证明运行时配置，也不能证明回滚生效（R32-1）。
- 本 profile 里两个键都不在配置层，所以脚本会显示「内置默认」——这是**正确结果**，不是脚本失效；
  要观察脚本的 env 通路，用 §7.1 的 `TDAI_PATCH=cordis.patch.yml` 命令。
