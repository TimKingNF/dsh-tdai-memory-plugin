# opencode 九轴机制拆解（源码为主）

> **基线**：`dev@f7c122cc`（2026-12-11 HEAD，提交说明 `revert(codemode): revert real globalThis (#70002)`），`packages/core/package.json` 版本 `@opencode/core 2.5.1`；抓取日期 **2026-12-11**。
> **取数方式**：`git clone --depth 1 --filter=blob:none --sparse https://github.com/anomalyco/opencode.git`，再 `sparse-checkout set packages/core packages/ai packages/codemode packages/schema`，并 `sparse-checkout add specs`（`specs/v2` 已取）。下文所有 `路径:行` 都相对仓库根，commit 即 `f7c122cc`。
> **纪律**：机制结论只取源码与 `specs/v2`；官方文档用于对照，二手剖析只做交叉验证，冲突处并列并以源码为准（见第四节）。`packages/core/src/v1/` 只有 V1 的**配置迁移**代码，不含 V1 运行时，因此 V1 行为凡未落到这棵树的都标为「V1 运行时不在本树」。

---

## 〇、V1 默认 vs V2 默认（这一列写错，05 的对比表整列都废）

| 项 | V1 | V2 | 源码 / spec 定位 |
|---|---|---|---|
| `external_directory`（工作目录外路径） | 会询问 | **默认允许**（不是专门规则，而是被 `{action:"*",resource:"*",effect:"allow"}` 兜住） | V2 基座：`packages/schema/src/agent.ts:55-60`（`* * allow` + `.env` ask + `.env.example` allow，**没有** `external_directory` 规则）；`explore` 反而显式写了一条 `packages/core/src/plugin/agent.ts:99`。V1 行为：`docs/migrate-v1`（V1 运行时不在本树，未核对源码） |
| `.env` 读取 | 拒绝（deny） | **询问（ask）** | V2：`packages/schema/src/agent.ts:57-58`；`explore` 同规则 `plugin/agent.ts:95-97`。V1 的 deny 只见于二手对比文（cubic，2026-10），本树无从核对 |
| `doom_loop`（连续相同调用） | 是 V1 的权限 action，可与 ask/allow/deny 配 | **V2 没有这个 action，也没有以 `doom_loop` 命名的实现**（等价检测未逐一排查） | V2 全树 grep `doom_loop` 只命中 V1 配置迁移：`packages/core/src/v1/config/permission.ts:27,38`（V1 schema 允许 `doom_loop` 作为 action-only 键）；`packages/**` 无其他实现 |
| LSP | V1 有语言服务器与诊断工具（V1 文档 `services/site/src/docs/v1/content/lsp.mdx`） | **配置能解析、UI 能编辑、事件 schema 在，但没有运行时** | 提交树里 LSP 相关文件仅：`packages/schema/src/config/lsp.ts`、`packages/schema/src/lsp-event.ts`、`packages/app/src/settings/workspaces/project-lsp.ts(.test.ts)`、`packages/core/test/fixture/v1-config/lsp.ts`、V1 文档；core 三处 TODO 写「**after LSP runtime exists**」：`packages/core/src/file-mutation.ts:191`、`packages/core/src/tool/plugin/edit.ts:274`、`packages/core/src/tool/plugin/write.ts:31`；配置仍被归一化：`packages/core/src/config/normalize.ts:221,541` |
| compaction 默认 | `preserve_recent_tokens` / `reserved` / `tail_turns` / `prune` | `{auto:true, keep:15_000, background:true}` + `buffer`（默认 15%、最少 16k） | V2 默认值：`packages/core/src/session/compaction.ts:275`；`Settings` 类型与注释：`compaction.ts:41-49`；预留量：`compaction.ts:126,132`；阈值算法：`compaction.ts:1229-1237`。V1 字段映射见 `docs/migrate-v1`（V1 运行时不在本树）

> 读法提示：V2 的「默认允许」来源是**一条兜底 allow**，不是「外部目录被单独放行」。所以任何写 `{action:"*",resource:"*",effect:"deny"}` 的 agent（如 `explore` 的第一条 `plugin/agent.ts:88`）会顺手把外部目录也关掉，再靠后面的规则逐条放回。这点在写 05 对比表时比「默认允许」四个字重要。

---

## 一、系统提示词与上下文构建

**机制。**

1. **基座提示词只有 16 行**：`packages/core/src/session/runner/prompt/system.txt:1-16`。它自己声明了两条元规则：`<system-update>` 块是 harness 指令、不是用户内容（`:5`）；后台结果以 user 角色里的 `<background-result>` 出现、不是用户说话（`:6`）。并行指引直接写在基座里（`:7`），工具指南插在 `${OPENCODE_TOOL_GUIDANCE}`（`:8`）。
2. **工具指南按「已启用的工具集」动态拼**：`packages/core/src/session/system-prompt.ts:19-38` 只处理 `shell`/`write`/`edit` 三种（`:21-36`），另有两条并行文案常量：`PARALLEL_TOOLS_LINE`（`:5-6`）与 Code Mode 版 `CODEMODE_PARALLEL_LINE`（`:8-13`，要求一个脚本里 `Promise.allSettled` 批量做、别一次调用只干一件事）。
3. **请求里的 system 恰好两段**：`packages/core/src/session/model-request.ts:115-145` 的 `baseTranscript` 生成 `system = [ ①agent.system ?? base+tools指南, ② Instructions.join(initial) ]`（`:126-136`）。也就是说官方文档说的"六层"，在请求里是「基座 1 段 + 指令基线 1 段」，六层是第 ② 段内部的渲染顺序。
4. **指令源的顺序由「跨会话共享度」决定，不是按语义重要性**：`packages/core/src/session/context.ts:238-264`，注释写得很直白（`:241-243`）——"从最共享到最不共享排序，让基线成为可复用的 prompt-cache 前缀：用户级目录与指南 → 项目指令 → 日期与环境（按天/按目录变化）"。实际顺序（`:244-261`）：
   `codemode` → `codemode-agents` → `mcp` → `references` → `skills` → `machines` → `discovery`(AGENTS.md 等) → `builtins`(日期+环境) → `cwd` → `secrets` → `entries`(API 注入) → **`agent`（最后，注释 `:259-260`：切 agent 就会变，放最后让前面的源保持缓存）**。
   spec 侧同一句：`specs/v2/session.md:92`「runner 显式组合 built-ins、ambient discovery、selected-agent skill guidance、references、MCP guidance、API instruction entries。**There is no instruction registry**」。
