/**
 * 召回 ROI 的持久层：一个 JSON 装下按 scope 的条目计数、scope 汇总与最近若干轮明细。
 *
 * 路径：`<DSH_HOME>/storages/tdai-memory-plugin/recall-roi.json`
 *      （与 ds-bot 台账同目录；`DSH_HOME` 走 `resolveDshHome`，空则 `~/.dsh`）。
 *
 * ── 与 ds-bot 台账的差别：损坏语义相反 ─────────────────────────────────────
 *
 * ds-bot 台账损坏必须**停写**（丢了断点就会重复写 L0，污染是永久的）。这里相反：
 * ROI 是**可再生的审计数据**，丢一轮不产生任何副作用，所以损坏时备份成
 * `recall-roi.json.corrupt-<ts>`、从空表继续、告警一次点名路径。宁可少几行统计，
 * 也不要让一个审计旁路把插件卡成只读。
 *
 * ── 上限（防膨胀）─────────────────────────────────────────────────────────
 *
 *   - `turns` 环形 300 条（图标面板要能翻回最近的历史）；
 *   - `items` 总数 1500 条（超额丢「最久没被召回」的）；
 *   - `scopes` 不限（每工作区每 agent 一条，数量本来就小）。
 *
 * ── 写盘纪律 ──────────────────────────────────────────────────────────────
 *
 * `*.tmp-<pid>-<rand>` + `rename`（同目录 rename 在 POSIX 上原子），写队列串行 +
 * 800ms 合并：一轮只落一次。写失败只告警、标记 `blocked`（本进程不再重试），
 * 内存统计继续服务路由 —— 审计不许把主链路拖下水。
 *
 * 聚合（Top/Bottom、零引用类型）不在这里做：本文件只负责**存取**，口径在
 * `lib/recall-roi.mjs`，避免两边各算一套。
 */
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { resolveDshHome } from './dsbot.mjs'

export const ROI_VERSION = 1

/** 落盘合并窗口。 */
const WRITE_DEBOUNCE_MS = 800

/** 最近多少轮明细保留（图标面板翻历史用）。 */
export const ROI_MAX_TURNS = 300

/** 条目总数上限。 */
export const ROI_MAX_ITEMS = 1500

