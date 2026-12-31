// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, fireEvent, waitFor } from '@testing-library/react'
import type { ExternalSessionSummary } from '@lingshell/shared'

const listSessions = vi.fn()
const renameSession = vi.fn()
const setArchived = vi.fn()
const deleteSessions = vi.fn()
const { listeners } = vi.hoisted(() => ({ listeners: [] as Array<(ev: { type: string; platform?: string; event?: unknown }) => void> }))
vi.mock('../../client/index.js', () => ({
  client: {
    external: {
      listSessions: (...args: unknown[]) => listSessions(...args),
      refresh: (...args: unknown[]) => listSessions(...args),
      renameSession: (...args: unknown[]) => renameSession(...args),
      setArchived: (...args: unknown[]) => setArchived(...args),
      deleteSessions: (...args: unknown[]) => deleteSessions(...args),
    },
    fs: { openLocal: vi.fn() },
    on: (fn: (ev: { type: string; platform?: string; event?: unknown }) => void) => {
      listeners.push(fn)
      return () => {
        const i = listeners.indexOf(fn)
        if (i >= 0) listeners.splice(i, 1)
      }
    },
  },
}))
vi.mock('../chat/index.js', () => ({
  errMsg: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}))
vi.mock('../help/index.js', () => ({
  Highlight: ({ text }: { text: string }) => <span>{text}</span>,
}))
vi.mock('../sessions/index.js', () => ({
  RunStateDot: ({ state }: { state?: string }) => state ? <span data-session-state={state} /> : null,
}))

const { ExternalSessionList } = await import('./ExternalSessionList.js')
const { applyExternalRunEvent } = await import('./runStore.js')

const session = (id: string, title: string, cwd: string, extra: Partial<ExternalSessionSummary> = {}): ExternalSessionSummary => ({
  platform: 'claude',
  id,
  title,
  cwd,
  sourcePath: `/sessions/${id}.jsonl`,
  updatedAt: Date.now(),
  resumable: true,
  ...extra,
})