5. **每个源是一个内容寻址的 typed source**：`packages/core/src/instructions/index.ts:89-124`（`make` 把 typed definition 收成一个 Source），`:136-161`（并发读全部源 + `diff` 出 `{delta, blobs}`），`:205-207`（`sha256(canonicalJson(value))`），`:169-203`（`renderInitial` / `renderUpdate`，后者按"新增/变更/删除"渲染增量文本）。
6. **指令文件变更以 unified diff 下发**：`packages/core/src/instruction-discovery.ts:136-155`，`createPatch(..., {context: 3})`（`:147`），文案「The instructions from <path> changed. Here's the diff:」（`:149`）；diff 比整体重述更大时退回全文（`:154`）。顺序是全局文件在前、项目文件由近到远（`:30-31`），`CLAUDE.md` 在缺 `AGENTS.md` 时兜底（`:43-44`，由 `Options.claude` 控制）。
7. **epoch 与增量更新是持久状态机**：`packages/core/src/session/instruction-state.ts`
   - `observe`：没有存过状态就是 initial（`:21-36`）；
   - `commit`：首轮事件带 `metadata.instructions.initial`，之后每轮把渲染好的增量文本**冻结进事件**（`:38-61`，注释 `:45-46` 说明为何要冻结：重渲染需要 Location 作用域的源）；
   - 状态行：`epoch_start / through_seq / initial_values / current_values`（`:107-126`，表定义 `packages/core/src/session/sql.ts:177-186`）；
   - `rewind`：revert 之后保留基线、只回卷增量（`:150-170`，注释 `:146-148` 明确"keeping the baseline and so the prompt cache"）；
   - `advanceEpoch`：压缩结束时把 epoch 起点推到压缩序列、把 current 变 initial（`:128-143`；spec `specs/v2/session.md:96`：`session.compaction.ended` 移动 epoch，**不重读源、不写指令事件**）；
   - 每次请求渲染基线：`:211-221`。
   - 历史上的指令更新是普通 system 消息 + `metadata.notice='instructions'`，且 epoch 之前的会被过滤掉（`packages/core/src/session/history.ts:285-291`）。
8. **provider 侧怎么落地这条特权通道**：`packages/ai/src/protocols/shared.ts:266-296` 定义了 fallback：不支持原生 system 更新的路由，把它包成 `<system-update>…</system-update>` 并且 **XML 转义**（`:263-273`），注释明确"只接受 text，禁止把检索/工具/网页内容塞进特权更新"（`:275-279`）；Anthropic 侧按 `capabilities.systemUpdates` 决定原生还是文本（`packages/ai/src/protocols/anthropic-messages.ts:682,710`）；能力标记来自模型目录（`packages/ai/src/providers/catalog/anthropic.json`，如 `claude-sonnet-5-5` 的 `"systemUpdates":true`）。
9. **这套不变量有测试守着**（一手旁证）：`packages/core/test/instructions/cache/README.md:1-46` 列了 5 条不变量——prefix-stable（`:24-26`）、view-equals-truth（`:27-28`）、no-op-silence（`:29-30`）、revert/fork 无矛盾（`:31`）、restart-determinism（`:32`）；并明确只有两类「允许的 rebuild」：compaction 与**工具定义集合变化**（`:34-45`）。测试实现 `prompt-cache.tear.ts`（422 行）+ `harness.ts`（783 行），来自提交 `f6139e8 test(core): model prompt-cache stability of instructions with tear (#69937)`（2026-12-10 附近，发布后）。

**代价**：为了「前缀字节不变」，系统提示被拆成基座 + 内容寻址基线 + 增量 notice 三件套，任何一处渲染字节变化就算 cache miss，所以只有 783 行 harness 才守得住；代码里已经把"工具集变化"列为允许打破前缀的例外（README:39-42），意味着切 Code Mode/改 agent 权限一定会付一次全量 prefill；而且 spec 与文档对层序的描述并不一致（见第四节冲突 2），后来者极易按文档改错顺序。

---

## 二、压缩 / 摘要策略

**机制。**

