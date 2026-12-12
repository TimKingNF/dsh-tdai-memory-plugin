# 06 · dsh 可落地改进方案（八项齐备 + 反误判）

> **定位**：本文是 `05-comparison.md` §七 交接的落地版。输入为 `05`（差异与交接）、`03`（loop/提示词/压缩）、`04`（工具/权限/子代理）与 `02`/`02b`（opencode / codex 机制）。**不新取外部证据**，但**所有「dsh 当前如何」的断言都回本机源码复核过一遍**（见 §4「已排除」）。
> **版本锚点**：dsh **0.2.2-rc.5**（本机 `node_modules/@deepseek-ai/dsh/`），取数日期 **2026-12-11**。行号均对该版本。
> **路径约定**：`$P = <dsh 安装目录>/node_modules/@deepseek-ai`；`$D = <dsh 安装目录>/docs`。插件包源码在 `$P/dsh-*/src/`。
> **本机部署事实**（影响所有数字，先声明）：profile `web` 的默认路由是 `opencode-go/deepseek-v4.1-flash`，其 `contextWindow: 1000000`、`maxTokens: 384000`（`~/.dsh/profiles/web/cordis.patch.yml:60-69`）；`compaction`/`spill`/`pruner` 未被 profile 覆盖，走 `dsh-base` 出厂值。

---

## 一、结论摘要（12 行）

1. **可排期的方案共 9 条**：P0 3 条（预算执行、压缩触发点、压缩锁与失败可观测）、P1 3 条（两把刀统一、子代理结果、权限表达力）、P2 3 条（错误结构化、stock 权限链空转、断流归一化）。
2. **反误判检查推翻了 8 条流行断言**，其中 4 条直接改变了方案形态与成本：dsh **有** token 计量服务、**有**压缩九旋钮、**有** compaction 失败落盘字段、**有**可被插件调用的硬停（`agent.cancel({kind:'hook'})`）。因此「预算执行」不必等内核，**插件即可做到硬止损**。
3. **最便宜的高收益项是 P0-2**：本机路由的压缩触发点是窗口的 **55.0%**（550 464 / 1 000 000），不是文档暗示的 80%；缺口来自 `headroomTokens` 是绝对量、且 `reservedCompletionTokens` 取适配器 `maxTokens` 全量（384K）。改一个配置键 + 一个内核比例项即可。
4. **最危险的一项是 P0-3**：一次「`compaction/start` 已落盘、`compaction/end` 未落盘」的崩溃，会让该会话**永久失去自动压缩**；放行条件只有 `session/end-seed`，而它只在 fork/seed 时写。这不是性能问题，是会话可用性问题。
5. **P0-1 的正确做法是两段式**：软着陆（注入「收尾」消息 + 用 `tools/pre-execute` 关掉工具）＋硬止损（`agent.cancel({kind:'hook', reason:'budget-exhausted:...'})`），两者都是公开事件/API，**零内核改动**；把 `TurnEndReason` 增加 `budget-exhausted` 变体留作抛光（`TurnEndReasonMap` 本身是 merge-extensible 的，见 `$P/dsh-session/src/types.ts:203-238`）。
6. **P1-1 的根因不是「两个预算」而是「两个单位 + 两个时机」**：spill 用 token 估算（12 500）发生在进 surface 之前；pruner 用 Unicode code point（8 192≈2K token）发生在到达压缩阈值之后、并且**就地 replace 历史节点**。单位统一到 token 后，「剪两次」和「剪完再被摘要」这两笔重复成本才可归因。
7. **P1-2 的缺口是「默认不作为」而不是「没有能力」**：`SubagentActivationSpec.outputSchema` 存在、`structured.ts` 有实现、settlement 消息能带 `Structured result:`；但 stock 的 `subagent` 工具从不传它。所以方案是「补默认值 + 给结果加 locator」，不是从零造结构化。
8. **P1-3 的可行路径是 `tools/pre-execute` 返回 `ask`**：这条分支在 stock 里没有生产者（唯一生产者 `dsh-experimental-auto-review` 默认未挂载），但接口完整。规则表插件可以合法占用它，`ask` 会走既有 approval 通道。
9. **必须改内核的只有 5 处（+1 可选）**（§6 单列）：`TurnEndReason` 抛光、`compaction/abandon` 事件、`ToolErrorInfo.nextAction`、`headroomRatio`/`reservedCap` 阈值算法、`subagent` outputSchema 透传；可选的第 6 处是 permission preset 事务化。其余 9 条方案都有「插件/配置层先行」的落地形态。
10. **不建议做的 6 个候选**（§4.2）：provider 原生加密压缩、Code Mode 收编工具、文件级 `/undo` 快照、LSP 运行时、把 `tools.guard` 铺满全包、给 `spill` 加行数上限。理由分别是「与 append-only 可重放公理冲突」「已有 PTC」等。
11. **总成本 21–31 人日**：只做 9 条方案的插件/配置形态是 21–27 人日（含测量基建 2 人日）；连可选内核抛光一起做是 28–31 人日。涉及 9 个内核包 + 6~7 个新插件包。
12. **测量不需要自建体系**：`dsh-session-query`（事件级读）＋ `tokenMeter` 的 `tokenUsage`/`contextPressure` 投影 ＋ `sessionStats`（turn/step/首字时延）已能支撑本文全部指标；每条的「怎么量」在正文第 4 项里给到具体投影/事件名。

---

## 二、口径与非目标

### 2.1 口径

- **「问题」必须有判据**：每条给 `file:line` 或文档定位，且写出「当前实际值」与「期望值」。没有当前值的断言不进正文（进 §4）。
- **「可借鉴」必须给代价**：谁的做法、链接、它解决了什么、它在原处付出什么。**不给代价的借鉴等于广告**。
- **「改动点」必须能落到包/文件/接口/默认值/开关**：写清是「新增插件」「改既有插件」「换默认 preset」还是「改内核」。
- **「预期收益」必须可测**：给指标名 + 数据来源（投影名 / 事件名 / CLI），不写「更好」。
- **「成本」给人日区间 + 涉及包数**，不确定处写不确定来源。
- **「优先级」给一句「不做会怎样」**。

### 2.2 非目标（硬边界）

1. **不改 dsh 上游仓库代码**：本方案所有「改内核」条目都是**给上游的提案**，不构成本仓库的改动；本仓库（`dsh-tdai-memory-plugin`）只承接「新插件」类条目。
2. **不重写内核**：不碰 `agent-loop` 的 turn/step 骨架、不改 `dsh-session` 的 append-only 模型、不改工具值/渲染双契约。
3. **不为了对齐而牺牲 dsh 更严的 5 处**（`05#§7.2`）：值/渲染双契约、重试与工具执行的结构性隔离、持久化 fail-closed、并行 model-order 连续提交、fork seed + 深度单调。
4. **不做跨 harness 的语义搬运**：`isConcurrencySafe`、`claude-agent provider 串行`、opencode 的「6 层」这类已被裁决为不可互译的说法，不作为设计依据（`05#§5.1`）。

---

## 三、方案正文

> 排序：P0（3）→ P1（3）→ P2（3）。每条按「1 问题 / 2 可借鉴 / 3 改动点 / 4 预期收益 / 5 风险与回滚 / 6 成本 / 7 优先级 / 8 排期拆分」八项写全。

---

### P0-1 · 预算执行：给 turn 加「步数 + token」双档止损

**1. 问题**

dsh 主会话**没有任何 turn / step / token 预算**：

- `agent-loop` 的配置面只有 `maxParallelToolCalls` 和 per-agent 路由（`$P/dsh-agent-loop/src/index.ts:294-306`），没有 `maxSteps`/`maxTurnTokens`。
- `turn()` 是 `while (true)`，只有 `preStep` 的 reject 与 abort 能打断（`$P/dsh-agent-loop/src/agent.ts:333-438`）；`step()` 无计数上限（`:441-616`）。全仓 `src/` 内 `maxTurns|maxSteps|maxIterations|maxTurnTokens` **零命中**（复核命令见 §4.1 E-01）。
- 唯一带轮次上限的是 `dsh-tool-goal` 的 `maxGoalRounds`，且它是**必填无默认**的入参（`$P/dsh-tool-goal/src/index.ts:68/97`），只管 goal 自动续跑，不管普通 turn。
- 反差：**计量服务是现成的**——`dsh-token-meter` 在 stock 里已挂载（`$P/dsh-base/cordis.patch.yml:352-353`），暴露 `measure()`/`estimateMessage()` 与四个投影（`tokenUsage`/`contextPressure`/`tokenMeasurement`/`contextBreakdown`），但它的 README 自陈 **"adds no model-visible content and makes no loop decisions"**。

判据：一次无人值守的长任务里，`turn` 的 step 数可以无限增长；没有 `turn/end{kind:'budget-*'}` 这类终态，事后无法从日志区分「跑完了」与「跑飞了被人按停」。

**2. 可借鉴机制及来源**

