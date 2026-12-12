# 插件层工具输出契约：isError / nextAction / status

> 2026-12-12 定稿。起因：审计「插件里用 `defineTool` 注册的工具是否满足三条
> ——execute 只回声明过的规范 JSON、`output.render` 负责人话、错误带 `nextAction`」。
> 结论是三条实质都没满足；本文记下宿主的真实机制、试点改法与推广清单，
> 免得下次重新挖一遍或抄错。
>
> 锚点：DSH `0.2.2-rc.1`，`node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-tools/lib/`。
> 下文 `pipeline.js` / `shared-*.js` 均指该目录。

## 1. 宿主机制（四条，均已实证）

1. **`output.schema` 是硬校验，不是白名单裁剪。**
   `createSuccessResult` 先 `validateJsonSchemaValue(tool.output.schema, value)`，
   一旦不合就抛 `ToolOutputError` → 模型收到 `INVALID_TOOL_OUTPUT`
   （`pipeline.js:710-711`、`shared-DGx6D7zk.js:626`）。所以「多余字段被静默丢弃」
   的说法不对：多余字段**照过**（schema 没写 `additionalProperties:false` 时），
   类型不符才报错。
2. **模型只看得见 `render` 的 content。** `value` 是给测试和别的插件用的；
   `render` 不吐的字段，模型永远读不到。UI 侧人话走 `output.presentationMeta`
   （`pipeline.js:721-728`），本插件全仓零使用。
3. **`isError` 只由「抛出」产生。** `createSuccessResult` 恒 `isError:false`
   （`pipeline.js:705-731`）；抛出才走 `toolErrorResult`：
   `content:[{type:'text',text:'Error: <message>'}]`、`isError:true`
   （`pipeline.js:868-880`）。返回值写得再像错误，宿主都按成功投递。
   真机对照：本会话调用宿主工具读不存在的文件，模型看到的就是
   `Error: cannot read "…": not found`。
4. **`error.info`（含 `code`）只认宿主自己的 `HarnessError`**（`pipeline.js:834-843`）。
   插件抛普通 Error 拿不到结构化 info，`nextAction` 只能落在 message 末行。

推论：`status` 这类字段只能在**成功侧**存在；失败侧的「状态」是宿主的 isError 位
加上你写进 message 的文案。想让失败也带结构，只有 `tools/post-execute` 的
`block` 决定（`pipeline.js:672-681`）——代价是 `value` 一起丢，`content` 变成
`decision.feedback`。本轮不采用。

## 2. 审计结论（改动前）

- 14 个 `tdai_*` 工具共用 `output: { schema: { type: 'string' }, render }`
  （`lib/tools.mjs:111/356/550`，改动前行号），execute 一律返回字符串。
- `render(_args, value)` 是同一份泛型函数，字符串原样透出——「给人看的排版」
  和「给模型的值」是同一份字节。
- `nextAction` 在 `lib/`、`index.mjs`、`client.mjs` 零命中；只在
  `docs/research/harness-teardown/` 的拆解报告里出现过。
- 更严重：插件从不把自己的失败标成错误。失败也是普通字符串 → 宿主 `isError:false`，
  模型拿到的是「成功返回了一段说明」。

## 3. 第一节：`tdai_knowledge_call`（先试点，后并入全量）

- `TdaiToolError` + `fail(message, { nextAction, code })`：message 末行自动拼
  `next: …`，`fail()` 直接抛。**失败一律抛，不返回说明文字。**
- 输出改成对象：`{ status: 'ok' | 'empty', content, nextAction? }`，
  `render` 输出「正文 + 末行 `next: …`」，不吐 JSON。
- 失败分支：未启用 / 策略关闭 / 无绑定资源 / 未绑定 id / 缺 `tool_name` /
  服务端 `isError` / 内部异常，七处全部 `fail()` 并各带一条可执行的 next。
- `tdai_knowledge_tools` 共用 wrapper，同步改（未绑定 id、清单拉取失败两处也抛）。

验收证据：

- `node test/knowledge-tools.test.mjs`：失败走 `assert.rejects`，并断言 message
  含 `^next: `（multiline）；成功侧断言 `status`/`content`；用例 12 锁
  `status:'empty'` 与 render 末行。
