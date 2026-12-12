# 02b · Codex 九轴机制源码拆解

> **仓库**：github.com/openai/codex
> **版本锚点**：tag `rust-v0.177.1` → annotated tag `b27a9f2d7ae5bf3971eb5a2fcec2f567881f6ee1` → **commit `68bee04c62461278e97c4b88a9b04770aaa8539b`**（tagger date 2026-12-11T02:33:28Z）
> **抓取日期**：2026-12-11，全部经 `raw.githubusercontent.com/openai/codex/<commit>/<path>` 拉取（`web_fetch` 本会话对 raw.githubusercontent.com 返回 404，改用 curl 直取，内容未改写）
> **覆盖**：53 个 `.rs` 源文件 + 3 个 Markdown（2 个压缩模板 + 1 个 base prompt），见文末清单。
> **标注约定**：`【源码】`= 代码可实证；`【文档】`= 官方文档/博客说法；`【推断】`= 我的推论（附推翻条件）；`冲突`= 源码与 00c 文献结论不一致，**以源码为准并并列写出**。

---

## 0. 十行结论

1. 【源码】Responses 请求里**已没有 `instructions` 字段**：`Prompt` 结构只有 input/tools/parallel_tool_calls/base_instructions/output_schema/prompt_cache_ttl，base 指令被做成 **`input` 数组的第 0 项**、`role=developer`（client.rs:1321-1330）。
2. 【源码】base 指令正文来自**模型元数据模板**（`instructions_template()`），不是运行时读 `.md` 文件；仓库里的 `gpt-5.2-codex_prompt.md` 是编译进模型的素材，空模板也算合法输入（prompts/src/model_instructions.rs:8-19）。
3. 【源码】AGENTS.md 的发现是**向上找 project root（默认 marker `.git`）→ root 到 cwd 逐层收集 → 顺序拼接**，不越过 root；`project_doc_max_bytes` 逐条扣预算；**untrusted 项目直接不加载**（agents_md.rs:74）。
4. 【源码｜冲突】AGENTS.md 最终是**一条** `role=user` 消息，markers 为 `# AGENTS.md instructions` … `</INSTRUCTIONS>`，正文前缀 `for {directory}`——不是「每个文件一条消息」（user_instructions.rs:13-41）。这条把 00c 的未证实 #4 结掉。
5. 【源码】本地压缩 prompt 与 handoff 前缀的**原文**在 `prompts/templates/compact/{prompt,summary_prefix}.md`，被 `include_str!` 编译进二进制（prompts/src/compact.rs:1-2）。00c 未证实 #2 结掉。
6. 【源码】压缩后不是「只剩摘要」：`prefix`（初始上下文）被 chain 到 compacted history **之前**重灌，且保留最近用户消息直到 **20 000 token** 预算（compact.rs:72, 93-124）。
7. 【源码】agent loop 是 `loop { 采样 → 工具 → 判定 follow-up }`，终止条件 `is_finished()`；**没有 turn 上限常量**，源码注释直说「只要压缩够狠，就不担心无限循环」（turn.rs:556, 724-728, 820）。
8. 【源码】并行是**逐工具授予**：声明可并行的工具拿读锁并发跑，其余拿写锁独占；结果按序在流结束后收集（parallel.rs:220, 347-359, 413-414）。
9. 【源码｜冲突】0.177.1 **在用 `previous_response_id`**（continuation / WebSocket 复用路径），并会因 model/tools/parallel/reasoning 等属性变化判定「不可复用」——与 2026-01 博客「Codex does not use it today」不同（client.rs:470-560, 2625-2713）。
10. 【源码】平台沙箱只有三套：`seatbelt.rs`（macOS）、`bwrap.rs`/`linux*.rs`（Linux）、`windows.rs`/`windows_mxc.rs`（Windows）；**没有 Landlock 实现**（sandboxing/src/lib.rs:1-16）——00c 里对 Landlock 的猜测应撤回。

---

## 轴 1 · 系统提示词与上下文构建（AGENTS.md 分层、注入顺序）

### 机制

**1) 请求形状：`instructions` 字段消失，base 指令降级为 input[0]**

【源码】`Prompt`（client_common.rs:26-48）字段只有：

```rust
pub struct Prompt {
    pub input: Vec<ResponseItem>,
    pub(crate) tools: Arc<[ToolSpec]>,
    pub(crate) parallel_tool_calls: bool,
    pub base_instructions: BaseInstructions,
    pub output_schema: Option<Value>,
    pub output_schema_strict: bool,
    pub(crate) prompt_cache_ttl: Option<crate::PromptCacheTtl>,
    pub(crate) cyber_access_program: Option<...>,
}
```

【源码】`build_responses_request`（client.rs:1262-1429）构造 `ResponsesApiRequest` 时逐字段列出 `model / input / tools / tool_choice / parallel_tool_calls / reasoning / store / stream / stream_options / include / service_tier / prompt_cache_key / prompt_cache_options / text / client_metadata / access_programs / request_country` —— **没有 `instructions`**。base 指令的落点是：

```rust
if !prompt.base_instructions.text.is_empty() {
    let mut instructions = ContextualUserFragment::into(BaseInstructionsFragment(
        prompt.base_instructions.text.clone(),
    ));
    instructions.set_id(Some(request_ids.id_by_content("msg", prompt.base_instructions.text.as_bytes())));
    prefix.push(instructions);
}
input.splice(0..0, prefix);   // ← base 指令成为 input 的第 0 项
```

（client.rs:1321-1330）

