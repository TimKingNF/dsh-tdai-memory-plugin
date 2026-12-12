# 00d · 三方横向对比文献盘点 与 dsh 公开资料检索

> 阶段：文献阶段（literature survey）。**不读源码**（不读 dsh 源码、不读 claude/opencode 实现源码），只做公开材料检索与核实。
> 取数日期：**2026-12-11**（Asia/Hong_Kong）。本文所有链接均为该日实际访问或检索命中，每条标注了证据强度：
> **【全文】**＝我抓取并读过正文；**【摘要】**＝只在搜索结果摘要里见到标题与片段，未抓全文；**【失败】**＝尝试抓取被拦截或 404。
> 凡我不确定的，写「未核实」，不写成事实。

---

## 一、结论摘要（10 行内）

1. 真正把多个 harness 放在一起、且有**可复核方法**的公开材料只有 3 篇：arXiv `2610.04433`、arXiv `2612.02442`（Freehand）、`xiaonancs/codex-source-analysis` 第 24 章；其余多为表格级拼贴或单方测评。
2. **唯一同时覆盖 claude / opencode / dsh 三方的机制级公开材料是 Freehand 论文的 Table 1**（8 个 harness 的源码 + 抓包审计），它是论文表格、不是对比文章，且**未标明 dsh 审计版本**。
3. **dsh 的公开深度分析确实存在**（结论见第三节），包括 GitHub Discussion 里带 `file:line` 的源码级回答、第三方 handbook、以及一篇学术论文把 dsh 当被审计对象。
4. 但**不存在**「claude / opencode / dsh 三者按同一套机制维度做机制级拆解」的第三方长文——这块只能由本团队自己产出（即 05 对比稿的价值所在）。
5. 中文社区的一手材料里，质量最高的是元宝 PM 的 DSH 实测（有 step/工具/token 级真实数据）与两条 GitHub Discussion（有 `file:line`）。
6. 中文社区传播最广的若干「元结论」（工具数、压缩阈值、缓存命中 99%、插件数量）**普遍没有一手来源**，详见第四节。
7. 已发现的**版本错配**风险极大：公开材料的 dsh 版本横跨 `0.1.1-rc.2` / `0.1.6-alpha.2` / 未标版本，而本机是 `0.2.2-rc.5`；任何跨版本数字都不能直接搬到 05 对比表里。
8. 「换 harness 会显著改变结果」这一被广泛传播的结论，恰恰被最严谨的一手研究（`2610.04433`）部分反驳：harness 换手的影响量级 ≈ 同一 harness 重跑的噪声。
9. Reddit 与 X 两个渠道**未命中**任何 dsh 讨论条目（检索式见第三节），不宣称其存在。
10. 因此 05 对比稿的 dsh 一列**必须以本地代码与官方文档为准**，公开材料只能当「对照假设」，不能当证据。

---

## 二、① 横向对比文章清单与核实

判定口径（先说明，避免各人标准不一）：

- **横向**＝同一篇文章/材料里同时讨论 ≥2 个 harness，并给出**机制或性能维度**的并列比较。只比 stars/价格/许可证的，判为「元数据级」。
- **一手**＝作者自己跑过、贴了可核对的 trace/日志/行号，或有可复现的评测协议与数据；**二手**＝转述他人结论、拼贴官方文档或营销材料，无可核对的原始数据。
- **真实 trace / 流程图**：trace 指请求级/步骤级记录；流程图指作者自己画的架构或时序图（不含示意图式插画）。

### 2.1 一级：方法可复核的横向材料

