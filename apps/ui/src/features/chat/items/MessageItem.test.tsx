// @vitest-environment jsdom
// 宿主注入的完成通知（后台任务 / 子代理）：默认收起，只显示类型、标题、用时；点开看完整返回。
// 回归背景：通知是以 user message 注入的，如果不多认一下，用户会在自己的对话里看到一条「自己没说过」的消息。
import { describe, it, expect } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { MessageItem } from './MessageItem.js'
import type { ConvItem } from '../useConversation.js'

const item = (over: Partial<ConvItem>): ConvItem => ({ kind: 'user_message', text: '', status: 'done', ...over } as ConvItem)

describe('消息条样式', () => {
  it('后台任务完成通知默认收起，只显示类型与概述', () => {
    const { container } = render(
      <MessageItem item={item({ text: '[后台任务完成] 1 个任务已结束，全部成功。\n- abcd：退出码 0' })} streaming={false} />,
    )
    expect(container.querySelector('[data-system-notice]')).toBeTruthy()
    expect(container.textContent).toContain('后台任务')
    expect(container.textContent).toContain('1 个任务已结束')
    expect(container.textContent).not.toContain('退出码 0')   // 正文默认收起
  })

  it('子代理通知默认收起，点击后展开完整返回', () => {
    const { container } = render(
      <MessageItem item={item({ text: '[后台子代理结束] 「查天气」（用时 105 秒，状态：完成，jobId j1）\n\n结论：13.7 °C' })} streaming={false} />,
    )
    expect(container.querySelector('[data-system-notice]')).toBeTruthy()
    expect(container.textContent).toContain('子代理')
    expect(container.textContent).toContain('查天气')
    expect(container.textContent).not.toContain('13.7 °C')
    fireEvent.click(container.querySelector('[data-system-notice] button')!)
    expect(container.textContent).toContain('13.7 °C')
  })

  it('普通用户消息不套系统条目样式', () => {
    const { container } = render(<MessageItem item={item({ text: '帮我看看磁盘' })} streaming={false} />)
    expect(container.querySelector('[data-system-notice]')).toBeNull()
    expect(container.textContent).toContain('帮我看看磁盘')
  })
})
