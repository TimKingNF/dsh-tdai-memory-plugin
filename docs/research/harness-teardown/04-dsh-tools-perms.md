# 04 · dsh 工具协议 / 结果回传 / 并行 / 错误重试 / 权限沙箱 / 子代理（源码拆解）

> 拆解对象：`@deepseek-ai/dsh` **0.2.2-rc.5**，源码根 `<全局 npm root>/@deepseek-ai/dsh/`（下称 **`$D`**；本机路径已隐去用户名）。
> 插件源码在 **`$P` = `$D/node_modules/@deepseek-ai/`**；组合配置在 `$D/node_modules/@deepseek-ai/dsh-base/cordis.patch.yml`（下称 `base.patch`）与 `$D/node_modules/@deepseek-ai/dsh-web-app/cordis.patch.yml`（下称 `web.patch`），preset 在 `$D/node_modules/@deepseek-ai/dsh-web-app/presets/*.patch.yml`。
> 取数日期 2026-12-11。**只读**，未修改安装目录与仓库代码。所有 `file:line` 均为本机该版本实际行号。

**证据标记**：`[实证]` = 我读到的源码/配置原文；`[文档]` = `$D/docs/**` 自带的生成文档或手写文档（可能与代码滞后）；`[推断]` = 我基于前两者的推理，未在代码中直接读到。

---

## 一、结论摘要（10 行）

1. **工具不是"函数 + JSON schema"，而是"函数 + 规范化输出契约"**：`ToolDefinition = ToolSchema + output{schema, render, presentationMeta?} + execute`，body 只准返回无损 JSON 值，模型看到的文本由 `output.render()` 决定 —— 校验与渲染是两件事。`[实证]` `$P/dsh-tools/src/contracts.ts:14-40`、`$P/dsh-tools/src/pipeline.ts:545-575`
2. **模型的 tool schema 是白名单投影**：只出 `name/description/parameters/deferLoading` 四个字段；`execute/output/timeoutMs/isConcurrencySafe/present*` 结构上不可能泄漏到 wire。`[实证]` `$P/dsh-tools/src/schema.ts:641-646`
3. **结果回传是三层，不是一层**：① 执行期 —— token 计价超 `maxInlineTokens: 12500` 就整段**落盘 + 首尾保留 + locator 页脚**（spill）；② 压缩期 —— 超 `8192` **字符**（code point）按 `head 4096 / tail 1024` 剪中间；③ 上下文超 `80%` 窗口才整体摘要（保留 `16%` 尾部）。`[实证]` `base.patch:424-427`、`$P/dsh-spill-policy/src/index.ts:92-132`、`$P/dsh-compaction-tool-result-pruner/src/config.ts:10-14`、`$P/dsh-compaction-basic/src/types.ts:17-21`
4. **"8,192 字符剪裁"这条外部说法把层位搞错了**：它不是 executor 截断，是 compaction 期对 **surface 上已存在的 `tool/result` 事件**做 replace 剪枝；更早还有一层 token 级 spill 在跑。单位也不同（字符 vs token）。`[实证]` 同 ③
5. **并行是真并行，但默认保守**：一次 assistant 消息里的多个 `tool-call` 会组成 batch；只有工具**显式声明 `isConcurrencySafe() === true`** 才进并行池，其余是屏障；池上限 `DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10`（loop 配置可覆盖、batch 可 override、PTC 子调用另有 `maxParallelSubCalls: 10`）。`[实证]` `$P/dsh-tools/src/batch.ts:76-91`、`$P/dsh-agent-loop/src/constants.ts:6`、`$P/dsh-tool-executor-ptc/src/config.ts:13-16`
6. **结果顺序 = 调用顺序，且只在"连续有序"时提交**：`commitReady()` 只推进 contiguous 的 model-order slot；abort 时给未开始的 call 合成 `ABORTED_BEFORE_DISPATCH` 结果，保证日志可重放。`[实证]` `$P/dsh-tools/src/batch.ts:139-150`、`:271-280`
7. **工具不重试，重试发生在 LLM 请求层**：工具抛错/超时/被拒都变成一条 `isError` 的 `tool/result` 交给模型；`llm-retry` 只挂在 `agent/request-error` 上重发**模型请求**。超时是**协作式**的：只有声明 `timeoutMs` 且老实转发 `exec.signal` 的工具才有 deadline，pipeline 明确"不能硬杀同进程代码"。`[实证]` `$P/dsh-tool-call-timeout-policy/src/index.ts:56-79`、`$P/dsh-llm-retry/src/index.ts:1-5`、`$P/dsh-agent-loop/src/agent.ts:556-566`
8. **权限链有六道闸，但默认组合只有三道真的在场**：executor 拒绝 / `tools/pre-execute` waterfall / `ctx.approval` / monotonic guards / 工具体内 escalate / 沙箱后端。**默认组合里没有任何插件在 `tools/pre-execute` 里发 `{kind:'ask'}`**（唯一生产者是未挂载的 `dsh-experimental-auto-review`），`tools.guard()` 也只有 3 个非默认包注册 —— 文档流程图上的 ask/guards 在 stock 组合里基本是**空转的层**。`[实证]` `$P/dsh-tools/src/pipeline.ts:200-226`、`$P/dsh-experimental-auto-review/src/index.ts:715`、全包 `tool*/guard(` 扫描
9. **子代理的结果不走 tool result，走 user message**：`subagent` 工具的返回值只是 `{kind:'activation', name}` → 文本 `started subagent X`；真正的结果是后台以 `source.kind='subagent-settled'`、`form='notice'` 的 **user 消息**异步投递给父级，内容仅为子代理**最后一条 assistant 文本** + stopReason（+ 可选结构化结果）。中间步骤与工具输出全部丢弃。`[实证]` `$P/dsh-tool-subagent/src/index.ts:261-273`、`$P/dsh-subagent/src/activation.ts:148-160`、`$P/dsh-subagent/src/continuation-messages.ts:141-176`
10. **`nextAction` 在 dsh 核心里不存在**（全仓 grep 0 命中）。dsh 的错误编码是 `{ content, isError, error:{ message, info?:{name, code} } }`，下一步靠**正文里的人类可读句子**（如 escalation hint、"stop and explain instead of working around it"）承载。本仓库 `ops_*` 工具的 `nextAction` 是插件自造的，不能当 dsh 概念用。`[实证]` `$P/dsh-tools/src/pipeline.ts:719-726`、`$P/dsh-sandbox/src/escalation.ts:121-123`

---

## 二、工具 DSL 与注册表

### 2.1 `ToolDefinition`：规范化输出契约（本机与"函数+schema"叙事的最大差异）

```ts
interface ToolDefinition extends ToolSchema {   // name / description / parameters
  readonly output: ToolOutputDefinition          // { schema, render, presentationMeta? }
  execute(args: unknown, exec: ToolRunContext): Promise<unknown>   // 只准返回无损 JSON 值
  projectContent?(exec, result): ContentBlock[] | undefined
  finalizeContent?(exec, result): ContentBlock[] | undefined
  timeoutMs?: number
  isConcurrencySafe?(args): boolean
  presentCall?(args): ToolCallView | undefined
  presentResult?(args, result): ToolResultView | undefined
}
```
`[实证]` `$P/dsh-tools/src/contracts.ts:17-40`（`ToolOutputDefinition` 与 `ToolDefinition` 定义）、文档对照 `$D/docs/subsystems/tools.md:11-103`。

三段职责被**强制分离**：

| 段 | 谁负责 | 代码点 |
|---|---|---|
| 参数校验 | `defineTool` 生成的 wrapper，失败抛 `ToolArgsError`(`INVALID_ARGS`) | `$P/dsh-tools/src/schema.ts:462`、`:600` |
| 返回值校验 | registry：`snapshotJsonValue` → `validateJsonSchemaValue(tool.output.schema)` → `deepFreeze`，失败抛 `ToolOutputError`(`INVALID_TOOL_OUTPUT`) | `$P/dsh-tools/src/pipeline.ts:545-549`、`$P/dsh-tools/src/contracts.ts:328-333` |
| 模型可见文本 | 工具自己的 `output.render(args, value)` | `$P/dsh-tools/src/pipeline.ts:550-556` |

**代价**：写一个工具至少要写两份 schema（parameters + output），且 output 必须是"无损 JSON"（`undefined`/`NaN`/函数/循环引用都会被 `snapshotJsonValue` 判成 `INVALID_TOOL_OUTPUT`）。好处是 `tools/post-execute` 策略可以**替换 value 后重新渲染**，而不必撒谎改文本（见 `$P/dsh-tools/src/pipeline.ts:516-527`）。

**代价的另一面**：`execute` 收到的 `args` 是 `deepFreeze(detached)` 后的快照（`$P/dsh-tools/src/pipeline.ts:154-158`），工具**不能**改自己收到的参数对象 —— 想"修正参数再执行"必须自己拷贝。

### 2.2 schema DSL

统一词汇 `ValueSchemaSpec`：`string/number/integer/boolean/null/array/object/json/oneOf`，标量支持 `enum`/`const`；object 节点必须显式声明 `additionalProperties`；参数根是**隐式开放 object**，每个属性的 `required: true` 是注解而非 JSON Schema 的 `required` 数组。`[实证]` `$D/docs/subsystems/tools.md:108-159` + `$P/dsh-tools/src/schema.ts`。

