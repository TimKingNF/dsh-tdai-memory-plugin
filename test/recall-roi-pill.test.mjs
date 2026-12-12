/**
 * 召回 ROI 图标的渲染判据（不引 jsdom）。
 *
 * 为什么单独测：图标是「每轮都会渲染」的组件，最容易在静态渲染下直接抛错
 * （DOM 访问写在渲染期、fetch 写在渲染期、hook 顺序随 props 变化）。这里用
 * react-dom/server 把它渲出来，钉死四件事：
 *
 *   1. 没有记录（这一轮没召回）→ 渲染 null，不出图标、不占位；
 *   2. 有记录 → 显示「召回 X% · 引用 n/m」，并带 aria-haspopup（点击开面板）；
 *   3. 面板正文把「强引用 / 弱引用 / 不可判定 / 占比 / 证据」都写出来，
 *      并且**必须**带上「不是语义使用率」的说明（不许把近似说成定论）；
 *   4. 设置页 Tab 首次渲染是加载态，不发起请求、不碰 document。
 *
 * 运行：node test/recall-roi-pill.test.mjs
 */
import assert from 'node:assert'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { transform } from 'esbuild'
import React from 'react'
import ReactDOMServer from 'react-dom/server'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

const tsx = readFileSync(join(root, 'client.recall-roi.tsx'), 'utf8')
const { code } = await transform(tsx, { loader: 'tsx', format: 'esm', jsx: 'transform', target: 'esnext' })

const tmpDir = join(here, '.tmp')
mkdirSync(tmpDir, { recursive: true })
const tmpFile = join(tmpDir, 'recall-roi-pill.mjs')
writeFileSync(tmpFile, code, 'utf8')
let mod
try {
  mod = await import(pathToFileURL(tmpFile).href)
} finally {
  rmSync(tmpFile, { force: true })
}

const { RecallRoiPill, RecallRoiTab } = mod
assert.equal(typeof RecallRoiPill, 'function', '应导出 RecallRoiPill')
assert.equal(typeof RecallRoiTab, 'function', '应导出 RecallRoiTab')

const turn = {
  messageId: 'msg-1',
  sessionId: 's1',
  turn: 7,
  at: 1765500000000,
  recallTokens: 1812,
  promptTokens: 41000,
  sharePct: 4.4,
  segments: { principles: 0, l2: 1200, l1: 480, skills: 300, expand: 620 },
  counts: { items: 3, decidable: 3, strong: 1, weak: 1 },
  items: [
    {
      kind: 'l2', id: '技术开发-记忆插件项目.md', type: 'l2:scene', label: '技术开发-记忆插件项目.md',
      status: 'strong', clue: '技术开发-记忆插件项目.md', found: 'tool:tdai_read_scene',
      snippet: '', expandTokens: 620, totals: { recalls: 12, strong: 3, weak: 1 },
    },
    {
      kind: 'skill', id: 'tdai-l2-scene-relevance-recall', type: 'skill', label: 'tdai-l2-scene-relevance-recall',
      status: 'weak', clue: 'tdai-l2-scene-relevance-recall', found: 'text:tdai-l2-scene-relevance-recall',
      snippet: '…按 tdai-l2-scene-relevance-recall 先钉两条硬约束…', expandTokens: 0,
    },
    {
      kind: 'l2', id: '无线索.scene', type: 'l2:scene', label: '无线索.scene',
      status: null, clue: '', found: '', snippet: '', expandTokens: 0,
    },
  ],
}

// ── 1) 没有记录 → 什么都不渲染 ─────────────────────────────────────────────
{
  const html = ReactDOMServer.renderToStaticMarkup(React.createElement(RecallRoiPill, {}))
  assert.equal(html, '', '没有 messageId / 没有记录时渲染 null（不出图标）')
}

// ── 2) 有记录 → 图标文案 + 可点开面板 ──────────────────────────────────────
{
  const html = ReactDOMServer.renderToStaticMarkup(React.createElement(RecallRoiPill, { initialTurn: turn }))
  assert.ok(html.includes('召回 4.4% · 2/3'), `图标应显示「占比 · 引用/可判定」，实际：${html.slice(0, 240)}`)
  assert.ok(html.includes('aria-haspopup="dialog"'), '图标是可点开面板的按钮')
  assert.ok(html.includes('tdai-roi'), '要挂插件自己的样式类（不依赖宿主 CSS 模块）')
  assert.ok(html.includes('viewBox="0 0 16 16"'), '图标是自绘 SVG（不跨包导入宿主图标）')
}

