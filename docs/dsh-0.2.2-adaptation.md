# DSH 0.2.2-rc.1 适配审计与计划

审计日期 2026-11-07。目标：判断本插件（`dsh-tdai-memory-plugin@0.8.0`，复核后发为 `0.8.1`）能否在 DSH 最新版运行，列出需调整项与验收口径。

## 0. 环境与证据来源

| 项 | 值 | 取得方式 |
| --- | --- | --- |
| 本机运行版 DSH | **`0.2.2-rc.1`** | `dsh --version`（审计当天是 `0.2.1-rc.5`，11-07 18:23 已升级）；安装根 `~/.nvm/versions/node/v24.22.2/lib/node_modules/@deepseek-ai/dsh` |
| npm `latest` | `0.2.2-rc.1`（2026-11-04） | `npm view @deepseek-ai/dsh dist-tags --json` |
| Node | `v24.22.2`（0.2.2 要求 ≥ 24.9） | `node -v` |
| 隔离彩排宿主 | `test/.tmp/rehearsal/host`（`npm i @deepseek-ai/dsh@0.2.2-rc.1`） | 见 §3.2 |
| 插件声明的验证范围 | DSH `0.2.0-rc.2` + MemoryCore `v2.0.1` | `README_CN.md` §兼容性与测试范围 |

所有结论标注来源：**实测**（本机跑过）/ **代码与类型差分**（对 tarball 或安装树）/ **推演**（未跑）。

## 1. 版本区间与更新亮点

升级跨度按两段看：本机运行版 `0.2.1-rc.5 → 0.2.2-rc.1`；插件声明验证版 `0.2.0-rc.2 → 0.2.1-rc.5`（已在跑，但从未被声明覆盖）。

### 1.1 `0.2.1-rc.5 → 0.2.2-rc.1`（`0.2.2-alpha.2` / `alpha.3` / `rc.1`）

| 版本 | 日期 | 用户侧亮点 | 开发者侧（迁移相关） |
| --- | --- | --- | --- |
| `0.2.2-alpha.2` | 10-28 | 无独立条目 | Node ≥ 24.9；Cordis Timer / Cordis Fiber 统一配置访问；Session Projection 注册改异步；pi-ai 1.3.0；`agent/request` 不再允许改路由；工具按步骤条件启用，需迁移 `tools.resolve/executable` 与提示词组装接口；原生/PTC 执行拆分，旧 `tools.mode`、`DSH_TOOLS_MODE` 废弃；PTC 控制通道换 birpc（SSH 协议 2→3）；官方组合包导出迁到 `@deepseek-ai/dsh-official-bundles` |
| `0.2.2-alpha.3` | 11-03 | 统一右键/键盘菜单、文件预览目录树、变更请求与工作树入口 | Cordis 4.0.0-rc.11 / Loader 1.0.0-rc.8；插件设置页可提供导航图标；新增默认关闭的 `apply_patch` |
| `0.2.2-rc.1` | 11-04 | 手机/平板适配、聊天文本引用插入、历史会话复制为 Markdown、插件管理页富文本与「更新第三方插件包 + 热更新失败回滚」、实验性 `subagent_oar`/个性化推荐/开发者统计/变更请求与工作树；WebSocket 压缩、ETag；发送确认后才清草稿 | Cordis Core 4.1.0 / Loader 1.1.0 / Include 1.1.0；Node ≥ 24.9 正式生效；pi-ai 1.3.0；`agent/request` 路由只读；`tools.resolve/executable` 与提示词组装接口迁移；Session Projection 异步化；官方组合包迁移到 `dsh-official-bundles`；`run_code` 取消返回 `ABORTED` |

与本插件直接相关的三条修复（对本插件有利，不需被适配）：
- rc.1：**系统提示词未变化时复用已有上下文前缀缓存** —— 本插件注入段在会话内基本稳定，这一条正好减轻注入带来的缓存损失。
- rc.1：`AGENTS.md` 全局与项目分别用 `maxBytes` 预算，避免项目指令挤掉全局指令。
- rc.1：切换较小上下文模型前先用原模型压缩历史。

