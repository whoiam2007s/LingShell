// @vitest-environment jsdom
// 对话 Markdown 本地图片：路径解析与 URL 过滤放行。
import { describe, it, expect, vi } from 'vitest'
vi.mock('../client/index.js', () => ({ client: { attachments: { imageFile: vi.fn() }, preview: { read: vi.fn() } } }))

import { localImageUrlTransform, resolveLocalImagePath } from './localImage.js'

describe('resolveLocalImagePath', () => {
  it('Windows 绝对路径与 URL 编码 / 查询串', () => {
    expect(resolveLocalImagePath('C:\\Users\\me\\a.png', 'D:\\work')).toBe('C:\\Users\\me\\a.png')
    expect(resolveLocalImagePath('D:/imgs/a%20b.png?x=1#y')).toBe('D:/imgs/a b.png')
    expect(resolveLocalImagePath('\\\\\\\\server\\\\share\\\\a.png')).toBe('\\\\\\\\server\\\\share\\\\a.png')
  })

  it('file:// URL', () => {
    expect(resolveLocalImagePath('file:///C:/Users/me/a.png')).toBe('C:/Users/me/a.png')
    expect(resolveLocalImagePath('file:///home/me/a.png')).toBe('/home/me/a.png')
  })

  it('相对路径按会话工作目录解析', () => {
    expect(resolveLocalImagePath('images/a.png', 'D:\\work\\proj')).toBe('D:\\work\\proj\\images\\a.png')
    expect(resolveLocalImagePath('../img/a.png', 'D:\\work\\proj')).toBe('D:\\work\\img\\a.png')
    expect(resolveLocalImagePath('./a.png', '/home/me/proj')).toBe('/home/me/proj/a.png')
    expect(resolveLocalImagePath('../a.png', '/home/me/proj')).toBe('/home/me/a.png')
    expect(resolveLocalImagePath('a.png')).toBeNull()
  })

  it('远程 / data / blob 不按本地处理；~ 留给主进程展开', () => {
    expect(resolveLocalImagePath('https://x.com/a.png')).toBeNull()
    expect(resolveLocalImagePath('data:image/png;base64,AAA')).toBeNull()
    expect(resolveLocalImagePath('blob:http://x/1')).toBeNull()
    expect(resolveLocalImagePath('~/Pictures/a.png')).toBe('~/Pictures/a.png')
    expect(resolveLocalImagePath('~\\Pictures\\a.png')).toBe('~/Pictures/a.png')
  })
})

describe('localImageUrlTransform', () => {
  it('放行本地图片地址，拦截危险协议', () => {
    expect(localImageUrlTransform('C:\\Users\\a.png', 'src')).toBe('C:\\Users\\a.png')
    expect(localImageUrlTransform('C:%5CUsers%5Ca.png', 'src')).toBe('C:%5CUsers%5Ca.png')
    expect(localImageUrlTransform('D:/img/a.png', 'src')).toBe('D:/img/a.png')
    expect(localImageUrlTransform('file:///C:/a.png', 'src')).toBe('file:///C:/a.png')
    expect(localImageUrlTransform('data:image/png;base64,AAA', 'src')).toBe('data:image/png;base64,AAA')
    expect(localImageUrlTransform('images/a.png', 'src')).toBe('images/a.png')
    expect(localImageUrlTransform('javascript:alert(1)', 'src')).toBe('')
  })

  it('非 src 属性沿用默认规则（链接仍只放行安全协议）', () => {
    expect(localImageUrlTransform('https://example.com', 'href')).toBe('https://example.com')
    expect(localImageUrlTransform('file:///C:/a.png', 'href')).toBe('')
  })
})
