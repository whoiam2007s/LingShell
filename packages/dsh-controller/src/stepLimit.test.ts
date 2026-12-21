import { describe, it, expect } from 'vitest'
import * as zlib from 'node:zlib'
import type { AgentEvent } from '@lingshell/shared'

// DshController 依赖的 jsonl 持久化要 zstd（Electron 的 Node 才有），没有就跳过
const hasZstd = typeof (zlib as Record<string, unknown>).zstdCompressSync === 'function'
const load = () => import('./DshController.js')

describe.skipIf(!hasZstd)('会话步数硬上限（3000 步）', () => {
  it('超过 3000 步才通知一次，并暴露当前步数/上限/摘要', async () => {
    const { DshController, SESSION_STEP_LIMIT } = await load()
    expect(SESSION_STEP_LIMIT).toBe(3000)
    const ctrl = new DshController({} as never)
    const events: AgentEvent[] = []
    ctrl.onEvent((e) => events.push(e))
    const live = { steps: SESSION_STEP_LIMIT, compactions: 0, lastSummary: '压缩摘要', suggested: false, turning: false } as never
    ;(ctrl as unknown as { sessions: Map<string, unknown> }).sessions.set('s1', live)
    ;(ctrl as unknown as { track(id: string, s: unknown, ev: unknown, live: boolean): void }).track('s1', live, { type: 'step/start' }, true)
    expect((live as { steps: number }).steps).toBe(SESSION_STEP_LIMIT + 1)
    expect(events.filter((e) => e.type === 'agent:stepLimit')).toEqual([
      { type: 'agent:stepLimit', sessionId: 's1', steps: SESSION_STEP_LIMIT + 1, limit: SESSION_STEP_LIMIT, summary: '压缩摘要' },
    ])
    expect(ctrl.stepLimitOf('s1')).toEqual({ steps: SESSION_STEP_LIMIT + 1, limit: SESSION_STEP_LIMIT, summary: '压缩摘要' })
    ;(ctrl as unknown as { track(id: string, s: unknown, ev: unknown, live: boolean): void }).track('s1', live, { type: 'step/start' }, true)
    expect(events.filter((e) => e.type === 'agent:stepLimit')).toHaveLength(1)

    const atLimit = { steps: SESSION_STEP_LIMIT - 1, compactions: 0, lastSummary: '', suggested: false, turning: false } as never
    ;(ctrl as unknown as { sessions: Map<string, unknown> }).sessions.set('s0', atLimit)
    ;(ctrl as unknown as { track(id: string, s: unknown, ev: unknown, live: boolean): void }).track('s0', atLimit, { type: 'step/start' }, true)
    expect((atLimit as { steps: number }).steps).toBe(SESSION_STEP_LIMIT)
    expect(ctrl.stepLimitOf('s0')).toBeUndefined()
    expect(events.filter((e) => e.type === 'agent:stepLimit')).toHaveLength(1)
  })

  it('超过 3000 步后拒绝继续发送，3000 步仍允许', async () => {
    const { DshController, SESSION_STEP_LIMIT } = await load()
    const ctrl = new DshController({} as never)
    const sent: unknown[] = []
    const live = {
      steps: SESSION_STEP_LIMIT + 1,
      lastUsed: 0,
      handle: {
        agent: {
          session: { surface: { nodes: [] } },
          followup: (m: unknown) => sent.push(m),
          steer: (m: unknown) => sent.push(m),
        },
      },
    }
    ;(ctrl as unknown as { sessions: Map<string, unknown> }).sessions.set('s1', live)
    expect(() => (ctrl as unknown as { drive(id: string, content: unknown[]): string }).drive('s1', [{ type: 'text', text: '继续' }])).toThrow('请拆分新对话')
    expect(sent).toHaveLength(0)

    live.steps = SESSION_STEP_LIMIT
    ;(ctrl as unknown as { drive(id: string, content: unknown[]): string }).drive('s1', [{ type: 'text', text: '继续' }])
    expect(sent).toHaveLength(1)
  })

  it('超过 3000 步后禁止原地重新生成（必须拆分新会话）', async () => {
    const { DshController, SESSION_STEP_LIMIT } = await load()
    const meta = { id: 's2', title: '旧会话', threadId: 's2', createdAt: '', lastActiveAt: '', dshId: 'd2' }
    const ctrl = new DshController({
      sessionStore: { list: () => [meta], upsert: () => {}, remove: () => {}, touch: () => {} },
    } as never)
    const live = { steps: SESSION_STEP_LIMIT + 1, turning: false, dshId: 'd2', lastUsed: 0, handle: { agent: {} } }
    ;(ctrl as unknown as { sessions: Map<string, unknown> }).sessions.set('s2', live)
    await expect(ctrl.forkSession('s2', 'm1', 'regenerate')).rejects.toThrow('请拆分新对话')
  })
})
