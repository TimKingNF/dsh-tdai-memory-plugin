/**
 * section 注册契约测试（改造基线）。
 *
 * 目的：把「插件往 DSH 的 system prompt 里放了什么」变成**可断言、可回归**的事实，
 * 而不是靠人在真实会话里肉眼看。它验证四件事：
 *
 *   1. DSH 保留段位不越界 —— 插件不得占用 dsh-system-prompt 的中心 order 表里
 *      任何一个属于别人的位置（占错位会导致落点漂移、上下文污染）。
 *   2. 插件内部 order / name 唯一 —— DSH 的 NamedEntries 同名同层会抛，
 *      order 重复则退化为按 name 的 code-unit 排序（非预期顺序）。
 *   3. 首次求值必须为空 —— 动态 section 的同步 text 是占位，内容一律由
 *      `system-prompt/assemble` 覆盖。这条保证「单一注入路径、不重复追加」。
 *   4. 端到端装配形状 —— 用一个忠实实现 DSH 语义的假 systemPrompt 服务，
 *      跑一遍 assemble + waterfall + renderPrompt，断言最终 system 文本里
 *      各块的相对顺序与内容标记。
 *
 * 运行：node test/section-registry.test.mjs
 */
import assert from 'node:assert'
import { registerSections, SECTION_ORDERS } from '../lib/sections.mjs'

// ── DSH 中心 order 表（抄自 @deepseek-ai/dsh-system-prompt 的 SECTION_ORDERS）──
// DSH 升级后这张表可能变；它变了就该有人来更新这里，而不是让插件悄悄占错位。
// 当前副本对齐 **DSH 0.1.7-rc.1**（源头：dsh-system-prompt/lib/types/index.d.ts）。
// 与 0.1.2-rc.1 的差异：删掉已不存在的 TOOL_CORDIS(2500)，补 TOOL_REPORT(2900) /
// TOOL_COMPUTER_USE(3000) / MCP_SERVERS(3100) / TOOLS_SDK(5000)，
// HARNESS_SOURCE / WEB_SURFACE 挪到 10000 / 10100，
// DEPLOYMENT_PERSONA 拆成 PREFIX(0) / SUFFIX(10200)。
const DSH_SECTION_ORDERS = {
  HARNESS_IDENTITY: -1000,
  DEPLOYMENT_PERSONA_PREFIX: 0,
  PLAN_POLICY: 500,
  TEAM_POLICY: 600,
  PTC_ONLY: 800,
  FILE_REFERENCE: 900,
  TOOL_BASH: 1000,
  TOOL_PWSH: 1010,
  TOOL_READ: 1100,
  TOOL_WRITE: 1200,
  TOOL_EDIT: 1300,
  TOOL_GLOB: 1400,
  TOOL_GREP: 1500,
  TOOL_JOBS: 1600,
  TOOL_PTY: 1700,
  TOOL_WEB_SEARCH: 2000,
  TOOL_WEB_FETCH: 2100,
  TOOL_LSP: 2200,
  TOOL_SESSION_QUERY: 2300,
  TOOL_GOAL: 2400,
  TOOL_WORKFLOW: 2600,
  TOOL_RALPH: 2700,
  TOOL_SUBAGENT: 2800,
  TOOL_REPORT: 2900,
  TOOL_COMPUTER_USE: 3000,
  MCP_SERVERS: 3100,
  TOOLS_SDK: 5000,
  DELIVERABLE_FILE_REFERENCES: 9000,
  STRUCTURED_OUTPUT: 9900,
  HARNESS_SOURCE: 10000,
  WEB_SURFACE: 10100,
  DEPLOYMENT_PERSONA_SUFFIX: 10200,
}
const DSH_RESERVED = new Set(Object.values(DSH_SECTION_ORDERS))

// ── DSH 中心 runtime-context order 表（CONTEXT_ORDERS，同上）──────────────────
// context 与 section 是**两张独立的表**（dsh-system-prompt/lib/index.js:185-186），
// 插件的 tdai:state 走 context 通道，所以也要单独断言不撞位。
const DSH_CONTEXT_ORDERS = {
  SANDBOX_POLICY: 110,
  APPROVAL_POLICY: 115,
  SUBAGENT_DELEGATION: 120,
}
const DSH_CONTEXT_RESERVED = new Set(Object.values(DSH_CONTEXT_ORDERS))

