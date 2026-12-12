/**
 * 设置卡片一致性测试（client.card.tsx ↔ settings schema ↔ 构建产物 client.js）。
 *
 * 卡片是唯一一个"改了不 rebuild 也不报错"的地方，历史上踩过两类静默坑：
 *   1. 面板里加的字段没进 settings schema / SCHEMA_KEYS → 用户改了面板，值落不进 config；
 *   2. 改了 client.card.tsx 忘了 `node build-card.mjs` → 浏览器里跑的还是旧卡片。
 * 这个测试把两条都钉死，另外覆盖新增的「L1 召回条数上限」归一化逻辑
 * （数值必须转成 number，越界收敛，空串回落）与身份缺失判定。
 *
 * 做法：用 esbuild 把 tsx 转成临时 ESM 再 import —— 不引 jsdom，也不为了可测性
 * 把卡片拆成两层组件；转换本身顺带充当 tsx 的语法检查。
 *
 * 运行：node test/settings-card.test.mjs
 */
import assert from 'node:assert'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { transform } from 'esbuild'
import { buildSettingsSchema, SCHEMA_KEYS, VOLATILE_KEYS, PATCH_ONLY_KEYS } from '../lib/settings.mjs'
import { liveValue, normalizeWorkspacePath } from '../config.mjs'
import { buildCardText } from '../build-card.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

// ── 1) 把卡片转成可 import 的 ESM（顺带做 tsx 语法检查）──────────────────────
const tsx = readFileSync(join(root, 'client.card.tsx'), 'utf8')
const { code } = await transform(tsx, { loader: 'tsx', format: 'esm', jsx: 'transform', target: 'esnext' })

const tmpDir = join(here, '.tmp')
mkdirSync(tmpDir, { recursive: true })
// 卡片值导入了 client.recall-roi.tsx（召回 ROI Tab / 图标）：一起转成 ESM 放到同目录，
// 并把相对导入改指 .mjs（Node 不认 .tsx）。
const roiTsx = readFileSync(join(root, 'client.recall-roi.tsx'), 'utf8')
const { code: roiCode } = await transform(roiTsx, { loader: 'tsx', format: 'esm', jsx: 'transform', target: 'esnext' })
const roiFile = join(tmpDir, 'client.recall-roi.mjs')
writeFileSync(roiFile, roiCode, 'utf8')
const tmpFile = join(tmpDir, 'card.mjs')
writeFileSync(tmpFile, code.replace('./client.recall-roi.tsx', './client.recall-roi.mjs'), 'utf8')
let card
try {
  card = await import(pathToFileURL(tmpFile).href)
} finally {
  // 模块已进缓存，文件可以立刻删掉（异常路径下也由 .gitignore 兜住）
  rmSync(tmpFile, { force: true })
  rmSync(roiFile, { force: true })
}

assert.ok(card.CARD_FIELDS, '卡片应导出 CARD_FIELDS（面板字段的单一事实来源）')
const { toggles, numeric, identity, text, workspace } = card.CARD_FIELDS

// ── 2) 卡片字段 ⊆ settings schema：面板能改的，都能落进 config ───────────────
const cardKeys = [
  ...toggles.map((t) => t.key),
  ...Object.keys(numeric),
  ...identity.map((f) => f.key),
  ...text.map((f) => f.key),
  // 工作区规则表是数组节点，不在 toggles/numeric/identity/text 任一组里，
  // 但它是面板可编辑字段，必须同样落进 schema。
  workspace.master,
  workspace.rules,
]
for (const key of cardKeys) {
  assert.ok(SCHEMA_KEYS.includes(key), `面板字段 "${key}" 不在 settings schema 里 → 用户改了不会生效`)
}
// 反向：schema 里剩下的字段是**有意只走 env** 的，列出来防止有人误删了面板入口
// （apiKeyEnv 是"密钥所在的环境变量名"，属于部署期配置，不该让用户往面板里填）
const PANEL_LESS_BY_DESIGN = ['apiKeyEnv', 'l2BlockBudgetChars', 'l2MinRatio', 'timeoutMs', 'recallTimeoutMs', 'assetLoadBudgetMs', 'assetRetryCooldownMs']
for (const key of SCHEMA_KEYS) {
  if (PANEL_LESS_BY_DESIGN.includes(key)) continue
  assert.ok(cardKeys.includes(key), `schema 字段 "${key}" 在面板里没有入口，也不在 PANEL_LESS_BY_DESIGN 白名单里`)
}
assert.deepEqual(PATCH_ONLY_KEYS, PANEL_LESS_BY_DESIGN, 'lib/settings.mjs 的 PATCH_ONLY_KEYS 与本测试的白名单必须一致')