【源码】`BaseInstructionsFragment` 的 `role()` 返回 `"developer"`，`content_kind()` 为 `"model.base_instructions"`，markers 为空串（base_instructions.rs:46-56）。**注意 `id` 由内容哈希生成**（`id_by_content("msg", bytes)`），这是给缓存/去重用的稳定标识。

**2) base 指令正文从哪来：模型元数据，不是文件**

【源码】`render_model_instructions`（prompts/src/model_instructions.rs:8-19）从 `ResolvedModelMessages::from_model(model_info).instructions_template()` 取模板，**取不到只 warn 并返回空串**：「Missing templates produce a warning; supplied empty templates remain valid input」——空系统提示词是合法状态（供纯 code-mode / 特殊模型用）。

仓库里的 `codex-rs/core/gpt-5.2-codex_prompt.md`（7 589 B）是素材之一：纯 Markdown，开头 `You are Codex, based on GPT-5. You are running as a coding agent in the Codex CLI on a user's computer.`，之后是 `## General` / `## Editing constraints` / `## Plan tool` / `## Special user requests` / `## Frontend tasks` / `## Presenting your work…` 这类**人写的分节**，没有任何 XML/标签包裹。

**3) AGENTS.md 发现算法（源码即规范）**

【源码】`agents_md.rs` 的模块文档（:1-18）把算法写成契约：

```
1. 从 cwd 向上走，直到命中 project_root_markers（未配置时默认 [".git"]）；
   找不到 marker 时只考虑 cwd；marker 列表为空则不向上遍历。
2. 从 project root 到 cwd（含）收集每一个 AGENTS.md，按该顺序拼接。
3. 不越过 project root。
```

配套细节：
- 预算：`let mut remaining = config.project_doc_max_bytes;` 每读一个文件 `remaining -= contents.len()`（agents_md.rs:78, 125-127）；预算耗尽会 push 一条 warning 说明是哪个 environment 被截断（:82-87）。
- 信任门：`if config.active_project.is_untrusted() || config.project_doc_max_bytes == 0 { return Ok(loaded); }`（:74）→ **未信任项目根本不读 AGENTS.md**。
- 超时：`PROJECT_INSTRUCTIONS_TIMEOUT = 5 * 60` 秒，超时报错文案里带路径与 environment（:65, 107-121）。
- 并发探针上限 `MAX_CONCURRENT_ANCESTOR_PROBES = 256`（:62）。

【源码】多 environment 时，拼接文本对每个 environment 只打一次标签：`"for `{environment_id}` with root {cwd}\n\n"`，然后连续追加该 environment 的各层文件（agents_md.rs:546-568）。

**4) AGENTS.md 的注入形态：一条 user 消息**

【源码】`UserInstructions`（context/user_instructions.rs:13-41）：

```rust
fn content_metadata(&self) -> ContentItemMetadata { ContentItemMetadata::agents_md() }
fn content_kind(&self) -> ContentItemKind { ContentItemKind("agents_md.instructions".to_string()) }
fn role(&self) -> &'static str { "user" }
fn type_markers() -> (&'static str, &'static str) { ("# AGENTS.md instructions", "</INSTRUCTIONS>") }
fn body(&self) -> ContentItem {
    input_text(format!("{directory}\n\n<INSTRUCTIONS>\n{}\n", self.text))
}
```

【源码】`contextual_user_fragment()`（agents_md.rs:583-596）决定 `directory` 字段：**只有一个 project environment 时才写 cwd 包装**，多 environment 时置 `None`，因为正文已经逐段标了 environment。

> **冲突（以源码为准）**：00c §3-4 记录「developers.openai.com 模型指南摘要称每个文件一条独立 user 消息、带 `# AGENTS.md instructions for <dir>` 头」。源码是**一条消息**：头部标记确实是 `# AGENTS.md instructions`，` for {dir}` 在**正文**里而不是 marker 里，且所有文件拼在同一 `text` 中。文档摘要只对了一半。

**5) 上下文碎片靠「哨兵前缀白名单」识别**

【源码】`CONTEXTUAL_DEVELOPER_PREFIXES` 硬编码 20 个前缀（event_mapping.rs:36-59），包括 `<permissions instructions>`、`<model_switch>`、`<managed_developer_instructions>`、`<persistent_mode>`、`<multi_agent_role>`、`<git_attribution>`、`<personality_spec>`、`<token_budget>`、`<rollout_budget>`，以及 `APPS_INSTRUCTIONS_OPEN_TAG` / `ENVIRONMENTS_INSTRUCTIONS_OPEN_TAG` / `SKILLS_INSTRUCTIONS_OPEN_TAG` / `TOOLS_OPEN_TAG` 等常量。

判定方式是**文本前缀匹配（大小写不敏感）**：`trimmed.get(..prefix.len()).is_some_and(|c| c.eq_ignore_ascii_case(prefix))`（:79-90）。注释解释了为什么要靠文本：「Older messages only carry the literal text.」（:65-66）——**历史里没有 kind 元数据的老消息，只能靠哨兵字符串认出来**。

**6) 会话中配置变更：从「追加一条」进化为「追加 + 请求侧去重」**

【源码】`build_responses_request` 开头（client.rs:1272-1289）：

```rust
if !self.reasoning_effort_override_enabled(model_info) {
    input.retain(|item| !matches!(item, ResponseItem::ConfigurationUpdate { .. }));
} else {
    input.dedup_by(|next, previous| { /* 两条 ConfigurationUpdate 相邻时保留最新 */ });
}
```

即：历史里可以堆多条 `ConfigurationUpdate`，但**发请求的副本上只保留最后一条**（不支持的模型干脆全删）。

