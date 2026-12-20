// @vitest-environment jsdom
// 项目概览的最近进展：点击行内展开详情，同一时间只挂载一个详情（不是全部渲染后 display:none 隐藏）。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, fireEvent, waitFor } from '@testing-library/react'
import type { ProjectProgress, ProjectView, SessionMeta } from '@lingshell/shared'

const { progress } = vi.hoisted(() => ({ progress: vi.fn() }))
vi.mock('../../client/index.js', () => ({
  client: { project: { progress }, fs: { openLocal: vi.fn() } },
}))

import { ProjectOverview } from './ProjectView.js'

const project: ProjectView = {
  id: 'prj_1', name: '测试项目', rootDir: 'D:\\demo', extraDirs: [], sessionCount: 0, memoryCount: 0,
  createdAt: '2026-12-20T10:00:00.000Z', lastActiveAt: '2026-12-20T10:00:00.000Z',
}
const sessions: SessionMeta[] = [
  { id: 'sess_1', title: '当前标题', workDir: 'D:\\demo', projectId: 'prj_1', createdAt: '', lastActiveAt: '' } as SessionMeta,
]
const entry = (over: Partial<ProjectProgress>): ProjectProgress => ({
  at: '2026-12-20T10:00:00.000Z', sessionId: 'sess_1', summary: '', file: 'sess_1.md', ...over,
})

describe('ProjectOverview 最近进展', () => {
  beforeEach(() => {
    progress.mockReset()
    progress.mockResolvedValue([
      entry({ summary: '第一条答复', prompt: '第一条问题', file: 'a.md' }),
      entry({ summary: '第二条答复', prompt: '第二条问题', file: 'b.md' }),
    ])
  })

  it('点击行展开详情，打开另一条时只保留一个详情，再点收起', async () => {
    const { container } = render(
      <ProjectOverview project={project} sessions={sessions} onClose={() => {}} onSelectSession={() => {}} onNewSession={() => {}} />,
    )
    await waitFor(() => expect(container.querySelectorAll('button[aria-expanded]')).toHaveLength(2))
    const rows = () => Array.from(container.querySelectorAll<HTMLButtonElement>('button[aria-expanded]'))
    // 行本身不带长内容 tooltip
    expect(rows().every((b) => !b.getAttribute('title'))).toBe(true)
    expect(container.querySelector('[data-progress-drawer]')).toBeNull()

    fireEvent.click(rows()[0])
    let drawer = container.querySelector('[data-progress-drawer]') as HTMLElement
    expect(drawer).not.toBeNull()
    expect(drawer.textContent).toContain('第一条问题')
    expect(drawer.textContent).toContain('第一条答复')
    expect(drawer.textContent).not.toContain('第二条问题')

    fireEvent.click(rows()[1])
    expect(container.querySelectorAll('[data-progress-drawer]')).toHaveLength(1)
    drawer = container.querySelector('[data-progress-drawer]') as HTMLElement
    expect(drawer.textContent).toContain('第二条问题')
    expect(drawer.textContent).not.toContain('第一条问题')

    fireEvent.click(rows()[1])
    expect(container.querySelector('[data-progress-drawer]')).toBeNull()
  })

  it('会话改名后进展行展示最新会话名', async () => {
    const { container } = render(
      <ProjectOverview project={project} sessions={sessions} onClose={() => {}} onSelectSession={() => {}} onNewSession={() => {}} />,
    )
    await waitFor(() => expect(container.querySelectorAll('button[aria-expanded]')).toHaveLength(2))
    expect(container.textContent).toContain('当前标题')
  })
})
