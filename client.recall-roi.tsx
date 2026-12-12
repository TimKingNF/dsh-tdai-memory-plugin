/**
 * 召回 ROI 的客户端：每轮末尾的图标（交互照搬「用量」）+ 设置页的统计 Tab。
 *
 * ── 为什么不用宿主的面板组件 ────────────────────────────────────────────────
 *
 * 本插件的客户端 bundle 只有四个外部依赖（`react` / `react/jsx-runtime` /
 * `@deepseek-ai/cordis` / `@deepseek-ai/dsh-client-ui-slots` / `dsh-client-store`），
 * 面板与图标全部自绘、样式走 inline + 一段注入的 `<style>`：跨包值导入会被客户端
 * bundle 的纯度门禁拒绝，而且宿主内部模块（`stat-dialog` 之类）随版本变。
 * 代价是视觉上要手抄宿主的口径（圆角 / 字号 / 三级文字色 / 悬浮背景），收益是
 * 升级 DSH 不会把这块打挂。
 *
 * ── 图标的位置 ────────────────────────────────────────────────────────────
 *
 * 宿主只有 `conversation.chat.assistant-actions` 一个插槽能往消息图标行里放东西，
 * 而它渲染在 copy 与 branch **之间**、用量 pill 之前。要落在「用量之后」，只能给
 * 自己的容器加 `order: 999`（flex 顺序）把它排到行尾；宿主结构调整时它只会退回
 * copy/branch 之间，不报错、不丢功能。
 *
 * ── 面板为什么不用 portal ─────────────────────────────────────────────────
 *
 * portal 要 `react-dom`，给客户端 bundle 增加一个外部依赖就多一个「加载失败连设置
 * 卡一起挂」的风险。这里改成容器内绝对定位：锚在 pill 右上方（`right:0`），
 * 所以不会被聊天区的 `overflow-x: clip` 切掉，也不依赖 react-dom。
 *
 * ── 取数 ──────────────────────────────────────────────────────────────────
 *
 * 两个文档相对路径（与 `present.host` 同惯例，宿主挂在子路径下也能用）：
 *   api/tdai-memory/recall-roi/turn?messageId=…
 *   api/tdai-memory/recall-roi/stats
 * 每条 messageId 只请求一次（模块级缓存），404 = 这一轮没有召回 → 不出图标。
 */
import React from 'react'
import { createPortal } from 'react-dom'
import type { Context } from '@deepseek-ai/cordis'

const TURN_ROUTE = 'api/tdai-memory/recall-roi/turn'
const STATS_ROUTE = 'api/tdai-memory/recall-roi/stats'

/** 记录落盘比 turn/end 晚一点点：首次取不到时等一格再试一次。 */
const RETRY_MS = 800

export interface RoiItem {
  kind: string
  id: string
  type: string
  label: string
  status: 'strong' | 'weak' | 'none' | null
  clue: string
  found: string
  snippet: string
  expandTokens: number
  totals?: { recalls: number; strong: number; weak: number }
}

export interface RoiTurn {
  messageId: string
  sessionId: string
  turn: number
  at: number
  recallTokens: number
  promptTokens: number | null
  sharePct: number | null
  segments: { principles?: number; l2?: number; l1?: number; skills?: number; expand?: number }
  counts: { items: number; decidable: number; strong: number; weak: number }
  items: RoiItem[]
}

export interface RoiL2Row {
  id: string
  label: string
  recalls: number
  strong: number
  weak: number
  undecidable: number
  expandTokens: number
  citeRatePct: number | null
  zeroCite: boolean
}

export interface RoiScope {
  key: string
  workspace: string
  teamId: string
  agentId: string
  turns: number
  recalls: number
  citations: number
  citeRatePct: number | null
  recallTokens: number
  promptTokens: number
  avgSharePct: number | null
  topL2: RoiL2Row[]
  bottomL2: RoiL2Row[]
  zeroTypes: Array<{ type: string; recalls: number; strong: number; weak: number; items: number }>
}

export interface RoiStats {
  ok?: boolean
  generatedAt: string
  updatedAt: string | null
  storePath: string
  storeSize: number
  storeBlocked: boolean
  storeBlockReason?: string
  turnRecords: number
  totals: { scopes: number; turns: number; recalls: number }
  scopes: RoiScope[]
}

