# 召回 ROI 自审计（L2 场景 + 云端 skill）

> 2026-12-12 立项实施。目标：把「记忆召回到底有没有用」从体感变成可核对的数，而不是再加一条
> 凭感觉调的旋钮。

## 1. 为什么要有它

召回块每轮都进尾部消息，是有成本的；但它有用没用，此前没有任何可核对的证据。两个后果：

- **成本看不见**：不知道召回块占本轮 prompt 的多少，也就没法判断「多注一条 L2」值不值。
- **价值看不见**：不知道模型到底读没读、引没引，调 `l2Limit` / `skillRecallMinScore` 全靠猜。

所以这里只做两件事：**记成本**、**记引用**。它不改任何注入内容 —— 关掉这个开关，召回行为
逐字节不变。

## 2. 指标口径（写死）

### 2.1 召回 token 成本

```
recallTokens = 注入的通知块 tokens
             + 本轮按需拉起的正文 tokens（tdai_read_scene / tdai_skill_view 的结果）
```

- 通知块 = `<tdai_recalled_L2_scene_index>` + `<tdai_recalled_L1_memories>` +
  `<tdai_recalled_skills>` + `<tdai_recall_usage_principles>`（若开）。价格用
  `ctx.tokenMeter.estimateMessage()`；无 token-meter 时退固定启发式
  `ceil(chars / 4) + 8`（与 `dsh-token-meter` 的 `CHARS_PER_TOKEN=4`、`BLOCK_OVERHEAD=4`、
  `ROLE_OVERHEAD=4` 同口径）。
- **为什么要算拉正文**：召回块只是索引，真正贵的是模型顺着索引把 L2 全文 / skill 正文拉进
  上下文那一下 —— 单条 L2 摘要实测最长 8,530 字符，比整块索引还贵。只算注入块会系统性低估。
- 归属：只有**本轮召回块里出现过**的条目才认领展开成本；模型自己翻别处的正文不计。

### 2.2 token 占比

```
sharePct = recallTokens / promptTokens × 100
promptTokens = ctx.tokenMeter.contextPressure(session).pressureTokens （provider 报的最近一次请求 prompt）
```

- 退 `projectedTokens`；都没有 → `sharePct = null`，面板显「不可得」而**不显 0**
  （0 会被读成"召回免费"）。
- 分母是**本轮最近一次请求**的 prompt，不是会话累计：一轮里工具续步会让 prompt 变长，
  取最后一次是保守值（占比偏小），面板文案按这个口径写。

### 2.3 引用判定：强 / 弱 / 不可判定

| 档位 | 判据 | 证据串 |
| --- | --- | --- |
| **强引用** | 本轮调用了 `tdai_read_scene{path}`（命中 L2 的 path）或 `tdai_skill_view{skill_name}`（命中 skill 名） | `tool:tdai_read_scene` |
| **弱引用** | 本轮 assistant 回复正文里出现该条的 distinctive clue | `text:<clue>` |
| **未引用** | 有 clue，但强 / 弱都没命中 | —— |
| **不可判定** | 抽不出 clue | —— |

```
引用率 = (强 + 弱) / 可判定条目数      （不可判定不进分母）
强引用率 = 强 / 可判定条目数
```

**clue 的抽法**（`extractClues`）：条目 id 本身（L2 场景路径 / skill 名）+ 正文里的
**结构性写法**：带扩展名的文件路径、反引号片段、带 `_`/`-`/`.` 分隔符的拉丁标识符。
普通中文词一律不收 —— 「记忆」「召回」这类词在回答里出现得比什么都多，收进来等于全命中。
每条最多 6 个 clue，纯数字与常见停用词丢弃。

## 3. 它证明什么、不证明什么（必须写在面板里给人看）

- **强引用**：正文进过上下文，近乎确定「被看过」——但**看了不等于用了**。
- **弱引用**：只证明「这个字符串在回答里出现过」。两个已知方向：
  - **误报**：模型写「我查了 `X`，但与本次无关」也会命中；
  - **漏判**：模型意译、复述结论、按记忆里的偏好办事但没点名 → 记未引用。
- 所以这个数**不是「使用率」**，是「**点名 / 取正文率**」：可复现、可对账的下界指标。
- 人可复核：面板每条给命中的 clue 与**命中原句片段**（前后各 40 字），判真伪只需扫一眼。
- 不做语义级判定（要再调一次模型，属另一件事）——列在 §8 未闭合。

## 4. 范围与轮次口径

- **只统计 L2 场景与云端 skill**。L1 原子记忆不建条目统计（原子记忆没有统计价值），
  但它的字符成本照算（`segments.l1`），因为它确实进 prompt。
