# harness-teardown · 四种 harness 机制对比与 dsh 改进方案

一次针对 **Claude Code / opencode / Codex / dsh** 的机制级拆解：先只读文献（不读实现源码）取证，再进源码对撞，最后落到 dsh 可排期的改进清单。

- **主交付物**：[`00-REPORT.md`](00-REPORT.md) —— 结论摘要 → 四方十维对比表 → 分节差异分析 → 按优先级排序的改进清单。
- **取数日期**：2026-12-11（Asia/Hong_Kong）。版本锚点：Claude Code `2.1.345`（无公开源码）、opencode `dev@f7c122cc`、Codex `rust-v0.177.1 / 68bee04`、dsh `0.2.2-rc.5`。

## 文件

| 文件 | 一句话 |
|---|---|
| [`00-REPORT.md`](00-REPORT.md) | **主报告**：四段式，含 9 条可排期方案与 8 条"不要做" |
| `00a-claude-highlights.md` | Claude 文献层：10 条亮点 + 5 条抄用候选 + 10 项未证实 |
| `00b-opencode-highlights.md` | opencode 文献层：10 条亮点 + 5 条候选（含 V1/V2 版本陷阱） |
| `00c-codex-highlights.md` | Codex 文献层：10 条亮点 + 8 个时间线锚点 + 12 条未证实 |
| `00d-landscape-and-public-dsh.md` | 横向材料三级核实 + dsh 公开资料检索（检索式原样记录） |
| `01-claude.md` | Claude 九轴（文档 + 单一二手逆向，标级） |
| `02-opencode.md` | opencode 九轴（源码 `路径:行 @f7c122cc`） |
| `02b-codex.md` | Codex 九轴（53 个 `.rs`，含五处「源码 vs 文献」冲突裁决） |
| `03-dsh-loop-prompt.md` | dsh loop / 提示词 / 压缩 / 记忆（含压缩阈值真式） |
| `04-dsh-tools-perms.md` | dsh 工具 / 协议 / 权限沙箱 / 子代理（517 处 `file:line`） |
| `05-comparison.md` | 四方十维表 + 16 条跨文件冲突裁决 + 分节差异 |
| `06-improvements.md` | 9 条方案全文（每条八项、共 72 个编号项）+ 已排除 20 条 |
| `07-verification.md` | 审计：链接真实性、`file:line` 抽查、标注纪律、可排期性 |
| `.raw/md/` | opencode 原始抓取件（20 个，供复核） |

## 三条最容易踩的坑（读报告前先知道）

1. **压缩阈值不是"80% 窗口"**。真式 `floor(min(W×0.8, W−reserved−65536))`；本机默认路由（1 000 000 / 384 000）算出来是 **55.0%**，同机另一条路由才是 80%。**任何跨 harness 的阈值对比必须钉住路由。**
2. **dsh 的 tool result 有三层"变小"**：spill 12 500 **token** → pruner 8 192 **Unicode code point** → compaction 80%/16%。单位不同，不能混着说。
3. **opencode 有大量机制在 flag 之后、默认值随渠道变**；且 V1 与 V2 的权限默认值相反（`external_directory`、`.env`、`doom_loop`）。引用前先确认版本。

## 复现

- dsh 侧：读本机安装目录 `node_modules/@deepseek-ai/dsh/`（各插件包自带 `src/*.ts` 与 `docs/`），路径约定见报告 §四 开头。
- opencode 侧：`git clone --filter=blob:none --sparse https://github.com/anomalyco/opencode`，`git sparse-checkout set packages/core packages/ai packages/codemode packages/schema specs/v2`。
- Codex 侧：`raw.githubusercontent.com` 直取（注意：本机 `web_fetch` 对该域返回 404，需用 `curl -sL`）。

## 边界

未跑任何一项改动；所有收益数字都是"待测基线"，唯一可离线复算的是压缩触发点 55.0%。审计已列明未覆盖项（Codex 只读 53 个文件、opencode 抽样 6/200 处、Claude 无源码）。