describe('ExternalSessionList', () => {
  beforeEach(() => {
    localStorage.clear()
    listeners.length = 0
    listSessions.mockReset()
    renameSession.mockReset()
    setArchived.mockReset()
    deleteSessions.mockReset()
  })

  it('后台会话变更刷新时保留当前列表，不闪回加载态', async () => {
    listSessions.mockResolvedValueOnce([session('a1', 'Alpha 对话', '/work/alpha')])
    const { container } = render(
      <ExternalSessionList platform="claude" activeId={null} onOpenSession={() => {}} onNewChat={() => {}} onOpenSettings={() => {}} />,
    )
    await waitFor(() => expect(container.querySelector('[data-external-session="a1"]')).not.toBeNull())
    expect(listSessions).toHaveBeenCalledTimes(1)

    let resolveNext: ((list: ExternalSessionSummary[]) => void) | undefined
    listSessions.mockImplementationOnce(() => new Promise<ExternalSessionSummary[]>((res) => { resolveNext = res }))
    for (const fn of [...listeners]) fn({ type: 'external:sessionsChanged', platform: 'claude' })
    await waitFor(() => expect(listSessions).toHaveBeenCalledTimes(2), { timeout: 1500 })
    expect(container.querySelector('[data-external-session="a1"]')).not.toBeNull()
    expect(container.textContent).not.toContain('加载中')
    resolveNext?.([session('a2', 'Alpha 新对话', '/work/alpha')])
    await waitFor(() => expect(container.querySelector('[data-external-session="a2"]')).not.toBeNull())
    expect(container.querySelector('[data-external-session="a1"]')).toBeNull()
  })

  it('进行中的外部会话在左下角列表显示对应状态点', async () => {
    listSessions.mockResolvedValue([session('run-a1', '运行中的对话', '/work/alpha')])
    const { container } = render(
      <ExternalSessionList platform="claude" activeId={null} onOpenSession={() => {}} onNewChat={() => {}} onOpenSettings={() => {}} />,
    )
    await waitFor(() => expect(container.querySelector('[data-external-session="run-a1"]')).not.toBeNull())
    act(() => applyExternalRunEvent({
      type: 'started', runId: 'run_1', platform: 'claude', sessionId: 'run-a1', at: Date.now(),
    }))
    expect(container.querySelector('[data-external-session="run-a1"] [data-session-state="running"]')).not.toBeNull()
    act(() => applyExternalRunEvent({ type: 'status', runId: 'run_1', status: 'waiting_interaction', at: Date.now() }))
    expect(container.querySelector('[data-external-session="run-a1"] [data-session-state="awaiting"]')).not.toBeNull()
    act(() => applyExternalRunEvent({ type: 'failed', runId: 'run_1', error: 'boom', at: Date.now() }))
    expect(container.querySelector('[data-external-session="run-a1"] [data-session-state="failed"]')).not.toBeNull()
    act(() => applyExternalRunEvent({
      type: 'started', runId: 'run_2', platform: 'claude', sessionId: 'run-a1', at: Date.now() + 1,
    }))
    expect(container.querySelector('[data-external-session="run-a1"] [data-session-state="running"]')).not.toBeNull()
    act(() => applyExternalRunEvent({ type: 'completed', runId: 'run_2', sessionId: 'run-a1', at: Date.now() + 2 }))
    expect(container.querySelector('[data-external-session="run-a1"] [data-session-state]')).toBeNull()
  })

  it('按工作目录分组，支持折叠、搜索和已归档会话分组', async () => {
    listSessions.mockResolvedValue([
      session('a1', 'Alpha 对话', '/work/alpha', { updatedAt: Date.now() }),
      session('a2', 'Alpha 第二段', '/work/alpha', { updatedAt: Date.now() - 1000 }),
      session('b1', 'Beta 对话', '/work/beta', { updatedAt: Date.now() - 2000 }),
      session('z1', '旧会话', '/work/alpha', { updatedAt: Date.now() - 3000, archived: true }),
    ])
    const { container } = render(
      <ExternalSessionList platform="claude" activeId={null} onOpenSession={() => {}} onNewChat={() => {}} onOpenSettings={() => {}} />,
    )
    await waitFor(() => expect(container.textContent).toContain('Alpha 对话'))
    expect(container.querySelector('button[title="/work/alpha"]')).not.toBeNull()
    expect(container.querySelector('button[title="/work/beta"]')).not.toBeNull()
    expect(container.textContent).not.toContain('旧会话')

    fireEvent.click(container.querySelector('button[title="/work/alpha"]')!)
    await waitFor(() => expect(container.querySelector('[data-external-session="a1"]')).toBeNull())
    expect(container.querySelector('[data-external-session="b1"]')).not.toBeNull()
    fireEvent.click(container.querySelector('button[title="/work/alpha"]')!)
    await waitFor(() => expect(container.querySelector('[data-external-session="a1"]')).not.toBeNull())

    const archivedGroup = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('已归档会话'))!
    fireEvent.click(archivedGroup)
    await waitFor(() => expect(container.textContent).toContain('旧会话'))

    fireEvent.change(container.querySelector('[data-external-session-search]')!, { target: { value: 'Beta' } })
    await waitFor(() => expect(container.textContent).toContain('Beta 对话'))
    expect(container.textContent).not.toContain('Alpha 对话')
    expect(container.textContent).not.toContain('旧会话')
  })

  it('同一工作目录的路径大小写 / 分隔符 / 末尾斜杠差异合并为一个项目组', async () => {
    const now = Date.now()
    listSessions.mockResolvedValue([
      session('w1', 'Win 一', 'C:\\Repo\\App', { updatedAt: now }),
      session('w2', 'Win 二', 'c:/repo/app/', { updatedAt: now - 1000 }),
      session('w3', 'Other 一', 'D:\\Other\\App', { updatedAt: now - 2000 }),
    ])
    const { container } = render(
      <ExternalSessionList platform="codex" activeId={null} onOpenSession={() => {}} onNewChat={() => {}} onOpenSettings={() => {}} />,
    )
    await waitFor(() => expect(container.querySelector('[data-external-session="w1"]')).not.toBeNull())
    const groups = [...container.querySelectorAll('[data-external-group]')]
    expect(groups).toHaveLength(2)
    const merged = groups.find((g) => g.querySelector('[data-external-session="w1"]'))
    expect(merged?.querySelectorAll('[data-external-session]')).toHaveLength(2)
    expect(merged?.textContent).toContain('Win 一')
    expect(merged?.textContent).toContain('Win 二')
    // 不同绝对路径但同名的目录展示完整路径，避免看着像重复项目
    expect(container.textContent).toContain('C:\\Repo\\App')
    expect(container.textContent).toContain('D:\\Other\\App')
  })

  it('支持行内重命名会话', async () => {
    listSessions.mockResolvedValue([
      session('a1', 'Alpha 对话', '/work/alpha'),
    ])
    renameSession.mockResolvedValue(undefined)
    const { container } = render(
      <ExternalSessionList platform="claude" activeId={null} onOpenSession={() => {}} onNewChat={() => {}} onOpenSettings={() => {}} />,
    )
    await waitFor(() => expect(container.querySelector('[data-external-session-menu="a1"]')).not.toBeNull())
    fireEvent.click(container.querySelector('[data-external-session-menu="a1"]')!)
    const menu = await waitFor(() => {
      const el = document.querySelector('[data-external-session-menu-pop]')
      expect(el).not.toBeNull()
      return el!
    })
    const renameBtn = [...menu.querySelectorAll('button')].find((b) => b.textContent?.includes('重命名'))!
    fireEvent.click(renameBtn)
    const input = await waitFor(() => {
      const el = container.querySelector('[data-external-session="a1"] input') as HTMLInputElement | null
      expect(el).not.toBeNull()
      return el!
    })
    fireEvent.change(input, { target: { value: '改好的标题' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(renameSession).toHaveBeenCalledWith('claude', 'a1', '改好的标题'))
    await waitFor(() => expect(container.textContent).toContain('改好的标题'))
  })

  it('单条菜单可归档；删除需二次确认并移除列表项', async () => {
    listSessions.mockResolvedValue([
      session('a1', 'Alpha 对话', '/work/alpha'),
    ])
    setArchived.mockResolvedValue(undefined)
    deleteSessions.mockResolvedValue(undefined)
    const { container } = render(
      <ExternalSessionList platform="claude" activeId={null} onOpenSession={() => {}} onNewChat={() => {}} onOpenSettings={() => {}} />,
    )
    await waitFor(() => expect(container.querySelector('[data-external-session-menu="a1"]')).not.toBeNull())

    fireEvent.click(container.querySelector('[data-external-session-menu="a1"]')!)
    const menu = await waitFor(() => {
      const el = document.querySelector('[data-external-session-menu-pop]')
      expect(el).not.toBeNull()
      return el!
    })
    const archiveBtn = [...menu.querySelectorAll('button')].find((b) => b.textContent?.includes('归档'))!
    fireEvent.click(archiveBtn)
    await waitFor(() => expect(setArchived).toHaveBeenCalledWith('claude', ['a1'], true))

    const archivedGroup = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('已归档会话'))!
    fireEvent.click(archivedGroup)
    await waitFor(() => expect(container.querySelector('[data-external-session="a1"]')).not.toBeNull())

    fireEvent.click(container.querySelector('[data-external-session-menu="a1"]')!)
    const menu2 = await waitFor(() => {
      const el = document.querySelector('[data-external-session-menu-pop]')
      expect(el).not.toBeNull()
      return el!
    })
    const deleteBtn = [...menu2.querySelectorAll('button')].find((b) => b.textContent?.trim() === '删除')!
    fireEvent.click(deleteBtn)
    await waitFor(() => expect(document.body.textContent).toContain('删除外部会话'))

    const confirm = [...document.body.querySelectorAll('button')]
      .filter((b) => b.className.includes('bg-[var(--color-danger)]'))
      .pop()!
    fireEvent.click(confirm)
    await waitFor(() => expect(deleteSessions).toHaveBeenCalledWith('claude', ['a1']))
    await waitFor(() => expect(container.querySelector('[data-external-session="a1"]')).toBeNull())
  })
})
