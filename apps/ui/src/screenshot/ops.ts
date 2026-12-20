// 截图标注的几何/颜色工具：形状/文字/放大镜/高亮/序号的外接矩形、命中测试、整体平移、缩放、像素颜色格式化。纯函数，便于单测。
export type Rect = { x: number; y: number; w: number; h: number }
export type Point = { x: number; y: number }
export type ColorFormat = 'hex' | 'rgb' | 'hsl'
export type Op =
  | { kind: 'rect'; x: number; y: number; w: number; h: number; color: string; lw?: number; round?: boolean }
  | { kind: 'ellipse'; x: number; y: number; w: number; h: number; color: string; lw?: number }
  | { kind: 'mosaic'; x: number; y: number; w: number; h: number; cell?: number }
  | { kind: 'blur'; x: number; y: number; w: number; h: number; radius?: number }
  | { kind: 'arrow'; x1: number; y1: number; x2: number; y2: number; color: string; lw?: number }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; color: string; lw?: number }
  | { kind: 'brush'; points: Point[]; color: string; lw?: number }
  | { kind: 'text'; x: number; y: number; text: string; color: string; size: number; weight?: number; wrap?: number; align?: 'left' | 'center' | 'right'; bg?: boolean }
  | { kind: 'magnifier'; x: number; y: number; w: number; h: number; zoom: number; color: string; lw?: number; shape?: 'rect' | 'circle' }
  | { kind: 'highlight'; points: Point[]; color: string; lw?: number }
  | { kind: 'number'; x: number; y: number; n: number; size: number; color: string; variant?: 'solid' | 'outline' }

export const FONT_FAMILY = '"Segoe UI", "Microsoft YaHei", sans-serif'
export const textFont = (size: number, weight = 600) => `${weight} ${size}px ${FONT_FAMILY}`

export const isTransparent = (c: string) => c === 'transparent' || c === 'rgba(0,0,0,0)'