// ── 假 systemPrompt 服务：忠实实现 section() / assemble() / waterfall 语义 ─────
// 语义依据：dsh-system-prompt/lib/index.js
//   - section(): order 必须有限；同层同名抛错
//   - assemble(): 按 order 排，order 相同按 name 的 code-unit 比较；丢弃空 text
//   - 返回 sections 列表（text 已求值）后再跑 waterfall
function fakeHost({ withPlugin = true, cfg = {}, asset = null } = {}) {
  const sections = new Map()
  const contexts = new Map()
  let listener = null
  const host = {
    systemPrompt: {
      section(s) {
        assert.ok(Number.isFinite(s.order), `section "${s.name}" order 必须是有限数`)
        assert.ok(!sections.has(s.name), `section "${s.name}" 同层重复注册（DSH 会抛）`)
        sections.set(s.name, s)
        return () => sections.delete(s.name)
      },
      // 插件不该用这两个（属于仓库自有接口），出现即失败
      getSectionOrder() { throw new Error('插件不应调用 getSectionOrder（那是仓库自有段位接口）') },
      complete: undefined,
      // context()：契约同 section()——order 必须有限、同层同名抛错。
      // 语义依据 dsh-system-prompt/lib/index.js:185-186（sections 与 contexts 是两张独立的表）
      // 与 :249-256（context 注册）。
      context(c) {
        assert.ok(Number.isFinite(c.order), `context "${c.name}" order 必须是有限数`)
        assert.ok(!contexts.has(c.name), `context "${c.name}" 同层重复注册（DSH 会抛）`)
        contexts.set(c.name, c)
        return () => contexts.delete(c.name)
      },
    },
    on(ev, cb, _opts) {
      // 允许的生命周期监听：assemble（本套测试的对象）与 session/disposed（清理幂等记录）
      if (ev === 'system-prompt/assemble') {
        listener = cb
        return () => { listener = null }
      }
      assert.equal(ev, 'session/disposed', `插件不应监听 ${ev}`)
      return () => {}
    },
    // cordis 获取**可选**服务的姿势（见 lib/sections.mjs 里 registerKnowledgeSkill 的注释）：
    // 本套测试不提供 skills 服务，于是回调永不执行 —— 等价于"宿主没有注册运行时 skill 的能力"。
    // 别把这里改成 `ctx.skills = …` 的普通对象写法：那会让"裸读未 inject 的服务"这个线上事故
    // 在单测里永远看不见（那道护栏在 test/knowledge-skill.test.mjs）。
    inject: () => () => {},
  }

  // 宿主的其余 section（模拟真实 preset 的一部分）
  const hostSections = [
    { name: 'harness:identity', order: DSH_SECTION_ORDERS.HARNESS_IDENTITY, text: 'You are an AI agent.' },
    { name: 'deployment:persona', order: DSH_SECTION_ORDERS.DEPLOYMENT_PERSONA_PREFIX, text: 'You are ARK-ALPHA.' },
    { name: 'plan:policy', order: DSH_SECTION_ORDERS.PLAN_POLICY, text: 'PLAN-POLICY-MARKER' },
    { name: 'team:policy', order: DSH_SECTION_ORDERS.TEAM_POLICY, text: 'TEAM-POLICY-MARKER' },
    { name: 'tool:read', order: DSH_SECTION_ORDERS.TOOL_READ, text: 'TOOL-READ-MARKER' },
  ]

  if (withPlugin) {
    const runtimeCfg = {
      enabled: true, recallEnabled: true, injectionEnabled: true,
      sessionContextEnabled: true, profileMemoryEnabled: true,
      skillsEnabled: true, knowledgeEnabled: false,
      serviceId: 'svc', teamId: 't', agentId: 'a', userId: 'u', taskId: undefined,
      ...cfg,
    }
    const runtime = {
      readEnabled: () => runtimeCfg.enabled,
      config: runtimeCfg,
      assets: {
        ensure: async () => null,
        peek: () => asset,
      },
      log: () => {},
    }
    registerSections(host, runtime)
  }

  const assemble = async (context) => {
    const all = [...hostSections.map((s) => ({ name: s.name, order: s.order, text: s.text })),
      ...[...sections.values()]]
    const evaluated = all
      .sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((s) => ({ name: s.name, order: s.order, text: typeof s.text === 'function' ? s.text(context) : s.text }))
    const evaluatedContexts = [...contexts.values()]
      .sort((a, b) => a.order - b.order)
      .map((c) => ({ name: c.name, order: c.order, text: typeof c.text === 'function' ? c.text(context) : c.text }))
    const assembly = {
      sections: evaluated.map(({ name, text }) => ({ name, text })),
      contexts: evaluatedContexts.map(({ name, text }) => ({ name, text })),
      tools: [],
      variables: {},
    }
    if (!listener) return assembly
    return listener(assembly, context, async () => assembly)
  }
  return { host, assemble, sections, contexts, getListener: () => listener }
}