**代价**：`InferValue` 只精确到 16 层容器，超过就退化成 `JsonValue`；深层嵌套工具的 TS 类型会悄悄变成 `any`-like（`$D/docs/subsystems/tools.md:144-157`）。

### 2.3 注册表结构：Scope 分层 + 名字唯一 + 限制集

```
ToolsService
├─ layers: ScopedLayers<ToolLayer>      // global + 每个 agent scope 一层
│    └─ ToolLayer { tools: NamedEntries<ToolRegistration>, restrictions: AnonymousEntries }
├─ guards: ScopedLayers<GuardLayer>
└─ root/scoped: Registration { executor }
```
`[实证]` `$P/dsh-tools/src/index.ts:99-118`。

- **重名 = 抛错**（同层内）：`NamedEntries` 的构造器就把错误消息写死成"tool X is already registered"（`$P/dsh-tools/src/index.ts:68-70`）。
- **跨层 = 就近遮蔽**：`view()` 先铺 inherited，再让本 scope 的注册覆盖同名项（`$P/dsh-tools/src/index.ts:199-227`）。scoped 注册**豁免** restriction（`:219-225`、`:165`）。
- **`run_code` 永久保留**给 PTC 传输，任何时候都不可注册/遮蔽（`$P/dsh-tools/src/index.ts:145-147`；restriction 里点名它也报错 `:176-178`）。
- **`ToolRestriction`**（allow/deny）只作用于"继承来的工具"，必须带 scope 调用，空 filter 直接抛错（`$P/dsh-tools/src/index.ts:162-189`）。
- **`when` 条件 → step 级 admission**：`resolve()` 每个 step 跑一次，返回的 `ResolvedToolSet` 决定该 step 的声明、executor 分节与整批调用（含 PTC 子调用）；没有 set 时条件注册**一律不可执行**（`$P/dsh-tools/src/index.ts:251-255`、`:264-297`）。

**代价**：`when` 是"每步一次异步求值"，一个慢条件会拖慢整个 step 的准备（`signal.throwIfAborted()` 只保证可取消，不保证快）。另一个代价是**条件工具的错误是 step 级失败**而不是工具级失败（`ToolActivationError`，`$P/dsh-tools/src/contracts.ts:140-147`）。

### 2.4 model-facing 投影：白名单而非黑名单

```ts
export function projectToolSchema(definition: ToolDefinition, detachParameters: boolean): ToolSchema {
  const { name, description, parameters, deferLoading } = definition
  ...
  return { name, description, parameters: detached, ...deferLoading === true ? { deferLoading } : {} }
}
```
`[实证]` `$P/dsh-tools/src/schema.ts:641-646`；`schemas()` 在构建请求时调用（`$P/dsh-tools/src/index.ts:316-318`）。

**代价**：`detachParameters=true` 是**深拷贝**，每个请求、每个工具都要快照一遍参数 schema —— 工具多、schema 大时是每步固定成本（`[推断]`：这可能就是外部审计量到的 static prefix 里工具段的主要来源，但我没有量 token，不断言）。

### 2.5 executor seam：原生 vs PTC

`ToolExecutor` 只有两个方法：`describe(tools) → {schemas, knownNames}` 与 `execute(batch)`；每个 scope **只允许一个** executor，卸载后该 scope 的选择变成"不可用"而不是回退到别的 executor（`$P/dsh-tools/src/index.ts:325-350`、`:357-367`；`ToolExecutorUnavailableError` 见 `$P/dsh-tools/src/executor.ts:97-101`）。

- native：`$P/dsh-tool-executor-native/src/index.ts:11`（`maxParallel` 默认 `() => 10`）、`:16`（`projectToolSchema(definition, false)`）、`:20`。
- PTC：`$P/dsh-tool-executor-ptc/src/index.ts:31`、`:61`；子调用预算 `maxSubCallsPerMinute: 1024` / `maxParallelSubCalls: 10`（`$P/dsh-tool-executor-ptc/src/config.ts:13-16`）。PTC 的 `run_code` 与其次级调用**都走同一条 pipeline**，子调用 `tool/ptc-dispatch` 记录、拒绝以"绑定拒绝"返回、且**不带 additionalContexts**（$D/docs/tool-execution-pipeline.md:64）。

**代价**：`tools.mode` / `maxParallelSubCalls` 这两个旧配置项已被 `z.never()` 钉死（`$P/dsh-tools/src/index.ts:101-104`），老 profile 写了这两个键会直接加载失败 —— 是"响亮失败"的设计，但升级会痛。

---

## 三、结果怎样回到模型上下文

### 3.1 一次成功调用的完整链路（`[实证]`）

```
tool.execute() → 值
  → snapshotJsonValue + validate(output.schema) + deepFreeze        pipeline.ts:545-549
  → output.render(args, value) → ContentBlock[]                     pipeline.ts:550-556
  → output.presentationMeta?(args, value) → meta                    pipeline.ts:557-566
  → ToolExecutionSuccess { isError:false, value, content, meta? }    pipeline.ts:568-574
  → projectContent?(exec, result)  ← 工具自己"预置内容"              pipeline.ts:355-360
  → tools/post-execute waterfall（accept|block|replace）             pipeline.ts:494-533
  → finalizeContent?(exec, result)  ← 最后一次只改 content            pipeline.ts:398-404
  → materializeFinalResult（lossless 快照 + deepFreeze）             pipeline.ts:599-614
  → tools/result 同步通知（冻结后的权威结果）                        pipeline.ts:407-426
  → session.append('tool/result', { message: ToolResultMessage, error?.info?, meta? })
                                                                    batch.ts:252-266
```

`ToolResultMessage` 的形状是 `{ role:'tool', toolCallId, content, isError, source:{kind:'tool', callId} }`（`$P/dsh-llm/src/message.ts:288-307`）。

**请求侧如何还原**：session 的 **surface** 是请求历史的唯一来源，每个 surface 事件通过 `deriveEventMessage()` 派生一条消息；`tool/result` 直接返回 `event.data.message`（`$P/dsh-session/src/surface.ts:120-150`、`:713-717`）。

**代价**：模型看到的 content 与"工具返回的值"是两个东西，中间的 `projectContent → post-execute → finalizeContent` 三段都可能改文本。要追"模型到底看到了什么"，只能看 `tool/result` 事件里的 `message`，不能看工具代码。

### 3.2 错误结果走**同一条**编码（这点很重要）

```ts
function toolErrorResult(error, info = errorInfo(error)) {          // pipeline.ts:719-726
  const message = toolErrorMessage(error)
  return { content:[{type:'text', text:`Error: ${message}`}], isError:true,
           error:{ message, ...info ? { info } : {} } }
}
```
- `errorInfo()` 只对 `HarnessError` 取 `{name, code}`；普通 `Error` 抛出来**只有 message、没有 code**（`$P/dsh-tools/src/pipeline.ts:689-696`）。
- `toolErrorMessage()` 是 total 函数：`Error.message` → 带 `message` 属性的对象 → `String()` → `<unprintable thrown value>`（`$P/dsh-tools/src/pipeline.ts:656-670`）。
- 工具错误**照常过 `post-execute`**（"Tool and unknown-tool failures still receive post-execute"，`$P/dsh-tools/src/pipeline.ts:295-301`），只有**pipeline 自身**的失败才是 final（`final-result`，跳过 post-execute）。

**代价**：错误结果的正文前缀被写死成 `Error: `，且 `isError` 的 content 与 success 的 content 是**同一类型**（`ContentBlock[]`）。模型无法从结构上区分"工具说我错了"和"运行时说工具崩了"；唯一的结构差异是 `error.info.code` 在不在。这也意味着后置策略可以改写错误文本（`block` 分支，`pipeline.ts:500-508`），日志里能追溯但没有"原始错误"的第二份副本。

### 3.3 三个"可以改内容"的点，顺序不可换

| 顺序 | 钩子 | 谁能改 | 代码点 |
|---|---|---|---|
| 1 | `projectContent` | 工具自己（execution-prepared content） | `pipeline.ts:355-360`、契约 `contracts.ts:50` |
| 2 | `tools/post-execute` waterfall | 任意插件；`accept` 可换 `content`/`value`，`block` 变 `isError`，两者都能挂 `additionalContexts` | `pipeline.ts:494-533` |
| 3 | `finalizeContent` | 工具自己，**只能改 content**，且对"绕过 post-execute 的 pipeline 失败"也会被调用 | `pipeline.ts:398-404`、契约 `contracts.ts:62` |

**代价**：`post-execute` 的 `accept` 不允许同时给 `value` 和 `content`（`pipeline.ts:509-511`），也不允许替换**失败**结果的 value（`:517-519`）。这些是刻意的"不许反悔"约束，但插件作者很容易撞上（错误是 `TypeError`，会变成一条 `isError` 结果给模型，不是抛给宿主）。

### 3.4 三层"变小"，各管一段