- **只审计成功轮**（`turn/end.reason.kind === 'completed'`）。失败 / 中止轮的半截回答
  不构成「没用到记忆」，把它们算进分母等于把失败率伪装成零引用。
- 一轮只记一条（召回本身是 turn 级去重）；多步轮的回答文本与工具调用全轮累计，
  文本上限 20,000 字符。

## 5. 落盘与隐私

路径：`<DSH_HOME>/storages/tdai-memory-plugin/recall-roi.json`（与 ds-bot 台账同目录）。

```jsonc
{
  "version": 1, "updatedAt": "2026-12-12T05:20:00.000Z",
  "scopes": { "<workspace>\u0000<teamId>\u0000<agentId>": {
    "workspace": "...", "teamId": "...", "agentId": "...",
    "turns": 42, "recallTokens": 51200, "promptTokens": 1720000 } },
  "items": { "<scope>": { "<kind>:<id>": {
    "kind": "l2", "type": "l2:scene", "label": "≤80 字",
    "recalls": 12, "strong": 3, "weak": 1, "undecidable": 0,
    "expandTokens": 4200, "lastRecalledAt": 1765500000000, "lastCitedAt": 1765500000000 } } },
  "turns": [ { "m": "<assistant messageId>", "s": "<sessionId>", "t": 7, "sc": "<scope>",
    "at": 1765500000000, "rt": 1812, "pt": 41000, "sh": 4.4,
    "seg": { "principles": 0, "l2": 1200, "l1": 480, "skills": 300, "expand": 620 },
    "items": [ { "k": "l2:…", "st": "strong", "xp": 620, "c": "…" } ],
    "counts": { "decidable": 3, "strong": 1, "weak": 1 } } ]
}
```

- 上限：`turns` 环 **300**、`items` **1500**（超额丢「最久没被召回」的）、`scopes` 不限。
- 写盘：`*.tmp-<pid>-<rand>` + `rename`，串行队列 + 800 ms 合并（一轮只落一次）。
- 损坏语义（与 ds-bot 台账**相反**）：解析失败 / 版本不符 → 备份成
  `recall-roi.json.corrupt-<ts>`，从空表继续并告警。审计数据可再生，不许把插件卡成只读。
- 写失败：告警一次，本进程停止落盘，内存统计继续服务路由。
- **隐私**：只落 id / 类型 / ≤80 字标签 / 计数 / 时间戳。**不落记忆正文、不落 assistant 原文、
  不落用户 query**。命中片段只存在内存里（重启后历史轮次只有状态与 clue，没有原句）。

## 6. 展示

### 6.1 每轮末尾的图标

- 宿主唯一能往消息图标行放东西的插槽是 `conversation.chat.assistant-actions`，它渲染在
  copy 与 branch 之间、**用量 pill 之前**。要落在「用量之后」，只能给自己的容器加
  `order: 999`（flex 顺序）把它排到行尾 —— 这是显示层位移，宿主结构变化时它只会退回
  copy/branch 之间，不报错、不丢功能。
- 文案：`召回 4.4% · 2/3`（占比 · 引用数 / 可判定条数）；窄屏（<480px）只留图标。
- 点击开面板：成本三项（召回 / 本轮请求 / 占比）、引用（强 / 弱 / 率）、注入分项、
  按需拉起正文 tokens、不可判定条数、逐条明细（类型 + 次 / 强 / 弱 / 不可判定 + 证据 + 原句）、
  以及一句「这是点名 / 取正文率，不是语义使用率」。
- 这一轮没有召回 → 接口答 404 → 不出图标（不占地方、不显 0）。
- **面板皮肤（2026-12-12 两轮修完）**：目标是与用量面板同一张皮。
  - 第一轮照抄 `stat-dialog.module.css`：底色 `--dsw-specific-menu` + `backdrop-filter:
    var(--dsw-menu-backdrop-filter)` + `--dsw-elevation-stroke-color` 描边 +
    `box-shadow: var(--dsw-elevation-prominent)` + `--dsw-radius-lg` + 12/18 字号行高。
    computed 八项与真实用量面板逐项相等（浅色 / 深色各验一遍）。
  - 第二轮暴露真问题：`--dsw-specific-menu` 是**半透明**的（浅色 `#fcfdfeb3` /
    深色 `#303136a3`），用量面板之所以看着是"实心白卡"，是因为它背后是页面背景；
    本面板浮在**聊天正文**上方，浅色下那 30% 的透明把正文原样透上来（用户真机截图：
    字都能看清）。容器内的 `backdrop-filter` 还会被 backdrop root 吃掉，跨宿主版本不可靠。
  - 最终做法：**portal 到 `document.body`**（与宿主一致，`react-dom` 走外部依赖）+
    **不透明表面** —— `background-color: var(--dsw-alias-bg-layer-1)` 打底，再叠一层
    半透明的 `--dsw-specific-menu` 保住宿主的色系：浅色 ≈ 纯白、深色 ≈ `#2b2c30`，
    背后是什么都透不上来。面板里不写死任何颜色，切主题自动跟随。
  - 深色真机截图：[recall-roi-panel-dark.png](recall-roi-panel-dark.png)。