| # | 材料 | 链接 | 发布/更新 | 覆盖 harness | 比了哪些维度 | 真实 trace / 图 | 一手/二手 | 判定与保留意见 |
|---|---|---|---|---|---|---|---|---|
| A1 | **What Does a Harness Buy? Tokens, Mostly**（arXiv 2610.04433，31 页 9 图） | https://arxiv.org/abs/2610.04433 | v1 2026-10-03（5 模型）；v2 2026-11-18（7 模型） | 7 个模型 × 3 个 harness：**Claude Code / mini-SWE-agent / OpenCode** | pass rate（含重跑对照）、per-task cost、每步重复支付的 preamble token 数、compaction 频率、模型自停时的调用次数 | 有：全量重跑设计、每 trial 成本与 token 拆分、trajectory 承诺随论文释放；公开 code+data | **一手**（作者自跑；SWE-bench Verified + 两类其他 benchmark，共 3 个） | 目前最严谨的 harness 横向研究。**不含 dsh**。注意 v1→v2 结论被修订过（见 4.8），引用必须带版本 |
| A2 | **Freehand: The Bitter Lesson Comes to Agent Harnesses**（arXiv 2612.02442v2） | https://arxiv.org/html/2612.02442v2 | v2 2026-12-09 | **8 个 harness 源码 + 抓包审计**：Codex / Gemini CLI / **Claude Code** / **DeepSeek Harness** / **OpenCode** / Pi / GitHub Copilot CLI / Aider；benchmark 侧 5 benchmark × 3 模型族 | **Table 1**：static prefix 大小、代表性行为规则、默认工具数、默认上下文管理策略；benchmark 侧 score/cost/time | 有：源码审计 + captured API requests；191 轮评测、trajectory 分析、lockstep 5 路重跑 | **一手**，但**作者自建 harness 参赛** | **唯一同时覆盖 claude/opencode/dsh 三方的机制级表格**。三个硬伤：① 作者是对手方；② dsh 审计版本正文未标；③ 结论（「preset 对 frontier 模型是 cage」）是论文主张，不能当机制事实 |
| A3 | **《第 24 章 — Codex vs Claude Code / Opencode 架构对比》**（xiaonancs/codex-source-analysis，中文，687 行） | https://github.com/xiaonancs/codex-source-analysis/blob/main/Part%20III%20Comparative%20Analysis/24-Codex%E4%B8%8E%E5%90%8C%E7%B1%BB%E5%AF%B9%E6%AF%94.md | 内容基线 2026-05 | Codex / Claude Code / Opencode | 实现栈、协议层、submission 循环、hook 系统、沙箱层位、子代理拓扑、持久化、compaction、approval 阻塞模型 | 有：3 张 mermaid 流程图 + 1 张时序图 + 1 张 ER 图；Codex 侧给到 `file:line`（如 `hooks/src/types.rs:L92-97`、`session/handlers.rs:L708`） | **半一手**：Codex 侧一手源码；**作者自己声明** Claude Code 与 Opencode 侧「主要依据官方文档与第三方架构分析」 | 中文社区里方法最透明的一篇（把不对称写在开头）。可当「Codex 侧事实源」，不可当「claude/opencode 侧事实源」 |

### 2.2 二级：有横向形态但方法不可复核

| # | 材料 | 链接 | 发布 | 覆盖 | 比了哪些维度 | trace / 图 | 一手/二手 | 判定 |
|---|---|---|---|---|---|---|---|---|
| B1 | **OpenCode vs Claude Code（November 2026）**（morphllm.com，商业内容站） | https://www.morphllm.com/comparisons/opencode-vs-claude-code | 页面署 July 10, 2026，正文数据更新至 2026-11 | OpenCode / Claude Code（2 方） | stars/贡献者/版本、system prompt 组件拆解（声称 40+ 组件、Core 2,896 tokens）、工具清单、子代理、MCP 懒加载 | 有 prompt **结构树**与工具清单代码块，但**无真实请求 trace**；「从编译产物提取」无 repo/无 diff 可核 | **声称一手逆向，实为不可核验**；站点在卖 context engineering 服务 | 半一手（逆向声明）＋商业动机。星数/版本号这类可外部核对的项可用，prompt token 数不可直接采信 |
| B2 | **《解剖五把 AI 手术刀：Claude Code / Codex / Gemini CLI 技术架构全拆解》**（Quriosity-agent/articles，转载自「机智流」公众号） | https://github.com/Quriosity-agent/articles/blob/main/2026-02-15/AI-Coding-CLI-Architecture-Comparison/article.md | 2026-02-15 | Claude Code / Codex CLI / Gemini CLI / OpenCode / Cursor（5 方） | Agent loop 模式、停止条件、上下文策略、工具数、沙箱、多代理、运行时、定价 | **无 trace、无源码引用、无图**，纯表格 | **二手拼贴**（作者署「AI Insight 研究团队」，无方法说明） | 表格级速览可用作「社区叙事样本」；数值与 A2 冲突（见 4.1），不可当事实 |
| B3 | **CLI Agents 比較指南**（Aiken7881/manxueai-agentic-struct） | https://raw.githubusercontent.com/Aiken7881/manxueai-agentic-struct/c252d0bfe1626c1b3df35163bd50afb0f34caff9/resources/cli-agents-guide.md 【摘要】 | 标注「数字以 `gh api` 验证于 2026-05-06」 | 6 个 CLI agent（含 Claude Code / Codex / OpenCode） | stars、license、主推模型、认证/计费 | 无 | 元数据可核验（方法透明） | **元数据级横向**，不涉及机制，不能用于 05 对比表 |
| B4 | **Orchestration Comparison: OpenCode vs Claude Code**（innovation-ways/iw-ai-core 内部决策文档） | https://raw.githubusercontent.com/innovation-ways/iw-ai-core/refs/heads/main/docs/misc/orchestration_comparison.md 【摘要】 | 2026-03-15 | OpenCode / Claude Code | subagent delegation 机制、agent 定义文件位置、frontmatter、worktree 隔离 | 无 | 二手（内部选型笔记） | 仅可当「组织实践视角」参考，无证据力 |
| B5 | **Harness-Bench**（arXiv 2605.27922，PKU/奇虎 360） | https://arxiv.org/abs/2605.27922 ；v2 HTML https://arxiv.org/html/2605.27922v2 【摘要】 | v1 2026-05-27；v2 2026-10-15 | **v1**：6 个可配置 harness（OpenClaw/NanoBot/Hermes/ZeroClaw/NullClaw/Moltis）+ Codex（模型绑定）；**v2 摘要改称「native harnesses」，检索摘要中出现 Claude Code / Codex / OpenCode 行** | harness 效应（context/tools/state/permissions/tracing/recovery）下的 score/completion/安全/过程/效率 | 有：5,194 条执行轨迹、106（v1）→300（v2）任务 | 一手 benchmark | **版本漂移严重**：v1 与 v2 的 harness 集合不同。任何「Harness-Bench 说 X」的说法都必须带版本号，否则是错的 |

