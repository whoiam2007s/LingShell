// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import type { ExternalRunEvent } from '@lingshell/shared'
import { applyRunEventToView } from './runStore.js'

const fold = (events: ExternalRunEvent[]): ReturnType<typeof applyRunEventToView> => {
  let view: ReturnType<typeof applyRunEventToView> | undefined
  for (const ev of events) view = applyRunEventToView(view, ev)
  return view as ReturnType<typeof applyRunEventToView>
}

describe('applyRunEventToView', () => {
  it('新对话运行：草稿目标、增量合并、完成后绑定新会话 id', () => {
    const view = fold([
      { type: 'started', runId: 'r1', platform: 'claude', draftId: 'd1', cwd: '/repo', at: 100 },
      { type: 'status', runId: 'r1', status: 'running', at: 101 },
      { type: 'delta', runId: 'r1', itemId: 'a', kind: 'assistant', text: '你', at: 102 },
      { type: 'delta', runId: 'r1', itemId: 'a', kind: 'assistant', text: '好', at: 103 },
      { type: 'item', runId: 'r1', item: { id: 't1', kind: 'tool_call', name: 'Bash', input: { command: 'ls' } }, at: 104 },
      { type: 'completed', runId: 'r1', sessionId: 'sess_new', exitCode: 0, at: 105 },
    ])
    expect(view.status).toBe('completed')
    expect(view.targetKey).toBe('d:d1')
    expect(view.sessionId).toBe('sess_new')
    expect(view.draftId).toBe('d1')
    expect(view.items.find((i) => i.id === 'a')).toMatchObject({ kind: 'assistant', text: '你好' })
    expect(view.items.find((i) => i.id === 't1')?.kind).toBe('tool_call')
    expect(view.endedAt).toBe(105)
  })

  it('交互等待与回答后继续；完成时保留交互结果', () => {
    const base: ExternalRunEvent[] = [
      { type: 'started', runId: 'r2', platform: 'codex', sessionId: 's1', cwd: '/repo', at: 10 },
      { type: 'status', runId: 'r2', status: 'waiting_interaction', at: 11 },
      {
        type: 'interaction', runId: 'r2', at: 12,
        interaction: { id: 'p1', kind: 'permission', title: '允许？', tool: 'bash', risk: 'high', createdAt: 12 },
      },
    ]
    const waiting = fold(base)
    expect(waiting.status).toBe('waiting_interaction')
    expect(waiting.interactions[0]).toMatchObject({ id: 'p1', kind: 'permission', risk: 'high' })
    expect(waiting.interactions[0].resolved).toBeUndefined()

    const resolved = fold([
      ...base,
      { type: 'interactionResolved', runId: 'r2', interactionId: 'p1', decision: 'allow', at: 13 },
      { type: 'status', runId: 'r2', status: 'running', at: 14 },
      { type: 'completed', runId: 'r2', at: 15 },
    ])
    expect(resolved.status).toBe('completed')
    expect(resolved.interactions[0]).toMatchObject({ resolved: true, resolvedDecision: 'allow' })
  })

  it('失败把未处理交互标记为过期；停止默认拒绝未处理交互', () => {
    const asked: ExternalRunEvent[] = [
      { type: 'started', runId: 'r3', platform: 'claude', sessionId: 's1', cwd: '/repo', at: 1 },
      { type: 'interaction', runId: 'r3', at: 2, interaction: { id: 'q1', kind: 'question', title: '选哪个？', createdAt: 2 } },
    ]
    const failed = fold([...asked, { type: 'failed', runId: 'r3', error: 'boom', at: 3 }])
    expect(failed.status).toBe('failed')
    expect(failed.error).toBe('boom')
    expect(failed.interactions[0]).toMatchObject({ resolved: true, expired: true })

    const cancelled = fold([...asked, { type: 'cancelled', runId: 'r3', at: 4 }])
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.interactions[0]).toMatchObject({ resolved: true, resolvedDecision: 'deny' })
  })

  it('已解决的交互不会被后到的重复请求覆盖', () => {
    const view = fold([
      { type: 'started', runId: 'r4', platform: 'claude', draftId: 'd4', cwd: '/repo', at: 1 },
      { type: 'interaction', runId: 'r4', at: 2, interaction: { id: 'p1', kind: 'permission', title: 'A', createdAt: 2 } },
      { type: 'interactionResolved', runId: 'r4', interactionId: 'p1', decision: 'deny', at: 3 },
      { type: 'interaction', runId: 'r4', at: 4, interaction: { id: 'p1', kind: 'permission', title: 'A2', createdAt: 4 } },
    ])
    expect(view.interactions).toHaveLength(1)
    expect(view.interactions[0]).toMatchObject({ resolved: true, resolvedDecision: 'deny', title: 'A2' })
  })
})

