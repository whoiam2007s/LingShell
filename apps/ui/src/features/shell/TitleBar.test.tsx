// @vitest-environment jsdom
// 标题栏「终端」开关：显示 / 隐藏状态、提示文案与点击回调；锁屏不传 prop 时不出现
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { TitleBar } from './TitleBar.js'

vi.mock('../../client/index.js', () => ({ client: { lock: { status: () => Promise.resolve({ enabled: false }) } } }))
vi.mock('../../lib/appearance.js', () => ({ useLook: () => ({ look: {}, theme: 'dark' }), saveLook: () => {} }))
vi.mock('../../lib/keybindings.js', () => ({
  useKeybindings: () => {},
  keyHint: (id: string) => (id === 'terminalPanel' ? '（Ctrl+Alt+T）' : ''),
  keyLabel: (id: string) => (id === 'terminalPanel' ? 'Ctrl+Alt+T' : ''),
}))
vi.mock('./UpdateBadge.js', () => ({ UpdateBadge: () => null }))

const toggleOf = (container: HTMLElement) => container.querySelector('[data-terminal-panel-toggle]') as HTMLButtonElement | null

describe('TitleBar 终端面板开关', () => {
  afterEach(cleanup)

  it('显示状态高亮、隐藏时切换文案，点击触发回调', () => {
    const onToggle = vi.fn()
    const { container, rerender } = render(<TitleBar onToggleTerminal={onToggle} terminalOpen />)
    const openBtn = toggleOf(container)!
    expect(openBtn).not.toBeNull()
    expect(openBtn.textContent).toContain('终端')
    expect(openBtn.title).toContain('隐藏终端面板')
    expect(openBtn.title).toContain('Ctrl+Alt+T')
    expect(openBtn.className).toContain('bg-[var(--color-accent-bg)]')
    fireEvent.click(openBtn)
    expect(onToggle).toHaveBeenCalledOnce()

    rerender(<TitleBar onToggleTerminal={onToggle} terminalOpen={false} />)
    const hiddenBtn = toggleOf(container)!
    expect(hiddenBtn.title).toContain('显示终端面板')
    expect(hiddenBtn.className).not.toContain('bg-[var(--color-accent-bg)]')
  })

  it('锁屏未传 onToggleTerminal 时不渲染开关', () => {
    const { container } = render(<TitleBar />)
    expect(toggleOf(container)).toBeNull()
  })
})