> **对照 00c H4**：博客说「改 sandbox/approval → 插一条新 `<permissions instructions>`；改 cwd → 插一条新 `<environment_context>`」。源码方向一致（追加），但多了一层**请求侧折叠**机制，且被折叠的对象已被抽象成独立的 `ResponseItem::ConfigurationUpdate` 变体。

### 代价
**代价**：【推断】上下文装配被拆成「碎片注册表（50+ 个 fragment 类型）+ 哨兵前缀白名单 + 内容哈希 id + 请求侧去重」四套并行机制，任一新碎片忘了登记前缀，就会在 rollback / UI 过滤 / 去重里被当成普通用户文本——扩展成本落在「记得同步清单」这种隐形约定上，而不是类型系统上。（推翻条件：若另有一处编译期校验强制每个 `ContextualUserFragment` 实现必须在前缀表里登记，则此结论不成立。）

---

## 轴 2 · 压缩策略

### 机制

**1) 两档入口，一个实现**

【源码】`run_inline_auto_compact_task`（compact.rs:126-157）= 自动档：

```rust
let prompt = step_context.turn.config.compact_prompt.as_deref()
    .unwrap_or(SUMMARIZATION_PROMPT).to_string();
let input = vec![ResolvedUserInput::text(prompt)];
run_compact_task_inner(..., CompactionTrigger::Auto, reason, CompactionImplementation::Responses, phase)
```

【源码】`run_compact_task`（:159-180）= 手动档，`CompactionTrigger::Manual` + `CompactionReason::UserRequested` + `CompactionPhase::StandaloneTurn`。

两档共用 `run_compact_task_inner`（:182-270），只是 trigger/phase 不同 —— **手动与自动走同一条代码路径**，不存在「手动压缩用另一套逻辑」。

**2) 压缩 prompt 原文（源码级）**

【源码】`prompts/src/compact.rs:1-2`：

```rust
pub const SUMMARIZATION_PROMPT: &str = include_str!("../templates/compact/prompt.md");
pub const SUMMARY_PREFIX: &str = include_str!("../templates/compact/summary_prefix.md");
```

`templates/compact/prompt.md`（426 B）全文：

> You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.
> Include:
> - Current progress and key decisions made
> - Important context, constraints, or user preferences
> - What remains to be done (clear next steps)
> - Any critical data, examples, or references needed to continue
> Be concise, structured, and focused on helping the next LLM seamlessly continue the work.

`templates/compact/summary_prefix.md`（399 B）全文：

> Another language model started to solve this problem and produced a summary of its thinking process. You also have access to the state of the tools that were used by that language model. Use this to build on the work that has already been done and avoid duplicating work. Here is the summary produced by the other language model, use the information in this summary to assist with your own analysis:

> **结掉 00c 未证实 #2**：二手博客（Kangwook Lee, 2026-03-13）引用的两段 prompt 与仓库模板**逐字一致**。00c 的判断「只见二手、需源码核验」现在可以升级为**源码实证**。

**3) 压缩不是「只剩摘要」：prefix 重灌 + 近期用户消息保留**

【源码】`build_compaction_replacement_history`（compact.rs:93-108）先取 `build_initial_context_with_world_state`，拆成 `(prefix, context)`，再：

```rust
fn assemble_compaction_history(compacted_history, prefix, context) -> Vec<ResponseItemEnvelope> {
    let history = insert_initial_context_before_last_real_user_or_summary(compacted_history, context...);
    prefix.into_iter().map(ResponseItemEnvelope::new).chain(history).collect()
}
```

（:110-124）→ **初始上下文（base 指令、permissions、AGENTS、env context 等）作为 prefix 重新排在压缩结果之前**。这与 00c H1 的「前缀即缓存」是同一套思路：压缩会毁缓存，但至少把前缀结构固定住。

【源码】保留近期用户消息的预算（:72, 770-830）：

```rust
const COMPACT_USER_MESSAGE_MAX_TOKENS: usize = 20_000;
...
let mut remaining = max_tokens;
for (position, message) in annotated_user_messages(items).rev() {   // 从最新往前
    if remaining == 0 { break; }
    let tokens = approx_token_count(&message.message);
    ...
}
```

—— **倒序挑用户消息直到 20 000 token**，超预算的单条会被 `truncate_annotated_text` 截断而不是整条丢（:800-860）。

**4) 触发条件在 turn 循环里**

【源码】turn.rs:747-831：`token_status.token_limit_reached` 或 `post_turn` 阈值 → `should_roll_over` → `run_auto_compact(..., CompactionReason::ContextLimit, CompactionPhase::MidTurn, ...)`；`needs_follow_up` 决定 `MidTurn` 还是 `PostTurn`（:749-762）。另有 `session/async_compaction::maybe_start` 支持异步预压缩（:749-762）。

### 代价
**代价**：压缩即改写历史，必然触发一次缓存重建（H1 的 quadratic 代价在压缩点集中支付）；而保留策略是**硬编码 20 000 token 的用户消息窗口**——短任务浪费、超长单条被截断，且远程压缩返回的是不透明 blob（00c H5），本地压缩则完全依赖模型自评摘要质量，没有回读校验环。

---

## 轴 3 · agent loop 迭代与终止

### 机制

【源码】`run_turn`（turn.rs:231 起）的主结构是单个 `loop { ... }`（:556），每次迭代 = 一次 **step**：