// ── 2c) Bot 会话 · ds-bot：7 个字段全上板，串联关系与方案 §3.1 一致 ──────────
//
// 上面 2) 已保证这 7 个键都在 schema / volatile 里；这里把**开关树**钉死：
// `dimmedBy` 就是置灰依据（列表里任一开关关闭 → 本项置灰，渲染行为见
// settings-card-render.test.mjs）。方案 §3.1 的 dimmedBy 表是面板文案的唯一依据。
const DSBOT_KEYS = [
  'dsbotAwarenessEnabled', 'botSkillInjectEnabled', 'botWritebackEnabled',
  'botContextDistillEnabled', 'botContextMessages', 'botContextReuseMemory', 'dsbotLedgerPath',
]
{
  for (const key of DSBOT_KEYS) assert.ok(cardKeys.includes(key), `Bot 会话字段 "${key}" 应出现在面板里`)

  const byKey = Object.fromEntries(toggles.map((t) => [t.key, t]))
  assert.deepEqual(byKey.dsbotAwarenessEnabled.dimmedBy, undefined, '总闸是根，不受其它开关约束')
  assert.deepEqual(byKey.botSkillInjectEnabled.dimmedBy, ['dsbotAwarenessEnabled', 'enabled', 'skillsEnabled'])
  assert.deepEqual(byKey.botWritebackEnabled.dimmedBy, ['dsbotAwarenessEnabled', 'captureEnabled'])
  assert.deepEqual(byKey.botContextDistillEnabled.dimmedBy, ['dsbotAwarenessEnabled', 'botWritebackEnabled'])
  assert.deepEqual(byKey.botContextReuseMemory.dimmedBy, ['dsbotAwarenessEnabled', 'botWritebackEnabled'])
  // 子项的每一级父开关都必须在 dimmedBy 里，否则"关了父项但子项看起来还能开"
  for (const [child, parent] of [
    ['botSkillInjectEnabled', 'enabled'],
    ['botSkillInjectEnabled', 'skillsEnabled'],
    ['botWritebackEnabled', 'captureEnabled'],
    ['botContextDistillEnabled', 'botWritebackEnabled'],
    ['botContextReuseMemory', 'botWritebackEnabled'],
    ['botContextMessages', 'botWritebackEnabled'],
  ]) {
    const chain = (byKey[child] ?? numeric[child])?.dimmedBy ?? []
    assert.ok(chain.includes(parent), `「${child}」的 dimmedBy 应包含父开关 ${parent}`)
  }

  // 默认值：总闸 / skill 注入 / 蒸馏开；回写 / 复用关（回写写 L0 不可逆，首次上线手动打开）
  for (const key of ['dsbotAwarenessEnabled', 'botSkillInjectEnabled', 'botContextDistillEnabled']) {
    assert.notEqual(byKey[key].defaultOff, true, `「${byKey[key].label}」默认应为开`)
  }
  for (const key of ['botWritebackEnabled', 'botContextReuseMemory']) {
    assert.equal(byKey[key].defaultOff, true, `「${byKey[key].label}」默认应为关`)
  }

  // 身份与记忆对 Bot 会话**恒关**：面板上不能出现这两个开关（方案 §3.1 明确不给）。
  // 面板上一个能开的东西，早晚会被当成受支持的用法。
  for (const key of ['botIdentityEnabled', 'botMemoryEnabled', 'injectBotIdentity', 'injectBotMemory',
    'dsbotIdentityInjectEnabled', 'dsbotMemoryInjectEnabled', 'botInjectIdentity', 'botInjectMemory']) {
    assert.ok(!cardKeys.includes(key), `Bot 会话不该有身份 / 记忆开关（方案 §3.1）：${key}`)
  }
  for (const t of toggles) {
    assert.ok(!/注入身份|注入记忆/.test(t.label), `开关「${t.label}」不该存在：身份与记忆对 Bot 会话恒关`)
  }

  // 群聊窗口条数：0 是有效语义（= 不蒸），不是一个"留空"的占位
  assert.deepEqual(numeric.botContextMessages, {
    min: 0, max: 20, label: '群聊窗口条数', dflt: 5,
    dimmedBy: ['dsbotAwarenessEnabled', 'botWritebackEnabled'],
  })

  // 普通文本框（不是身份字段：不参与 identitySource / 身份告警）
  assert.deepEqual(text.map((f) => f.key), ['botContextModel', 'dsbotLedgerPath'])
  assert.deepEqual(text.find((f) => f.key === 'botContextModel').dimmedBy,
    ['dsbotAwarenessEnabled', 'botWritebackEnabled'], '蒸馏模型只在 Bot 回写开着时有意义')
  assert.ok(!identity.some((f) => f.key === 'dsbotLedgerPath'), '台账路径不该混进 IDENTITY_FIELDS')
  assert.ok(!identity.some((f) => f.key === 'botContextModel'), '蒸馏模型不是身份字段')
  assert.ok(!card.CARD_FIELDS.requiredIdentity.includes('dsbotLedgerPath'), '台账路径不该进 requiredIdentity')
}