const sampleAsset = {
  identity: { session_id: 's1' },
  // 身份块只读 rolePrompt / rulesPrompt（[Agent] 已删，§4.1）：给一个可见标记。
  agentDetail: { rolePrompt: 'SESSION-ROLE-MARKER', rulesPrompt: 'SESSION-RULES-MARKER' },
  taskDetail: null,
  // profiles 不再带 ctx（单一 tdai agent，§4.9）。
  profiles: [{ l3: { content: 'L3-MARKER' }, l2Entries: [{ path: 'scenes/a.md', summary: 'L2-SUMMARY-MARKER' }] }],
  skills: { listing: '- sk1: one' },
  knowledge: [{
    knowledge_id: 'k1', type: 'code-graph', service_url: 'http://kb',
    repo_url: 'https://github.com/acme/repo.git', repo_slug: 'acme/repo', branch: 'main', name: 'repo 索引',
  }],
}

const ctxFor = (sessionId = 's1') => ({ agent: { session: { id: sessionId } }, scope: {}, signal: undefined })
// 模拟 DSH 的 renderPrompt：丢弃空段，用空行连接
const renderPrompt = (assembly) => assembly.sections.map((s) => s.text).filter((t) => t.length > 0).join('\n\n')

// ── 1) 段位不越界 ────────────────────────────────────────────────────────────
{
  const { sections } = fakeHost({ asset: sampleAsset })
  for (const s of sections.values()) {
    assert.ok(!DSH_RESERVED.has(s.order),
      `section "${s.name}" 占用了 DSH 保留 order ${s.order}（任何 SECTION_ORDERS 的值都不能用）`)
    // 插件主段在 500–599；唯一例外是 tdai:session-context（2026-12-09 挪到 10300，
    // 排在 persona-suffix 之后，成为 system prompt 最后一段）。
    const inBand = s.order >= 500 && s.order <= 599
    const isLateAnchor = s.name === 'tdai:session-context' && s.order === 10300
    assert.ok(inBand || isLateAnchor,
      `section "${s.name}" order ${s.order} 越出插件分带 500–599（唯一例外：tdai:session-context=10300）`)
    assert.ok(s.name.startsWith('tdai:'), `section "${s.name}" 应以 tdai: 开头`)
  }
}

// ── 1b) runtime-context 段位不越界（context 与 section 是两张独立的表）────────
{
  const { contexts } = fakeHost({ asset: sampleAsset })
  assert.ok(contexts.size > 0, '应注册 tdai:state（走 context 通道）')
  for (const c of contexts.values()) {
    assert.ok(!DSH_CONTEXT_RESERVED.has(c.order),
      `context "${c.name}" 占用了 DSH 保留 context order ${c.order}（CONTEXT_ORDERS）`)
    assert.ok(c.order >= 500 && c.order <= 599,
      `context "${c.name}" order ${c.order} 越出插件分带 500–599`)
    assert.ok(c.name.startsWith('tdai:'), `context "${c.name}" 应以 tdai: 开头`)
  }
}