1. 取 pending input（用户在模型跑时插话，:560-571）；
2. `run_hooks_and_record_input_entries` → 若返回 true 直接 `break`（:573-584）；
3. `capture_step_context_*`（:596-634）——一次抓取，供上下文、advertised tools、tool calls 共享同一视图（注释在 :596）；
4. 组装 `SamplingInput` 并采样（:661-685），期间可能记录 current-time reminder、world state、reasoning-effort override（:636-659）；
5. `work.accept_response(has_final_answer)` 得到 `next`（:682）；
6. 终止 / 重试 / 续跑三分支（见下）。

【源码】终止判定（:686-728）：

```rust
if next.should_retry(model_needs_follow_up) { continue; }
if next.is_finished() {
    return completion_hooks.finish(&sess, &step_context, stop_hook_active, work.take_answer()).await;
}
```

【源码】续跑判定（:744-746）：

```rust
let model_needs_follow_up = model_needs_follow_up && !worker_self_stop;
let needs_follow_up = model_needs_follow_up || has_pending_input;
```

—— **「模型还要调工具」或「用户又插了话」都算 follow-up**；`worker_self_stop`（worker 自己决定停）会抑制一次 follow-up（:701-702, 745）。

【源码｜关键】**没有 turn / step 上限**。turn.rs:820 的注释把设计意图写得很直白：

> `// as long as compaction works well in getting us way below the token limit, we shouldn't worry about being in an infinite loop.`

本阶段抓取的 53 个 `.rs` 文件中 `grep -rn "max_turns|MAX_TURNS"` **零命中**。

【源码】其他终止面：`TurnAborted` 上下文碎片（context/turn_aborted.rs）、`completion_hooks.finish`、以及 `SamplingInterrupt`（session/turn.rs 顶部导入）。

### 代价
**代价**：【推断】终止**只依赖模型不再请求工具 + 上下文不爆**，没有硬性迭代上限兜底；一旦压缩失效（例如工具输出持续注入且摘要质量差），一个 turn 可以长时间烧 token，且退出路径分散在 `is_finished / should_retry / worker_self_stop / 中断` 四处，行为难以静态推理。（推翻条件：若 app-server / 服务端侧另有 turn 超时或步数配额，则「无上限」不成立——本阶段未见，已列入待核验。）

---

## 轴 4 · 工具定义与调用协议

### 机制

**1) 三种工具 spec 形态**

【源码】`codex-rs/tools/src/responses_api.rs`：

```rust
pub struct ResponsesApiTool {            // 普通函数工具
    pub name: String, pub description: String,
    pub strict: bool,                    // TODO: Validation（注释自认未实现）
    pub defer_loading: Option<bool>,
    pub parameters: JsonSchema,
    #[serde(skip)] pub output_schema: Option<ToolOutputSchema>,
}
pub struct FreeformTool {                // 自由格式工具（如 apply_patch）
    pub name: String, pub description: String,
    pub defer_loading: Option<bool>,
    pub format: FreeformToolFormat,      // { type, syntax, definition }
}
pub struct ResponsesApiNamespace {       // 命名空间分组
    pub name: String, pub description: String, pub tools: Vec<ResponsesApiNamespaceTool>,
}
```

（:24-80）`strict` 字段上留着作者注释：「TODO: Validation. When strict is set to true, the JSON schema, `required` and `additional_properties` must be present…」——**strict 的约束目前靠约定**。

【源码】MCP 工具序列化有硬上限：`const MAX_SERIALIZED_MCP_TOOL_BYTES: usize = 8_000;`（:15）。

【源码】`defer_loading` 与 `tool_search` 机制配套（tools/src/tool_search.rs，`ToolSearchInfo`），工具可以「先不注入、被检索到再加载」。`ToolExposure::Hidden` 则让工具存在但不出现在 advertised 列表里（registry.rs:488, 773-776）。

**2) 结果回传：固定文本骨架 + 截断策略**

【源码】`format_exec_output_for_model`（tools/mod.rs:107-132）把 exec 结果拼成：

```
Exit code: <n>
Wall time: <x.y> seconds
Total output lines: <n>     ← 仅当发生截断时出现
Output:
<truncated body>
```

超时前置一行 `command timed out after {n} milliseconds`（:145-153）。截断统一走 `TruncationPolicy`（`truncate_text` / `formatted_truncate_text`，:118, :141）。

**3) 调用记录与配对**

【源码】`tools/executed_tool_calls.rs` 提供 `input_call_id` / `output_call_id` / `is_matching_tool_output`（tools/mod.rs:47-50 re-export）——**call_id 是输入/输出配对的唯一键**，与 00c H1 记录的 `function_call` / `function_call_output` 一一对应。

### 代价
**代价**：工具结果被压成「固定人类可读文本」而不是结构化字段（exit code 在正文里，不在 metadata），下游要靠正则解析；`strict` 未强制 + MCP schema 8 KB 上限，意味着**工具契约的严谨性由各 handler 自己保证**，harness 只保证能传过去。

---

## 轴 5 · 并行调用

### 机制

**1) 请求级开关受模型能力约束**

【源码】client.rs:1412：

```rust
parallel_tool_calls: prompt.parallel_tool_calls && !model_info.use_responses_lite,
```

**2) 调用级：读锁并行 / 写锁独占**

【源码】parallel.rs:220 取判定，:347-359 决定锁：

```rust
let supports_parallel = router.tool_supports_parallel(&call);
...
let guard = if supports_parallel {
    Either::Left(lock.read().await)      // 并发
} else {
    Either::Right(lock.write().await)    // 独占
};
```

【源码】`supports_parallel_tool_calls`（registry.rs:773-776）：