### 1.2 `0.2.0-rc.2 → 0.2.1-rc.5`（插件声明范围的缺口）

- `0.2.1-rc.1`（10-17）：**第三方插件版本兼容性优先按 `engines.dsh` 判断**；移除运行时 invariant 插件与各包 `./invariant` 导出；子路径插件不再读独立 `package.json`；移除工具展示的 `both` 混合模式；Agent Team 消息改投递 Inbox；Azure 提供方名统一。
- `0.2.1-rc.2`（10-17）：适配 DeepSeek-V4.1-Flash-1017、DeepSeek Search / Fetch API。
- `0.2.1-rc.3/rc.4/rc.5`：侧栏「更多」菜单与草稿修复、ACP 诊断输出修复、思考内容展示优化。

**整段性质判定**：`0.2.1-rc.5 → 0.2.2-rc.1` 不是纯体验修复段，它含一批公开接口迁移（Cordis 4.1、工具准入、提示词组装、会话投影、Node 门槛）。这些改动落在本插件绑定的面上有一部分，见 §3。

## 2. 版本闸门：PASS，但这是「没判」

实测（本机 0.2.1-rc.5 的官方函数）：

```text
runtime 0.2.1-rc.5
gate => PASS
```

> **复核（2026-11-07，0.2.2-rc.1）**：结论不变 —— 仍是 `PASS`，清单仍无 `engines.dsh` 与 `dsh-*` peer，
> 即依旧「没判」。已在 0.8.1 补齐声明，判定改为真判，矩阵见 §7.2。

原因不是兼容，而是插件清单里**既没有 `engines.dsh`，也没有任何 `@deepseek-ai/dsh*` 的 `peerDependencies`**：

```json
"engines": { "node": ">=22" }
```

`dsh-app-boot` 的判定顺序（`dsh-app-boot/lib/index.js:252-304`）是：有 `engines.dsh` 就只按它判；否则只看 `peerDependencies` 里的 `@deepseek-ai/dsh` / `@deepseek-ai/dsh-*`；两样都没有就无从判起。而 0.2.1-rc.1 起官方明确「版本兼容性优先按 `engines.dsh` 判断」——本插件正好落在这条新规则的盲区里。

后果：装到任何版本都报通过。普通插件行不匹配在宿主里是 `disabled:true`（静默），bundle 不匹配是整包 skip，都不报错。也就是说，将来某版真的改坏契约，安装与启动都不会拦住，只会表现为「读侧不注入 / 设置页不可用」这类无声失效——这正是 0.1.7-rc.1 已经发生过一次的失败模式（见 `docs/dsh-0.1.7-migration.md`）。

## 3. 契约面逐项核对

### 3.1 静态差分（0.2.1-rc.5 → 0.2.2-rc.1，tarball 与安装树对比）

