import { describe, expect, it } from 'vitest'
import type { AgentDef } from './agents.js'
import { agentCatalogText, useAgentToolDef } from './useAgent.js'

const def = (name: string, extra: Partial<AgentDef> = {}): AgentDef => ({
  id: name, name, description: `${name} 描述`, body: '', origin: 'user', file: '', enabled: true, external: false, ...extra,
})

describe('agentCatalogText', () => {
  it('只列启用且允许模型调用的角色，标出当前', () => {
    const text = agentCatalogText([def('dev', { builtin: true }), def('ops'), def('off', { enabled: false }), def('no', { modelInvocable: false })], 'ops')
    expect(text).toContain('可切换的角色')
    expect(text).toContain('开发 [dev]')
    expect(text).toContain('运维 [ops]')
    expect(text).not.toContain('[off]')
    expect(text).not.toContain('[no]')
    expect(text).toContain('← 当前')
  })

  it('没有可切换角色时整段为空', () => {
    expect(agentCatalogText([def('off', { enabled: false })])).toBe('')
  })
})

describe('use_agent 工具', () => {
  it('切到 ops；default 回到 dev；不允许自动调用的角色报错', async () => {
    const list = [def('dev', { builtin: true }), def('ops'), def('locked', { modelInvocable: false })]
    const calls: string[] = []
    const t = useAgentToolDef({
      sessionIdOf: (id) => id,
      listAgents: () => list,
      setAgent: async (_sid, id) => { calls.push(id); return { pending: false } },
    })
    const ok = JSON.parse(await t.execute({ agent: 'ops', reason: '运维任务' }, { agent: { id: 's' } }) as string) as { agent: string }
    expect(ok.agent).toBe('ops')
    await t.execute({ agent: 'default' }, { agent: { id: 's' } })
    expect(calls).toEqual(['ops', 'dev'])
    const bad = JSON.parse(await t.execute({ agent: 'locked' }, { agent: { id: 's' } }) as string) as { error: string }
    expect(bad.error).toContain('不允许')
  })
})