```rust
Some(tool.exposure != ToolExposure::Hidden && tool.runtime.supports_parallel_tool_calls())
```

—— **Hidden 的工具一律不并行**，其余看 handler 自己声明。

**3) 结果按序收集**

【源码】parallel.rs:413-414 的注释点明时序：

> `// The sampling loop collects results in order only after its stream ends.`
> `// Record readiness here, before either caller encodes or collects the result.`

即：**执行可以并发，但回填到历史是按序的**（并配有 `record_result_ready` 打点，:297-307、:418）。

【源码】另有 `ToolAbort::{BeforeDispatch, ...}`（:75）与 `ToolCallOutcome::Aborted`（:422-427）的取消路径：被中断的调用会记录 aborted 并在锁释放前 drop invocation。

### 代价
**代价**：并行是**逐工具显式授予**（默认 false），保守到近乎串行——想提速必须逐个 handler 声明「我并发安全」，声明错了就是竞态；同时并行度上限本阶段未定位（见文末清单），实际吞吐不可静态估算。

---

## 轴 6 · 错误处理与重试

### 机制

【源码】`responses_retry.rs` 是唯一的策略中枢，模块文档（:1-5）直接给出四条原则：

> Shared retry and transport fallback decisions for Responses requests. / Required compaction shares sampling's retry policy. / Optional post-turn work stays bounded. / Content-filter guidance is recorded for sampling requests before retry decisions. / **Server advice controls timing without extending configured retry limits.**

【源码】状态与常量（:23-25, :60-68）：

```rust
const LONG_RETRY_WAIT: Duration = Duration::from_secs(10);
const INITIAL_CONNECTION_RETRY_DELAY: Duration = Duration::from_secs(5);
const MAX_CONNECTION_RETRY_DELAY: Duration = Duration::from_secs(60);
const MAX_POST_TURN_REMOTE_COMPACTION_RETRIES: u64 = 2;

struct ResponsesStreamRetryState { retries: u64, connection_retries: u64, connection_retry_delay: Duration }
```

**1) 不可重试的终局错误**（:47-58）

```rust
pub(crate) fn is_terminal_sampling_outcome(error: &CodexErr) -> bool {
    matches!(error.details(),
        CodexErrorDetails::ResponseIncomplete(_)
        | CodexErrorDetails::UsageAccountingFailed(_)
        | CodexErrorDetails::SessionBudgetExceeded
        | CodexErrorDetails::APISpendLimitExceeded(_)
        | CodexErrorDetails::InferenceHookDenied { .. })
}
```

注释理由：「A new generation cannot repair a terminal provider response or settle the previous attempt's bill.」

**2) 内容过滤器不是「重试」，是「写上下文再重试」**（:89-104）

命中 `ContentFilter` 时，先把 `ContentFilterGuidance` 作为 `ContextualUserFragment` 记进会话，再走重试 —— **把错误转成提示词**。

**3) 连接失败：可选无限重试 + 指数退避**（:121-146）

```rust
if turn_context.config.features.enabled(Feature::UnboundedConnectionRetries)
    && !post_turn
    && matches!(err.details(), CodexErrorDetails::ConnectionFailed(_))
    && !turn_context.session_source.is_internal()
    && !turn_context.provider.info().is_amazon_bedrock()
{
    ...
    tokio::time::sleep(retry_delay).await;
    retry_state.connection_retry_delay = retry_delay.saturating_mul(2).min(MAX_CONNECTION_RETRY_DELAY);
    return Ok(());
}
```

—— 5s 起，翻倍，封顶 60s，**次数不限**（受 feature 开关与若干排除条件约束）。

**4) 普通重试与传输回退**（:148-172）

```rust
let mut max_retries = turn_context.provider.info().stream_max_retries();
if post_turn && matches!(request, RemoteCompactionV2(_)) {
    max_retries = max_retries.min(MAX_POST_TURN_REMOTE_COMPACTION_RETRIES);   // 最多 2 次
}
let switched = (err.requires_http_fallback() || retry_state.retries >= max_retries)
    && client_session.try_switch_fallback_transport(...);
```

回退成功会发一条 `Warning`：「Falling back from WebSockets to HTTPS transport.」，并把 `retries` 归零（:169-172）。

**5) 服务端建议只影响「什么时候」，不放大预算**（:203-208）

```rust
let retry_at = retry_after.map(RetryAfter::deadline).unwrap_or(now + delay);
let delay = retry_at.saturating_duration_since(now);
```

### 代价
**代价**：重试预算**不是 harness 常量而是 provider 配置**（`stream_max_retries()`），同一份代码在不同 provider 下行为不同；`UnboundedConnectionRetries` 打开后断网会让 turn 无限等待（上限 60s/次、永不放弃），可用性换正确性；而 `err.retry_delay()` 的退避曲线落在 `codex_protocol::error`（本阶段未抓），**曲线形状不可证**。

---

## 轴 7 · 权限与沙箱（approval 模式、平台沙箱机制）

### 机制

**1) 三态判定 + 五种 approval 策略**

【源码】`safety.rs`：

```rust
pub enum SafetyCheck { AutoApprove, AskUser, Reject { reason: String } }     // :18-23
match policy {
    AskForApproval::Never | AskForApproval::OnRequest | AskForApproval::Granular(_) => { /* 继续看能否自动放行 */ }
    // TODO(ragona): I'm not sure this is actually correct? ...
    AskForApproval::UnlessTrusted => { return Ok(SafetyCheck::AskUser); }    // :80-88
}
```

