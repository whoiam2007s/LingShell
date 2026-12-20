// @vitest-environment jsdom
// 手动压缩（提醒条点「立即压缩」）：对话区要立刻出 loading，失败时留下错误提示。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'

const { compact, on } = vi.hoisted(() => ({
  compact: vi.fn(),
  on: vi.fn(() => () => {}),
}))
vi.mock('../../client/index.js', () => ({
  client: { on, agent: { compact } },
}))

import { useConversation } from './useConversation.js'

describe('useConversation 手动压缩上下文', () => {
  beforeEach(() => {
    compact.mockReset()
    on.mockClear()
  })

  it('点立即压缩后对话区立刻进入 loading，成功后收起', async () => {
    let resolve!: (v: boolean) => void
    compact.mockImplementation(() => new Promise<boolean>((r) => { resolve = r }))
    const { result } = renderHook(() => useConversation('s1'))

    let p!: Promise<boolean>
    act(() => { p = result.current.compactContext() })

    expect(compact).toHaveBeenCalledWith('s1')
    expect(result.current.context).toEqual({ stage: 'compacting', manual: true })

    await act(async () => { resolve(true) })
    await expect(p).resolves.toBe(true)
    await waitFor(() => expect(result.current.context).toBeUndefined())
  })

  it('手动压缩失败后收起 loading 并显示错误提示', async () => {
    compact.mockRejectedValue(new Error('上下文还很短（约 2K tokens），不用压缩'))
    const { result } = renderHook(() => useConversation('s1'))

    let p!: Promise<boolean>
    act(() => { p = result.current.compactContext() })

    await expect(p).rejects.toThrow('不用压缩')
    await waitFor(() => expect(result.current.context).toEqual({
      stage: 'compactFailed', error: '上下文还很短（约 2K tokens），不用压缩',
    }))
  })
})
