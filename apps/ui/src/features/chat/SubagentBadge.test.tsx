// @vitest-environment jsdom
// 子代理下拉的两个停止入口：
//   1) 每行运行中的子代理可单独停（只停这一条）
//   2) 顶部汇总行「正在进行中：N 个子代理」+「全部停止」同时停子代理与后台命令
// 回归背景：子代理跑着时界面上只有标题栏一个静态徽标，没有任何「还在跑 / 全部停止」的入口。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'

const h = vi.hoisted(() => ({
  list: vi.fn(),
  bgList: vi.fn(),
  cancelSub: vi.fn(),
  cancelBg: vi.fn(),
}))
vi.mock('../../client/index.js', () => ({
  client: {
    subagent: { list: h.list, cancel: h.cancelSub },
    bg: { list: h.bgList, cancel: h.cancelBg },
  },
}))

const { SubagentBadge } = await import('./SubagentBadge.js')

const run = (id: string, title: string) => ({
  subagentId: id, title, task: title, permission: 'read' as const, status: 'running' as const,
  startedAt: new Date().toISOString(),
})

describe('子代理下拉：停止入口', () => {
  beforeEach(() => {
    cleanup()
    h.list.mockReset().mockResolvedValue([run('sub_1', '百度通道'), { ...run('sub_2', '天气通道'), status: 'done', elapsedMs: 1000 }])
    h.bgList.mockReset().mockResolvedValue([])
    h.cancelSub.mockReset().mockResolvedValue(1)
    h.cancelBg.mockReset().mockResolvedValue(undefined)
  })

  it('展开后能看到「正在进行中」与「全部停止」，并给出运行中的条数', async () => {
    render(<SubagentBadge sessionId="s1" />)
    const toggle = await waitFor(() => {
      const b = document.querySelector('button[aria-expanded]') as HTMLButtonElement | null
      expect(b).toBeTruthy()
      return b!
    })
    fireEvent.click(toggle)
    expect(screen.getByText(/正在进行中/)).toBeTruthy()
    expect(screen.getByText(/全部停止|Stop all/)).toBeTruthy()
    // 两条里只有一条在跑：汇总只数运行中的
    expect(document.querySelector('[data-live-tasks]')?.textContent).toMatch(/1/)
  })

  it('点单条的停止按钮：只停这一条，并立即显示「已停止」', async () => {
    render(<SubagentBadge sessionId="s1" />)
    const toggle = await waitFor(() => {
      const b = document.querySelector('button[aria-expanded]') as HTMLButtonElement | null
      expect(b).toBeTruthy()
      return b!
    })
    fireEvent.click(toggle)
    fireEvent.click(screen.getByTitle(/停止这个子代理|Stop this subagent/))
    await waitFor(() => expect(h.cancelSub).toHaveBeenCalledWith('s1', 'sub_1'))
    expect(h.cancelSub).toHaveBeenCalledTimes(1)
    expect(screen.getByText(/已停止|Stopped/)).toBeTruthy()
  })

  it('点「全部停止」：子代理与后台任务一起停', async () => {
    render(<SubagentBadge sessionId="s1" />)
    const toggle = await waitFor(() => {
      const b = document.querySelector('button[aria-expanded]') as HTMLButtonElement | null
      expect(b).toBeTruthy()
      return b!
    })
    fireEvent.click(toggle)
    fireEvent.click(screen.getByText(/全部停止|Stop all/))
    await waitFor(() => {
      expect(h.cancelSub).toHaveBeenCalledWith('s1')
      expect(h.cancelBg).toHaveBeenCalledWith('s1')
    })
    expect(screen.getByText(/已停止|Stopped/)).toBeTruthy()
  })
})