// ── 2b) volatile 契约：它才是"面板可见性"的开关 ──────────────────────────────
//
// 2026-09-25 事故：schema 里一个 volatile 字段都没有 → `dsh-settings` 的
// `volatileForm()` 返回 undefined → `describe()` 直接跳过这个 entry →
// 客户端 `configForms.get(ns)` 恒为 unavailable，设置页显示"设置当前不可用"。
// 所以这两条是硬约束：① 至少一个 volatile；② 面板上每个字段都得 volatile。
const schema = buildSettingsSchema()
{
  // 复刻 dsh-settings/lib/index.js 的 volatileForm（对象只保留 volatile 子字段）
  const volatileForm = (node) => {
    if (node.meta?.volatile) return node
    if (node.type === 'object') {
      const dict = Object.fromEntries(Object.entries(node.dict ?? {}).flatMap(([key, child]) => {
        const field = volatileForm(child)
        return field === undefined ? [] : [[key, field]]
      }))
      return Object.keys(dict).length === 0 ? undefined : { dict }
    }
    return undefined
  }
  const projected = volatileForm(schema)
  assert.ok(projected, 'Config 至少要有一个 volatile 字段，否则整个 entry 不进 settings.describe()')
  const projectedKeys = Object.keys(projected.dict ?? {})
  assert.deepEqual(projectedKeys, VOLATILE_KEYS, 'VOLATILE_KEYS 必须与实际 volatile 投影一致')
  for (const key of cardKeys) {
    assert.ok(projectedKeys.includes(key), `面板字段 "${key}" 必须 volatile，否则用户在设置页看不到它`)
  }
  for (const key of PANEL_LESS_BY_DESIGN) {
    assert.ok(!projectedKeys.includes(key), `部署期字段 "${key}" 不该 volatile（会出现在设置页）`)
  }
  // volatile 字段校验后必须是 `{ get() }` 访问器：这是 loader 原地更新（不重新 apply）的协议。
  // 依赖 schemastery ≥3.18.4 —— 3.18.2 只认 meta 标记、不会生成访问器（实测）。
  const v = schema({ enabled: false })
  assert.equal(typeof liveValue(v.enabled), 'boolean', 'volatile 字段应可经 liveValue() 取值')
  assert.equal(typeof v.enabled, 'object', 'volatile 字段必须是 { get() } 访问器（schemastery ≥3.18.4）')
}