### 2.3 单方测评（**不算横向**，单列；但其中有真 trace，价值不低）

| # | 材料 | 链接 | 发布 | 对象 | 为什么不算横向 | 一手证据 |
|---|---|---|---|---|---|---|
| C1 | **DeepSeek Harness 实测｜模型之外的那一半**（腾讯新闻，作者署「osli，元宝产品经理」） | https://news.qq.com/rain/a/20260815A04L7400 （镜像 https://m.163.com/dy/article/L4C5D5IN0518R7MO.html） | 2026-08-15 | dsh 为主，附 DSH vs Kimi Code 两方对照 | 主评测对象是 dsh；对照臂只有 Kimi Code，**不含 claude / opencode** | **有**：61 条 session 事件样例、129/81 行插件配置、单题 step 数与工具调用数（11 vs 5、7 vs 6）、input/cache-read token（7,593/5,082；22,515/18,632） |
| C2 | **DeepSeek Harness developer preview**（HN 作者自述帖 + 评论） | https://althacker.news/item?id=49285244 | 2026-08-13 | dsh | 单方发布帖 | 作者一手陈述（「early developer preview」「MIT」）；评论为一手体验碎片 |
| C3 | **掘金 2 万字教程**（两篇） | https://juejin.cn/post/7673390412729614390 ；https://juejin.cn/post/7674038015737724980 【摘要】 | 2026-08-13 / 08-14 | dsh | 教程，非对比 | 一手操作路径（Web UI、权限审批、`$DSH_HOME/.credentials.yaml`、报错表） |
| C4 | **《我一行代码没写，DeepSeek Harness 自己组队给我造了个错题本插件》**（人人都是产品经理） | https://www.woshipm.com/share/6473639.html 【摘要】 | 2026-10-04 | dsh | 单方体验 | 一手（含翻车记录：插件首次装入报红字、被反问需求矛盾） |
| C5 | **V2EX：每个用过 DSH 的人都会觉得 DSH 很先进吧？** | https://global.v2ex.co/t/1236570 【摘要】 | 2026-08-22 起 | dsh | 论坛体验帖 | 一手段子（救援实例、验证实例、inode 限制、接口更换频率） |
| C6 | **NGA：DS 的 harness 发布了…** | https://ngabbs.com/read.php?tid=47366263 【摘要】 | 2026-08-13 | dsh | 论坛碎片 | 轶事级（自称同任务 token 对比 6.9M vs 10.3M，单样本） |
| C7 | **腾讯云社区《对 deepseek harness 初步使用洞察与深度思考》** | https://cloud.tencent.com.cn/developer/article/2745098 【摘要】 | 2026-09-15 | dsh | 观点文 | **无 trace**；「安卓 1.x / 缺 GMS 层」是类比论断 |
| C8 | **Perplexity Discover 汇总（Claude Code mods 兼容层争议）** | https://www.perplexity.ai/discover/entertainment/088a7972-7aab-40f9-8658-6e7204f0a8d7 【摘要】 | 2026-10-05 | dsh | 二手聚合新闻 | 无；转述 Pandaily / HN / mindstudio，含「抄袭」指控与官方否认，**均未见到一手材料** |