| 面 | 插件用法 | 目标版现状 | 判定 |
| --- | --- | --- | --- |
| `tools.register` | `ctx.tools.register({ name, description, parameters, output:{schema,render}, execute })`（`lib/tools.mjs:107/353/547`） | `register(definition, options?)` 签名不变；`ToolDefinition` 仍要求 `output: { schema, render(args,value) }`、`execute` 返回规范值；`ToolsService` 与执行器插件拆分，属实现层 | 同名同形 ✅ |
| `defineTool` | 未使用 | **复核更正**：`0.2.2-rc.1` 仍从 `dsh-tools` 导出 —— `lib/types/index.d.ts:147` `export * from './schema.ts'`，`schema.d.ts:248` 声明，`lib/index.js:665` 的导出表里也有 `defineTool`。原「0.2.2 起不再从 index 导出」的说法**不成立** | 不受影响 ✅ |
| `systemPrompt.section()` / `.context()` | `{ name, order, text, interpolate }`（`lib/sections.mjs:358-369`） | 签名与 `interpolate` 语义不变 | 同名同形 ✅ |
| `system-prompt/assemble` | 读 `result.sections`、逐段回写 `{...section, text, interpolate:false}`、`return {...result, sections}`（`lib/sections.mjs:392-462`） | 瀑布入参类型由 `PromptAssembly` 改名为 `PromptPresentation`（**不再含 `tools`**，工具声明归各 provider）；我们的实现不读写 `assembly.tools`，且用展开复制 | 结构性兼容 ✅（类型注释需跟） |
| `SECTION_ORDERS` | 本地副本 520/521/522 + context 560 | 只增不减：新增 `TOOL_APPLY_PATCH 1350`、`TOOL_SCHEDULE 2500` | 不冲突 ✅（本地副本要同步） |
| `settings.configure(opts, fiber)` | `lib/settings.mjs:243` 传 `ctx.fiber` | 实现由 `const fiber = owner` 改为 `owner.ctx.fiber`；Cordis 4.1.0 的 Fiber 仍有 `.ctx`（`cordis/lib/index.js:346`） | 兼容 ✅（`.d.ts` 未更新，类型面滞后） |
| `ctx.skills.register` | 知识 skill 注册（`lib/sections.mjs`） | `dsh-skill` 0.2.1-rc.5 与 0.2.2-rc.1 的 `lib/types/index.d.ts` 差分**为空** | 同名同形 ✅ |
| 事件面 | `agent/pre-step`、`agent/created`、`agent/error`、`agent/turn-stopping`、`session/event`、`session/flush`、`session/disposed`、`system-prompt/assemble` | 八个事件全部仍在（`dsh-agent` / `dsh-session` / `dsh-system-prompt` 类型面命中） | 同名同形 ✅ |
| 客户端 | `slots.register({ name:'settings.section', ... })` + `configForms` 的 `getSnapshot/subscribe/mutate/describe` | **复核**：`settings.section` 槽仍在 —— `dsh-client-ui-settings-general/lib/types/client/shell-contract.d.ts:15-20,43-47,55`，投影字段仍是 `{ id, order, label }`；同级多了一个可选的 `settings.section.icon` | 同名同形 ✅（图标未接） |
| 会话投影 | 未使用 | 0.2.2 注册改异步 | 不受影响 ✅ |
| 提示词 `order` 硬编码 | 无（走本地常量表） | — | 不受影响 ✅ |

### 3.2 隔离彩排（`0.2.2-rc.1` 真宿主）

沙箱内 `dsh plugin --profile t add` 走不通：pnpm 存储目录在只读文件系统上（`ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK` / `os error 30`，两次尝试含自定义 `.npmrc` 的 `store-dir`），属环境限制，不是插件问题。改用等价的手工装载路径（`link:` 依赖 + `dsh.profile.bundles` 注册）取证：

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 组合解析 | `dsh --profile t --dump-config` | `EXIT=0`、stderr 空；入口 `- id: tdai-memory / name: dsh-tdai-memory-plugin` 在位，无 skip / incompatible 告警 |
| 真 import | `dsh --profile t --dump-config-schema` | **复核更正**：`0.2.2-rc.1` + `dsh-base`/`dsh-web-app` 组合下是 `EXIT=1`、930,101 字节，`x-cordis.diagnostics` 8 条（4 条 warning + 4 条 `unrecognized Loader tree carrier`）。同一 profile **不装本插件**的基线同样 `EXIT=1`、同样 8 条、888,718 字节，**差集 0** ⇒ 这 8 条是官方 preset schema 投影器噪声，与本插件无关。原「EXIT=0 / 诊断为空」那组数字来自更瘦的 profile 组合，不足以证明插件干净 —— 判定应改用「与基线的诊断差集」 |
| 现有单测基线 | `npm test` | `EXIT=0`（含 prompt budget、secret scan） |

`dump-config` 只做组合解析、`dump-config-schema` 也只 import 不 mount，所以两者证明的是「**装得上、import 得进、Config 能进 settings 表单**」，**不证明**运行时读侧/写侧真的工作。

