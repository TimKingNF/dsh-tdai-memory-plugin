# opencode 机制亮点速览（文献调研，不读源码）

> 取数日期：2026-12-11（北京时间）。本阶段只做文献调研，未读 opencode 实现源码；一切机制描述来自官方文档/变更日志/README 与第三方剖析，并逐条标注一手/二手。
>
> 版本口径：抓取时最新 changelog 条目为 v2.5.1（2026-12-09）；文档站已全面切到 OpenCode v2（`https://opencode.ai/docs/`）。仓库已从 `sst/opencode` 迁到 `anomalyco/opencode`（README 徽章、`llms.txt`、文档页脚均指向 anomalyco；本文件的 README 抓自 `raw.githubusercontent.com/sst/opencode/dev/README.md`，内容已是新仓库的）。

## 结论摘要（10 行以内）

1. opencode v2 的护城河不在工具集，而在"上下文工程"：系统提示按固定顺序分层拼装，并按 epoch 冻结成稳定前缀，中途变化只作为增量 system message 注入，目的是把 provider 的 prompt cache 打满。
2. 压缩是三态设计（自研摘要 / 后台预写摘要 / provider 原生加密 checkpoint），保留窗口按 token 数可调（默认 15k），触发阈值按模型窗口百分比算。
3. 权限模型统一成一张有序 `(action, resource, effect)` 规则表，最后匹配胜出；`allow/ask/deny` 之上再叠一层只能收紧的 `policies`。
4. plan/build 的区别不是提示词，而是随 agent 附带的默认权限表（plan 禁编辑、只允许写计划目录）。
5. Code Mode（`execute`）把高基数工具塞进沙箱 JS 解释器，模型写脚本并行调用、只回传蒸馏结果，官方称这是让 MCP 不再吃 context 的关键。
6. 工具结果回传有硬上限 + 溢出落盘只回路径；子代理是"后台会话 + 事件回报"模型，父代理不需要同步等待。
7. 快照按每个 model step 抓 git 对象，`/undo` 能同时回滚会话与文件——这是多数 harness 没有的状态结合点。
8. Warming 用"别干活、回 OK"的廉价请求在 cache 过期前保温，纯为省 prefill。
9. Provider 适配做成一张 `compatibility` 能力/怪癖字段表（13 个字段），默认值由 models.dev 供、模型级覆盖。
10. 代价同样清晰：默认偏宽松（V2 外部目录不询问）、V2 明确不再跑 LSP、Todo 默认关闭；二手文章大量还在描述 V1，引用需小心。

---

## 一、亮点清单（10 条）

### H1 上下文是分层拼装的，顺序被写死

