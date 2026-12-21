// @vitest-environment jsdom
// 资源管理器文件查看/编辑（FileEditor）：刷新按钮重新读取磁盘最新内容——查看（含 md 预览）、编辑模式都生效；有未保存改动时先确认。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, waitFor, cleanup, screen } from '@testing-library/react'
import { tr } from '@lingshell/shared'

const { readText } = vi.hoisted(() => ({ readText: vi.fn() }))
vi.mock('../../client/index.js', () => ({
  client: {
    fs: { readText, writeText: vi.fn(), diffText: vi.fn(), openLocal: vi.fn() },
    preview: { read: vi.fn(), openExternal: vi.fn() },
  },
}))

import { FileEditor } from './FileEditor.js'

// jsdom 没有 ResizeObserver：编辑器用它对齐自动换行 / 滚动，给个空实现
class RO { observe() {} unobserve() {} disconnect() {} }
globalThis.ResizeObserver = RO as unknown as typeof ResizeObserver

const ta = () => document.querySelector('textarea') as HTMLTextAreaElement
const refreshBtn = () => document.querySelector('[data-ed-refresh]') as HTMLButtonElement

describe('FileEditor 刷新', () => {
  beforeEach(() => { cleanup(); readText.mockReset() })
  afterEach(() => cleanup())

  it('查看模式：点刷新重新读取，正文更新为最新内容', async () => {
    readText.mockResolvedValueOnce('旧内容').mockResolvedValueOnce('新内容')
    render(<FileEditor scope="local" path="D:\\demo\\a.txt" onClose={() => {}} />)
    await waitFor(() => expect(ta().value).toBe('旧内容'))
    fireEvent.click(refreshBtn())
    await waitFor(() => expect(ta().value).toBe('新内容'))
    expect(readText).toHaveBeenCalledTimes(2)
  })

  it('查看模式的 Markdown 预览：刷新后显示最新渲染内容', async () => {
    readText.mockResolvedValueOnce('# 旧标题').mockResolvedValueOnce('# 新标题')
    render(<FileEditor scope="local" path="D:\\demo\\README.md" onClose={() => {}} />)
    await waitFor(() => expect(document.body.textContent).toContain('旧标题'))
    fireEvent.click(refreshBtn())
    await waitFor(() => expect(document.body.textContent).toContain('新标题'))
  })

  it('编辑模式有未保存改动：先确认；选「不保存」后刷新，选「取消」不读盘', async () => {
    readText.mockResolvedValueOnce('旧内容').mockResolvedValueOnce('新内容')
    render(<FileEditor scope="local" path="D:\\demo\\a.txt" edit onClose={() => {}} />)
    await waitFor(() => expect(ta().value).toBe('旧内容'))
    fireEvent.change(ta(), { target: { value: '我改的' } })
    fireEvent.click(refreshBtn())
    // 有改动：弹确认，还没读盘
    expect(document.body.textContent).toContain(tr('刷新会丢弃本次未保存的改动。'))
    expect(readText).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText(tr('取消')))
    expect(readText).toHaveBeenCalledTimes(1)
    // 再来一次，选「不保存」→ 读最新内容
    fireEvent.click(refreshBtn())
    fireEvent.click(screen.getByText(tr('不保存')))
    await waitFor(() => expect(ta().value).toBe('新内容'))
    expect(readText).toHaveBeenCalledTimes(2)
  })

  it('编辑模式没有改动：直接刷新，不弹确认', async () => {
    readText.mockResolvedValueOnce('旧内容').mockResolvedValueOnce('新内容')
    render(<FileEditor scope="local" path="D:\\demo\\a.txt" edit onClose={() => {}} />)
    await waitFor(() => expect(ta().value).toBe('旧内容'))
    fireEvent.click(refreshBtn())
    await waitFor(() => expect(ta().value).toBe('新内容'))
    expect(document.body.textContent).not.toContain(tr('刷新会丢弃本次未保存的改动。'))
  })
})