- **翻边与限高**：宿主的面板用 CSS anchor positioning + `position-try-fallbacks` 自动翻边；
  本插件不引 react-dom（不做 portal），改成打开时量最近的滚动容器：上下哪边空间大往哪边开，
  并把高度卡在该侧可用空间内。不这么做时，靠近视口顶部的轮次会把面板顶出容器、标题被裁掉。

### 6.2 设置页「召回 ROI」Tab

按 **工作区 × agent** 分块：

- 概览：轮次 / 条目召回次数 / 引用率 / 平均 token 占比；
- **召回最多 Top-5 L2**（场景 / 召回 / 强 / 弱 / 引用率 / 正文 tokens）；
- **召回最少 Bottom-5 L2**（同上，零引用条目在场景名后标注）；
- **零引用类型清单**：`recalls ≥ 10 且 强+弱 = 0`，标「建议降权 / 停注（仅供参考）」；
- 存储路径、文件大小、最近写入时间、刷新按钮。

**不做自动降权 / 停注**：那会改召回输出面，而且停注之后就再也测不到它有没有用 ——
指标会自毁。这里只出建议，动手等拍板。

## 7. 接口

两条只读 GET，挂在 `/api` 之下（浏览器用**文档相对**路径 `api/tdai-memory/...`，
宿主挂在子路径下也能用），响应带 `cache-control: no-store`：

| 路径 | 用途 | 响应 |
| --- | --- | --- |
| `/api/tdai-memory/recall-roi/turn?messageId=<id>` | 单轮明细 | `{ ok, turn }`；未知 id → 404 `{ ok:false, error:'not-found' }` |
| `/api/tdai-memory/recall-roi/stats` | 按 workspace×agent 汇总 | `{ ok, generatedAt, storePath, storeSize, totals, scopes[] }` |

宿主没有 `client-connection`（headless / 非 Web）时两条路由都不注册，采集与落盘照常。

## 8. 常量与未闭合

| 常量 | 值 | 位置 |
| --- | --- | --- |
| `ZERO_CITE_MIN_RECALLS` | 10 | `lib/recall-roi.mjs` |
| 单轮回答文本上限 | 20,000 字符 | 同上 |
| 每条 clue 上限 | 6 | 同上 |
| turns 环 / items 上限 | 300 / 1500 | `lib/recall-roi-store.mjs` |
| 落盘合并窗口 | 800 ms | 同上 |

**未闭合（如实列出缺口与补法）**：

1. **语义级使用无法自动判定**。补法：拿一轮真实会话做人工标注（面板已有原句片段），
   再决定是否值得引入一次模型判定（成本 / 延迟都要单列）。
2. **`sharePct` 的分母是「本轮最近一次请求」**（多步轮偏保守）。补法：若 token-meter
   暴露每步请求的 prompt 序列，可改成「注入后第一次请求」的口径。
3. **图标位置靠 flex `order`**，不是宿主提供的「用量之后」插槽。补法：向 DSH 提一个
   `assistant-actions` 之后的位置，或等宿主把 usage 也做成 slot。
4. **白肤没有留像素截图**：不透明底 + 主题 token 意味着"背后透不上来"是结构性的，
   但浅色下的实际观感（`#fff` 打底 + 70% `#fcfdfe` 叠色）只做了数值核验。
5. **面板用 portal 后不再受滚动容器裁剪**，但仍按视口量位：上下翻边 + 高度卡在该侧可用空间；
   宿主用的是 CSS anchor positioning + `position-try-fallbacks`，两者视觉一致、实现不同。
6. **展开成本只覆盖 `tdai_read_scene` / `tdai_skill_view`**；`tdai_memory_search` /
   `tdai_conversation_search` 等主动检索不计入召回成本（它们不是召回块引出的）。
7. **L1 只计成本、不计引用**（2026-12-12 决定）。若以后需要 L1 的"被引用"证据，
   得先解决「原子记忆没有稳定可点名的身份」这个问题。
