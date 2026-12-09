/**
 * SessionAssets 的"不许卡住主链路"护栏。
 *
 * 背景（线上现象）：开启召回后发消息会**一直阻塞等待 / 像死循环**。链路是
 * pre-step（召回）与 system-prompt/assemble 都会 await 整包资产加载：meta 面 +
 * 自有/借入 agent 的 L3/L2 + skill listing + 知识资源，逐个 5s 超时、分组串行。
 * 早先的实现"失败即删缓存"，于是网关慢/挂时**每一步都重付一次**这份代价。
 *
 * 这个文件锁住三条：
 *   1. 整包加载有总预算（assetLoadBudgetMs）—— 永不返回的客户端不会把 ensure 挂住；
 *   2. 失败后有冷却期（assetRetryCooldownMs）—— 冷却期内不再打网关；
 *   3. 显式 refresh（/tdai-sync）无视冷却期，仍能立刻重试。
 * 运行：node test/assets-budget.test.mjs
 */
import assert from 'node:assert'
import { SessionAssets, withKnowledgeOrigin } from '../lib/assets.mjs'

const baseCfg = {
  serviceId: 'default', teamId: 't', agentId: 'a', userId: 'u', userKey: '',
  sessionContextEnabled: false, skillsEnabled: false, profileMemoryEnabled: false,
  knowledgeEnabled: false, taskId: undefined, l2Limit: 3,
  timeoutMs: 5000, assetLoadBudgetMs: 5000, assetRetryCooldownMs: 15000,
}

/** 只走 metaGetAgent 一路的假客户端（userKey 为空 → 不会碰固定资产/画像/skill）。 */
function fakeClient(state = {}) {
  state.calls ??= { metaGetAgent: 0 }
  return {
    state,
    async metaGetAgent() {
      state.calls.metaGetAgent += 1
      if (state.hang) return new Promise(() => {})
      if (state.fail) throw new Error('gateway down')
      return { agent_id: 'a', name: 'A', description: '', prompt: '' }
    },
    metaGetTask: async () => null,
    metaAgentFixedAssets: async () => null,
    skillListing: async () => null,
    knowledgeList: async () => [],
  }
}

/** 只开 sessionContext 这一路，确保 #load 真的会打一次网关。 */
const ctxCfg = (over = {}) => ({ ...baseCfg, sessionContextEnabled: true, ...over })

// 1) 永不返回的网关：受总预算封顶，ensure 必须在预算附近落定为降级（null）
{
  const client = fakeClient({ hang: true })
  const assets = new SessionAssets(client, ctxCfg({ assetLoadBudgetMs: 80 }))
  // 预算计时器是 unref 的（不该为了它把进程吊住），所以这里自己保活，否则
  // 事件循环会先空掉、Node 直接以 "unsettled top-level await" 退出。
  const keepAlive = setInterval(() => {}, 10)
  const started = Date.now()
  let value
  try {
    value = await assets.ensure('s1')
  } finally {
    clearInterval(keepAlive)
  }
  const elapsed = Date.now() - started
  assert.equal(value, null, '超预算应降级为 null（fail-open）')
  assert.ok(elapsed < 2000, `必须在预算附近返回，实际 ${elapsed}ms`)
}

// 2) 失败后有冷却期：每一步都 ensure 也不会每步都打网关
{
  const client = fakeClient({ fail: true })
  const assets = new SessionAssets(client, ctxCfg({ assetRetryCooldownMs: 60000 }))
  assert.equal(await assets.ensure('s1'), null, '失败降级为 null')
  // 模拟"同一轮里连续 5 步"：每次 pre-step / assemble 都会 ensure 一次
  for (let i = 0; i < 5; i++) assert.equal(await assets.ensure('s1'), null)
  assert.equal(client.state.calls.metaGetAgent, 1, `冷却期内只应尝试一次，实际 ${client.state.calls.metaGetAgent} 次`)
  assert.equal(assets.peek('s1'), undefined, '失败后 peek 应为空（降级运行）')
}

// 3) 冷却期为 0（显式关闭）时保持"每次都可重试"的老行为
{
  const client = fakeClient({ fail: true })
  const assets = new SessionAssets(client, ctxCfg({ assetRetryCooldownMs: 0 }))
  await assets.ensure('s1')
  await assets.ensure('s1')
  assert.equal(client.state.calls.metaGetAgent, 2, '冷却期关闭时应每次重试')
}

// 4) refresh（/tdai-sync）无视冷却期：网关恢复后能立刻重新加载
{
  const state = { fail: true }
  const client = fakeClient(state)
  const assets = new SessionAssets(client, ctxCfg({ assetRetryCooldownMs: 60000 }))
  await assets.ensure('s1')
  assert.equal(assets.peek('s1'), undefined)
  state.fail = false // 网关恢复
  const value = await assets.refresh('s1')
  assert.equal(value?.agentDetail?.id, 'a', 'refresh 应无视冷却期重新加载成功')
  assert.equal(client.state.calls.metaGetAgent, 2, '冷却期内唯一一次重试来自 refresh')
  assert.ok(assets.peek('s1'), '刷新后 peek 立刻可见（同步读缓存）')
}