### 3.3 已在 0.2.1-rc.5 上被真事实验证的证据

本次会话本身即证据：system prompt 里的 TDAI 装载状态、L1 召回、云端 skill 召回、14 个 `tdai_*` 工具、设置面板均在生产 profile（`~/.dsh/profiles/web` + `link:`）上工作。即 0.2.1-rc.5 的读侧、召回、工具注册、settings 契约已被实际跑过；插件只是没把这件事写进声明。

## 4. 需调整清单

### P0（不修则闸门永远失明 / 文档与实际不符）—— **已完成（0.8.1）**

1. **补版本声明**：`package.json` 增加（✅ 已落）
   ```json
   "engines": { "node": ">=24.9", "dsh": ">=0.2.1-rc.5 <0.3.0-0" }
   ```
   - 用 `engines.dsh` 而不是只写 peer：0.2.1-rc.1 起官方优先按它判，且它不依赖插件是否 import 了某个 dsh 包。
   - 上界必须写 `<0.3.0-0`：`<0.3.0` 会把 `0.3.0-rc.1` 放进来。
   - 下界取 `0.2.1-rc.5`（实测在跑的那一档）保守；若要保留 `0.2.0-rc.2` 老用户，需按版本逐档实测后再放宽，不能凭推断。
   - `engines.node` 同步抬到 `>=24.9`：现在写的 `>=22` 与 0.2.2 的硬门槛矛盾，会让老 Node 用户装上一个起不来的组合。
2. **更新测试范围声明**：`README.md` / `README_CN.md` / `CHANGELOG.md` 的「已验证版本」从 `0.2.0-rc.2` 改为实测通过后的版本号。

### P1（契约要跟，不改也不会立刻炸，但会掩盖真问题）

3. **同步 `SECTION_ORDERS` 本地副本**：`lib/sections.mjs` 顶部注释与 `test/section-registry.test.mjs` 里的 DSH 保留表补 `TOOL_APPLY_PATCH 1350`、`TOOL_SCHEDULE 2500`。这张表是手工副本，DSH 改表测试不会自动变红。
4. **`system-prompt/assemble` 的类型注释**：注明 0.2.2 起瀑布入参是 `PromptPresentation`（无 `tools`），并写明「只读 `sections`、不读 `tools`」是**有意为之的兼容点**——将来若有人想在这里筛工具，会直接踩到「工具声明归 provider」的新语义。
5. **`settings.configure` 的 owner 语义**：现在传 `ctx.fiber` 在新旧两版都对（新版内部取 `owner.ctx.fiber`，Cordis 4.1 的 Fiber 有 `.ctx`），但这是**巧合式兼容**。加一行注释写清依赖的是 `Fiber.ctx`，并在冒烟里显式验「面板保存后立即生效」（volatile 通道）。

### P2（真机冒烟与可选跟进）

6. **真机冒烟清单**（见 §5 阶段 B）——这是唯一还没做的证据。
7. 可选：`ToolRegistrationOptions.when`（0.2.2 新增的按步骤启用条件）。当前插件用运行期判断 `readEnabledFor(session)` 屏蔽工具，逻辑等价但工具仍出现在模型声明里；接 `when` 能让不开读侧的会话连工具声明都不占 token。
8. 可选：设置页导航图标（0.2.2 新增），纯体验项，与兼容无关。

## 5. 适配计划

> **执行状态（2026-11-07 复核）**：阶段 A 已落（`package.json` 的 `engines.dsh` / `engines.node` /
> 版本号 0.8.1 + README/README_CN/CHANGELOG 的验证版本）；阶段 B 的 1~5 项已由真机与隔离彩排覆盖，
> 6~8 项（设置页保存热更新 / 写侧回流 / 子 agent 抑制）**未做**；详见 §7。P1 的注释与本地表同步未动。

**阶段 A · 代码与声明（预计 0.5 天，全部可回滚）**