// ── 3) 召回条数上限：卡片的收敛区间必须与 schema 校验区间一致 ────────────────
const limit = numeric.recallLimit
assert.ok(limit, '卡片应声明 recallLimit 数值字段')
assert.equal(liveValue(schema({ recallLimit: limit.min }).recallLimit), limit.min, 'schema 应接受卡片下限')
assert.equal(liveValue(schema({ recallLimit: limit.max }).recallLimit), limit.max, 'schema 应接受卡片上限')
assert.throws(() => schema({ recallLimit: limit.min - 1 }), 'schema 应拒绝低于卡片下限的真数字')
assert.throws(() => schema({ recallLimit: limit.max + 1 }), 'schema 应拒绝高于卡片上限的真数字')
// 字符串必须被接受：组合层（cordis.patch.yml 的 env）只有字符串形态 `"8"`。
// 卡片保存时**仍然**转 number —— 用户层存数字，override 语义才干净。
assert.equal(
  liveValue(schema({ recallLimit: String(limit.min) }).recallLimit),
  String(limit.min),
  'schema 应接受 env 字符串（组合层形态）',
)

// ── 3b) 群聊窗口条数：收敛区间与 schema 一致，且 0 是**有效值**而非空串 ────────
{
  const messages = numeric.botContextMessages
  assert.equal(liveValue(schema({ botContextMessages: messages.min }).botContextMessages), messages.min, 'schema 应接受 0（= 不蒸）')
  assert.equal(liveValue(schema({ botContextMessages: messages.max }).botContextMessages), messages.max, 'schema 应接受 20')
  assert.throws(() => schema({ botContextMessages: messages.min - 1 }), 'schema 应拒绝负数')
  assert.throws(() => schema({ botContextMessages: messages.max + 1 }), 'schema 应拒绝高于 20 的真数字')
  // 0 必须落成数字 0，**不能**被当成空串 unset 掉（0 = 不蒸，是有效语义）
  assert.deepEqual(
    card.buildSaveOps({ botContextMessages: '0' }, ['botContextMessages']).ops,
    [{ op: 'set', path: ['botContextMessages'], value: 0 }],
  )
  assert.equal(card.buildSaveOps({ botContextMessages: '99' }, ['botContextMessages']).ops[0].value, messages.max)
  assert.deepEqual(card.buildSaveOps({ botContextMessages: '' }, ['botContextMessages']).ops, [
    { op: 'unset', path: ['botContextMessages'] },
  ], '留空 = 回落 schema 默认 5')
}

// ── 3c) C7 的开关：卡片默认值必须与 schema 默认值一致 ──────────────────────
//
// 这是"面板改了不落 config"的静默失效点：卡片与 schema 的默认值不一致时，
// 用户看到的是一个值、实际生效的是另一个值。两边默认必须相等。
//
// C3（recallPerSourceMax）已于 2026-12-06 全量取证后移除，见 test/recall.test.mjs 的 20) 注释。
{
  const principles = toggles.find((t) => t.key === 'recallPrinciplesEnabled')
  assert.ok(principles, '卡片应声明 recallPrinciplesEnabled 开关（C7 单变量开关）')
  assert.equal(principles.defaultOff, true, 'C7 开关默认必须是关（默认开就没法做单变量 A/B）')
  assert.deepEqual(principles.dimmedBy, ['recallEnabled'], '「记忆召回」关掉时原则段开关应置灰')
  assert.equal(card.boolOn(liveValue(schema({}).recallPrinciplesEnabled), true), false, 'schema 默认也必须是 false')
  assert.equal(card.boolOn(liveValue(schema({ recallPrinciplesEnabled: 'true' }).recallPrinciplesEnabled), false), true,
    'env 字符串 "true" 必须算开（组合层只有字符串）')
}