1. **默认值在源码里就是 15k**：`packages/core/src/session/compaction.ts:275` → `{auto:true, keep:15_000, background:true}`；`Settings` 的 `keep`/`buffer` 语义见 `:41-49`（`buffer`：留多少空，「unset keeps 15%, and at least 16k」）。
2. **触发阈值算法**：`compaction.ts:1229-1237`。`buffer` 可以是百分比或 token；`tokens >= window` 视为无效并回落默认；默认是 `window - max(floor(window*0.15), window>=32k?16k:0)`（`:1236`，`RESERVE_MIN=16_000` `:126`，`RESERVE_SHARE=0.15` `:132`）；窗口未知按 `UNKNOWN_WINDOW=200_000`（`:134`）估算压缩请求的大小。
3. **每步都检查一次自动压缩**：`packages/core/src/session/runner/llm.ts:298-306`——`estimatePrompt` → `compact({reason:"auto"})`，若 `completed` 就重建 assistant 消息并 `continue`（`:301-305`，不消耗下一步逻辑步数），否则继续本步并顺手跑 `precompute`（`:306`）；会话要空闲时也跑一次预写（`:406-410`）。
4. **摘要模板是结构化的、且显式禁止复述指令文件**：`compaction.ts:175-206`（Objective / Requirements / Decisions / Work State{Completed,Active,Blocked} / Next Move / Relevant Files（≤15）/ Important Context）；规则 `:208-214`；`buildPrompt` 在 `:217-248`，其中 `:219` 明确要求"不要复述 AGENTS.md、环境、会话 ID 这类给助手的设定，**下一个 agent 会单独收到它们的最新版本**"。更新式压缩用 `:232-247`（新历史优先、删除已解决项）；模板没填时补一次 `NUDGE`（`:250-251`）。
5. **三态并存**：`compaction.ts:320` 读 `context.model.compaction?.type === "native"`；原生压缩把 provider 返回的加密窗口存进 `metadata.native`（`:613`），历史重放时按 native/epoch 规则处理（`packages/core/src/session/history.ts:282-291`）；自研摘要走 `SUMMARY_TEMPLATE`；后台预写由独立模块 `packages/core/src/session/compaction-background.ts` 承担，参数在 `compaction.ts:160-173`：`PRECOMPUTE_LEAD=60_000`（提前 60k token 开始写，理由见 `:155-159` 注释：写一份要 30–60 秒）、`CACHE_LIFETIME=5min`、`CACHE_MARGIN=30s`（只在 cache 还有余量时启动）、`PRECOMPUTED_TAIL_SHARE=0.4`（换入的摘要最多带 40% 尾部原文）、`PRECOMPUTE_MAX_FAILURES=2`。
6. **溢出与超大请求有一整套降级**：
   - `SHRINK_STEPS = [0.85, 0.7, 0.5, 0.35]`（`:124`）：被 provider 判 too-large/overflow 后，按首次被拒请求大小的比例逐级缩小重试（`:720-731`），中途把请求转成纯文本（`:716-718,726`）；
   - `TRANSCRIPT_LEVELS = [0, OUTPUTS_CLIPPED, OUTPUTS_REMOVED, USER_ONLY, OMITTED]`（`:141-145`）：摘要请求本身太长时，把对话逐级降级，**最老的先掉细节、最新一轮永不省略**（`:753-756` 注释）；
   - 运行期 overflow 只允许恢复一次：`llm.ts:377-383`（`recoverOverflow`）→ `Compacted` 之后置 `false`（`:461-465`）；spec `specs/v2/session.md:104`：第二次 overflow 或已经产生持久输出后的 overflow 即终止。
7. **压缩之后基线重渲染**：epoch 前推（`instruction-state.ts:128-143`），所以摘要不必、也不应复述指令文件——这是"压缩 + 前缀缓存"两件事的接缝。

**代价**：摘要有损且模板固定，Rebuild 每次都是一次全量 prefill；后台预写按 cache 生命周期计时（`CACHE_MARGIN`），cache 过期就不写，白等的算力照付、写好的摘要若没用上也算 token；`native` checkpoint 是 provider 加密态，换模型即作废（源码只当不透明窗口存）；降级到 `USER_ONLY` 后工具证据在摘要请求里完全消失，模型只能靠残余上下文；窗口里固定指令占比高时压缩本身无解（只能靠缩小请求）。

---

## 三、agent loop 迭代与终止

**机制。**

1. **两层循环**：外层 `drain` 每轮取一件 durable 输入（`llm.ts:239-246`，`advanceToStep` → `runStep`，`step++`，`needingContinuation` 决定回到 `Continue` 还是 `BetweenTurns`）；内层 `runStep` 的 `while(true)`（`:290`）负责"一次逻辑步"里的重试与恢复，`prepareContext`（`:249-256`）每次重读 agents/models/skills 并写一次指令基线（`InstructionState.prepare`），`loadContext`（`:258-272`）负责装载历史。
2. **每步顺序是固定的**：`estimatePrompt` → 自动压缩（`:298-305`）→ `precompute`（`:306`）→ 判定步数上限（`:307`）→ `baseTranscript`（`:308-315`）→ `context.request.primary`（`:316-330`）→ `steps.attempt`（`:349-402`）→ `Outcome` 匹配（`:404-475`）。
3. **终止条件来自 `Outcome` 的六个分支**（`:404-475`）：`Completed`（`needsContinuation` 为假则真正结束，并触发一次后台预写 `:406-410`）、`Retry`（等退避、可能换新 assistant 消息 `:413-429`）、`OutputLimit`、`Compacted`、`TrimMedia`、`RequireSignature`、`RecoverFull`。
4. **输出长度限制有"连续三次"的硬闸**：`llm.ts:430-459`——连查最近 3 条 user/assistant，若全是 `finish==="length"` 就判 `output-limit` 失败（`:448-456`），否则注入 `CONTINUE_AFTER_OUTPUT_LIMIT` 的 synthetic 消息继续（`:458-459`）。
5. **步数上限用"注入一条 assistant 消息"实现**：达到 `agent.info.steps` 后，把 `MAX_STEPS_PROMPT`（`packages/core/src/session/runner/max-steps.ts:1-16`）当作上一条 assistant 消息塞进请求，同时 `toolChoice: "none"`，但**保留工具定义**——注释 `llm.ts:326-327` 写明是为了不破坏 provider 缓存前缀；spec 同款：`specs/v2/tools.md:144`。
6. **崩溃/中断的收尾**：`settleStaleCompactions`（`llm.ts:480-508`，把 `status='running'` 的压缩标成 interrupted）与 `settleStaleToolCalls`（`:510+`，把 streaming/running 的工具调用结算掉，subagent 的调用会带上子会话 ID）。
7. **输入准入与执行分离**：`session_inbox` 表带 `delivery`（`steer` 默认 / `queue`）与 `wake_on_restart`（`packages/core/src/session/sql.ts:132-155`）；spec `specs/v2/session.md:7,18,23`：inbox 行在投递前对模型不可见，steer 在下一个 Safe Step Boundary 投递，压缩/移动是控制项、构成投递边界。