---

## 三、② 针对 dsh 的公开分析是否存在

### 3.1 明确结论句（不可含糊）

**存在。** 针对 DeepSeek Harness / `@deepseek-ai/dsh` 的公开分析是存在的，且不止一类：至少有 **5 条带 `file:line` 的机制级材料**（GitHub Discussion #110、#2578、第三方 handbook、第三方 system-prompt 调查报告、以及官方 reference 文档），**1 篇把 dsh 作为被审计对象的学术论文**（Freehand, arXiv 2612.02442v2），以及 **1 篇带真实 trace 的中文一手实测**（元宝 PM, 2026-08-15）。

**但是**，明确地说：**不存在**「把 claude / opencode / dsh 三者放进同一套机制维度做机制级拆解」的第三方文章。最接近的是 Freehand 的 Table 1——它是论文里的一张审计表，覆盖 8 个 harness，但只给「prefix 大小 / 工具数 / 压缩策略」三列，且 dsh 版本未标。**因此 05 对比稿的 dsh 一列仍必须以本地代码与官方文档为准**，公开材料只能提供「外部对照假设」与「别人已经量过的数字」，不能作为 dsh 机制的证据源。

### 3.2 检索式（原样记录，便于复现）

英文侧：

- `claude code vs opencode vs codex comparison`
- `opencode vs claude code agent harness comparison 2026`
- `terminal coding agent harness benchmark comparison claude code codex opencode 2026`
- `Claude Code vs Codex vs OpenCode 三者 对比 架构 agent loop 工具`
- `harness comparison SWE-bench`（经 `What Does a Harness Buy` 命中）
- `site:news.ycombinator.com DeepSeek Harness dsh`
- `reddit DeepSeek Harness dsh experience agent loop`
- `site:reddit.com DeepSeek Harness dsh`
- `site:x.com OR site:twitter.com DeepSeek Harness dsh 评价`
- `reddit r/LocalLLaMA DeepSeek Harness`

中文侧：

- `DeepSeek Harness dsh @deepseek-ai/dsh`
- `dsh DeepSeek Harness 评测 提示词 agent loop`
- `知乎 如何评价 DeepSeek Harness 8月13日`
- `知乎 如何评价 DeepSeek Harness 插件 提示词`
- `掘金 DeepSeek Harness 源码分析 agent loop`
- `掘金 DeepSeek Harness 2万字 教程`
- `V2EX DeepSeek Harness 使用体验`
- `DeepSeek Harness 系统提示词 逆向 拆解`
- `DeepSeek Harness discussion 源码 拆解 plugin loop`

### 3.3 渠道 × 命中情况

