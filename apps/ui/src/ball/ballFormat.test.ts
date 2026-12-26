import { describe, it, expect } from 'vitest'
import { applyQuickVoice, formatElapsed, insertQuickText, levelTone } from './ballFormat.js'

describe('formatElapsed', () => {
  it('秒 / 分 / 时；负数和无效值处理', () => {
    expect(formatElapsed(1000, 1000 + 7000)).toBe('0:07')
    expect(formatElapsed(1000, 1000 + 12 * 60_000 + 34_000)).toBe('12:34')
    expect(formatElapsed(1000, 1000 + 3600_000 + 2 * 60_000 + 3000)).toBe('1:02:03')
    expect(formatElapsed(2000, 1000)).toBe('0:00')
    expect(formatElapsed(0, 5000)).toBe('')
    expect(formatElapsed(Number.NaN, 5000)).toBe('')
  })
})

describe('insertQuickText', () => {
  it('插入光标处并保留草稿、换行压成空格', () => {
    const r = insertQuickText('帮我检查 nginx，', '再看下\n错误日志', 12, 12)
    expect(r.value).toBe('帮我检查 nginx，再看下 错误日志')
    expect(r.caret).toBe(r.value.length)
  })

  it('替换选区、越界位置钳制、超过上限截断', () => {
    expect(insertQuickText('abcdef', 'X', 1, 3)).toEqual({ value: 'aXdef', caret: 2 })
    expect(insertQuickText('abc', 'Y', 99, 99)).toEqual({ value: 'abcY', caret: 4 })
    expect(insertQuickText('abc', 'Z', -5, 0).value).toBe('Zabc')
    const capped = insertQuickText('12345', 'abcde', 5, 5, 7)
    expect(capped).toEqual({ value: '12345ab', caret: 7 })
  })
})

describe('applyQuickVoice', () => {
  it('发送口令插入正文并给出待提交内容', () => {
    expect(applyQuickVoice('', '检查磁盘', 'send', 0, 0)).toEqual({ value: '检查磁盘', caret: 4, submit: '检查磁盘' })
    expect(applyQuickVoice('旧内容', '补充', 'send', 2, 2)).toEqual({ value: '旧内补充容', caret: 4, submit: '旧内补充容' })
  })

  it('只说发送：提交已有草稿且不改动选区', () => {
    expect(applyQuickVoice('旧草稿', '', 'send', 1, 3)).toEqual({ value: '旧草稿', caret: 1, submit: '旧草稿' })
    expect(applyQuickVoice('   ', '', 'send', 0, 0).submit).toBeNull()
  })

  it('换行与普通插入不提交，换行按单行输入压平', () => {
    expect(applyQuickVoice('', '第一段', 'newline', 0, 0).submit).toBeNull()
    expect(applyQuickVoice('', '第一段', 'newline', 0, 0).value).toBe('第一段')
    expect(applyQuickVoice('', '第一段', 'insert', 0, 0)).toEqual({ value: '第一段', caret: 3, submit: null })
  })
})

describe('levelTone', () => {
  it('>90 红、>75 黄，其余不高亮', () => {
    expect(levelTone(undefined)).toBeUndefined()
    expect(levelTone(75)).toBeUndefined()
    expect(levelTone(76)).toBe('warn')
    expect(levelTone(90)).toBe('warn')
    expect(levelTone(90.1)).toBe('danger')
  })
})