type Loaded<T> = { status: 'ok'; data: T } | { status: 'missing' } | { status: 'error' }

const turnCache = new Map<string, RoiTurn>()
const turnInflight = new Map<string, Promise<Loaded<RoiTurn>>>()

async function readJson(path: string): Promise<Loaded<any>> {
  try {
    const response = await fetch(path, { headers: { accept: 'application/json' } })
    if (response.status === 404) return { status: 'missing' }
    if (!response.ok) return { status: 'error' }
    const body = await response.json()
    return { status: 'ok', data: body }
  } catch {
    return { status: 'error' }
  }
}

/** 单轮明细（带缓存与单飞：一条消息只请求一次）。 */
export function loadTurn(messageId: string): Promise<Loaded<RoiTurn>> {
  if (!messageId) return Promise.resolve({ status: 'missing' })
  const cached = turnCache.get(messageId)
  if (cached) return Promise.resolve({ status: 'ok', data: cached })
  const running = turnInflight.get(messageId)
  if (running) return running
  const task = readJson(`${TURN_ROUTE}?messageId=${encodeURIComponent(messageId)}`)
    .then((result) => {
      if (result.status === 'ok' && result.data?.turn) {
        const turn = result.data.turn as RoiTurn
        turnCache.set(messageId, turn)
        return { status: 'ok', data: turn } as Loaded<RoiTurn>
      }
      return { status: 'missing' } as Loaded<RoiTurn>
    })
    .finally(() => { turnInflight.delete(messageId) })
  turnInflight.set(messageId, task)
  return task
}

// ── 样式：一段注入的 <style>（inline 写不了 :hover / 媒体查询）─────────────────

const STYLE_ID = 'tdai-roi-style'

