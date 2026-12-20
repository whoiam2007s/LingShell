import { describe, it, expect } from 'vitest'
import { normalizeOcrText, parseWinOcrOutput, pickTesseractLang } from './index.js'

describe('OCR 文本整理', () => {
  it('去掉中文/全角字符之间的空格，保留英文单词间空格', () => {
    expect(normalizeOcrText('你 好 世 界')).toBe('你好世界')
    expect(normalizeOcrText('hello world\n你 好， 世 界')).toBe('hello world\n你好，世界')
    expect(normalizeOcrText('  a  b  \r\n\r\n\r\n c ')).toBe('a  b\n\n c')
  })
})

describe('Windows OCR 输出解析', () => {
  it('成功结果整理文本', () => {
    const r = parseWinOcrOutput('{"ok":true,"text":"你 好\\nhello world","provider":"windows-ocr:zh-Hans-CN"}')
    expect(r).toMatchObject({ ok: true, text: '你好\nhello world', provider: 'windows-ocr:zh-Hans-CN' })
  })
  it('无语言包返回 NO_OCR_LANG，失败返回 OCR_FAILED', () => {
    expect(parseWinOcrOutput('{"ok":false,"error":"NO_OCR_LANG"}')).toMatchObject({ ok: false, error: 'NO_OCR_LANG' })
    expect(parseWinOcrOutput('{"ok":false,"error":"OCR_FAILED","detail":"boom"}')).toMatchObject({ ok: false, error: 'OCR_FAILED', detail: 'boom' })
    expect(parseWinOcrOutput('not json')).toMatchObject({ ok: false, error: 'OCR_FAILED' })
  })
})

describe('tesseract 语言选择', () => {
  it('优先 chi_sim+eng，其次单个可用语言', () => {
    expect(pickTesseractLang('List of available languages (3):\neng\nchi_sim\nosd\n')).toBe('chi_sim+eng')
    expect(pickTesseractLang('List of available languages (2):\neng\nosd\n')).toBe('eng')
    expect(pickTesseractLang('List of available languages (1):\nosd\n')).toBe('osd')
    expect(pickTesseractLang('List of available languages (0):\n')).toBeNull()
  })
})