#### (a) 执行期：token 预算 + 落盘（spill）
`base.patch:424-427` 挂 `spill-policy`，`maxInlineTokens: 12500`。逻辑在 `$P/dsh-spill-policy/src/index.ts:92-132`：
- 用真实计价（文本用 `estimateContent`，图片用 `llm.imageRequestPricing` 的 visualTokens + 描述文本）求和（`:58-76`）；
- 超预算 → `spillStore.saveText({ owner:{sessionId}, source:{kind:'tool', toolName, callId, label}, suggestedName:'<tool>.txt', content: fullText })`（`:100-107`），得到 `SpillRef`（locator + 字节数 + 检索指引）；
- 保留 head + `\n\n[...]\n\n` + tail，末尾再挂一行 notice（`:115-127`）；
- `spillStore` 缺失 / 无图像计价 / 任何异常 → **`warn` 后保留 inline**（`:128-131`）。
- 排除项：`exec.name === 'read'` 不处理（`:136`）；纯文本 PTC 子调用走另一条 `tools/ptc-dispatch-log`（`:139-140`、`:153-156`）。

**代价**：① 溢出是**静默降级** —— 没有 spillStore 时模型完全不知道结果被截过（只有宿主日志一行 warn）。② `maxInlineTokens` 是**部署级**常量，会话/模型不可调；12,500 token 对 32K 上下文模型是 39%，对 128K 是 10%，同一份配置在两端都"不对"。③ notice 里带的是宿主文件路径，模型需要再来一次 `read` 才能拿到全文 —— 多一轮往返。

#### (b) 压缩期：字符剪枝（pruner）
`base.patch:435-438` 与 `standard.patch.yml:83-88` 都配了同一组值：`thresholdChars: 8192, headChars: 4096, tailChars: 1024`（默认常量同值，`$P/dsh-compaction-tool-result-pruner/src/config.ts:10-14`）。
- 单位是 **Unicode code point**，且**只数 text block**（`$P/dsh-compaction-tool-result-pruner/src/index.ts:68-74`）→ 图片、附件块计 0。
- 只在 `pruneSession()` 里对**当前 surface 的 `tool/result` 节点**生效，用 `surfaceOp: {op:'replace'}` 替换，并在前面紧跟一条 `compaction/prune` 影子计价事件（`$P/dsh-compaction-tool-result-pruner/src/index.ts:136-182`）。
- 保留中间文本顺序、按 code point 切（不会劈开代理对，但可能劈开 grapheme cluster，文档自陈：`:76-82`）。

**代价**：① **7,500 字符 ≈ 2k token 量级**，而 spill 的阈值是 12,500 **token** —— 两个预算不同量级、不同单位，谁也不管谁；一个 8k token 的结果会先被 spill 落盘（12.5k token 以下不落），然后在压缩期又被 8192 字符剪一次 —— 两道闸各剪一刀，且剪法不同（一刀落盘带页脚，一刀插 `[... tool result middle pruned ...]`）。② 剪枝发生在压缩期，**不剪当时**：一个巨型结果在剪枝前的那几步里是完整躺在上下文里的。③ 纯图像结果永远不会被 pruner 处理（只数 text），只能靠 spill 的图片计价。

#### (c) 上下文压力：整体摘要
`thresholdRatio` 默认 `0.8`、`retainRatio` 默认 `0.16`、`headroomTokens` 默认 `65536`（`$P/dsh-compaction-basic/src/types.ts:15-25`；压力判定 `$P/dsh-compaction-basic/src/index.ts:342-364`）。

**代价**：0.8 是**窗口比例**不是绝对余量，所以"什么时候压缩"随模型窗口变化；同一份配置在 128K 与 32K 上是两种行为。`compactionRetries` 默认 1（`types.ts:31-32`），压不到阈值以下就会报"no safe compaction range"（`index.ts:356-360`）。

### 3.5 additionalContexts：挂在 batch 之后，不夹在结果之间

`ToolBatchResult.additionalContexts` 由 `BatchSettlement.commit()` 按 model order 收集（`$P/dsh-tools/src/batch.ts:267-268`），agent loop 在**整批结束后**把它们追加进 `inbox('next-step')`（`$P/dsh-agent-loop/src/agent.ts:600-602`；异常路径 `:605-608` 用 `error.partial.additionalContexts` 补救）。

**代价**：模型看到的是"所有 tool result（按调用序）→ 再一条 user 消息（含所有 deferred context）"。**逐 call 的上下文对齐被有意放弃**（$D/docs/tool-execution-pipeline.md:26、`:64`），因为要保持 call/result 相邻（PTC 子调用干脆完全不带 additionalContexts）。想"这个提醒只属于第 3 个工具结果"在协议上做不到。

### 3.6 是否"原样回放"

- 日志本身**无损**：`materializeFinalResult` 用 `snapshotJsonValue` + `deepFreeze`，非无损数据直接抛 `TypeError`（`$P/dsh-tools/src/pipeline.ts:599-614`、`:681-687`）。
- 但**模型看到的不是原样**：spill 与 prune 都是 surface `replace`，都记 `sourceEventSeqs` 指向被替换的节点（`$P/dsh-compaction-tool-result-pruner/src/index.ts:160-171`），所以可回溯，但默认历史里只剩替换后的版本。
- 状态：**`[实证]` 可回溯、不等原样回放**。给对比稿的口径建议：dsh 是"append-only 日志 + 可替换 surface"，不是"日志即上下文"。

---

## 四、一次响应里的多个 tool_call：并行、并发度、顺序

### 4.1 允许一批多个调用
assistant 消息里所有 `type === 'tool-call'` 的块被一起收集成 batch；**零个**即 step 完成（`$P/dsh-agent-loop/src/agent.ts:589-593`）。这是 dsh 的 loop 终止判据 —— 只看有没有 tool-call，没有阶段概念。

### 4.2 分类：只有严格 `true` 才并行
```ts
executionMode(exec): ToolExecutionMode {
  const tool = this.resolveExecution(...)
  if (!tool?.isConcurrencySafe) return { kind: 'exclusive' }
  try { return tool.isConcurrencySafe(exec.arguments) === true ? { kind:'parallel' } : { kind:'exclusive' } }
  catch { return { kind: 'exclusive' } }
}
```
`[实证]` `$P/dsh-tools/src/pipeline.ts:106-115`；契约上的语义"只有 `true` 才 opt in；省略、抛异常、非 `true` 返回、非法 `defineTool` 参数一律 exclusive"（`contracts.ts:71-84`，据 `$D/docs/subsystems/tools.md:71-84`）。

**默认组合里声明了并行的工具**（`[实证]` 全包 grep）：`read`、`read_image`、`glob`、`grep`、`job_*`（一个）、`office_render`（`convert`/`recalculate` 是 `false`）、`schedule_*`（两个）、`session_query` 系、`list_agents`、`subagent`、`subagent_fork`、team 工具、cordis 工具。写类工具（`write`/`edit`/`bash`/`apply_patch`/`todo_write`）**全部 exclusive**。

### 4.3 并发度
| 层 | 值 | 代码点 |
|---|---|---|
| loop 配置默认 | `DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10` | `$P/dsh-agent-loop/src/constants.ts:6`；schema 默认 `$P/dsh-agent-loop/src/index.ts:294-295` |
| 每批 override | `ToolBatchInput.maxParallelToolCalls`（正整数，否则 `RangeError`） | `$P/dsh-tools/src/executor.ts:27`、`$P/dsh-tools/src/batch.ts:56-58` |
| native executor 自身默认 | `() => 10` | `$P/dsh-tool-executor-native/src/index.ts:11` |
| PTC 子调用 | `maxParallelSubCalls: 10`、`maxSubCallsPerMinute: 1024` | `$P/dsh-tool-executor-ptc/src/config.ts:13-16` |
| 子代理深度 | `maxDepth` 默认 `1` | `$P/dsh-subagent/src/index.ts:196` |

**代价**：10 这个数同时出现在三处（loop、native executor、PTC 子调用）而**互不联动**；改 loop 的配置不会改 PTC 的子调用并发，也不会改 native executor 的兜底值（后者只在 `input.maxParallelToolCalls` 缺席时生效，而 agent loop 永远会传，见 `agent.ts:594-598`）→ 实际上 native executor 的 `()=>10` 是死默认，PTC 的 `10` 是真约束。

### 4.4 调度：滚动池 + 屏障，栅栏处重新分类
- 组切分：`mode === 'parallel' ? planned.slice(next) : [first]`，每次循环重读 `executionMode`（`$P/dsh-tools/src/batch.ts:76-85`）。
- 池内：`inFlight.size < maxParallel` 才继续起新 call；起之前**再判一次**，如果后续调用被重新分类成 exclusive 就 `break`，留给下一个屏障（`:186-201`）。
- 起 call 前先 `settlement.start(block)` 写 `tool/call` 事件（**执行前**记录，`:157`、`:243-250`）。

**代价**：`prepare`（pre-execute waterfall + approval）**是串行 await 的**（`fillPool` 里 `await startCall(...)` → `await pipeline.prepare`），只有 `dispatch`/body 才重叠（注释自陈：`batch.ts:203-205`）。所以"并行"的粒度是**执行**而不是**准备**：一个需要审批的调用会把后面所有调用的准备一起堵住。