`UnlessTrusted` 上挂着一条作者自疑的 TODO（:83-84）—— 与官方文档「`approval_policy = "untrusted"` 已退休」的口径呼应，但**源码里枚举仍然保留**。

**2) patch 安全判定：逐路径 + 沙箱可用性两重门**（:95-125）

```rust
if is_write_patch_constrained_to_writable_paths(action, matching)?
    && (matches!(permission_profile, PermissionProfile::Disabled | PermissionProfile::External { .. })
        || sandbox_available)
{ AutoApprove }
else if rejects_sandbox_approval { Reject { reason } }
else { AskUser }
```

配合注释（:102-105）：「即使 patch 看起来被限制在可写路径内，路径也可能是指向外部文件的硬链接，所以仍要在沙箱里跑 `apply_patch`」。

`is_write_patch_constrained_to_writable_paths`（:146-180）逐条 change 检查 `can_write_path`；**全盘写策略直接 `return Ok(true)`**（:150-157）——这正是 Overpatch 类问题所在的判定面，0.177.1 已是「逐路径 + 全盘特判」。

**3) 平台沙箱：三套实现，无 Landlock**

【源码】`codex-rs/sandboxing/src/lib.rs:1-16`：

```rust
#[cfg(target_os = "linux")] mod bwrap;
mod denial; pub mod linux; mod linux_pid_namespace; #[cfg(unix)] mod linux_policy;
mod manager; pub mod policy_transforms; mod sandbox_integrity;
#[cfg(target_os = "macos")] pub mod seatbelt;
mod spawn; mod terminal_queries; mod violation; mod windows; mod windows_mxc;
```

对应文件（同 commit）：
- macOS：`seatbelt.rs`（40 729 B）+ `seatbelt_base_policy.sbpl`（3 910 B）+ `seatbelt_network_policy.sbpl`（1 145 B）+ `seatbelt_daemon.rs`
- Linux：`bwrap.rs`（16 304 B）+ `linux.rs` + `linux_policy.rs` + `linux_pid_namespace.rs`
- Windows：`windows.rs` + `windows_mxc.rs`，实际实现在外部 crate `codex_mxc_sandbox`（`pub use codex_mxc_sandbox::CODEX_WINDOWS_MXC_ARG1;`）+ `codex_windows_sandbox`
- 策略变换：`policy_transforms.rs`（25 181 B）、`manager.rs`（32 945 B，`get_platform_sandbox` 的宿主）
- 违规上报：`violation.rs` 定义 `FileSystemSandboxViolation` / `NetworkSandboxViolation` / `SandboxViolationBackend`

> **冲突（以源码为准）**：00c §3-12 把「Linux 用 Landlock/seccomp」列为待核验。源码里**没有任何 landlock 实现文件**，Linux 路径明确是 `bwrap` + `linux_policy`；早期 `docs/sandbox.md` 里的 Landlock 只是「容器内 sandbox 可能不工作，因为宿主没暴露 Landlock/seccomp」这一条的**降级提示**。结论：**Landlock 不是 Codex 的 Linux 沙箱实现**。

**4) 沙箱只覆盖被 spawn 的命令**

【源码】`spawn_process` / `SpawnRequest` / `SandboxCommand`（sandboxing/src/lib.rs 的 re-export，:60-66 区段）——沙箱是「按命令包裹」的 API，不是全局进程隔离。这与 00c H3（MCP 不受 Codex 沙箱约束）在源码层一致：**没有沙箱包裹的调用就没有沙箱**。

### 代价
**代价**：三套平台实现 + 三套失败模式（seatbelt SBPL / bwrap userns / Windows MXC）各自演进，`policy_transforms.rs` 25 KB、`manager.rs` 33 KB 的策略合成逻辑几乎是半个产品；而且判定面越细（逐路径、全盘特判、硬链接顾虑），就越容易出现「某个边界没想到」的授权缺口——Overpatch 就是这个面上的历史伤。

---

## 轴 8 · 子代理与任务分解

### 机制

**1) 子代理 = 一个命名空间下的工具集**

【源码】`tools/multi_agent_tool.rs:19-20`：

```rust
pub const MULTI_AGENT_V2_NAMESPACE_DESCRIPTION: &str =
    "Tools for spawning and managing sub-agents.";
```

【源码】`multi_agent_v2_handler`（:23-80）把 catalog 提供的 schema 覆盖叠加到 handler 自带的 spec 上，并且**限制可覆盖范围**：

```rust
if tool.name == "spawn_agent" && let Some(catalog) = parameters.properties.as_mut() {
    // Catalog overrides cannot enable the selector or require it.
    if let Some(schema) = properties.remove("environment_ids") { catalog.insert(...) } else { catalog.remove(...) }
    if let Some(tier) = properties.remove("service_tier") && catalog.contains_key("model") { ... } else { catalog.remove("service_tier") }
    if let Some(required) = parameters.required.take() {
        required.retain(|name| name != "environment_ids" && (name != "service_tier" || catalog.contains_key(name)));
    }
}
```

读出来的事实：`spawn_agent` 的参数面包含 **`model` / `service_tier` / `environment_ids`**；catalog 可以覆盖默认值，但**不能把 selector 变成必填**。

**2) 角色（custom agent）注入的是 developer_instructions**

【源码】`agent/role.rs`：

```rust
struct AgentRoleOverrides { developer_instructions: Option<String> }      // :34-35
pub(crate) async fn apply_role_to_config(...)                              // :48
...
if let Some(instructions) = &overrides.developer_instructions {
    next_config.developer_instructions = Some(instructions.clone());       // :186-188
}
```

