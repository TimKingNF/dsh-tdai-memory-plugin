# DSH 0.3.0-rc.2 适配核对

审计日期 2026-12-16。目标：让本插件（`dsh-tdai-memory-plugin@0.9.0` → `0.9.1`）在 **DSH 0.3.0-rc.2** 上通过兼容闸门并正常加载，同时保留对当前运行版 **0.2.2-rc.5** 的支持。

结论标注三态：**实测**（本机跑过）/ **代码与类型差分**（对两版安装树）/ **未实测**（静态判断或未做真机冒烟）。

## 1. 环境

| 项 | 值 | 取得方式 |
| --- | --- | --- |
| 当前运行版 DSH | `0.2.2-rc.5`（Node v24.22.2） | `~/.nvm/versions/node/v24.22.2/bin/dsh` |
| 目标版 DSH | `0.3.0-rc.2`（已装在 Node v24.24.0） | `~/.nvm/versions/node/v24.24.0/bin/dsh` |
| 目标版 Node 要求 | `^24.22.3 || >=26.13.1` | 目标包 `package.json` 的 `engines`；本机 v24.24.0 满足 |
| 插件版本 | `0.9.0` → `0.9.1` | 本次改动 |

## 2. 兼容闸门

`evaluatePluginCompatibility(manifest, undefined, runtimeVersion)`，取自对应版本安装根的 `@deepseek-ai/dsh-app-boot/lib/index.js`。

| 状态 | runtime `0.2.2-rc.5` | runtime `0.3.0-rc.2` |
| --- | --- | --- |
| 改前（`engines.dsh: ">=0.2.1-rc.5 <0.3.0-0"`） | `undefined`（通过） | 返回冲突：`requirements: { "engines.dsh": ">=0.2.1-rc.5 <0.3.0-0" }` |
| 改后（`engines.dsh: ">=0.2.1-rc.5 <0.4.0-0"`） | `undefined`（通过） | `undefined`（通过） |

实测。改前 0.3 的唯一拒绝项就是上界；0.3.0-rc.2 的 release notes 也说明 0.3 是跨 minor 线，所以上界写 `<0.4.0-0`（必须带 `-0` 才排除 0.4.0 预发布）。

## 3. 契约面差分（0.2.2-rc.5 → 0.3.0-rc.2）

| 面 | 插件用法（改动前） | 0.3.0-rc.2 现状 | 处置 |
| --- | --- | --- | --- |
| `AssembleContext` | `lib/sections.mjs` 两处读 `context?.agent?.session` | 类型只声明 `session / scope / signal`，`agent` 已去掉；运行时 `assembleContextFor`（`dsh-agent`）仍同时传 `agent` 与 `session` | 新增 `assembleSession(context) = context?.session ?? context?.agent?.session`，两处改走它（代码差分 + 单测） |
| 系统提示词 section 语义 | 注册空占位段，在 `system-prompt/assemble` 里覆盖 `result.sections[].text` | 新增按来源增量更新、`replacement/retirement`、同名后注册者胜；动态文本变化会被记成会话内 system 更新 | 结构上仍是 `PromptPresentation.sections`，代码无需改；多轮更新是否刷屏属**未实测**（需有模型请求的真机冒烟） |
| `ToolDefinition` | `ctx.tools.register({ name, description, parameters, output, execute })` | 新增 `host` 模式（`bound/explicit/independent`），默认只允许本地 host；新增 `guidance/origin/resolveHost` 等可选字段 | 三个注册点（读侧 / 知识 / 待办写入）统一加 `host: 'independent'`：工具只做本机 HTTP，不随目标机器走（代码差分 + 单测） |
| `@deepseek-ai/schemastery` | 依赖 `^3.18.4` | 宿主 0.3 随带 3.20.0；`dsh-settings` 用 `schema.toJSON()` + 宿主 `new z()` 重水合 | 依赖升到 `^3.20.0`（锁定 3.20.1），新增重水合单测；与宿主 3.20.0 的交叉重水合由格式一致推演，未在宿主进程里单测 |
| 客户端 slots / configForms | `settings.section`、`conversation.chat.assistant-actions`、`slots.inject/register`、`configForms.describe/get`、`label` thunk | 均存在且形态一致；`slots.package` 新增 `/client` 导出但客户端 bundle 只 `require` react 三件 | 客户端源码不改；隔离 web 启动确认页面 boot 清单含 `dsh-tdai-memory-plugin/client.js`（实测） |
| 客户端 bundle 格式 | `window.__ModuleLoader__.load({ id, factory })`，external 仅 react/react-dom/react/jsx-runtime | 格式不变；官方插件同样 `require("react-dom")`；0.3 的 slots/react 作为插件包提供 | 不改；`build-card.mjs` 清掉无实际引用的 `@deepseek-ai/dsh-client-ui-slots` external，重建 `client.js` 产物字节不变 |
| 事件与服务 | `agent/created`、`agent/pre-step`、`agent/turn-stopping`、`agent/error`、`session/event|disposed|flush`、`tools.register`、`commands.register`、`skills.register`、`settings.configure`、`systemPrompt.section/context`、`tokenMeter.estimateMessage`、`connection.fetch.register` | 名字、参数形态一致；`SessionStore.get` 仍在；loader 仍支持 `!!js` | 不改（类型差分） |
| Cordis | 4.1.0；`settings.configure(..., ctx.fiber)` | 4.2.0；`Fiber.ctx` 仍在；`ctx.emit` 聚合抛错、服务访问错误统一 | 插件不 emit、服务访问有 try/catch；不改，真机加载见 §4 |