### 4.5 顺序与对齐（dsh 这块做得最干净的一处）
- `commitReady()` 只从 `committed` 位置开始，遇到 `undefined` slot 就停 → **只按 model order 连续提交**（`$P/dsh-tools/src/batch.ts:139-150`）。
- `inFlight` 用 `Promise.race` 收最早完成的，但**提交**仍按序（`:208-218`）。
- 结果数组顺序 = 输入 call 顺序（`ToolExecutor.execute` 契约："Return one outcome per input call in input order"，`$P/dsh-tools/src/executor.ts:73-85`）。
- 取消：abort 后未开始的 call 得到合成结果 `Error: tool call aborted before dispatch`，`error.info = {name:'AbortError', code:'ABORTED_BEFORE_DISPATCH'}`（`:271-280`、`$P/dsh-tools/src/contracts.ts:268`），保证 `tool/call` 与 `tool/result` 一一配对。

**代价**：**队头阻塞**。一个慢的并行调用会卡住它后面所有已经完成的调用提交（因为它们只能等 `committed` 推进）。10 路并行里第 1 个调用慢 30s，第 2-10 个的结果就都在内存里躺着不落日志、不进模型。这是"顺序严格"换来的确定性代价。

### 4.6 批内失败：整批抛，但已提交的不回滚
批次内部异常 → `ToolBatchExecutionError(error, settlement.result())`（`$P/dsh-tools/src/batch.ts:93-95`、`$P/dsh-tools/src/executor.ts:89-94`）；agent loop 把 partial 的 additionalContexts 补进 inbox 后 **`throw error.cause`**（`$P/dsh-agent-loop/src/agent.ts:604-609`）。

**代价**：step 直接失败，模型**这一次**看不到已经成功的那几个结果（虽然它们在日志里）。要恢复只能下一轮重新请求，模型此时不知道自己已经拿到过什么 —— 这是"内部失败"与"工具失败"被区别对待的后果（工具失败是 result，内部失败是 throw）。

---

## 五、错误 / 超时 / 沙箱拒绝，以及"谁重试"

### 5.1 三种失败，三种形态

| 失败 | 形态 | 是否重试 | 代码点 |
|---|---|---|---|
| 工具 body 抛错 | `isError` 结果，content=`Error: <msg>`，`error.info` 仅当 `HarnessError` | **否**（runtime 不重试） | `pipeline.ts:285-292`、`:719-726` |
| 超时（声明了 `timeoutMs`） | `isError` 结果，`Error: tool call timed out after Nms`，`info.code = 'TOOL_TIMEOUT'` | **否**；工具自己应观察 `exec.signal` | `$P/dsh-tool-call-timeout-policy/src/index.ts:24`、`:39-47` |
| 沙箱拒绝 | `isError` 结果，正文含 `[sandbox: file access denied under <mode> mode]`，结构码 `FS_SANDBOX_DENIED` 或 bash 侧 denial 分类 | **否**；模型可**同一 turn 内**带 `sandbox_permissions` + `justification` 重试一次（走审批） | `$P/dsh-fs-sandbox/src/index.ts:160-176`、`$P/dsh-tool-fs/src/sandbox.ts:146-155` |

### 5.2 超时是"协作式"的，不是"杀掉"
`timeout-policy` 是 `tools/execute` 的 **around wrapper**：拿 `ctx.tools.get(name).timeoutMs`，没声明就直接 `next()`；声明了就 `deadline(exec.signal, timeoutMs, TOOL_TIMEOUT)`，把派生 signal 换进 `exec` 再 `next()`，最后**只在自家定时器赢的情况下**替换结果（`$P/dsh-tool-call-timeout-policy/src/index.ts:56-79`）。

契约层面写得很清楚：`execute` "Async work must observe or forward `exec.signal` ... the executor preserves caller cancellation ... but it **cannot hard-kill same-process code**"（`$D/docs/subsystems/tools.md:30-40`）。

**代价**：① 不转发 signal 的工具 = **永不超时**，一个死循环插件能挂死整个 step，只能重启进程。② `bash` 工具**没有**声明 `ToolDefinition.timeoutMs`（全包 grep 只在参数里有 `timeoutMs`），它靠自己的 `timeoutMs` 参数 + shell 侧超时 —— 也就是"超时"这件事对 bash 是**模型可控**的（`$P/dsh-tool-bash/src/index.ts:84`、`:518`），模型可以把 timeout 设成 1 小时。③ 超时后结果被替换，但工具 body 可能仍在自己跑（`deadline` 只说"到达 quiescence 才返回"，没保证 body 停了）。

### 5.3 取消：三态，靠 `fuseToolSignals`
- `ABORTED_BEFORE_DISPATCH`：body 没开始。
- `ABORTED`：body 已开始，settle 后成功结果被改成 abort（`pipeline.ts:245-252`、`:282-284`）。
- 未分类的取消（`error === signal.reason` 或 `name==='AbortError'` 且不是 `HarnessError`）保留 message 并补 `ABORTED` 身份；`HarnessError` 与其他错误原样保留（`:263-293`、`:704-712`）。
- `fuseToolSignals` 把 caller signal 与 wrapper 替换后的 signal 融合成一个 dispatch-scoped signal，settle 时移除监听（`:737-760`）。

**代价**：`exec.signal` 是**可被 wrapper 替换**的（`timeout-policy` 就这么干），工具作者必须每次从 `exec.signal` 读，而不能在闭包里缓存旧 signal —— 这里踩坑会表现为"取消不生效"。

### 5.4 谁重试：只有 LLM 请求
`llm-retry` 是一个挂在 `agent/request-error` 扩展点上的策略执行器：`retryPolicy` 由**provider 配置**提供，插件本体没有配置（`$P/dsh-llm-retry/src/index.ts:1-5`、`:26-42`）。loop 侧：`agent/request-error` 返回 `{kind:'retry'}` 就 `continue` 重发请求，否则 `throw LlmError.fromFailure(...)`（`$P/dsh-agent-loop/src/agent.ts:555-568`）。

**代价**：工具失败与模型请求失败的处理**完全不对称** —— 前者永远交给模型判断，后者由策略静默重试并记 `retry/*` 事件。模型看不到"我刚才那次请求被重试了 3 次"，只能看到最终结果；成本上则是 3 次输入 token。

### 5.5 沙箱拒绝的编码（模型可见原文）
- fs：`cannot write "<path>": file access denied under read-only mode` / `... workspace-write mode`，`code = FS_SANDBOX_DENIED`（`$P/dsh-fs-sandbox/src/index.ts:160-176`）。
- 工具层映射后正文变成两行：`[sandbox: file access denied under <mode> mode]` + `[sandbox: escalation available — retry this exact operation once with sandbox_permissions (the narrowest wider mode that suffices) + justification; the approval prompt asks the user]`，且**保留** `FS_SANDBOX_DENIED` 码（`$P/dsh-tool-fs/src/sandbox.ts:146-155`；文案模板 `$P/dsh-sandbox/src/escalation.ts:108-123`）。
- bash 侧共用同一套 marker/hint 词汇（`$P/dsh-sandbox/src/escalation.ts:1-16` 自陈"one home keeps the two families from drifting apart"）。

**代价**：`FS_SANDBOX_DENIED` 只在工具**手动重包**成 `FsError` 时才保留 code —— 注释明说"`ToolRuntime` 只给 `HarnessError` 填 `result.error`，普通 `Error` 会把 code 剥掉"（`$P/dsh-tool-fs/src/sandbox.ts:139-146`）。任何第三方工具如果直接抛原生错误，模型/重试/观察者都拿不到结构码。

---

## 六、权限判据链：谁能拒、在哪一层拒

### 6.1 六道闸的**实际**顺序（`[实证]` `$P/dsh-tools/src/pipeline.ts:191-234`）

```
executor source.reject(name, nested)        → final-result（取消优先于它）  createExecution 128-176
  ↓ dispatch
tools/pre-execute waterfall(carrier, exec)  → allow | deny | ask | cancel    prepare 198-206
  ↓ ask
ctx.approval.request(...)                   → allowed-once | rejected | cancelled | unavailable   440-481
  ↓ allow
ctx.tools.checkGuards(exec)                 → 第一个 denial 赢（source 顺序：global → 各祖先 scope）  214-226 / 393-401
  ↓ dispatch
tools/execute waterfall（timeout 等 around）                                  dispatch 302-332
  ↓ body
工具体内：approveEscalation() → ctx.approval.request(...)  → 执行前问          escalation.ts:209-263
  ↓
沙箱后端执行期拒绝：fs provider `checkedTarget` / bash sandbox runner        fs-sandbox 156-178
```

注意两个反直觉点：
1. **approval 在 guards 之前**（`pipeline.ts:204-214`）—— 先问人，再跑单调 guard。文档也这么写："`ctx.approval` resolves asks before monotonic guards"（$D/docs/tool-execution-pipeline.md:64）。
2. **denial / approval 拒绝 / abort 都走 `post-result`，即还会过 `post-execute` 与 `finalizeContent`**；只有 pipeline 自己异常才 `final-result` 跳过（`pipeline.ts:344-348`）。