- 宿主同一个校验函数复核（临时脚本，未入库）：
  `validateJsonSchemaValue` 对 `{status:'ok',content}` 与
  `{status:'empty',content,nextAction}` 判 PASS；`status:'error'` 与旧形状字符串
  判 REJECT（后者说明**新旧形状不能混跑**：改 schema 必须同时改返回值）。
- `npm test` 全绿（exit 0），含 `load` / `subagent` / `tools-render` /
  `tools-failure` 的连带更新。

## 4. 全量落地：14/14（2026-12-12 同日完成）

按「先错误语义、后结构化」两步走。错误语义这一步已经全量跑完，顺序是：

1. **写侧 4 个**（`task_add` / `task_list` / `task_update` / `task_delete`）：
   `taskWriteFailure` 改成返回 `{message, nextAction}`，wrapper 的开关 / 身份 /
   User Key / 异常四类全部 `fail()`；回调内的本地拦截（缺 title、缺 task_id、
   至少要给 note 或 status、status 枚举、删除失败明细）逐个改抛。
2. **只读 8 个**（共享 wrapper）：`readFailureText` 改成 `{message, nextAction}`；
   未启用 / 无身份 / `ok:false` / 内部异常四类改抛。`（无结果）` 仍是**成功**，
   不许跟着抛——那是真的查到了空。
3. **知识 2 个**：先完成（§3），且是唯一带结构化 `status` 的一格。

结构化 `status` 暂不推广：只有「有中间态」的工具才值得（截断、部分结果），
全字段结构对纯文本结果是净增负担；而且失败侧带不了结构（§1 第 3、4 条）。

**实测证据（2026-12-12）**：`npm test` exit 0；`tools-failure` 的只读 24 格与
写侧 12 格全部改成「必须抛出且文案分类词不变」；真机三条（重启后）：失败调
`tdai_knowledge_call` 收到 `Error: … / next: …`，`list_pages` 不再出现假告警，
`read_page` 真缺页时注解仍在。

**过程中抓到的两个真问题**（都是“测试本来是绿的，但是空的”）：

- `test/tools-render.test.mjs` 的 fixture 写的是 `client.searchL1`，而工具实际调
  `attemptSearchL1` —— 旧 catch 把 TypeError 吞成一句通用文案，于是用例 1 拿
  那段文案自己跟自己比，永远绿。改成抛出后立刻报错。
- `annotateEmptyRefs` 靠 `items` 猜形状，把 `list_pages` 的目录条目误判成空引用
  （§5）。

每改一格要同步的三处：`test/*.test.mjs` 的文案断言 → `assert.rejects` 或
`failureText()`；`test/tools-render.test.mjs` 的 schema 断言（若换成 object）；
`test/load.test.mjs` 的注册面断言（工具数、schema 形状）。

## 5. 坑

- **改完不重启等于没改**：跑着的 DSH 进程里是旧模块，真机验证必须重启
  （见 `docs/` 其他条目与 `plugin-config-no-valid-key-stale-host` 那条经验）。
- **`output.schema` 与 execute 返回值必须同形状**：混跑就是 `INVALID_TOOL_OUTPUT`，
  而且是硬错，不是降级。
- **不要用 JSON 顶替人话**：`render` 直接 `JSON.stringify(value)` 会把中文正文
  变成一行 JSON，模型读起来更差；结构化是给程序的，正文照旧。
- **`next` 行要短且可执行**：写成「可以考虑检查一下参数」等于没写；
  要写成「先用 `tdai_knowledge_tools` 查清单，再用清单里的名字重试」。
- **别靠 `items` 猜返回形状**：`list_pages` 返回 `{id,title,path,description}` 目录条目，
  被 `annotateEmptyRefs` 当成「引用没 content」→ 末尾多一行
  「40 个引用没取到内容：?、?、…」的假告警，模型会当成故障。只认带 `ref` / `content`
  键的条目（2026-12-12 修，`client.mjs`，回归在 `test/knowledge-retry.test.mjs` 第 7 段）。
- **失败文案里已经把可用资源列出来时，`next` 不要重复清单**：模型两处都读，等于双倍 token。
