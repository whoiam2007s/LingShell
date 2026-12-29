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
    const input = container.querySelector('[data-interaction-kind="question"] [data-ask-other]') as HTMLInputElement | null
    expect(input).not.toBeNull()
    fireEvent.change(input!, { target: { value: '补充回答' } })
    fireEvent.click(container.querySelector('[data-interaction-submit]')!)
    await waitFor(() => expect(onRespond).toHaveBeenCalledTimes(1))
    expect(onRespond.mock.calls[0][0]).toMatchObject({ answers: ['补充回答'], text: '补充回答' })
  })

  it('不支持结构化交互时禁用卡片操作并给出可重试提示（不再要求改用终端）', () => {
    const { container } = render(<ExternalInteractionCard interaction={base({})} onRespond={vi.fn()} unsupported />)
    expect(container.querySelector('[data-interaction-allow]')).toBeNull()
    const note = container.querySelector('[data-interaction-unsupported]')
    expect(note).not.toBeNull()
    expect(note?.textContent).not.toContain('终端')
  })

  it('多问题交互按问题收集回答并通过 questionAnswers 提交', async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined)
    const { container } = render(
      <ExternalInteractionCard
        interaction={base({
          kind: 'question',
          title: '需要回答',
          questions: [
            {
              id: 'env',
              header: '部署环境',
              question: '要部署到哪个环境？',
              options: [{ id: 'staging', label: 'staging' }, { id: 'prod', label: 'prod' }],
              allowFreeText: false,
            },
            {
              id: 'note',
              question: '备注？',
              allowFreeText: true,
            },
          ],
        })}
        onRespond={onRespond}
      />,
    )
    fireEvent.click(container.querySelector('[data-interaction-question="env"] [role="radio"]')!)
    fireEvent.change(container.querySelector('[data-interaction-question="note"] [data-ask-other]')!, { target: { value: '先发测试环境' } })
    fireEvent.click(container.querySelector('[data-interaction-submit]')!)
    await waitFor(() => expect(onRespond).toHaveBeenCalledTimes(1))
    expect(onRespond.mock.calls[0][0]).toMatchObject({
      interactionId: 'i1',
      questionAnswers: { env: ['staging'], note: ['先发测试环境'] },
    })
  })
})