### 6.2 默认组合里哪些闸是真的在"守门"（负面结论，重要）

| 闸 | 默认组合是否有人用 | 证据 |
|---|---|---|
| executor `source.reject` | 没有（`ToolExecutionSource.reject` 只在测试/特殊 executor 传） | `pipeline.ts:17-25`，native executor 不传 source（`dsh-tool-executor-native/src/index.ts:13-14`） |
| `tools/pre-execute` 发 **ask** | **没有**。全安装包唯一生产者在 `$P/dsh-experimental-auto-review/src/index.ts:715`，默认不挂载 | 全包 grep `kind: 'ask'` |
| `tools/pre-execute` 发 deny | 只有 `tool-jobs`、`workspace-changes`、liveshare fork 守卫 | `dsh-tool-jobs/src/index.ts:286`、`dsh-workspace-changes/src/index.ts:179` |
| `tools.guard()` | 只有 3 个非默认包（liveshare / subagent structured / creation-recommendations） | `dsh-experimental-liveshare/src/host/fork-enforcement.ts:331`、`dsh-subagent/src/structured.ts:119`、`dsh-creation-recommendations/src/index.ts:129` |
| `ctx.approval` | 有，但**只在工具体内的 escalation** 里被调用（沙箱加宽） | `dsh-sandbox/src/escalation.ts:209-263` 调用方 `dsh-tool-fs/src/sandbox.ts:93-121` |
| 沙箱后端 | 有，`fs-sandbox` + `bash-sandbox` 是默认文件/进程边界 | `base.patch:239-257`、`:542-543` |

**结论（`[实证]`）**：stock 组合里 **approval 的唯一触发场景是"沙箱加宽"**（模型带 `sandbox_permissions` 重试）。不存在"写文件前先问用户"这种默认行为 —— `workspace-write` 下工作区内的写**不问**。

**代价**：① 文档流程图（$D/docs/tool-execution-pipeline.md:13-42）画出的 `pre → ask → approval` 主干，在 stock 组合里是**空转的层**；读文档会误判"批准发生在 pipeline 层"，实际在工具层。② 因为没有 guard，`permission-presets` 只能是"sandbox × approval"二维组合，无法表达"某工具禁用"；要禁工具必须用 `tools.restrict()`（需要代码）或干脆不挂那个插件。

### 6.3 approval 语义：`ask` / `never`，四态结局，三个码
- 策略只有两个值，`'ask'`（默认，委派给 answerer，无 answerer 则 fail-closed 成 `unavailable`）与 `'never'`（**每个 ask 直接 `rejected`**，不弹窗）（`$P/dsh-user-approval/src/index.ts:58-71`、`:170-172`）。
- 策略是**会话事件** `approval/policy`（log-only，不进模型对话），通过 runtime-context 快照告诉模型："Approval prompts are disabled in this session: actions that require approval are rejected automatically — do not request sandbox escalation (do not set `sandbox_permissions`)."（`$P/dsh-user-approval/src/index.ts:73-81`、`:189-200`）。
- 四个结局 → 三个错误码：`rejected→APPROVAL_REJECTED`、`cancelled→APPROVAL_CANCELLED`、`unavailable→APPROVAL_UNAVAILABLE`（有时 `approvalCancelled` 为 true，取消会**优先**变成 abort 而不是 deny：`pipeline.ts:207-213`）。码在 `$P/dsh-tools/src/error-codes.ts:9-21`。
- 没有 `approval` 服务 / 没有 agent / 没有 channel → 全是 `deny`，且三种文案**不同**，"让模型能分辨人类的'不'与'没有渠道'"（`pipeline.ts:428-481` 的注释）。

**代价**：`never` 策略下模型会被告知"别请求加宽"，但**沙箱拒绝信息里仍然带 escalation hint**（`sandboxDenialMarker` + `escalationHintMarker` 是无条件拼的，`$P/dsh-tool-fs/src/sandbox.ts:150-155`）。于是在 `danger-full-access`（approval=never）会话里，模型会看到"重试一次带 sandbox_permissions"的建议，而那次重试必然被自动拒绝 —— 一条**自相矛盾的提示**。（本机 session 的 system prompt 就同时含这两段，可复核。）

### 6.4 permission-presets：三元组只写了两维
`base.patch:264-277` 定义三档：
```
read-only:        { sandbox: read-only,        approval: ask }
workspace-write:  { sandbox: workspace-write,  approval: ask }
danger-full-access:{ sandbox: danger-full-access, approval: never }
```
应用路径：`session.append('permission/preset')` + `setSandboxMode()` + `setApprovalPolicy()`（`$P/dsh-permission-presets/src/index.ts:399`、`:410-416`、`:441-455`）。三者都是 **log-only 事件**，不进模型对话（`$P/dsh-sandbox-policy/src/session-mode.ts:24-38`）。

**代价**：① 预设**不含工具可用性维度** —— "只读"仍然给模型 `write`/`edit`/`bash`，只是执行时被拒（多一轮往返、多一次 token）。② 预设是**会话级**，但 `additionalWritableRoots`（额外可写目录）是**部署级**配置（`$P/dsh-sandbox-policy/src/index.ts:103-111`），另有一条**只有代码能写**的会话级注册（`writableRootRegistrations`，`:153-154`）—— 用户/模型都没有入口表达"再加一个可写目录"。③ 改模式要发三个事件，若中途失败会出现 sandbox 与 approval 不一致的中间态（`$P/dsh-permission-presets/src/index.ts:441-443` 是顺序 append，无事务）。

### 6.5 sandbox 的两层性质完全不同
- **fs 层 = 可信代码里的路径围栏**："The fence is a policy check in TRUSTED code over a MODEL-CONTROLLED path, NOT a kernel boundary ... This is containment, not a security boundary ... The residual TOCTOU (an ancestor symlink swapped between the containment re-check and the syscall) ... is accepted"（`$P/dsh-fs-sandbox/src/index.ts:8-18`）。实现：`workspace-write` 下**重新 realpath** 后逐个 `writableRoots(policy)` 比对，返回**新鲜 target** 再交给底层写（`:156-178`）。
- **bash 层 = 真隔离**：换成 `ctx.shell` 的沙箱实现，包装 `ctx.sandbox` runner；runner 坏掉时前台调用抛 `SANDBOX_UNAVAILABLE`（`$P/dsh-bash-sandbox/src/index.ts:1-9`、`:38-40`）。
- **策略优先级**：显式 approved mode > 会话 `sandbox/mode` > 部署默认（`$P/dsh-sandbox-policy/src/index.ts:196-200`）；模式与 workspaceRoot 会进 **runtime-context 快照**而不是稳定前缀（`:172-194`，注释自陈"replay reconstructs the same mode and root ... without rewriting the stable system prompt"）。

**代价**：fs 围栏在模型控制的路径 + 符号链接竞赛下**有意**不设防；真正需要内核级隔离的是 bash，也就是"模型写的代码"才受硬边界约束，而"模型直接调 fs 工具"只受策略约束。给对比稿的口径：dsh 的 fs sandbox 是**策略层**，bash sandbox 是**内核层**，两者不可混作"沙箱"。

### 6.6 `nextAction`：本机查无
- 全安装包 `grep -rn "nextAction"` **0 命中**（含 `.ts`/`.js`/`docs/**.md`）。
- dsh 的"下一步"编码方式：`error.info.code`（机器可路由）+ 正文里的人话（模型可读）。实例：`the user rejected escalating this operation to "danger-full-access"; it stays denied, so stop and explain instead of working around it`（`$P/dsh-sandbox/src/escalation.ts:247-251`）、escalation hint（`:121-123`）、`sandboxPermissionsDescription`（`:132-134`）。
- 本仓库 `ops_*` 工具带的 `nextAction` 字段来自**本仓库自己的 ops 插件**（`test/.tmp/ops/package/lib/capabilities/*.js`），不是 dsh 概念。

**代价**：没有 `nextAction` 意味着"拒绝之后该怎么办"只能靠自然语言，**不可被程序化消费**（插件无法 `switch (error.nextAction)`）。对比 Claude Code 的 `nextAction`-style 结构化提示，这是 dsh 的一处**协议缺口**（`[推断]`：这也是为什么 dsh 把 hint 写进正文而不是字段 —— 正文一定能到模型，字段不保证）。

---

## 七、子代理：隔离边界与结果汇总

### 7.1 两个 provider，隔离边界不同
| provider | 上下文 | 工具 | 关键代码 |
|---|---|---|---|
| `spawn`（`subagent` 工具） | **零父上下文**："a spawned child starts fresh — it never sees the parent conversation"，`inheritsParentContext = false` | 由所选 preset 决定（`agentPreset`），可 `toolFilter` 再收窄 | `$P/dsh-subagent-spawn-in-process/src/index.ts:39-46` |
| `fork`（`subagent_fork` 工具） | **播种到父级最后一个 `turn/end`**：`completedTurnPrefix()` 取 `[0, lastTurnEnd.seq]`，当前进行中的 turn 被排除（"unbalanced and cannot be replayed"） | 继承父级 preset 组合（`agentPreset: false`，不能另选） | `$P/dsh-subagent-fork-in-process/src/index.ts:30-52`、`:76-83` |