// ── 3) 面板（把 turn 的明细一次渲染出来）───────────────────────────────────
{
  const Panel = mod.RoiPanel
  const html = ReactDOMServer.renderToStaticMarkup(React.createElement(Panel, { turn }))
  assert.ok(html.includes('本轮召回 ROI'), '面板标题')
  assert.ok(html.includes('1812 tokens'), '召回成本')
  assert.ok(html.includes('41.0k tokens'), '本轮请求 prompt')
  assert.ok(html.includes('4.4%'), 'token 占比')
  assert.ok(html.includes('强引用'), '强引用标记')
  assert.ok(html.includes('弱引用'), '弱引用标记')
  assert.ok(html.includes('不可判定'), '不可判定单列（不进引用率）')
  assert.ok(html.includes('tool:tdai_read_scene'), '证据串要露出来')
  assert.ok(html.includes('按 tdai-l2-scene-relevance-recall 先钉两条硬约束'), '弱引用要给命中原句供复核')
  assert.ok(html.includes('拉正文 620 tok'), '展开正文成本归属到条目')
  assert.ok(html.includes('历史：召回 12 次'), '条目历史计数')
  assert.ok(html.includes('不是语义使用率'), '必须写明这不是语义使用率（不许把近似说成定论）')
  assert.ok(html.includes('620'), '按需拉起正文 tokens 分项')
}

// ── 4) 占比不可得时不留 0（0 会被读成"召回免费"）───────────────────────────
{
  const noShare = { ...turn, promptTokens: null, sharePct: null, items: [] }
  const pill = ReactDOMServer.renderToStaticMarkup(React.createElement(RecallRoiPill, { initialTurn: noShare }))
  assert.ok(pill.includes('召回 2/3'), '没有占比时图标只显示引用数')
  const panel = ReactDOMServer.renderToStaticMarkup(React.createElement(mod.RoiPanel, { turn: noShare }))
  assert.ok(panel.includes('不可得'), '占比不可得时显式写「不可得」')
  assert.ok(!panel.includes('不可得%'), '不许出现「不可得%」这种拼接')
  assert.ok(panel.includes('本轮只注入了 L1'), '只有 L1 时说明不建条目统计')
}

// ── 5) 设置页 Tab：首次渲染是加载态（服务端渲染不发起请求）─────────────────
{
  const html = ReactDOMServer.renderToStaticMarkup(React.createElement(RecallRoiTab))
  assert.ok(html.includes('召回 ROI（L2 场景 + 云端 skill）'), 'Tab 标题')
  assert.ok(html.includes('读取中…'), '首次渲染是加载态')
  assert.ok(html.includes('只记账，不改召回内容'), '要说明开关只记账')
}

// ── 6) 面板皮肤：必须与宿主用量面板同一套（丢一条就会回到「颜色发糊」）──────
//
// 2026-12-12 实测根因：`--dsw-specific-menu` 是**半透明**的（深色 #303136a3 /
// 浅色 #fcfdfeb3），必须配 `backdrop-filter: var(--dsw-menu-backdrop-filter)`
// 才是宿主那种「磨砂 + 细描边」的观感；漏掉 blur 时背后正文直接透上来，
// 白肤发灰、黑肤发糊。这里把四条声明钉死，防止有人"简化"掉。
{
  const source = readFileSync(join(root, 'client.recall-roi.tsx'), 'utf8')
  const panelCss = source.slice(source.indexOf('.tdai-roi-panel {'), source.indexOf('.tdai-roi-head {'))
  assert.ok(panelCss.includes('background-color: var(--dsw-alias-bg-layer-1)'), '必须有**不透明**底面（半透明底色会把正文透上来）')
  assert.ok(panelCss.includes('linear-gradient(var(--dsw-specific-menu)'), '不透明底面上再叠宿主的菜单色调（保持与宿主同色系）')
  assert.ok(!/backdrop-filter\s*:/.test(panelCss), '不依赖 blur（容器内 backdrop root 会吃掉它，跨版本不可靠）')
  assert.ok(panelCss.includes('--dsw-elevation-stroke-color: var(--dsw-alias-border-l1)'), '必须带宿主的 0.5px 描边色')
  assert.ok(panelCss.includes('box-shadow: var(--dsw-elevation-prominent)'), '必须带宿主的抬升阴影')
  assert.ok(panelCss.includes('border-radius: var(--dsw-radius-lg)'), '圆角与用量面板一致')
  assert.ok(panelCss.includes('font-size: 12px') && panelCss.includes('line-height: 18px'), '字号行高与用量面板一致')
  // 只看声明，不看注释（注释里举了宿主 token 的字面值做对照）。
  const declarations = panelCss.replace(/\/\*[\s\S]*?\*\//g, '')
  assert.ok(!/#[0-9a-fA-F]{3,8}/.test(declarations), '面板里不许写死颜色（白/黑肤靠 token 跟随）')
  // 翻边：容器内绝对定位 + 按上下可用空间选边，否则靠近视口顶部的轮次会被裁掉标题。
  assert.ok(source.includes("data-side={side}"), '面板必须带 data-side（向上/向下翻边）')
  assert.ok(source.includes("side: 'above' | 'below'"), '翻边状态类型')
}

console.log('recall-roi pill tests passed: 无记录不出图标 / 文案与 aria / 面板强弱势与不可判定 / 原句复核 / 占比不可得 / 设置页加载态 / 不透明皮肤与翻边')