| 渠道 | 命中 | 具体命中项（含证据强度） | 备注 |
|---|---|---|---|
| **GitHub** | ✅ 命中（最强） | Discussion **#110**《源码拆解：DSH 的 system prompt 不是一份大 prompt，而是三条装配线》2026-08-12 **【摘要】**；Discussion **#2578**（loop 终止判据）**【全文】**；Discussion **#4952**（follow-up wake latch）**【摘要，转引】**；`sandbaseai/deepseek-harness-handbook` 的 `prompt-assembly-provenance.md` **【摘要】**；`scorpio0v0/dsh-dynamic-model-identity` 的 `research/default-system-prompt.md` **【摘要】**；官方 Discussion #110 衍生出的 handbook 条目 | 这是 dsh 公开分析的主战场：机制级、带路径/行号、可交叉核对 |
| **Hacker News** | ✅ 命中 | 作者自述帖 `item?id=49285244`（2026-08-13）**【摘要】**；Show HN 多版本管理工具 `item?id=49291049` **【摘要】** | HN 上讨论的是「开源策略 / 插件架构 / 桌面版遥测」，**机制深度低于 GitHub Discussion** |
| **公众号** | ✅ 命中 | 《拆解 dsh》系列（其一 Profile 与 Bundle；其二《Turn 与 Step 如何组织 Agent 主循环》2026-09-01，基于 `0.1.1-rc.2` / commit `b150a551b8`）**【抓取失败】**；《你梁大爷还是你梁大爷：DeepSeek 新玩具，到底香不香？》2026-08-13 **【摘要】**；官方《关于 DeepSeek Harness 官方信息发布及服务渠道的说明》**【摘要】** | 《拆解 dsh》两次抓取均被微信风控拦截（返回「环境异常，完成验证后即可继续访问」），**只有搜索摘要，未全文核实** |
| **掘金** | ✅ 命中（教程为主） | 两篇保姆级教程（2026-08-13/14）**【摘要】** | 一线操作文档，非机制分析；但「报错 → 处理」表很有用 |
| **V2EX** | ✅ 命中 | `t/1236570` **【摘要】** | 一手体验，无 trace |
| **知乎** | ⚠️ 间接命中 | 元宝 PM 文章引述「知乎问题《如何评价在 8 月 13 日发布的 DeepSeek Harness》」，并概括其回答分成两派 **【转引，未直接抓取该问题页】** | 我**没有**直接抓到知乎页面，故不声称读过知乎原文 |
| **Reddit** | ❌ 未命中 | `site:reddit.com DeepSeek Harness dsh`、`reddit r/LocalLLaMA DeepSeek Harness` 均未返回相关条目 | 不宣称 Reddit 上有 dsh 分析 |
| **X / Twitter** | ❌ 未命中 | `site:x.com OR site:twitter.com DeepSeek Harness dsh 评价` 未返回相关条目 | 同上 |
| **其他中文论坛** | ✅ 命中 | NGA `tid=47366263` **【摘要】**；`locdd.com/t/topic/82091` **【摘要】**；腾讯云社区 `2745098` **【摘要】** | 观点/轶事为主 |
| **官方文档** | ✅ 命中 | `deepseek-harness.github.io` 的 `reference/index.md`（Turn/Step 流程、三类事件域、agent-loop 包职责）**【摘要】**；`guide/python-sdk.md` **【摘要】** | 官方文档是「机制声明」，与本地代码可能有差（由 03/04 席裁定） |

### 3.4 已核实的 dsh 机制级公开材料（供 03/04 席交叉验证）

> 以下每条都注明「材料说的版本」，因为**这是最大的坑**（见 4.9）。

| 机制点 | 公开说法 | 出处 | 版本 | 证据强度 |
|---|---|---|---|---|
| loop 终止判据 | 一个 step 结束后只有一条判据：装配出的 assistant 消息里有没有 tool-call 块；`length === 0` 即 `completed` | Discussion #2578 回复，引 `packages/core/agent-loop/src/agent.ts:487-488`（`:493` 为「继续」分支） | 未标（回复中提及随包 preset 为 `0.1.6-alpha.2`） | 【全文】 |
| 重复工具提醒 | `repeat-tool-reminder` 按连续重复次数 `[3, 5, 8]` 注入提醒，源码注释自陈「Observe-and-enrich, never veto」，只折进 `additionalContexts`，从不阻塞或改写调用 | 同上，引 `packages/guard/repeat-tool-reminder/src/index.ts:46`、`:209-222` | 同上 | 【全文】 |
| preset 清单 | 随包 preset 只有 `cordis` / `minimal` / `ptc` / `standard` 四个 id；**不存在 `standard-offline`** | 同上，引 `packages/preset/agent-presets/presets/` | `0.1.6-alpha.2` | 【全文】 |
| minimal 形态 | minimal 的 persona 就是完整系统提示（`prefix + complete: true`、关 runtime context），工具只挂一个持久 shell，**没有 compaction**，**没有 edit 工具**（改文件走 shell） | 同上，引 `presets/minimal/agent.cordis.yml:9-14、:21-69` | 同上 | 【全文】 |
| standard 形态 | standard 挂 persona + 指令 + fs/搜索/shell/jobs/skills/goal/planning/compaction/委派/web/todo/present 一整排 | 同上，引 `presets/standard/agent.cordis.yml:24/:57/:105/:111/:248` | 同上 | 【全文】 |
| 思考档位 | DeepSeek 适配器有路由级 `thinking: enabled|disabled` 与 `reasoningEffort: off|low|high|max` | 同上，引 `packages/llm/llm-deepseek/src/config.ts:84-85` | 同上 | 【全文】 |
| 提示词装配 | 不是「一份大 system prompt」，而是**三条装配线**：①稳定 prompt sections（identity/persona/Plan policy/插件 guidance/Code SDK，按显式 order）②runtime facts（provider/model/cwd，变化后以可持久化 user snapshot 追加）③独立 canonical tool schemas | Discussion #110，引 `packages/core/system-prompt/src/index.ts`、`agent-loop/src/runtime-context…` | `0.1.1-rc.2`（同期） | 【摘要】 |
| Plan mode 语义 | Plan mode **不从工具列表里删掉** write/bash（源码测试里 Plan 下照样可执行），只增加一段 policy → 不是执行层安全 gate | Discussion #110 | 同上 | 【摘要】 |
| 默认身份字符串 | `You are an AI agent powered by DeepSeek Harness.`（`agent` 后无逗号）；`SECTION_ORDERS.HARNESS_IDENTITY = -1000`，`Config.includeHarnessIdentity` 默认 `true` | `scorpio0v0/dsh-dynamic-model-identity` `research/default-system-prompt.md`，引 `src/index.ts:137`、`:438` | 未标 | 【摘要】 |
| 静态前缀 / 工具数 / 压缩 | static prefix ≈ **6.5K tokens**；默认工具 **34** 个（含 7 个 sub-agent/workflow 编排工具）；上下文管理＝**8,192 字符 tool 输出剪裁 + 80% 窗口自动摘要（保留 16% 尾部）** | Freehand arXiv 2612.02442v2 Table 1 | **未标版本**（「pinned to latest default versions at evaluation time」） | 【全文】 |
| 行为规则 | 鼓励并发 sub-agent / fork 委派以降上下文；要求编辑前先读文件；连续重复工具调用在第 3/5/8 次后注入提醒 | 同上 A1 节 | 同上 | 【全文】 |
| 同源对照（Claude Code / OpenCode） | Claude Code：prefix ≈ 8.5K、22 工具、自动摘要 + 输出清理；OpenCode：prefix ≈ 5.2K、10 工具、overflow summary + recent-tail | 同上 Table 1 | 同上 | 【全文】 |