| 来源 | 做法 | 解决了什么 | 在它原处的代价 |
|---|---|---|---|
| opencode（`dev@f7c122cc`）软步数上限：注入 `MAX_STEPS_PROMPT` 当上一条 assistant 消息 + `toolChoice: 'none'` 但**保留 tools 定义**（`02#三`；[tools 文档](https://opencode.ai/docs/tools/)） | 到上限后不是硬杀，而是「告诉模型收尾、并临时禁工具」 | 模型有机会产出可用总结；保留 tools 定义是为了**不破坏缓存前缀** | 软限制可被绕过（模型仍可能在文本里假装继续）；多一轮请求成本 |
| Codex `rust-v0.177.1` 无 turn 上限但靠压缩兜底（`02b#轴3`；`$<codex>/core/src/session/turn.rs:820` 注释）；[Unrolling the Codex agent loop](https://openai.com/index/unrolling-the-codex-agent-loop/) | 不设 step 上限，用「压缩足够狠」保证不爆窗 | 不误伤合法的长任务 | **没有止损线**；无人值守场景只能靠外部 timeout |
| Claude Code `Stop` hook 连续续跑 8 次封顶（`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` 可提；`01#轴3`，[hooks 文档](https://code.claude.com/docs/en/hooks)） | 给「额外的续跑」单独计数，而不是给正常 step 计数 | 只惩罚「该停不停」，不惩罚「活多」 | 语义绑定在 hook 机制上，换 harness 不可移植 |

dsh 的处境与三家都不同：它有精确计量（provider-reported `turnUsage`）却不用，所以**不需要抄「估算预算」的那一半**，只需要抄「到限怎么优雅退出」。

**3. 具体改动点**

新增插件包 **`dsh-agent-budget`**（本地插件，不属上游）：

- 挂载点：`ctx.on('agent/pre-step', handler)`，**必须 `await next()` 之后再判定**，这样它在 `compaction-basic` 的 pre-step 监听之后执行，读到的是**压缩后**的计量（`compaction-basic` 的监听注册在 `$P/dsh-compaction-basic/src/index.ts:156-173`，无 `prepend`）。
- 计数：`payload.turn`/`payload.step` 直接给步数；token 用 `ctx.tokenMeter.measure(session).totalTokens` 在 turn 起点取基线、每步取增量（`measure` 是 O(surface) 的纯函数，无模型调用）。
- 软着陆（`softStepLimit` 命中）：在返回的 `decision.messages` 末尾追加一条 `user` 消息（内容固定、可 grep）：`[budget] step {n}/{limit} reached. Stop starting new work; produce your final answer now, listing what is done and what remains.` 同时注册一个临时 `tools/pre-execute` 监听，对**非只读**工具返回 `{kind:'deny', reason:'budget soft limit reached; no new tool work', info:{name:'BUDGET_SOFT', code:'BUDGET_SOFT_LIMIT'}}`（`deny` 分支见 `$P/dsh-tools/src/pipeline.ts:204-227`）。
- 硬止损（`hardStepLimit` / `hardTurnTokens` 命中）：`agent.cancel({kind:'hook', reason:'budget-exhausted: steps=61 tokens=512340'}, {keepInbox:true})`。**这是本文最重要的一条可行性发现**：`AgentCancelCause` 有 `hook` 变体（`$P/dsh-session/src/types.ts:194-198`），`cancel()` 在 `Agent` 接口上公开（`$P/dsh-agent/src/runtime-types.ts:213`），loop 会把它映射成 `turn/end{kind:'aborted', reason:{kind:'hook', reason}}`（`$P/dsh-agent-loop/src/agent.ts:94-108`、`:428`）。`keepInbox:true` 保住用户排队的下一条消息（`$P/dsh-agent/src/runtime-types.ts:44-51`）。
- 开关与默认值（preset/配置层）：
  ```yaml
  - id: agent-budget
    name: dsh-agent-budget
    config:
      softStepLimit: 40        # 0 = 关
      hardStepLimit: 60
      softTurnTokens: 0        # 0 = 只用步数
      hardTurnTokens: 700000   # 建议 ≈ 窗口 × 0.7，低于压缩阈值触发点，避免与压缩抢跑
      appliesTo: main          # main | all（all 含子代理）
      exemptPresets: [plan]    # plan mode 下放宽
  ```
  默认**开启步数档、关闭 token 档**（token 档需要先按本条第 4 项定基线，否则容易误伤）；提供 `DSH_AGENT_BUDGET=off` 环境变量旁路。
- 与压缩的关系：`hardTurnTokens` 必须**小于** P0-2 修好后的压缩触发点（80% 窗口），否则会出现「刚要压缩就被预算杀掉」。

**4. 预期收益（可测）**

| 指标 | 现在 | 目标 | 怎么量 |
|---|---|---|---|
| 单 turn step 数 P99 | 无上限，需先测基线 | ≤ `hardStepLimit` | `dsh-session-query` 按 `turn/start`→`step/start` 计数，跨会话聚合 |
| 单 turn 总 token P99 | 无上限 | ≤ `hardTurnTokens` | `tokenUsage` 投影（`$P/dsh-token-meter/src/usage-projection.ts:112`，provider 精确值，含 cache 分桶） |
| 预算止损发生率 | 0（不存在） | 灰度期 1–5%，稳定后 <1% | 统计 `turn/end.reason.kind='hook'` 且 `reason` 前缀为 `budget-exhausted:` |
| 止损后可恢复率 | n/a | ≥70%（用户 5 min 内继续同一会话） | `turn/end`（预算）后 5 min 内出现新 `turn/start` 的同会话比例 |
| 人工中断率 | 未知 | 下降 ≥30% | `turn/end.reason.kind='aborted'` 且 `reason.kind='user'` 的会话占比 |

**5. 风险与回滚**

- **误伤长任务**（最大风险）：一个合法的 80 步重构会被腰斩。缓解：默认值给宽（40/60）、`plan` preset 豁免、软着陆先给模型一次收尾机会、`keepInbox` 保住排队消息。回滚：`DSH_AGENT_BUDGET=off` 或删插件条目，**无持久化副作用**（预算状态只在进程内）。
- **与 `agent/turn-stopping` 冲突**：budget 的硬停走的是 abort 而不是 turn-stopping，不参与 steer 协商，可能抢在另一个插件的收尾逻辑之前。缓解：软着陆阶段先 `await next()` 让其它监听跑完。
- **把 `aborted` 当成「用户取消」的消费者会误报**：UI/统计里 `aborted` 语义被扩宽。缓解：reason 字符串固定前缀，同时推动 §6 K1（新增 `budget-exhausted` 终态）。
- **token 档与压缩互相打架**：见改动点最后一条，`hardTurnTokens` 必须低于压缩触发点。
- **回滚判据**：连续 2 周 `budget-exhausted` 命中里「用户随后放弃」>50%，说明阈值过紧，回退到只开步数档。

**6. 实现成本**

- 插件本体（含软/硬两段、临时 pre-execute 门、配置校验、单测）：**2–2.5 人日**，1 个新包。
- 若同时做 §6 K1（`TurnEndReason` 增加 `budget-exhausted` + UI 文案）：**+1 人日**，1 个内核包。
- 不确定来源：`tools/pre-execute` 的临时监听在**并行批**里的行为（10 路并行时是否每路都过）未实测，需在子任务 3 里验证。

**7. 优先级：P0**

依据：不做的话，无人值守/脚本化场景**没有止损线**，成本与时长都不可控；而竞品里 opencode 有软上限、Claude 有 hook 封顶，dsh 是唯一「有计量、无预算」的一家——这是能力缺口而不是取舍。

**8. 排期拆分（每条 ≤1 人日）**

| # | 子任务 | 验收判据 |
|---|---|---|
| 1 | 写基线脚本：用 `dsh-session-query` 扫最近 30 个会话，输出每 turn 的 step 数与 token 分布（P50/P95/P99） | 脚本产出 CSV + 一页分布图；`step/start` 计数与 `sessionStats` 的 step 总数一致（误差 0） |
| 2 | 插件骨架：pre-step 监听 + 步数计数 + 软着陆消息注入 | 单测：构造 41 步 turn，第 41 步的 `decision.messages` 末尾出现 `[budget]` 消息；无预算时消息不出现 |
| 3 | 临时 `tools/pre-execute` 门：软限后 deny 非只读工具 | 单测：软限后 `write` 被 deny 且 `error.info.code='BUDGET_SOFT_LIMIT'`，`read` 仍 allow；10 路并行批里 10 个调用都收到 deny |
| 4 | 硬止损：`agent.cancel({kind:'hook'})` + `keepInbox` | 集成测：60 步触发后日志出现 `turn/end{kind:'aborted',reason:{kind:'hook',reason:'budget-exhausted:...'}}`，且排队消息仍在 inbox（`next-turn` 非空） |
| 5 | 配置校验 + 豁免 + 环境变量旁路 + 文档 | `appliesTo`/`exemptPresets` 非法值在加载时报错；`DSH_AGENT_BUDGET=off` 下 100 步不触发 |
| 6 | （可选，内核）`TurnEndReasonMap` 增 `budget-exhausted` + 客户端文案 | 类型检查通过；`turn/end` 写出新 kind；旧日志 replay 不报错（格式校验通过） |

---

### P0-2 · 压缩触发点：把 `headroomTokens` 从绝对量改成「窗口比例 + 上限」

**1. 问题**

`compaction-basic` 的触发点是

```
messageBudgetTokens = contextWindow - reservedCompletionTokens        $P/dsh-compaction-basic/src/config.ts:172
pressureBudgetTokens = messageBudgetTokens - headroomTokens           :181
thresholdTokens = floor(min(contextWindow * thresholdRatio, pressureBudgetTokens))   :191-194
```

默认 `thresholdRatio=0.8`、`headroomTokens=65_536`（`:20`、`:75`），而 `reservedCompletionTokens = header.maxTokens ?? adapter.defaultMaxTokens ?? 0`（`$P/dsh-compaction-basic/src/index.ts:65-67`）。

**问题不在 0.8，在两个减法项都是绝对值、且 `maxTokens` 取全量。** 代入本机部署（`1_000_000` / `384_000`）：

| 路由（窗口 / 输出上限） | thresholdTokens | 占窗口 | 谁 binding |
|---|---|---|---|
| **本机 `opencode-go/deepseek-v4.1-flash`（1 000 000 / 384 000）** | **550 464** | **55.0%** | headroom 项 |
| `opencode-go/claude-haiku-5-5`（1 000 000 / 128 000） | 800 000 | 80.0% | `0.8W` |
| DeepSeek 官方 `deepseek-flash`（1 048 576 / 未声明或 65 536，两种算法结果相同） | 838 860 | 80.0% | `0.8W` |
| Anthropic 200K / 8K | 126 464 | 63.2% | headroom 项 |
| 通用 128K / 8K | 54 272 | 42.4% | headroom 项 |

binding 分界：`0.8W ≤ W − maxTokens − headroom` ⇔ `W ≥ 5 × (maxTokens + headroom)`。本机路由需要 `W ≥ 2 247 680` 才能让 80% 生效。

判据：本机默认路由下，**25% 的窗口（249 536 token）永远不会被使用**就被摘要；而 `05#C2` 已裁决「按 80% 调参会完全错向」——真正要改的是**减法项**，不是 ratio。

**2. 可借鉴机制及来源**

| 来源 | 做法 | 解决了什么 | 代价 |
|---|---|---|---|
| opencode：`threshold = W − max(0.15W, 16k)`（`compaction.ts:1229-1237`；[compaction 文档](https://opencode.ai/docs/compaction/)） | 预留量是**窗口比例**，带一个最小值下限 | 大窗口时预留按比例放大，小窗口时保底 | 小窗口（<107K）时 16k 固定值占比过高 |
| Codex：压缩后保留最近用户消息到 **20 000 token** 预算、初始上下文当 prefix 重灌（`02b#轴2`；[上下文压缩分析](https://kangwooklee.com/blogs/codex_context_compaction.html)） | 预留与保留都**按用途分档**，不是一个数 | 「留多少给输出」与「留多少给压缩自身」分开 | 两个旋钮，调参面变大 |
| Claude Code：触发点是**模型级窗口**而非固定比例（`01#轴2`；[context-window 文档](https://code.claude.com/docs/en/context-window)） | 由模型元数据决定，不猜 | 跨模型不跑偏 | 换模型即换行为，不可预期 |
| 通用原则（三家共有）：`reserved` 取**实际请求的 max_tokens**，不是适配器上限 | 避免「声明能出 384K 就预留 384K」 | 大多数请求只出 8–32K | 需要 header 如实携带 |

**3. 具体改动点**

**阶段 A（配置层，零代码，可立即做）**：按路由写 `modelPolicies`，把本机路由的 `headroomTokens` 调到「让 80% binding」的值，或干脆显式给 `thresholdRatio`。`modelPolicies` 支持 per-route 覆盖 `thresholdRatio/headroomTokens/retainRatio/retainTokens/maxTokens/compactionRetries/maxOverflowRetries`（`$P/dsh-compaction-basic/src/config.ts:38-45`、`:122-137`）。

```yaml
- id: compaction-basic
  name: '@deepseek-ai/dsh-compaction-basic'
  config:
    modelPolicies:
      - provider: opencode-go
        model: deepseek-v4.1-flash
        headroomTokens: 0        # 让 0.8W 成为唯一约束（代价见风险）
        # 或更保守：headroomTokens: 20000 → threshold = min(800000, 1000000-384000-20000)=596000=59.6%
      - provider: anthropic
        model: '*'
        headroomTokens: 16000    # 200K 窗口下 → threshold = min(160000, 200000-8000-16000)=160000=80%
```

**阶段 B（内核，1 个包）**：`dsh-compaction-basic` 增加两个键：

- `headroomRatio`（默认 0.1）：`effectiveHeadroom = min(headroomTokens, floor(contextWindow * headroomRatio))`。
- `reservedCompletionTokensCap`（默认 65 536）：`reserved = min(header.maxTokens ?? defaultMaxTokens ?? 0, cap)`。

即 `threshold = floor(min(W*thresholdRatio, W - min(reserved, cap) - min(headroom, W*headroomRatio)))`。两个键都要能被 `modelPolicies` 覆盖（沿用现有 `POLICY_CONFIG_KEYS` 机制，`:34-45`）。

**注入顺序**：无（阈值在 `compactWithHeader` 内计算，无事件顺序问题）。
**开关名**：`headroomRatio`、`reservedCompletionTokensCap`；两者 `undefined` 时保持旧行为（**默认兼容**，不做隐式行为变更）。

**4. 预期收益（可测）**

| 指标 | 现在（本机） | 目标 | 怎么量 |
|---|---|---|---|
| 触发点占窗口比 | 55.0% | 80.0%（`headroomRatio:0.1` → headroom=`min(65536, 100000)`=65 536；`reservedCap:65536` → reserved=65 536；`min(800000, 1000000−65536−65536)=800000`） | 离线：用 `resolveCompactSpec` 的公式对每条路由算一遍；在线：压缩发生时读 `tokenMeasurement` 投影的 `totalTokens` |
| 单会话压缩次数 | 基线待测 | 下降 ≥30% | 计 `compaction/start` 事件数 / 会话 |
| `compaction still above threshold` 错误数 | 基线待测 | 不上升（这是回滚判据） | `logger.warn` + `compaction/end{error}` |
| 上下文重放 token（每请求 prompt token） | 基线待测 | 同等任务下 +30~45% 可用上下文 | `tokenUsage` 投影的 `uncachedInputTokens` 与 `cacheReadTokens` |

**5. 风险与回滚**

- **更晚压缩 = 溢出概率上升**：溢出会走 `context-overflow` 分支并把保留预算置 0（`$P/dsh-compaction-basic/src/index.ts:305` 附近），也就是「一定降下来但可能只剩最后一条」。缓解：`headroomRatio` 不要设 0（留 10% 给「摘要调用本身」和突发）；灰度先只动一条路由。
- **`headroomTokens: 0` 的副作用**：`:181-188` 有 `pressureBudgetTokens <= 0` 的硬校验，0 是合法值但会让预留完全消失；`compaction` 的摘要请求本身也要占窗口，极端情况下会连续两次压缩。**建议用 `headroomRatio` 而不是设 0**。
- **`reservedCap` 会违反适配器的 max_tokens 声明**：如果某适配器真的会一次输出 384K，压缩会在输出未完成时判定「还有空间」。缓解：cap 默认取 65 536，而不是更小；只对「声明值远大于实际使用」的路由启用。
- **回滚**：删两个配置键即回到旧行为（阶段 B 的默认值必须是「不改变旧行为」）。
- **可观测缺口**：当前没有投影暴露 `thresholdTokens`，只能离线算。建议顺手加一个 `compactionPressure` 投影（P2 级，不在本条目）。

**6. 实现成本**

- 阶段 A：**0.25 人日**（改 preset + 一条路由一条路由核对），0 个包。
- 阶段 B：**1–1.5 人日**，1 个内核包（含 `resolveCompactSpec` 单测与断言 `retainTokens < thresholdTokens` 的边界）。
- 不确定来源：本机以外的路由（`minimax-cn`、`openai-codex`、`kimi-coding`，`~/.dsh/profiles/web/cordis.patch.yml:179-184`）的 `contextWindow`/`maxTokens` 未逐个核对，阶段 A 需要先补一张路由表。

**7. 优先级：P0**

依据：不做的话，本机默认路由**白扔 25% 窗口**，且这个数字会随「换个输出上限大的模型」而恶化（`maxTokens` 越大越糟）；它同时是「压缩太频繁」与「长任务被摘要打断」两个体感问题的共同根因。改动面最小、收益最直接。

**8. 排期拆分**

| # | 子任务 | 验收判据 |
|---|---|---|
| 1 | 路由表盘点：列出 profile 里每条 provider/model 的 `contextWindow`、`maxTokens`、算出的 `thresholdTokens` 与占比 | 表里每条路由都有当前占比；本机默认路由复现 55.0%（±0.1%） |
| 2 | 阶段 A 配置：给 2–3 条主力路由写 `modelPolicies`，其余不动 | 重启后日志打印的压缩触发点与离线表一致；一条真实长会话的 `compaction/start` 发生在 ≥75% 占用 |
| 3 | 阶段 B 代码：`headroomRatio` + `reservedCompletionTokensCap`，默认不改行为 | 单测：两键缺省时 `thresholdTokens` 与改前逐字节一致；设 `headroomRatio:0.1` 时 `min()` 两项都按预期 |
| 4 | 回归：溢出路径与 `retainTokens < thresholdTokens` 断言 | 构造「阈值刚过 + 保留 16%」的用例不抛错；构造 `retainTokens >= threshold` 时按预期抛 `TargetPressureConfigError` |
| 5 | 灰度观测：一周内压缩次数与溢出次数对比 | 压缩次数下降 ≥20% 且溢出次数不上升 → 保留；否则回滚 |

---

### P0-3 · 压缩锁可回收 + 事务外失败可观测

**1. 问题**

压缩的并发锁是**日志记账**的：`compaction/start` 一旦落盘，后续压缩必须先过 `assertCompactionInactive`（`$P/dsh-compaction-basic/src/region.ts:308-320`），只有出现**更晚的 `session/end-seed`** 才放行；而 `session/end-seed` 只在 fork/seed 场景写（`$P/dsh-session/src/index.ts:716-731`、`$P/dsh-session/src/fork.ts:24`），**普通 resume 不写**。

事务内失败是**可观测**的：失败会尝试写一条 `compaction/end{error}`（`$P/dsh-compaction/src/types.ts:72`、`$P/dsh-compaction-basic/src/region.ts:235-246`），格式校验也用 `error` 字段区分成功/失败（`$P/dsh-session-format-v3-to-v4/src/relationships.ts:243`）。**但**：

- 如果 `compaction/end` 本身写失败（持久化错误）或进程在 `start` 落盘后崩溃，就会留下**孤立 start**；README 注释明确这是有意的「detectable」设计（`$P/dsh-compaction-basic/src/region.ts:158-163`）。
- 事务**开启前**的失败完全没有 durable 记录：`assertNoActiveCompaction`（`$P/dsh-compaction-basic/src/index.ts:328`）、`TargetPressureConfigError`（`:333-340`）、`no safe compaction range`（`:355-362`）、`compaction still above threshold`（`:367-370`）——全部走 `agent/pre-step` 的 `catch` → `logger.warn` → `next()`（`:160-172`）。
- 结果是：**一次崩溃 = 该会话永久失去自动压缩**（自动路径每次都在 `:328` 抛 busy 被吞成 warn），`/compact` 也会返回 `busy`（`region.ts:193-196`）。

判据：孤儿 start 存在时，`compactIfNeeded` 永远返回 `null`（因为异常被吞），会话只能在下方「靠 context-overflow 的错」自我暴露；用户侧表现为「怎么突然不能压缩了」。

**2. 可借鉴机制及来源**

| 来源 | 做法 | 解决了什么 | 代价 |
|---|---|---|---|
| opencode `settleStaleCompactions`（`02#三`；`compaction.ts` 内 stale 结算） | 启动/唤醒时主动结算残留的 compaction 状态 | 崩溃后自愈 | 结算本身要能证明「无进展」，否则会误杀活跃压缩 |
| Codex `CompactHistoryMetadata`（`compaction_response_id`/`window_number`/`model_hash`，`02b#轴9`） | 压缩结果**自带可审计元数据** | 压缩可复现、可归因 | 每次压缩多写一份元数据 |
| CodeRabbit/通用实践：lease + TTL（`opencode` 的 `CACHE_LIFETIME` 也是时间界） | 锁带过期时间 | 无需人工介入 | 长压缩可能被 TTL 误判；需要心跳 |
| Claude Code：压缩失败走 `StopFailure` 枚举错误（`01#轴6`，[errors](https://code.claude.com/docs/en/errors)） | 失败是**一等事件**，不是日志 | UI/统计可直接读 | 需要错误枚举的稳定契约 |

**3. 具体改动点**

**阶段 A（插件层，0 内核改动）**：新增 `dsh-compaction-health` 插件：
- 在 `session/created`（或 `agent` 就绪）时用 `dsh-session-query` 读该会话日志，找 `compaction/start` 与 `compaction/end` 的配对；若存在孤立 start，**主动**在会话里追加一条可见的 user 消息（`source.kind='notice'`）：「本会话上一次压缩未完成，自动压缩可能被阻断；建议 `/compact` 前先重启会话或联系管理员」，并上报一条 telemetry（`compaction_orphan_detected`）。
- 同时订阅 `session/event` 统计 `compaction/end{error}` 与「pre-step 压缩被吞」的可观测替代量：连续 N 次「占用超阈值但无 `compaction/start`」即判定「压缩在静默失败」，上报 `compaction_silent_failure`。

**阶段 B（内核，2 个包）**：
- `dsh-compaction` 新增 log-only 事件 `compaction/abandon {compactionId, stage, error?}`，并让 `assertCompactionInactive` 把 abandon 视同 end（`region.ts:308-320` 的判据加一条 `abandonedAfter(startSeq)`）。
- `dsh-compaction-basic` 在 **resume** 路径（新进程首次接触该会话、且当前无活跃压缩）扫描：若最后一条 `compaction/start` 之后**没有** `step/start` 也没有 `compaction/end`，或该 start 之后存在已闭合的 turn（证明进程继续工作过），则 append `compaction/abandon{stage:'recovered'}`。判据写成「可证明无进展」的两种情形，避免误杀。
- `known-event-types` 与 format relationships 同步（`$P/dsh-session/src/known-event-types.ts:32`、`$P/dsh-session-format-v3-to-v4/src/relationships.ts:13`）。

**开关**：`compaction.reclaimOrphans: true`（默认 true，可关）；`compactionHealth.notice: true`。

**4. 预期收益（可测）**

| 指标 | 现在 | 目标 | 怎么量 |
|---|---|---|---|
| 含孤儿 start 的会话数 | 未知（无检测手段） | 检测率 100%，回收后归零 | `dsh-session-query` 扫日志的 start/end 配对 |
| 「占用超阈值但无压缩」的静默失败次数 | 不可见 | 从 0 可观测 → 每会话 ≤1（且带原因） | 插件上报的 `compaction_silent_failure` |
| 恢复后首次压缩成功率 | 0%（孤儿存在时） | 100% | 恢复会话里 `compaction/start`→`compaction/end`（无 error）配对率 |
| 压缩相关 `busy` 错误数 | 未知 | 下降至 0 | `ManualCompactionError('busy')` 的 UI/日志计数（`region.ts:194`、`:267-316`） |

**5. 风险与回滚**

- **误杀活跃压缩**（最严重）：若判据不严，resume 时把另一个进程正在跑的压缩标成 abandon，会导致同会话两次替换、surface 冲突。缓解：只在**进程独占会话**的 resume 路径做（session 有 `.lock` 文件，`~/.dsh/sessions/<cwd>/session-<id>/session.v4.jsonl.zstd` + `.lock`，见 `03#§5.1`），且要求「start 之后无 step/start」或「start 所在 turn 已闭合」。
- **新事件类型破坏旧版本 replay**：`compaction/abandon` 进入 known-event-types 后，旧版本 dsh 读到会拒。缓解：先做「只写不读」的灰发；跨版本回滚会丢事件，但不影响 surface（log-only）。
- **插件阶段 A 的重复提示**：每次启动都提示会烦。缓解：同一孤儿只提示一次（按 `compactionId` 去重，写进 telemetry 而非 session）。
- **回滚**：`reclaimOrphans:false` 关闭回收（回到今天的行为）；插件可单独卸载。

**6. 实现成本**

- 阶段 A 插件：**1.5 人日**，1 个新包（复用 `session-query` 与 `session-telemetry`）。
- 阶段 B 内核：**2.5–3.5 人日**，2 个内核包 + 1 个格式迁移包（`dsh-session` 的 known types、`dsh-session-format-v3-to-v4` 的关系校验）。
- 不确定来源：`session/end-seed` 是否在**其它**生命周期（`clear`/`compact` 重建）里也会写，本轮只看了 `fork.ts` 与 `index.ts:716-731`，未穷举；若还有第三条写入口，阶段 B 的回收判据要放宽。

**7. 优先级：P0**

依据：不做的话，一次崩溃就把一个长会话的压缩能力**永久**废掉，用户只能新开会话——这是「会话可用性」缺陷，不是性能优化；而且它**没有自愈路径**，也不会在 UI 上说明原因。

**8. 排期拆分**

| # | 子任务 | 验收判据 |
|---|---|---|
| 1 | 写配对检查器（脚本）：扫 `~/.dsh/sessions/**`，输出「孤儿 start 会话清单」 | 对构造的 3 个 fixture（正常/孤立 start/end 带 error）判定全对 |
| 2 | 阶段 A 插件：检测 + 一次性提示 + telemetry | 构造孤儿会话启动后出现 1 条 notice；重复启动不重复提示；telemetry 有 `compaction_orphan_detected` |
| 3 | 阶段 A 第二段：静默失败检测（占用超阈值 + 无 start 连续 N 次） | 单测：模拟 pre-step 连续 3 次超阈值无 start → 上报 1 次 `compaction_silent_failure` |
| 4 | 阶段 B 事件：`compaction/abandon` 类型 + `assertCompactionInactive` 放行 | 单测：写入 abandon 后 `assertNoActiveCompaction` 不抛；未写时仍抛 `busy` |
| 5 | 阶段 B 回收判据：resume 时扫描 + append abandon | 构造「start 后崩溃」日志，resume 后自动压缩成功一次（`compaction/end` 无 error） |
| 6 | 格式校验与迁移对齐（`known-event-types` / relationships） | 全量 replay 测试集通过；旧日志（无 abandon）不报错 |

---

### P1-1 · 两把刀统一：spill 与 pruner 用同一单位、同一时机语义

**1. 问题**

dsh 对「工具结果太大」有两把刀，**单位不同、时机不同、作用对象不同、互不联动**：

| | spill-policy | tool-result-pruner |
|---|---|---|
| 单位 | **估算 token**：`maxInlineTokens: 12500`（`$P/dsh-base/cordis.patch.yml:424-427`） | **Unicode code point（字符）**：`thresholdChars: 8192 / head 4096 / tail 1024`（`:435-440`、`$P/dsh-compaction-tool-result-pruner/src/config.ts:10-14`） |
| 时机 | `tools/post-execute`，**进 surface 之前**（`$P/dsh-spill-policy/src/index.ts:144` 起） | 到达压缩阈值**之后**、选 range **之前**（`$P/dsh-compaction-basic/src/index.ts:326`、`:346-349`） |
| 作用 | 替换模型可见内容 + 落盘 + （有 spillStore 时）locator | **就地改写历史节点**：`surfaceOp:{op:'replace'}`（`$P/dsh-compaction-tool-result-pruner/src/index.ts:169`） |
| 覆盖 | 文本 + 图像（有定价时） | **只数 text**（`index.ts:68-74`），图像/附件不计 |
| 幂等 | 只看「当前结果」 | 只看**当前 surface 节点**（`:136-143`），被 spill 换过的版本不再按原始体积计 |

判据：

- 8 192 字符按 4 chars/token 粗算 ≈ 2 048 token，而 spill 上限是 12 500 token——**同一份 40K token 的结果会先被 spill 压到 12.5K，再在压缩期被 pruner 按 8K 字符（≈2K token）二次剪**；剪完体积已不反映原始大小，长会话「可压缩空间逐轮缩小」。
- 两处都改历史：spill 在 surface 追加时已定形（无 replace），pruner 用 replace ⇒ **pruner 每命中一个节点，该节点之后的前缀全部作废**；再叠加摘要一次，等于一次压缩付两次 cache miss。
- 配置面无法只调一处：「我已经把 spill 调到 3K token 了，为什么还会被剪」这类问题在文档里无解。

**2. 可借鉴机制及来源**

| 来源 | 做法 | 解决了什么 | 代价 |
|---|---|---|---|
| opencode：**单一硬上限** 2 000 行 / 50 KiB，超限只留开头 + 全文落盘 + marker（`tool-output.ts:13-16`、`:83-124`；`02#四`） | 只有一把刀、一个单位、一个时机（执行后） | 心智负担最低，行为可预测 | 「先留开头」对需要看尾部（如栈尾）的场景不友好；错误信息也被截 |
| Claude Code：`Bash` 成功内联 ~30 000 字符 / 失败 ~10 000；`Read` 超限返首页 + `PARTIAL view`；**单次工具响应总预算 25 000 token**（`01#轴4`，[tools-reference](https://code.claude.com/docs/en/tools-reference)） | 上限**按 token 记账**，且按工具分档 | 「总预算」可跨工具核算 | 每工具一套文案与实现 |
| Codex：统一走 `TruncationPolicy`，超时/截断文案固定（`02b#轴4`） | 截断是**一个策略对象**，不是散落的常量 | 行为一致、可测试 | 策略变更影响所有工具 |

dsh 的独特优势是「值/渲染双契约」——它允许**只改 content 不改 value**，所以统一单位不会伤到无损 JSON。这一点另三家都做不到，是实现上最省的地方。

**3. 具体改动点**

**阶段 A（配置层，0 代码）**：把 pruner 阈值调到「只兜住 spill 失效的情况」。
- 依据：spill 有**静默降级**——没有 `spillStore`、没有图像定价、notice 超预算时会 `logger.warn` 并**保留原内容**（`$P/dsh-spill-policy/src/index.ts:127-131`）。此时 pruner 是唯一防线，所以不能直接关掉。
- 做法：`thresholdChars` 提到 `4 × maxInlineTokens ≈ 50 000`（字符近似），`headChars/tailChars` 同比例放大（20 000 / 8 000）。效果：spill 正常时 pruner 几乎不命中（结果已被压到 ≤12.5K token ≈ 50K 字符）；spill 失效时 pruner 仍能兜住超大结果。

**阶段 B（插件层，替换 pruner）**：新增 `dsh-pruner-token-metered`（复制 `dsh-compaction-tool-result-pruner` 的 ~200 行，改三处）：
1. `measureContent` 改用 `ctx.tokenMeter.estimateMessage` 的同一估算器（**含图像计价**），阈值单位改成 token，默认 `12500`（与 spill 同值）。
2. 命中后不立即 replace，而是**延迟到压缩前**：注册在 `compaction-basic` 之前（`prepend: true`）的 pre-step 监听里，只在「确实要压缩」时才剪（避免「剪了但没压缩」的白付 cache miss）。
3. 剪枝策略改为 **tail-biased**：保留尾部（最新、最可能被引用），砍中段，并在 marker 里注明省略的 token 数。

**阶段 C（可选，上游 PR）**：把阶段 B 的逻辑回灌 `dsh-compaction-tool-result-pruner`（统一使用 `tokenMeter`，新增 `thresholdTokens` 键，保留 `thresholdChars` 作为兼容别名）。**不属本方案范围**，只记方向。

**开关**：`thresholdTokens`（默认 12500）、`mode: 'eager'|'pre-compact'`（默认 `pre-compact`）、`bias: 'head'|'tail'`（默认 `tail'`）。

**4. 预期收益（可测）**

| 指标 | 现在 | 目标 | 怎么量 |
|---|---|---|---|
| 同一结果被剪两次的比例 | 未知（无归因） | <5% | 对每个 `tool/result` 节点统计「先被 spill 替换、后被 `compaction/prune` 替换」的链（`sourceEventSeqs` 可追） |
| 每次压缩的 replace 节点数 | 基线待测 | 下降 ≥50% | 计 `compaction/prune` 事件数 / `compaction/start` |
| 压缩引发的 cache miss 规模 | 基线待测 | 下降（前缀作废点后移） | 压缩后的首个 `request/header` 的 `cacheReadTokens` 相对值 |
| 图像/附件结果的可压缩性 | 0（pruner 不数图像） | 图像也参与计价 | 构造 10 图会话，看 pruner 是否命中（阶段 B） |

**5. 风险与回滚**

- **阶段 A 把阈值放大 6 倍，等于暂时放弃 pruner 的兜底强度**：若 spill 在这一周内静默降级，超大结果会进上下文直到摘要。缓解：先确认本机 `spillStore` 存在（`$P/dsh-spill-local` 已挂载，`base.patch.yml:421-422`），并加一条「spill 降级」告警（复用 P0-3 的 health 插件）。
- **阶段 B 的 token 估算是启发式**（无 provider tokenizer，`tokenMeter` README 自陈）：与实际计费 token 有偏差。缓解：阈值留 20% 余量。
- **延迟剪枝会推高压缩前的瞬时上下文**：`pre-compact` 模式下，压缩判定那一刻的 `totalTokens` 仍包含未剪的大结果——可能刚好越阈值。缓解：剪完必须**重新 measure**（`compaction-basic` 已有这个模式，`:346-349`）。
- **回滚**：阶段 A 改回 8192/4096/1024；阶段 B 卸载插件即回原 pruner（两者不能同时挂载，用 `disabled` 互斥）。

**6. 实现成本**

- 阶段 A：**0.25 人日**。
- 阶段 B：**2–2.5 人日**，1 个新包（复制 + 三处改 + 单测）。
- 不确定来源：`tokenMeter.estimateMessage` 对「图像 + 文本混合 content」的定价精度未实测（`spill-policy` 自己也在用它做定价，见 `index.ts:24` 的 `pricing`），阶段 B 需要先做一次对照。

**7. 优先级：P1**

依据：不做的话不会立刻坏，但**每次压缩都在为同一份内容付两次代价**，且「为什么剪了又剪」不可解释；等 P0-2 把触发点推到 80% 后，压缩次数下降会让这个问题的可见度降低，但单位混乱仍在——所以放在 P0 之后、子代理之前。

**8. 排期拆分**

| # | 子任务 | 验收判据 |
|---|---|---|
| 1 | 归因脚本：对 fixture 会话统计「spill→prune」双剪链 | 对 3 个 fixture（只 spill / 只 prune / 双剪）判定全对 |
| 2 | 阶段 A 改配置 + spill 降级告警 | 重启后 pruner 在 40K token 结果上不命中；人为禁用 `spillStore` 时告警出现一次 |
| 3 | 阶段 B 拷贝 + token 计量改造 | 单测：12 501 token 命中、12 499 不命中；图像块按定价计入 |
| 4 | 阶段 B 延迟到 pre-compact | 单测：未越阈值时无 `compaction/prune`；越阈值且将压缩时有且只有一次 |
| 5 | tail-biased 策略 + marker 文案 | 单测：保留尾部、省略 token 数正确出现在 marker |
| 6 | 灰度对比：一周内 `compaction/prune` 次数与压缩后首个请求的 cacheRead | replace 次数下降 ≥50%，cacheRead 不下降 → 保留 |

---

### P1-2 · 子代理结果：显性化（结构化 + locator）并纳入预算

**1. 问题**

子代理的结果回传是 dsh 信息量最低、且**唯一绕开工具预算**的通道：

- 委派工具只返**票根**：`output.schema` 只有 `{kind:'activation', name}`，`render` 是 `started subagent ${name}`（`$P/dsh-tool-subagent/src/index.ts:262-271`）。
- 真结果以 **user 消息**异步投递：`createSettlementMessage()` 组装 `summary + 'Its closing message:' + closingText + Structured result + diagnostic`，`source.kind='subagent-settled'`（`$P/dsh-subagent/src/continuation-messages.ts:141-176`）。
- `closingText` 的来源是 `finalAssistantOutput(events)`——**只取最后一条 assistant 文本**（`$P/dsh-subagent/src/activation.ts:148-160`），子代理的工具输出、证据链全部丢弃。
- 它在 surface 上是 `user/message`，**不是 `tool/result`**，所以 `spill-policy` 的 `tools/post-execute` 钩子与 `tool-result-pruner` 的「只处理 tool/result」都管不到（`$P/dsh-compaction-tool-result-pruner/src/index.ts:136-143`）。一份 8 万字报告会**原样**进父上下文。
- 结构化能力**存在但默认不用**：`SubagentActivationSpec.outputSchema`（`$P/dsh-subagent/src/types.ts:183`）+ `structured.ts` 实现 + settlement 里 `Structured result:` 分支（`continuation-messages.ts:163-164`）；但 `tool-subagent` 组装 request 时**从不传 `outputSchema`**（`index.ts:318-334`）。

判据：父级拿到的「结果体积」与「结果可解析性」都不可控——没有落盘 locator、没有结构化契约、没有体积上限。

**2. 可借鉴机制及来源**

| 来源 | 做法 | 解决了什么 | 代价 |
|---|---|---|---|
| Claude Code：子代理返回 summary + `agentId` + `outputFile`，撞 `maxTurns` 标 **partial** 可 `SendMessage` 续跑（`01#轴8`，[sub-agents](https://code.claude.com/docs/en/sub-agents)） | **locator 而不是全文**；状态可续 | 父上下文轻；失败可续 | 父级要多一次读文件；partial 语义要求父级会判 |
| opencode：返回 `sessionID`，idle 时收 `<background-result kind="subagent">`，可续聊可切模型（`02#八`；[agents 文档](https://opencode.ai/docs/agents/)） | 结果与生命周期解耦 | 长任务不占父 turn | 协议多一层；结果仍只有文本 |
| Codex：产物回流是**上下文碎片**（`inter_agent_message`/`subagent_notification`），不是结构化对象（`02b#轴8`） | 复用既有消息通道，零新协议 | 实现最省 | 父级只能解析自然语言 |

dsh 已经有 `outputSchema` + `structured` + `spillStore` 三块积木，缺的是**把它们接到默认路径上**。

**3. 具体改动点**

**阶段 A（配置/preset 层，0 代码）**：把「委派任务的验收标准」写进子代理 prompt（父级系统提示里已有 `tool:subagent` section，`$P/dsh-tool-subagent/src/index.ts:365-381`，可在此追加一句「要求子代理在结尾给出不超过 N 行的结论 + 证据清单」）。这是**唯一零成本**的手段，但靠纪律。

**阶段 B（插件层）**：新增 `dsh-subagent-result`：
1. **结构化委派工具**：注册 `subagent_structured`（复用 `ctx.subagents.startActivation`，请求里带 `outputSchema`，见 `$P/dsh-subagent/src/index.ts:267-274` 的 capability 校验），工具参数暴露 `result_schema` 的可选枚举（预设 3–5 个常见 schema：`report{v: string[], findings: {file,line,note}[]}` / `patch_summary{files, tests}` / `answer{text}`），而不是让模型自由写 JSON Schema。
2. **结果 locator**：监听 `session/event`，对 `user/message` 且 `source.kind='subagent-settled'` 的消息，若 `tokenMeter.estimateMessage(msg) > thresholdTokens`（默认 8 000），则：
   - 用 `ctx.spillStore.saveText({owner:{sessionId}, source:{kind:'tool', toolName:'subagent', callId}, suggestedName:'subagent-<name>.md', content})` 落盘（复用 spill 存储，7 天/256 MiB 由 `spill-local` 管，`base.patch.yml:421-422` + profile 的 `spillRetentionDays/spillTotalBudgetMiB`）；
   - 用 `session.append('user/message', ..., {surfaceOp:{op:'replace', startSeq, endSeq}, sourceEventSeqs:[seq]})` 换成「摘要 + 前 1 000 字 + locator」——**这条 API 是插件可用的**（pruner 就是这么做的，`$P/dsh-compaction-tool-result-pruner/src/index.ts:160-176`）。
3. **不跨 turn 的同步收集**：在插件里提供 `subagent_join(names, timeoutMs)` 工具（等待 `subagent-settled` 事件或超时），缓解「必须结束 turn 才能拿结果」的协议限制（`$P/dsh-tool-subagent/src/index.ts:261-272` 只返票根）。

**阶段 C（内核，1–2 个包）**：`tool-subagent` 增加 `outputSchema` 配置键并透传；`dsh-subagent` 的 settlement 改为先过 `spill` 通道（或在 `continuation-messages.ts` 里直接调用 spillStore）。

**开关**：`resultThresholdTokens`（默认 8000）、`schemaPresets`（默认 3 个）、`joinTimeoutMs`（默认 600000）。

**4. 预期收益（可测）**

| 指标 | 现在 | 目标 | 怎么量 |
|---|---|---|---|
| 单条 settlement 消息的 token 数 | 无上限 | P99 ≤ 8 000 | `tokenMeter.estimateMessage` 对 `source.kind='subagent-settled'` 的消息批量算 |
| 父上下文里子代理结果的占比 | 基线待测 | 下降 ≥60% | `contextBreakdown` 投影按来源分桶 |
| 父级对子代理结果的「解析失败率」 | 未知 | 结构化后 <5% | 抽样人工判定 / 统计父级后续 `read` 子代理产物的次数（间接指标） |
| 「并行 10 个子代理后立刻汇总」的成功率 | 0（协议不允许） | ≥90% | 用 `subagent_join` 的任务集重跑 |

**5. 风险与回滚**

- **强制 JSON 会让子代理牺牲内容**：只对声明了 schema 的委派生效，默认委派不受影响。
- **`surfaceOp:'replace'` 改 user 消息会破坏「用户说的话不可篡改」的直觉**：必须只对 `source.kind='subagent-settled'` 生效，且替换后保留 `sourceEventSeqs` 可回溯（这是 dsh 的既有不变量）。若这条不变量被写进格式校验（`relationships.ts` 只校验 compaction 相关），需要先确认 user/message 的 replace 没有额外约束——**这是阶段 B 的前置核验项**。
- **locator 文件的生命周期**：spill 有 7 天/256 MiB 上限（`03#§4.1`），父级可能引用过期路径。缓解：locator 里带「过期时间」；或改用 `attachment` 存储（`$P/dsh-attachment`）。
- **新工具改变 `tools` 字段 ⇒ 一次 cache miss**：只在挂载时发生一次；可用 `tool-addition` 通道（`$P/dsh-agent-loop/src/agent.ts:689-712`）降低影响。
- **回滚**：卸载插件即回原 `subagent`；schema 强制是 opt-in。
- **不确定来源**：`spillStore.saveText` 的 `source.kind` 是否允许非 `tool`（`$P/dsh-spill/src/index.ts` 未逐行读），阶段 B 子任务 1 必须先验证。

**6. 实现成本**

- 阶段 A：**0.25 人日**（改 prompt section）。
- 阶段 B：**3–3.5 人日**，1 个新包（3 个工具 + replace 逻辑 + 与 spill/attachment 的适配）。
- 阶段 C：**+1.5 人日**，2 个内核包。
- 不确定来源：`surfaceOp:'replace'` 作用在 `user/message` 上的格式约束（见上）。

**7. 优先级：P1**

依据：不做的话，子代理这一层「能跑但不能审」——父级拿不到证据链、也无法预算；长报告直接污染父上下文，而这恰好是 dsh 唯一绕过双重预算的通道（与 P1-1 的「统一预算」是同一主题的两端）。

**8. 排期拆分**

| # | 子任务 | 验收判据 |
|---|---|---|
| 1 | 前置核验：`spillStore.saveText` 的 source 约束 + user/message replace 的格式校验 | 两个假设各写成一条断言测试；任一不成立则改方案（用 attachment 或只做 locator 不 replace） |
| 2 | `subagent_structured` 工具：outputSchema 透传 + 结果渲染 | 一次真实委派返回结构化对象；父级消息含 `Structured result:`；无 schema 时行为不变 |
| 3 | schema 预设（3 个）与参数描述 | 预设可枚举选择；非法 schema 在参数校验期被拒（不是运行期） |
| 4 | locator：超阈值落盘 + replace 成摘要+locator | 造 20K token 的 settlement，替换后 ≤8K；locator 文件可读且内容完整 |
| 5 | `subagent_join`：等待 settled 或超时 | 3 个并行子代理，`join` 在全部 settled 后返回 3 份结果；超时返回已完成的 + 未完成清单 |
| 6 | （可选，内核）settlement 走 spill 通道 | 与阶段 B 行为一致，且不需要替换 user 消息 |

---

### P1-3 · 权限表达力：给「工具 × 动作 × 资源」一张可收紧的规则表

**1. 问题**

dsh 的权限面在四家里最窄：

- **preset 只有两维**：`{sandbox, approval}`（`$P/dsh-permission-presets/src/index.ts:403-419`；出厂 preset 见 `$P/dsh-base/cordis.patch.yml:264-276`），**没有工具维度**。「只读但允许写 /tmp」「允许 git 但不允许 rm」这类策略无法表达。
- **approval 只有两值**：`ask | never`（`$P/dsh-user-approval/src/index.ts:170-171`），且 stock 下 `ask` 的**唯一触发场景是工具体内的 sandbox escalation**——`tools/pre-execute` 的 `ask` 分支在 stock 里**没有生产者**（`$P/dsh-tools/src/pipeline.ts:204-208`；唯一生产者 `$P/dsh-experimental-auto-review/src/index.ts:741-785` 是**可选 bundle，默认关**，`$P/dsh-official-bundles/src/bundles.ts:66`）。所以 stock 里**不存在「写文件前先问」**。
- **会话级额外可写根只有代码 API**：`sandboxPolicy.registerWritableRoot(session, dir)` 是公开方法但不持久、也不暴露给用户/模型（`$P/dsh-sandbox-policy/src/index.ts:244-262`）。
- **改 preset 不是事务**：`apply()` 里 `session.append('permission/preset')`、`setSandboxMode`、`setApproval` 是**三次独立 append**（`:403-419`），中途失败会留下「沙箱已放宽、审批仍 never」的不一致。

判据：想表达「`bash` 允许 `git *`，禁止 `rm -rf *`；`write` 允许 workspace 内、拒绝 `~/.ssh/**`；其余工具只读」——当前**没有任何一层**能承载，只能整会话切 sandbox 档位。

**2. 可借鉴机制及来源**

| 来源 | 做法 | 解决了什么 | 代价 |
|---|---|---|---|
| opencode：一条规则 `{action, resource, effect}` 三态，`override` 层**最后匹配胜出**，无匹配默认 `ask`，多资源取格 `deny > ask > allow`，托管 `policies` **只能收紧**（`$P` 对照见 `02#七`；[permissions](https://opencode.ai/docs/permissions/)、[policies](https://opencode.ai/docs/policies/)） | 表达力最宽；「只能收紧」避免策略被覆盖 | 常见策略可声明 | 规则多了难调试；**没有 OS 沙箱**，规则即边界 |
| Codex：`SafetyCheck{AutoApprove, AskUser, Reject}` + 5 种 approval 策略 + 逐路径写权限（`02b#轴7`；[agent approvals & security](https://learn.chatgpt.com/docs/agent-approvals-security)） | 分档细，且与沙箱可用性联动 | 能区分「可信/不可信」场景 | `UnlessTrusted` 上挂着作者自疑的 TODO，语义不稳 |
| Claude Code：六步固定顺序 `hooks → deny → ask → mode → allow → canUseTool`，**第一个命中即决定**（`01#轴7`，[permissions](https://code.claude.com/docs/en/permissions)） | 顺序确定、可推理 | 策略冲突可预测 | 具体性不改变顺序，容易「被一条宽 deny 压死」 |
| Codex auto-review：reviewer 说 deny 但用户在 `never` 策略下 → 直接拒；否则转 ask（`$P/dsh-experimental-auto-review/src/index.ts:769-780`） | 把「AI 复核」当规则的生产者 | 动态策略 | 每次调用一次模型审阅，成本与时延 |

**3. 具体改动点**

新增插件包 **`dsh-tool-permissions`**（不属上游），三块：

**(a) 规则表**（核心）：
```yaml
- id: tool-permissions
  name: dsh-tool-permissions
  config:
    defaultEffect: allow        # allow | ask | deny（默认 allow，保证向后兼容）
    rules:                      # 有序；最后匹配胜出
      - { tool: bash, match: { command: { prefix: 'git ' } }, effect: allow }
      - { tool: bash, match: { command: { regex: '^\\s*rm\\s+-[rf]' } }, effect: deny, reason: 'destructive rm' }
      - { tool: write, match: { path: { glob: '**/.ssh/**' } }, effect: deny }
      - { tool: write, match: { path: { glob: '**' } }, effect: ask }
      - { tool: '*', effect: ask }
    policies:                   # 只能收紧：allow→ask/deny、ask→deny，不能反向
      - { tool: bash, match: { command: { prefix: 'sudo ' } }, effect: deny }
```
- 挂载点：`ctx.on('tools/pre-execute', handler)`，返回 `{kind:'allow'|'ask'|'deny'}`（类型见 `$P/dsh-tools/src/contracts.ts:375-379`）。`ask` 会走 `serviceAsk` → `ctx.approval`（`pipeline.ts:204-210`），**复用既有审批通道**，不需要新 UI。
- 资源提取：per-tool adapter 表（`bash.command`、`fs` 类工具的 `path`、`web` 的 `url` host、`run_code` 的 `code` 不做分析→`ask`）。`ToolExecution` 给了 `name` 与 **lossless JSON `arguments`**（`$P/dsh-tools/src/contracts.ts:182-186`）。
- 顺序：必须 `prepend: true`，保证在 `auto-review`（也 prepend）之外层；两者同时开启时以 `deny > ask > allow` 合成（各自返回后再取最严）。
- **fail-closed 边界**：`bash` 的 command 无法静态判定（`eval`、语法残缺、管道拼接）时返回 `ask`（而不是 allow）。

**(b) 会话级可写根入口**：注册工具 `sandbox_request_writable_root{path, reason}` → 走 `ctx.approval.request` 拿 `allow` 后调 `sandboxPolicy.registerWritableRoot(session, dir)`（`$P/dsh-sandbox-policy/src/index.ts:244`），effect 随插件卸载/会话结束释放。**runtime-only**，resume 后需重新申请（与该 API 的既有语义一致）。

**(c) preset 事务化（需内核，§6 K6）**：把三次 append 合成一个 `permission/set {preset, sandbox, approval}` 事件 + 投影；过渡期插件可以「先 append preset，再依次 set，失败则补偿回滚」做软事务。

**4. 预期收益（可测）**

| 指标 | 现在 | 目标 | 怎么量 |
|---|---|---|---|
| 可表达的策略条数 | 2 维 × 3 档（≈6 种组合） | 任意 `(tool, action, resource)` 组合 | 用例集：20 条常见策略能否全部表达（通过/不通过） |
| 危险写操作被拦率 | 依赖 sandbox 边界，无工具级规则 | 用例集 100% | 红队用例集（写 `~/.ssh`、`rm -rf`、`curl \| sh`）逐条跑 |
| 审批次数 / 会话 | 未知（stock 几乎不触发） | 有规则后可控（默认全 allow 时不增加） | `approval/request` 事件计数 |
| 规则求值时延 | n/a | P99 < 2 ms（纯字符串/glob 匹配） | 在 handler 里埋点 |

**5. 风险与回滚**

- **规则写错会阻断正常工作**：默认 `allow` + 只能收紧的 policies + 启动时 dry-run 校验（对最近 100 次真实调用回放，报告「新规则会拦掉哪些」）。
- **shell 前缀匹配不如 opencode 的内置解析器**：`bash -c "a; rm -rf /"` 这类复合命令会被前缀规则绕过。缓解：**对含 `;`/`|`/`&&`/`$(`/反引号/换行的 command 一律 `ask`**，并把这个限制写进配置文档。
- **与 sandbox 语义重叠**：两层都要过（sandbox 是硬边界，规则是软边界）。文档必须写清「规则不能替代沙箱」。
- **`ask` 在 `never` 策略下的行为**：会走 `approvalDenial('...requires approval, but no approval channel is available')`（`pipeline.ts:474-477`）→ 变成拒绝。这是**正确**的 fail-closed，但要在文档里说明「`never` 下 ask 规则等于 deny」。
- **回滚**：卸载插件回 stock（`sandbox × approval` 两维）；规则表有版本号，可回退到上一版配置。

**6. 实现成本**

- 插件：**3.5–4.5 人日**，1–2 个新包（规则引擎 + 2 个工具）。
- 内核（preset 事务化）：**+0.5–1 人日**，1 个包。
- 不确定来源：`tools/pre-execute` 在**并行批**中的求值时机（是否在 `prepare` 串行段，`batch.ts:186-201`）未实测；若求值在并行段，规则引擎必须是纯函数（已按纯函数设计）。

**7. 优先级：P1**

依据：不做的话，「只读 + 少量例外」这类最常见的委派场景只能用「整会话放宽沙箱」来换，安全面被放大；而 dsh 的 `ask` 分支空转（`05#§7.1` P2 条）本质是**同一个缺口的另一面**。

**8. 排期拆分**

| # | 子任务 | 验收判据 |
|---|---|---|
| 1 | 规则引擎（纯函数）：last-match-wins + policies 只收紧 + 多规则取最严 | 表驱动单测 ≥30 例；「policies 试图放宽」被拒 |
| 2 | 资源提取 adapter：bash/fs/web 三种 + 未知工具 fallback | 6 类工具的参数都能提到资源；未知工具走 `ask` |
| 3 | 挂载与合成：prepend + 与 auto-review 合成 | 两个插件同时开启时以最严为准；单测覆盖 3 种组合 |
| 4 | shell fail-closed：复合命令/无法解析 → ask | 10 条构造用例（`;`/`|`/`$(`/换行）全部 ask |
| 5 | dry-run 回放校验（对最近 100 次调用） | 输出「将新增拦截的调用清单」；空规则时清单为空 |
| 6 | `sandbox_request_writable_root` 工具 + 审批 + effect 释放 | 申请后写入成功；工具卸载后写入被拒 |
| 7 | （内核）preset 事务化：单事件 + 补偿 | 构造第二次 append 失败，会话仍保持一致（sandbox/approval 同档） |

---

### P2-1 · 错误身份与下一步：把 `error.info` 变成可路由契约

**1. 问题**

- 错误在模型侧只有文本：`Error: ${message}`；结构化身份只有 `error.info{name, code, reason?}`（`$P/dsh-tools/src/pipeline.ts:719-726`；类型 `$P/dsh-tools/src/contracts.ts:271-276`）。
- **只有 `HarnessError` 带 code**：第三方工具抛原生 `Error` → `errorInfo()` 返回 `undefined` → 模型、重试、观察者都拿不到可路由身份（`pipeline.ts:689-696`）。
- **没有 next-step**：全仓 `src/` 里 `nextAction` **零命中**（§4.1 E-08）；本仓库 `ops_*` 工具的 `nextAction` 属于插件层自造，不在核心契约里。
- **hint 与策略自相矛盾**：fs 沙箱拒绝时无条件拼接 escalation hint（`$P/dsh-tool-fs/src/sandbox.ts:150-155`），而 `never` 策略的文案说「do not request sandbox escalation」（`$P/dsh-user-approval/src/index.ts:74`）——`danger-full-access` 会话里模型会看到一条**必然被自动拒绝**的建议，白烧一轮。

判据：同一类失败（越界写、超时、未知工具）在日志、UI、模型三处**无法用同一个键关联**；错误恢复只能靠模型读自然语言。

**2. 可借鉴机制及来源**

| 来源 | 做法 | 解决了什么 | 代价 |
|---|---|---|---|
| Claude Code `StopFailure` hook 带 error 枚举；权限拒绝是**反馈不是错误**（`PermissionDenied` hook 可 `retry:true` 反转）（`01#轴6/轴7`，[hooks](https://code.claude.com/docs/en/hooks)） | 错误分类稳定，且可被策略反转 | 可程序化路由 | 枚举一改就是破坏性变更 |
| Codex `CodexErrorDetails` + 不可重试终局错误枚举（`ResponseIncomplete`/`SessionBudgetExceeded`/…）（`02b#轴6`） | 明确「哪些错误重试没意义」 | 省重试 | 需要维护一张错误表 |
| 通用（本仓库 `ops_*`）：`nextAction` 字段 | 工具直接告诉调用方下一步 | 减少一轮试错 | 每个工具都要写 |

**3. 具体改动点**

**阶段 A（插件层）**：新增 `dsh-error-enrich`：
- 在 `tools/post-execute` 里对 `result.isError === true` 且 `error.info === undefined` 的结果，按 (toolName, message) 规则表补 `info:{name, code}`，并把 next-step 写进 **content**（模型可见）：`Error: <message>\n\nNext: <可操作的一句话>`。`post-execute` 的 `block` 分支允许替换 feedback 与 info（`$P/dsh-tools/src/pipeline.ts:496-508`）。
- 对 fs 沙箱拒绝的 hint 做**策略感知**：读 `ctx.approval.config.policy` 与当前 preset，`never` 时把 hint 换成「不要请求提权；改用 workspace 内路径或请用户切换 preset」。
- 规则表默认覆盖 6 类：`FS_SANDBOX_DENIED`、`TOOL_TIMEOUT`、`UNKNOWN_TOOL`、`INVALID_TOOL_INPUT`、`ABORTED_BEFORE_DISPATCH`、`BUDGET_*`。

**阶段 B（内核，1 个包）**：`ToolErrorInfo` 增 `nextAction?: string`（`contracts.ts:271-276`），并在 `tool/result` 事件的 `error` 里透传（`$P/dsh-session/src/types.ts` 的 `tool/result.error` 已有 `{name, code, reason?}`，`api-catalog.ts:8877` 附近可查）。渲染层把它拼进 content。

**4. 预期收益（可测）**

| 指标 | 现在 | 目标 | 怎么量 |
|---|---|---|---|
| 带结构化 code 的失败占比 | 仅 HarnessError（未知比例） | ≥90% | 扫 `tool/result{error}` 事件，统计有 `error.code` 的比例 |
| 同类失败的「下一次调用是否纠正」 | 未知 | 提升 ≥20% | 对每个 `isError` 结果，看同一 turn 内下一次同类调用的参数是否变化 |
| 无效提权重试次数 | >0（hint 矛盾时） | 0 | 统计 `sandbox_permissions` 相关调用后紧跟 `APPROVAL_UNAVAILABLE` 的序列 |

**5. 风险与回滚**

- **规则表误判**：把可恢复错误标成终局 → 模型放弃。缓解：`nextAction` 只写「建议」不写「必须」，且不改 `code` 的既有值。
- **content 变长**：每次失败多一行。缓解：next-step 限 1 行、≤120 字符。
- **回滚**：卸载插件；内核 `nextAction` 是可选项，不填即旧行为。

**6. 实现成本**：插件 **1.5 人日**（1 个包）；内核 **+0.5 人日**（1 个包）。

**7. 优先级：P2**

依据：不做不会坏，但**每一次失败都在消耗一轮模型试错**；且 hint 矛盾那条是明确白烧 token 的 bug，修它只需要一个策略判断。

**8. 排期拆分**

| # | 子任务 | 验收判据 |
|---|---|---|
| 1 | 失败样本采集：从最近会话里抽 200 条 `tool/result{isError}` | 产出带 toolName/message/code 的清单，覆盖率 ≥6 类 |
| 2 | 规则表 + enrich（只补 code，不改 content） | 补充后 ≥90% 失败有 code；原有 code 不被覆盖 |
| 3 | next-step 文案（1 行、≤120 字符）+ content 拼接 | 抽样 20 条人工判定「可操作」≥16 条 |
| 4 | 沙箱 hint 策略感知 | `never` 下不再出现 `sandbox_permissions` 字样；`ask` 下保持不变 |
| 5 | （内核）`nextAction` 类型 + 透传 + 渲染 | 类型检查、replay 兼容、旧日志不报错 |

---

### P2-2 · stock 权限链的「空转层」：三选一并写清文档

**1. 问题**

`04#§6.2` 的负面结论逐条复核成立：

- `tools/pre-execute` 的 `ask` 分支**无生产者**（`$P/dsh-tools/src/pipeline.ts:204-208`；唯一生产者 `$P/dsh-experimental-auto-review/src/index.ts:741-785` 属可选 bundle，`$P/dsh-official-bundles/src/bundles.ts:66`）。
- `tools.guard()` 在 stock 里只有 3 个非默认包注册（`dsh-experimental-liveshare`、`dsh-subagent/structured.ts`、`dsh-creation-recommendations`），等于**没有第二道闸**。
- 对外文档把 pipeline 画成「批准发生在 pipeline 层」（`$D/docs/tool-execution-pipeline.md:13-42`），与实现不符——读者会以为 `ask` 是主路径。
- 「先问人再跑 guard」的顺序（`pipeline.ts:204-220`）意味着 guard 只能看到已被批准的调用：它仍能否决，但看不到「人批过」这个上下文，也无法据此**放宽**——所有 guard 都是单向收紧。

判据：新接入方按文档实现 `ask` 生产者，却发现 stock 里没有人消费；或以为 guard 是默认防线。

**2. 可借鉴机制及来源**

| 来源 | 做法 | 解决了什么 | 代价 |
|---|---|---|---|
| Codex auto-review：`AskUser`/`Reject` 由 reviewer 生产，且 `never` 下直接拒（`02b#轴7`；[auto-review](https://learn.chatgpt.com/docs/sandboxing/auto-review)） | 审核者是**默认在线**的一层 | 默认就有 ask 生产者 | 每次调用一次模型审阅 |
| opencode：无匹配默认 `ask`（`02#七`；[permissions](https://opencode.ai/docs/permissions/)） | 「默认问」比「默认可」安全 | 兜底安全 | 打扰多；需要 saved approvals 降噪 |
| Claude Code：`canUseTool` 是显式回调（`01#轴7`） | 把「谁批」写进协议 | 实现者不会漏 | 需要宿主实现 |

**3. 具体改动点（三选一，建议 A+C）**

- **A（文档，0.5 人日）**：改 `$D/docs/tool-execution-pipeline.md`，画出「stock 实际生效的三道闸」（沙箱后端 / 工具体内 escalate / approval），并把 `ask` 分支标注为「需要生产者，见 auto-review」。同步 README 与 `docs/subsystems/tools.md`。
- **B（配置，0.25 人日）**：在 `dsh-base` 里把 `dsh-experimental-auto-review` 从「可选」提升为「默认关闭但**文档推荐**」，并给一个 preset 示例（`auto` preset + review）。**不建议直接默认开**（每次调用一次模型审阅，成本与延迟都要用户同意）。
- **C（插件，1 人日）**：新增 `dsh-ask-on-write` —— 一个**极简**的 `tools/pre-execute` 生产者：对 `write/edit/patch/bash(非只读)` 返回 `ask`，其余 allow。它让「写文件前先问」在 stock 下可用，也是 P1-3 规则表的降级形态（如果 P1-3 排不上，C 先顶上）。

**4. 预期收益**

| 指标 | 现在 | 目标 | 怎么量 |
|---|---|---|---|
| 文档与实现的偏差条目 | ≥4（04#§6.2 列出的 4 条） | 0 | 按文档逐条对照 `pipeline.ts` 的分支，产出对照表 |
| stock 下 `ask` 的实际触发次数 | 仅 escalation 场景 | 由 C 提供可控触发 | `approval/request` 事件计数 |
| 新接入方误判率 | 未知 | 文档 review 一次通过 | 用「只读文档判断 ask 在哪层」的小测（3 人） |

**5. 风险与回滚**：C 会增加打扰（用规则表收敛）；A 只是文档。回滚：卸载 C / 回滚文档。

**6. 实现成本**：A 0.5 + C 1 = **1.5 人日**，1 个新包（可选）。

**7. 优先级：P2**

依据：不影响运行，但**影响所有新接入方**；且它与 P1-3 共用同一挂载点，先做 A 能让 P1-3 的设计评审少走弯路。

**8. 排期拆分**

| # | 子任务 | 验收判据 |
|---|---|---|
| 1 | 写「文档 × 实现」对照表 | 4 条偏差逐条给 `file:line` 与建议改法 |
| 2 | 改 pipeline 文档 + tools.md + README | 三处口径一致；画出「stock 三道闸」 |
| 3 | （可选）`dsh-ask-on-write` | 写文件触发 ask、读文件不触发；`never` 下表现为 deny 且提示清晰 |

---

### P2-3 · 断流归一化：没有 `finish` 的流不应被判成成功

**1. 问题**

`AssistantStreamAssembler.finish` 在流**没有 `finish` chunk** 时返回 `{kind:'stop'}`（`$P/dsh-llm/src/assembler.ts:186-188`）。而 `blocks()` 只在 **max-token 截断**时丢弃不可安全执行的 tool call（`:152-174`），**无 finish 时不丢**。于是：

- 代理掐连接、server 静默 EOF 时，已流出的 tool-call 会被当成正常调用执行；参数不完整时由工具 schema 校验兜住（变成 `INVALID_TOOL_INPUT`），但**参数恰好完整、语义被截断**的调用会真的执行。
- 这类事件**不进错误统计**（因为 `finish.kind==='stop'` → 走成功路径），只表现为「工具莫名执行」。

判据：`stop` 与「无 finish」在类型上不可区分，可观测性为零。

**2. 可借鉴机制及来源**

| 来源 | 做法 | 解决了什么 | 代价 |
|---|---|---|---|
| opencode：`RecoverFull`/`RequireSignature` 等 7 分支 Outcome，把「结构异常」当独立分支（`02#三`） | 异常流有专属恢复动作 | 可诊断、可重试 | 分支多 |
| Codex：`ResponseIncomplete` 是**不可重试终局错误**（`02b#轴6`） | 截断被显式承认 | 不会静默成功 | 需要 provider 明确信号 |
| Anthropic streaming：`stop_reason` 缺失即视为异常（[streaming 文档](https://platform.claude.com/docs/en/build-with-claude/streaming)） | 协议层要求终止原因 | 语义明确 | 部分 OpenAI-compat 实现不发 |

**3. 具体改动点**

**阶段 A（内核，1 个包，最小改）**：`assembler.ts` 区分 `finish === undefined` 与 `{kind:'stop'}`（新增 `finishObserved: boolean`），`agent.ts` 的 `step()` 在「无 finish 且已产出 tool-call」时按 `agent/request-error` 处理，错误码 `LLM_STREAM_TRUNCATED`，且**不重试**（已产出内容视为不完整，交给下一 turn）。

**阶段 B（适配器能力标记）**：`LlmModelInfo` 增加 `emitsFinishReason: boolean`（默认 `true`，OpenAI-compat 里明确不发 `finish_reason` 的实现设 false），只在 true 时启用阶段 A。**这是必须的**——否则会对合法不发 finish 的 provider 每次都判错。

**开关**：`llm.strictFinish: true|false`（默认按 provider 能力）。

**4. 预期收益**

| 指标 | 现在 | 目标 | 怎么量 |
|---|---|---|---|
| 断流被识别次数 | 0（不可见） | 100% 可见 | `turn/end{kind:'error', error.code:'LLM_STREAM_TRUNCATED'}` 计数 |
| 「参数完整但语义截断」的工具执行 | 未知 | 下降至 0 | 抽样：`tool/call` 后紧跟 `turn/end` 且无 `assistant/message` 的序列 |
| 误判率（合法流被判断） | n/a | <0.1% | 灰度期对比「判错」与总请求数 |

**5. 风险与回滚**

- **误判**是最大风险：某些 OpenAI-compat 网关永远不发 `finish_reason`。缓解：阶段 B 的能力标记 + 默认按「未知即不启用」。
- **重试语义**：断流后若重试同一请求，可能重复产出工具调用。**本方案明确不重试**（dsh 的结构性隔离允许这么做：工具执行在 finish 判定之后）。
- **回滚**：`strictFinish:false`。

**6. 实现成本**：阶段 A **1 人日**（1 个包），阶段 B **1 人日**（1 个包 + 适配器目录配置）。**前置**：需要一次真实断流复现（子任务 1）。

**7. 优先级：P2**

依据：发生频率低，但**一旦发生是静默的正确性问题**；之所以不排 P1，是因为它需要 provider 能力标记配套，误判代价（每次都判错）比问题本身更贵。

**8. 排期拆分**

| # | 子任务 | 验收判据 |
|---|---|---|
| 1 | 断流复现与采样：用本地假 server 在 tool-call 中途断开 | 复现出「tool call 被执行」的日志；采样 3 个 provider 的 finish 行为 |
| 2 | 阶段 A：`finishObserved` + 错误分支 | 单测：无 finish 的流产生 `LLM_STREAM_TRUNCATED`；正常流不受影响 |
| 3 | 阶段 B：能力标记 + 目录配置 | 3 个 provider 里只有声明支持的启用；关闭时行为与今天一致 |
| 4 | 灰度观测 | 一周内误判为 0，且断流识别 ≥1 次（或明确「本周无断流」） |

---

## 四、已排除候选（反误判检查）

> 检查方法：对每个「dsh 没有 X」的断言，先 `grep` 全 `src/`，再 `grep` 全 bundle patch（`*/cordis.patch.yml`），最后查 `dsh-official-bundles` 的 `OPTIONAL_BUNDLES`（**默认关 ≠ 不存在**）。三条都空才判「没有」。

### 4.1 被证伪的断言（8 条）

| # | 原断言（来自 03/04/05 或外部） | 证伪证据 | 结论修正 |
|---|---|---|---|
| **E-01** | 「dsh 没有 token 计量，所以做不了预算」 | `dsh-token-meter` 在 stock 已挂载（`$P/dsh-base/cordis.patch.yml:352-353`），有 `measure`/`estimateMessage`（`$P/dsh-token-meter/src/index.ts:151`、`:219`）、纯函数 `deriveTurnTokenUsage()`（`turn-usage.ts:178`）与 4 个投影（`usage-projection.ts:112/168` 等） | **计量存在，只是不参与 loop 决策**（README 原文 "makes no loop decisions"）。P0-1 改为「接线」而非「造计量」 |
| **E-02** | 「dsh 压缩没有旋钮，只能改代码」 | `compaction-basic` 支持 `auto/thresholdRatio/headroomTokens/retainRatio/retainTokens/maxTokens/compactionRetries/maxOverflowRetries/modelPolicies` 九键（`$P/dsh-compaction-basic/src/config.ts:38-45`、`:74-108`） | P0-2 可先走**纯配置**阶段 A |
| **E-03** | 「压缩失败不可观测，什么都不留」 | 事务内失败会写 `compaction/end{error}`（`$P/dsh-compaction/src/types.ts:72`、`region.ts:235-246`），格式校验也用它区分成败（`$P/dsh-session-format-v3-to-v4/src/relationships.ts:243`） | 缩小为「**事务外**失败不可观测」+「孤儿 start 不可回收」。P0-3 改两段式 |
| **E-04** | 「dsh 没有 ask 闸，审批只在工具体内」 | `dsh-experimental-auto-review` 是**官方可选 bundle**（`$P/dsh-official-bundles/src/bundles.ts:66`），装上即在 `auto` preset 下产出 `ask`（`$P/dsh-experimental-auto-review/src/index.ts:709-719`、`:741-785`） | 缺的是「默认关 + 只服务 auto preset」。P2-2 给出「启用/文档/极简生产者」三选一 |
| **E-05** | 「dsh 没有并行上限配置」 | `maxParallelToolCalls` 是 `agent-loop` 的 Config 项，默认 10（`$P/dsh-agent-loop/src/index.ts:257`、`:295`） | 修正为「**三处 10 互不联动**」（native executor 与 PTC 各一份，`04#§9` 第 22 条），不是「没有配置」 |
| **E-06** | 「dsh 没有工具结果上限，只有 spill」 | `READ_LIMIT=2000`（`$P/dsh-tool-fs/src/read.ts:15`）、`dsh-output-retention` 库（head/tail/items + omission footer）、tool-jobs 的 `visibleOutputLimit` | 修正为「**没有跨工具的全局上限**，上限散在各工具 + spill 的 token 层」。P1-1 只统一「spill 与 pruner」，不动各工具 |
| **E-07** | 「dsh 没有 worktree / 文件隔离」 | `dsh-experimental-tool-worktree` 是官方可选 bundle（`bundles.ts:70`），工具会创建 git worktree 并改当前会话目录 | 部分是「**session 级、模型主动调用**」，不是「子代理自动隔离」。`04#§7.4` 的结论（不隔离）仍成立 |
| **E-08** | 「改一个 section 字就全量 cache miss」 | `SystemPromptProjection` 对 `in-history` 路由是**追加新 system 消息**，只有 `leading-only`/新 series/清空时才 replace node 0（`$P/dsh-agent-loop/src/runtime-context.ts:63-110`）；DeepSeek 模型声明 `systemPromptUpdate:'in-history'`（`$P/dsh-llm-deepseek/src/models.ts:14`） | 03 的 P0-4 需**降级并限定**：只对 `leading-only` 路由（如 `deepseek-v4-pro` 未声明该能力）与新 series 起点成立。本文不单列该方案 |

### 4.2 评估后不采纳的候选（6 条，附理由）

| 候选 | 为什么考虑过 | 为什么不采纳 |
|---|---|---|
| **provider 原生加密压缩**（opencode `native` 三态之一，`02#二`） | 省一次摘要调用，理论上最省 | 与 dsh 的公理「模型看到的内容必须已经记进日志」冲突：加密窗口不可审计、不可 replay、不可跨 provider 迁移（`05#§7.2` 推断 4）。**不做** |
| **Code Mode 收编高基数工具**（opencode `execute`，`00b`） | 减少 tools 字段体积 | dsh 已有 PTC（`run_code` 为保留名、`ptc-runtime` + `tool-executor-ptc` 三处并发上限），再叠一层 Code Mode 属重复建设（§4.1 E-05） |
| **文件级 `/undo` 快照**（opencode 独立 git 对象库 + `/undo`；Claude checkpointing） | 回滚体验好 | 需要新的快照存储与「会话 × 文件」一致性协议，与 `session-checkpoint-policy`（只保证 durable，不保证可回滚，`$P/dsh-session-checkpoint-policy/README.md`）是两套语义；成本 ≥8 人日，收益与本文 9 条不重叠。**列为独立立项，不进本方案** |
| **LSP 运行时** | 代码智能 | opencode v2 已明确不再运行 LSP（`00b` 的冲突记录）；dsh 的价值不在 IDE 层。**不做** |
| **把 `tools.guard` 铺满所有包** | 补第二道闸 | guard 是「单调不可重排序」的安全性质（`$P/dsh-tools/src/contracts.ts:402-408`），滥用会把普通策略写成不可撤销的硬拒。P2-2 只要求「有人消费」，不要求铺满 |
| **给 spill 加行数上限**（对齐 opencode 的 2 000 行） | 与竞品口径一致 | dsh 的单位是 token（更接近计费），行数上限对不同内容（长行/短行）不等价；且 `READ_LIMIT=2000` 已在读文件这一层覆盖了主要场景（E-06）。**不做** |

### 4.3 复核过但确认「确实没有」的（进正文的判据）

| 断言 | 复核方式 | 结果 |
|---|---|---|
| 无 turn/step/token 预算 | `grep -rnE "maxTurns\|maxSteps\|maxIterations\|maxTurnTokens" $P/*/src --include=*.ts` | 0 命中；`agent-loop` Config 只有 `maxParallelToolCalls` + `agents` |
| 无 `nextAction` | `grep -rn "nextAction" $P/*/src --include=*.ts` | 0 命中（`ops_*` 的 nextAction 在本仓库插件层） |
| 无 compaction 之外的 native 压缩 | `grep -rni "native" $P/dsh-compaction*/src` | 0 命中 |
| 无 provider 后台预压缩 | `grep -rni "precompute\|background" $P/dsh-compaction-basic/src` | 仅摘要文案里出现 "background" 一词 |
| 无跨会话记忆服务 | `ls $P` 全表 | 无 `dsh-memory*`；只有 `agent-instructions`（AGENTS.md，64 KiB 预算）+ `goal` + session 历史 |
| 无会话级可写根的用户入口 | 读 `$P/dsh-sandbox-policy/src/index.ts:244-262` + `grep writableRoot` 全包 | 只有代码 API，runtime-only，无工具/命令 |

---

## 五、依赖关系与建议实施顺序

### 5.1 依赖图

```
P0-2（阈值）──┬─> 观测窗口 2 周 ─> P1-1（两把刀）
              └─> P0-1（token 档阈值必须 > 压缩触发点）
P0-3（锁/可观测）──> 为 P0-2、P1-1 的灰度提供「压缩是否健康」的判据
P1-2（子代理）──> 依赖 P0-1 的预算口径（子代理结果进父上下文要计入）
P2-2（文档/ask 生产者）──> P1-3 的前置（同一挂载点，先定语义）
P2-1（错误）──> 独立，可穿插
P2-3（断流）──> 独立，需先复现
```

### 5.2 建议顺序（7 周，按「先测量、再动阈值、再动预算」）

| 周 | 动作 | 退出判据 |
|---|---|---|
| W0（0.5 周） | 测量基建：`session-query` 基线脚本 + 指标看板（§5.3） | 能出「每 turn step/token 分布、压缩次数、失败率」三张表 |
| W1 | P0-2 阶段 A + 阶段 B | 本机路由触发点从 55.0% → 80%；压缩次数下降 ≥20% |
| W2 | P0-1 插件（步数档先上） | P99 step 受控；预算止损率 1–5% |
| W3 | P0-3 阶段 A（插件） + P2-2 文档 | 孤儿会话可被发现；文档偏差归零 |
| W4 | P0-3 阶段 B（内核） | resume 后压缩自愈 |
| W5 | P1-1 阶段 A + 阶段 B | 双剪比例 <5% |
| W6 | P1-2 阶段 A + 阶段 B | settlement P99 ≤8K |
| W7 | P1-3 + P2-1 穿插 | 规则表 20 条用例通过；失败 code 覆盖率 ≥90% |

P2-3 视复现情况插空。

### 5.3 测量基建（一次性 2 人日）

| 能力 | 用什么 | 产出 |
|---|---|---|
| 事件级读（每 turn 的 step 数、压缩配对、工具失败） | `dsh-session-query`（`$P/dsh-session-query`） | 一个离线脚本：输入会话目录，输出 CSV |
| token 记账（精确，含 cache 桶） | `tokenUsage` 投影（`$P/dsh-token-meter/src/usage-projection.ts:112`） | 每 turn 的 `uncachedInput/output/cacheRead` |
| 上下文占用 | `contextPressure` 投影（`:168`） | 压缩前后的占用曲线 |
| 轮次/时延 | `sessionStats`（`$P/dsh-session-stats`） | turn/step 计数、首 token 与 decode 墙钟 |
| 生产上报 | `session-telemetry` + `session-telemetry-otel` | 五个指标上报（见 §5.4） |

### 5.4 五个北极星指标（全方案共用）

1. **上下文重放 token / 请求**：`tokenUsage.uncachedInputTokens`（越低越好，但要看任务完成率）。
2. **平均 tool_call 轮数 / turn**：`step/start` 计数。
3. **压缩触发频次 / 会话**：`compaction/start` 计数。
4. **失败重试率**：`agent/request-error` 中 `{kind:'retry'}` 的比例。
5. **首次可用答案时延**：`sessionStats` 的首 token 时延 + turn 总时长。

> 口径警告（来自 `05#§4.2` 的裁决）：**不要用 `thresholdRatio` 反推上下文占用**。触发点是 `min(W*0.8, W−maxTokens−headroom)`，同一比例在不同路由上含义不同。

---

## 六、需改内核的条目（单列 + 理由）

> 这些**不是本仓库的改动**，是给 dsh 上游的提案。理由均为「插件层无法达成」，逐条给证据。

| # | 包 | 改动 | 为什么插件做不到 | 成本 |
|---|---|---|---|---|
| **K1** | `dsh-session` + `dsh-agent-loop` + 客户端 | `TurnEndReasonMap` 增 `'budget-exhausted': {kind:'budget-exhausted'; limit:{kind:'steps' \| 'tokens'; value:number}}`；loop 在到限时写该终态 | 虽然 `TurnEndReasonMap` 是 merge-extensible（`$P/dsh-session/src/types.ts:203-238`），但**谁写 `turn/end` 由 loop 独占**（`agent.ts:428`）；插件只能借 `cancel({kind:'hook'})` 得到 `aborted`，语义不精确 | 1 人日 |
| **K2** | `dsh-compaction` + `dsh-compaction-basic` + `dsh-session` + `dsh-session-format-v3-to-v4` | 新增 log-only 事件 `compaction/abandon`；resume 时按「可证明无进展」回收孤立 start | 新事件类型必须进 `known-event-types`（`$P/dsh-session/src/known-event-types.ts:32`）与格式关系校验（`relationships.ts:13`）；插件 append 未知类型会被拒 | 2.5–3.5 人日 |
| **K3** | `dsh-tools` | `ToolErrorInfo` 增 `nextAction?: string` 并在 `tool/result.error` 透传 | 类型在核心契约（`$P/dsh-tools/src/contracts.ts:271-276`），跨包消费 | 0.5 人日 |
| **K4** | `dsh-compaction-basic` | `headroomRatio`（窗口比例）+ `reservedCompletionTokensCap` | 阈值算法在包内（`config.ts:172-197`），插件无法替换（`compaction-basic` 不被别的包代理） | 1–1.5 人日 |
| **K5** | `dsh-tool-subagent` + `dsh-subagent` | 委派工具透传 `outputSchema`；settlement 走 spill 通道 | 工具 schema 由内核包固定（`$P/dsh-tool-subagent/src/index.ts:262-271`），插件只能**新增**工具，不能改 stock 工具的默认行为 | 1.5 人日 |
| **K6**（可选） | `dsh-permission-presets` | 三次 append 合成一个 `permission/set` 事件（事务化） | 事件类型与投影在核心包（`$P/dsh-permission-presets/src/index.ts:403-419`） | 0.5–1 人日 |

**为什么不能让插件「打补丁」代替这些**：dsh 的插件是**新增能力**而非**替换内核**——`tools/pre-execute`、`agent/pre-step` 这类 waterfall 只能「加一层」，不能改内核写日志/写终态的代码路径。凡涉及「新增持久事件类型」「改核心类型」「改 stock 工具默认行为」的，必须进内核。

---

## 七、本文局限

1. **没有跑过任何一条方案**：所有「预期收益」是机制推断 + 可测口径，不是实测值；基线数字（step/token 分布、压缩次数）标了「待测」。
2. **本机只有一条主力路由被完整核对**（`opencode-go/deepseek-v4.1-flash`）；`minimax-cn`/`openai-codex`/`kimi-coding` 的 `contextWindow`/`maxTokens` 未逐个读，P0-2 阶段 A 的收益表只在默认路由上成立。
3. **`agent.cancel({kind:'hook'})` 作为硬止损的手段未实测**：路径是从 `runtime-types.ts:213` → `agent.ts:94-108` → `:428` 读出来的，没有跑过一次真实取消；子任务 4 必须先验证（这是 P0-1 的唯一关键假设）。
4. **成本是人日区间，不是承诺**：不确定来源已在每条第 6 项写出（并行批里的 pre-execute 时序、`spillStore` 的 source 约束、user/message replace 的格式校验、`session/end-seed` 的其它写入口）。
5. **「已排除」只覆盖本轮检查到的断言**：`03`/`04` 的硬伤清单共 38 条，本文只对进入方案的 9 条做了完整反误判；其余 29 条未逐条复核，不能假定它们都成立。
6. **本文不评价「值不值得做」**：每条给了「不做会怎样」，但没有做 ROI 排序（那需要真实基线数据，见 §5.3）。

---

*取数日期 2026-12-11。dsh 0.2.2-rc.5。文中所有 `file:line` 均对本机安装目录复核；所有外部链接指向 `00a–00d`/`01`/`02`/`02b` 已归档的一手或二手来源。*