// ── 4) 保存归一化：空串回落 / 数值转 number / 越界收敛 / 非法值拦下 ──────────
{
  // (a) 正常数值：必须落成 number（用户层存数字；schema 的 string 分支只服务组合层 env）
  const a = card.buildSaveOps({ recallLimit: '7' }, ['recallLimit'])
  assert.equal(a.error, '', '合法数字不应报错')
  assert.deepEqual(a.ops, [{ op: 'set', path: ['recallLimit'], value: 7 }])
  assert.equal(typeof a.ops[0].value, 'number', '落库值必须是 number，不是字符串')
  assert.equal(a.patch.recallLimit, 7, '收敛后的值应回填草稿')

  // (b) 留空 = unset（回落到 env / schema 默认 5）
  const b = card.buildSaveOps({ recallLimit: '' }, ['recallLimit'])
  assert.deepEqual(b.ops, [{ op: 'unset', path: ['recallLimit'] }])

  // (c) 越界收敛：超上限/低于下限都收敛，并给出面向用户的说明
  const c = card.buildSaveOps({ recallLimit: '999' }, ['recallLimit'])
  assert.equal(c.ops[0].value, limit.max, `超上限应收敛到 ${limit.max}`)
  assert.ok(c.adjusted.length === 1 && c.adjusted[0].includes(String(limit.max)), '收敛应记一句提示')
  assert.equal(card.buildSaveOps({ recallLimit: '0' }, ['recallLimit']).ops[0].value, limit.min)

  // (d) 小数向下取整（schema 是 step(1)）
  assert.equal(card.buildSaveOps({ recallLimit: '3.7' }, ['recallLimit']).ops[0].value, 3)

  // (e) 非数字：不提交，直接提示
  const e = card.buildSaveOps({ recallLimit: 'abc' }, ['recallLimit'])
  assert.ok(e.error.includes('数字'), '非数字应给出可读提示')
  assert.equal(e.ops.length, 0, '校验失败时不应产生任何写操作')

  // (f) 文本字段：空串 unset、非空 set；**没碰过的字段一个都不提交**
  const f = card.buildSaveOps({ teamId: 'team-x', agentId: '', endpoint: 'http://h:1' }, ['teamId', 'agentId'])
  assert.deepEqual(f.ops, [
    { op: 'set', path: ['teamId'], value: 'team-x' },
    { op: 'unset', path: ['agentId'] },
  ], '只提交 touched 里的字段，且空串走 unset')

  // (g) 所有写路径都必须是 schema 认识的字段（漏接 = 静默失效）
  for (const op of [...a.ops, ...f.ops]) {
    assert.ok(SCHEMA_KEYS.includes(op.path[0]), `写操作指向未知字段 ${op.path[0]}`)
  }
}

// ── 5) 身份缺失判定：与 readEnabled() 的四个必需字段一致 ─────────────────────
assert.deepEqual(card.missingIdentity({ serviceId: 'default', teamId: 't', agentId: 'a', userId: 'u' }), [], '身份齐全应无缺失')
assert.deepEqual(card.missingIdentity({ serviceId: 'default', teamId: 't', userId: 'u' }), ['agentId'])
assert.deepEqual(card.missingIdentity({ serviceId: '  ', teamId: 't', agentId: 'a', userId: 'u' }), ['serviceId'], '空白串算未填')
assert.deepEqual(card.missingIdentity(undefined), ['serviceId', 'teamId', 'agentId', 'userId'], '快照未就绪时不崩')

// ── 5b) 工作区规则保存前归一：空行 / 两栏都空 / 重复路径 ───────────────────────
{
  const { rows, error } = card.sanitizeWorkspaceAgents([
    { workspace: ' /mnt/d/a ', title: ' A ', teamId: ' t ', agentId: '' },
    { workspace: '/mnt/d/b', teamId: '', agentId: ' agt-b ' },
    { workspace: '', teamId: 't', agentId: 'a' },
    { workspace: '/mnt/d/c', teamId: '  ', agentId: '  ' },
    null,
  ])
  assert.equal(error, '')
  assert.deepEqual(rows, [
    { workspace: '/mnt/d/a', title: 'A', teamId: 't', agentId: '' },
    { workspace: '/mnt/d/b', title: '', teamId: '', agentId: 'agt-b' },
  ], '只保留有路径、且 team/agent 至少填一个的行；值要 trim')
  const dup = card.sanitizeWorkspaceAgents([
    { workspace: '/mnt/d/a', agentId: 'a1' },
    { workspace: '/mnt/d/a', agentId: 'a2' },
  ])
  assert.ok(dup.error.includes('工作区重复'), '重复路径应拦住保存，而不是静默丢一条')
  assert.deepEqual(card.asWorkspaceRows('[{"workspace":"/mnt/d/x","agentId":"ax"}]'), [
    { workspace: '/mnt/d/x', title: '', teamId: '', agentId: 'ax' },
  ], 'env 的 JSON 字符串形态应能回显到面板')
  assert.deepEqual(card.asWorkspaceRows('not json'), [])
}