---

## 四、③ 中文社区里值得读的分析（一手 / 二手）

### 4.1 一手（作者真的跑过，或真的读了源码并给出可核对坐标）

| 优先级 | 材料 | 为什么值得读 | 一手证据 | 建议用法 |
|---|---|---|---|---|
| ★★★ | **元宝 PM 的 DSH 实测**（https://news.qq.com/rain/a/20260815A04L7400 ，2026-08-15） | 目前中文侧唯一「跑通四条入口（npm / Web / Headless / Python SDK）+ 拆默认配置与 session log + 同模型换 harness 对照」的材料 | 61 条 session 事件样例；129/81 行插件配置；minimal 下两题 9/7 step、11/7 次工具调用、7,593/5,082 input token、22,515/18,632 cache-read token；首包 13,467 input token 的拆解（系统提示 + 工具说明 + 仓库规则 + 27 条 skill 摘要） | 当「dsh 行为基线」用；注意作者自陈「单次运行，不做产品排名」 |
| ★★★ | **GitHub Discussion #2578 的回复**（https://github.com/deepseek-ai/deepseek-harness/discussions/2578 ，2026-08-16） | 直接把「loop 有没有阶段」这个问题钉死到 `agent.ts:487-488`，并纠正了提问者的版本错配 | `file:line` + 版本号 + 源码注释原文 | 当「dsh loop 机制的外部旁证」；**版本 0.1.6-alpha.2，与本机 0.2.2-rc.5 不同** |
| ★★★ | **GitHub Discussion #110**（三条装配线，2026-08-12） | 中文社区对 dsh 提示词组织最细的一次公开拆解，且明确区分「稳定 sections / runtime facts / tool schemas」 | 给出 `packages/core/system-prompt/src/index.ts` 等路径；并指出 Plan mode 不是安全 gate 这个反直觉点 | 当 03 席的**外部假设**；同时它自己也在提「希望提供 prompt section provenance / tool schema digest / 预估 cache boundary」——这是需求信号，不是现状 |
| ★★ | **xiaonancs/codex-source-analysis 第 24 章** | 三方言辞最克制、方法最透明的中文材料；Codex 侧给足 `file:line` | mermaid 图 ×5；`codex-rs/hooks/src/types.rs:L92-97` 等 | **只采信其 Codex 一列**；claude/opencode 两列按作者自述属二手 |
| ★★ | **V2EX t/1236570**（2026-08-22+） | 真实的运维形态：主实例 + 救援实例 + 验证实例、`node_modules` inode 爆炸、接口更换频率 | 一手段子，无 trace | 当「部署代价」的定性证据，不做量化引用 |
| ★★ | **woshipm 错题本插件**（2026-10-04） | 少见的「插件开发翻车记录」，对「创造模式 / 运行时自修改」有实感 | 一手叙事（插件首装报红字、被反问需求矛盾） | 当 UX/可信度侧的定性证据 |
| ★ | **掘金两篇教程** | 操作路径与报错表（`MISSING_CREDENTIAL` / `UNKNOWN_MODEL` / 401 / 图片模态） | 一手操作 | 当「用户可见错误面」清单 |