**代价**：每步都要做一次 token 估算 + 压缩检查 + 预写检查，单步开销明显大于"裸循环"；"连续 3 次 length 才失败"是启发式（短回复被截断 3 次才报错）；步数上限靠伪造 assistant 消息 + `toolChoice:none` 双保险，模型仍可能写出工具调用文本，属于软限制；steer/queue 两套投递语义增加理解成本，且控制项会截断 steer 的投递顺序。

---

## 四、工具定义、调用协议与结果回传

**机制。**

1. **注册与过滤**：`packages/core/src/tool.ts` 的 `Tool.Service` 用 `snapshot(policy, …)` 按权限过滤（`:636` 起）；`execute` 是保留名（`:948-949`，只有 Code Mode 能注册）；工具有 durable phases（`:322-331`）；每次执行前后触发插件钩子 `execute.before` / `execute.after`（`:259-297`）。
2. **schema 用 Effect Schema 内联描述**：如 `subagent` 的输入 `packages/core/src/tool/plugin/subagent.ts:30-49`、`read` 的参数描述 `packages/core/src/tool/plugin/read.ts:25`（"defaults to and capped at 2000"）。结果统一为 `Tool.NormalizedResult`（`tool.ts:156`）。
3. **失败也是结果**：`packages/core/src/session/runner/step.ts:168-184` 把 `Tool.Error` 按同样的截断规则转成文本再回传，因此错误信息也受 2000 行/50KiB 约束（注释 `:167`）。
4. **结果回传的硬上限**：`packages/core/src/tool-output.ts:13-16` → `MAX_LINES=2_000`、`MAX_BYTES=50*1024`、`RETENTION=7 days`、`DIRECTORY="tool-output"`；`truncate`（`:83-124`）的行为是：超限时**只保留开头**（`end = min(afterLines, byteBoundary)`，`:103`），把**全文写进 managed 文件**（`:105-113`），再在结果尾部加一条 marker：`[showing lines 1-N of M; full output saved to <path>]`（`:121-124`）；`save()` 专门处理"模型不能内联接收的字节"并只回路径（`:34`）。清理按 7 天（`:48-57`，`FileRetention.cleanup`）。
5. **每个工具自己声明要检查的权限资源**，注册表不注入 helper：spec `specs/v2/tools.md:123`「Trusted tools formulate and sequence permission requests. The registry does not inject an `assertPermission` helper.」
6. **Code Mode 会把工具"折叠"**：`tool.ts:807-830` 在 `execute` 可达时，把 MCP/非 direct 工具收进 Code Mode 的 catalog，只对外暴露 `execute` + direct 工具；`packages/core/src/tool/model-policy.ts:3-26` 则按模型决定隐藏哪些（Code Mode 下隐藏 `glob`/`grep`/`webfetch`，`:17-18`；GPT-5+ 用 `patch` 而其他模型用 `edit`+`write`，`:20-23,28-37`）。

**代价**：截断只留开头，关键信息在尾部时模型必须再读一次文件（多一轮）；溢出文件是全量内容、保留 7 天，属本地敏感数据；每个结果都要先拼成整段字符串再切，超长输出会带来内存峰值；错误信息也被同一上限截断，长栈或长诊断会被截掉；`patch` vs `edit/write` 的分叉让"同一个修复"在不同模型上走不同工具，评测时不可直接比较。

---

## 五、并行工具调用

**机制。**

1. **同一 step 内天然并行**：`packages/core/src/session/runner/step.ts:155-187`——每收到一个 `tool-call` 流事件就 `Effect.forkScoped` 一个 fiber 立刻执行（`:160-186`），不等 stream 结束；执行完立刻 publish 结果（`:165`）。
2. **失败会杀掉兄弟调用**：`:216-240` 用 `Effect.raceAll([Fiber.awaitAll(fibers), 首个失败即 stopTools])`，注释 `:212-215` 说明原因：等待全部会"把 decline 藏在还活着的兄弟后面"；handoff 场景例外（只中断不算失败，`:228-231`）。
3. **提示词层强制"并行是默认"**：`system-prompt.ts:5-6`（"Run independent tool calls in parallel. They run at the same time, so they can't depend on each other."）；Code Mode 版更细 `:8-13`（一个脚本里 `Promise.allSettled`，不要一次调用只做一件小事）。
4. **权限弹窗与并行共存**：`packages/core/src/permission.ts:417` 注释「Feedback applies to the whole batch, so parallel asks don't end the step」——并行发起的多个 ask 作为一个批次结算。
5. **Claude 后端是例外**：走 `claude-agent` provider 时工具必须串行，因为一次只记得一个 call ID（`specs/v2/claude-agent-provider.md:75`）。