/** 把 0–255 的 RGB 格式化成选定的文本格式 */
export const formatColor = (r: number, g: number, b: number, format: ColorFormat): string => {
  if (format === 'hex') {
    const hx = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
    return `#${hx(r)}${hx(g)}${hx(b)}`.toUpperCase()
  }
  if (format === 'rgb') return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`
  const rn = r / 255, gn = g / 255, bn = b / 255
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  let h = 0, s = 0
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0)
    else if (max === gn) h = (bn - rn) / d + 2
    else h = (rn - gn) / d + 4
    h *= 60
  }
  return `hsl(${Math.round(h) % 360}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`
}

export const shiftOp = (o: Op, dx: number, dy: number): Op => {
  if (o.kind === 'arrow' || o.kind === 'line') return { ...o, x1: o.x1 + dx, y1: o.y1 + dy, x2: o.x2 + dx, y2: o.y2 + dy }
  if (o.kind === 'highlight' || o.kind === 'brush') return { ...o, points: o.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) }
  return { ...o, x: o.x + dx, y: o.y + dy }
}

// 文字宽度按字符粗估（中文全角 1em、西文约 0.56em），用于命中框与自动换行
export const textWidth = (text: string, size: number): number => {
  let w = 0
  for (const ch of text) w += (ch.codePointAt(0) ?? 0) > 0x2e80 ? 1 : 0.56
  return w * size
}

/** 按最大宽度（wrap）把文字拆成多行：保留手动换行，超宽自动折行 */
export const layoutText = (text: string, size: number, wrap?: number): string[] => {
  const out: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    if (!wrap || wrap <= 0) { out.push(raw); continue }
    let line = ''
    let lineW = 0
    for (const ch of raw) {
      const cw = ((ch.codePointAt(0) ?? 0) > 0x2e80 ? 1 : 0.56) * size
      if (line && lineW + cw > wrap) { out.push(line); line = ch; lineW = cw }
      else { line += ch; lineW += cw }
    }
    out.push(line)
  }
  return out.length ? out : ['']
}

export const textBlockBounds = (text: string, size: number, wrap?: number): { w: number; h: number; lines: string[] } => {
  const lines = layoutText(text, size, wrap)
  const maxW = Math.max(...lines.map((l) => textWidth(l, size)), 0)
  return { w: wrap ? Math.min(wrap, maxW) : maxW, h: lines.length * size * 1.25, lines }
}

export const opBounds = (op: Op): Rect => {
  if (op.kind === 'arrow' || op.kind === 'line') {
    return { x: Math.min(op.x1, op.x2), y: Math.min(op.y1, op.y2), w: Math.abs(op.x2 - op.x1), h: Math.abs(op.y2 - op.y1) }
  }
  if (op.kind === 'text') {
    const b = textBlockBounds(op.text, op.size, op.wrap)
    // 有换行宽度时，选框按文字块宽度显示（方便左右拖拽调整宽度），高度随换行自动变化
    return { x: op.x, y: op.y, w: op.wrap && op.wrap > 0 ? op.wrap : b.w, h: b.h }
  }
  if (op.kind === 'number') {
    return { x: op.x - op.size / 2, y: op.y - op.size / 2, w: op.size, h: op.size }
  }
  if (op.kind === 'highlight' || op.kind === 'brush') {
    if (!op.points.length) return { x: 0, y: 0, w: 0, h: 0 }
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
    for (const p of op.points) { x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y); x2 = Math.max(x2, p.x); y2 = Math.max(y2, p.y) }
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
  }
  return { x: op.x, y: op.y, w: op.w, h: op.h }
}

/** 把一个标注从原外接矩形缩放到新外接矩形（控制点缩放单个标注用） */
export const scaleOpToBounds = (op: Op, from: Rect, to: Rect): Op => {
  const mapX = (x: number) => (from.w > 0 ? to.x + ((x - from.x) / from.w) * to.w : to.x)
  const mapY = (y: number) => (from.h > 0 ? to.y + ((y - from.y) / from.h) * to.h : to.y)
  if (op.kind === 'arrow' || op.kind === 'line') {
    return { ...op, x1: mapX(op.x1), y1: mapY(op.y1), x2: mapX(op.x2), y2: mapY(op.y2) }
  }
  if (op.kind === 'highlight' || op.kind === 'brush') {
    return { ...op, points: op.points.map((p) => ({ x: mapX(p.x), y: mapY(p.y) })) }
  }
  if (op.kind === 'text') {
    const s = from.h > 0 ? to.h / from.h : 1
    return { ...op, x: to.x, y: to.y, size: Math.max(8, Math.min(200, Math.round(op.size * s))) }
  }
  if (op.kind === 'number') {
    const s = from.w > 0 ? to.w / from.w : 1
    return { ...op, x: to.x + to.w / 2, y: to.y + to.h / 2, size: Math.max(12, Math.round(op.size * s)) }
  }
  return { ...op, x: to.x, y: to.y, w: Math.max(2, to.w), h: Math.max(2, to.h) }
}

const distToSegment = (p: Point, x1: number, y1: number, x2: number, y2: number): number => {
  const dx = x2 - x1, dy = y2 - y1
  const len2 = dx * dx + dy * dy
  if (len2 === 0) return Math.hypot(p.x - x1, p.y - y1)
  const t = Math.max(0, Math.min(1, ((p.x - x1) * dx + (p.y - y1) * dy) / len2))
  return Math.hypot(p.x - (x1 + t * dx), p.y - (y1 + t * dy))
}

/** 命中测试：返回最上层（最后绘制）的标注下标；没命中返回 -1 */
export const hitOpIndex = (ops: Op[], p: Point): number => {
  // 文字始终显示在最上层，命中测试也优先文字（从上层文字开始），再命中其他标注
  for (let pass = 0; pass < 2; pass++) {
    const wantText = pass === 0
    for (let i = ops.length - 1; i >= 0; i--) {
      const o = ops[i]!
      if ((o.kind === 'text') !== wantText) continue
      if (o.kind === 'arrow' || o.kind === 'line') {
        if (distToSegment(p, o.x1, o.y1, o.x2, o.y2) <= 8) return i
        continue
      }
      if (o.kind === 'brush' && o.points.length > 1) {
        const lim = (o.lw ?? 3) + 4
        for (let k = 1; k < o.points.length; k++) {
          const a = o.points[k - 1]!, c = o.points[k]!
          if (distToSegment(p, a.x, a.y, c.x, c.y) <= lim) return i
        }
        continue
      }
      const b = opBounds(o), pad = 4
      if (p.x >= b.x - pad && p.x <= b.x + b.w + pad && p.y >= b.y - pad && p.y <= b.y + b.h + pad) return i
    }
  }
  return -1
}
