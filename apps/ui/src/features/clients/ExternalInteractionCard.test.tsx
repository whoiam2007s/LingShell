// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent, waitFor } from '@testing-library/react'
import type { LiveInteraction } from './runStore.js'

// jsdom 没有 matchMedia；卡片间接引入 chat/index（appearance.ts 在模块顶层调用）
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

const { ExternalInteractionCard } = await import('./ExternalInteractionCard.js')

const base = (over: Partial<LiveInteraction>): LiveInteraction => ({
  id: 'i1',
  kind: 'permission',
  title: '需要确认',
  createdAt: 1,
  ...over,
})

describe('ExternalInteractionCard', () => {
  it('提交失败后保留操作按钮，允许再次提交', async () => {
    const onRespond = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(undefined)
    const { container } = render(<ExternalInteractionCard interaction={base({})} onRespond={onRespond} />)
    fireEvent.click(container.querySelector('[data-interaction-allow]')!)
    await waitFor(() => expect(container.querySelector('[data-interaction-error]')?.textContent).toContain('boom'))
    const allow = container.querySelector('[data-interaction-allow]') as HTMLButtonElement | null
    expect(allow).not.toBeNull()
    fireEvent.click(allow!)
    await waitFor(() => expect(onRespond).toHaveBeenCalledTimes(2))
    expect(onRespond.mock.calls[1][0]).toMatchObject({ interactionId: 'i1', decision: 'allow' })
  })

  it('无选项且未标 allowFreeText 的提问仍可输入并提交', async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined)
    const { container } = render(
      <ExternalInteractionCard interaction={base({ kind: 'question', title: '需要回答', options: undefined })} onRespond={onRespond} />,
    )
    const textarea = container.querySelector('[data-interaction-text]') as HTMLTextAreaElement | null
    expect(textarea).not.toBeNull()
    fireEvent.change(textarea!, { target: { value: '补充回答' } })
    fireEvent.click(container.querySelector('[data-interaction-submit]')!)
    await waitFor(() => expect(onRespond).toHaveBeenCalledTimes(1))
    expect(onRespond.mock.calls[0][0]).toMatchObject({ answers: ['补充回答'], text: '补充回答' })
  })

  it('不支持结构化交互时禁用卡片操作并提示终端兜底', () => {
    const { container } = render(<ExternalInteractionCard interaction={base({})} onRespond={vi.fn()} unsupported />)
    expect(container.querySelector('[data-interaction-allow]')).toBeNull()
    expect(container.querySelector('[data-interaction-unsupported]')).not.toBeNull()
  })
})