// ── 2) order / name 唯一，且 order 必须连号 ──────────────────────────────────
// 连号的依据（docs/prompt-injection-redesign.md §5.1）：DSH 先比 order、order 相同才比
// name，所以任何第三方插件的 order 落在我们两个号之间，就会物理插进两段中间、
// 把 TDAI 内容切成两半。留间隔 = 主动留出被插入的空间。
{
  const { sections } = fakeHost({ asset: sampleAsset })
  const actual = [...sections.values()].map((s) => [s.name, s.order])
  // 段表抄本（docs/prompt-layout-alignment.zh-CN.md §6 第 10 项）：主段 519–522 连号，
  // session-context 例外在 10300（persona-suffix 10200 之后，system 最后一段）。
  const expected = [
    ['tdai:preamble', SECTION_ORDERS.preamble],
    ['tdai:session-context', SECTION_ORDERS.sessionContext],
    ['tdai:user-l3', SECTION_ORDERS.userL3],
    ['tdai:user-l2', SECTION_ORDERS.userL2],
    ['tdai:knowledge-tools', SECTION_ORDERS.knowledgeTools],
  ]
  assert.deepEqual(
    [SECTION_ORDERS.preamble, SECTION_ORDERS.userL3, SECTION_ORDERS.userL2, SECTION_ORDERS.knowledgeTools],
    [519, 520, 521, 522],
    '主段必须是 519–522 连号（session-context 已单独挪到 10300）',
  )
  assert.equal(SECTION_ORDERS.sessionContext, 10300, 'session-context 单独在 10300（persona-suffix 10200 之后）')
  assert.equal(SECTION_ORDERS.stateContext, 560, '状态快照走 context 通道，order 560')
  assert.deepEqual(actual, expected, '注册结果必须与 SECTION_ORDERS 表一致')

  const orders = actual.map(([, o]) => o)
  assert.equal(new Set(orders).size, orders.length, `插件内部 order 必须唯一，当前：${orders.join(',')}`)
  // 连号只约束主段（519–522）；session-context 在 10300 是单列例外。
  const band = orders.filter((o) => o !== SECTION_ORDERS.sessionContext).sort((a, b) => a - b)
  for (let i = 1; i < band.length; i++) {
    assert.equal(band[i] - band[i - 1], 1,
      `主段 order 必须连号，但 ${band[i - 1]} 与 ${band[i]} 之间有空隙——这段空隙会被其他插件插入`)
  }
}

// ── 3) 首次求值必须为空（动态 section 只是占位）───────────────────────────────
{
  const { sections } = fakeHost({ asset: sampleAsset })
  for (const name of ['tdai:preamble', 'tdai:session-context', 'tdai:user-l3', 'tdai:user-l2', 'tdai:knowledge-tools']) {
    assert.equal(sections.get(name).text(ctxFor()), '', `${name} 的同步 text 必须是空串占位`)
  }
}