- fork 的 seed 是**一次性的**：captured at creation，之后冷启动重放的是子代理自己的日志前缀，不会重新 fork 父级的新历史（`dsh-subagent-fork-in-process/src/index.ts:76-80`）。
- 两者的模型可读描述会按 `inheritsParentContext` 切换措辞（`$P/dsh-tool-subagent/src/index.ts:116-140`）—— 否则会出现"告诉模型子代理看不到对话"（对 fork 是假话）。

### 7.2 工具面与并发
- `subagent` / `subagent_fork` 两个工具，`isConcurrencySafe: () => true`（`$P/dsh-tool-subagent/src/index.ts:273`）→ **一条 assistant 消息里发多个 subagent 调用就是真并行**。
- `subagent-control` 另给 `list_agents` / `send_message` / `wait_agent`（`interrupt_agent` 在 `interrupt: false` 时不注册，`base.patch:386-389`、`standard.patch.yml:95-98`）。
- 系统提示里明确鼓励："Start independent delegations with `subagent` or `subagent_fork` together in one assistant message and continue useful work while they run."（`$P/dsh-tool-subagent/src/index.ts:365-378`）。

### 7.3 深度：默认 1，且**单调不可降**
- `maxDepth` 默认 `1`（`$P/dsh-subagent/src/index.ts:196`）；`resolveMaxDepth()` 的优先级：`'provider-managed'` → `undefined`（不设限）、显式值、最后读 Host 设置（`:239-245`）。
- 深度来源是 `max(session.header.delegationDepth, AgentOptions.subagentDepth)`，**header 权威且单调**：运行时选项只能加深不能降低，否则 resume 回来的子代理会当自己是顶层（`$P/dsh-subagent/src/depth.ts:18-36`）。
- 到顶时**不删工具**，而是注入一段 runtime context："Delegation depth for `subagent`: current 0, maximum 1, remaining levels 0. Do not call `subagent` at this depth; carry out the work directly."（`$P/dsh-tool-subagent/src/index.ts:379-392`）。

**代价**：工具仍在列表里 → 模型可以照样调用，被拒绝在**执行时**（provider 校验 depth 后抛错），又是一次往返。这与 Plan mode 的取舍一致：**为了请求缓存稳定性，宁可保留不可用工具**。

### 7.4 隔离边界清单（哪些隔离、哪些不隔离）

| 维度 | 是否隔离 | 证据 / 代价 |
|---|---|---|
| 会话 / 对话历史 | spawn 隔离；fork 继承到最后一个 turn/end | `spawn-in-process:45-46`、`fork-in-process:30-40`。代价：spawn 子代理若被给了不完整任务，**没有任何工具能让它读父级会话**，只能失败重试。 |
| 系统提示 / persona | 隔离（每个 child 自己的 preset 组合） | `spawn-in-process:36`（"The selected preset owns persona and tool composition"）。 |
| 工具集 | 隔离，且可 **再收窄** | `$P/dsh-subagent/src/child-agent.ts:218`（`childCtx.tools.restrict(composition.toolFilter)`）。这是全安装包**唯一**调用 `tools.restrict()` 的地方。 |
| 文件系统 / cwd | **不隔离** | 子代理默认继承父级 cwd 与同一 `sandboxPolicy`；没有任何 per-child sandbox 事件（搜索 `sandbox/mode` 生产者只见 delegation 一种 `source:'delegation'`，`session-mode.ts:33-37`）。代价：并发子代理会互相覆盖文件，系统提示只能靠一句"coordinate their changes explicitly"（`dsh-tool-subagent/src/index.ts:376`）提醒。 |
| 审批 / 权限 | 不隔离（同一 approval 策略与 answerer），但**可以在委派时 seed 覆盖** | `approval/policy` 与 `sandbox/mode` 都支持 `source:'delegation'`（`user-approval/src/index.ts:41-45`、`session-mode.ts:33-37`）。代价：子代理可以比父级**更宽**（若委派时 seed 了更宽模式），这是设计选择，但对"子代理不可提权"的直觉是个反例。 |
| 模型 / 推理档位 | 可选独立（`modelSelection` / `agentOptions`） | `dsh-tool-subagent/src/index.ts:53-68`、`:291-314`。代价：换模要 preflight 路由，多一次 resolve。 |

### 7.5 结果如何汇总回主上下文（dsh 最有特色的一处）

**两段式，不是一次返回**：

1. **工具调用当场返回"票根"**：`output.schema = { kind: {const:'activation'}, name: string }`，`render: (_args, v) => [{type:'text', text: 'started subagent ' + v.name}]`，`execute` 只做 `startActivation({ delivery:'parent' })` 然后返回 `{kind:'activation', name}`（`$P/dsh-tool-subagent/src/index.ts:261-272`、`:326-334`）。工具描述直接写"你收到的是它的结果，不是它的中间步骤"（`:130-139`）。
2. **结果异步以 user 消息投递**：child 结束后 `captureLocalResult()` 只取**最后一条 assistant 输出**（`finalAssistantOutput(events) ?? []`）+ stopReason（`$P/dsh-subagent/src/activation.ts:148-160`），然后 `notifySettlement()` 造一条 `createUserMessage`，`source = {kind:'subagent-settled', form:'notice', summary, stopReason, senderSessionId}`，投递方式是 `queue`（父 idle）或 `steer`（父在跑）（`$P/dsh-subagent/src/manager.ts:1118-1141`、`$P/dsh-subagent/src/continuation-messages.ts:141-176`）。

消息正文的四段结构（`continuation-messages.ts:152-167`）：
```
Background subagent <name> finished and will do no further work unless you send it more.
Its closing message:
<子代理最后一条 assistant 的 text blocks>
Structured result: <JSON, 仅当用了 outputSchema>
<diagnostic, 可选>
```
如果子代理最后动作是给父级发消息，closing text 会被替换成"It sent you a message just before finishing, so its closing message is omitted."（`:158-159`）。

**代价（这是 04 席最想标红的一条）**：
- 子代理的**全部工具输出、中间推理、失败重试痕迹都不进父上下文**，只有最后一段文本。父级无法审计"它是怎么得出结论的"，也无法引用它读过的文件内容。想要结构化就得显式用 `outputSchema`（provider capability `outputSchema: true`，`spawn-in-process:39-44`）。
- 结果走 **user 消息**而不是 tool result，意味着它**不过 `tools/post-execute`**（spill / pruner / 任何工具策略都管不到它）。一个 8 万字的子代理最终答案会**原样**进父上下文，只受 compaction 的整体摘要约束 —— 与工具结果的 12.5k token / 8192 字符双重预算**完全不对称**。
- `subagent` 工具的返回值对模型的语义是"已启动"，模型必须**主动结束当前 turn 等通知**才能拿到结果；系统提示确实这么教（"end your turn instead of sleeping or polling"，`dsh-tool-subagent/src/index.ts:376`），但这让"调用→拿结果"变成跨 turn 的两步操作，**无法在一次 tool batch 里同步收集多个子代理结果**。
- `stopReason` 的六种取值（completed/aborted/max-tokens/refusal/error/其它）被翻译成不同的一句人话（`continuation-messages.ts:106-129`），但**没有结构化的"部分成功"**语义；`refusal` 的场景（hook deny / 策略插件丢弃了已认领的输入）只体现为一句"declined the task"。

---

## 八、§ 外部说法对撞表

> 口径说明：外部材料见 `00d-landscape-and-public-dsh.md` §3.4。四态定义：**一致**＝本机代码能支持同一句话（且口径相同）；**版本漂移**＝数值可比但对应不同版本/组合，不能互证；**矛盾**＝本机代码不支持该说法，或层位/单位不同；**本机查无**＝本机没有这个机制/字段。
> **不许**把外部数字直接写成"dsh 现状"。下表每行都给本机可复核坐标。