1. `package.json`：加 `engines.dsh`，抬 `engines.node`；版本号 `0.8.0 → 0.8.1`（纯兼容性声明变更，不改行为）。
2. 同步 §4.3、§4.4、§4.5 的三处注释/测试常量。
3. 跑 `npm test`，必须仍 `EXIT=0`。
4. 验收：`evaluatePluginCompatibility` 对 `0.2.1-rc.5`、`0.2.2-rc.1` 返回 PASS，对 `0.3.0-rc.1` 返回 REJECT（负对照必须做，否则等于没加闸门）。

**阶段 B · 隔离彩排 + 真机冒烟（预计 0.5 天，必须在同一宿主上进行）**

沙箱里 pnpm 存储目录只读，这一步要在你自己的 WSL 终端跑（或给 `store-dir` 指到工作区）：

```bash
mkdir -p /tmp/dsh-rehearsal/host && cd /tmp/dsh-rehearsal/host
printf '{"name":"rehearsal-host","private":true,"version":"0.0.0"}\n' > package.json
npm install @deepseek-ai/dsh@0.2.2-rc.1 --no-audit --no-fund
mkdir -p /mnt/d/workspace/github/dsh-tdai-memory-plugin/test/.tmp/rehearsal/home
export DSH_HOME=/mnt/d/workspace/github/dsh-tdai-memory-plugin/test/.tmp/rehearsal/home
./node_modules/.bin/dsh plugin --profile t add /mnt/d/workspace/github/dsh-tdai-memory-plugin
./node_modules/.bin/dsh --profile t --dump-config | grep -A2 'id: tdai-memory'
```

冒烟项（每项都要有可复制的观察点，不接受「看起来正常」）：

| # | 冒烟项 | 通过标准 | 若失败的处置 |
| --- | --- | --- | --- |
| 1 | 安装期闸门 | `dsh plugin add` 不报 `incompatible`；新声明下若报 REJECT，说明范围写错 | 改范围重签 |
| 2 | 启动 | 启动日志含 `[tdai-memory] settings: namespace "tdai-memory" served` | 属 settings/Config 契约变，回 P1.5 |
| 3 | 读侧注入 | 一轮对话的 system prompt 里出现 `<tdai_profile_memory>` | 属 assemble/section 契约变 |
| 4 | L1 召回 | 与历史话题相关的输入能触发召回块 | 属 `agent/pre-step` 契约变 |
| 5 | 工具 | 模型能调到一个只读工具（如 `tdai_memory_search`）并拿到结果文本 | 属 tools 契约或 executor 拆分 |
| 6 | 设置页 | 打开「设置 → TDAI Memory」改一个数字并保存，**立即**再读为新值（不重启） | 属 volatile 通道变（Cordis 4.1 配置访问） |
| 7 | 写侧 | 一轮对话后 MemoryCore 收到 `/v3/conversation/add` | 属 `session/event` / `agent/turn-stopping` 变 |
| 8 | 子 agent | 派一个子 agent，确认默认不注入身份/记忆（`subagentInjectionEnabled=false`） | 属 `session.header.origin` 语义变 |

**阶段 C · 声明与发布（预计 0.5 天）**

9. 冒烟全绿后把 `engines.dsh` 下界与 README/CHANGELOG 的验证版本对齐到 `0.2.2-rc.1`，发 `0.8.1`。
10. 若 8 项中有任何一项失败：不要放宽闸门，把失败项写成 `docs/dsh-0.2.2-migration.md` 的差异记录，按契约面修，修完重跑阶段 B。

**回滚口径**：阶段 A 的改动只有 `package.json` + 注释 + 测试常量，`git checkout -- .` 即回退；插件已被 `link:` 进生产 profile，改坏只会影响本机一次启动，重装即恢复。

## 6. 未验证项（写清，不当结论用）

> 本节是审计当天的状态。11-07 二次复核的实际情况见 §7：读侧注入 / L1 召回 / 工具执行已由真机证实，
> 设置页保存热更新、写侧回流、子 agent 抑制三项仍未做。

