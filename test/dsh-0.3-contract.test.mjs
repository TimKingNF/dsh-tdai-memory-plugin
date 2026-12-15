/**
 * DSH 0.3.0-rc.2 契约回归测试。
 *
 * 0.3 的两处公开契约变化落到了本插件：
 *   1. AssembleContext 的会话字段从 `agent.session` 换成 `session`（运行时两份都给，公开类型只剩 session）；
 *   2. ToolDefinition 新增 `host` 模式，缺省只允许本地 host，远端/SSH 会话调用会 HOST_UNSUPPORTED。
 * 另锁住 schemastery 升级后设置 schema 的序列化/重水合。
 *
 * 运行：node test/dsh-0.3-contract.test.mjs
 */
import assert from 'node:assert'
import z from '@deepseek-ai/schemastery'
import { assembleSession, registerSections } from '../lib/sections.mjs'
import { registerTools, registerTaskTools, registerKnowledgeTools } from '../lib/tools.mjs'
import { buildSettingsSchema } from '../lib/settings.mjs'

// 1) assemble 会话解析：两条线都能取到
{
  const session = { id: 's1' }
  assert.equal(assembleSession({ session }), session, '0.3 的 session 字段')
  assert.equal(assembleSession({ agent: { session } }), session, '0.2 的 agent.session 回落')
  assert.equal(assembleSession({ session, agent: { session: { id: 'old' } } }), session, '同时存在时优先 session')
  assert.equal(assembleSession(undefined), undefined)
}

// 2) 只有 session 的上下文（0.3 形态）也要能完成注入；状态 context 同理
{
  const listeners = {}
  const contexts = {}
  const ctx = {
    systemPrompt: {
      section: (s) => { listeners[`section:${s.name}`] = s; return () => {} },
      context: (c) => { contexts[c.name] = c; return () => {} },
    },
    on: (ev, cb) => { listeners[ev] = cb; return () => {} },
    inject: () => () => {},
  }
  const cfg = {
    enabled: true, recallEnabled: true, injectionEnabled: true,
    sessionContextEnabled: true, profileMemoryEnabled: true,
    agentPromptKeepBase: false, skillsEnabled: true, knowledgeEnabled: false,
    serviceId: 'svc', teamId: 't', agentId: 'a', userId: 'u',
  }
  const asset = {
    identity: { session_id: 's1' },
    agentDetail: { id: 'a', name: 'Coder', rolePrompt: 'ROLE', rulesPrompt: 'RULES', agentPrompt: 'ROLE' },
    profiles: [], knowledge: [],
  }
  registerSections(ctx, {
    readEnabled: () => true, config: cfg,
    assets: { ensure: async () => null, peek: () => asset }, log: () => {},
  })
  const assembly = {
    sections: [
      { name: 'tdai:preamble', text: '' },
      { name: 'tdai:session-context', text: '' },
      { name: 'tdai:user-l3', text: '' },
      { name: 'tdai:knowledge-tools', text: '' },
    ],
    contexts: [], tools: [], variables: {},
  }
  const context = { session: { id: 's1' }, scope: {} }
  const out = await listeners['system-prompt/assemble'](assembly, context, async () => assembly)
  const sc = out.sections.find((s) => s.name === 'tdai:session-context')
  assert.ok(sc.text.includes('ROLE') && sc.text.includes('RULES'), 'session-only 上下文要注入身份块')
  assert.equal(
    contexts['tdai:state'].text({ session: { id: 's1' } }),
    contexts['tdai:state'].text({ agent: { session: { id: 's1' } } }),
    'tdai:state 在两种上下文形态下结果一致',
  )
}

// 3) 每个工具都显式声明 host: independent（0.3 起缺省只认本地 host）
{
  const defs = []
  const ctx = { tools: { register: (def) => { defs.push(def); return () => {} } } }
  registerTools(ctx, {})
  registerTaskTools(ctx, {})
  registerKnowledgeTools(ctx, {})
  assert.ok(defs.length >= 14, `应注册到全部工具，实际 ${defs.length}`)
  for (const def of defs) {
    assert.equal(def.host, 'independent', `${def.name} 应声明 host: independent`)
  }
}

// 4) 设置 schema 经 toJSON + 宿主重水合（dsh-settings 的用法）后语义不变
{
  const schema = buildSettingsSchema()
  const json = schema.toJSON()
  const rehydrated = new z(json)
  assert.equal(String(rehydrated), String(schema), '重水合后的 schema 文本必须一致')
  const text = String(rehydrated)
  for (const field of ['enabled', 'userKey', 'workspaceAgents', 'recallRoiEnabled']) {
    assert.ok(text.includes(field), `重水合后仍应保留字段 ${field}`)
  }
}

console.log('dsh 0.3 contract tests passed')
