// @vitest-environment jsdom
// 图片预览：Ctrl+C 复制当前图片；内嵌预览不抢其它输入框的复制。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, cleanup } from '@testing-library/react'
import { ImageViewer } from './ImageViewer.js'

const copyImage = vi.fn(async (_dataUrl: string) => {})
vi.mock('../client/index.js', () => ({ client: { attachments: { copyImage: (d: string) => copyImage(d) } } }))

const item = { kind: 'image' as const, name: 'a.png', src: 'data:image/png;base64,AAAA' }

describe('ImageViewer Ctrl+C 复制', () => {
  beforeEach(() => copyImage.mockClear())
  afterEach(() => cleanup())

  it('弹窗里按 Ctrl+C 复制当前图片', async () => {
    render(<ImageViewer items={[item]} index={0} onClose={() => {}} />)
    fireEvent.keyDown(window, { key: 'c', ctrlKey: true })
    await vi.waitFor(() => expect(copyImage).toHaveBeenCalledWith('data:image/png;base64,AAAA'))
  })

  it('内嵌预览焦点不在查看器内时不拦截 Ctrl+C，点击进查看器后可复制', async () => {
    const { container } = render(<ImageViewer inline items={[item]} index={0} onClose={() => {}} />)
    fireEvent.keyDown(document.body, { key: 'c', ctrlKey: true })
    expect(copyImage).not.toHaveBeenCalled()
    const root = container.querySelector('[data-image-preview]') as HTMLElement
    fireEvent.pointerDown(root)
    fireEvent.keyDown(root, { key: 'c', ctrlKey: true })
    await vi.waitFor(() => expect(copyImage).toHaveBeenCalledTimes(1))
  })
})
