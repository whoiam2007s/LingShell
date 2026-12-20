import { describe, it, expect, afterAll } from 'vitest'
import { disposeOcr, recognizeImage } from './index.js'

// 系统 OCR 真实图片验证（默认跳过；手动跑：
//   LINGSHELL_OCR_REAL=1 LINGSHELL_OCR_IMAGE=<png 路径> pnpm --filter @lingshell/desktop test -- src/main/ocr/ocr.real.test.ts ）
const IMG = process.env.LINGSHELL_OCR_IMAGE
const RUN = process.env.LINGSHELL_OCR_REAL === '1' && !!IMG && process.platform === 'win32'

describe.skipIf(!RUN)('系统 OCR（真实图片）', () => {
  afterAll(() => disposeOcr())
  it('能识别图片文字', async () => {
    const t0 = Date.now()
    const r = await recognizeImage(IMG!)
    const t1 = Date.now()
    const r2 = await recognizeImage(IMG!)
    const t2 = Date.now()
    if (process.env.LINGSHELL_OCR_DEBUG === '1') {
      console.log(`[ocr] first=${t1 - t0}ms second=${t2 - t1}ms provider=${r.provider ?? ''}\n${r.text.slice(0, 600)}`)
    }
    expect(r.ok, `${r.error ?? ''} ${r.detail ?? ''}`).toBe(true)
    expect(r.text.length).toBeGreaterThan(0)
    expect(r2.ok, `${r2.error ?? ''} ${r2.detail ?? ''}`).toBe(true)
    expect(r2.text).toBe(r.text)
  }, 40000)
})
