/* eslint-disable @typescript-eslint/no-explicit-any */
// 模型自主切换角色：系统提示里给一份「可切换的角色」清单（只名称 + 描述），
// 模型需要时调 use_agent 切过去；不弹确认，切完在输入区底栏同步显示。
// 切换只影响当前会话绑定的 Agent（正文进系统提示），不动其它会话。
import { tr } from '@lingshell/shared'
import type { AgentDef } from './agents.js'

/** 清单最多列多少条（太多了模型会乱选） */
export const AGENT_CATALOG_MAX = 20

const optStr = (description: string) => ({ type: 'string' as const, description })

/** 内置角色的中文显示名 */
export const agentDisplayName = (name: string): string => (name === 'dev' ? '开发' : name === 'ops' ? '运维' : name)   // i18n-ignore 发给模型的角色名

/**
 * 「可切换的角色」系统提示段：只列启用且允许模型自动调用的角色。
 * currentId 为空按内置默认角色（dev）处理。一个都没有时返回空串（dsh 会丢掉空段）。
 */
export function agentCatalogText(agents: AgentDef[], currentId?: string): string {
  const current = currentId || 'dev'
  const list = agents
    .filter((a) => !a.error && a.enabled && a.modelInvocable !== false)
    .sort((a, b) => Number(b.name === 'dev') - Number(a.name === 'dev') || a.name.localeCompare(b.name))
    .slice(0, AGENT_CATALOG_MAX)
  if (!list.length) return ''
  const lines = list.map((a) => {
    const tag = a.builtin ? tr('内置') : a.origin === 'user' ? tr('我的') : tr('项目内')
    const mark = a.id === current ? `  ← ${tr('当前')}` : ''
    return `- ${agentDisplayName(a.name)} [${a.id}]（${tag}）：${a.description}${mark}`   // i18n-ignore 发给模型的角色清单
  })
  return `## ${tr('可切换的角色')}\n\n${tr('任务明显属于某个角色职责时，用 use_agent 切换；简单问题自己答，不要切。')}\n\n${lines.join('\n')}`   // i18n-ignore 系统提示段
}

export interface UseAgentDeps {
  sessionIdOf?(agentId: string): string
  /** 当前会话可见的角色（全局 + 本项目） */
  listAgents(sessionId: string): Promise<AgentDef[]> | AgentDef[]
  setAgent(sessionId: string, agentId: string): Promise<{ pending: boolean }>
}

/** use_agent 工具：把当前会话切换到指定角色 */
export function useAgentToolDef(deps: UseAgentDeps) {
  return {
    name: 'use_agent',
    description: '切换当前会话的 Agent（角色）。任务明显属于某个角色职责时才切，简单问题自己答；切换不需要用户确认，但必须给 reason。'   // i18n-ignore 模型提示词 / 工具说明
      + '一次任务切一次；回到通用任务时用 agent="default" 切回内置默认角色（开发）。切换只影响当前会话。',   // i18n-ignore 模型提示词 / 工具说明
    parameters: {
      agent: { type: 'string' as const, required: true as const, description: "角色 id（见系统提示「可切换的角色」）；'default' = 内置默认角色（开发）" },   // i18n-ignore 模型提示词
      reason: optStr('一句话说明为什么切，展示给用户，可点撤销'),   // i18n-ignore 模型提示词
    },
    output: { schema: { type: 'string' as const }, render: (_a: unknown, v: string) => [{ type: 'text' as const, text: v }] },
    async execute(args: any, exec: any) {
      const sessionId = deps.sessionIdOf?.(String(exec?.agent?.id ?? '')) ?? String(exec?.agent?.id ?? '')
      const want = String(args?.agent ?? '').trim()
      const id = want === 'default' || want === '' ? 'dev' : want
      const all = await deps.listAgents(sessionId)
      const def = all.find((a) => !a.error && (a.id === id || a.name === id))
      const available = all.filter((a) => !a.error && a.enabled && a.modelInvocable !== false).map((a) => a.id)
      if (!def) return JSON.stringify({ error: tr('找不到角色：{id}', { id }), available })
      if (!def.enabled) return JSON.stringify({ error: tr('这个角色没有启用：{id}', { id }), available })
      if (def.modelInvocable === false) return JSON.stringify({ error: tr('这个角色不允许模型自动调用：{id}', { id }), available })
      const r = await deps.setAgent(sessionId, def.id)
      return JSON.stringify({ agent: def.id, name: agentDisplayName(def.name), pending: r.pending })
    },
  }
}