| # | 机制点 | 外部说法（材料 + 版本） | 本机实测（file:line） | 四态 | 代价 / 备注 |
|---|---|---|---|---|---|
| 1 | **工具数量** | Freehand arXiv 2612.02442v2 Table 1：默认 **34** 个，含 **7** 个 sub-agent/workflow 编排工具（**dsh 版本未标**） | 见下方 8.1 的三口径拆解：stock web+standard（Linux）静态枚举 **39**；剔除 `plugin_manager`(1) + team(4) 恰为 **34**；其中编排工具恰 **7** 个 | **版本漂移**（数值可对齐，口径不可证） | 34 与我的 39 差的正好是"team 4 + plugin_manager 1"，属**推断**对齐；不能写"一致"，因为我数的是静态注册、没跑运行时快照，也无法确认 Freehand 是否计入 team/plugin-manager |
| 2 | **Plan mode 性质** | Discussion #110（`0.1.1-rc.2`）：Plan mode **不从工具列表删掉** write/bash，只加一段 policy，**不是执行层安全 gate**；其测试里 Plan 下照样可执行 | `standard.patch.yml:65`："The tool catalog stays the same across modes for request-cache stability. These plan-mode rules override any later tool description ... those tools remain listed"；`base.patch:344` 同义；`$P/dsh-plan-mode/src/index.ts:1-18` 自陈"Sandbox mode and approval policy enforce restrictions independently and **do not read or write plan state**" | **一致** | 拒绝确实**不发生在 Plan 层**，而发生在沙箱/approval 层（§6）。代价：Plan mode 只约束"听话的模型"，模型硬写不会被拦截 —— 上游已确认，本机确认 |
| 3 | **工具结果回传** | Freehand：**8,192 字符** tool 输出剪裁（版本未标） | 8,192 是 `thresholdChars`，出现在 `base.patch:435-438` 与 `standard.patch.yml:86-88`；实现在 **compaction 期**对 surface `tool/result` 做 replace（`$P/dsh-compaction-tool-result-pruner/src/index.ts:136-182`），单位是 **code point 且只数 text**（`config.ts:10-14`、`index.ts:68-74`）；**执行期另有一层 token 级 spill**（`spill-policy` `maxInlineTokens:12500`，`base.patch:424-427`） | **矛盾**（层位与单位都错） | 数值对得上，机制对不上：① 不是 executor 截断；② 不是"剪到 8192"，而是超 8192 即剪成 head 4096 + marker + tail 1024；③ 更早还有一道 12,500 token 落盘。详见 §3.4 |
| 4 | **重复工具提醒** | Discussion #2578（`0.1.6-alpha.2`）：`repeat-tool-reminder` 阈值 `[3,5,8]`、**只折进 `additionalContexts`**、**从不 veto**（引 `:46`、`:209-222`） | 阈值 `[3,5,8]` 在插件自身默认（`$P/dsh-repeat-tool-reminder/src/index.ts:52-54`）**和** `base.patch:461` 两处一致；计数在 `tools/post-execute`（`:196-214`）；做法是"先 count、再 `next()` 委派、最后 `{...downstream, additionalContexts: prepend(...)}`"（`:216-225`）；`agent/pre-step` 遇用户消息才重置（`:230-233`） | **一致** | 行号不同（本机 196-214 / 220-225）属正常重构。**新增代价**：chain 以 `(name, canonicalArgs)` 为 key 连续计数，模型若 A/B/A/B 交替调用则**永不触发**提醒 |
| 5 | **子代理** | Freehand A1 节：鼓励并发 sub-agent / fork 委派以降上下文；**未描述结果如何汇总** | 并发：`isConcurrencySafe:()=>true`（`$P/dsh-tool-subagent/src/index.ts:273`）+ 系统提示鼓励（`:365-378`）+ 池上限 10（`constants.ts:6`）；fork：seed 到最后一个 `turn/end`（`fork-in-process:30-52`）；**结果汇总**：工具只返 `{kind:'activation'}` 票根（`:261-272`），真结果以 `subagent-settled` **user 消息**异步投递，仅含最后一条 assistant 文本（`activation.ts:148-160`、`continuation-messages.ts:141-176`） | **一致**（并发/fork 降上下文）+ **本机补充**（汇总机制外部材料空白） | 外部"鼓励并发"成立，但**漏了两个硬上限**：并发 10、深度 1（`dsh-subagent/src/index.ts:196`）。"结果如何汇总"属外部材料空白区，本机机制见 §7.5，代价是**中间步骤全丢** |
| 6 | **压缩阈值** | Freehand：**80%** 窗口自动摘要、**保留 16% 尾部** | `thresholdRatio` 默认 `0.8`、`retainRatio` 默认 `0.16`、`headroomTokens` 默认 `65536`（`$P/dsh-compaction-basic/src/types.ts:15-25`） | **一致**（口径同为窗口比例） | 但 `headroomTokens: 65536` 会先在窗口上挖掉 64K，小窗口模型的实际触发点远低于 80% —— 外部材料没提这一项 |
| 7 | **static prefix ≈ 6.5K token** | Freehand Table 1（版本未标） | 本任务**未测 token**。只找到影响它的机制：`schemas()` 每请求深拷贝全部参数（`dsh-tools/src/index.ts:316-318`、`schema.ts:641-646`）+ runtime context 快照（`sandbox-policy:172-194`、`user-approval:189-200`） | **本机查无（本次未测）** | 不写数字。要核实需跑一次请求并读 `request/header`，不在本次范围 |
| 8 | **`nextAction` 语义** | （任务书假设存在；本仓库 `ops_*` 工具确有该字段） | 核心包 `nextAction` **0 命中**；dsh 用 `error.info.code` + 正文人话（`$P/dsh-tools/src/pipeline.ts:719-726`、`$P/dsh-sandbox/src/escalation.ts:121-123`、`:247-251`） | **本机查无** | 见 §6.6。这是**协议缺口**而非实现遗漏：正文一定能到模型，字段不保证 |

### 8.1 工具数量的三口径拆解（第 1 行的展开）

**口径 A — 注册的 tool schema 数（stock `web` profile + `standard` preset，Linux）**
`web.patch:514-611` 把 base 的**全部** host-plane 工具行 `disabled: true`；因此一个 web 会话的可见工具 = **standard preset 的插件清单**（`standard.patch.yml`）+ **未被 disable 的 host 行**（`tool-working-directory` `base.patch:169`、`tool-agent-team` `base.patch:371`）。逐包静态枚举（`defineTool({name:…})`）：

| 来源 | 工具（名字） | 数量 | 代码点 |
|---|---|---|---|
| preset | `bash`（Win 上 `pwsh`） | 1 | `standard.patch.yml:21-23`、`dsh-tool-bash/src/index.ts:393` |
| preset | `read` `read_image` `write` `edit`（`apply_patch` 被 `applyPatch:false` 关掉） | 4 | `standard.patch.yml:27-31`、`dsh-tool-fs/src/index.ts:49-53`、`:89-101` |
| preset | `glob` `grep` | 2 | `standard.patch.yml:32-34` |
| preset | `job_list` `job_output` `job_kill` | 3 | `standard.patch.yml:36-37` |
| preset | `schedule_create/_edit/_list/_view` | 4 | `standard.patch.yml:38-39` |
| preset | `skill` | 1 | `standard.patch.yml:45-46` |
| preset | `create_goal` `get_goal` `update_goal` | 3 | `dsh-tool-goal/src/index.ts` |
| preset | `exit_plan_mode` | 1 | `dsh-plan-mode/src/index.ts:64` |
| preset | `subagent` + `list_subagent_models`（`modelDiscovery:true`） | 2 | `standard.patch.yml:99-104`、`dsh-tool-subagent/src/index.ts` |
| preset | `subagent_fork` | 1 | `standard.patch.yml:106-108` |
| preset | `list_agents` `send_message` `wait_agent`（`interrupt:false` 不注册 `interrupt_agent`） | 3 | `standard.patch.yml:95-98`、`base.patch:386-389` |
| preset | `workflow` | 1 | `standard.patch.yml:115-116` |
| preset | `ask_user_question` | 1 | `standard.patch.yml:117-118` |
| preset | `todo_write` | 1 | `standard.patch.yml:119-120` |
| preset | `web_search` `web_fetch` | 2 | `standard.patch.yml:123-124` |
| preset | `present` | 1 | `standard.patch.yml:129` |
| preset | `office_render` `office_convert` `office_recalculate` | 3 | `standard.patch.yml:130-131` |
| preset | `plugin_manager`（`profileContext` 存在时才启用） | 1 | `standard.patch.yml:132-134` |
| host | `working_directory` | 1 | `base.patch:169`、`web.patch` 未 disable |
| host | `team_task_create/_get/_list/_update` | 4 | `base.patch:371`、`web.patch` 未 disable |
| **合计** | | **39** | |

其中"sub-agent / workflow 编排工具"恰为 7：`subagent`、`subagent_fork`、`list_subagent_models`、`list_agents`、`send_message`、`wait_agent`、`workflow` —— 与 Freehand 的"含 7 个编排工具"**数目吻合**（`[推断]`：吻合不等于同口径）。

**口径 B — 默认会话可见数**：默认组合**没有任何 `tools.restrict()` 调用**（全包唯一调用点是 `$P/dsh-subagent/src/child-agent.ts:218`，只作用于子代理），所以 stock 会话里 **可见 = 注册**。若计入 `when` 条件，`plugin_manager` 在无 profileContext 的部署里会缺席（→ 38）。

**口径 C — 不同 preset**：
- `minimal`：`read_image` + `persistent-bash` = **2**（`standard.patch.yml` 同类行见 `presets/minimal.patch.yml`：`tool-fs` 的 `read/write/edit` 全 false，只留 `readImage:true`；`applyPatch` 默认 false，见 `$P/dsh-tool-fs/src/index.ts:53`）。
- `ptc`：同 standard，另加保留传输 `run_code`（`$P/dsh-tools/src/index.ts:145-147`）。
- `cordis`：未核。

**结论**：**不要报单一数字**。可写的表述是"stock web+standard 组合在本机静态枚举为 39 个工具（含 7 个编排工具）；剔除 team 与 plugin-manager 两个可选族为 34，与 Freehand 的 34 数值可对齐但口径无法互证（`[推断]`）"。另注：**本机当前会话的工具数远高于 39**，因为该 workspace profile 额外装了多套插件 bundle —— 拿"某个会话的工具数"当 stock 数会重复 00d §4.4 的错误。