/** 默认路径。 */
export function defaultRoiPath(dshHome) {
  return join(resolveDshHome(dshHome), 'storages', 'tdai-memory-plugin', 'recall-roi.json')
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function emptyData() {
  return { version: ROI_VERSION, updatedAt: undefined, scopes: {}, items: {}, turns: [] }
}

/** scope 的稳定键（workspace␀team␀agent）。 */
export function scopeKeyOf({ workspace = '', teamId = '', agentId = '' } = {}) {
  return `${workspace}\u0000${teamId}\u0000${agentId}`
}

/** 新建条目计数行。 */
function emptyItem(key) {
  return {
    kind: String(key).split(':')[0],
    type: '',
    label: '',
    recalls: 0,
    strong: 0,
    weak: 0,
    undecidable: 0,
    expandTokens: 0,
  }
}

export class RecallRoiStore {
  #path
  #log
  #data = emptyData()
  #loaded = false
  #blocked = false
  #blockReason = ''
  #dirty = false
  #writing = Promise.resolve()
  #writeTimer
  #size = 0

  constructor({ path, dshHome, log } = {}) {
    this.#path = path || defaultRoiPath(dshHome)
    this.#log = typeof log === 'function' ? log : () => {}
  }

  get path() { return this.#path }
  get blocked() { return this.#blocked }
  get blockReason() { return this.#blockReason }
  get size() { return this.#size }

  /** 读盘。ENOENT = 首启；解析失败 / 版本不符 → 备份后从空表继续。幂等。 */
  async load() {
    if (this.#loaded) return this
    this.#loaded = true
    let text
    try {
      text = await readFile(this.#path, 'utf8')
      this.#size = Buffer.byteLength(text, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return this
      this.#log(`[roi] 读取失败（${error?.code ?? error?.message ?? error}）（${this.#path}）；本次进程从空表继续`)
      return this
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      await this.#quarantine(`JSON 解析失败（${error?.message ?? error}）`)
      return this
    }
    if (!isPlainObject(parsed)) {
      await this.#quarantine('顶层不是对象')
      return this
    }
    if (parsed.version !== ROI_VERSION) {
      await this.#quarantine(`版本不匹配（version=${String(parsed.version)}，期望 ${ROI_VERSION}）`)
      return this
    }
    this.#data = {
      version: ROI_VERSION,
      updatedAt: parsed.updatedAt,
      scopes: isPlainObject(parsed.scopes) ? parsed.scopes : {},
      items: isPlainObject(parsed.items) ? parsed.items : {},
      turns: Array.isArray(parsed.turns) ? parsed.turns.slice(-ROI_MAX_TURNS) : [],
    }
    return this
  }

  /**
   * 记一轮。**同步**改内存，异步落盘。
   *
   * `record.labels` 是注入侧的条目描述（kind/type/label），只用来给 items 补人类
   * 可读的名字，**不落盘正文**；turns 里只留 status / clue / 展开 tokens。
   */
  recordTurn(record) {
    if (!record?.m) return false
    const scopeKey = String(record.sc ?? '')
    const scope = isPlainObject(record.scope) ? record.scope : {}
    const at = Number(record.at) || Date.now()
    const labels = isPlainObject(record.labels) ? record.labels : {}

    if (scopeKey) {
      const bucket = isPlainObject(this.#data.scopes[scopeKey]) ? this.#data.scopes[scopeKey] : {}
      this.#data.scopes[scopeKey] = {
        workspace: scope.workspace ?? bucket.workspace ?? '',
        teamId: scope.teamId ?? bucket.teamId ?? '',
        agentId: scope.agentId ?? bucket.agentId ?? '',
        turns: (bucket.turns ?? 0) + 1,
        recallTokens: (bucket.recallTokens ?? 0) + (record.rt ?? 0),
        promptTokens: (bucket.promptTokens ?? 0) + (record.pt ?? 0),
      }
      const items = isPlainObject(this.#data.items[scopeKey]) ? this.#data.items[scopeKey] : {}
      for (const row of Array.isArray(record.items) ? record.items : []) {
        const entry = isPlainObject(items[row.k]) ? items[row.k] : emptyItem(row.k)
        const label = labels[row.k]
        if (label) {
          if (label.kind) entry.kind = label.kind
          if (label.type) entry.type = label.type
          if (label.label) entry.label = label.label
        }
        entry.recalls = (entry.recalls ?? 0) + 1
        if (row.st === 'strong') entry.strong = (entry.strong ?? 0) + 1
        else if (row.st === 'weak') entry.weak = (entry.weak ?? 0) + 1
        else if (row.st === null) entry.undecidable = (entry.undecidable ?? 0) + 1
        if (row.xp) entry.expandTokens = (entry.expandTokens ?? 0) + row.xp
        entry.lastRecalledAt = at
        if (row.st === 'strong' || row.st === 'weak') entry.lastCitedAt = at
        items[row.k] = entry
      }
      this.#data.items[scopeKey] = items
    }

    this.#data.turns.push({
      m: record.m,
      s: record.s,
      t: record.t,
      sc: scopeKey,
      at,
      rt: record.rt ?? 0,
      ...(Number.isFinite(record.pt) ? { pt: record.pt } : {}),
      sh: record.sh ?? null,
      seg: record.seg ?? {},
      items: record.items ?? [],
      counts: record.counts ?? { decidable: 0, strong: 0, weak: 0 },
    })
    if (this.#data.turns.length > ROI_MAX_TURNS) {
      this.#data.turns = this.#data.turns.slice(-ROI_MAX_TURNS)
    }
    this.#trimItems()
    this.#data.updatedAt = new Date(at).toISOString()
    this.#touch()
    return true
  }

  /** 单轮记录（图标按 messageId 取）。 */
  turnOf(messageId) {
    if (!messageId) return undefined
    for (let i = this.#data.turns.length - 1; i >= 0; i--) {
      if (this.#data.turns[i]?.m === messageId) return this.#data.turns[i]
    }
    return undefined
  }

  /** 条目统计（面板补 label / type）。 */
  itemOf(scopeKey, key) {
    const items = this.#data.items?.[scopeKey]
    return items && isPlainObject(items[key]) ? items[key] : undefined
  }

  /**
   * 只读快照（聚合在 lib/recall-roi.mjs 做）。
   * @returns {{scopes: object, items: object, turns: Array, updatedAt: string|undefined, path: string, size: number, blocked: boolean, blockReason: string}}
   */
  snapshot() {
    return {
      scopes: JSON.parse(JSON.stringify(this.#data.scopes ?? {})),
      items: JSON.parse(JSON.stringify(this.#data.items ?? {})),
      turns: JSON.parse(JSON.stringify(this.#data.turns ?? [])),
      updatedAt: this.#data.updatedAt ?? null,
      path: this.#path,
      size: this.#size,
      blocked: this.#blocked,
      blockReason: this.#blockReason,
    }
  }

  /** 立即落盘（测试与 flush 勾子用）。 */
  async flush() {
    if (this.#writeTimer) {
      clearTimeout(this.#writeTimer)
      this.#writeTimer = undefined
    }
    await this.#writeNow()
    await this.#writing
  }

  #trimItems() {
    const all = []
    for (const [scopeKey, items] of Object.entries(this.#data.items ?? {})) {
      for (const [key, row] of Object.entries(items ?? {})) {
        all.push({ scopeKey, key, at: Number(row?.lastRecalledAt) || 0 })
      }
    }
    if (all.length <= ROI_MAX_ITEMS) return
    all.sort((a, b) => a.at - b.at)
    for (const victim of all.slice(0, all.length - ROI_MAX_ITEMS)) {
      const items = this.#data.items[victim.scopeKey]
      if (!items) continue
      delete items[victim.key]
      if (Object.keys(items).length === 0) delete this.#data.items[victim.scopeKey]
    }
  }

  #touch() {
    this.#dirty = true
    if (this.#blocked) return
    if (this.#writeTimer) return
    this.#writeTimer = setTimeout(() => {
      this.#writeTimer = undefined
      void this.#writeNow()
    }, WRITE_DEBOUNCE_MS)
    this.#writeTimer?.unref?.()
  }

  #writeNow() {
    if (!this.#dirty || this.#blocked) return this.#writing
    this.#dirty = false
    const payload = JSON.stringify(this.#data)
    const target = this.#path
    this.#writing = this.#writing
      .then(async () => {
        await mkdir(dirname(target), { recursive: true })
        const tmp = `${target}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
        await writeFile(tmp, payload, 'utf8')
        await rename(tmp, target)
        this.#size = Buffer.byteLength(payload, 'utf8')
      })
      .catch((error) => {
        this.#blocked = true
        this.#blockReason = `写入失败（${error?.code ?? error?.message ?? error}）`
        this.#log(`[roi] ${this.#blockReason}；本次进程不再落盘，内存统计继续（${target}）`)
      })
    return this.#writing
  }

  async #quarantine(reason) {
    const backup = `${this.#path}.corrupt-${Date.now()}`
    try {
      await rename(this.#path, backup)
    } catch {
      try { await unlink(this.#path) } catch {}
    }
    this.#data = emptyData()
    this.#size = 0
    this.#log(`[roi] ${reason}（${this.#path}）；已备份为 ${backup}，从空表继续`)
  }
}