| 项 | 状态 | 影响 |
| --- | --- | --- |
| 0.2.2-rc.1 上的运行时行为（注入 / 召回 / 工具执行 / 写侧 / 子 agent） | **未验证**（只做了组合与 import） | 阶段 B 才见分晓 |
| 0.2.2-rc.1 上设置页的实质渲染与保存后热更新 | **未验证**（客户端契约 d.ts 未变，但未真点） | 最可能的静默失效点 |
| `0.2.0-rc.2`（当前声明的最低档）在新代码下是否仍可用 | 未重测 | 决定 `engines.dsh` 下界能不能放宽 |
| `dsh plugin add` 的官方安装路径在本机沙箱内 | 被 pnpm 只读存储阻塞 | 需在你自己的终端跑一次 |

## 7. 2026-11-07 二次复核（在 `0.2.2-rc.1` 真宿主上）

复核目的：审计稿里 P0/P1/P2 有没有做完、§3 的每条判定在**实际运行的那一版**上是否成立、
以及「补完声明之后插件还能不能用」。

### 7.1 环境（实测）

| 项 | 值 | 取得方式 |
| --- | --- | --- |
| 运行版 DSH | `0.2.2-rc.1` | `dsh --version`；`require('<安装根>/package.json').version` |
| npm `latest` | `0.2.2-rc.1` | `npm view @deepseek-ai/dsh dist-tags --json` |
| 宿主 Node 门槛 | `engines.node: >=24.9.0` | 读安装根 `package.json`；本机 `v24.22.2` ✅ |
| 生产 profile | `~/.dsh/profiles/web`，`dsh-tdai-memory-plugin` 为 `link:` 指向本仓库 | 读 profile `package.json` |

### 7.2 版本闸门（补完 `engines.dsh` 之后）

清单：`"engines": { "node": ">=24.9.0", "dsh": ">=0.2.1-rc.5 <0.3.0-0" }`，版本号 `0.8.1`。
用宿主安装树里的官方函数逐版跑：

| 运行时 | 结果 | 用途 |
| --- | --- | --- |
| `0.2.1-rc.4` | REJECT | 下界有效性 |
| `0.2.1-rc.5` | PASS | 下界（已真机跑过的一档） |
| `0.2.2-alpha.3` / `0.2.2-rc.1` / `0.2.3` | PASS | 目标区间 |
| `0.2.0-rc.2` | REJECT | 旧声明范围不再放行（有意收紧） |
| `0.3.0-rc.1` | REJECT | **负对照**：证明上界写成 `<0.3.0-0` 而不是 `<0.3.0` |

### 7.3 契约面复核（逐条落到 0.2.2-rc.1 安装树）

| 面 | 复核证据（路径:行） | 判定 |
| --- | --- | --- |
| `tools.register` | `dsh-tools/lib/types/index.d.ts:50` `register(definition, options?)`；`contracts.d.ts:25` `output` 仍必填 | 同名同形 ✅ |
| `defineTool` | `index.d.ts:147` 仍 `export * from './schema.ts'`；`schema.d.ts:248` 声明；`lib/index.js:665` 导出 | 原稿此条**说错**，已改；插件未用，零影响 ✅ |
| `systemPrompt.section` | `dsh-system-prompt/lib/types/index.d.ts:47-59`（`interpolate` 语义未变） | ✅ |
| `system-prompt/assemble` | `index.d.ts:114-118`：`PromptPresentation = { sections, contexts, variables }`，**无 `tools`**；`AssembledSection` = `{ name, text, interpolate? }`（:85-92），插件展开复制 + 只读 `sections` | 结构兼容 ✅ |
| `SECTION_ORDERS` | 宿主 `dsh-system-prompt/lib/index.js:10-44`：新增 `TOOL_APPLY_PATCH 1350`、`TOOL_SCHEDULE 2500`；500–599 段仍只有 `PLAN_POLICY 500` | 无冲突 ✅ |
| `CONTEXT_ORDERS` | 同文件 `:46-54`，只有 100–210 | 插件 `context` 用 560，无冲突 ✅ |
| `settings.configure` | `dsh-settings/lib/index.js:371` `const fiber = owner.ctx.fiber`；插件传 `ctx.fiber`（`lib/settings.mjs:243`） | 能跑，属巧合式兼容 ⚠️ |
| `ctx.skills.register` | `dsh-skill/lib/types/index.d.ts:257` `register(skill: SkillRegistration)` | ✅ |
| 八个事件 | `agent/*` 在 `dsh-agent/lib/types/runtime-types.d.ts`；`session/*` 在 `dsh-session/lib/types/index.d.ts`；`system-prompt/assemble` 在 `dsh-system-prompt/lib/types/index.d.ts` | 全部存在 ✅ |
| 会话投影 | 插件无 `sessionProjection` 引用（`grep` 空） | 不受影响 ✅ |