// ── 5c) 判重必须与运行期同口径：/a/ 与 /a 是同一目录（否则前者被静默覆盖）──────
{
  // 运行期 normalizeWorkspacePath 的归一：去尾分隔符、折叠 ..、根路径保留
  for (const raw of ['/mnt/d/repo/a', '/mnt/d/repo/a/', '/mnt/d/repo//a', '/mnt/d/repo/../repo/a', '/']) {
    assert.equal(card.workspacePathKey(raw), normalizeWorkspacePath(raw),
      `面板判重键必须与 config.mjs 的归一一致：${raw}`)
  }
  assert.equal(card.workspacePathKey(''), '')
  assert.equal(card.workspacePathKey('   '), '')
  assert.equal(card.workspacePathKey('C:\\Repo\\A\\'), card.workspacePathKey('c:/repo/a'),
    'Windows 同一目录的不同写法应判为同一条')

  const trailing = card.sanitizeWorkspaceAgents([
    { workspace: '/mnt/d/repo/a', agentId: 'FIRST' },
    { workspace: '/mnt/d/repo/a/', agentId: 'SECOND' },
  ])
  assert.ok(trailing.error.includes('同一个目录'), `/a/ 与 /a 必须拦住保存：${trailing.error}`)
  assert.ok(trailing.error.includes('/mnt/d/repo/a'), '错误信息要点名是哪个路径')

  const dotted = card.sanitizeWorkspaceAgents([
    { workspace: '/mnt/d/repo/a', agentId: 'FIRST' },
    { workspace: '/mnt/d/repo/./a', agentId: 'SECOND' },
  ])
  assert.ok(dotted.error.includes('同一个目录'), '带 . 段的等价路径也要拦住')
}

// ── 5d) 相对路径必须拦住：运行期按插件进程 cwd 解析，规则永远不命中 ─────────────
{
  assert.equal(card.isAbsoluteWorkspacePath('/mnt/d/a'), true)
  assert.equal(card.isAbsoluteWorkspacePath('C:\\repo'), true)
  assert.equal(card.isAbsoluteWorkspacePath('c:/repo'), true)
  assert.equal(card.isAbsoluteWorkspacePath('\\\\server\\share'), true)
  assert.equal(card.isAbsoluteWorkspacePath('repo/a'), false)
  assert.equal(card.isAbsoluteWorkspacePath('./repo'), false)
  assert.equal(card.isAbsoluteWorkspacePath('~/repo'), false)
  assert.equal(card.isAbsoluteWorkspacePath(''), false)

  const relative = card.sanitizeWorkspaceAgents([{ workspace: 'repo/a', agentId: 'agt-a' }])
  assert.ok(relative.error.includes('绝对路径'), `相对路径应拦住保存：${relative.error}`)
  assert.deepEqual(relative.rows, [], '拦住时不应带出任何行')
}

// ── 5e) 开关的"有效布尔值"：env 传的是字符串 ────────────────────────────────
{
  assert.equal(card.boolOn(undefined, true), true, '缺省按默认值')
  assert.equal(card.boolOn(undefined, false), false)
  assert.equal(card.boolOn(true), true)
  assert.equal(card.boolOn(false, true), false)
  assert.equal(card.boolOn('true', false), true, 'env 的 "true" 必须算开')
  assert.equal(card.boolOn('false'), false, 'env 的 "false" 必须算关')
  assert.equal(card.boolOn('off'), false)
  assert.equal(card.boolOn('', false), false, '空串 = 没配 → 默认值')
  assert.equal(card.boolOn('', true), true)
}

