/**
 * 召回 ROI 的接线判据：两条只读路由 + `lib/recall.mjs` 的上报点。
 *
 * 这个文件只测「接得对不对」，口径与聚合在 test/recall-roi.test.mjs：
 *   1. 路由必须挂在 `/api` 之下（`connection.fetch.register` 的契约）、只收 GET、
 *      未知 messageId 答 404、响应带 `no-store`（本地审计数据不许进浏览器缓存）；
 *   2. `agent/pre-step` 注入完之后必须**恰好上报一次**，且只报**真正进块**的
 *      L2 / skill 条目（L1 不建条目统计，但它的字符成本由 `segments.l1` 与
 *      `noticeText` 带进去）；
 *   3. `recallRoiEnabled=false` 时一次都不上报（关 = 不记账，不改召回内容）。
 *
 * 运行：node test/recall-roi-route.test.mjs
 */
import assert from 'node:assert'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TURN_ROUTE_PATH, STATS_ROUTE_PATH, createRecallRoi, wireRecallRoi } from '../lib/recall-roi.mjs'
import { wireRecall } from '../lib/recall.mjs'

// ── 1) 路由 ────────────────────────────────────────────────────────────────
{
  const dir = mkdtempSync(join(tmpdir(), 'tdai-roi-route-'))
  try {
    const roi = createRecallRoi({ log: () => {} }, { path: join(dir, 'roi.json') })
    // meter 按真实链路注入（wireRecallRoi 里 ctx.inject(['tokenMeter']) 是唯一入口）
    const meter = {
      estimateMessage: () => 100,
      contextPressure: () => ({ pressureTokens: 5000 }),
    }
    await roi.store.load()

    const routes = []
    const connection = { fetch: { register: (route) => { routes.push(route); return async () => {} } } }
    const listeners = {}
    const ctx = {
      on: (event, callback) => { listeners[event] = callback },
      inject: (names, callback) => {
        if (names.includes('connection')) callback({ connection, effect: (fn) => fn() })
        if (names.includes('tokenMeter')) callback({ tokenMeter: meter })
      },
    }
    wireRecallRoi(ctx, { roi, log: () => {} })

    assert.equal(routes.length, 2, '注册两条只读路由')
    assert.deepEqual(routes.map((route) => route.path).sort(), [STATS_ROUTE_PATH, TURN_ROUTE_PATH].sort())
    assert.ok(routes.every((route) => route.methods.length === 1 && route.methods[0] === 'GET'), '只收 GET')
    assert.ok(routes.every((route) => route.path.startsWith('/api/')), '必须挂在 /api 之下')
    assert.ok(routes.every((route) => route.requestBody === 'buffered'))

    // 造一轮：注入 → 回答 → 结算
    const session = { id: 's1', header: { cwd: '/repo/y' } }
    listeners['session/event'](session, { type: 'turn/start', data: { turn: 2 } })
    roi.noteInjection({
      sessionId: 's1',
      turn: 2,
      items: [{ kind: 'l2', id: '场景A.md', type: 'l2:scene', label: '场景A.md', content: '正文' }],
      segments: { principles: 0, l2: 500, l1: 200, skills: 0 },
      noticeText: '通知块内容',
      scope: { workspace: '/repo/y', teamId: 't', agentId: 'a' },
    })
    listeners['session/event'](session, {
      type: 'assistant/message',
      data: { message: { id: 'msg-9', content: [{ type: 'text', text: '场景A.md 里说过' }] } },
    })
    listeners['session/event'](session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })

    const turnRoute = routes.find((route) => route.path === TURN_ROUTE_PATH)
    const hit = await turnRoute.fetch(new Request(`http://127.0.0.1:3080${TURN_ROUTE_PATH}?messageId=msg-9`))
    assert.equal(hit.status, 200)
    assert.equal(hit.headers.get('cache-control'), 'no-store', '本地审计数据不进缓存')
    const body = await hit.json()
    assert.equal(body.ok, true)
    assert.equal(body.turn.messageId, 'msg-9')
    assert.equal(body.turn.sharePct, 2, '占比 = 100 / 5000')
    assert.equal(body.turn.items[0].status, 'weak', '正文点名 = 弱引用')

    const miss = await turnRoute.fetch(new Request(`http://127.0.0.1:3080${TURN_ROUTE_PATH}?messageId=nope`))
    assert.equal(miss.status, 404, '未知 messageId 答 404（前端据此不出图标）')
    const empty = await turnRoute.fetch(new Request(`http://127.0.0.1:3080${TURN_ROUTE_PATH}`))
    assert.equal(empty.status, 404, '没带 messageId 也是 404')

    const statsRoute = routes.find((route) => route.path === STATS_ROUTE_PATH)
    const stats = await (await statsRoute.fetch(new Request(`http://127.0.0.1:3080${STATS_ROUTE_PATH}`))).json()
    assert.equal(stats.ok, true)
    assert.equal(stats.scopes.length, 1)
    assert.equal(stats.scopes[0].workspace, '/repo/y')
    assert.ok(stats.storePath.endsWith('roi.json'), '面板要能显示存储路径')

    // session/disposed 清场：未结算的计划不会留在内存里
    listeners['session/disposed']({ id: 's1' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ── 2) 上报点（`lib/recall.mjs` → `runtime.roi.noteInjection`）─────────────────
{
  const l2Entry = { path: '技术开发-记忆插件项目.md', summary: '注入面与 `lib/recall.mjs` 的口径' }
  const makeRuntime = (cfg, spy) => ({
    readEnabled: () => true,
    readPolicyFor: () => ({ memory: true, skills: true }),
    workspacePathFor: () => '/repo/z',
    configFor: () => cfg,
    config: cfg,
    assets: {
      ensure: async () => null,
      warm: async () => null,
      peek: () => ({ profiles: [{ l2Entries: [l2Entry] }] }),
    },
    client: {
      searchL1: async () => [{ id: 'mem-1', type: 'instruction', content: 'remember X', score: 0.9 }],
      searchSkills: async () => ({ items: [{ skill_id: 'k1', name: 'rrg-daily-review', description: '板块轮动日评', score: 9 }] }),
    },
    roi: spy,
    log: () => {},
  })
  const cfg = {
    enabled: true, recallEnabled: true, injectionEnabled: false, skillsEnabled: true,
    skillRecallLimit: 3, skillRecallMinScore: 0, recallLimit: 5, recallTimeoutMs: 3000,
    l2Limit: 3, l2MinRatio: 0, l2BlockBudgetChars: 6000, recallRoiEnabled: true,
    teamId: 't', agentId: 'a', userId: 'u',
  }

  const runRecall = async (runtime) => {
    const handlers = {}
    const ctx = { on: (event, callback) => { handlers[event] = callback } }
    wireRecall(ctx, runtime)
    const user = { id: 'm1', role: 'user', content: [{ type: 'text', text: '记忆插件项目的注入面' }], source: { kind: 'user' } }
    return handlers['agent/pre-step'](
      { agent: { session: { id: 's1' } }, messages: [user], turn: 5, step: 1 },
      async () => ({ kind: 'enter', messages: [user] }),
    )
  }

  const starts = []
  const started = await runRecall(makeRuntime(cfg, { noteInjection: (payload) => starts.push(payload) }))
  assert.ok(starts.length === 1, '每轮注入后恰好上报一次')
  const payload = starts[0]
  assert.equal(payload.turn, 5)
  assert.equal(payload.sessionId, 's1')
  assert.deepEqual(payload.scope, { workspace: '/repo/z', teamId: 't', agentId: 'a' }, 'scope 用会话级 cwd + 有效身份')
  assert.deepEqual(payload.items.map((item) => item.kind).sort(), ['l2', 'skill'], '只上报 L2 与 skill（L1 不建条目统计）')
  assert.equal(payload.items.find((item) => item.kind === 'l2').id, l2Entry.path)
  assert.ok(payload.items.find((item) => item.kind === 'l2').content.includes('lib/recall.mjs'), 'L2 的 summary 要带上去（抽 clue 用）')
  assert.equal(payload.items.find((item) => item.kind === 'skill').id, 'rrg-daily-review')
  assert.deepEqual(Object.keys(payload.segments).sort(), ['l1', 'l2', 'principles', 'skills'])
  assert.ok(payload.segments.l1 > 0, 'L1 的成本仍然记（只是不建条目）')
  assert.ok(payload.noticeText.includes('<tdai_recalled_L2_scene_index>'), 'noticeText 是真正发出去的块')

  const injected = started.messages.find((message) => message.source?.form === 'notice')
  assert.ok(injected, '召回消息照旧注入（审计不改变注入内容）')

  // 关掉开关：一次都不上报
  const off = []
  await runRecall(makeRuntime({ ...cfg, recallRoiEnabled: false }, { noteInjection: (payload) => off.push(payload) }))
  assert.equal(off.length, 0, 'recallRoiEnabled=false 时不上报（关 = 不记账）')

  // 没有 roi 对象（老宿主 / 未接审计）：不抛
  await runRecall(makeRuntime(cfg, undefined))
}

console.log('recall-roi route tests passed: 两条 GET 路由与 404/no-store / 每轮一次上报 / 只报 L2+skill / scope 口径 / 开关关闭不上报 / 无 roi 不抛')