**代价**：并行意味着任一失败即取消兄弟，重试要从头再来（已成功的调用结果不会被复用）；用户看到的进度顺序 ≠ 调用顺序；同时弹多个权限请求需要客户端支持批量答复，否则会卡住整步；`claude-agent` 路径被迫串行，同一会话在两种 provider 下并发行为不同。

---

## 六、错误处理与重试

**机制。**

1. **通用退避**：`packages/core/src/model-retry.ts:22-36`——指数退避从 2s 起、单间隔上限 10s、最多 10 次、jitter，注释给了实测区间 `67–101s`；`Retry-After` 会被尊重但**上限 15 分钟**（`:11-19`，理由："hostile or buggy retry-after cannot stall a call for hours"）。
2. **网络不可达单独预算**：`:38-61`，只对 `ENOTFOUND/EAI_AGAIN/ENETUNREACH/EHOSTUNREACH/ENETDOWN` 生效，指数封顶 30s，**最多撑 1 小时**（`UNREACHABLE_WINDOW`，`:44`），且不消耗通用配额（`:75-78`）；"connection refused" 被排除在外（有东西应答，属服务端状态，`:42`）。
3. **超时单独限额**：`:63-66`，`MAX_TIMEOUT_RETRIES=3`，因为一次超时本身已经等了几分钟。
4. **会话层重试有状态**：`packages/core/src/session/runner/retry.ts:30-53`（插件钩子可改写 delay/retry）、`:55-75`（广播 `session.retry.scheduled`、按 `decision.at` 精确 sleep）；`llm.ts:413-429` 里 `Retry` 分支等待后可能换一条新的 assistant 消息（`:428`）。
5. **几类"结构性失败"不走盲重试，而是修复动作**：overflow → 压缩一次（`llm.ts:377-383`）；媒体超限 → `recoverMedia` 记录并按更小尺寸重试（`:384-395`）；thinking 签名被拒 → `RequireSignature`（`:396-400`）；续写被拒 → `RecoverFull` 重建整段上下文。
6. **一次性生成更保守**：`model-retry.ts:104-133`，图片/决策这类按次计费的调用只重试明确可重试的失败（`retryOneShot`）。

**代价**：三层重试（provider 包 → 会话 runner → 压缩 send 循环）叠起来，最坏等待可达分钟级，用户只看到"重试中"；15 分钟的 Retry-After 上限意味着一次守规矩的等待就可能占住整个会话；不可达网络给 1 小时预算，期间 UI 一直处于"会重试"状态，容易让人误以为卡死；超时只重试 3 次，长响应任务可能过早放弃。

---

## 七、权限与沙箱

**机制。**

1. **一条规则就是 `{action, resource, effect}`**，三种 effect（`allow` / `ask` / `deny`）。评估器在 `packages/core/src/permission/policy.ts:69-135`：
   - `override` 层：默认规则 → agent 规则 → session 规则，**最后一条匹配胜出**（`:104-112` 的 `findLast`；`:120-124` 的 override 会先查上层再回落）；
   - `fallback` 层：saved approvals 只在"主策略给出 ask"时生效，`allow`/`deny` 不被覆盖（`:125-129`）；
   - 没有任何规则命中 → `ask`（`:133-135`）；
   - 多资源取格：`deny > ask > allow`（`:137-148`）。
2. **基座默认就一条兜底 allow**：`packages/schema/src/agent.ts:55-60`（`* * allow`、`*.env` ask、`*.env.*` ask、`*.env.example` allow）。
3. **预置 agent 的差异写在策略里而不是提示词里**：`packages/core/src/plugin/agent.ts:62-128`——`build` 追加 `question allow`（`:67`）；`general` 禁 `question` 与 `subagent`（`:75-78`）；`explore` 先 `* * deny` 再逐条放回 shell/grep/glob/webfetch/websearch/read（含 `.env` ask）与 `external_directory`（`:87-100`），`full_codemode` 开启时再加 `execute allow`（`:103-104`）；`title`/`summary` 全禁（`:118,126`）；`compaction` 保持基座（`:107-111`）。
4. **plan 模式 = 权限 + 一段"进入/退出"指令**：`packages/core/src/plugin/plan.ts:33-35`（禁 edit，仅允许 `~/.opencode/plan/*`）、`:39-48`（把越界的 `Permission.BlockedError` 改写成明确提示）；进入/退出的文案走 `agent.instructions.selected/unselected`（`:32`），渲染在 `packages/core/src/instructions/agent.ts:16-51`——切走时发一条"You are no longer the X agent. Stop following…"（`:50`）。
5. **saved approvals**：`permission.ts:217-219`（把项目级 saved rules 挂成 fallback）、`:428`（`saved.add`）；"always" 存的是**工具提议的模式**（shell 提议命令前缀、webfetch 提议站点），见 `packages/core/src/permission/saved.ts` 与 `specs/v2/push.md:194`。
6. **shell 靠内置解析器，不靠正则猜**：`packages/core/src/shell/permissions.ts:17-61`——`ShellParse.scan` 拆出每个子命令与可保存模式（`:28-34,46-57`）；**无法静态分析**（eval、语法残缺）时：只要配了任何 shell deny 规则就直接失败（`UnverifiableError`，`:9-13,35-38`），否则整条命令作为一个 `shell` 资源 + `external_directory *` 一起问，且这两种审批**都不会存成模式**（`:40-43`）。
7. **托管策略只能收紧**：上层 `policies` 在权限求值之后跑，把 `allow`/`ask` 降成 `deny`，从不授予——`tool.use` 的判定在 `packages/core/src/managed-policy.ts:52-81`（`${action}:${resource}` 形式匹配，`tool.use` deny 压过 `experimental.tool.auto`），其余类型（provider/mcp/skill/websearch）直接在目录层移除（`packages/core/src/config/plugin/policy.ts:62-94`）；语义与顺序见 `specs/v2/provider-policy.md:55,275`。会话/agent 层的 deny 先行判定在 `packages/core/src/permission.ts:250-256`。
8. **没有 OS 级沙箱**：本地环境里 shell 就是宿主用户权限（官方文档在 permissions 页用 warning 明说；源码侧只有环境抽象 `packages/core/src/environment/local.ts` 与远程 workspace 连接器 `environment/workspace-connector.ts`，没有 seccomp/seatbelt/namespace 之类）。所以 opencode 的"沙箱"是**权限 + 目录作用域 + 远程 workspace**，不是内核隔离。