### 4.2 二手（观点、汇总、拼贴；可读，但不可作为事实源）

| 材料 | 性质 | 具体风险 |
|---|---|---|
| 腾讯云社区 `2745098`（2026-09-15） | 观点文：「安卓 1.x、缺 GMS 层」 | 类比论断，**无一条 trace 或行号**；结论（需要有统一记忆/身份/消息总线）是主张不是发现 |
| 公众号《你梁大爷…》（2026-08-13） | 「真实用户反馈汇总」 | **自己承认数据来自别处**：如「社区插件约 300 个（这是掘金作者的统计口径）」→ 二手转二手；「半小时破万星」等数字无核对口径 |
| Quriosity/机智流《五把手术刀》（2026-02-15） | 表格拼贴 | 数值与 A2 冲突（工具数 12 vs 22），无版本、无出处 |
| morphllm 对比页 | 商业内容站 | 逆向声明不可核；用其「结论」会连带继承其商业立场 |
| locdd `t/topic/82091` | 论坛观点串 | 「自进化 / 效果（effect）可逆性」等讨论有价值，但均为无证据的立场表达 |
| Perplexity Discover（2026-10-05） | 新闻聚合 | 「抄 Claude Code mods」是争议指控 + 官方否认，两边都无一手材料 |

---

## 五、④ 给对比席的提醒清单：广为传播但没有一手来源的「元结论」

> 用法：05 稿里凡要写这些数字或判断，要么标注「来源 X + 版本 Y + 二手」，要么干脆不写。**默认不写。**

| # | 被广泛传播的说法 | 实际情况 | 处置建议 |
|---|---|---|---|
| 4.1 | 「Claude Code 内置工具有 **20+ / 22 / ~12** 个」 | 三个数字同时流传：morphllm 说 20+，Freehand Table 1 说 22，机智流说 ~12。**没有一方给出对应版本的完整可复现清单** | 不写绝对数字；要写就写「约 20 余个（Freehand 审计，版本未标）」 |
| 4.2 | 「Claude Code 有 **26 种 lifecycle hook**」 | 唯一中文出处是 xiaonancs 第 24 章，而其 Claude Code 侧**自述依赖官方文档与第三方分析**（且转引 blakecrosley 博客）。我未直接核实官方 hook 事件清单 | 标「二手，未核」；不要拿它当「26 种」这个精确数 |
| 4.3 | 「Claude Code compaction 阈值 **75%–92% / ~92%**」 | 机智流给 75–92%，Freehand 给 `window − 33K`，两者互斥且都无法核对 | 不写阈值；写「接近窗口上限时触发自动摘要（Freehand 审计口径），具体触发条件未公开可核」 |
| 4.4 | 「dsh **34 个工具 / 6.5K 前缀 / 80% 自动摘要保留 16% 尾部**」 | 唯一来源是 Freehand Table 1，**dsh 版本未标**。本机是 `0.2.2-rc.5` | 只能写「外部审计（Freehand，版本未标）测得 34/6.5K/80%」，**不可与 04 席的本地数字并列成「dsh 事实」** |
| 4.5 | 「dsh 官方 **100+ 插件**、社区 **~300 插件**、内测 **769 人报名**」 | 公众号自陈转引掘金作者统计口径 → 二手转二手，且「插件」计数口径不明（是否含内置 bundle） | 不引用；如需生态规模，写「官方称内置插件数量可观（口径未核实）」 |
| 4.6 | 「dsh **缓存命中 99% / 100%**」 | 源头是 Discord 传闻 → NGA 用户转述 → 公众号再转述。**唯一有据的数字**是元宝实测的 22,515 与 18,632 cache-read token（单题） | 用元宝的 token 数，不用百分比传闻 |
| 4.7 | 「dsh 比同类**省 1/3 token**」 | 来源：NGA 单个用户、单任务、自述 6.9M vs 10.3M | 当轶事，不进对比表 |
| 4.8 | 「**换 harness 会显著改变结果**」（社区最流行的元结论） | **被最严谨的一手研究部分反驳**：`2610.04433` 认为 harness 换手翻转的任务比例≈同 harness 重跑，可界定的差异上限 2–5 分；只有特定 model×harness 配对有方向性（OpenCode −8/−9 到 +14）。**且该文 v1→v2 修订过结论与模型数（5→7 模型）** | 引用必须带版本；不要写「harness 决定上限」这类无法证伪的话 |
| 4.9 | 「dsh 有 `standard-offline` preset」 | Discussion #2578 中提问者用了这个名字，回复者指出 `0.1.6-alpha.2` **只有 cordis/minimal/ptc/standard** | 版本错配的典型样本；凡见到 preset 名先核版本 |
| 4.10 | 「Harness-Bench 显示 Claude Code 88 分 / OpenCode 8.8」 | 该类数字来自 **v2**；**v1 的 harness 集合完全不同**（6 个可配置 harness + Codex，无 Claude Code） | 引用必带 v1/v2 |
| 4.11 | 「dsh 抄 Claude Code mods / 官方承认借鉴」 | Perplexity 聚合页转述 Pandaily + HN，「官方否认」也只有该聚合页为据 | 不用；属争议性指控且无一手材料 |
| 4.12 | 「dsh 从 0.1 到 0.2 的接口**更换频率高**，明显是 AI 写的」 | V2EX 用户吐槽；同时「代码都 AI 写了」是同一句里的自嘲 | 可当「兼容性代价」定性引用，不可当事实断言 |