// 5) 并发 ensure / warm 只加载一次（幂等；warm 与 ensure 共享同一 promise）
{
  const client = fakeClient()
  const assets = new SessionAssets(client, ctxCfg())
  const [a, b, c] = await Promise.all([assets.ensure('s1'), assets.warm('s1'), assets.ensure('s1')])
  assert.equal(client.state.calls.metaGetAgent, 1, '并发只应加载一次')
  assert.deepEqual(a, b)
  assert.deepEqual(b, c)
  assert.ok(assets.peek('s1'), 'warm/ensure 完成后缓存可同步读')
}

// 6) dispose 清掉缓存与失败记录（会话结束不泄漏）
{
  const client = fakeClient({ fail: true })
  const assets = new SessionAssets(client, ctxCfg({ assetRetryCooldownMs: 60000 }))
  await assets.ensure('s1')
  assets.dispose('s1')
  await assets.ensure('s1')
  assert.equal(client.state.calls.metaGetAgent, 2, 'dispose 后应允许重新加载')
}

// 7) 知识服务地址改写：服务端返回容器内地址时，按 knowledgeEndpoint 换 origin（path 保留）
{
  const items = [{
    knowledge_id: 'cg-1', type: 'code-graph', name: 'repo',
    service_url: 'http://host.docker.internal:8424/v3',
  }]
  const client = {
    metaGetAgent: async () => null,
    metaGetTask: async () => null,
    metaAgentFixedAssets: async () => null,
    skillListing: async () => null,
    metaAgentKnowledgeIds: async () => ['cg-1'],
    knowledgeList: async () => items,
    knowledgeToolsList: async (url) => { calls.push(url); return { ok: true, tools: [{ name: 'explore' }] } },
  }
  const calls = []
  const assets = new SessionAssets(client, ctxCfg({ knowledgeEnabled: true, userKey: 'uk', knowledgeEndpoint: 'http://127.0.0.1:8424' }))
  const asset = await assets.ensure('s1')
  assert.equal(asset.knowledge[0].service_url, 'http://127.0.0.1:8424/v3', 'origin 应被换掉、/v3 保留')
  assert.deepEqual(calls, ['http://127.0.0.1:8424/v3'], '预取 tools/list 必须走改写后的地址')
}
{
  // 未配置改写：地址原样（不能把服务端返回的地址改坏）
  const client = {
    metaGetAgent: async () => null,
    metaGetTask: async () => null,
    metaAgentFixedAssets: async () => null,
    skillListing: async () => null,
    metaAgentKnowledgeIds: async () => ['cg-1'],
    knowledgeList: async () => [{ knowledge_id: 'cg-1', type: 'code-graph', name: 'r', service_url: 'http://kb.internal:9000/v3' }],
    knowledgeToolsList: async () => ({ ok: true, tools: [] }),
  }
  const assets = new SessionAssets(client, ctxCfg({ knowledgeEnabled: true, userKey: 'uk' }))
  const asset = await assets.ensure('s1')
  assert.equal(asset.knowledge[0].service_url, 'http://kb.internal:9000/v3')
}
{
  // 非法改写值 → 回落原地址，不抛（fail-open）
  assert.equal(withKnowledgeOrigin('http://kb.internal/v3', '不是URL'), 'http://kb.internal/v3')
  assert.equal(withKnowledgeOrigin('http://kb.internal/v3', ''), 'http://kb.internal/v3')
}

// 9) 同一会话换有效身份（工作区覆盖切换）→ 旧资产作废重载，不能拿 A 的画像当 B
{
  const state = { agentIds: [] }
  const client = {
    async metaGetAgent(id) {
      state.agentIds.push(id)
      return { agent_id: id, name: id, description: '', prompt: '' }
    },
    metaGetTask: async () => null,
    metaAgentFixedAssets: async () => null,
    skillListing: async () => null,
    knowledgeList: async () => [],
  }
  const assets = new SessionAssets(client, ctxCfg())
  const a = await assets.ensure('s1', null, ctxCfg({ teamId: 't-a', agentId: 'agt-a' }))
  assert.equal(a.agentDetail.id, 'agt-a', '首次应按会话级 cfg 的 agent 加载')
  assert.equal(a.identity.team_id, 't-a')
  const b = await assets.ensure('s1', null, ctxCfg({ teamId: 't-b', agentId: 'agt-b' }))
  assert.equal(b.agentDetail.id, 'agt-b', '有效身份变了必须重载，不能复用旧 agent 的资产')
  assert.equal(b.identity.agent_id, 'agt-b')
  assert.equal(state.agentIds.length, 2, '两种身份各打一次 meta')
  // 同一身份再次 ensure 命中缓存，不重复打网关
  const c = await assets.ensure('s1', null, ctxCfg({ teamId: 't-b', agentId: 'agt-b' }))
  assert.equal(c, b, '同一有效身份应命中缓存')
  assert.equal(state.agentIds.length, 2)
}

