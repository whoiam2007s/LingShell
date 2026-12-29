// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import type { ExternalTimelineItem } from '@lingshell/shared'

if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

const { ExternalTimeline } = await import('./ExternalTimeline.js')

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
})