**代价**：默认宽松（兜底 allow + 外部目录不问），团队要安全就得自己写整张策略；"最后匹配胜出、没有 specificity 规则"要求作者从宽到窄手写，写反就静默放宽；shell 只能 best-effort 解析，动态求值直接拒绝（可用性下降），且这种拒绝是按"是否配了 deny"来的，行为随配置变化；saved approval 存的是工具提议的模式，容易存出过宽规则；`plan` 的边界靠权限 + 一段提示词，模型若绕过提示词仍会撞权限失败（好在有改写提示）。

---

## 八、子代理与任务分解

**机制。**

1. **调用即返回，后台执行**：`packages/core/src/tool/plugin/subagent.ts:19-27`（返回 `sessionID` 并告知"会在 idle 时收到 `<background-result kind="subagent">`，之后每轮工作再报一次"）、`:30-49`（输入 `agent` / `description` / `prompt` / 可选 `sessionID`）、`:53-57`（工具描述：新子会话是 fresh context，要自带上下文；带 `sessionID` 可续聊，运行中追加会并入当前 run）。
2. **创建/续聊/切换**：`:112-188`——校验子会话归属（`existing.parentID !== context.sessionID` 直接拒绝，`:122`）、续聊时可切 agent/模型（`:127-134`）、`create({parentID, title: description})`（`:146-155`）、子代理首条 prompt 前加 "You are a subagent spawned by another session."（`:170`）。
3. **可调用清单会写进工具描述**：`:226-232` 把每个 subagent 的 `id: description` 追加到工具描述里，供父模型挑选。
4. **深度默认 1**：`packages/core/src/session/subagent-depth.ts:14`（`experimental.subagent_depth ?? 1`），越限报错文案在 `subagent.ts:96`。
5. **结果回传与生命周期解耦**：`packages/core/src/session/subagent-completion.ts`、`session/execution/subagent-report.ts`、`packages/core/src/session/subagent-job.ts`；崩溃恢复时"运行中的子代理 Job 拥有其子会话的恢复"（spec `specs/v2/session.md:68`）。
6. **并行子代理是官方推荐的用法**：`general` 的 description 原文「Use this agent to execute multiple units of work in parallel.」（`plugin/agent.ts:73`）。

**代价**：父代理必须处理异步、乱序、多轮回报，合并多份报告的策略要自己设计；子会话是 fresh context，信息不共享，prompt 必须自包含，重复上下文会推高成本；深度默认 1 压掉了递归分解；后台子代理与 Location 生命周期解耦（`LocationServiceMap` 卸载）带来回收/孤儿复杂度，changelog 里也修过"子代理被回收"的 bug。

---

## 九、状态与记忆

**机制。**

1. **存储是 SQLite + Drizzle，会话是事件溯源投影**：表定义在 `packages/core/src/session/sql.ts`——`session`（`:30`）、`session_message`（`:88`）、`session_part`（`:109`）、`session_inbox`（`:132`，带 `delivery` 与 `wake_on_restart`）、`instruction_entry`（`:157`）、`instruction_blob`（`:172`）、`instruction_state`（`:177`）。事件与投影见 `packages/core/src/bus.ts`、`session/projector.ts`、`session/execution/restart.ts`；spec `specs/v2/session.md:55-86`（进程全局的 `SessionExecution` + Location 作用域的 runner + write-ahead claim 恢复）。
2. **"记忆"有三类落点**：
   - **指令文件**：全局 + 逐级 `AGENTS.md`，缺 `AGENTS.md` 时 `CLAUDE.md` 兜底（`instruction-discovery.ts:43-44`），变更以 diff 增量下发（`:136-155`）；
   - **个人记忆工作区（`home_memory`）**：`packages/core/src/plugin/home-memory.ts:71-122`——在 `data/files/` 下建 `memory/`、`memory/projects/<name>/`、`docs/`、`scripts/`，并把用户级 skills 目录一并纳入（`:79-90`）；该目录以名为 `files` 的 **reference** 暴露给模型（`:94-103`），所以模型能按路径直接读写；一个**维护会话**每小时 tick 一次（`:120`，带文件锁），读"自上次以来的对话"（只取 user/assistant 文本、按 `SESSION_LIMIT` 截尾，`:124-133`），按提示词把值得记的偏好/人物/决定/纠正写进 memory、维护 docs/scripts、把重复流程固化成 skill（`:45-63`），写出的 skill 下次会话自动可用（`:48`）。flag 说明见 `packages/schema/src/config/flag.ts:28-29`；
   - **会话历史本体**：压缩后旧消息仍持久保留（只从模型可见历史里去掉），`specs/v2/session.md:102`。
   另外，大量机制写在 **flag 注册表**里（`packages/schema/src/config/flag.ts:10-54`）：`todo`（`:11`，任何构建默认关）、`home_memory`（`:28-29`）、`compaction_jobs`（`:34-35`，压缩检查点里列出子代理与后台任务）、`codemode_agents`（`:25-26`，脚本里 `agent()`/`llm()` 扇出并校验返回值）、`sqlite_fts`（`:38-39`，FTS 索引 + 会话检索工具）；默认值随渠道变化（`packages/core/src/flag/resolve.ts:29,54,63`：opt-in-only 一律关，localOnly 只在 local/dev 开）。
