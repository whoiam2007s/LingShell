// @vitest-environment jsdom
// read_image 工具卡：列出图片路径 + 缩略图；本地 / SSH 取图，点击打开图片查看器。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, fireEvent, waitFor } from '@testing-library/react'
import { ChatWorkDirContext } from '../chatWorkDir.js'

const { previewRead, terminalList, imageGet } = vi.hoisted(() => ({
  previewRead: vi.fn(),
  terminalList: vi.fn(),
  imageGet: vi.fn(),
}))
vi.mock('../../../client/index.js', () => ({
  client: {
    preview: { read: previewRead },
    terminal: { list: terminalList },
    attachments: { image: imageGet },
  },
}))

import { ReadImageStrip, parseImagePaths } from './ReadImageStrip.js'

const png = (path: string) => ({ kind: 'image' as const, name: path.split(/[\\/]/).pop() || path, size: 4, base64: 'AAAA' })

describe('parseImagePaths', () => {
  it('支持数组与逗号/换行分隔文本', () => {
    expect(parseImagePaths([' a.png ', 'b.png'])).toEqual(['a.png', 'b.png'])
    expect(parseImagePaths('a.png, b.png\nc.png；d.png')).toEqual(['a.png', 'b.png', 'c.png', 'd.png'])
    expect(parseImagePaths('')).toEqual([])
  })
})

describe('ReadImageStrip', () => {
  beforeEach(() => {
    previewRead.mockReset()
    terminalList.mockReset().mockResolvedValue([])
    imageGet.mockReset()
    previewRead.mockImplementation(async (_scope: unknown, path: string) => png(path))
  })

  it('显示路径和缩略图；本地相对路径按会话工作目录解析；点击打开查看器', async () => {
    const { container, unmount } = render(
      <ChatWorkDirContext.Provider value="D:\\work">
        <ReadImageStrip paths={['C:\\pics\\a.png', 'images/b.png']} />
      </ChatWorkDirContext.Provider>,
    )
    await waitFor(() => expect(container.querySelectorAll('img')).toHaveLength(2))
    expect(previewRead).toHaveBeenCalledWith('local', 'C:\\pics\\a.png')
    expect(previewRead).toHaveBeenCalledWith('local', 'D:\\work\\images\\b.png')
    const items = container.querySelectorAll<HTMLButtonElement>('[data-read-image-item]')
    expect(Array.from(items).map((b) => b.textContent)).toEqual(['C:\\pics\\a.png', 'images/b.png'])
    fireEvent.click(items[1]!)
    await waitFor(() => expect(document.querySelector('[data-image-preview]')).not.toBeNull())
    expect(document.querySelector('[data-image-preview]')?.textContent).toContain('b.png')
    unmount()
    expect(document.querySelector('[data-image-preview]')).toBeNull()
  })

  it('SSH 终端下的路径走该终端作用域读图', async () => {
    terminalList.mockResolvedValue([{ id: 'term_ssh', type: 'ssh' }])
    const { container } = render(<ReadImageStrip paths={['/root/a.png']} terminalId="term_ssh" />)
    await waitFor(() => expect(container.querySelector('img')).not.toBeNull())
    expect(previewRead).toHaveBeenCalledWith({ terminalId: 'term_ssh' }, '/root/a.png')
  })

  it('读不到的图片仍显示路径，但不可点开', async () => {
    previewRead.mockRejectedValue(new Error('not found'))
    const { container } = render(<ReadImageStrip paths={['C:\\missing.png']} />)
    await waitFor(() => expect(container.querySelector('[data-read-image-item]')?.getAttribute('title')).toContain('无法读取图片'))
    const btn = container.querySelector<HTMLButtonElement>('[data-read-image-item]')!
    expect(btn.disabled).toBe(true)
    expect(btn.textContent).toContain('C:\\missing.png')
  })
})
