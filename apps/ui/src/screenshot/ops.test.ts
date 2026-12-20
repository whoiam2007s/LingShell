import { describe, it, expect } from 'vitest'
import { formatColor, hitOpIndex, isTransparent, layoutText, opBounds, scaleOpToBounds, shiftOp, textWidth, type Op } from './ops.js'

describe('截图标注命中测试', () => {
  const rect: Op = { kind: 'rect', x: 10, y: 10, w: 100, h: 60, color: '#f00' }
  const arrow: Op = { kind: 'arrow', x1: 200, y1: 200, x2: 300, y2: 200, color: '#f00' }
  const text: Op = { kind: 'text', x: 50, y: 120, text: '你好 ab', color: '#fff', size: 20 }
  const magnifier: Op = { kind: 'magnifier', x: 400, y: 300, w: 150, h: 150, zoom: 3, color: 'transparent' }

  it('矩形按外框命中', () => {
    expect(hitOpIndex([rect], { x: 50, y: 40 })).toBe(0)
    expect(hitOpIndex([rect], { x: 300, y: 300 })).toBe(-1)
  })

  it('箭头按线段附近 8px 命中，而不是整个外接矩形', () => {
    expect(hitOpIndex([arrow], { x: 250, y: 203 })).toBe(0)
    expect(hitOpIndex([arrow], { x: 250, y: 230 })).toBe(-1)
  })

  it('文字按估算宽度命中', () => {
    expect(opBounds(text)).toMatchObject({ x: 50, y: 120, h: 25 })
    expect(opBounds(text).w).toBeCloseTo(textWidth('你好 ab', 20))
    expect(hitOpIndex([text], { x: 60, y: 130 })).toBe(0)
    expect(hitOpIndex([text], { x: 400, y: 130 })).toBe(-1)
  })

  it('文字永远在最上层命中，即使矩形在文字之后创建', () => {
    const bgRect: Op = { kind: 'rect', x: 40, y: 110, w: 200, h: 80, color: '#f00' }
    // 文字在数组前面、矩形遮挡在上：命中仍应先选文字
    expect(hitOpIndex([text, bgRect], { x: 60, y: 130 })).toBe(0)
    // 矩形区域内但不在文字上的位置仍命中矩形
    expect(hitOpIndex([text, bgRect], { x: 220, y: 170 })).toBe(1)
    // 文字在数组末尾也优先命中文字
    expect(hitOpIndex([bgRect, text], { x: 60, y: 130 })).toBe(1)
  })

  it('文字自动换行与手动换行', () => {
    const lines = layoutText('abcdefghij', 10, 30)
    expect(lines.length).toBeGreaterThan(1)
    expect(lines.join('')).toBe('abcdefghij')
    expect(layoutText('ab\ncd', 10)).toEqual(['ab', 'cd'])
    const wrapped: Op = { kind: 'text', x: 0, y: 0, text: 'abcdefghij', color: '#fff', size: 10, wrap: 30 }
    expect(opBounds(wrapped).h).toBeGreaterThanOrEqual(25)
    expect(opBounds(wrapped).w).toBe(30)
  })

  it('直线、画笔与模糊的包围盒和命中', () => {
    const line: Op = { kind: 'line', x1: 0, y1: 0, x2: 100, y2: 0, color: '#f00' }
    expect(hitOpIndex([line], { x: 50, y: 4 })).toBe(0)
    expect(hitOpIndex([line], { x: 50, y: 20 })).toBe(-1)
    expect(shiftOp(line, 2, 3)).toMatchObject({ x1: 2, y1: 3, x2: 102, y2: 3 })
    const brush: Op = { kind: 'brush', points: [{ x: 0, y: 50 }, { x: 40, y: 50 }], color: '#f00', lw: 4 }
    expect(hitOpIndex([brush], { x: 20, y: 52 })).toBe(0)
    expect(opBounds(brush)).toMatchObject({ x: 0, y: 50, w: 40, h: 0 })
    const blur: Op = { kind: 'blur', x: 10, y: 10, w: 80, h: 40, radius: 12 }
    expect(opBounds(blur)).toEqual({ x: 10, y: 10, w: 80, h: 40 })
    expect(hitOpIndex([blur], { x: 50, y: 30 })).toBe(0)
  })

  it('放大镜按镜框命中且可整体移动', () => {
    expect(hitOpIndex([magnifier], { x: 450, y: 350 })).toBe(0)
    expect(hitOpIndex([magnifier], { x: 100, y: 100 })).toBe(-1)
    expect(shiftOp(magnifier, 5, -5)).toMatchObject({ x: 405, y: 295, w: 150, h: 150 })
  })

  it('高亮笔与序号标记的包围盒与命中', () => {
    const hl: Op = { kind: 'highlight', points: [{ x: 10, y: 10 }, { x: 60, y: 30 }], color: '#ff0', lw: 3 }
    expect(opBounds(hl)).toEqual({ x: 10, y: 10, w: 50, h: 20 })
    expect(hitOpIndex([hl], { x: 30, y: 25 })).toBe(0)
    expect(shiftOp(hl, 5, 5)).toMatchObject({ points: [{ x: 15, y: 15 }, { x: 65, y: 35 }] })
    const num: Op = { kind: 'number', x: 100, y: 100, n: 1, size: 28, color: '#f00' }
    expect(opBounds(num)).toEqual({ x: 86, y: 86, w: 28, h: 28 })
    expect(hitOpIndex([num], { x: 100, y: 100 })).toBe(0)
  })

  it('重叠时命中最后绘制（最上层）的那个', () => {
    const top: Op = { kind: 'ellipse', x: 40, y: 30, w: 30, h: 30, color: '#0f0' }
    expect(hitOpIndex([rect, top], { x: 50, y: 40 })).toBe(1)
  })

  it('shiftOp 平移矩形与箭头', () => {
    expect(shiftOp(rect, 5, -3)).toMatchObject({ x: 15, y: 7 })
    expect(shiftOp(arrow, 1, 2)).toMatchObject({ x1: 201, y1: 202, x2: 301, y2: 202 })
  })

  it('scaleOpToBounds 缩放矩形、文字与箭头', () => {
    const from = { x: 0, y: 0, w: 100, h: 100 }
    const to = { x: 50, y: 50, w: 200, h: 200 }
    expect(scaleOpToBounds(rect, from, { x: 10, y: 20, w: 200, h: 120 })).toMatchObject({ x: 10, y: 20, w: 200, h: 120 })
    expect(scaleOpToBounds(text, from, to)).toMatchObject({ x: 50, y: 50, size: 40 })
    expect(scaleOpToBounds(arrow, from, to)).toMatchObject({ x1: 450, y1: 450, x2: 650, y2: 450 })
  })
})

describe('像素颜色格式化与透明色', () => {
  it('HEX / RGB / HSL', () => {
    expect(formatColor(255, 69, 58, 'hex')).toBe('#FF453A')
    expect(formatColor(255, 69, 58, 'rgb')).toBe('rgb(255, 69, 58)')
    expect(formatColor(255, 255, 255, 'hsl')).toBe('hsl(0, 0%, 100%)')
    expect(formatColor(0, 0, 0, 'hsl')).toBe('hsl(0, 0%, 0%)')
    expect(formatColor(255, 0, 0, 'hsl')).toBe('hsl(0, 100%, 50%)')
    expect(formatColor(0, 255, 0, 'hsl')).toBe('hsl(120, 100%, 50%)')
    expect(formatColor(0, 0, 255, 'hsl')).toBe('hsl(240, 100%, 50%)')
  })

  it('透明色判定', () => {
    expect(isTransparent('transparent')).toBe(true)
    expect(isTransparent('rgba(0,0,0,0)')).toBe(true)
    expect(isTransparent('#ff453a')).toBe(false)
  })
})