### 7.4 隔离彩排复现（`0.2.2-rc.1` 真宿主 + 手工 `link:` 装载）

`DSH_HOME=test/.tmp/verify-022/home`，profile `t` = `dsh-base` + `dsh-web-app` + 本插件（`link:`），
另建一个只装 `dsh-base` + `dsh-web-app` 的 `base` profile 做基线。

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 组合解析 | `dsh --profile t --dump-config` | `EXIT=0`、stdout 48,113B、stderr **0B**；`- id: tdai-memory / name: dsh-tdai-memory-plugin` 在位；skip / incompatible 告警 **0** |
| 真 import | `dsh --profile t --dump-config-schema` | `EXIT=1`、930,101B、诊断 8 条；**同口径基线**（不装插件）`EXIT=1`、888,718B、同样 8 条 ⇒ **差集 0**。8 条全是官方 preset 投影器噪声（`unrecognized Loader tree carrier` ×4 + 4 条 config 投影 warning） |
| 单测 | `npm test` | `EXIT=0`（含 prompt budget 与 secret scan） |

结论：插件对 `dump-config-schema` 的诊断**贡献为零**；`EXIT=1` 不是插件引起的，也不是 0.2.2 的回归。

### 7.5 真机行为（生产 profile `web`，本轮会话即样本）

| 面 | 观察点 | 状态 |
| --- | --- | --- |
| 读侧注入 | system prompt 里出现 `<session_context>`、`<tdai_profile_memory>`（L3 + L2 索引）、`<knowledge_tools>` | ✅ 实测 |
| L1 召回 | 本轮召回 5 条 `<tdai_recalled_l1_memories>` | ✅ 实测 |
| 云端 skill 召回 | 本轮召回 5 条候选 + 1 条按需加载 | ✅ 实测 |
| 工具注册 + 执行 | 14 个 `tdai_*` 工具在列；本轮真调 `tdai_memory_search`，返回 3 条记忆 | ✅ 实测（含 `output.render`） |
| 知识 skill | `<knowledge_tools>` 段正常渲染；运行时 skill 注册路径未单独取证 | 部分 |
| 设置页 | `settings.configure` / `describe()` 路径静态对齐；**未真点保存** | ⚠️ 未验证 |
| 写侧回流 | 需等本轮 `agent/turn-stopping` 之后看 MemoryCore | ⚠️ 未验证 |
| 子 agent 抑制 | 未派子 agent 验证 `subagentInjectionEnabled=false` | ⚠️ 未验证 |

### 7.6 结论

1. 插件在 `0.2.2-rc.1` 上**能用**：读侧注入、两路召回、工具注册与执行都是真机跑出来的，不是推演。
2. §3 的契约判定除 `defineTool` 一条外全部成立；§3.2 的 schema 数字按 7.4 更正。
3. 闸门失明已修：`engines.dsh` + `engines.node` 落地，正负对照都跑过，插件从此不会在没跑过的版本上静默「报通过」。
4. 剩下三项（设置页保存热更新 / 写侧回流 / 子 agent 抑制）仍未冒烟，属 P2，不影响本次声明。
