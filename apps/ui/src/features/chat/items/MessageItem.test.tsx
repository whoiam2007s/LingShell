// @vitest-environment jsdom
// 宿主注入的完成通知（后台任务 / 子代理）：默认收起，只显示类型、标题、用时；点开看完整返回。
// 回归背景：通知是以 user message 注入的，如果不多认一下，用户会在自己的对话里看到一条「自己没说过」的消息。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, fireEvent, waitFor } from '@testing-library/react'
import { MessageItem, MarkdownBody, ChatWorkDirContext } from './MessageItem.js'
import { client } from '../../../client/index.js'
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

  it('选中的多个 Skill 在用户消息里显示为 chip，隐藏指令头和项目内正文', () => {
    const sent = [
      '/disk-check /log-check',
      '用户指定使用的 Skill：disk-check、log-check、project-rules',
      '请优先读取并严格遵循上述 Skill 的完整指令，再处理下面的内容。',
      '一起排查磁盘和日志',
      '',
      '以下是项目内 Skill「project-rules」的完整指令：',
      '',
      'SECRET-PROJECT-BODY',
    ].join('\n')
    const { container } = render(<MessageItem item={item({ text: sent })} streaming={false} />)
    expect(container.querySelector('[data-user-skills]')).toBeTruthy()
    expect(container.querySelector('[data-user-skill="disk-check"]')?.textContent).toContain('disk-check')
    expect(container.querySelector('[data-user-skill="log-check"]')?.textContent).toContain('log-check')
    expect(container.querySelector('[data-user-skill="project-rules"]')).toBeTruthy()
    expect(container.textContent).toContain('一起排查磁盘和日志')
    expect(container.textContent).not.toContain('请优先读取并严格遵循')
    expect(container.textContent).not.toContain('SECRET-PROJECT-BODY')
  })
})

describe('对话 Markdown 本地图片', () => {
  const imageFile = vi.spyOn(client.attachments, 'imageFile')
  beforeEach(() => {
    imageFile.mockReset()
    imageFile.mockResolvedValue('data:image/png;base64,AAAA')
  })

  it('绝对路径 → 经主进程读成 data URL 渲染', async () => {
    const { container } = render(<MarkdownBody text="![示意图](C:\\Users\\me\\shot-a.png)" streaming={false} />)
    await waitFor(() => expect(container.querySelector('img')).not.toBeNull())
    expect(imageFile).toHaveBeenCalledWith('C:\\Users\\me\\shot-a.png')
    const img = container.querySelector('img')!
    expect(img.getAttribute('src')).toBe('data:image/png;base64,AAAA')
    expect(img.getAttribute('data-md-local-image')).toBe('true')
  })

  it('相对路径按会话工作目录解析', async () => {
    const { container } = render(
      <ChatWorkDirContext.Provider value="D:\\work\\proj">
        <MarkdownBody text="![图](images/shot-b.png)" streaming={false} />
      </ChatWorkDirContext.Provider>,
    )
    await waitFor(() => expect(container.querySelector('img')).not.toBeNull())
    expect(imageFile).toHaveBeenCalledWith('D:\\work\\proj\\images\\shot-b.png')
  })

  it('外链图片直接显示，不走本地读取', () => {
    const { container } = render(<MarkdownBody text="![外链](https://example.com/a.png)" streaming={false} />)
    expect(container.querySelector('img')?.getAttribute('src')).toBe('https://example.com/a.png')
    expect(imageFile).not.toHaveBeenCalled()
  })

  it('读取失败显示原因而不是破图', async () => {
    imageFile.mockResolvedValue(null)
    const { container } = render(<MarkdownBody text="![缺图](C:\\Users\\me\\missing.png)" streaming={false} />)
    await waitFor(() => expect(container.querySelector('[data-md-local-image-error]')).not.toBeNull())
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toContain('无法读取图片')
  })
})