## 4. 隔离彩排（实测）

隔离 `DSH_HOME`（`/tmp` 下临时目录，profile 只含 `dsh-base` / `dsh-web-app` / 本插件，`link:` 指向工作区；不写 `~/.dsh`）：

- 0.3.0-rc.2 `--profile web --dump-config`：`EXIT=0`，输出含 `name: dsh-tdai-memory-plugin` 行（`id: tdai-memory`）。
- 0.3.0-rc.2 `--dump-config-schema`：退出码 1，stderr 6 条 `unrecognized Loader tree carrier`；与"同一 profile 不装本插件"的基线诊断 **diff 为空（差集 0）**，无任何 tdai 报错；`schema.json` 内含插件配置 schema。
- 0.2.2-rc.5 同一隔离 profile：`--dump-config` `EXIT=0` 且含插件行；`--dump-config-schema` 无 tdai 报错（对照旧基线同样有 6 条诊断）。
- 0.3.0-rc.2 隔离 web 启动（非默认端口 3199，`--no-open`）：首页 `200`，页面 boot 清单包含 `dsh-tdai-memory-plugin/client.js`，进程 stderr 为 0 行、无 tdai 报错。
- 注：第一次在 `工作区挂载盘`（drvfs）下做隔离 `DSH_HOME` 被凭证文件权限校验拦住（`mode 777` 的 `.credentials.yaml` 导致 credentials 服务失败），与插件无关；改放 Linux `/tmp` 后通过。

## 5. 自动化测试（实测）

- `npm test` 全绿（`EXIT=0`），含新增 `test/dsh-0.3-contract.test.mjs`：
  1. `assembleSession` 的 `session` / `agent.session` / 两者并存 / `undefined` 四种输入；
  2. 仅 `session` 的 `AssembleContext` 能完成 `system-prompt/assemble` 注入，且 `tdai:state` context 与旧形态结果逐字一致；
  3. 14 个 `tdai_*` 工具注册定义全部带 `host: 'independent'`；
  4. `buildSettingsSchema().toJSON()` 经 `new z()` 重水合后 schema 文本一致、关键字段仍在。
- `test/sections.test.mjs` 新增第 9 组：session-only 上下文与 agent.session 上下文结果 `deepEqual`。

## 6. 未实测 / 剩余风险

- **真机模型请求**：隔离彩排只做到加载、配置合成、客户端 boot 清单；没有在 0.3.0-rc.2 上发真实模型请求验证注入段实际出现在 system prompt、`agent/pre-step` 召回与捕获回流。
- **0.3 的 system 增量更新**：section 文本每轮变化时是否产生预期内的 system 更新、是否刷屏，需要真机多轮会话确认。
- **设置页交互**：`settings.section` 已进 boot 清单，但未在浏览器里点开 TDAI Memory 页并保存一次配置。
- **与宿主 3.20.0 的交叉重水合**：本插件依赖锁定 3.20.1，宿主是 3.20.0；schema 走 `toJSON` 结构传输，按差分应兼容，未在宿主进程内单独跑。
- **0.3 工具执行面重构**：0.3 release notes 提到工具执行器改为 Native/PTC 可组合注册表；`ctx.tools.register` 定义仍被接受，但实际调用（读侧工具真返回）未在 0.3 上跑。

## 7. 回退

改动只涉及 `package.json`（engines/依赖/版本）、`lib/sections.mjs`（会话解析）、`lib/tools.mjs`（`host` 声明）、`build-card.mjs`（external 清理）、测试与文档；`git revert` 本轮提交即可回到 0.9.0。未改动现网 `~/.dsh`。