3. **cwd 变化的特殊处理**：切换工作目录时 `core/cwd-instructions` 会重渲染，被移除时发"The previous working directory instructions no longer apply."（`packages/core/src/session/cwd-instructions.ts:36-48`）。
4. **文件快照是独立 git 对象库**：`packages/core/src/snapshot.ts`——`gitDirectory = data/snapshot/<projectID>/<hash(worktree)>`（`:104-115`），`tree.capture/diff/restore`（`:168-250`），定期 `git.objects.pack`（`:152-159`）；只在 git 仓库启用（`:131`）。回滚与对话回滚共用 `/undo`（见 00b）。
5. **会话搜索**：`packages/core/src/session/search-index.ts`（system 消息不入索引，`:35`）。
6. **todo 默认关闭**：工具名 `todowrite`（`packages/core/src/tool/plugin/todo.ts:10`），注册受 flag `flags.current().todo.enabled` 控制（`:47,51`），状态只存在本会话消息 metadata 里（`:71`）。
7. **LSP 只剩配置面**：见第〇节——`packages/schema/src/config/lsp.ts`（schema）、`packages/app/.../project-lsp.ts`（设置 UI）、`packages/schema/src/lsp-event.ts`（事件类型），而 core 三处 TODO 明写"after LSP runtime exists"（`file-mutation.ts:191`、`tool/plugin/edit.ts:274`、`tool/plugin/write.ts:31`）。

**代价**：状态面很宽（SQLite + 独立 git 对象库 + blob 存储），备份/迁移/隐私审计都要覆盖，快照对象里还是完整文件内容；三条记忆路径语义重叠（规则 / 个人偏好 / 历史事实），模型只能靠一句「只适用一个项目的放 `memory/projects/<name>/`，所有贡献者要守的规则放 AGENTS.md」（`home-memory.ts:45`）自己分流，写错位置不会报错；home_memory 的维护是「每小时最多一次 + 把近期对话复制进维护会话」，成本与隐私面都不小，且只在 local 环境启用（`:76`）；todo 默认关闭意味着默认没有跨步计划载体；没有 LSP 运行时，改完代码拿不到诊断回传，只能靠 shell 跑 typecheck/lint——这是与 Claude Code 差距最明显的一格；再加一层 flag 门槛（默认值还随渠道变），做对比表时若不标明「默认开/需 flag」，就会把实验特性当既有能力。

---

## 十、源码 × 文档 × 二手：冲突与更正

| # | 说法 | 来源 | 源码事实 | 处理 |
|---|---|---|---|---|
| 1 | 工具输出超限时"头尾各留一段"（head+tail） | 二手（MartianLee，v1.17.11） | V2 是**只留开头**（`tool-output.ts:101-104`），全文落盘 + marker（`:121-124`） | 以源码为准；二手结论按 V1 理解，不适用于 V2 |
| 2 | 系统提示"六层"，顺序为 agent → Code Mode → MCP/ref/skill → AGENTS.md → 日期环境 → 会话条目 | 官方文档（`docs/instructions` Ordering） | 请求里只有两段 system（`model-request.ts:126-136`）；第②段内部顺序是 codemode → codemode-agents → mcp → references → skills → machines → discovery → **builtins(日期/环境)** → cwd → secrets → entries → **agent（最后）**（`context.ts:244-261`） | 文档描述的是"语义分层"，源码顺序按缓存稳定性排；**agent 在最后、日期/环境不在最后**，与文档顺序不同 |
| 3 | "基座提示 19 行" | 二手（SwarmOS，v2.0.26） | 本树 `system.txt` 16 行（`:1-16`），含 `${OPENCODE_TOOL_GUIDANCE}` 占位 | 可能是版本差异（2.0.26 vs 2.5.1），未核对；引用以本树 16 行为准 |
| 4 | 运行时 Bun vs Node | 二手互斥（MartianLee 记 Bun；中文媒体转述"迁到 Node"） | `packages/core/package.json` 版本 2.5.1；仓库根有 `bun.lock` / `bunfig.toml`，`database/sqlite.bun.ts`、`photon-wasm.bun.ts` 等 Bun 专属实现与 `.node.ts` 并存 | 按 captain 核实：**Bun 为准**；`.node.ts` 是兼容层，不代表主力运行时是 Node |
| 5 | "Doom-loop guard：连续三次相同调用强制询问" | 二手（cubic 2026-10、MartianLee 对 V1） | V2 无实现；`doom_loop` 只出现在 V1 配置迁移里（`v1/config/permission.ts:27`） | V2 已移除；V1 是否真的"三次"未核对（V1 运行时不在本树） |
| 6 | "opencode 有 LSP 集成" | 产品页/多家二手对比 | 只有 schema + 设置 UI + 事件类型；core 三处 TODO 未实现；配置仍被解析 | 按"配置面在、运行面不在"写；不写成"支持 LSP" |
| 7 | `external_directory` "默认允许"是一条显式默认规则 | 官方文档 | 实际是被 `* * allow` 兜住（`schema/src/agent.ts:55-56`），没有专门的 `external_directory` 规则 | 语义差别大（写 `* * deny` 会连带关掉外部目录），按源码写法描述 |