- **亮点表述**：系统提示不是一个文件，而是按固定序列组合：① agent（或 provider）system prompt → ② Code Mode 工具指南（启用时）→ ③ MCP server / references / skills 指南 → ④ 全局与各级项目 `AGENTS.md`，再是 `instructions` 配置项 → ⑤ 内置日期与环境上下文 → ⑥ 通过 API 传入的会话级 instruction 条目。这些来源是"叠加"不是"覆盖"：`agents.<id>.system` 只替换 ① 里的 provider 基座提示，其余层仍会追加。下级的 `AGENTS.md` 不是启动时全量扫描，而是 agent 读到某个目录时才按"由近及远"注入并去重。
- **链接**：[Instructions](https://opencode.ai/docs/instructions/)（Ordering / Discovery 两节）
- **一手/二手**：一手（官方文档）
- **代价**：层多＋顺序隐式，任一层变动都可能改到前缀、打掉 prompt cache；嵌套 `AGENTS.md` 被读入之后再改"不会被自动感知，需要新会话"（文档原话）让用户对"规则到底生效没"缺乏直觉；客户端能看见哪份 instruction 变了、看不见内容（文档称 instruction 值仍是特权数据）。

### H2 系统提示按 epoch 冻结，变化走增量 system 更新

- **亮点表述**：把"初始指令/环境/日期/工具目录"当作一份基线（epoch）渲染一次，之后每轮复用；只有当某个来源真的变化时才在会话中追加一条 system 更新，而不是重渲染整个系统提示。压缩之后"当前版本的 instruction 文件成为会话新基线"；revert/fork 从边界处的 instruction state 起步，因此回滚也能保住前缀缓存。两类 provider 差异被显式建模：`supportsSystemUpdates` 决定中途 system 消息是"真 system message"还是"包进下一条 user turn"；`supportsEffortUpdates` 让推理档位变化以 per-message 更新下发以保缓存。
- **链接**：[Instructions # Updates](https://opencode.ai/docs/instructions/)、[Models # Compatibility](https://opencode.ai/docs/models/)、changelog [#69000 "Start forks and reverts from the instruction state at their boundary, so a revert keeps its prompt cache"](https://opencode.ai/changelog)
- **一手/二手**：机制主干一手；"SHA-256 内容寻址的 instruction blob / instruction_state 表 / ContextEpoch 状态机"等实现细节来自二手代码审计与社区 PR（[SwarmOS 审计](https://github.com/Heretek-AI/SwarmOS/blob/HEAD/docs/references/Opencode%20V2%20Architecture%20Prompt%20And%20Roadmap.markdown)、[PR #48777](https://github.com/anomalyco/opencode/pull/48777)、[PR #51055](https://github.com/anomalyco/opencode/pull/51055)）
- **代价**：要维护 instruction 状态机＋内容寻址存储＋"何时算变化"的判定，复杂度明显高于"每轮重拼"；两个社区 PR 描述的正是踩坑现场——系统提示里塞了日期、session ID、按轮重读的 AGENTS.md，任一处漂移就让 1M 上下文会话从头 re-prefill（PR 描述称约 45 万 token / 约 4 分钟且 UI 无提示）。也就是说：没做好冻结，反而比不冻结更贵。

### H3 压缩有三条路，且可配置"保留多少最近上下文"

- **亮点表述**：默认自动压缩，触发点是模型窗口减去 `buffer`（默认 `15%`，最少 16k；也接受 `"20%"` 这类百分比或绝对 token 数）。压缩后保留最近 `keep.tokens`（默认 15000）原文，其余换成结构化摘要（Objective / Next Move，覆盖需求、决策、已完成/进行中、阻塞、相关文件）。摘要请求把整段对话一起发过去，目的是复用正常请求的 prompt cache；后续压缩在既有摘要上增量更新。另有两条支路：`background: true`（默认）在阈值前就提前写摘要、到点直接换入；`settings.compaction.type: "native"` 把压缩交给 provider（OpenAI Responses 返回不透明加密 checkpoint，换来跨轮极省，但换模型即失效）。被 provider 判"太长"时压缩并把请求重试一次，第二次再失败才报错。
- **链接**：[Compaction](https://opencode.ai/docs/compaction/)
- **一手/二手**：一手（官方文档，含默认值表与限制表）
- **代价**：压缩必然有损，文档自己写明"压缩需要有一段旧对话可换，如果请求本身主要是固定指令＋工具 schema，压缩救不了"（举例 128k 窗口里 120k 是固定内容）；后台摘要即使用不上也照付 token、未用到的摘要随重启丢失；native checkpoint 只能同 provider 同模型用，且 provider 拒绝时只会"用更小的请求重试"，不会回退到摘要。

### H4 权限是一张有序规则表，最后匹配胜出

- **亮点表述**：每条规则就是 `{action, resource, effect}`，`effect ∈ {allow, ask, deny}`，无匹配默认 `ask`。`resource` 用整值通配（`*` 跨 `/`、`?` 单字符），命令类规则 `git status *` 同时覆盖无参形式。加载顺序决定优先级：低优先级配置先加载 → 全局规则 → agent 规则追加在后，因此"具体例外写在宽规则之后"。一次操作检查多个资源时：任一 `deny` 即 deny，否则任一 `ask` 即 ask。`ask` 的应答有三档：`once` / `always`（把工具提议的模式存成项目级 allow 规则，shell 提议命令前缀、webfetch 提议站点）/ `reject`（拒掉本会话所有待决请求）。上面还叠一层 `policies`：二元、只收紧、永不弹窗，且 Console 托管的企业策略能压过仓库配置。
- **链接**：[Permissions](https://opencode.ai/docs/permissions/)、[Policies](https://opencode.ai/docs/policies/)
- **一手/二手**：一手（官方文档）
- **代价**：概念少但语义反直觉——"最后一条胜出、没有 specificity 规则"要求用户从宽到窄手写；`ask` 的"保存模式"由工具自己提议，容易存出过宽的 allow；shell 只能靠内置 scanner 尽力解析（明确不处理 `eval` 这类动态求值，遇到就无法安全分析：有 deny 规则时整条命令直接失败，否则整条命令作为单一资源审批，且这种审批不会被存成模式）。

### H5 随 agent 附带默认权限表，plan/build 的差别落在策略上

- **亮点表述**：所有 agent 共享一份基座策略（全 allow；`*.env` / `*.env.*` 读需 ask；`*.env.example` allow），随后各内置 agent 追加：`plan` 询问类放行、禁编辑但允许写 `~/.opencode/plan` 下的文件；`general` 禁 `question`、禁再开子代理；`explore` 除 shell/read/glob/grep/webfetch/websearch/external_directory 外全禁；`title` / `summary` 全禁；`compaction` 保持基座。自定义子代理用的是"它自己的权限"，不是父权限的子集。
- **链接**：[Permissions # Defaults](https://opencode.ai/docs/permissions/)、[Agents # Built-ins](https://opencode.ai/docs/agents/)
- **一手/二手**：一手（官方文档）
- **代价**：默认是"宽松起步"——V2 里 `external_directory` 默认允许（V1 会询问），文档在迁移页专门用 warning 提示这一点；agent 权限不继承父级意味着安全边界要靠每个 agent 配置自己写对；`title`/`summary` 全禁这类策略埋在文档表格里，不配置就看不见。

### H6 Code Mode：把工具收进沙箱 JS，模型写脚本而不是连发 tool call

- **亮点表述**：`execute` 在受限 JS 运行时里跑脚本，catalog 里是 `tools.opencode.*`、`tools.browser.*` 与 MCP 工具；贴合场景是"多个互不依赖的调用并行"和"处理结果而不把中间值塞进上下文"（文档示例就是并行读 `package.json` + `README.md` 后只返回要点）。运行时没有直接文件系统访问、没有 import、没有 timer，只有 `fetch`；嵌套工具仍各自走权限。`deny execute` 会移除 Code Mode，并把原本藏在其后的工具全部展开成直接工具、每个请求都要带完整定义。据媒体报道转述，Anomaly 在 v2 发布博客里把它定位为解决 MCP context 膨胀的默认方案（"加一千个也只增加极少上下文"）。
- **链接**：[Tools # Execute](https://opencode.ai/docs/tools/)、[The New Stack 对 Anomaly v2 博客的转述](https://thenewstack.io/opencode-2-shared-service/)
- **一手/二手**：机制一手（文档）；"默认对所有 MCP server 开启""加一千个 MCP"是二手（媒体报道引官方博客，官方博客原文链接现已 404，见第四节）
- **代价**：可观测性变差——changelog 里专门修"Code Mode 子调用的中断要与顶层错误分开记录"这类问题；沙箱语言受限，复杂逻辑要绕；`execute` 一旦 deny，context 成本立刻反向爆炸（所有工具定义回到每个请求）；官方还因为 `execute` 描述过长做过一次压缩（changelog：缩短到 2048 字符以内）。

### H7 工具结果回传有硬上限，溢出只回路径

- **亮点表述**：`read` 单页上限 2000 行 / 50 KiB，单行超 2000 字符会被截断，且文本读取带行号；`glob` 默认 100 条 / 30s 超时；`grep` 默认 100 匹配行 / 30s；shell 前台默认 2 分钟超时，大输出会被缩短而完整输出留在 managed file 里，只把路径给模型；后台 shell 无超时并在结束时通知会话。二手剖析称实现是"超出 2000 行 / 50KB 时头尾各留一段、其余落到 `tool-output/`（7 天保留）"。
- **链接**：[Tools # Read/Glob/Grep/Shell](https://opencode.ai/docs/tools/)
- **一手/二手**：上限值与行为一手（文档）；溢出目录名与保留期二手（[MartianLee 剖析，针对 v1.17.11](https://martianlee.github.io/2026/06/29/opencode-architecture/)）
- **代价**：模型只能看到被截断的视图，需要多一次读取或改写策略；溢出文件里是全量内容，属敏感本地数据（与快照同类风险）；上限写死在工具里，遇到"必须看全量"的场景要绕。

### H8 子代理是后台会话 + 事件回报，不是同步函数调用

- **亮点表述**：`subagent` 工具输入 agent ID、短 `description`、完整 `prompt`；调用**立即返回** `sessionID`，子代理 idle 时父会话收到一条 `<subagent>` 消息，之后每轮再报一次，父代理因此可以不阻塞地继续干活或结束回合。拿 `sessionID` 可以继续同一个子会话；对正在跑的子代理追加会并入当前 run。只有 `mode=subagent` 的 agent 能被这样调起，嵌套深度默认 1（`experimental.subagent_depth` 可调）；`description` 会展示给"挑代理"的模型看，所以文档要求给子代理写清楚用途。
- **链接**：[Tools # Subagent](https://opencode.ai/docs/tools/)、[Agents # Modes](https://opencode.ai/docs/agents/)、[Config # Experimental](https://opencode.ai/docs/config/)
- **一手/二手**：一手（官方文档）
- **代价**：父代理失去"同步等结果"的简单心智模型，要处理乱序/多轮回报；深度默认 1 压制递归分解；后台任务与位置生命周期耦合（changelog 记录过子代理被回收的 bug，后来把 `SubagentJob` 提到全局层，此处细节二手）。

### H9 快照按 model step 抓，`/undo` 同时回滚会话与文件

- **亮点表述**：每个 model step 在调用前尝试抓一次文件快照、在步骤成功/失败后再抓一次，助手消息记录这两次之间变了哪些路径；`/undo` 暂存回滚（恢复文件 + 把被撤的 prompt 放回输入框），提交才生效，`/redo` 取消暂存。快照存在数据目录下独立的内部 git object 数据库里，不建 commit、不动分支和索引；范围限于会话活动目录、tracked 文件与 ≤2 MiB 的非 ignored untracked 文件，ignored 文件与目录外文件不抓。
- **链接**：[Snapshots](https://opencode.ai/docs/snapshots/)
- **一手/二手**：一手（官方文档）
- **代价**：依赖 git 仓库（不在仓库里只能回滚对话）；shell 的副作用（服务、进程、数据库、git 状态、ignored 输出）都回滚不了；恢复会覆盖当前内容，暂存期间外部编辑也可能被吃掉；快照对象含完整文件内容，文档明确要求把数据目录当敏感数据处理；"提交回滚"只是从视图里移除消息，不是安全擦除。

### H10 Provider 适配是字段矩阵，不是 if-else；缓存断点自动放

- **亮点表述**：`compatibility` 把线上怪癖做成 13 个字段，逐模型/逐 provider 覆盖：`reasoningField`、`requireReasoning`、`maxTokensField`、`requireFinishReason`、`requireAssistantAfterTool`、`supportsPromptCacheKey`、`streamUsage`、`cacheFormat`（`anthropic` / `alibaba`）、`requireSignature`、`supportsThinkingBlockBinding`、`supportsEffortUpdates`、`supportsSystemUpdates`、`mediaInput`；默认值先取 models.dev 对该 API 的发布值，再用模型配置逐字段覆盖，未设的落到 provider 包内置默认或探测。prompt cache 断点对已知需要的路由自动放置（Anthropic 风格：最后一个 tool 定义、system prompt、最新消息各打 `cache_control: ephemeral`），`settings.cache.ttl` 可按 provider/模型指定生命周期，并作为 Warming 的计时依据。
- **链接**：[Models # Prompt caching / Compatibility](https://opencode.ai/docs/models/)
- **一手/二手**：一手（官方文档）
- **代价**：矩阵会持续膨胀（文档里每个字段都带一长串"默认值按模型 ID 前缀/网关/供应商猜"的规则）；猜错是静默降质（例如 thinking 签名被丢、reasoning 被当成 content）；用户要理解 `cacheFormat` 才能让 LiteLLM 代理后的 Claude 命中缓存。

---

## 二、值得 dsh 抄的候选（5 条）

> 说明：本节只给"机制 + 理由 + 最小落地步 + 验收信号"。dsh 侧具体落点（哪个插件、哪个 section）本阶段未读 dsh 实现，属**待与 02-opencode.md 对齐的假设**，不当作结论。

### C1 上下文分层表 + 前缀冻结（对应 H1+H2）

- **抄什么**：先定一份"系统提示按什么顺序拼装"的显式清单（每层一个可独立寻址的 section），再引入 epoch：一轮会话内只渲染一次基线，变化以独立 system 更新注入。
- **理由**：这是 opencode v2 最被反复指认为"高缓存命中率来源"的机制——官方文档写了基线/增量语义，社区 PR 记录了不冻结的代价（[#48777](https://github.com/anomalyco/opencode/pull/48777)、[#51055](https://github.com/anomalyco/opencode/pull/51055)），还出现了拿它当卖点的第三方复刻（[opencode-consistent](https://socket.dev/npm/package/opencode-consistent)、[pi-oc-prompt-cache](https://socket.dev/npm/package/@touchtechclub/pi-oc-prompt-cache)）；对 dsh 直接等于省钱和降首字延迟。分层表本身还解决了"提示词改动无法归因"的问题。
- **最小落地步**：① 把现有提示词按"身份/工具指南/项目规则/日期环境/会话增量"五层列成顺序表并写进文档；② 加一个"基线快照 + 变更检测"层，变更时只发增量，且在事件流里记一条 update。
- **验收信号**：同一会话里改 `AGENTS.md`，请求前缀字节不变、只多一条 update 消息；连续两轮请求的 cache 命中率可观测且不低于基线。
- **风险**：没有变更检测就冻结，会得到"改了规则不生效"的更差体验——opencode 文档明确写了这个坑（要新会话）。

### C2 压缩参数化：保留窗口 + 触发缓冲 + 结构化摘要 + 后台预写（对应 H3）

- **抄什么**：`keep.tokens`（保多少原文）+ `buffer`（按窗口百分比提前触发）+ 结构化摘要模板（Objective / Next Move / Blockers / 相关文件）+ 可选"提前写摘要、到点换入"。
- **理由**：dsh 这类长会话 harness 的压缩一旦只有"截断"或"一次性总结"，就会在"细节丢失"和"成本"之间二选一；opencode 把两者拆成两个旋钮，并且把"太长被拒"变成"压缩后重试一次"的确定性行为。
- **最小落地步**：先做"保留最近 N token + 结构化摘要"两段式；`buffer` 用百分比默认 15%；再评估后台预写（它需要复用 prompt cache 才划算）。
- **验收信号**：压缩后仍能答出最近 N token 内的具体文件/命令；provider 报 too-long 时自动压缩重试成功一次，第二次失败才报错。
- **风险**：后台预写会在"会话提前结束"时白付 token；provider 原生压缩（加密 checkpoint）不要跨模型复用。

### C3 权限统一成 (action, resource, effect) 有序表 + 只有收紧权的 policies（对应 H4+H5）

- **抄什么**：一张有序规则表、最后匹配胜出、三态 effect；`ask` 提供"允许并保存模式"；上层加一层二元 deny-only 的 policy 供组织级托管；随 agent 附带默认策略表而不是靠提示词约束。
- **理由**：dsh 的工具面在扩张（shell、文件、MCP、子代理、workflow），如果每个工具自带一套开关，审计和兜底都会失控；opencode 的词汇表让"任何工具的权限"都能用同一句话表达，并且企业策略能压过仓库配置（这对多租户/团队场景是硬需求）。
- **最小落地步**：先统一 action 命名与 resource 归一化（路径规范化是重点），再实现"最后匹配胜出"求值器，最后接 policies。
- **验收信号**：一条 deny 能同时压住用户配置与"always allow"；同一资源的多资源操作按 deny > ask > allow 聚合。
- **风险**："最后匹配胜出、无 specificity"对用户不友好，需要文档＋示例；shell 的 resource 抽取是 best-effort，别承诺"能识别所有危险命令"。

### C4 工具结果硬上限 + 溢出落盘只回路径（对应 H7）

- **抄什么**：每个回传型工具设"行数/字节"硬上限，超限头尾保留、全量写 managed 文件并把路径返回；给溢出文件定 TTL 与清理策略。
- **理由**：这是性价比最高的上下文保护措施，实现成本低、收益立刻可见；opencode 把它做进了工具层而不是提示词层，因此对模型"不自觉"也有效。
- **最小落地步**：先给 read/grep/shell 三个高频工具上限 + 溢出文件；再补 TTL 清理与"敏感数据"提示。
- **验收信号**：一次 `grep` 命中万行不会撑爆上下文；模型能按返回路径二次读取到全量。
- **风险**：溢出文件是全量内容，属本地敏感数据；上限过紧会让模型多跑一轮。

### C5 子代理改成"后台会话 + idle 回报 + 可续聊"（对应 H8）

- **抄什么**：`subagent` 立即返回会话 ID；子代理 idle 与每轮结束时向父会话投递消息；父代理可用同一 ID 续聊；嵌套深度默认 1。
- **理由**：同步等待让父代理在长任务上完全停摆，也让"并行开三个子代理"退化成一个；事件回报模型把等待成本转移到调度层，父代理可以继续做别的。dsh 已有 subagent 概念，改造面是"回报语义"而不是新造工具。
- **最小落地步**：返回值改为会话 ID + 状态；加 idle 回报消息类型；限制嵌套深度。
- **验收信号**：父代理在子代理运行期间仍能推进其它工具调用，且最终能引用子代理结论；同一子会话可追加指令而不重开。
- **风险**：乱序回报需要父代理有"合并多份报告"的策略；子代理生命周期与父会话解绑后，回收/孤儿问题要一起设计（opencode 就踩过子代理被回收的坑）。

---

## 三、与 Claude Code 的对比测评：一致处与冲突处

> 只做交叉验证，不替代源码结论。

- **多家一致（可采信）**：模型自由度是核心差异（opencode 75+ provider + 本地模型 vs Claude Code 仅 Claude）；两者都读 Markdown 规则文件、都支持 MCP 与 `SKILL.md`；opencode 会回退读 `CLAUDE.md` 与 `~/.claude/skills`，迁移成本低。来源：[cubic 对比（2026-10-13 文档口径）](https://www.cubic.dev/blog/opencode-vs-claude-code)、[Morph 对比](https://www.morphllm.com/comparisons/opencode-vs-claude-code)、[NeuralTrust 对比](https://neuraltrust.ai/blog/opencode-vs-claude-code-benchmark)。
- **冲突 1（重要）**：cubic 在 2026-10-13 仍写"opencode 默认会询问工作目录外路径、拒绝读 `.env`、同一工具调用重复三次触发询问"。这与 V1 一致，但 V2 官方文档明确：`external_directory` 默认允许（迁移页用 warning 提示 V1 用户补规则）、`.env` 是 **ask** 而非 deny、`doom_loop` 已不是 V2 的权限 action。→ **V2 发布后二手文章仍在描述 V1**，凡涉及权限默认值一律以官方文档为准。
- **冲突 2**：运行时到底是 Bun 还是 Node。二手剖析（[MartianLee，2026-06-29，v1.17.11](https://martianlee.github.io/2026/06/29/opencode-architecture/)）记 Bun 1.3；中文媒体转述官方 v2 博客称"从 Bun 迁到 Node、桌面端从 Tauri 迁到 Electron"（[InfoQ](https://www.infoq.cn/article/IK5AWDwovCu5lx3e3mhc)、[36kr](https://36kr.com/p/3903808799196809)）；另一份 v2.0.26 审计仍写 Bun 1.4.2。→ 未闭合，见第四节。
- **未闭合**：质量/性能类对比没有硬证据。Bug Bench 明确把 opencode 标为 "Not ranked yet"（截至该文 2026-10-05 那一周，opencode 仅占其审阅 AI 代码的 0.7%）；NeuralTrust 用的是 leaderboard 条目而非自测。**不要**把这些当成"opencode 更强/更弱"的证据。

---

## 四、未能证实清单（含推翻条件）

| # | 未闭合的说法 | 来源与性质 | 为什么没闭合 | 推翻条件 |
|---|---|---|---|---|
| 1 | 官方 v2 发布博客原文（"a major overhaul"） | 只能读到 thenewstack/InfoQ 的转述；`https://opencode.ai/blog` 与 `/blog/*` 在 2026-12-11 均为 404 | 一手原文不可得 | 找到可用的一手链接或存档（Wayback）即补 |
| 2 | "Code Mode 默认对所有 MCP server 开启" | 二手（[The New Stack 引官方博客](https://thenewstack.io/opencode-2-shared-service/)） | 官方 docs 只写 `codemode: false` 可关闭、以及"默认经由 execute 访问"，未直说"默认开启" | 官方 docs/博客出现明确默认值表述 |
| 3 | V2 是否仍保留 doom-loop guard（连续三次相同工具调用强制询问） | 二手旧文（cubic 2026-10；MartianLee 针对 v1） | V2 文档把 `doom_loop` 列为"不是当前 V2 Core 权限 action"，但没说该检测是否仍存在 | V2 文档或 changelog 提到该检测；或源码级核对 |
| 4 | "V2 提示词层碎片化、基座提示仅 19 行、模型插件互相矛盾、压缩请求误继承编码 agent 提示" | 二手代码审计（[SwarmOS，v2.0.26 快照](https://github.com/Heretek-AI/SwarmOS/blob/HEAD/docs/references/Opencode%20V2%20Architecture%20Prompt%20And%20Roadmap.markdown)） | 本阶段不读源码，无法验证；作者立场鲜明（意在推销其重写方案） | 源码核对 `session/runner/prompt/system.txt` 与 `plugin/system-prompt/*` |
| 5 | 运行时 Bun vs Node | 二手三方互相矛盾（见第三节冲突 2） | 无一手声明 | 官方 v2 博客原文或仓库 `package.json`/CI 配置 |
| 6 | 会话持久化细节（SQLite 表 `session_inbox`/`instruction_blob`/`event_sequence`、事件溯源投影、crash-recovery claim） | 二手代码审计（SwarmOS）＋二手中文深读（[agent-interview](https://github.com/cdavid817/agent-interview/blob/7ae89c096cabb2779b698e47c387e6d10860c3f2/docs/reference/deep-dive/opencode-%E6%8A%80%E6%9C%AF%E5%86%85%E5%B9%95.md)） | 官方 docs 只到"会话可 fork/move、事件流订阅"这一层 | 源码或官方 API 文档确认表结构 |
| 7 | 工具输出溢出目录 `tool-output/` 与 7 天保留 | 二手（MartianLee，v1.17.11） | V2 文档只说"完整输出留在 managed file"未给目录名/TTL | 官方文档补充或源码核对 |
| 8 | LSP 能力现状 | 官方文档明确 V2 **不再**运行 language server / 不产 LSP 诊断（[Migrate from V1](https://opencode.ai/docs/migrate-v1/)），但产品首页与多家二手对比仍在宣传 LSP 支持 | 一手与二手冲突，且 V1 的实际 LSP 行为未验证 | 官方文档更新或 V1 版本实测 |
| 9 | 规模类数字（21.4 万 star、750 万/月开发者、1600 万月活等） | 二手（媒体转述、对比站） | 未取 GitHub API / 官方 press 页核对 | 官方 `press.md` 或 GitHub API |
| 10 | GitHub Releases 原始 release notes | 未抓到（`github.com/.../releases.atom` 经本环境 web fetch 返回 404；`opencode.ai/changelog/v2.0.0.md` 也 404） | 工具限制，非来源缺失 | 用官方 changelog 站（已用）或换环境抓 GitHub |

---

## 五、来源与取数口径

| 来源 | 类型 | 取数 | 备注 |
|---|---|---|---|
| [opencode.ai/docs](https://opencode.ai/docs/)（含 instructions / compaction / permissions / policies / tools / agents / models / snapshots / warming / skills / config / migrate-v1） | 一手官方文档 | 2026-12-11 | 文档页可用 `…/<page>.md` 直取 Markdown |
| [opencode.ai/changelog](https://opencode.ai/changelog)（最新 v2.5.1，2026-12-09） | 一手官方 release notes | 2026-12-11 | 引用具体条目时给了 PR 号 |
| [sst/opencode README（dev）](https://raw.githubusercontent.com/sst/opencode/dev/README.md) | 一手仓库 README | 2026-12-11 | 内容已指向 `anomalyco/opencode` |
| [opencode.ai/llms.txt](https://opencode.ai/llms.txt) | 一手 | 2026-12-11 | 站点自述"opencode.ai 是唯一事实来源" |
| [The New Stack：OpenCode 2.0](https://thenewstack.io/opencode-2-shared-service/) | 二手报道（引官方博客原话） | 2026-12-11 | 官方博客原文 404 |
| [InfoQ 中文](https://www.infoq.cn/article/IK5AWDwovCu5lx3e3mhc) / [36kr](https://36kr.com/p/3903808799196809) | 二手（转述官方博客） | 2026-12-11 | Bun→Node、Tauri→Electron 说法出自这里 |
| [MartianLee 架构剖析](https://martianlee.github.io/2026/06/29/opencode-architecture/) | 二手代码剖析 | 2026-12-11 | 对象 v1.17.11 / commit `beaaa17`；V2 细节已过时 |
| [agent-interview：opencode 技术内幕](https://github.com/cdavid817/agent-interview/blob/7ae89c096cabb2779b698e47c387e6d10860c3f2/docs/reference/deep-dive/opencode-%E6%8A%80%E6%9C%AF%E5%86%85%E5%B9%95.md) / [awesome-agent-tutorial 附录26](https://github.com/cdavid817/awesome-agent-tutorial/blob/39f44ec61ee2424b1757958b03925bcded8738d8/%E9%99%84%E5%BD%95/%E9%99%84%E5%BD%9526-OpenCode%E6%BA%90%E7%A0%81%E5%85%A8%E6%99%AF%E6%8A%80%E6%9C%AF%E8%A7%A3%E6%9E%90.md) | 二手（中文深读，含源码索引） | 2026-12-11 | 用于交叉验证，不作结论依据 |
| [SwarmOS：OpenCode V2 架构审计](https://github.com/Heretek-AI/SwarmOS/blob/HEAD/docs/references/Opencode%20V2%20Architecture%20Prompt%20And%20Roadmap.markdown) | 二手（代码级审计，立场鲜明） | 2026-12-11 | 只采其"机制描述"，其对提示词质量的评价列为未证实 |
| [cubic](https://www.cubic.dev/blog/opencode-vs-claude-code) / [Morph](https://www.morphllm.com/comparisons/opencode-vs-claude-code) / [NeuralTrust](https://neuraltrust.ai/blog/opencode-vs-claude-code-benchmark) | 二手对比测评 | 2026-12-11 | 权限默认值部分已确认过时（见第三节） |
| [PR #48777](https://github.com/anomalyco/opencode/pull/48777)、[PR #51055](https://github.com/anomalyco/opencode/pull/51055) | 二手（社区贡献者描述，未读完整 diff） | 2026-12-11 | 只用于说明"前缀漂移的真实代价"，不作机制定论 |
| [opencode-consistent](https://socket.dev/npm/package/opencode-consistent)、[pi-oc-prompt-cache](https://socket.dev/npm/package/@touchtechclub/pi-oc-prompt-cache) | 二手（第三方复刻包的自我说明） | 2026-12-11 | 只作为"该机制被外部认领"的旁证，包本身未审计 |

**给下游（02-opencode.md）的交接提示**：本文件的 H2（epoch/前缀冻结）、H3（压缩三态）、H4/H5（权限表与 agent 默认策略）、H7（结果上限）、H8（子代理回报）都需要源码级核对后再写"机制 + 代价"；本文件已标明哪些细节只到二手。凡与 V1/V2 相关的断言，务必先确认是哪个版本。
