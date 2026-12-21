// @vitest-environment jsdom
// 侧边面板通用壳（SidePanel）：内联模式作为布局里的一列，收起时不卸载（只加 hidden），宽度上限跟着父容器走。
// 回归背景：内联模式、关闭方式、宽度夹紧改过好几轮，之前完全没有测试。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { SidePanel, inlineMaxWidth } from './SidePanel.js'

// jsdom 没有 ResizeObserver：内联模式用它跟随父容器宽度，给个空实现
class RO { observe() {} unobserve() {} disconnect() {} }
globalThis.ResizeObserver = RO as unknown as typeof ResizeObserver

const drawerOf = (container: HTMLElement) => container.querySelector('[data-side-panel-inline="true"]') as HTMLElement
// 注意别用 toContain('hidden')：overflow-hidden 里也含这个子串，得按类名分开比
const classesOf = (el: HTMLElement) => el.className.split(/\s+/)
const rect = (w: number) => ({ width: w, height: 0, top: 0, left: 0, right: w, bottom: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect

describe('SidePanel 内联模式', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it('打开时可见；收起时只加 hidden，内容仍挂载（搜索 / 滚动 / 选中都不丢）', () => {
    const { container, rerender } = render(
      <SidePanel open onClose={() => {}} side="left" inline><div data-body="1">内容</div></SidePanel>,
    )
    expect(classesOf(drawerOf(container))).not.toContain('hidden')
    rerender(<SidePanel open={false} onClose={() => {}} side="left" inline><div data-body="1">内容</div></SidePanel>)
    expect(classesOf(drawerOf(container))).toContain('hidden')
    expect(container.querySelector('[data-body="1"]')).not.toBeNull()
  })

  it('按 Esc 不关闭侧边面板（左右抽屉已取消 Esc 快捷键）', () => {
    const onClose = vi.fn()
    render(<SidePanel open onClose={onClose} side="right" inline><div /></SidePanel>)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('记住的宽度不写小：父容器窄时只夹显示，localStorage 保留拖出来的值', async () => {
    localStorage.setItem('sidePanel.width.auto-left-450', '560')
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => rect(779))
    const { container } = render(<SidePanel open onClose={() => {}} side="left" inline><div /></SidePanel>)
    // 父容器 779 → inlineMaxWidth(779) = 419：只影响显示宽度
    await waitFor(() => expect(drawerOf(container).style.width).toBe('419px'))
    expect(localStorage.getItem('sidePanel.width.auto-left-450')).toBe('560')
  })

  it('父容器够宽时按记住的 560 显示（不再被旧的夹紧结果卡住）', async () => {
    localStorage.setItem('sidePanel.width.auto-left-450', '560')
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => rect(1200))
    const { container } = render(<SidePanel open onClose={() => {}} side="left" inline><div /></SidePanel>)
    await waitFor(() => expect(drawerOf(container).style.width).toBe('560px'))
    expect(localStorage.getItem('sidePanel.width.auto-left-450')).toBe('560')
  })
})

describe('inlineMaxWidth：内联面板的宽度上限', () => {
  it('父容器够宽：按 60% 算', () => {
    expect(inlineMaxWidth(1200)).toBe(720)
  })
  it('父容器中等：优先给旁边内容留 360px', () => {
    expect(inlineMaxWidth(700)).toBe(340)
  })
  it('父容器很窄：不会低于最小宽度 280', () => {
    expect(inlineMaxWidth(450)).toBe(280)
    expect(inlineMaxWidth(300)).toBe(280)
  })
})
