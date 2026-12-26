import { describe, it, expect } from 'vitest'
import { normalizeTranscript } from './text.js'

describe('语音识别文本规整', () => {
  it('去掉汉字 / 中文标点之间的空格，保留英文单词间空格', () => {
    expect(normalizeTranscript(' 昨天是 Monday， today is 礼拜二， the day after tomorrow 是星期三。 '))
      .toBe('昨天是Monday，today is礼拜二，the day after tomorrow是星期三。')
  })

  it('中文标点两侧不留空格，英文标点前不留空格', () => {
    expect(normalizeTranscript('你好 ， 世界 ！ hello world , ok .'))
      .toBe('你好，世界！hello world, ok.')
  })

  it('空串与纯空白返回空串', () => {
    expect(normalizeTranscript('')).toBe('')
    expect(normalizeTranscript('   \n ')).toBe('')
  })
})