【源码】角色清单会渲染成一段文本供模型选择：`AgentRoles::build(user_defined_agent_roles)` / `format_role(name, declaration)`（:246-272）。

**3) 子代理的产物回流是「工具结果 + 通知碎片」**

【源码】context 层有 `inter_agent_message.rs` / `inter_agent_completion_message.rs` / `subagent_notification.rs` / `agent_message_board_notification.rs`（context/mod.rs:3, 30-31, 129），即子代理的完成/消息是通过**注入上下文碎片**回到父会话的，而不是返回一个结构化对象。

### 代价
**代价**：【推断】子代理是「工具调用 + 上下文碎片」的组合，编排逻辑（谁等谁、结果怎么合）散在工具 handler 与 fragment 里；`spawn_agent` 能做模型/档位选择，但**并发与深度上限不在这些文件里**（见文末），意味着限流可能在别处（客户端其它模块或服务端）——**客户端侧因此无法自证不会开爆**。（推翻条件：找到显式的全局并发/深度限制常量。）

---

## 轴 9 · 状态与记忆

### 机制

**1) 会话状态 = ContextManager + 重置令牌**

【源码】`state/session.rs`：

```rust
pub(crate) struct SessionState {                       // :75
    pub(crate) history: ContextManager,                // :90
    /// Cancels work bound to discarded history or a superseded Guardian evidence policy.
    pub(crate) history_reset: CancellationToken,       // :96
    ...
}
```

【源码】`replace_annotated_history`（:229-252）在替换历史时**取消 `history_reset`**：`std::mem::take(&mut self.history_reset).cancel();`（:251）——历史一换，所有绑在旧历史上的异步工作全部失效。这是「历史是唯一真相源」的强约束。

**2) ContextManager 的职责：token 记账 + 归一化 + 替换**

【源码】context_manager/history.rs 关键面：

| 方法 | 行 | 作用 |
|---|---|---|
| `token_info()` / `set_token_info()` / `set_token_usage_full(context_window)` | 695-794 | 记录真实 usage 与窗口大小 |
| `record_items(items, policy)` / `record_annotated_items` | 794-868 | 入历史时按 `TruncationPolicy` 截断 |
| `estimate_token_count(turn_context)` / `estimate_token_count_with_base_instructions` | 1073-1123 | 估算（含 base 指令开销） |
| `replace()` / `replace_annotated()` / `replace_compacted()` | 1124-1212 | 全量替换 / 压缩替换 |
| `drop_last_n_user_turns(n)` | 1212 | 回滚 |
| `normalize_history(input_modalities)` | 1426 | 按支持的模态清理 |
| `estimated_tokens_since_last_usage()` | 1416 | 增量估算（用于压缩阈值判断） |

【源码】`estimate_item_token_count` / `estimate_item_token_count_with_audio`（:1558-1562）—— **token 估算按 item 粒度**，且图片/音频单独计。

**3) 记忆：有界、双角色的上下文碎片**

【源码】`context/memory.rs`（全文 47 行）：

```rust
/// Memory-owned model context, capped below 10k tokens even for byte-heavy text.
pub enum MemoryContextFragment { ReadInstructions(String), ExtractionEvidence(String) }

impl ContextualUserFragment for MemoryContextFragment {
    fn role(&self) -> &'static str {
        match self { Self::ReadInstructions(_) => "developer", Self::ExtractionEvidence(_) => "user" }
    }
    fn body(&self) -> ContentItem {
        input_text(truncate_text(text, TruncationPolicy::Bytes(8_900)))
    }
}
```

即：**读记忆的指令是 developer、抽取出的证据是 user**，且按 **8 900 B** 硬截断（注释声称「capped below 10k tokens」）。

**4) 持久化在 ContextManager 之外**

【源码】`SessionState` 只持有内存态；持久化走 `codex_history::ResponseItemEnvelope`（:27-28）与 thread store（`session/rollout_reconstruction.rs` 存在，本阶段未细读）。`CompactHistoryMetadata`（compact.rs:82-90）里带 `compaction_response_id` / `compaction_model_hash` / `reviewer_compaction_hash` / `window_number`——**压缩是可审计、可复现的元数据事件**，不只是文本替换。

### 代价
**代价**：【推断】`history_reset` 的取消语义很硬——任何挂在旧历史上的异步任务会被静默中止（无回调、无错误号），调试时可能表现为「工作莫名消失」；token 记账同时存在「真实 usage」与「估算」两套数（695 vs 1073），阈值判断用估算、计费用真实，两者漂移时压缩时机就会抖动。（推翻条件：若下游对历史替换有显式的取消原因上报，则「静默」不成立。）

---

## 源码 × 文献：五处冲突（一律以源码为准）