// ── 4) 端到端装配：顺序 + 内容 + 不碰别人的段 ─────────────────────────────────
{
  const { assemble } = fakeHost({ asset: sampleAsset, cfg: { knowledgeEnabled: true, l2Ranking: false } })
  const rendered = renderPrompt(await assemble(ctxFor()))

  // 这里验的是**逃生舱**那条路径（l2Ranking=false → L2 住 system、按 ls 原顺序）。
  // 相关性召回那一支不往 system 写（section 恒空），由 test/sections.test.mjs 1c-2
  // 与 test/recall.test.mjs 5e 分别钉住。

  // 内容标记都在（2026-12 排版：总纲 + 5 段）
  assert.ok(rendered.includes('<tdai_agent_session_context>\n[Your Role]'), '身份块应被注入')
  assert.ok(rendered.includes('你的角色与规则写在'), '开篇总纲应被注入')
  assert.ok(rendered.includes('<tdai_user_L3_core_memory>\nL3-MARKER'), 'L3 块应被注入')
  assert.ok(rendered.includes('<tdai_recalled_L2_scene_index>\n- `scenes/a.md` — L2-SUMMARY-MARKER'), 'L2 块应被注入')
  assert.ok(rendered.includes('<tdai_knowledge_tools>'), '知识路由块应被注入')
  // 旧包装 / 旧标签不得再出现（§8 静态断言"lib 内无 <profile"在测试层的对应物）
  for (const legacy of ['<tdai_profile_memory>', '<profile', 'owner="self"', '<context_map>',
    '<memory-tools-guide>', '<session_context>', 'TencentDB Agent Memory 已接入']) {
    assert.ok(!rendered.includes(legacy), `渲染产物里不得再出现旧形态 ${legacy}`)
  }
  assert.ok(!rendered.includes('与上面的个人档案无关'), '知识块文案不得再写「上面」这类位置词')

  // 相对顺序：总纲在身份块之前，5 段按 519–523 排，整体在策略段与 tool 段之前
  const at = (needle) => {
    const i = rendered.indexOf(needle)
    assert.ok(i >= 0, `未找到标记：${needle}`)
    return i
  }
  const persona = at('You are ARK-ALPHA.')
  const preamble = at('你的角色与规则写在')
  // 总纲正文里也引用 `<tdai_agent_session_context>` 字面量，所以定位真实块要带下一行锚点。
  const sessionCtx = at('<tdai_agent_session_context>\n[Your Role]')
  // 总纲的清单行也含同样标签名：定位真实块要带块内正文锚点。
  const l3 = at('<tdai_user_L3_core_memory>\nL3-MARKER')
  const l2 = at('<tdai_recalled_L2_scene_index>\n- `scenes/a.md` — L2-SUMMARY-MARKER')
  const knowledge = at('<tdai_knowledge_tools>\n团队知识库已绑定')
  const planPolicy = at('PLAN-POLICY-MARKER')
  const teamPolicy = at('TEAM-POLICY-MARKER')
  const toolRead = at('TOOL-READ-MARKER')

  assert.ok(persona < preamble, '总纲应在 persona(0) 之后')
  assert.ok(preamble < sessionCtx, '总纲(519)应在身份块(520)之前')
  assert.ok(preamble < l3 && l3 < l2 && l2 < knowledge, '主段必须按 519→520→521→522 排')
  // session-context 于 2026-12-09 挪到 10300：排在 tool 段(1000+) 之后，成为 system 最后一段。
  assert.ok(toolRead < sessionCtx,
    'session-context(10300) 必须在 tool 段之后——它是 system prompt 的最后一段')
  // 分带不变式：主段整体落在 deployment:persona(0) 之后、team:policy(600) 之前。
  // 与 plan:policy(500) 的关系是"各占各的"：我们的连号段(519–522)整体在 500 之后，
  // 但 team:policy(600) 才是不能越过的边界——越过就进了策略带。
  assert.ok(knowledge < teamPolicy, '主段必须整体位于 team:policy(600) 之前，不得进入 610–799 策略带')
  assert.ok(knowledge < toolRead, '主段必须整体位于 tool:*(1000+) 之前')
  // plan:policy(500) 是 DSH 自己的段，允许在总纲之前（519 > 500）
  assert.ok(planPolicy < preamble, 'plan:policy(500) 在总纲(519) 之前')

  // 别人的段原样保留
  assert.ok(rendered.includes('You are an AI agent.'), '不得改动 harness:identity')
  assert.ok(rendered.includes('TOOL-READ-MARKER'), '不得改动 tool:read')
}

// ── 5) injectionEnabled=false：动态段保持空 ───────────────────────────────────
{
  const { assemble } = fakeHost({ asset: sampleAsset, cfg: { injectionEnabled: false } })
  const result = await assemble(ctxFor())
  const byName = Object.fromEntries(result.sections.map((s) => [s.name, s.text]))
  assert.equal(byName['tdai:preamble'], '', 'injection 关闭时总纲应保持空')
  assert.equal(byName['tdai:session-context'], '', 'injection 关闭时动态段应保持空')
  assert.equal(byName['tdai:user-l3'], '', 'injection 关闭时动态段应保持空')
}