---

## 六、给 05 对比稿与 03/04 席的具体交接建议

1. **可用的外部「对照假设」**（不是证据，是待验证项）：
   - dsh 侧：工具数 34、static prefix ≈6.5K、8,192 字符输出剪裁、80% 阈值摘要 + 16% 尾部保留、重复工具提醒 `[3,5,8]`、loop 终止只看有无 tool-call。（来源：A2 Table 1 + Discussion #2578）
   - Claude Code 侧：prefix ≈8.5K、22 工具、自动摘要 + 输出清理、重复 `<system-reminder>` 注入。（来源：A2）
   - OpenCode 侧：prefix ≈5.2K、10 工具、overflow summary + recent-tail。（来源：A2）
   → 这些**恰好可以与本机 03/04 席的 `file:line` 结论做一次对撞**，对不上的地方就是「公开审计 vs 本地实现」的版本差，应写入 05 的「冲突与未决清单」。
2. **必须由本团队自己产出的部分**：三方「同一维度、同一粒度」的机制棋谱（尤其 loop 终止判据、结果回传编码、并行调用、错误回传三类）。公开材料在这三块几乎全空白——A1 只看结果与成本，A2 只看 prefix/工具数/压缩策略。
3. **不要做的事**：把 A2 的 Table 1 当成「dsh 现状」写进 05 对比表的 dsh 单元格。它是**别人在某未标版本上量的一次快照**。
4. **术语统一建议**：`static prefix` / `preamble` / `static prompt` 三个词在不同材料里指同一件事，建议 05 统一用 **static prefix（每步重复支付的固定前缀）**，并在首次出现处注明「A1 称 preamble，A2 称 static prefix」。
5. **未解决的口径问题**（留给 05 定夺，我不私自抹平）：
   - 「工具数」按「注册的 tool schema 数」还是「默认会话可见的工具数」？A2 说 dsh 34、04 席若按注册数得出的数字不同属正常，不构成矛盾。
   - 「压缩阈值」按「窗口百分比」还是「绝对 token 余量」？A2 的 dsh `80%` 与 Freehand 给 Claude Code 的 `window − 33K` 不是同一口径，不能横向比。

---

## 七、本文自身的局限（避免被下游当成完备）

- 微信公众号《拆解 dsh》两篇**全文未取到**（风控拦截），只凭搜索摘要，机制细节（尤其「Turn 可含零个 Step」「Inbox 的 next-turn / next-step 双队列」）**未经全文核对**。
- 知乎问题页**未直接抓取**，只有元宝文章的转引。
- 知乎/公众号/掘金之外的中文渠道（如即刻、少数派、B 站）**未系统检索**，不能断言无。
- `Aiken7881` 与 `innovation-ways` 两份材料**只有搜索摘要**，未抓全文。
- Freehand 论文的 **Appendix A（8 个 harness 的审计细节）未逐条通读**，只读了正文 Table 1 与 A1/A2/A3 三节；若需引用具体审计方法（如抓包方式、版本 pin），需回补附录。
- 本文不判断任何一方的「优劣」，只判断材料的**证据强度**。优劣判断属于 05，且必须以本地代码为准。

---

*取数日期：2026-12-11。所有标注【摘要】的条目，其内容仅来自搜索结果片段，未经全文核实；引用前必须回抓原文。*