// ── 6) 构建产物新鲜度：client.js 必须是当前 tsx 的产物 ───────────────────────
{
  const bundleRaw = readFileSync(join(root, 'client.js'), 'utf8')
  // esbuild 默认把非 ASCII 转义成 \uXXXX，比对前先还原
  const bundle = bundleRaw.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
  assert.ok(bundle.includes('window.__ModuleLoader__.load'), 'client.js 应是 __ModuleLoader__ 注册格式')

  // 每个开关的 label / hint、数值项 label、身份 / 路径字段 label 都必须出现在产物里；
  // 少一个就说明改了 tsx 没重建（浏览器里跑的是旧卡片）。
  const labels = [
    ...toggles.flatMap((t) => [t.label, t.hint]),
    ...Object.values(numeric).map((f) => f.label),
    ...identity.flatMap((f) => [f.label, f.hint]),
    ...text.flatMap((f) => [f.label, f.hint]),
  ].filter((s) => typeof s === 'string' && s.length > 0)
  const missing = labels.filter((label) => !bundle.includes(label))
  assert.equal(missing.length, 0, `client.js 缺少 ${missing.length} 个面板文案（忘了 npm run build:client？）：${missing.join(' / ')}`)

  // Bot 组的关键文案（最容易被"改了 tsx 忘了 rebuild"漏掉的就是 hint）
  for (const snippet of [
    '总闸：关掉后不索引 ds-bot 的 state.json',
    '身份与记忆对 Bot 会话恒不注入',
    '默认关，首次上线手动打开',
    '0 = 不蒸',
    '不接受',
  ]) {
    assert.ok(bundle.includes(snippet), `client.js 缺少 Bot 组文案「${snippet}」（忘了 npm run build:client？）`)
  }

  for (const key of cardKeys) {
    assert.ok(bundle.includes(key), `client.js 里找不到字段 "${key}"（忘了 npm run build:client？）`)
  }

  // ── DSH 0.1.7-rc.1 客户端契约（迁移护栏）────────────────────────────────────
  // settingsScope 服务与 settings.plugin.item 槽位都已从 DSH 删除；跑回旧名字的症状是
  // "卡片静默不挂载"（cordis 永远等不到依赖），所以必须在产物里钉死新契约。
  for (const dead of ['settingsScope', 'settings.plugin.item']) {
    assert.ok(!bundle.includes(dead), `client.js 仍引用已被 DSH 删除的 ${dead}`)
  }
  for (const live of ['configForms', 'settings.section']) {
    assert.ok(bundle.includes(live), `client.js 缺 0.1.7-rc.1 的新契约 ${live}`)
  }
  // 挂顶层设置导航（settings.section），不是「内置插件」里的二级 tab —— 后者在实测中
  // 会让人以为"没有设置项"。
  assert.ok(!bundle.includes('settings.plugins.tab'), 'client.js 不该再挂 settings.plugins.tab（藏得太深）')

  // ── 逐字节新鲜度（上面那些 label / key 检查只覆盖文案，漏得掉"改了逻辑没改文案"）──
  // 用 build-card.mjs 的同一份构建函数重新产一次，与已提交产物比对。
  {
    const expected = await buildCardText()
    if (expected !== bundleRaw) {
      const at = [...expected].findIndex((ch, i) => ch !== bundleRaw[i])
      const where = at < 0
        ? `长度不一致：产物 ${bundleRaw.length} 字节 / 预期 ${expected.length} 字节`
        : `首个差异在第 ${at} 字节`
      assert.fail(`client.js 不是当前 client.card.tsx 的产物（${where}）—— 请跑 npm run build:client`)
    }
  }
}

console.log('settings card tests passed: 字段↔schema 一致 / Bot 会话串联 / 数值归一化 / 身份判定 / client.js 与 tsx 同源')