| # | 00c 文献说法 | 0.177.1 源码 | 结论 |
|---|---|---|---|
| 1 | 2026-01 博客：`instructions` 字段 ← `model_instructions_file` 或模型自带 `base_instructions` | `Prompt` 与 `ResponsesApiRequest` **都没有 `instructions` 字段**；base 指令作为 `role=developer` 的 `input[0]` 注入（client_common.rs:26-48, client.rs:1321-1330） | 结构已变；`model_instructions_file` 的现行作用点本阶段未定位（见末清单） |
| 2 | 2026-01 博客：Codex **不使用** `previous_response_id`（为 ZDR + stateless） | 0.177.1 存在 `previous_response_id` 续跑路径、`NoPreviousResponseId` 原因枚举、以及 `responses_request_properties_mismatch` 的 9 类不可复用原因（client.rs:470-560, 2625-2713）；`store: false` 仍在（:1414） | 「请求不带状态」仍成立（store=false），但**续跑复用已引入**；博客描述的是当时状态 |
| 3 | 模型指南摘要（00c §3-4）：AGENTS.md **每个文件一条独立 user 消息** | 一条 user 消息，全部文件拼进同一 `text`；marker 固定 `# AGENTS.md instructions`，目录在正文 ` for {dir}`（user_instructions.rs:13-41, agents_md.rs:583-596） | **文档摘要错误，源码为准** |
| 4 | 00c §3-12：Linux 可能用 Landlock/seccomp | 无 landlock 文件；Linux 只有 `bwrap.rs` + `linux*.rs`（sandboxing/src/lib.rs:1-16） | Landlock 说法撤回 |
| 5 | 2026-01 博客：配置变更 → 追加一条新消息，不回改 | 追加仍在，但新增 `ResponseItem::ConfigurationUpdate` 并在**请求副本上折叠只留最后一条**（client.rs:1272-1289） | 机制更细一层；「不回改」仍成立 |

---

## 源码未覆盖 / 未能证实清单

| # | 未证实项 | 现状 | 下一步 |
|---|---|---|---|
| 1 | `model_instructions_file` 在 0.177.1 的落点 | `Prompt.base_instructions` 来自模型元数据；配置文件里的覆盖路径未在已抓文件中出现 | 需读 `core/src/config/` 与 `codex-home` 的 config 层 |
| 2 | `err.retry_delay()` 的退避曲线（是否指数/抖动） | 调用点明确（responses_retry.rs:115），实现不在已抓文件 | 需读 `codex-protocol/src/error*` |
| 3 | 并行工具调用的**并发上限** | `parallel_execution` 只看到 read/write 锁，未见 semaphore 或上限常量 | 需读 `tools/parallel.rs` 全文与 `manager` 侧 |
| 4 | 子代理的**并发/深度上限** | `spawn_agent` 参数里有 model/service_tier/environment_ids，未见 depth/concurrency 约束 | 需读 `agent/control.rs`、`app-server` 侧 |
| 5 | 工具结果 item 的完整字段（`models.rs` 149 KB 未抓） | 只根据 `format_exec_output_for_model` 反推文本骨架 | 需读 `codex-protocol/src/models.rs` |
| 6 | code mode（在 JS 里调工具）的端到端链路 | 只看到 `tools/code_mode.rs` 存在与 `ToolCallSource::CodeMode` 分支 | 需读 `code_mode_host.rs` + `tools/code_mode.rs` |
| 7 | 沙箱选择的具体决策（何时 bwrap / 何时降级） | `manager.rs` 33 KB 只看了 re-export 层 | 需读 `sandboxing/src/manager.rs` |
| 8 | 「无 turn 上限」是否全仓成立 | 仅在本阶段 53 个文件中 `max_turns` 零命中 | 全仓检索（含 app-server / 服务端）后再定论，**当前只能写「未见」** |
| 9 | `ConfigurationUpdate` 的写入侧（谁在追加） | 只看到请求侧折叠 | 需读 `session/turn_context.rs` 与 `session/session.rs` 的追加点 |
| 10 | 远程压缩 `/responses/compact` 的服务端实现 | 客户端只见到 `CompactionImplementation::Responses` 与不透明结果 | **不可得**（服务端闭源）——00c §3-3 保持「不可得」 |

---

## 附录 · 本阶段抓取清单（53 src + 3 md，commit `68bee04`）

**core/src**：`client.rs`、`client_common.rs`、`responses_retry.rs`、`safety.rs`、`agents_md.rs`、`agents_md_manager.rs`、`compact.rs`、`compact_remote_v2.rs`、`compact_token_budget.rs`、`event_mapping.rs`、`function_tool.rs`、`sandboxing/mod.rs`、`exec_policy.rs`、`state/session.rs`、`state/turn.rs`、`state/auto_compact_window.rs`、`context_manager/history.rs`、`session/turn.rs`、`session/turn_input.rs`、`session/turn_context.rs`、`agent/mod.rs`、`agent/role.rs`、`tasks/mod.rs`、`tasks/regular.rs`、`tasks/compact.rs`

**core/src/context**：`mod.rs`、`base_instructions.rs`、`user_instructions.rs`、`developer_instructions.rs`、`environments_instructions.rs`、`environment_context.rs`、`memory.rs`、`compaction_summary.rs`

**core/src/tools**：`mod.rs`、`router.rs`、`registry.rs`、`parallel.rs`、`orchestrator.rs`、`spec_plan.rs`、`sandboxing.rs`、`multi_agent_tool.rs`

**core/src/unified_exec**：`mod.rs`

**其它 crate**（11）：`codex-home/src/instructions/mod.rs`、`prompts/src/{lib,compact,model_instructions,permissions_instructions}.rs`、`prompts/src/permissions_instructions/{approval_instructions,writable_roots}.rs`、`context-fragments/src/fragment.rs`、`tools/src/{lib,responses_api}.rs`、`sandboxing/src/lib.rs`

**Markdown**（3）：`core/gpt-5.2-codex_prompt.md`、`prompts/templates/compact/prompt.md`、`prompts/templates/compact/summary_prefix.md`

> 抓取方式备注：本会话 `web_fetch` 对 `raw.githubusercontent.com` 与 `openai.com` 均返回 404（上游 fetch endpoint 故障，见 00c 备注），故全部改用 `curl -sSL` 直取原始文件；行号基于上述 commit 的原始文件，未做重排。临时文件已清理，仅保留本文件。
