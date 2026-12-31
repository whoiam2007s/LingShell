// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { type ExternalTimelineItem } from '@lingshell/shared'

if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

const { ExternalTimeline } = await import('./ExternalTimeline.js')
const { deriveExternalSubagents } = await import('./externalSubagents.js')
const { SubagentBadgeView } = await import('../chat/index.js')

describe('ExternalTimeline 原生时间线', () => {
  it('工具结果按 callId 配对并使用工具名，不把内部调用 ID 当标题', () => {
    const items: ExternalTimelineItem[] = [
      { id: 'u1', kind: 'user', text: '帮我看看磁盘占用' },
      {
        id: 'toolu_1',
        kind: 'tool_call',
        name: 'Bash',
        callId: 'toolu_1',
        input: { command: 'du -sh *' },
        status: 'completed',
      },
      { id: 'toolu_1:out', kind: 'tool_result', name: 'toolu_1', callId: 'toolu_1', output: '12M dist' },
      { id: 'a1', kind: 'assistant', text: '磁盘主要占用在 dist 目录，共 12M。' },
    ]
    const { container } = render(<ExternalTimeline items={items} cwd="/fixture/proj" />)
    const toolRows = container.querySelectorAll('[data-timeline-kind="tool_call"]')
    expect(toolRows).toHaveLength(1)
    expect(container.querySelectorAll('[data-timeline-kind="tool_result"]')).toHaveLength(0)
    const toolText = toolRows[0].textContent ?? ''
    expect(toolText).toContain('Bash')
    expect(toolText).not.toContain('toolu_1')
    expect(container.querySelector('[data-timeline-kind="user"]')).not.toBeNull()
    expect(container.querySelector('[data-timeline-kind="assistant"]')?.textContent).toContain('磁盘主要占用在 dist 目录')
    expect(container.querySelectorAll('[data-ai-turn]').length).toBeGreaterThan(0)
    fireEvent.click(toolRows[0].querySelector('button')!)
    expect(toolRows[0].textContent).toContain('12M dist')
  })

  it('子代理内部过程不在时间线内联展开，汇总到右上角子代理视图', () => {
    const items: ExternalTimelineItem[] = [
      { id: 'u1', kind: 'user', text: '帮我并行检查两个目录' },
      {
        id: 'toolu_sub',
        kind: 'tool_call',
        name: 'spawn_subagent',
        callId: 'toolu_sub',
        input: { title: '检查 dist 目录', task: '统计 dist 目录大小' },
        status: 'completed',
      },
      {
        id: 'toolu_sub:result',
        kind: 'tool_result',
        name: 'spawn_subagent',
        callId: 'toolu_sub',
        output: JSON.stringify({ subagentId: 'a1', status: 'done', summary: 'dist 共 12M', elapsedMs: 1200 }),
      },
      { id: 'sub:1', kind: 'assistant', text: '子代理正在统计目录', parentId: 'toolu_sub' },
      {
        id: 'sub:2',
        kind: 'tool_call',
        name: 'Bash',
        callId: 'sub_call_1',
        input: { command: 'du -sh dist' },
        status: 'completed',
        parentId: 'toolu_sub',
      },
      { id: 'sub:3', kind: 'tool_result', name: 'Bash', callId: 'sub_call_1', output: '12M dist', parentId: 'toolu_sub' },
      { id: 'a1', kind: 'assistant', text: '检查完成' },
    ]
    const { container } = render(<ExternalTimeline items={items} cwd="/fixture/proj" />)
    expect(container.querySelector('[data-subagent-children]')).toBeNull()
    expect(container.textContent).not.toContain('子代理正在统计目录')
    const subs = deriveExternalSubagents(items)
    expect(subs).toHaveLength(1)
    expect(subs[0]).toMatchObject({
      subagentId: 'toolu_sub',
      title: '检查 dist 目录',
      status: 'done',
      summary: 'dist 共 12M',
      elapsedMs: 1200,
    })
    expect(subs[0].steps?.map((s) => s.label)).toEqual(['子代理正在统计目录', 'Bash du -sh dist'])
  })

  it('子代理生命周期事件汇总到右上角徽标下拉，不在时间线内联显示', () => {
    const items: ExternalTimelineItem[] = [
      { id: 's1', kind: 'subagent', name: 'agent-a1', text: 'started · gpt-5 · high', status: 'in_progress' },
      { id: 's2', kind: 'subagent', name: 'agent-a1', text: 'completed · gpt-5 · high', status: 'completed' },
    ]
    const { container } = render(<ExternalTimeline items={items} cwd="/fixture/proj" />)
    expect(container.querySelectorAll('[data-timeline-kind="subagent"]')).toHaveLength(0)
    const subs = deriveExternalSubagents(items)
    expect(subs).toHaveLength(1)
    expect(subs[0]).toMatchObject({ subagentId: 'agent-a1', status: 'done' })
    expect(subs[0].steps).toHaveLength(2)
    const badge = render(<SubagentBadgeView list={subs} />)
    expect(badge.container.querySelector('[data-badge-subagent]')).not.toBeNull()
    fireEvent.click(badge.container.querySelector('button[aria-expanded]')!)
    expect(badge.container.textContent).toContain('agent-a1')
  })

  it('挂在 spawn_subagent 调用下的 Codex 生命周期事件不重复生成子代理卡片', () => {
    const items: ExternalTimelineItem[] = [
      {
        id: 'call_spawn', kind: 'tool_call', name: 'spawn_subagent', callId: 'call_spawn',
        input: { title: 'toolchain', task: '检查日志' }, status: 'completed',
      },
      {
        id: 'sub:1', kind: 'subagent', name: 'toolchain', text: '运行中 · gpt-5',
        status: 'in_progress', parentId: 'call_spawn',
      },
      {
        id: 'sub:2', kind: 'subagent', name: 'toolchain', text: '已完成 · gpt-5',
        status: 'completed', parentId: 'call_spawn',
      },
      {
        id: 'call_msg', kind: 'tool_call', name: 'send_message', callId: 'call_msg',
        input: { target: '/root/toolchain', message: '继续查' }, status: 'completed',
      },
    ]
    const subs = deriveExternalSubagents(items)
    expect(subs).toHaveLength(1)
    expect(subs[0]).toMatchObject({
      subagentId: 'call_spawn', title: 'toolchain', task: '检查日志', status: 'done',
    })
    expect(subs[0].steps ?? []).toHaveLength(0)

    const failedItems: ExternalTimelineItem[] = [
      items[0],
      {
        id: 'sub:fail', kind: 'subagent', name: 'toolchain', text: '已中断',
        status: 'failed', parentId: 'call_spawn',
      },
    ]
    expect(deriveExternalSubagents(failedItems)[0]?.status).toBe('failed')

    const withReportItems: ExternalTimelineItem[] = [
      ...items,
      {
        id: 'report:1', kind: 'assistant', text: '日志检查完毕', parentId: 'call_spawn',
      },
    ]
    const withReport = deriveExternalSubagents(withReportItems)[0]
    expect(withReport?.summary).toBe('日志检查完毕')
    expect(withReport?.steps?.map((s) => s.label)).toEqual(['日志检查完毕'])

    const runningOnly = deriveExternalSubagents([items[0], items[1]])[0]
    expect(runningOnly?.status).toBe('running')
  })

  it('Codex 生命周期条目 callId 与 parentId 相同时不会递归崩溃', () => {
    const items: ExternalTimelineItem[] = [
      {
        id: 'call_spawn', kind: 'tool_call', name: 'spawn_subagent', callId: 'call_spawn',
        input: { title: 'toolchain', task: '检查日志' }, status: 'completed',
      },
      {
        id: 'codex:call_spawn', kind: 'subagent', name: 'toolchain', text: '运行中',
        status: 'in_progress', callId: 'call_spawn', parentId: 'call_spawn',
      },
      {
        id: 'codex:sub:done', kind: 'subagent', name: 'toolchain', text: '已完成',
        status: 'completed', callId: 'sub:done', parentId: 'call_spawn',
      },
      { id: 'report:1', kind: 'assistant', text: '日志检查完毕', callId: 'call_spawn', parentId: 'call_spawn' },
    ]
    const { container } = render(<ExternalTimeline items={items} cwd="/fixture/proj" />)
    expect(container.querySelectorAll('[data-timeline-kind="tool_call"]')).toHaveLength(1)
    expect(container.textContent).toContain('spawn_subagent')
    expect(container.textContent).not.toContain('日志检查完毕')
    const subs = deriveExternalSubagents(items)
    expect(subs).toHaveLength(1)
    expect(subs[0]).toMatchObject({ subagentId: 'call_spawn', status: 'done', summary: '日志检查完毕' })
  })

  it('后台子代理 task-notification 不显示为用户气泡，异步启动时徽标保持运行中', () => {
    const runningOutput = JSON.stringify({ subagentId: 'agent_async', status: 'running', summary: '正在后台运行', elapsedMs: 0 })
    const items: ExternalTimelineItem[] = [
      { id: 'u1', kind: 'user', text: '查天气' },
      {
        id: 'call_async', kind: 'tool_call', name: 'spawn_subagent', callId: 'call_async',
        input: { title: '查询合肥今日天气', task: '查天气' }, status: 'in_progress', output: runningOutput,
      },
      { id: 'res_async', kind: 'tool_result', name: 'spawn_subagent', callId: 'call_async', output: runningOutput, status: 'in_progress' },
      { id: 'n1', kind: 'user', text: '<task-notification>\n<task-id>agent_async</task-id>\n</task-notification>' },
    ]
    const { container } = render(<ExternalTimeline items={items} cwd="/fixture/proj" live />)
    expect(container.textContent).not.toContain('<task-notification>')
    expect(container.querySelectorAll('[data-timeline-kind="user"]')).toHaveLength(1)
    const subs = deriveExternalSubagents(items, { live: true })
    expect(subs).toHaveLength(1)
    expect(subs[0]).toMatchObject({ subagentId: 'call_async', status: 'running', summary: '正在后台运行' })
    expect(subs[0].elapsedMs).toBeUndefined()
  })
})