---

## 九、dsh 这一半的可疑点 / 硬伤清单

> 每条给 `file:line` + 一句代价。按"会不会真出事"排序。

1. **`tools/pre-execute` 的 `ask` 分支在 stock 组合里没有生产者**（`$P/dsh-tools/src/pipeline.ts:204-206`；唯一生产者 `$P/dsh-experimental-auto-review/src/index.ts:715` 未挂载）。代价：对外文档流程图（`$D/docs/tool-execution-pipeline.md:13-42`）描述的主干批准路径是空转层，读者会误判"批准在 pipeline 层"。
2. **`tools.guard()` 默认几乎无人注册**（3 个非默认包：`dsh-experimental-liveshare/src/host/fork-enforcement.ts:331`、`dsh-subagent/src/structured.ts:119`、`dsh-creation-recommendations/src/index.ts:129`）。代价："单调 guard 不可被重排序"这个安全性质在 stock 组合里**没有守卫者**，等于没有第二道闸。
3. **`nextAction` 不存在**（核心全包 0 命中；`$P/dsh-tools/src/pipeline.ts:719-726` 只有 `{message, info?}`）。代价：拒绝后的下一步只能靠自然语言，插件无法程序化路由；与 Claude Code / 本仓库 `ops_*` 的结构化 next-step 相比是协议缺口。
4. **错误码只在 `HarnessError` 上保留**（`$P/dsh-tools/src/pipeline.ts:689-696`；工具层需手动重包，注释见 `$P/dsh-tool-fs/src/sandbox.ts:139-146`）。代价：第三方工具抛原生错误 → 模型/重试/观察者都拿不到 `code`，`FS_SANDBOX_DENIED` 这类可路由身份容易在插件边界丢失。
5. **spill 的静默降级**（`$P/dsh-spill-policy/src/index.ts:128-131` 只 `logger.warn` 后保留 inline）。代价：没有 `spillStore` / 没有图像计价时，上下文里塞进完整大结果且**模型不会被告知**；对话会以"莫名其妙的压缩"结束。
6. **两套预算并存、单位不同**（spill `12500 token` `base.patch:427`；pruner `8192 字符` `base.patch:435-438`；`config.ts:10-14`）。代价：一个 ~8K token 的结果先被字符剪（≈2K token 阈值）再被 token 层放过/反之，压缩行为不可预测，调参无法只调一处。
7. **pruner 只数 text**（`$P/dsh-compaction-tool-result-pruner/src/index.ts:68-74`）。代价：纯图像/附件结果永不剪枝，只能寄望 spill 的图像计价路径生效；多图会话的体积控制实际上只有一层。
8. **pruner 只处理当前 surface 节点**（`:136-143`）。代价：一旦结果被替换过（例如 spill 或前一次 prune），后续压缩看到的是替换后的版本，原始体积不再参与判断 —— 长会话的可压缩空间会**逐轮缩小**。
9. **超时是协作式的，且 pipeline 不能硬杀**（`$P/dsh-tool-call-timeout-policy/src/index.ts:56-79`；`$D/docs/subsystems/tools.md:30-40` 自陈）。代价：不转发 `exec.signal` 的插件永不超时；`bash` 自己都没声明 `ToolDefinition.timeoutMs`（`$P/dsh-tool-bash/src/index.ts` 只有参数级 timeout），模型可以把 bash 超时设成任意大。
10. **批内内部失败会中断整个 step**（`$P/dsh-tools/src/batch.ts:93-95` + `$P/dsh-agent-loop/src/agent.ts:604-609` 直接 `throw error.cause`）。代价：已成功的结果虽在日志里，模型这一轮看不到；恢复只能下一轮，且模型不知道自己已经拿到过什么。
11. **并行只并行"执行"，不并行"准备"**（`$P/dsh-tools/src/batch.ts:186-201` 里 `await startCall` 串行）。代价：10 路并行里只要一个调用要审批，其余 9 个的准备全排队；审批慢 = 整批慢。
12. **严格顺序提交带来队头阻塞**（`$P/dsh-tools/src/batch.ts:139-150`）。代价：最慢的那个并行调用决定整批结果的可见时间；10 路并行≠10 路低延迟。
13. **子代理结果只回"最后一条 assistant 文本"**（`$P/dsh-subagent/src/activation.ts:148-160`）。代价：子代理的工具输出/证据链全部丢弃，父级无法审计；要结构化必须显式 `outputSchema`，否则只能解析自然语言。
14. **子代理结果走 user 消息，绕开所有工具策略**（`$P/dsh-subagent/src/continuation-messages.ts:141-176` 造 `user` 消息）。代价：spill / pruner / `post-execute` 都管不到子代理的最终答案，一份 8 万字报告会**原样**进父上下文，与工具结果的双重预算完全不对称。
15. **子代理跨 turn 才拿得到结果**（`$P/dsh-tool-subagent/src/index.ts:261-272` 只返票根；投递在 `manager.ts:1118-1141`）。代价：无法在一次 tool batch 里同步收集多个子代理结果，"并行 10 个子代理然后立刻汇总"在协议上不成立，必须结束 turn。
16. **子代理文件系统不隔离**（无 per-child sandbox/cwd 语义；`spawn-in-process:36` 只说 preset 管 persona/工具）。代价：并发子代理互相踩文件，系统提示只能靠一句"coordinate their changes explicitly"（`dsh-tool-subagent/src/index.ts:376`）提醒，没有强制。
17. **`never` 审批策略与 escalation hint 自相矛盾**（hint 无条件拼接：`$P/dsh-tool-fs/src/sandbox.ts:150-155`；策略文案说"do not request sandbox escalation"：`$P/dsh-user-approval/src/index.ts:74`）。代价：`danger-full-access` 会话里模型会看到"重试带上 sandbox_permissions"的建议，而该重试必然被自动拒绝 —— 白烧一轮 token。
18. **fs 沙箱自陈非安全边界、接受 TOCTOU**（`$P/dsh-fs-sandbox/src/index.ts:8-18`）。代价：模型控制的路径 + 符号链接竞赛不在威胁模型内；需要硬边界时必须走 bash（`ctx.shell` 沙箱），而两套语义在文档里是分开的两篇。
19. **permission preset 没有工具维度，且会话级额外可写根无入口**（`$P/dsh-permission-presets/src/index.ts:441-455` 只写 sandbox+approval；`$P/dsh-sandbox-policy/src/index.ts:153-154` 的 `writableRootRegistrations` 只暴露给代码）。代价："只读但允许写 /tmp"这类常见策略只能改部署配置重启，用户与模型都没有运行时杠杆。
20. **改预设不是事务**（`$P/dsh-permission-presets/src/index.ts:441-443` 连续三次 `session.append`）。代价：中途失败会留下 sandbox 与 approval 不一致的会话（例如沙箱已放宽而审批仍 never），只能靠下一次完整切换修复。
21. **`repeat-tool-reminder` 只看"连续相同"**（`$P/dsh-repeat-tool-reminder/src/index.ts:196-205`，key = `(name, canonicalArgs)`）。代价：A/B/A/B 交替的空转调用永远不会触发 3/5/8 提醒；真正需要打断的循环模式漏检。
22. **PTC 子调用与主调用两套并发/预算互不联动**（`$P/dsh-tool-executor-ptc/src/config.ts:13-16` vs `$P/dsh-agent-loop/src/constants.ts:6` vs `$P/dsh-tool-executor-native/src/index.ts:11`）。代价：三处 `10` 各自为政，调一个不会调另一个；native executor 的 `()=>10` 实际是死默认。

---

## 十、本文局限

- **没有运行时快照**：工具数、static prefix token、并发实测全部是**静态枚举/读码**，不是从一次真实请求里 dump 出来的。工具数 39 已在 §8.1 逐包给坐标，仍可能与运行时 `disabled` 解析差 ±2。
- **没有读 PTC 的 `run_code` 全链路**（只读了 config + 传输保留 + 文档），PTC 模式下"子调用拒绝/上下文不带"这点依赖 `$D/docs/tool-execution-pipeline.md:64` 的声明（`[文档]`），未逐行核 `$P/dsh-tool-executor-ptc/src/ptc.ts`。
- **没有核 `mcp-client` 注册的工具**（默认无 MCP server，但一旦接 MCP，工具数与 `when` 语义会变）。
- **没有核 `workflow` 引擎内部**（`dsh-workflow` / `dsh-workflow-ptc`），本文只把它当成一个 `isConcurrencySafe` 的编排工具计数。
- **子代理的 out-of-process provider（ACP / SDK）未读**，本文的隔离与结果汇总结论只对 `spawn` / `fork` 两个 in-process provider 成立。
- 与 03 席的分工：本文不裁"提示词如何装配"，只裁"工具/权限/子代理"；`static prefix 6.5K` 一类数字留给 03/05 联合裁定。

---

*证据强度自查：§2/§3/§4/§6 的核心结论每条都有本机 `file:line`；§8 对撞表 6 条中 4 条与本机**一致**、1 条**矛盾**（层位/单位错）、1 条**本机查无**（nextAction），另 2 条**版本漂移/未测**。凡标 `[推断]` 处均未写成事实。*