// 10) 晚到的失败不得踢掉同会话**已成功的新资产**（并发两次加载：预热 vs 换身份/刷新）
//
// 线上形态：同一个会话可能并发存在两次加载 —— 预热用旧身份在飞、assemble 换成工作区
// 身份后成功，或 `/tdai-sync` 顶掉旧的。旧请求晚到失败时若还去删 cache，成功的那份
// 就被踢掉，会话还会落进冷却期：注入静默变空，日志只有一句 asset load failed。
{
  const state = { calls: 0 }
  let rejectFirst
  const client = {
    metaGetAgent(id) {
      state.calls += 1
      if (state.calls === 1) return new Promise((_, reject) => { rejectFirst = reject })
      return Promise.resolve({ agent_id: id, name: id, description: '', prompt: '' })
    },
    metaGetTask: async () => null,
    metaAgentFixedAssets: async () => null,
    skillListing: async () => null,
    knowledgeList: async () => [],
  }
  const assets = new SessionAssets(client, ctxCfg())
  const stale = assets.ensure('s1', null, ctxCfg({ teamId: 't', agentId: 'agt-old' })) // 在飞，稍后超时
  const fresh = await assets.ensure('s1', null, ctxCfg({ teamId: 't', agentId: 'agt-new' }))
  assert.equal(fresh.agentDetail.id, 'agt-new', '新身份应立刻加载成功')
  assert.ok(assets.peek('s1'), '新条目应已进缓存')

  rejectFirst(new Error('gateway timeout')) // 旧请求晚到失败
  await stale
  assert.ok(assets.peek('s1'), '晚到的失败不得踢掉已成功的新资产')
  const again = await assets.ensure('s1', null, ctxCfg({ teamId: 't', agentId: 'agt-new' }))
  assert.equal(again, fresh, '仍应命中缓存（不得被旧失败盖成冷却期）')
  assert.equal(state.calls, 2, '不应因旧失败重新打网关')
}

// 11) 单一 tdai agent：资产里**没有** ctxs，profiles 只有一段且不带 ctx（§4.9）
//
// 改造前：`asset.ctxs` 列出自有 + 借入 ≤2 个身份，`profiles[i].ctx` 标归属。
// 改造后：身份只有一条链（identityForWorkspace），画像只拉这一个 agent。
{
  const state = { readL3: 0, listL2: 0 }
  const client = {
    metaGetAgent: async (id) => ({ agent_id: id, name: id, description: '', prompt: '' }),
    metaGetTask: async () => null,
    metaAgentFixedAssets: async () => null, // 即使宿主有"固定资产"接口，也不该再被借入解析用到
    skillListing: async () => null,
    knowledgeList: async () => [],
    async readL3(ctx) {
      state.readL3 += 1
      state.lastCtx = ctx
      return { content: '# 画像\n\n- 用户偏好：先读文档。' }
    },
    async listL2(ctx, limit) {
      state.listL2 += 1
      return [{ path: 'scenes/a.md', summary: '场景 A' }].slice(0, limit)
    },
  }
  const cfg = ctxCfg({ profileMemoryEnabled: true, l2Limit: 3 })
  const assets = new SessionAssets(client, cfg)
  const asset = await assets.ensure('s1', null, cfg)

  assert.deepEqual(
    Object.keys(asset).sort(),
    ['agentDetail', 'identity', 'knowledge', 'loadedAt', 'profiles'].sort(),
    '资产结构应为 { identity, agentDetail, profiles, knowledge, loadedAt } —— 不再有 ctxs / taskDetail',
  )
  assert.equal(asset.ctxs, undefined, '不得再有 ctxs（借入身份列表已下线）')
  assert.equal(asset.profiles.length, 1, '单一 tdai agent：画像只有一段')
  assert.equal(asset.profiles[0].ctx, undefined, 'profiles 元素不再带 ctx（无归属可标）')
  assert.equal(asset.profiles[0].l3.content.includes('先读文档'), true, 'L3 正文照常加载')
  assert.deepEqual(asset.profiles[0].l2Entries, [{ path: 'scenes/a.md', summary: '场景 A' }], 'L2 索引照常加载')
  assert.equal(state.readL3, 1, '只按一个身份读 L3（不再并发多 ctx）')
  assert.equal(state.listL2, 1, '只按一个身份读 L2')
  assert.deepEqual(
    { teamId: state.lastCtx.teamId, userId: state.lastCtx.userId, agentId: state.lastCtx.agentId },
    { teamId: 't', userId: 'u', agentId: 'a' },
    '画像身份来自会话有效 cfg',
  )
}

console.log('assets budget tests passed: 总预算封顶 / 失败冷却 / refresh 破冷却 / 并发幂等 / dispose 清理 / 知识地址改写 / 身份切换重载 / 晚到失败不踢新资产 / 单身份无 ctxs')