const CSS = `
/* ── 外观口径 ────────────────────────────────────────────────────────────────
 *
 * 面板**逐条照抄**宿主的用量面板（dsh-client-ui-chat 的 stat-dialog.module.css）：
 * 半透明的 --dsw-specific-menu 必须配 backdrop-filter，否则背后正文会透出来，
 * 在白肤上偏灰、在黑肤上发糊 —— 这正是"颜色太模糊"的根因。缺了
 * --dsw-elevation-stroke-color / --dsw-elevation-prominent 还会丢掉那圈 0.5px 描边。
 *
 * 所有颜色只用 --dsw-alias-* 语义 token：宿主切主题时它们跟着换，不写死黑/白。
 * 字号行高对齐 12px / 18px，标题 12px 500 label-primary，正文 label-secondary，
 * 说明文字 label-tertiary —— 与用量面板同一套层级。
 */
.tdai-roi { display: inline-flex; align-items: center; order: 999; min-width: 0; position: relative; }
.tdai-roi-btn {
  display: inline-flex; align-items: center; gap: 4px; min-width: 0;
  height: calc(28px + var(--dsh-content-font-delta, 0px)); padding: 6px 8px;
  border: none; border-radius: var(--dsw-radius-sm); background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: inherit; font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  font-variant-numeric: tabular-nums; line-height: calc(24px + var(--dsh-content-font-delta, 0px));
  white-space: nowrap; cursor: pointer;
}
.tdai-roi-btn svg { width: calc(15px + var(--dsh-content-font-delta, 0px)); height: calc(15px + var(--dsh-content-font-delta, 0px)); flex: none; }
.tdai-roi-btn[aria-expanded='true'] { background: var(--dsw-alias-interactive-bg-hover); }
@media (hover: hover) { .tdai-roi-btn:hover { background: var(--dsw-alias-interactive-bg-hover); } }
.tdai-roi-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
@media (max-width: 480px) {
  .tdai-roi-btn { justify-content: center; width: calc(28px + var(--dsh-content-font-delta, 0px)); padding: 6px; }
  .tdai-roi-label { display: none; }
}
/* 面板：与用量面板同一张皮（background + backdrop-filter + 描边 + 阴影 + 字号行高）。 */
.tdai-roi-panel {
  /* portal 到 body 后由内联 style 给 left / top|bottom / width / max-height。 */
  position: fixed; z-index: 1100;
  box-sizing: border-box;
  overflow-x: hidden; overflow-y: auto;
  padding: 16px;
  border: 0; border-radius: var(--dsw-radius-lg);
  /* 不透明表面（2026-12-12 二次修）：
   * 宿主的菜单底色 --dsw-specific-menu 是**半透明**的（浅色 #fcfdfeb3 / 深色 #303136a3），
   * 靠 backdrop-filter 做磨砂。但本面板贴在聊天正文上方，浅色下那 30% 的透明
   * 会把正文原样透上来（用户真机截图：白肤发灰、字都能看清）。
   * 解法：把同一层色调**压在不透明底面上** —— 浅色≈纯白、深色≈#2b2c30，
   * 与用量面板在纯色背景上的观感一致，且不再依赖 blur（容器内 blur 会被
   * backdrop root 吃掉，跨宿主版本不可靠）。 */
  background-color: var(--dsw-alias-bg-layer-1);
  background-image: linear-gradient(var(--dsw-specific-menu), var(--dsw-specific-menu));
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  box-shadow: var(--dsw-elevation-prominent);
  font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  text-align: left; white-space: normal; cursor: default;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}
.tdai-roi-head {
  display: flex; justify-content: space-between; align-items: baseline; gap: 16px;
  margin-bottom: 8px;
  color: var(--dsw-alias-label-primary); font-weight: 500;
}
.tdai-roi-head-label { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.tdai-roi-head-label svg { width: 14px; height: 14px; flex: none; }
.tdai-roi-head-value { font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); }
.tdai-roi-rule { margin: 0 0 10px; border-top: .5px solid var(--dsw-alias-border-l2); }
.tdai-roi-rule + .tdai-roi-kv { margin-top: 0; }
.tdai-roi-kv { display: grid; grid-template-columns: minmax(76px, auto) minmax(0, 1fr); gap: 6px 16px; margin: 0 0 10px; color: var(--dsw-alias-label-tertiary); }
.tdai-roi-kv dt, .tdai-roi-kv dd { min-width: 0; margin: 0; }
.tdai-roi-kv dd { text-align: right; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.tdai-roi-item { padding: 8px 0; border-top: .5px solid var(--dsw-alias-border-l2); }
.tdai-roi-item:first-of-type { border-top: none; padding-top: 2px; }
.tdai-roi-item-head { display: flex; gap: 8px; align-items: baseline; }
.tdai-roi-item-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-primary); }
.tdai-roi-item-kind { flex: none; color: var(--dsw-alias-label-tertiary); }
.tdai-roi-item-tok { flex: none; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; }
.tdai-roi-chip {
  flex: none; padding: 0 6px; border-radius: 999px;
  border: .5px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px; line-height: 16px; white-space: nowrap;
}
.tdai-roi-chip[data-status='strong'] { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l1); }
.tdai-roi-chip[data-status='weak'] { color: var(--dsw-alias-label-secondary); }
.tdai-roi-note { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.tdai-roi-quote {
  margin-top: 4px; padding-left: 8px;
  border-left: 2px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
}
.tdai-roi-foot { color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }

/* 设置页 Tab：沿用同一套 token（0.5px 描边 + 三级文字），不写死颜色。 */
.tdai-roi-tab { display: flex; flex-direction: column; gap: 14px; }
.tdai-roi-card { border: .5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); padding: 12px; }
.tdai-roi-table { width: 100%; border-collapse: collapse; font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; }
.tdai-roi-table th, .tdai-roi-table td { padding: 4px 6px; text-align: right; white-space: nowrap; }
.tdai-roi-table th:first-child, .tdai-roi-table td:first-child { text-align: left; white-space: normal; word-break: break-word; }
.tdai-roi-table thead th { color: var(--dsw-alias-label-tertiary); font-weight: 400; }
.tdai-roi-table tbody td { color: var(--dsw-alias-label-secondary); }
.tdai-roi-table tbody tr + tr td { border-top: .5px solid var(--dsw-alias-border-l2); }
.tdai-roi-btn2 {
  appearance: none; font: inherit; font-size: 12px; line-height: 18px; cursor: pointer;
  border: .5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-sm);
  padding: 4px 10px; background: none; color: var(--dsw-alias-label-secondary); flex: none;
}
@media (hover: hover) { .tdai-roi-btn2:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); } }
.tdai-roi-btn2:disabled { opacity: .4; cursor: default; }
`