---

## 十一、源码未覆盖 / 未能证实清单

| # | 事项 | 为什么没闭合 | 闭合条件 |
|---|---|---|---|
| 1 | V1 运行时行为（`.env` 是否 deny、外部路径是否询问、doom-loop 是否"三次"、V1 压缩是否 tail_turns） | `packages/core/src/v1/` 只有**配置迁移**代码，V1 运行时已被移除；只能引用 `docs/migrate-v1` 与二手 | 取 V1 最后一个 tag 的源码，或 `services/site/src/docs/v1/` 的原始文档 |
| 2 | 其他 26 个包是否以外部进程方式调用语言服务器 | 本树只 checkout 了 4 个包；用 `git ls-tree` 看提交树，LSP 相关文件只有 schema/UI/fixture/V1 文档，但未逐包 grep 消费方（`git grep` 在 partial clone 上按需拉 blob，超时） | `git grep -l 'LspEvent' HEAD -- packages` 在完整克隆里跑 |
| 3 | 摘要模板在 `claude-agent` provider 下的实际效果 | `specs/v2/claude-agent-provider.md:147` 称压缩跑在"聊天的一次性副本"上以复用 Claude 的 prompt cache（新缓存 token 8577→32），未在本树验证 | 跑该 provider 的实测 |
| 4 | 后台预写摘要的命中率/浪费比例 | 源码给出参数（`compaction.ts:160-173`）与失败上限，但没有度量数据 | 线上指标或自带 harness 实测 |
| 5 | `wake_on_restart` 的实际恢复语义 | 表字段与 spec（`specs/v2/session.md:68`）都在，但未读 `session/execution/restart.ts` 全量实现 | 精读 restart.ts + 断点实验 |
| 6 | Code Mode 解释器（psychoscript）的沙箱强度 | 解释器在独立包 `packages/codemode`，本树只取了 `packages/core/src/codemode/*`（catalog/instructions/tool/job），未读 AST 解释器本体 | 读 `packages/codemode/src/interpreter/**` |
| 7 | `specs/v2` 与实现是否完全同步 | spec 是可执行意图描述，未逐条对照（例如 `session.md:104` 说"第二次 overflow 终止"，与 `llm.ts:377-383` 的 `recoverOverflow` 单次标志一致，但其余条款未逐条核） | 一条一条对 spec 与源码 |
| 8 | 快照/回滚在非 git 目录的降级路径 | 源码 `snapshot.ts:131` 只在 vcs=git 时启用，`noopLayer`（`:260`）的行为未读 | 读 noop 实现 + 实验 |

---

## 附：本次取数的源码清单（commit `f7c122cc`，2026-12-11）

- 提示词与指令：`packages/core/src/session/runner/prompt/system.txt`、`session/system-prompt.ts`、`session/model-request.ts`、`session/context.ts`、`session/history.ts`、`session/instruction-state.ts`、`session/instructions.ts`、`session/cwd-instructions.ts`、`instruction-discovery.ts`、`instructions/index.ts`、`instructions/builtins.ts`、`instructions/agent.ts`、`codemode/instructions.ts`
- 压缩：`session/compaction.ts`、`session/compaction-background.ts`、`session/context-usage.ts`
- 循环：`session/runner/llm.ts`、`session/runner/step.ts`、`session/runner/max-steps.ts`、`session/runner/retry.ts`、`session/execution.ts`、`session/run-coordinator.ts`、`session/inbox.ts`
- 工具：`tool.ts`、`tool-output.ts`、`tool/model-policy.ts`、`tool/plugin/{read,subagent,todo,edit,write,shell}.ts`、`shell/permissions.ts`
- 权限：`permission.ts`、`permission/policy.ts`、`permission/saved.ts`、`managed-policy.ts`、`config/plugin/policy.ts`、`plugin/agent.ts`、`plugin/plan.ts`、`packages/schema/src/agent.ts`
- 子代理：`session/subagent-depth.ts`、`session/subagent-job.ts`、`session/subagent-completion.ts`、`session/execution/subagent-report.ts`
- 状态与记忆：`session/sql.ts`、`snapshot.ts`、`session/search-index.ts`、`file-mutation.ts`、`plugin/home-memory.ts`、`packages/schema/src/config/flag.ts`、`flag/resolve.ts`
- 测试与规格：`packages/core/test/instructions/cache/README.md`、`prompt-cache.tear.ts`、`harness.ts`、`specs/v2/{session,tools,provider-policy,claude-agent-provider}.md`

> 引用格式提醒（给 03/04/05）：本文件的 `路径:行` 都对应 `dev@f7c122cc`。如果最终方案要 pin 到发布版，需在 `cf85e51`（v2.5.1 发布）上复核行号；两版之间的差异主要在 `ai-rs`/`cli-rs` 与 codemode 回滚，本文件引用的
> `session/**`、`tool-output.ts`、`permission/**` 未被触及（未逐文件 diff，属待复核项）。
