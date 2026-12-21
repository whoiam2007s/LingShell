// @vitest-environment jsdom
// 项目面板：「已归档」「未归类」两个分组默认收起，点击展开 / 收起并写入 localStorage 记住；搜索只按项目名称 / 对话名称过滤。
import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import type { ProjectView, SessionMeta } from '@lingshell/shared'

import { ProjectList } from './ProjectList.js'
import { tr } from '@lingshell/shared'

const proj = (id: string, name: string, over: Partial<ProjectView> = {}): ProjectView => ({
  id, name, rootDir: 'D:\\demo', extraDirs: [], sessionCount: 0, memoryCount: 0,
  createdAt: '2026-12-20T10:00:00.000Z', lastActiveAt: '2026-12-20T10:00:00.000Z', ...over,
})
const projects = [
  proj('prj_1', '演示项目'),
  proj('prj_2', '旧项目归档', { archived: true }),
]
const sessions = [
  { id: 'sess_1', title: '项目里的会话', workDir: 'D:\\demo', projectId: 'prj_1', createdAt: '', lastActiveAt: '' },
  { id: 'sess_2', title: '未归类会话', workDir: 'D:\\demo', createdAt: '', lastActiveAt: '' },
  { id: 'sess_3', title: '归档项目会话', workDir: 'D:\\demo', projectId: 'prj_2', createdAt: '', lastActiveAt: '' },
] as SessionMeta[]
const noop = () => {}
const setup = () => render(
  <ProjectList
    projects={projects} sessions={sessions} activeId="" activeProjectId=""
    onSelect={noop} onSelectProject={noop} onNewSession={noop} onNewUngrouped={noop} onNewProject={noop}
    onEdit={noop} onUpdate={noop} onDelete={noop} onMoveSession={noop} onDropSession={noop}
    onRename={noop} onDeleteSession={noop}
  />,
)

describe('项目面板：已归档 / 未归类分组折叠', () => {
  beforeEach(() => {
    cleanup()
    localStorage.clear()
  })

  it('默认收起：看不到归档项目和未归类会话，普通项目的会话正常显示', () => {
    setup()
    expect(screen.getByText('项目里的会话')).toBeTruthy()
    expect(screen.queryByText('旧项目归档')).toBeNull()
    expect(screen.queryByText('归档项目会话')).toBeNull()
    expect(screen.queryByText('未归类会话')).toBeNull()
    expect(screen.getByText(tr('已归档'))).toBeTruthy()
    expect(screen.getByText(tr('未归类'))).toBeTruthy()
  })

  it('点分组标题展开；再点收起，状态写进 localStorage', () => {
    setup()
    fireEvent.click(screen.getByText(tr('已归档')))
    expect(screen.getByText('旧项目归档')).toBeTruthy()
    fireEvent.click(screen.getByText(tr('未归类')))
    expect(screen.getByText('未归类会话')).toBeTruthy()
    const saved = JSON.parse(localStorage.getItem('projects.collapsed') ?? '{}') as Record<string, boolean>
    expect(saved['@archived']).toBe(false)
    expect(saved['@ungrouped']).toBe(false)
    fireEvent.click(screen.getByText(tr('已归档')))
    expect(screen.queryByText('旧项目归档')).toBeNull()
  })

  it('记住展开状态：重新渲染后仍是展开的', () => {
    const first = setup()
    fireEvent.click(screen.getByText(tr('未归类')))
    expect(screen.getByText('未归类会话')).toBeTruthy()
    first.unmount()
    setup()
    expect(screen.getByText('未归类会话')).toBeTruthy()
    expect(screen.queryByText('旧项目归档')).toBeNull()
  })
})

describe('项目面板：搜索只按项目名称 / 对话名称', () => {
  beforeEach(() => {
    cleanup()
    localStorage.clear()
  })
  const search = (v: string) => fireEvent.change(screen.getByPlaceholderText(tr('搜索项目名称、对话名称')), { target: { value: v } })
  const text = () => document.body.textContent ?? ''

  it('搜项目名：显示匹配的项目并展开其会话', () => {
    setup()
    search('演示')
    expect(text()).toContain('演示项目')
    expect(text()).toContain('项目里的会话')
    expect(text()).not.toContain('未归类会话')
  })

  it('搜对话名：只列出名称匹配的会话（不显示项目）', () => {
    setup()
    search('未归类')
    expect(text()).toContain('未归类会话')
    expect(text()).not.toContain('演示项目')
    expect(text()).not.toContain('项目里的会话')
  })

  it('也搜得到已归档项目；搜不到时给空态', () => {
    setup()
    search('归档')
    expect(text()).toContain('旧项目归档')
    expect(text()).toContain('归档项目会话')
    search('zzz')
    expect(text()).toContain(tr('没有匹配的项目或对话'))
  })
})
