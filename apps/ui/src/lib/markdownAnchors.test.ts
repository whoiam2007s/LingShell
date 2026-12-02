import { describe, expect, it } from 'vitest'
import { anchorIdOf, linkKind, slugOf } from './markdownAnchors.js'

describe('markdownAnchors', () => {
  it('slugOf：中文原样保留，空格 / 标点转 -', () => {
    expect(slugOf('部署')).toBe('部署')
    expect(slugOf('1. 快速开始')).toBe('1-快速开始')
    expect(slugOf('  Hello World!  ')).toBe('hello-world')
  })

  it('linkKind：锚点 / 外链 / 本地路径', () => {
    expect(linkKind('#部署')).toBe('anchor')
    expect(linkKind('https://example.com')).toBe('web')
    expect(linkKind('mailto:a@b.com')).toBe('web')
    expect(linkKind('./docs/readme.md')).toBe('local')
    expect(linkKind('D:\\work\\file.txt')).toBe('local')
  })

  it('anchorIdOf：去掉 # 并解码', () => {
    expect(anchorIdOf('#部署')).toBe('部署')
    expect(anchorIdOf('#%E9%83%A8%E7%BD%B2')).toBe('部署')
  })
})
