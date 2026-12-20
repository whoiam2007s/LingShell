import { describe, it, expect } from 'vitest'
import { cleanSessionTitle, fallbackSessionTitle } from './sessionTitle.js'

describe('会话标题清理', () => {
  it('取首个非空行，去掉「标题：」前缀、引号和句末标点', () => {
    expect(cleanSessionTitle('标题：排查 nginx 502。\n补充说明', '兜底')).toBe('排查 nginx 502')
    expect(cleanSessionTitle('「发布 0.3.0」', '兜底')).toBe('发布 0.3.0')
    expect(cleanSessionTitle('"Fix login bug!"', '兜底')).toBe('Fix login bug')
  })

  it('模型返回空 / 只有标点 → 用兜底标题；过长截断到 30 字', () => {
    expect(cleanSessionTitle('   \n  ', '兜底')).toBe('兜底')
    expect(cleanSessionTitle('。', '兜底')).toBe('兜底')
    expect(cleanSessionTitle('一'.repeat(40), '兜底')).toBe('一'.repeat(30))
  })

  it('首条消息兜底：压成一行取前 20 字，空内容回到「新会话」', () => {
    expect(fallbackSessionTitle('  第一行\n   第二行  ')).toBe('第一行 第二行')
    expect(fallbackSessionTitle('一'.repeat(30))).toBe('一'.repeat(20))
    expect(fallbackSessionTitle('   ')).toBe('新会话')
  })
})