// ── 6) readEnabled=false：连总述也不注入 ──────────────────────────────────────
{
  const { assemble } = fakeHost({ asset: sampleAsset, cfg: { enabled: false } })
  const result = await assemble(ctxFor())
  const byName = Object.fromEntries(result.sections.map((s) => [s.name, s.text]))
  assert.equal(byName['tdai:user-l3'], '', '总开关关闭时 L3 段应为空')
  assert.equal(byName['tdai:preamble'], '', '总开关关闭时总纲应为空')
}

// ── 7) 无 sessionId / 资产缺失：不崩、保持空 ──────────────────────────────────
{
  const { assemble } = fakeHost({ asset: sampleAsset })
  const result = await assemble({ agent: { session: {} }, scope: {} })
  const byName = Object.fromEntries(result.sections.map((s) => [s.name, s.text]))
  assert.equal(byName['tdai:session-context'], '', '无 session 时应保持空')
  assert.ok(byName['harness:identity'].length > 0, '无 session 时也不得清空宿主段')

  const { assemble: assemble2 } = fakeHost({ asset: null })
  const result2 = await assemble2(ctxFor())
  const byName2 = Object.fromEntries(result2.sections.map((s) => [s.name, s.text]))
  assert.equal(byName2['tdai:session-context'], '', '资产不可用时应保持空且不崩')
  assert.equal(byName2['tdai:user-l3'], '', '资产不可用时 L3 应为空且不崩')
  // 总纲不依赖资产（§8）：资产拉取失败时它照常注入，模型依然知道有记忆能力与标签职责。
  assert.ok(byName2['tdai:preamble'].includes('记忆分四层'),
    '资产不可用时总纲仍应完整（它不依赖资产）')
}

// ── 8) tdai:state 走 context 通道（user 角色消息），不进 system ────────────────
// 依据 §1.1 / 阶段 3：DSH 的 context() 与 section() 是两张表，context 产出的是
// user 角色消息（沙箱策略、审批策略都走这条）。状态类信息放这里而不是 system。
{
  const { assemble, contexts } = fakeHost({ asset: sampleAsset })

  // (a) 注册在了 context 表里，且不在 section 表里
  assert.ok(contexts.has('tdai:state'), 'tdai:state 应注册为 context')
  const { sections } = fakeHost({ asset: sampleAsset })
  assert.ok(!sections.has('tdai:state'), 'tdai:state 不应同时出现在 section 表里')

  // (b) 渲染出的状态出现在 contexts，不在 sections
  const result = await assemble(ctxFor())
  const ctxNames = result.contexts.map((c) => c.name)
  assert.deepEqual(ctxNames, ['tdai:state'], `context 列表应只有 tdai:state，实际 ${ctxNames.join(',')}`)
  const stateText = result.contexts[0].text
  assert.ok(stateText.includes('TDAI memory 状态'), 'context 应渲染状态文本')
  assert.ok(stateText.includes('instance=svc') && stateText.includes('agent=a'), '状态应含身份')
  assert.ok(stateText.includes('记忆召回=开'), '状态应含开关')
  const rendered = renderPrompt(result)
  assert.ok(!rendered.includes('TDAI memory 状态'), '状态**不得**出现在 system 文本里')

  // (c) readEnabled=false 时不渲染（空 context 由宿主丢弃）
  const { assemble: assemble2 } = fakeHost({ asset: sampleAsset, cfg: { enabled: false } })
  const r2 = await assemble2(ctxFor())
  assert.equal(r2.contexts[0].text, '', '总开关关闭时状态快照应为空')

  // (d) 身份改了但资产没变 → 文本应变化（说明它反映真实配置，而不是常量）
  const { assemble: assemble3 } = fakeHost({ asset: sampleAsset, cfg: { agentId: 'other-agent' } })
  const r3 = await assemble3(ctxFor())
  assert.ok(r3.contexts[0].text.includes('agent=other-agent'), '状态应反映当前配置')
}

console.log('section registry tests passed: 分带 / 唯一性 / 占位 / 端到端装配 / 开关降级 / context 通道')