function ensureStyle(): void {
  if (typeof document === 'undefined') return
  if (document.getElementById(STYLE_ID)) return
  const element = document.createElement('style')
  element.id = STYLE_ID
  element.textContent = CSS
  document.head.appendChild(element)
}

// ── 小工具 ────────────────────────────────────────────────────────────────

const STATUS_TEXT: Record<string, string> = {
  strong: '强引用',
  weak: '弱引用',
  none: '未引用',
}

function pctText(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${value}%` : '—'
}

function tokensText(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return value >= 10000 ? `${(value / 1000).toFixed(1)}k` : String(value)
}

function clockText(value: number | string | null | undefined): string {
  if (value === null || value === undefined) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function basename(path: string): string {
  const parts = String(path ?? '').split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || path || '（未知工作区）'
}

/** 图标（自绘，避免跨包值导入）。语义：上下文注入。 */
function RoiGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden focusable="false" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 4.2h11M2.5 8h7M2.5 11.8h4.5" />
      <circle cx="12.2" cy="11.4" r="1.9" />
      <path d="M12.2 10.2v1.2l.9.6" />
    </svg>
  )
}

// ── 单轮面板 ──────────────────────────────────────────────────────────────

function ItemRow({ item }: { item: RoiItem }) {
  const status = item.status
  return (
    <div className="tdai-roi-item">
      <div className="tdai-roi-item-head">
        <span className="tdai-roi-item-label" title={item.label || item.id}>
          <span className="tdai-roi-item-kind">{item.kind === 'l2' ? 'L2 ' : 'skill '}</span>
          {item.label || item.id}
        </span>
        {item.expandTokens > 0 ? <span className="tdai-roi-item-tok">拉正文 {item.expandTokens} tok</span> : null}
        <span className="tdai-roi-chip" data-status={status ?? 'unknown'}>{status === null ? '不可判定' : (STATUS_TEXT[status] ?? status)}</span>
      </div>
      {item.found ? <div className="tdai-roi-note">证据：{item.found}</div> : null}
      {item.snippet ? <div className="tdai-roi-quote">{item.snippet}</div> : null}
      {item.totals ? (
        <div className="tdai-roi-note">
          历史：召回 {item.totals.recalls} 次 · 强 {item.totals.strong} · 弱 {item.totals.weak}
        </div>
      ) : null}
    </div>
  )
}

/** 单轮面板（导出给渲染测试；生产上只由图标点开时挂载）。 */
export interface RoiPlacement {
  side: 'above' | 'below'
  left: number
  width: number
  maxHeight: number
  top?: number
  bottom?: number
}

export function RoiPanel({ turn, side = 'above', placement, panelRef }: {
  turn: RoiTurn
  side?: 'above' | 'below'
  placement?: RoiPlacement
  panelRef?: React.RefObject<HTMLDivElement | null>
}) {
  const { counts, segments } = turn
  const cited = counts.strong + counts.weak
  const undecidable = Math.max(0, counts.items - counts.decidable)
  const rate = counts.decidable > 0 ? Math.round((cited / counts.decidable) * 100) : null
  const strongOnly = counts.decidable > 0 ? Math.round((counts.strong / counts.decidable) * 100) : null
  return (
    <div
      ref={panelRef}
      className="tdai-roi-panel"
      role="dialog"
      aria-label="本轮召回 ROI"
      data-side={side}
      style={placement === undefined ? undefined : {
        left: placement.left,
        width: placement.width,
        maxHeight: placement.maxHeight,
        ...(placement.side === 'above' ? { bottom: placement.bottom } : { top: placement.top }),
      }}
    >
      <div className="tdai-roi-head">
        <span className="tdai-roi-head-label"><RoiGlyph />本轮召回 ROI</span>
        <span className="tdai-roi-head-value">第 {turn.turn} 轮</span>
      </div>
      <div className="tdai-roi-rule" />
      <dl className="tdai-roi-kv">
        <dt>召回成本</dt>
        <dd>{tokensText(turn.recallTokens)} tokens</dd>
        <dt>本轮请求</dt>
        <dd>{turn.promptTokens ? `${tokensText(turn.promptTokens)} tokens` : '不可得'}</dd>
        <dt>token 占比</dt>
        <dd>{turn.sharePct === null ? '不可得' : `${turn.sharePct}%`}</dd>
        <dt>引用（强 / 弱）</dt>
        <dd>{cited} / {counts.decidable} 条（强 {counts.strong} · 弱 {counts.weak}）</dd>
        <dt>引用率</dt>
        <dd>{pctText(rate)}{strongOnly !== null ? `（强引用 ${strongOnly}%）` : ''}</dd>
      </dl>
      <div className="tdai-roi-rule" />
      <dl className="tdai-roi-kv">
        <dt>注入分项</dt>
        <dd>
          L2 {segments.l2 ?? 0}B · L1 {segments.l1 ?? 0}B · skill {segments.skills ?? 0}B
          {segments.principles ? ` · 原则 ${segments.principles}B` : ''}
        </dd>
        <dt>按需拉起正文</dt>
        <dd>{tokensText(segments.expand ?? 0)} tokens</dd>
        {undecidable > 0 ? (
          <>
            <dt>不可判定</dt>
            <dd>{undecidable} 条（没有可核对线索，不进引用率）</dd>
          </>
        ) : null}
      </dl>
      <div className="tdai-roi-rule" />
      {turn.items.length === 0 ? (
        <div className="tdai-roi-note">本轮只注入了 L1 原子记忆（不建条目统计）。</div>
      ) : (
        <>
          <div className="tdai-roi-note">逐条：强引用 = 调了 tdai_read_scene / tdai_skill_view；弱引用 = 回答里点到了场景路径或 skill 名。</div>
          {turn.items.map((item) => <ItemRow key={`${item.kind}:${item.id}`} item={item} />)}
        </>
      )}
      <div className="tdai-roi-rule" />
      <div className="tdai-roi-foot">
        这是「点名 / 取正文率」，不是语义使用率：意译复述会漏，写「查了但没用」也会命中。
        上面每条都给了命中原句，扫一眼就能判真伪。
      </div>
    </div>
  )
}

// ── 每轮末尾的图标 ────────────────────────────────────────────────────────

export interface RecallRoiPillProps {
  messageId?: unknown
  /** 设置页标准 props 里没有它；测试直连时可用于强制渲染。 */
  initialTurn?: RoiTurn
}

export function RecallRoiPill(props: RecallRoiPillProps) {
  const messageId = String(props?.messageId ?? '')
  const [turn, setTurn] = React.useState<RoiTurn | null>(props?.initialTurn ?? null)
  const [open, setOpen] = React.useState(false)
  const [loaded, setLoaded] = React.useState(Boolean(props?.initialTurn))
  const rootRef = React.useRef<HTMLSpanElement | null>(null)
  /**
   * 面板定位：**portal 到 body + 视口内 fixed**（与宿主的用量面板同一套做法）。
   *
   * 为什么必须 portal：`--dsw-specific-menu` 是半透明底色（深色 #303136a3 /
   * 浅色 #fcfdfeb3），宿主的用量面板之所以看着像"实心白卡"，是因为它挂在 body 上，
   * 背后是页面背景；而留在消息行里做容器内绝对定位时，背后就是聊天正文 ——
   * 70% 的白/暗叠在字上，白肤发灰、黑肤发糊（真机截图对比过）。
   *
   * 定位规则（对齐宿主 `position-try-fallbacks` 的语义）：宽度 min(420, vw-24)，
   * 左右夹在 12px 内；上下哪边空间大往哪边开，高度卡在该侧可用空间内 —— 绝不跑出视口。
   */
  const [placement, setPlacement] = React.useState<RoiPlacement | null>(null)
  const panelRef = React.useRef<HTMLDivElement | null>(null)

  const computePlacement = (): RoiPlacement | null => {
    const el = rootRef.current
    if (!el) return null
    const rect = el.getBoundingClientRect()
    const width = Math.min(420, window.innerWidth - 24)
    const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12))
    // 上边留 12px（宿主的 position-try 也是 12px 内缩），别顶到视口边缘。
    const above = rect.top - 20
    const below = window.innerHeight - rect.bottom - 12
    const side: 'above' | 'below' = above >= below ? 'above' : 'below'
    const maxHeight = Math.max(120, Math.min(560, side === 'above' ? above : below))
    return {
      side,
      left,
      width,
      maxHeight,
      ...(side === 'above'
        ? { bottom: window.innerHeight - rect.top + 8 }
        : { top: rect.bottom + 8 }),
    }
  }

  React.useEffect(() => { ensureStyle() }, [])

  React.useEffect(() => {
    if (!messageId || props?.initialTurn) return undefined
    let alive = true
    let timer: any
    const attempt = (retry: boolean) => {
      void loadTurn(messageId).then((result) => {
        if (!alive) return
        if (result.status === 'ok') {
          setTurn(result.data)
          setLoaded(true)
          return
        }
        if (result.status === 'error' && retry) {
          timer = setTimeout(() => { attempt(false) }, RETRY_MS)
          return
        }
        // 记录可能刚写完：一次重试后再没有就不出图标（这一轮本来就没有召回）。
        if (retry) {
          timer = setTimeout(() => { attempt(false) }, RETRY_MS)
          return
        }
        setLoaded(true)
      })
    }
    attempt(true)
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
    }
  }, [messageId, props?.initialTurn])

  React.useEffect(() => {
    if (!open) { setPlacement(null); return undefined }
    const update = () => setPlacement(computePlacement())
    // 面板挂在 body 上，聊天区一滚就会和图标脱开：**跟着重算**而不是关掉
    //（关闭会让"点开面板时聊天区自动滚一行"变成"面板闪一下就没了"）。
    update()
    window.addEventListener('resize', update)
    document.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      document.removeEventListener('scroll', update, true)
    }
  }, [open])

  React.useEffect(() => {
    if (!open) return undefined
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    const onDown = (event: MouseEvent) => {
      const root = rootRef.current
      const panel = panelRef.current
      if (!(event.target instanceof Node)) return
      if (root?.contains(event.target) || panel?.contains(event.target)) return
      setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onDown)
    }
  }, [open])

  if (!loaded || !turn) return null

  const cited = turn.counts.strong + turn.counts.weak
  const label = turn.sharePct === null
    ? `召回 ${cited}/${turn.counts.decidable}`
    : `召回 ${turn.sharePct}% · ${cited}/${turn.counts.decidable}`

  return (
    <span className="tdai-roi" ref={rootRef}>
      <button
        type="button"
        className="tdai-roi-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="本轮召回 ROI（点击看明细）"
        onClick={() => setOpen((value) => !value)}
      >
        <RoiGlyph />
        <span className="tdai-roi-label">{label}</span>
      </button>
      {open && placement && typeof document !== 'undefined'
        ? createPortal(
          <RoiPanel turn={turn} side={placement.side} placement={placement} panelRef={panelRef} />,
          document.body,
        )
        : null}
    </span>
  )
}

// ── 设置页「召回 ROI」Tab ─────────────────────────────────────────────────

export function RecallRoiTab() {
  const [state, setState] = React.useState<{ phase: 'loading' | 'ready' | 'error'; stats?: RoiStats }>({ phase: 'loading' })

  const load = React.useCallback(() => {
    setState({ phase: 'loading' })
    void readJson(STATS_ROUTE).then((result) => {
      if (result.status === 'ok') setState({ phase: 'ready', stats: result.data as RoiStats })
      else setState({ phase: 'error' })
    })
  }, [])

  React.useEffect(() => { ensureStyle(); load() }, [load])

  const stats = state.stats

  return (
    <div className="tdai-roi-tab">
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <span style={{ fontSize: '13px', fontWeight: 600 }}>召回 ROI（L2 场景 + 云端 skill）</span>
        <button type="button" className="tdai-roi-btn2" onClick={load} disabled={state.phase === 'loading'}>
          {state.phase === 'loading' ? '读取中…' : '刷新'}
        </button>
        <span className="tdai-roi-note">只记账，不改召回内容；关掉开关只停记录，不删历史。</span>
      </div>

      {state.phase === 'error' ? (
        <div className="tdai-roi-note" role="status">
          读不到统计：宿主没有挂 client-connection（或不是 Web 运行），这一页只在 Web 设置里可用。
        </div>
      ) : null}

      {stats ? (
        <>
          <div className="tdai-roi-note">
            存储：{stats.storePath}（{Math.round((stats.storeSize ?? 0) / 1024)} KB · 最近写入 {clockText(stats.updatedAt)} · 保留最近 {stats.turnRecords} 轮明细）
            {stats.storeBlocked ? ` · 写盘已停：${stats.storeBlockReason ?? ''}` : ''}
          </div>

          {stats.scopes.length === 0 ? (
            <div className="tdai-roi-note">还没有数据：发一条会命中召回的对话，回来看这一页。</div>
          ) : null}

          {stats.scopes.map((scope) => (
            <div className="tdai-roi-card" key={scope.key}>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'baseline', flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 600 }}>{basename(scope.workspace)}</span>
                <span className="tdai-roi-note" title={scope.workspace}>{scope.workspace || '（无 cwd）'}</span>
                <span className="tdai-roi-chip">team {scope.teamId || '—'}</span>
                <span className="tdai-roi-chip">agent {scope.agentId || '—'}</span>
              </div>
              <div className="tdai-roi-note" style={{ marginTop: '4px' }}>
                {scope.turns} 轮 · 条目召回 {scope.recalls} 次 · 引用率 {pctText(scope.citeRatePct)} ·
                平均 token 占比 {scope.avgSharePct === null ? '—' : `${scope.avgSharePct}%`}
              </div>
              <div className="tdai-roi-rule" />
              <L2Table title="召回最多（Top 5）" rows={scope.topL2} />
              <div className="tdai-roi-rule" />
              <L2Table title="召回最少（Bottom 5）" rows={scope.bottomL2} empty="还没有召回过的 L2" />
              {scope.zeroTypes.length > 0 ? (
                <>
                  <div className="tdai-roi-rule" />
                  <div className="tdai-roi-note">
                    零引用类型（召回 ≥ 10 次，强/弱引用都是 0）：
                    {scope.zeroTypes.map((row) => (
                      <span className="tdai-roi-chip" key={row.type} style={{ marginLeft: '6px' }}>
                        {row.type} · {row.recalls} 次 · 建议降权/停注（仅供参考）
                      </span>
                    ))}
                  </div>
                </>
              ) : null}
            </div>
          ))}
        </>
      ) : null}
    </div>
  )
}

function L2Table({ title, rows, empty = '还没有数据' }: { title: string; rows: RoiL2Row[]; empty?: string }) {
  if (!rows || rows.length === 0) {
    return <div className="tdai-roi-note">{title}：{empty}</div>
  }
  return (
    <div>
      <div className="tdai-roi-note" style={{ marginBottom: '2px' }}>{title}</div>
      <table className="tdai-roi-table">
        <thead>
          <tr>
            <th>场景</th>
            <th>召回</th>
            <th>强</th>
            <th>弱</th>
            <th>引用率</th>
            <th>正文 tok</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td title={row.label || row.id}>{row.label || row.id}{row.zeroCite ? '（零引用）' : ''}</td>
              <td>{row.recalls}</td>
              <td>{row.strong}</td>
              <td>{row.weak}</td>
              <td>{pctText(row.citeRatePct)}</td>
              <td>{row.expandTokens || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * 注册「每轮末尾的图标」。
 *
 * 宿主唯一能往消息图标行放东西的插槽是 `conversation.chat.assistant-actions`
 *（list，按 messageId 给 owner props）。装配点在 client.card.tsx 的 `apply`。
 */
export function registerRecallRoi(ctx: Context): void {
  ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
    name: 'conversation.chat.assistant-actions',
    id: 'recall-roi',
    order: 20,
  }, RecallRoiPill as any))
}
