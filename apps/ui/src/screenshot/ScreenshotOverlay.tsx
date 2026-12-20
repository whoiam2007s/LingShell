// 系统截图覆盖层：画布显示该显示器的截图；支持框选、悬停/点击选窗口、边界吸附、选区调整、标注（矩形/椭圆/箭头/直线/画笔/文字/马赛克/模糊/放大镜/高亮/序号）、
// 多选与层级/复制粘贴、精确选区、导出格式与质量、贴图置顶、OCR 识别并插入输入框、快捷键帮助、工具栏折叠。
// 坐标统一用该显示器的 DIP/CSS 逻辑坐标（init.width × init.height）；导出时按原图像素比例裁切并绘制标注。
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  AlignCenter, AlignLeft, AlignRight, ArrowUpRight, Check, ChevronDown, ChevronUp, ChevronsDown, ChevronsUp,
  Circle, ClipboardPaste, Copy, GripVertical, Grid3x3, Hash, Haze, HelpCircle, Highlighter, Minus, MousePointer2,
  Paintbrush, Pin, Redo2, ScanText, Settings2, Square, Type, Undo2, X, ZoomIn,
} from 'lucide-react'
import { tr } from '@lingshell/shared/i18n'
import type { ScreenshotOverlayInit, ScreenshotPrefs, ScreenshotRect, ScreenshotWindowRect } from '@lingshell/shared/protocol'
import { FONT_FAMILY, formatColor, hitOpIndex, isTransparent, layoutText, opBounds, scaleOpToBounds, shiftOp, textFont, textWidth, type ColorFormat, type Op, type Point, type Rect } from './ops.js'

type Tool = 'select' | 'rect' | 'ellipse' | 'arrow' | 'line' | 'brush' | 'text' | 'mosaic' | 'blur' | 'magnifier' | 'highlight' | 'number'
type Handle = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'se' | 'sw'

type View = { scale: number; tx: number; ty: number }
type Snap = { ops: Op[]; sel: Rect | null }
type ExportFormat = 'png' | 'jpeg' | 'webp'
type TextAlign = 'left' | 'center' | 'right'

type OcrReply = { ok: boolean; text: string; error?: string }
type ShotAPI = {
  onInit(h: (init: ScreenshotOverlayInit) => void): () => void
  onReset(h: () => void): () => void
  send(channel: string, ...args: unknown[]): void
  ocr(dataUrl: string, lang?: string): Promise<OcrReply>
  ocrLanguages(): Promise<string[]>
  copyText(text: string): void
  insertText(text: string, mode?: 'insert' | 'attach'): void
}
const shot = (typeof window !== 'undefined' ? (window as unknown as { shotAPI?: ShotAPI }).shotAPI : undefined)

const COLORS = ['#ff453a', '#ff9f0a', '#ffd60a', '#30d158', '#0a84ff', '#ffffff', '#111111', 'transparent']
const TRANSPARENT_BG = 'linear-gradient(45deg, #9ca3af 25%, transparent 25%, transparent 75%, #9ca3af 75%), linear-gradient(45deg, #9ca3af 25%, #374151 25%, #374151 75%, #9ca3af 75%)'
const WIDTHS = [1, 2, 3, 4, 6, 8]
const TEXT_SIZES = [12, 16, 20, 28, 36, 48]
const TEXT_WEIGHTS = [400, 600, 700]
const STROKE_KINDS: Op['kind'][] = ['rect', 'ellipse', 'arrow', 'line', 'brush', 'magnifier', 'highlight']
const LENS_ZOOMS = [2, 3, 5]
const MOSAIC_CELLS = [6, 12, 18, 24, 32]
const BLUR_RADII = [4, 8, 12, 16, 24]
const LENS = 150
const TEXT_WRAP = 500
const SNAP = 8
/** 跟随当前界面主题的强调色（--color-accent） */
const themeAccent = () => {
  try { return getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim() || '#2dd4bf' } catch { return '#2dd4bf' }
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
const normRect = (x1: number, y1: number, x2: number, y2: number): Rect => ({ x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) })
const inside = (r: Rect, p: Point) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h
const rectsIntersect = (a: Rect, b: Rect) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
const unionBounds = (ops: Op[]): Rect => {
  if (!ops.length) return { x: 0, y: 0, w: 0, h: 0 }
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
  for (const o of ops) {
    const b = opBounds(o)
    x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y); x2 = Math.max(x2, b.x + b.w); y2 = Math.max(y2, b.y + b.h)
  }
  return { x: x1, y: y1, w: Math.max(0, x2 - x1), h: Math.max(0, y2 - y1) }
}
const CURSOR_OF_HANDLE: Record<Handle, string> = {
  n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
  nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
}

const isLightColor = (c: string): boolean => {
  const m = /^#([0-9a-f]{6})$/i.exec(c)
  if (!m) return false
  const n = parseInt(m[1]!, 16)
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) > 160
}
const recolorOp = (op: Op, color: string): Op => (op.kind === 'mosaic' || op.kind === 'blur' ? op : { ...op, color })
const rewidthOp = (op: Op, lw: number): Op =>
  op.kind === 'rect' || op.kind === 'ellipse' || op.kind === 'arrow' || op.kind === 'line' || op.kind === 'brush' || op.kind === 'magnifier' || op.kind === 'highlight'
    ? { ...op, lw } : op

const drawOp = (ctx: CanvasRenderingContext2D, op: Op, base: HTMLCanvasElement, sx: number, sy: number) => {
  ctx.save()
  if (op.kind === 'mosaic') {
    const cell = op.cell ?? 12
    const tw = Math.max(1, Math.round(op.w / cell)), th = Math.max(1, Math.round(op.h / cell))
    const tmp = document.createElement('canvas'); tmp.width = tw; tmp.height = th
    const tg = tmp.getContext('2d')
    if (tg) {
      tg.imageSmoothingEnabled = true
      tg.drawImage(base, op.x * sx, op.y * sy, op.w * sx, op.h * sy, 0, 0, tw, th)
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(tmp, op.x, op.y, op.w, op.h)
    }
    ctx.restore(); return
  }
  if (op.kind === 'blur') {
    const r = op.radius ?? 10
    ctx.beginPath(); ctx.rect(op.x, op.y, op.w, op.h); ctx.clip()
    ctx.filter = `blur(${r}px)`
    ctx.drawImage(base, 0, 0, base.width / sx, base.height / sy)
    ctx.filter = 'none'
    ctx.restore(); return
  }
  if (op.kind === 'magnifier') {
    // 放大镜：以镜框中心为源中心取 1/zoom 区域，放大填满镜框；支持矩形 / 圆形镜片，边框支持透明色
    const cx = (op.x + op.w / 2) * sx, cy = (op.y + op.h / 2) * sy
    const sw = (op.w / op.zoom) * sx, sh = (op.h / op.zoom) * sy
    const l = cx - sw / 2, t = cy - sh / 2, r = cx + sw / 2, b = cy + sh / 2
    const cl = Math.max(0, l), ct = Math.max(0, t), cr = Math.min(base.width, r), cb = Math.min(base.height, b)
    const circle = op.shape === 'circle'
    ctx.save()
    if (circle) { ctx.beginPath(); ctx.ellipse(op.x + op.w / 2, op.y + op.h / 2, op.w / 2, op.h / 2, 0, 0, Math.PI * 2); ctx.clip() }
    else { ctx.beginPath(); ctx.rect(op.x, op.y, op.w, op.h); ctx.clip() }
    if (sw > 0 && sh > 0 && cr > cl && cb > ct) {
      const tmp = document.createElement('canvas')
      tmp.width = Math.max(1, Math.round(cr - cl)); tmp.height = Math.max(1, Math.round(cb - ct))
      const tg = tmp.getContext('2d')
      if (tg) {
        tg.drawImage(base, cl, ct, cr - cl, cb - ct, 0, 0, tmp.width, tmp.height)
        const fx0 = (cl - l) / sw, fy0 = (ct - t) / sh, fx1 = (cr - l) / sw, fy1 = (cb - t) / sh
        ctx.imageSmoothingEnabled = true
        ctx.drawImage(tmp, op.x + op.w * fx0, op.y + op.h * fy0, op.w * (fx1 - fx0), op.h * (fy1 - fy0))
      }
    }
    ctx.restore()
    if (!isTransparent(op.color)) {
      ctx.strokeStyle = op.color
      ctx.lineWidth = op.lw ?? 3
      if (circle) { ctx.beginPath(); ctx.ellipse(op.x + op.w / 2, op.y + op.h / 2, op.w / 2, op.h / 2, 0, 0, Math.PI * 2); ctx.stroke() }
      else ctx.strokeRect(op.x, op.y, op.w, op.h)
    }
    ctx.restore(); return
  }
  if (op.kind === 'text') {
    const lines = layoutText(op.text, op.size, op.wrap)
    const lineH = op.size * 1.25
    ctx.font = textFont(op.size, op.weight ?? 600)
    ctx.textBaseline = 'top'
    ctx.lineJoin = 'round'
    const widths = lines.map((l) => ctx.measureText(l).width)
    const blockW = op.wrap ?? Math.max(0, ...widths)
    const blockH = lines.length * lineH
    if (op.bg) {
      ctx.fillStyle = 'rgba(0,0,0,0.55)'
      ctx.fillRect(op.x - 4, op.y - 2, blockW + 8, blockH + 4)
    }
    const align = op.align ?? 'left'
    lines.forEach((line, i) => {
      const dx = align === 'center' ? (blockW - (widths[i] ?? 0)) / 2 : align === 'right' ? blockW - (widths[i] ?? 0) : 0
      const yy = op.y + i * lineH
      if (!isTransparent(op.color)) {
        ctx.lineWidth = Math.max(2, op.size * 0.12)
        ctx.strokeStyle = 'rgba(0,0,0,0.55)'
        ctx.strokeText(line, op.x + dx, yy)
        ctx.fillStyle = op.color
        ctx.fillText(line, op.x + dx, yy)
      }
    })
    ctx.restore(); return
  }
  if (isTransparent(op.color)) { ctx.restore(); return }
  if (op.kind === 'highlight') {
    ctx.globalAlpha = 0.35
    ctx.strokeStyle = op.color
    ctx.lineWidth = (op.lw ?? 3) * 3
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    op.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
    if (op.points.length === 1) ctx.lineTo(op.points[0]!.x + 0.1, op.points[0]!.y + 0.1)
    ctx.stroke()
    ctx.restore(); return
  }
  if (op.kind === 'brush') {
    ctx.strokeStyle = op.color
    ctx.lineWidth = op.lw ?? 3
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    op.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
    if (op.points.length === 1) ctx.lineTo(op.points[0]!.x + 0.1, op.points[0]!.y + 0.1)
    ctx.stroke()
    ctx.restore(); return
  }
  if (op.kind === 'number') {
    const r = op.size / 2
    const outline = op.variant === 'outline'
    ctx.beginPath(); ctx.arc(op.x, op.y, r, 0, Math.PI * 2)
    if (outline) {
      ctx.fillStyle = 'rgba(15,18,25,0.72)'; ctx.fill()
      ctx.lineWidth = Math.max(1.5, r * 0.12); ctx.strokeStyle = op.color; ctx.stroke()
      ctx.fillStyle = op.color
    } else {
      ctx.fillStyle = op.color; ctx.fill()
      ctx.lineWidth = Math.max(1.5, r * 0.08); ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.stroke()
      ctx.fillStyle = isLightColor(op.color) ? '#111111' : '#ffffff'
    }
    ctx.font = textFont(Math.max(10, Math.round(op.size * 0.55)), 700)
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.fillText(String(op.n), op.x, op.y + 0.5)
    ctx.restore(); return
  }
  ctx.strokeStyle = op.color
  ctx.fillStyle = op.color
  ctx.lineWidth = op.lw ?? 3
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  if (op.kind === 'rect') {
    if (op.round) {
      const r = Math.min(14, op.w / 4, op.h / 4)
      ctx.beginPath()
      if (typeof ctx.roundRect === 'function') ctx.roundRect(op.x, op.y, op.w, op.h, r)
      else ctx.rect(op.x, op.y, op.w, op.h)
      ctx.stroke()
    } else {
      ctx.strokeRect(op.x, op.y, op.w, op.h)
    }
  } else if (op.kind === 'ellipse') {
    ctx.beginPath()
    ctx.ellipse(op.x + op.w / 2, op.y + op.h / 2, op.w / 2, op.h / 2, 0, 0, Math.PI * 2)
    ctx.stroke()
  } else if (op.kind === 'line') {
    if (Math.hypot(op.x2 - op.x1, op.y2 - op.y1) >= 1) { ctx.beginPath(); ctx.moveTo(op.x1, op.y1); ctx.lineTo(op.x2, op.y2); ctx.stroke() }
  } else if (op.kind === 'arrow') {
    const dx = op.x2 - op.x1, dy = op.y2 - op.y1
    const len = Math.hypot(dx, dy)
    if (len >= 1) {
      const a = Math.atan2(dy, dx)
      const head = Math.min(18, Math.max(10, len * 0.25))
      ctx.beginPath(); ctx.moveTo(op.x1, op.y1); ctx.lineTo(op.x2, op.y2); ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(op.x2, op.y2)
      ctx.lineTo(op.x2 - head * Math.cos(a - Math.PI / 6), op.y2 - head * Math.sin(a - Math.PI / 6))
      ctx.moveTo(op.x2, op.y2)
      ctx.lineTo(op.x2 - head * Math.cos(a + Math.PI / 6), op.y2 - head * Math.sin(a + Math.PI / 6))
      ctx.stroke()
    }
  }
  ctx.restore()
}

const handlePoints = (r: Rect): { h: Handle; x: number; y: number }[] => [
  { h: 'nw', x: r.x, y: r.y }, { h: 'n', x: r.x + r.w / 2, y: r.y }, { h: 'ne', x: r.x + r.w, y: r.y },
  { h: 'e', x: r.x + r.w, y: r.y + r.h / 2 }, { h: 'se', x: r.x + r.w, y: r.y + r.h }, { h: 's', x: r.x + r.w / 2, y: r.y + r.h },
  { h: 'sw', x: r.x, y: r.y + r.h }, { h: 'w', x: r.x, y: r.y + r.h / 2 },
]

const handleAt = (r: Rect, p: Point, tol = 10): Handle | null => {
  for (const q of handlePoints(r)) if (Math.hypot(q.x - p.x, q.y - p.y) <= tol) return q.h
  return null
}

const resizeRect = (r: Rect, h: Handle, p: Point): Rect => {
  let l = r.x, t = r.y, rr = r.x + r.w, b = r.y + r.h
  if (h.includes('w')) l = p.x
  if (h.includes('e')) rr = p.x
  if (h.includes('n')) t = p.y
  if (h.includes('s')) b = p.y
  let next = normRect(l, t, rr, b)
  if (next.w < 4) next = { ...next, w: 4 }
  if (next.h < 4) next = { ...next, h: 4 }
  return next
}

const snapRect = (r: Rect, init: ScreenshotOverlayInit): Rect => {
  const W = init.width, H = init.height
  const xs = [0, W], ys = [0, H]
  for (const w of init.windows) { xs.push(w.x, w.x + w.width); ys.push(w.y, w.y + w.height) }
  const snap = (v: number, lines: number[]) => {
    let best = v, d = SNAP + 0.01
    for (const line of lines) { const diff = Math.abs(v - line); if (diff < d) { d = diff; best = line } }
    return best
  }
  let l = snap(r.x, xs), rr = snap(r.x + r.w, xs)
  let t = snap(r.y, ys), b = snap(r.y + r.h, ys)
  if (rr - l < 4) { l = r.x; rr = r.x + r.w }
  if (b - t < 4) { t = r.y; b = r.y + r.h }
  l = clamp(l, 0, W); rr = clamp(rr, 0, W); t = clamp(t, 0, H); b = clamp(b, 0, H)
  return { x: Math.min(l, rr), y: Math.min(t, b), w: Math.max(4, Math.abs(rr - l)), h: Math.max(4, Math.abs(b - t)) }
}

type Drag =
  | { kind: 'new'; x: number; y: number; moved: boolean; prevSel: Rect | null; before: Snap }
  | { kind: 'move'; x: number; y: number; orig: Rect; origOps: Op[]; moved: boolean; before: Snap }
  | { kind: 'resize'; x: number; y: number; orig: Rect; handle: Handle; moved: boolean; before: Snap }
  | { kind: 'op'; x: number; y: number; op: Op; before: Snap }
  | { kind: 'opmove'; x: number; y: number; indices: number[]; origBounds: Rect; origOps: Op[]; moved: boolean; before: Snap }
  | { kind: 'opresize'; x: number; y: number; index: number; handle: Handle; orig: Op; origBounds: Rect; origOps: Op[]; moved: boolean; before: Snap }
  | { kind: 'free'; opKind: 'highlight' | 'brush'; x: number; y: number; points: Point[]; color: string; lw: number; before: Snap }
  | { kind: 'marquee'; x: number; y: number; moved: boolean }

export function ScreenshotOverlay() {
  const [init, setInit] = useState<ScreenshotOverlayInit | null>(null)
  const [ready, setReady] = useState(false)
  const [sel, setSelState] = useState<Rect | null>(null)
  const [ops, setOpsState] = useState<Op[]>([])
  const [selectedOps, setSelectedOpsState] = useState<number[]>([])
  const [draft, setDraftState] = useState<Op | null>(null)
  const [marquee, setMarquee] = useState<Rect | null>(null)
  const [hoverWin, setHoverWin] = useState<ScreenshotWindowRect | null>(null)
  const [creatingSel, setCreatingSel] = useState(false)
  const [tool, setTool] = useState<Tool>('select')
  const [color, setColor] = useState(COLORS[0]!)
  const [strokeWidth, setStrokeWidth] = useState(3)
  const [colorFormat, setColorFormat] = useState<ColorFormat>('hex')
  const [textSize, setTextSize] = useState(20)
  const [textWeight, setTextWeight] = useState(600)
  const [textAlign, setTextAlign] = useState<TextAlign>('left')
  const [textBg, setTextBg] = useState(false)
  const [rectRounded, setRectRounded] = useState(false)
  const [lensZoom, setLensZoom] = useState(3)
  const [lensShape, setLensShape] = useState<'rect' | 'circle'>('circle')
  const [mosaicCell, setMosaicCell] = useState(12)
  const [blurRadius, setBlurRadius] = useState(12)
  const [numberStart, setNumberStart] = useState(1)
  const [numberStyle, setNumberStyle] = useState<'solid' | 'outline'>('solid')
  const [exportFormat, setExportFormat] = useState<ExportFormat>('png')
  const [exportQuality, setExportQuality] = useState(0.92)
  const [exportRounded, setExportRounded] = useState(false)
  const [exportShadow, setExportShadow] = useState(false)
  const [exportWatermark, setExportWatermark] = useState('')
  const [collapsed, setCollapsed] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [ocrLang, setOcrLang] = useState('')
  const [ocrLangs, setOcrLangs] = useState<string[]>([])
  const [colorToast, setColorToast] = useState<string | null>(null)
  const [hoverInfo, setHoverInfo] = useState<{ x: number; y: number; r: number; g: number; b: number } | null>(null)
  const [lensPos, setLensPos] = useState<Point | null>(null)
  const [tbPos, setTbPos] = useState<{ x: number; y: number } | null>(null)
  const [textPos, setTextPos] = useState<Point | null>(null)
  const [editingOp, setEditingOp] = useState<number | null>(null)
  const [view, setView] = useState<View>({ scale: 1, tx: 0, ty: 0 })
  const [ocrOpen, setOcrOpen] = useState(false)
  const [ocrLoading, setOcrLoading] = useState(false)
  const [ocrText, setOcrText] = useState('')
  const [ocrError, setOcrError] = useState('')
  const [ocrCopied, setOcrCopied] = useState(false)
  const [error, setError] = useState('')
  const [cursor, setCursor] = useState('default')

  const stageRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<HTMLCanvasElement>(null)
  const baseRef = useRef<HTMLCanvasElement | null>(null)
  const loadedInitRef = useRef<ScreenshotOverlayInit | null>(null)
  const colorToastTimerRef = useRef<number | null>(null)
  const hoverRafRef = useRef<number | null>(null)
  const pendingHoverRef = useRef<Point | null>(null)
  const tbRef = useRef<HTMLDivElement>(null)
  const tbDragRef = useRef<{ dx: number; dy: number } | null>(null)
  const dragRef = useRef<Drag | null>(null)
  const panRef = useRef<{ sx: number; sy: number; rw: number; rh: number; orig: View } | null>(null)
  const spaceRef = useRef(false)
  const selRef = useRef<Rect | null>(null)
  const opsRef = useRef<Op[]>([])
  const selectedRef = useRef<number[]>([])
  const draftRef = useRef<Op | null>(null)
  const hoverRef = useRef<ScreenshotWindowRect | null>(null)
  const textPosRef = useRef<Point | null>(null)
  const textValRef = useRef('')
  const editRef = useRef<HTMLDivElement | null>(null)
  const editingRef = useRef<number | null>(null)
  const pastRef = useRef<Snap[]>([])
  const futureRef = useRef<Snap[]>([])
  const doneRef = useRef(false)
  const pinCacheRef = useRef<{ ops: Op[]; sel: Rect; dataUrl: string; width: number; height: number; logicalWidth: number; logicalHeight: number } | null>(null)
  const clipOpsRef = useRef<Op[]>([])
  const marqueeRef = useRef<Rect | null>(null)

  const setSel = (v: Rect | null) => { selRef.current = v; setSelState(v) }
  const setSelectedOps = (list: number[]) => {
    const next = [...new Set(list)].sort((a, b) => a - b)
    selectedRef.current = next; setSelectedOpsState(next)
  }
  const setOps = (v: Op[]) => {
    opsRef.current = v; setOpsState(v)
    const kept = selectedRef.current.filter((i) => i < v.length)
    if (kept.length !== selectedRef.current.length) setSelectedOps(kept)
  }
  const setDraft = (v: Op | null) => { draftRef.current = v; setDraftState(v) }
  const setHover = (v: ScreenshotWindowRect | null) => { hoverRef.current = v; setHoverWin(v) }
  const snapshot = (): Snap => ({ ops: opsRef.current, sel: selRef.current })
  const pushPast = (snap: Snap) => {
    pastRef.current.push(snap)
    if (pastRef.current.length > 100) pastRef.current.shift()
    futureRef.current = []
  }

  const applyPrefs = (p?: ScreenshotPrefs) => {
    if (!p) return
    // 工具不记忆偏好：每次打开截图都默认「选择」模式
    if (p.color && COLORS.includes(p.color)) setColor(p.color)
    if (typeof p.strokeWidth === 'number' && WIDTHS.includes(p.strokeWidth)) setStrokeWidth(p.strokeWidth)
    if (typeof p.textSize === 'number' && TEXT_SIZES.includes(p.textSize)) setTextSize(p.textSize)
    if (typeof p.textWeight === 'number' && TEXT_WEIGHTS.includes(p.textWeight)) setTextWeight(p.textWeight)
    if (p.textAlign === 'left' || p.textAlign === 'center' || p.textAlign === 'right') setTextAlign(p.textAlign)
    if (typeof p.textBg === 'boolean') setTextBg(p.textBg)
    if (typeof p.rectRounded === 'boolean') setRectRounded(p.rectRounded)
    if (typeof p.lensZoom === 'number' && LENS_ZOOMS.includes(p.lensZoom)) setLensZoom(p.lensZoom)
    // 放大镜默认始终为圆形；不沿用旧偏好里的 rect（用户可在本次会话中手动切换）
    if (typeof p.mosaicCell === 'number' && MOSAIC_CELLS.includes(p.mosaicCell)) setMosaicCell(p.mosaicCell)
    if (typeof p.blurRadius === 'number' && BLUR_RADII.includes(p.blurRadius)) setBlurRadius(p.blurRadius)
    if (typeof p.numberStart === 'number') setNumberStart(clamp(Math.round(p.numberStart), 0, 999))
    if (p.numberStyle === 'solid' || p.numberStyle === 'outline') setNumberStyle(p.numberStyle)
    if (p.exportFormat === 'png' || p.exportFormat === 'jpeg' || p.exportFormat === 'webp') setExportFormat(p.exportFormat)
    if (typeof p.exportQuality === 'number') setExportQuality(clamp(p.exportQuality, 0.3, 1))
    if (typeof p.exportRounded === 'boolean') setExportRounded(p.exportRounded)
    if (typeof p.exportShadow === 'boolean') setExportShadow(p.exportShadow)
    if (typeof p.exportWatermark === 'string') setExportWatermark(p.exportWatermark)
    if (typeof p.toolbarCollapsed === 'boolean') setCollapsed(p.toolbarCollapsed)
    if (typeof p.ocrLang === 'string') setOcrLang(p.ocrLang)
  }

  const resetRound = () => {
    // 关闭 / 复用覆盖层时完整清空上一轮的截图、选区和标注，默认回到选择模式
    loadedInitRef.current = null
    baseRef.current = null
    if (colorToastTimerRef.current) { window.clearTimeout(colorToastTimerRef.current); colorToastTimerRef.current = null }
    if (hoverRafRef.current != null) { cancelAnimationFrame(hoverRafRef.current); hoverRafRef.current = null }
    pendingHoverRef.current = null
    dragRef.current = null
    panRef.current = null
    marqueeRef.current = null
    textPosRef.current = null
    textValRef.current = ''
    editingRef.current = null
    pastRef.current = []
    futureRef.current = []
    doneRef.current = false
    pinCacheRef.current = null
    clipOpsRef.current = []
    const cv = viewRef.current
    if (cv) {
      try { const ctx = cv.getContext('2d'); ctx?.setTransform(1, 0, 0, 1, 0, 0); ctx?.clearRect(0, 0, cv.width, cv.height) } catch { /* ignore */ }
    }
    setReady(false)
    setError('')
    setInit(null)
    setView({ scale: 1, tx: 0, ty: 0 })
    setOps([])
    setSelectedOps([])
    setDraft(null)
    setMarquee(null)
    setHover(null)
    setCreatingSel(false)
    setLensPos(null)
    setColorToast(null)
    setHoverInfo(null)
    setColorFormat('hex')
    setTextPos(null)
    setEditingOp(null)
    setTbPos(null)
    setExportOpen(false)
    setHelpOpen(false)
    setOcrOpen(false)
    setOcrLoading(false)
    setOcrText('')
    setOcrError('')
    setOcrCopied(false)
    setTool('select')
    setCursor('default')
  }

  useEffect(() => {
    if (!shot) { setError(tr('截图功能不可用（需要在桌面应用中打开）')); return }
    const off = shot.onInit((v) => {
      resetRound()
      const el = document.documentElement
      el.dataset.theme = v.theme || 'dark'
      el.dataset.kind = v.kind || 'dark'
      setInit(v)
      setView({ scale: 1, tx: 0, ty: 0 })
      applyPrefs(v.prefs)
      if (v.presetSel) {
        const r = clampRectToDisplay(v.presetSel, v.width, v.height)
        setSel(r)
      } else {
        setSel(null)
      }
    })
    const offReset = shot.onReset(() => { resetRound() })
    shot.send('shot:ready')
    return () => { off(); offReset() }
  }, [])

  useEffect(() => {
    if (!init) return
    let alive = true
    const im = new Image()
    im.onload = () => {
      if (!alive) return
      const c = document.createElement('canvas')
      c.width = im.naturalWidth; c.height = im.naturalHeight
      const g = c.getContext('2d')
      g?.drawImage(im, 0, 0)
      baseRef.current = c
      // 首帧不预读整张图像的像素数据（8MB 同步复制会拖慢显示）；取色时按点读取
      loadedInitRef.current = init
      setReady(true)
    }
    im.onerror = () => { if (alive) { loadedInitRef.current = init; setError(tr('截图图片加载失败')) } }
    im.src = init.image
    return () => { alive = false }
  }, [init])

  // 保存所有偏好（防抖：避免频繁写文件）
  useEffect(() => {
    if (!init) return
    const t = window.setTimeout(() => {
      shot?.send('shot:prefs', {
        color, strokeWidth, textSize, textWeight, textAlign, textBg, rectRounded, lensZoom,
        mosaicCell, blurRadius, numberStart, numberStyle, exportFormat, exportQuality, exportRounded, exportShadow,
        exportWatermark, toolbarCollapsed: collapsed, ocrLang,
      })
    }, 400)
    return () => window.clearTimeout(t)
  }, [init, color, strokeWidth, textSize, textWeight, textAlign, textBg, rectRounded, lensZoom, mosaicCell, blurRadius, numberStart, numberStyle, exportFormat, exportQuality, exportRounded, exportShadow, exportWatermark, collapsed, ocrLang])

  const pointOf = (e: { clientX: number; clientY: number }): Point => {
    const r = stageRef.current!.getBoundingClientRect()
    const W = init?.width ?? r.width, H = init?.height ?? r.height
    const lx = (e.clientX - r.left) * (W / Math.max(1, r.width))
    const ly = (e.clientY - r.top) * (H / Math.max(1, r.height))
    return { x: (lx - view.tx) / view.scale, y: (ly - view.ty) / view.scale }
  }
  const windowAt = (p: Point): ScreenshotWindowRect | null => {
    if (!init) return null
    for (const w of init.windows) {
      if (p.x >= w.x && p.x <= w.x + w.width && p.y >= w.y && p.y <= w.y + w.height) return w
    }
    return null
  }
  const clampToSel = (s: Rect, p: Point): Point => ({ x: clamp(p.x, s.x, s.x + s.w), y: clamp(p.y, s.y, s.y + s.h) })
  const opHandleAt = (op: Op, p: Point, tol: number): Handle | null => {
    const h = handleAt(opBounds(op), p, tol)
    if (!h) return null
    // 文字只支持左右拖拽调整换行宽度
    if (op.kind === 'text' && h !== 'e' && h !== 'w') return null
    return h
  }
  const cursorAt = (p: Point): string => {
    if (spaceRef.current) return 'grab'
    if (tool !== 'select') return 'crosshair'
    const tol = 10 / view.scale
    const selected = selectedRef.current
    if (selected.length === 1) {
      const op = opsRef.current[selected[0]!]
      if (op) {
        const h = opHandleAt(op, p, tol)
        if (h) return CURSOR_OF_HANDLE[h]
      }
    }
    const s = selRef.current
    if (s && !selected.length) {
      const h = handleAt(s, p, tol)
      if (h) return CURSOR_OF_HANDLE[h]
    }
    // 选择模式下默认箭头光标；按下区域/元素开始拖动时才切到 move/抓取
    return 'default'
  }
  const readPixelAt = (p: Point): { r: number; g: number; b: number } | null => {
    const base = baseRef.current
    if (!base || !init) return null
    const bx = clamp(Math.floor(p.x * (base.width / init.width)), 0, base.width - 1)
    const by = clamp(Math.floor(p.y * (base.height / init.height)), 0, base.height - 1)
    try {
      const ctx = base.getContext('2d')
      if (!ctx) return null
      const d = ctx.getImageData(bx, by, 1, 1).data
      return { r: d[0] ?? 0, g: d[1] ?? 0, b: d[2] ?? 0 }
    } catch { return null }
  }
  const clearHoverInfo = () => {
    pendingHoverRef.current = null
    if (hoverRafRef.current != null) { cancelAnimationFrame(hoverRafRef.current); hoverRafRef.current = null }
    setHoverInfo(null)
  }
  const scheduleHoverInfo = (p: Point) => {
    pendingHoverRef.current = p
    if (hoverRafRef.current != null) return
    hoverRafRef.current = requestAnimationFrame(() => {
      hoverRafRef.current = null
      const q = pendingHoverRef.current
      const s = selRef.current
      if (!q || !s || !inside(s, q)) { setHoverInfo(null); return }
      const c = readPixelAt(q)
      if (!c) { setHoverInfo(null); return }
      setHoverInfo({ x: Math.round(q.x - s.x), y: Math.round(q.y - s.y), ...c })
    })
  }
  const pickColorAt = (p: Point) => {
    const c = readPixelAt(p)
    if (!c) return
    const text = formatColor(c.r, c.g, c.b, colorFormat)
    shot?.copyText(text)
    setColorToast(tr('颜色值已复制 {value}', { value: text }))
    if (colorToastTimerRef.current) window.clearTimeout(colorToastTimerRef.current)
    colorToastTimerRef.current = window.setTimeout(() => {
      colorToastTimerRef.current = null
      setColorToast(null)
    }, 1600)
  }
  const textWrapLimit = () => Math.max(40, Math.min(TEXT_WRAP, init?.width ?? TEXT_WRAP, selRef.current?.w ?? init?.width ?? TEXT_WRAP))
  const lensRectAt = (p: Point): Rect => {
    const W = init?.width ?? 0, H = init?.height ?? 0
    const w = Math.min(LENS, W), h = Math.min(LENS, H)
    return { x: clamp(p.x - w / 2, 0, Math.max(0, W - w)), y: clamp(p.y - h / 2, 0, Math.max(0, H - h)), w, h }
  }
  const lensRectInSel = (p: Point, s: Rect): Rect => {
    const w = Math.min(LENS, s.w), h = Math.min(LENS, s.h)
    return { w, h, x: clamp(p.x - w / 2, s.x, s.x + s.w - w), y: clamp(p.y - h / 2, s.y, s.y + s.h - h) }
  }
  const makeDraft = (t: 'rect' | 'ellipse' | 'arrow' | 'line' | 'mosaic' | 'blur', start: Point, cur: Point): Op => {
    if (t === 'arrow' || t === 'line') return { kind: t, x1: start.x, y1: start.y, x2: cur.x, y2: cur.y, color, lw: strokeWidth }
    const r = normRect(start.x, start.y, cur.x, cur.y)
    if (t === 'mosaic') return { kind: 'mosaic', ...r, cell: mosaicCell }
    if (t === 'blur') return { kind: 'blur', ...r, radius: blurRadius }
    if (t === 'ellipse') return { kind: 'ellipse', ...r, color, lw: strokeWidth }
    return { kind: 'rect', ...r, color, lw: strokeWidth, ...(rectRounded ? { round: true } : {}) }
  }

  // 绘制预览
  useEffect(() => {
    const base = baseRef.current, cv = viewRef.current
    if (!base || !cv || !init || !ready || loadedInitRef.current !== init) return
    if (cv.width !== base.width) cv.width = base.width
    if (cv.height !== base.height) cv.height = base.height
    const ctx = cv.getContext('2d'); if (!ctx) return
    const W = init.width, H = init.height
    const sx = base.width / W, sy = base.height / H
    const zs = view.scale, inv = 1 / zs
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, cv.width, cv.height)
    ctx.setTransform(sx * zs, 0, 0, sy * zs, view.tx * sx, view.ty * sy)
    ctx.drawImage(base, 0, 0, W, H)
    const vc = (x: number, y: number) => ({ x: x * zs + view.tx, y: y * zs + view.ty })
    const drawBadge = (label: string, x: number, y: number) => {
      ctx.save()
      ctx.setTransform(sx, 0, 0, sy, 0, 0)
      ctx.font = textFont(12)
      ctx.textBaseline = 'top'
      const tw = ctx.measureText(label).width + 14, th = 20
      let tx = x + 8, ty = y + 8
      if (tx + tw > W - 4) tx = x - tw - 8
      if (ty + th > H - 4) ty = y - th - 8
      tx = clamp(tx, 4, Math.max(4, W - tw - 4)); ty = clamp(ty, 4, Math.max(4, H - th - 4))
      ctx.fillStyle = 'rgba(20,25,35,0.88)'
      ctx.fillRect(tx, ty, tw, th)
      ctx.fillStyle = '#fff'
      ctx.fillText(label, tx + 7, ty + 4)
      ctx.restore()
    }
    if (sel) {
      ctx.save()
      ctx.fillStyle = 'rgba(0,0,0,0.5)'
      ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.rect(sel.x, sel.y, sel.w, sel.h); ctx.fill('evenodd')
      ctx.restore()
      ctx.save(); ctx.beginPath(); ctx.rect(sel.x, sel.y, sel.w, sel.h); ctx.clip()
      // 文字始终绘制在最上层：先画其他标注和正在绘制的草稿，再画文字
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]!
        if (i !== editingOp && op.kind !== 'text') drawOp(ctx, op, base, sx, sy)
      }
      if (draft) drawOp(ctx, draft, base, sx, sy)
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]!
        if (i !== editingOp && op.kind === 'text') drawOp(ctx, op, base, sx, sy)
      }
      ctx.restore()
      const accent = themeAccent()
      const blw = 1.5 * inv
      ctx.save()
      ctx.strokeStyle = accent; ctx.lineWidth = blw
      ctx.strokeRect(sel.x + blw / 2, sel.y + blw / 2, Math.max(0, sel.w - blw), Math.max(0, sel.h - blw))
      const hs = 4 * inv
      const drawHandles = (r: Rect, kind?: Op['kind']) => {
        ctx.fillStyle = '#fff'; ctx.strokeStyle = accent; ctx.lineWidth = blw
        for (const q of handlePoints(r)) {
          if (kind === 'text' && q.h !== 'e' && q.h !== 'w') continue
          ctx.beginPath(); ctx.rect(q.x - hs, q.y - hs, hs * 2, hs * 2); ctx.fill(); ctx.stroke()
        }
      }
      const selectedList = tool === 'select' ? selectedOps.filter((i) => i !== editingOp && !!ops[i]) : []
      if (selectedList.length === 1) {
        const op = ops[selectedList[0]!]!
        const b = opBounds(op)
        ctx.strokeStyle = accent; ctx.lineWidth = blw
        ctx.strokeRect(b.x - 2 * inv, b.y - 2 * inv, b.w + 4 * inv, b.h + 4 * inv)
        drawHandles(b, op.kind)
      } else if (selectedList.length > 1) {
        ctx.strokeStyle = accent; ctx.lineWidth = blw; ctx.setLineDash([4 * inv, 3 * inv])
        for (const i of selectedList) {
          const b = opBounds(ops[i]!)
          ctx.strokeRect(b.x - 2 * inv, b.y - 2 * inv, b.w + 4 * inv, b.h + 4 * inv)
        }
        ctx.setLineDash([])
      } else if (tool === 'select') {
        drawHandles(sel)
      }
      if (marquee) {
        ctx.save()
        ctx.globalAlpha = 0.12
        ctx.fillStyle = accent
        ctx.fillRect(marquee.x, marquee.y, marquee.w, marquee.h)
        ctx.restore()
        ctx.strokeStyle = accent; ctx.lineWidth = blw; ctx.setLineDash([5 * inv, 4 * inv])
        ctx.strokeRect(marquee.x, marquee.y, marquee.w, marquee.h)
        ctx.setLineDash([])
      }
      ctx.restore()
    } else {
      // 没有选区时整屏压暗，明确进入截图状态；悬停到可吸附窗口时把该窗口留亮并标出像素尺寸
      ctx.save()
      ctx.fillStyle = 'rgba(0,0,0,0.42)'
      if (hoverWin) {
        ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.rect(hoverWin.x, hoverWin.y, hoverWin.width, hoverWin.height); ctx.fill('evenodd')
      } else {
        ctx.fillRect(0, 0, W, H)
      }
      ctx.restore()
      if (hoverWin) {
        ctx.save()
        ctx.strokeStyle = themeAccent(); ctx.lineWidth = 2 * inv
        ctx.strokeRect(hoverWin.x + inv, hoverWin.y + inv, Math.max(0, hoverWin.width - 2 * inv), Math.max(0, hoverWin.height - 2 * inv))
        ctx.restore()
        const shortTitle = hoverWin.title ? (hoverWin.title.length > 40 ? hoverWin.title.slice(0, 40) + '…' : hoverWin.title) : ''
        const label = `${shortTitle ? shortTitle + ' · ' : ''}${Math.round(hoverWin.width * sx)} × ${Math.round(hoverWin.height * sy)}`
        const p = vc(hoverWin.x + 8, hoverWin.y + 6)
        drawBadge(label, p.x, p.y)
      }
    }
    if (tool === 'magnifier' && lensPos) {
      const r = lensRectAt(lensPos)
      drawOp(ctx, { kind: 'magnifier', ...r, zoom: lensZoom, color, lw: strokeWidth, shape: lensShape }, base, sx, sy)
    }
    const shapeDraft = draft && (draft.kind === 'rect' || draft.kind === 'ellipse' || draft.kind === 'blur') ? draft : null
    if (shapeDraft) {
      const p = vc(shapeDraft.x + shapeDraft.w, shapeDraft.y + shapeDraft.h)
      drawBadge(`${Math.round(shapeDraft.w * sx)} × ${Math.round(shapeDraft.h * sy)}`, p.x, p.y)
    } else if (sel && !draft) {
      const p = vc(sel.x + sel.w, sel.y + sel.h)
      drawBadge(`${Math.round(sel.w * sx)} × ${Math.round(sel.h * sy)}`, p.x, p.y)
    }
  }, [ready, init, sel, ops, selectedOps, marquee, draft, hoverWin, tool, lensPos, color, strokeWidth, view, editingOp, lensZoom, lensShape, blurRadius])

  useEffect(() => {
    if (init && loadedInitRef.current === init && (ready || error)) shot?.send('shot:drawn')
  }, [init, ready, error])

  useEffect(() => {
    if (tool !== 'select') setSelectedOps([])
    setCursor(tool === 'select' ? 'default' : 'crosshair')
    if (tool !== 'select') clearHoverInfo()
    if (tool !== 'magnifier') setLensPos(null)
  }, [tool])

  useEffect(() => {
    if (!sel) {
      setExportOpen(false)
      setHelpOpen(false)
      setOcrOpen(false)
    }
  }, [sel])

  useEffect(() => {
    const el = stageRef.current
    if (!el || !init) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const kx = init.width / Math.max(1, r.width), ky = init.height / Math.max(1, r.height)
      const cx = (e.clientX - r.left) * kx, cy = (e.clientY - r.top) * ky
      setView((v) => {
        const ns = clamp(v.scale * Math.pow(1.0015, -e.deltaY), 1, 8)
        if (ns === v.scale) return v
        const lx = (cx - v.tx) / v.scale, ly = (cy - v.ty) / v.scale
        const maxX = init.width * (ns - 1), maxY = init.height * (ns - 1)
        return { scale: ns, tx: clamp(cx - lx * ns, -maxX, 0), ty: clamp(cy - ly * ns, -maxY, 0) }
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [init])

  useEffect(() => {
    const onUp = (e: KeyboardEvent) => {
      if (e.key === ' ' && spaceRef.current) { spaceRef.current = false; setCursor(tool === 'select' ? 'default' : 'crosshair') }
    }
    window.addEventListener('keyup', onUp)
    return () => window.removeEventListener('keyup', onUp)
  }, [])

  const restoreSnap = (s: Snap) => { setSel(s.sel); setOps(s.ops); setSelectedOps([]) }
  const undo = () => {
    if (pastRef.current.length) {
      futureRef.current.push(snapshot())
      restoreSnap(pastRef.current.pop()!)
    } else if (selRef.current) {
      setSel(null); setSelectedOps([])
    }
  }
  const redo = () => {
    if (!futureRef.current.length) return
    pastRef.current.push(snapshot())
    restoreSnap(futureRef.current.pop()!)
  }
  const deleteActive = () => {
    const selIdx = selectedRef.current
    if (!selIdx.length) return
    pushPast(snapshot())
    const drop = new Set(selIdx)
    setOps(opsRef.current.filter((_, k) => !drop.has(k)))
    setSelectedOps([])
  }
  const nudge = (dx: number, dy: number) => {
    const selIdx = selectedRef.current
    if (selIdx.length) {
      const ops0 = selIdx.map((i) => opsRef.current[i]).filter((o): o is Op => !!o)
      if (!ops0.length) return
      const b = unionBounds(ops0)
      const s = selRef.current
      let mx = dx, my = dy
      if (s) {
        const minDx = s.x - b.x, maxDx = s.x + s.w - (b.x + b.w)
        const minDy = s.y - b.y, maxDy = s.y + s.h - (b.y + b.h)
        mx = minDx > maxDx ? 0 : clamp(dx, minDx, maxDx)
        my = minDy > maxDy ? 0 : clamp(dy, minDy, maxDy)
      }
      if (!mx && !my) return
      pushPast(snapshot())
      const set = new Set(selIdx)
      setOps(opsRef.current.map((o, i) => (set.has(i) ? shiftOp(o, mx, my) : o)))
      return
    }
    const s = selRef.current
    if (!s || !init) return
    const nx = clamp(s.x + dx, 0, Math.max(0, init.width - s.w))
    const ny = clamp(s.y + dy, 0, Math.max(0, init.height - s.h))
    const ddx = nx - s.x, ddy = ny - s.y
    if (!ddx && !ddy) return
    pushPast(snapshot())
    setSel({ ...s, x: nx, y: ny })
    setOps(opsRef.current.map((o) => shiftOp(o, ddx, ddy)))
  }
  const updateSelectedOps = (fn: (op: Op) => Op) => {
    const selIdx = selectedRef.current
    if (!selIdx.length) return
    const next = opsRef.current.slice()
    let changed = false
    for (const i of selIdx) {
      const cur = next[i]; if (!cur) continue
      const op = fn(cur)
      if (op !== cur) { next[i] = op; changed = true }
    }
    if (!changed) return
    pushPast(snapshot())
    setOps(next)
  }

  const pickColor = (c: string) => { setColor(c); updateSelectedOps((op) => recolorOp(op, c)) }
  const pickWidth = (w: number) => { setStrokeWidth(w); updateSelectedOps((op) => rewidthOp(op, w)) }
  const pickTextSize = (s: number) => {
    setTextSize(s)
    if (editingRef.current == null) {
      updateSelectedOps((op) => {
        if (op.kind !== 'text' || op.size === s) return op
        // 字号变化时按比例同步换行宽度，避免单行文字突然被旧宽度挤成多行
        const oldW = op.wrap && op.wrap > 0 ? op.wrap : Math.max(40, textWidth(op.text, op.size))
        const limit = Math.max(40, Math.min(TEXT_WRAP, init?.width ?? TEXT_WRAP, selRef.current?.w ?? init?.width ?? TEXT_WRAP))
        const nextWrap = Math.max(40, Math.min(limit, Math.round((oldW * s) / Math.max(1, op.size))))
        return { ...op, size: s, wrap: nextWrap }
      })
    }
  }
  const pickTextWeight = (w: number) => {
    setTextWeight(w)
    if (editingRef.current == null) updateSelectedOps((op) => (op.kind === 'text' ? { ...op, weight: w } : op))
  }
  const pickTextAlign = (a: TextAlign) => {
    setTextAlign(a)
    if (editingRef.current == null) updateSelectedOps((op) => (op.kind === 'text' ? { ...op, align: a } : op))
  }
  const pickTextBg = (v: boolean) => {
    setTextBg(v)
    if (editingRef.current == null) updateSelectedOps((op) => (op.kind === 'text' ? { ...op, bg: v } : op))
  }
  const pickRectRounded = (v: boolean) => {
    setRectRounded(v)
    updateSelectedOps((op) => (op.kind === 'rect' ? { ...op, round: v } : op))
  }
  const pickLensZoom = (z: number) => { setLensZoom(z); updateSelectedOps((op) => (op.kind === 'magnifier' ? { ...op, zoom: z } : op)) }
  const pickLensShape = (s: 'rect' | 'circle') => { setLensShape(s); updateSelectedOps((op) => (op.kind === 'magnifier' ? { ...op, shape: s } : op)) }
  const pickMosaicCell = (c: number) => { setMosaicCell(c); updateSelectedOps((op) => (op.kind === 'mosaic' ? { ...op, cell: c } : op)) }
  const pickBlurRadius = (r: number) => { setBlurRadius(r); updateSelectedOps((op) => (op.kind === 'blur' ? { ...op, radius: r } : op)) }
  const pickNumberStyle = (s: 'solid' | 'outline') => { setNumberStyle(s); updateSelectedOps((op) => (op.kind === 'number' ? { ...op, variant: s } : op)) }
  const pickNumberStart = (n: number) => {
    const v = clamp(Math.round(n) || 0, 0, 999)
    setNumberStart(v)
  }

  const layerOrder = (toFront: boolean) => {
    const selIdx = selectedRef.current
    if (!selIdx.length) return
    pushPast(snapshot())
    const set = new Set(selIdx)
    const picked = opsRef.current.filter((_, i) => set.has(i))
    const rest = opsRef.current.filter((_, i) => !set.has(i))
    const next = toFront ? [...rest, ...picked] : [...picked, ...rest]
    setOps(next)
    setSelectedOps(toFront ? picked.map((_, k) => rest.length + k) : picked.map((_, k) => k))
  }
  const copySelected = () => {
    const list = selectedRef.current.map((i) => opsRef.current[i]).filter((o): o is Op => !!o)
    if (!list.length) return
    clipOpsRef.current = list.map((o) => JSON.parse(JSON.stringify(o)) as Op)
  }
  const pasteCopied = () => {
    const clip = clipOpsRef.current
    if (!clip.length) return
    pushPast(snapshot())
    const pasted = clip.map((o) => shiftOp(o, 20, 20))
    const start = opsRef.current.length
    setOps([...opsRef.current, ...pasted])
    setSelectedOps(pasted.map((_, k) => start + k))
    clipOpsRef.current = pasted.map((o) => JSON.parse(JSON.stringify(o)) as Op)
  }
  const selectAllOps = () => {
    if (!opsRef.current.length) return
    setSelectedOps(opsRef.current.map((_, i) => i))
  }

  const onPointerDown = (e: React.PointerEvent) => {
    if (!init || !ready || doneRef.current) return
    if (e.button === 1 || (e.button === 0 && spaceRef.current)) {
      const r = stageRef.current!.getBoundingClientRect()
      panRef.current = { sx: e.clientX, sy: e.clientY, rw: r.width, rh: r.height, orig: view }
      e.preventDefault()
      e.currentTarget.setPointerCapture(e.pointerId)
      setCursor('grabbing')
      return
    }
    if (e.button !== 0) return
    if (textPosRef.current) { closeText(true); return }
    const p = pointOf(e)
    e.preventDefault()
    const before = snapshot()
    if (tool === 'select') {
      if (e.shiftKey) {
        const oi = hitOpIndex(opsRef.current, p)
        if (oi >= 0) {
          const cur = selectedRef.current
          setSelectedOps(cur.includes(oi) ? cur.filter((x) => x !== oi) : [...cur, oi])
          return
        }
        const s0 = selRef.current
        if (s0 && inside(s0, p)) {
          dragRef.current = { kind: 'marquee', x: p.x, y: p.y, moved: false }
          const r0 = { x: p.x, y: p.y, w: 0, h: 0 }
          marqueeRef.current = r0; setMarquee(r0)
          e.currentTarget.setPointerCapture(e.pointerId)
          return
        }
      }
      const s = selRef.current
      const selected = selectedRef.current
      let d: Drag
      const active = selected.length === 1 ? opsRef.current[selected[0]!] : undefined
      if (s) {
        const tol = 10 / view.scale
        const ah = active ? opHandleAt(active, p, tol) : null
        if (active && ah && selected.length === 1) {
          d = { kind: 'opresize', x: p.x, y: p.y, index: selected[0]!, handle: ah, orig: active, origBounds: opBounds(active), origOps: opsRef.current, moved: false, before }
          setCursor(CURSOR_OF_HANDLE[ah])
        } else {
          const sh = !selected.length ? handleAt(s, p, tol) : null
          if (sh) {
            d = { kind: 'resize', x: p.x, y: p.y, orig: s, handle: sh, moved: false, before }
            setCursor(CURSOR_OF_HANDLE[sh])
          } else if (inside(s, p)) {
            const oi = hitOpIndex(opsRef.current, p)
            if (oi >= 0) {
              const group = selected.includes(oi) ? selected : [oi]
              if (!selected.includes(oi)) setSelectedOps([oi])
              const bounds = unionBounds(group.map((i) => opsRef.current[i]).filter((o): o is Op => !!o))
              d = { kind: 'opmove', x: p.x, y: p.y, indices: group, origBounds: bounds, origOps: opsRef.current, moved: false, before }
            } else {
              setSelectedOps([])
              d = { kind: 'move', x: p.x, y: p.y, orig: s, origOps: opsRef.current, moved: false, before }
            }
            setCursor('move')
          } else {
            setSelectedOps([])
            d = { kind: 'new', x: p.x, y: p.y, moved: false, prevSel: s, before }
            setCreatingSel(true)
            setCursor('crosshair')
          }
        }
      } else {
        setSelectedOps([])
        d = { kind: 'new', x: p.x, y: p.y, moved: false, prevSel: null, before }
        setCreatingSel(true)
        setCursor('crosshair')
      }
      dragRef.current = d
      e.currentTarget.setPointerCapture(e.pointerId)
      return
    }
    const s0 = selRef.current
    if (!s0) {
      dragRef.current = { kind: 'new', x: p.x, y: p.y, moved: false, prevSel: null, before }
      setCreatingSel(true)
      setCursor('crosshair')
      e.currentTarget.setPointerCapture(e.pointerId)
      return
    }
    if (!inside(s0, p)) return
    if (tool === 'magnifier') {
      const r = lensRectInSel(p, s0)
      pushPast(before)
      setOps([...opsRef.current, { kind: 'magnifier', ...r, zoom: lensZoom, color, lw: strokeWidth, shape: lensShape }])
      return
    }
    if (tool === 'text') {
      const q = clampToSel(s0, p)
      editingRef.current = null; setEditingOp(null)
      textPosRef.current = q; textValRef.current = ''
      setTextPos(q)
      return
    }
    if (tool === 'number') {
      const nums = opsRef.current.filter((o): o is Extract<Op, { kind: 'number' }> => o.kind === 'number')
      const n = nums.length ? Math.max(...nums.map((o) => o.n)) + 1 : numberStart
      pushPast(before)
      setOps([...opsRef.current, { kind: 'number', x: p.x, y: p.y, n, size: 28, color, variant: numberStyle }])
      return
    }
    if (tool === 'highlight' || tool === 'brush') {
      const start = clampToSel(s0, p)
      const opKind = tool
      setDraft({ kind: opKind, points: [start], color, lw: strokeWidth })
      dragRef.current = { kind: 'free', opKind, x: start.x, y: start.y, points: [start], color, lw: strokeWidth, before }
      e.currentTarget.setPointerCapture(e.pointerId)
      return
    }
    const start = clampToSel(s0, p)
    const op = makeDraft(tool, start, start)
    setDraft(op)
    dragRef.current = { kind: 'op', x: start.x, y: start.y, op, before }
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const onPointerMove = (e: React.PointerEvent) => {
    if (!init) return
    if (panRef.current) {
      const pn = panRef.current
      const kx = init.width / Math.max(1, pn.rw), ky = init.height / Math.max(1, pn.rh)
      const dx = (e.clientX - pn.sx) * kx, dy = (e.clientY - pn.sy) * ky
      const s = pn.orig.scale
      const maxX = init.width * (s - 1), maxY = init.height * (s - 1)
      setView({ scale: s, tx: clamp(pn.orig.tx + dx, -maxX, 0), ty: clamp(pn.orig.ty + dy, -maxY, 0) })
      return
    }
    const p = pointOf(e)
    if (tool === 'select') {
      const s = selRef.current
      if (s && inside(s, p)) scheduleHoverInfo(p)
      else clearHoverInfo()
    }
    const d = dragRef.current
    if (!d) {
      setCursor(cursorAt(p))
      if (tool === 'magnifier') setLensPos(p)
      else if (lensPos) setLensPos(null)
      if (!selRef.current) setHover(windowAt(p))
      else if (hoverRef.current) setHover(null)
      return
    }
    const far = Math.hypot(p.x - d.x, p.y - d.y) > 3
    if (d.kind === 'new') {
      const wasMoved = d.moved
      if (far) d.moved = true
      if (!wasMoved && d.moved) { setOps([]); setSelectedOps([]) }
      setSel(snapRect(normRect(d.x, d.y, p.x, p.y), init))
    } else if (d.kind === 'move') {
      if (far) d.moved = true
      const dx = clamp(p.x - d.x, -d.orig.x, init.width - (d.orig.x + d.orig.w))
      const dy = clamp(p.y - d.y, -d.orig.y, init.height - (d.orig.y + d.orig.h))
      setSel({ ...d.orig, x: d.orig.x + dx, y: d.orig.y + dy })
      setOps(d.origOps.map((o) => shiftOp(o, dx, dy)))
    } else if (d.kind === 'resize') {
      if (far) d.moved = true
      setSel(snapRect(resizeRect(d.orig, d.handle, p), init))
    } else if (d.kind === 'opmove') {
      if (far) d.moved = true
      const s = selRef.current; if (!s) return
      const b = d.origBounds
      const minDx = s.x - b.x, maxDx = s.x + s.w - (b.x + b.w)
      const minDy = s.y - b.y, maxDy = s.y + s.h - (b.y + b.h)
      const dx = minDx > maxDx ? 0 : clamp(p.x - d.x, minDx, maxDx)
      const dy = minDy > maxDy ? 0 : clamp(p.y - d.y, minDy, maxDy)
      const set = new Set(d.indices)
      setOps(d.origOps.map((o, i) => (set.has(i) ? shiftOp(o, dx, dy) : o)))
    } else if (d.kind === 'opresize') {
      if (far) d.moved = true
      const s = selRef.current; if (!s) return
      if (d.orig.kind === 'text') {
        // 文字：左右拖拽只改换行宽度（不缩放字号），超宽自动换行
        const origW = Math.max(40, d.orig.wrap ?? d.origBounds.w)
        const maxW = Math.max(40, Math.min(TEXT_WRAP, init.width, s.w))
        let nextOp: Op
        if (d.handle === 'w') {
          const anchorRight = Math.min(s.x + s.w, d.orig.x + origW)
          const minLeft = Math.max(s.x, anchorRight - maxW)
          const maxLeft = Math.max(minLeft, anchorRight - 40)
          const left = clamp(p.x, minLeft, maxLeft)
          nextOp = { ...d.orig, x: left, wrap: clamp(anchorRight - left, 40, maxW) }
        } else {
          const rightLimit = Math.max(d.orig.x + 40, Math.min(d.orig.x + maxW, s.x + s.w))
          const newW = clamp(p.x - d.orig.x, 40, Math.max(40, rightLimit - d.orig.x))
          nextOp = { ...d.orig, wrap: newW }
        }
        const next = d.origOps.slice(); next[d.index] = nextOp; setOps(next)
        return
      }
      const cp = clampToSel(s, p)
      const nb = resizeRect(d.origBounds, d.handle, cp)
      const l = clamp(nb.x, s.x, Math.max(s.x, s.x + s.w - 4))
      const t = clamp(nb.y, s.y, Math.max(s.y, s.y + s.h - 4))
      const r = clamp(nb.x + nb.w, l + 4, Math.max(l + 4, s.x + s.w))
      const b = clamp(nb.y + nb.h, t + 4, Math.max(t + 4, s.y + s.h))
      const nextOp = scaleOpToBounds(d.orig, d.origBounds, { x: l, y: t, w: r - l, h: b - t })
      const next = d.origOps.slice(); next[d.index] = nextOp; setOps(next)
    } else if (d.kind === 'op') {
      const s = selRef.current; if (!s) return
      const cur = clampToSel(s, p)
      const o = d.op
      let next: Op
      if (o.kind === 'arrow' || o.kind === 'line') next = { ...o, x2: cur.x, y2: cur.y }
      else {
        const r = normRect(d.x, d.y, cur.x, cur.y)
        if (o.kind === 'mosaic') next = { kind: 'mosaic', ...r, cell: o.cell }
        else if (o.kind === 'blur') next = { kind: 'blur', ...r, radius: o.radius }
        else if (o.kind === 'ellipse') next = { kind: 'ellipse', ...r, color: o.color, lw: o.lw }
        else next = { kind: 'rect', ...r, color: o.color, lw: 'lw' in o ? o.lw : undefined, ...('round' in o && o.round ? { round: true } : {}) }
      }
      d.op = next
      setDraft(next)
    } else if (d.kind === 'free') {
      const s = selRef.current; if (!s) return
      const cur = clampToSel(s, p)
      const last = d.points[d.points.length - 1]!
      if (Math.hypot(cur.x - last.x, cur.y - last.y) >= 2) {
        d.points.push(cur)
        setDraft({ kind: d.opKind, points: d.points.slice(), color: d.color, lw: d.lw })
      }
    } else if (d.kind === 'marquee') {
      if (far) d.moved = true
      const r0 = normRect(d.x, d.y, p.x, p.y)
      marqueeRef.current = r0
      setMarquee(r0)
    }
  }

  const onPointerUp = (e: React.PointerEvent) => {
    if (panRef.current) {
      panRef.current = null
      try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
      setCursor(spaceRef.current ? 'grab' : (init ? cursorAt(pointOf(e)) : 'default'))
      return
    }
    const d = dragRef.current
    if (!d) return
    dragRef.current = null
    if (d.kind === 'new') setCreatingSel(false)
    try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
    if (!init) return
    if (d.kind === 'new') {
      if (!d.moved) {
        const hit = windowAt(pointOf(e))
        if (hit) { setSel({ x: hit.x, y: hit.y, w: hit.width, h: hit.height }); setOps([]); setSelectedOps([]) }
        else if (d.prevSel) setSel(null)
        else { setSel({ x: 0, y: 0, w: init.width, h: init.height }); setOps([]); setSelectedOps([]) }
        setHover(null)
      }
      pushPast(d.before)
    } else if (d.kind === 'resize' || d.kind === 'move' || d.kind === 'opmove' || d.kind === 'opresize') {
      if (d.moved) pushPast(d.before)
      else if (d.kind === 'move' && tool === 'select') pickColorAt(pointOf(e))
    } else if (d.kind === 'op') {
      const op = draftRef.current
      setDraft(null)
      const ok = op && (
        op.kind === 'arrow' || op.kind === 'line' ? Math.hypot(op.x2 - op.x1, op.y2 - op.y1) > 3
          : (op.kind === 'rect' || op.kind === 'ellipse' || op.kind === 'mosaic' || op.kind === 'blur') && op.w > 3 && op.h > 3
      )
      if (op && ok) {
        pushPast(d.before)
        setOps([...opsRef.current, op])
      }
    } else if (d.kind === 'free') {
      setDraft(null)
      if (d.points.length >= 2) {
        pushPast(d.before)
        setOps([...opsRef.current, { kind: d.opKind, points: d.points.slice(), color: d.color, lw: d.lw }])
      }
    } else if (d.kind === 'marquee') {
      const r = marqueeRef.current ?? (d.moved ? normRect(d.x, d.y, pointOf(e).x, pointOf(e).y) : null)
      marqueeRef.current = null
      setMarquee(null)
      if (r && r.w > 1 && r.h > 1) {
        const hit = opsRef.current.map((o, i) => (rectsIntersect(opBounds(o), r) ? i : -1)).filter((i) => i >= 0)
        setSelectedOps(hit)
      } else if (!d.moved) {
        setSelectedOps([])
      }
    }
    setCursor(spaceRef.current ? 'grab' : cursorAt(pointOf(e)))
  }

  const onPointerLeave = () => {
    if (tool === 'magnifier') setLensPos(null)
    if (hoverRef.current) setHover(null)
    clearHoverInfo()
  }

  const onDoubleClick = (e: React.MouseEvent) => {
    if (!init || !ready || doneRef.current || tool !== 'select' || textPosRef.current) return
    const p = pointOf(e)
    const idx = hitOpIndex(opsRef.current, p)
    const op = idx >= 0 ? opsRef.current[idx] : undefined
    if (!op || op.kind !== 'text') return
    e.preventDefault()
    setSelectedOps([idx])
    editingRef.current = idx; setEditingOp(idx)
    const q = { x: op.x, y: op.y }
    textPosRef.current = q; textValRef.current = op.text
    setTextPos(q)
    setTextSize(op.size); setTextWeight(op.weight ?? 600)
    setTextAlign(op.align ?? 'left'); setTextBg(op.bg ?? false)
    if (!isTransparent(op.color)) setColor(op.color)
  }

  const onGripDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault(); e.stopPropagation()
    const r = tbRef.current?.getBoundingClientRect()
    if (!r) return
    tbDragRef.current = { dx: e.clientX - r.left, dy: e.clientY - r.top }
    setTbPos({ x: r.left, y: r.top })
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onGripMove = (e: React.PointerEvent) => {
    const d = tbDragRef.current
    if (!d) return
    const r = tbRef.current?.getBoundingClientRect()
    const w = r?.width ?? 0, h = r?.height ?? 0
    setTbPos({
      x: clamp(e.clientX - d.dx, 4, Math.max(4, window.innerWidth - w - 4)),
      y: clamp(e.clientY - d.dy, 4, Math.max(4, window.innerHeight - h - 4)),
    })
  }
  const onGripUp = (e: React.PointerEvent) => {
    if (!tbDragRef.current) return
    tbDragRef.current = null
    try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
  }

  const readEditableText = (el: HTMLElement) => {
    const t = (el.innerText ?? '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ')
    return t === '\n' ? '' : t
  }
  const insertEditableText = (text: string) => {
    const el = editRef.current
    if (!el) return
    const sel = window.getSelection()
    if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode)) {
      el.appendChild(document.createTextNode(text))
      textValRef.current = readEditableText(el)
      return
    }
    const range = sel.getRangeAt(0)
    range.deleteContents()
    const node = document.createTextNode(text)
    range.insertNode(node)
    const after = document.createRange()
    after.setStartAfter(node)
    after.collapse(true)
    sel.removeAllRanges()
    sel.addRange(after)
    textValRef.current = readEditableText(el)
  }
  const closeText = (commit: boolean) => {
    const p = textPosRef.current
    const v = (editRef.current ? readEditableText(editRef.current) : textValRef.current).trim()
    const editIdx = editingRef.current
    textPosRef.current = null; editingRef.current = null
    setTextPos(null); setEditingOp(null)
    if (!commit) return
    const before = snapshot()
    if (editIdx != null) {
      const old = opsRef.current[editIdx]
      if (!old || old.kind !== 'text') return
      if (!p || !v) {
        pushPast(before)
        setOps(opsRef.current.filter((_, i) => i !== editIdx))
        setSelectedOps([])
        return
      }
      pushPast(before)
      const next = opsRef.current.slice()
      next[editIdx] = { ...old, text: v, x: p.x, y: p.y, color, size: textSize, weight: textWeight, align: textAlign, bg: textBg }
      setOps(next)
      return
    }
    if (!p || !v) return
    pushPast(before)
    const natural = Math.max(...v.split(/\r?\n/).map((line) => textWidth(line, textSize)), 40)
    const maxW = Math.min(textWrapLimit(), Math.max(40, Math.ceil(natural)))
    setOps([...opsRef.current, { kind: 'text', x: p.x, y: p.y, text: v, color, size: textSize, weight: textWeight, wrap: maxW, align: textAlign, bg: textBg }])
  }

  const editingExisting = editingOp != null ? ops[editingOp] : null
  const editCap = editingExisting?.kind === 'text' && editingExisting.wrap && editingExisting.wrap > 0 ? editingExisting.wrap : TEXT_WRAP
  const editMaxW = Math.max(40, Math.min(editCap, init?.width ?? TEXT_WRAP, sel?.w ?? init?.width ?? TEXT_WRAP, TEXT_WRAP))

  const renderSelection = (): HTMLCanvasElement | null => {
    const base = baseRef.current, s = selRef.current
    if (!base || !s || !init) return null
    const sx = base.width / init.width, sy = base.height / init.height
    const out = document.createElement('canvas')
    out.width = Math.max(1, Math.round(s.w * sx))
    out.height = Math.max(1, Math.round(s.h * sy))
    const ctx = out.getContext('2d'); if (!ctx) return null
    ctx.setTransform(sx, 0, 0, sy, -s.x * sx, -s.y * sy)
    ctx.drawImage(base, 0, 0, init.width, init.height)
    ctx.save()
    ctx.beginPath(); ctx.rect(s.x, s.y, s.w, s.h); ctx.clip()
    // 导出/贴图同样先画其他标注，再把文字画在最上层
    for (const op of opsRef.current) if (op.kind !== 'text') drawOp(ctx, op, base, sx, sy)
    for (const op of opsRef.current) if (op.kind === 'text') drawOp(ctx, op, base, sx, sy)
    ctx.restore()
    return out
  }

  const buildExportCanvas = (content: HTMLCanvasElement): HTMLCanvasElement => {
    const rounded = exportRounded
    const shadow = exportShadow
    const pad = shadow ? 28 : 0
    const out = document.createElement('canvas')
    out.width = content.width + pad * 2
    out.height = content.height + pad * 2
    const g = out.getContext('2d'); if (!g) return content
    if (exportFormat !== 'png' && (rounded || shadow)) { g.fillStyle = '#ffffff'; g.fillRect(0, 0, out.width, out.height) }
    const r = rounded ? Math.min(18, content.width / 8, content.height / 8) : 0
    const path = () => {
      if (r > 0 && typeof g.roundRect === 'function') { g.beginPath(); g.roundRect(pad, pad, content.width, content.height, r) }
      else { g.beginPath(); g.rect(pad, pad, content.width, content.height) }
    }
    if (shadow) {
      g.save(); g.shadowColor = 'rgba(0,0,0,0.4)'; g.shadowBlur = 18; g.shadowOffsetY = 6
      g.fillStyle = '#0f1117'; path(); g.fill(); g.restore()
    }
    g.save(); path(); g.clip(); g.drawImage(content, pad, pad); g.restore()
    const wm = exportWatermark.trim()
    if (wm) {
      const size = Math.max(12, Math.round(content.width * 0.018))
      g.save()
      g.font = textFont(size, 600)
      g.textAlign = 'right'; g.textBaseline = 'bottom'
      g.lineWidth = Math.max(2, size * 0.12); g.strokeStyle = 'rgba(0,0,0,0.55)'; g.fillStyle = 'rgba(255,255,255,0.9)'
      const tx = pad + content.width - Math.max(10, size * 0.6), ty = pad + content.height - Math.max(8, size * 0.5)
      g.strokeText(wm, tx, ty); g.fillText(wm, tx, ty)
      g.restore()
    }
    return out
  }

  const confirm = () => {
    const content = renderSelection()
    if (!content || doneRef.current) return
    const out = buildExportCanvas(content)
    const mime = exportFormat === 'jpeg' ? 'image/jpeg' : exportFormat === 'webp' ? 'image/webp' : 'image/png'
    const q = clamp(exportQuality, 0.3, 1)
    let dataUrl = exportFormat === 'png' ? out.toDataURL('image/png') : out.toDataURL(mime, q)
    // 大图 PNG 超过图片附件 10MB 上限时降级为 JPEG，避免保存后被当成普通文件而不是图片
    if (exportFormat === 'png' && dataUrl.length > 9_500_000) dataUrl = out.toDataURL('image/jpeg', 0.92)
    const clipboardDataUrl = exportFormat === 'png' ? undefined : out.toDataURL('image/png')
    doneRef.current = true
    shot?.send('shot:confirm', { displayId: init?.displayId, dataUrl, ...(clipboardDataUrl ? { clipboardDataUrl } : {}) })
  }

  const pinImage = () => {
    const s = selRef.current
    if (!s || doneRef.current) return
    const cached = pinCacheRef.current
    let payload: { dataUrl: string; width: number; height: number; logicalWidth: number; logicalHeight: number }
    if (cached && cached.sel === s && cached.ops === opsRef.current) {
      // 提前在空闲时编码好的结果，点击后可直接发送
      payload = { dataUrl: cached.dataUrl, width: cached.width, height: cached.height, logicalWidth: cached.logicalWidth, logicalHeight: cached.logicalHeight }
    } else {
      const content = renderSelection()
      if (!content) return
      // 贴图预览用高质量 JPEG 编码（比 PNG 编码+解码快数倍）
      payload = {
        dataUrl: content.toDataURL('image/jpeg', 0.98), width: content.width, height: content.height,
        logicalWidth: s.w, logicalHeight: s.h,
      }
    }
    doneRef.current = true
    shot?.send('shot:pin', payload)
  }

  const runOcr = async () => {
    const base = baseRef.current, s = selRef.current
    if (!base || !s || !init || !shot || ocrLoading) return
    const bx = base.width / init.width, by = base.height / init.height
    const x = Math.max(0, Math.floor(s.x * bx)), y = Math.max(0, Math.floor(s.y * by))
    const w = Math.min(base.width - x, Math.max(1, Math.round(s.w * bx)))
    const h = Math.min(base.height - y, Math.max(1, Math.round(s.h * by)))
    const MAX = 6000
    const scale = Math.min(1, MAX / Math.max(w, h))
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(h * scale))
    const g = c.getContext('2d'); if (!g) return
    g.drawImage(base, x, y, w, h, 0, 0, c.width, c.height)
    const dataUrl = c.toDataURL('image/png')
    setOcrOpen(true); setOcrLoading(true); setOcrText(''); setOcrError(''); setOcrCopied(false)
    void shot.ocrLanguages().then((ls) => { if (ls.length) setOcrLangs(ls) }).catch(() => {})
    try {
      const r = await shot.ocr(dataUrl, ocrLang || undefined)
      if (!r || !r.ok) {
        const code = r?.error ?? ''
        setOcrError(code === 'NO_OCR_LANG'
          ? tr('当前系统没有可用的文字识别语言（Windows 请在系统设置里安装对应语言包）')
          : code === 'NO_OCR_ENGINE'
            ? tr('当前系统没有可用的文字识别引擎（Linux 需安装 tesseract）')
            : code === 'UNSUPPORTED'
              ? tr('当前系统不支持文字识别')
              : tr('文字识别失败'))
      } else {
        setOcrText(r.text ?? '')
      }
    } catch {
      setOcrError(tr('文字识别失败'))
    }
    setOcrLoading(false)
  }
  const copyOcr = () => {
    if (!shot || !ocrText) return
    shot.copyText(ocrText)
    setOcrCopied(true)
    window.setTimeout(() => setOcrCopied(false), 2000)
  }
  const insertOcr = (mode: 'insert' | 'attach' = 'insert') => {
    if (!shot || !ocrText.trim()) return
    shot.insertText(ocrText, mode)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (textPosRef.current) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeText(false) }
        return
      }
      const tag = (e.target as HTMLElement | null)?.tagName
      const typing = tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA'
      if (helpOpen) {
        if (e.key === 'Escape' || e.key === '?') { e.preventDefault(); e.stopPropagation(); setHelpOpen(false) }
        return
      }
      if (e.key === 'Escape') {
        // Esc 始终生效：即使焦点还停在工具栏下拉/输入框上也要能关闭面板或取消截图
        if (exportOpen) { e.preventDefault(); e.stopPropagation(); setExportOpen(false); return }
        if (ocrOpen) { e.preventDefault(); e.stopPropagation(); setOcrOpen(false); return }
        e.preventDefault(); e.stopPropagation()
        if (typing) {
          ;(e.target as HTMLElement | null)?.blur()
          if (selectedRef.current.length) { setSelectedOps([]); return }
          shot?.send('shot:cancel'); return
        }
        if (selectedRef.current.length) { setSelectedOps([]); return }
        shot?.send('shot:cancel'); return
      }
      if (typing) return
      const mod = e.ctrlKey || e.metaKey
      if (e.key === ' ' && !mod) { spaceRef.current = true; setCursor('grab'); e.preventDefault(); return }
      if (e.key === '?' && !mod) { e.preventDefault(); e.stopPropagation(); setHelpOpen((v) => !v); return }
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); confirm(); return }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedRef.current.length) { e.preventDefault(); deleteActive(); return }
      }
      if (mod) {
        const k = e.key.toLowerCase()
        if (k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return }
        if (k === 'y') { e.preventDefault(); redo(); return }
        if (k === 'c') { e.preventDefault(); copySelected(); return }
        if (k === 'v') { e.preventDefault(); pasteCopied(); return }
        if (k === 'a') { e.preventDefault(); selectAllOps(); return }
        return
      }
      if (e.altKey) return
      if (e.key.startsWith('Arrow')) {
        const step = e.shiftKey ? 10 : 1
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
        if (dx || dy) { e.preventDefault(); nudge(dx, dy) }
        return
      }
      const k = e.key.toLowerCase()
      const map: Record<string, Tool> = { v: 'select', r: 'rect', o: 'ellipse', a: 'arrow', l: 'line', p: 'brush', t: 'text', m: 'mosaic', b: 'blur', z: 'magnifier', h: 'highlight', n: 'number' }
      if (map[k]) { e.preventDefault(); setTool(map[k]!) }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  // 选中标注变化时，工具栏控件同步成该标注的实际样式（颜色 / 线宽 / 字号等），避免显示值与实际不一致
  useEffect(() => {
    if (!selectedOps.length) return
    const op = ops[selectedOps[0]!]
    if (!op) return
    if (op.kind !== 'mosaic' && op.kind !== 'blur') {
      if (COLORS.includes(op.color)) setColor(op.color)
    }
    if (STROKE_KINDS.includes(op.kind) && 'lw' in op && typeof op.lw === 'number' && WIDTHS.includes(op.lw)) {
      setStrokeWidth(op.lw)
    }
    if (op.kind === 'text') {
      if (TEXT_SIZES.includes(op.size)) setTextSize(op.size)
      if (typeof op.weight === 'number' && TEXT_WEIGHTS.includes(op.weight)) setTextWeight(op.weight)
      if (op.align === 'left' || op.align === 'center' || op.align === 'right') setTextAlign(op.align)
      setTextBg(!!op.bg)
    } else if (op.kind === 'rect') {
      setRectRounded(!!op.round)
    } else if (op.kind === 'magnifier') {
      if (LENS_ZOOMS.includes(op.zoom)) setLensZoom(op.zoom)
      if (op.shape === 'rect' || op.shape === 'circle') setLensShape(op.shape)
    } else if (op.kind === 'mosaic' && op.cell && MOSAIC_CELLS.includes(op.cell)) {
      setMosaicCell(op.cell)
    } else if (op.kind === 'blur' && op.radius && BLUR_RADII.includes(op.radius)) {
      setBlurRadius(op.radius)
    } else if (op.kind === 'number' && (op.variant === 'solid' || op.variant === 'outline')) {
      setNumberStyle(op.variant)
    }
  }, [selectedOps, ops])

  // contenteditable 输入框：打开/编辑时填充文本并把光标放到末尾
  useEffect(() => {
    if (!textPos) return
    const el = editRef.current
    if (!el) return
    el.textContent = textValRef.current
    el.focus()
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    const s = window.getSelection()
    s?.removeAllRanges()
    s?.addRange(range)
  }, [textPos])

  // 空闲时预编码当前选区的贴图图片，点击「贴图」时直接复用，消除编码延迟
  useEffect(() => {
    if (!init || !ready || doneRef.current || !sel) {
      pinCacheRef.current = null
      return
    }
    const selSnap = sel
    const opsSnap = ops
    const t = window.setTimeout(() => {
      if (doneRef.current || selRef.current !== selSnap || opsRef.current !== opsSnap) return
      const content = renderSelection()
      if (!content) return
      const dataUrl = content.toDataURL('image/jpeg', 0.98)
      if (doneRef.current || selRef.current !== selSnap || opsRef.current !== opsSnap) return
      pinCacheRef.current = {
        ops: opsSnap, sel: selSnap, dataUrl,
        width: content.width, height: content.height,
        logicalWidth: selSnap.w, logicalHeight: selSnap.h,
      }
    }, 220)
    return () => window.clearTimeout(t)
  }, [init, ready, sel, ops])

  if (error) {
    return <div className="flex h-full items-center justify-center bg-black text-[13px] text-white/80">{error}</div>
  }
  if (!init) return <div className="h-full bg-black" />

  const selBounds = sel
  const primarySelected = selectedOps.length ? ops[selectedOps[0]!] ?? null : null
  const activeText = primarySelected?.kind === 'text' ? primarySelected : null
  const activeRect = primarySelected?.kind === 'rect' ? primarySelected : null
  const showRectRound = tool === 'rect' || !!activeRect
  const activeMag = primarySelected?.kind === 'magnifier' ? primarySelected : null
  const activeMosaic = primarySelected?.kind === 'mosaic' ? primarySelected : null
  const activeBlur = primarySelected?.kind === 'blur' ? primarySelected : null
  const activeNumber = primarySelected?.kind === 'number' ? primarySelected : null
  const showTextOpts = tool === 'text' || !!activeText
  const showZoomOpt = tool === 'magnifier' || !!activeMag
  const showMosaicOpt = tool === 'mosaic' || !!activeMosaic
  const showBlurOpt = tool === 'blur' || !!activeBlur
  const showNumberOpt = tool === 'number' || !!activeNumber
  const showWidthOpt = primarySelected ? STROKE_KINDS.includes(primarySelected.kind) : !(tool === 'text' || tool === 'number' || tool === 'mosaic' || tool === 'blur')
  const tools: { id: Tool; label: string; tip: string; icon: ReactNode }[] = [
    { id: 'select', label: tr('选择工具'), tip: tr('选择工具：调整选区、选中并移动标注 (V)'), icon: <MousePointer2 className="h-4 w-4" /> },
    { id: 'rect', label: tr('矩形'), tip: tr('矩形：拖动绘制，可切换圆角 (R)'), icon: <Square className="h-4 w-4" /> },
    { id: 'ellipse', label: tr('椭圆'), tip: tr('椭圆 (O)'), icon: <Circle className="h-4 w-4" /> },
    { id: 'arrow', label: tr('箭头'), tip: tr('箭头 (A)'), icon: <ArrowUpRight className="h-4 w-4" /> },
    { id: 'line', label: tr('直线'), tip: tr('直线 (L)'), icon: <Minus className="h-4 w-4" /> },
    { id: 'brush', label: tr('画笔'), tip: tr('自由画笔 (P)'), icon: <Paintbrush className="h-4 w-4" /> },
    { id: 'text', label: tr('文字'), tip: tr('文字：点击输入，Shift+Enter 换行 (T)'), icon: <Type className="h-4 w-4" /> },
    { id: 'mosaic', label: tr('马赛克'), tip: tr('马赛克 (M)'), icon: <Grid3x3 className="h-4 w-4" /> },
    { id: 'blur', label: tr('模糊'), tip: tr('高斯模糊 (B)'), icon: <Haze className="h-4 w-4" /> },
    { id: 'magnifier', label: tr('放大镜'), tip: tr('放大镜：移动预览，点击固定 (Z)'), icon: <ZoomIn className="h-4 w-4" /> },
    { id: 'highlight', label: tr('高亮笔'), tip: tr('高亮笔 (H)'), icon: <Highlighter className="h-4 w-4" /> },
    { id: 'number', label: tr('序号'), tip: tr('序号标记 (N)'), icon: <Hash className="h-4 w-4" /> },
  ]
  const resetZoom = () => setView({ scale: 1, tx: 0, ty: 0 })
  const selectCls = 'h-7 shrink-0 rounded-md bg-white/5 px-1 text-center text-[11px] text-white/85 outline-none hover:bg-white/10'
  const iconBtnCls = 'flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors text-white/80 hover:bg-white/10 hover:text-white'
  const tbStyle = tbPos ? { left: tbPos.x, top: tbPos.y } : { left: '50%', top: 12, transform: 'translateX(-50%)' }
  const gripNode = (
    <div data-shot-toolbar-grip title={tr('拖动工具栏')}
      onPointerDown={onGripDown} onPointerMove={onGripMove} onPointerUp={onGripUp} onPointerCancel={onGripUp}
      className="flex h-7 w-4 shrink-0 cursor-move touch-none items-center justify-center rounded text-white/40 hover:bg-white/10 hover:text-white">
      <GripVertical className="h-4 w-4" />
    </div>
  )
  return (
    <div className="fixed inset-0 overflow-hidden bg-black">
      <div ref={stageRef} data-shot-stage
        className="absolute inset-0 touch-none select-none"
        style={{ cursor }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onPointerLeave={onPointerLeave} onDoubleClick={onDoubleClick}>
        <canvas ref={viewRef} className="pointer-events-none absolute inset-0 h-full w-full" />
      </div>

      {/* 顶部工具栏：选定区域后才显示，可拖拽 / 可折叠 */}
      {sel && !creatingSel && (
        <div ref={tbRef} data-shot-toolbar
          className={`fixed z-20 flex max-w-[calc(100vw-24px)] ${collapsed ? 'items-center gap-1' : 'flex-col gap-1'} rounded-xl bg-[#171b24]/95 px-2 py-1.5 text-white shadow-2xl backdrop-blur`}
          style={tbStyle}>
          {collapsed ? (
            <div className="flex items-center gap-1">
              {gripNode}
              <button data-shot-expand onClick={() => setCollapsed(false)} title={tr('展开工具栏')} className={iconBtnCls}>
                <ChevronDown className="h-4 w-4" />
              </button>
              <button data-shot-confirm-mini onClick={confirm} title={tr('确认 (Enter)')}
                className="flex h-7 shrink-0 items-center gap-1 rounded-md bg-[var(--color-accent)] px-2 text-[12px] font-medium text-[var(--color-bg-base)] hover:bg-[var(--color-accent-dim)]">
                <Check className="h-4 w-4" /><span>{tr('确认')}</span>
              </button>
              <button data-shot-cancel-mini onClick={() => shot?.send('shot:cancel')} title={tr('取消 (Esc)')} className={iconBtnCls}>
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <>
              {/* 第一排：全部功能按钮 */}
              <div data-shot-row="actions" className="flex items-center gap-0.5 whitespace-nowrap">
                {gripNode}
                {tools.map((t) => (
                  <button key={t.id} data-shot-tool={t.id} onClick={() => setTool(t.id)} title={t.tip}
                    className={`${iconBtnCls} ${tool === t.id ? 'bg-[var(--color-accent)] text-[var(--color-bg-base)] hover:bg-[var(--color-accent)]' : ''}`}>
                    {t.icon}
                  </button>
                ))}
                <span className="mx-0.5 h-4 w-px bg-white/15" />
                {showRectRound && (
                  <button data-shot-rect-round onClick={() => pickRectRounded(!rectRounded)} title={tr('圆角矩形：点击切换')}
                    className={`flex h-7 w-[44px] shrink-0 items-center justify-center rounded-md text-[11px] ${rectRounded ? 'bg-[var(--color-accent)] text-[var(--color-bg-base)]' : 'text-white/80 hover:bg-white/10'}`}>{tr('圆角')}</button>
                )}
                {showTextOpts && (
                  <>
                    {(['left', 'center', 'right'] as const).map((a) => (
                      <button key={a} data-shot-text-align={a} onClick={() => pickTextAlign(a)} title={a === 'left' ? tr('左对齐') : a === 'center' ? tr('水平居中') : tr('右对齐')}
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${textAlign === a ? 'bg-[var(--color-accent)] text-[var(--color-bg-base)]' : 'text-white/80 hover:bg-white/10'}`}>
                        {a === 'left' ? <AlignLeft className="h-3.5 w-3.5" /> : a === 'center' ? <AlignCenter className="h-3.5 w-3.5" /> : <AlignRight className="h-3.5 w-3.5" />}
                      </button>
                    ))}
                    <button data-shot-text-bg onClick={() => pickTextBg(!textBg)} title={tr('文字底色：点击切换')}
                      className={`flex h-7 w-[44px] shrink-0 items-center justify-center rounded-md text-[11px] ${textBg ? 'bg-[var(--color-accent)] text-[var(--color-bg-base)]' : 'text-white/80 hover:bg-white/10'}`}>{tr('底色')}</button>
                  </>
                )}
                {selectedOps.length > 0 && (
                  <>
                    <button data-shot-layer-front onClick={() => layerOrder(true)} title={tr('标注置顶（移到最上层）')} className={iconBtnCls}>
                      <ChevronsUp className="h-4 w-4" />
                    </button>
                    <button data-shot-layer-back onClick={() => layerOrder(false)} title={tr('标注置底（移到最下层）')} className={iconBtnCls}>
                      <ChevronsDown className="h-4 w-4" />
                    </button>
                    <button data-shot-copy-ops onClick={copySelected} title={tr('复制选中的标注 (Ctrl+C)')} className={iconBtnCls}>
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button data-shot-paste-ops onClick={pasteCopied} title={tr('粘贴标注 (Ctrl+V)')} className={iconBtnCls}>
                      <ClipboardPaste className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
                <span className="mx-0.5 h-4 w-px bg-white/15" />
                <button data-shot-ocr onClick={() => void runOcr()} disabled={!sel || ocrLoading} title={tr('识别选区内的文字（OCR）')}
                  className={`${iconBtnCls} disabled:opacity-35`}>
                  <ScanText className="h-4 w-4" />
                </button>
                <button data-shot-pin onClick={pinImage} disabled={!sel} title={tr('置顶为贴图窗口（不写入对话）')}
                  className={`${iconBtnCls} disabled:opacity-35`}>
                  <Pin className="h-4 w-4" />
                </button>
                <button data-shot-export-open onClick={() => setExportOpen((v) => !v)} title={tr('导出设置（格式、质量、圆角、阴影、水印）')}
                  className={`${iconBtnCls} ${exportOpen ? 'bg-white/15 text-white' : ''}`}>
                  <Settings2 className="h-4 w-4" />
                </button>
                <span className="mx-0.5 h-4 w-px bg-white/15" />
                <button data-shot-undo onClick={undo} title={tr('撤销 (Ctrl+Z)')} className={iconBtnCls}>
                  <Undo2 className="h-4 w-4" />
                </button>
                <button data-shot-redo onClick={redo} title={tr('重做 (Ctrl+Y)')} className={iconBtnCls}>
                  <Redo2 className="h-4 w-4" />
                </button>
                {view.scale > 1.01 && (
                  <button data-shot-zoom-reset onClick={resetZoom} title={tr('重置缩放为 100%')}
                    className="flex h-7 w-[42px] shrink-0 items-center justify-center rounded-md bg-white/5 text-[10.5px] tabular-nums text-white/85 hover:bg-white/10">
                    {Math.round(view.scale * 100)}%
                  </button>
                )}
                <button data-shot-help onClick={() => setHelpOpen(true)} title={tr('快捷键帮助 (?)')} className={iconBtnCls}>
                  <HelpCircle className="h-4 w-4" />
                </button>
                <button data-shot-collapse onClick={() => setCollapsed(true)} title={tr('收起工具栏')} className={iconBtnCls}>
                  <ChevronUp className="h-4 w-4" />
                </button>
                <span className="mx-0.5 h-4 w-px bg-white/15" />
                <button data-shot-cancel onClick={() => shot?.send('shot:cancel')} title={tr('取消 (Esc)')} className={iconBtnCls}>
                  <X className="h-4 w-4" />
                </button>
                <button data-shot-confirm disabled={!sel} onClick={confirm} title={tr('确认 (Enter)')}
                  className="flex h-7 w-[62px] shrink-0 items-center justify-center gap-1 rounded-md bg-[var(--color-accent)] px-2 text-[12px] font-medium text-[var(--color-bg-base)] hover:bg-[var(--color-accent-dim)] disabled:opacity-40">
                  <Check className="h-4 w-4" /><span>{tr('确认')}</span>
                </button>
              </div>
              {/* 第二排：表单和文字 */}
              <div data-shot-row="forms" className="flex items-center gap-0.5 whitespace-nowrap">
                <div data-shot-colors className="flex h-7 items-center gap-1 pr-0.5">
                  {COLORS.map((c) => (
                    <button key={c} data-shot-color={c} onClick={() => pickColor(c)} title={isTransparent(c) ? tr('透明色') : c}
                      className={`h-5 w-5 shrink-0 rounded-full transition-transform hover:scale-110 ${color === c ? 'ring-2 ring-white ring-offset-1 ring-offset-[#171b24]' : 'ring-1 ring-white/15'}`}
                      style={isTransparent(c)
                        ? { background: TRANSPARENT_BG, backgroundSize: '8px 8px', backgroundPosition: '0 0, 4px 4px' }
                        : { background: c }} />
                  ))}
                </div>
                <span className="mx-0.5 h-4 w-px bg-white/15" />
                <select data-shot-color-format value={colorFormat} onChange={(e) => setColorFormat(e.target.value as ColorFormat)} title={tr('颜色值格式')}
                  className={`${selectCls} w-[56px]`}>
                  <option value="hex" className="bg-[#171b24]">HEX</option>
                  <option value="rgb" className="bg-[#171b24]">RGB</option>
                  <option value="hsl" className="bg-[#171b24]">HSL</option>
                </select>
                {showWidthOpt && (
                  <>
                    <span className="mx-0.5 h-4 w-px bg-white/15" />
                    <select data-shot-width value={strokeWidth} onChange={(e) => pickWidth(Number(e.target.value))} title={tr('描边线宽')} className={`${selectCls} w-[54px]`}>
                      {WIDTHS.map((w) => <option key={w} value={w} className="bg-[#171b24]">{w}px</option>)}
                    </select>
                  </>
                )}
                {showTextOpts && (
                  <>
                    <select data-shot-text-size value={textSize} onChange={(e) => pickTextSize(Number(e.target.value))} title={tr('字号')} className={`${selectCls} w-[60px]`}>
                      {TEXT_SIZES.map((s) => <option key={s} value={s} className="bg-[#171b24]">{s}px</option>)}
                    </select>
                    <select data-shot-text-weight value={textWeight} onChange={(e) => pickTextWeight(Number(e.target.value))} title={tr('字重')} className={`${selectCls} w-[66px]`}>
                      {TEXT_WEIGHTS.map((w) => <option key={w} value={w} className="bg-[#171b24]">{w === 400 ? tr('常规') : w === 600 ? tr('半粗') : tr('粗体')}</option>)}
                    </select>
                  </>
                )}
                {showZoomOpt && (
                  <>
                    <select data-shot-lens-zoom value={lensZoom} onChange={(e) => pickLensZoom(Number(e.target.value))} title={tr('放大镜倍率')} className={`${selectCls} w-[52px]`}>
                      {LENS_ZOOMS.map((z) => <option key={z} value={z} className="bg-[#171b24]">{z}x</option>)}
                    </select>
                    <select data-shot-lens-shape value={lensShape} onChange={(e) => pickLensShape(e.target.value as 'rect' | 'circle')} title={tr('放大镜镜片形状')} className={`${selectCls} w-[58px]`}>
                      <option value="circle" className="bg-[#171b24]">{tr('圆形')}</option>
                      <option value="rect" className="bg-[#171b24]">{tr('矩形')}</option>
                    </select>
                  </>
                )}
                {showMosaicOpt && (
                  <select data-shot-mosaic-cell value={mosaicCell} onChange={(e) => pickMosaicCell(Number(e.target.value))} title={tr('马赛克块大小')} className={`${selectCls} w-[56px]`}>
                    {MOSAIC_CELLS.map((c) => <option key={c} value={c} className="bg-[#171b24]">{c}px</option>)}
                  </select>
                )}
                {showBlurOpt && (
                  <select data-shot-blur-radius value={blurRadius} onChange={(e) => pickBlurRadius(Number(e.target.value))} title={tr('模糊强度')} className={`${selectCls} w-[56px]`}>
                    {BLUR_RADII.map((r) => <option key={r} value={r} className="bg-[#171b24]">{r}px</option>)}
                  </select>
                )}
                {showNumberOpt && (
                  <>
                    <input data-shot-number-start type="number" min={0} max={999} value={numberStart}
                      onChange={(e) => pickNumberStart(Number(e.target.value))}
                      title={tr('序号起始值')} className="h-7 w-[56px] shrink-0 rounded-md bg-white/5 px-1 text-center text-[11px] tabular-nums text-white/90 outline-none focus:bg-white/10" />
                    <select data-shot-number-style value={numberStyle} onChange={(e) => pickNumberStyle(e.target.value as 'solid' | 'outline')} title={tr('序号样式')} className={`${selectCls} w-[64px]`}>
                      <option value="solid" className="bg-[#171b24]">{tr('实心')}</option>
                      <option value="outline" className="bg-[#171b24]">{tr('描边')}</option>
                    </select>
                  </>
                )}
                {tool === 'select' && (
                  <div data-shot-color-readout className="flex h-7 shrink-0 items-center gap-2 rounded-md bg-white/5 px-2 text-[11px] tabular-nums text-white/60">
                    <span>{tr('坐标')} <span className="inline-block w-[58px] text-white/90">{hoverInfo ? `${hoverInfo.x}, ${hoverInfo.y}` : '—'}</span></span>
                    <span className="flex items-center gap-1.5">{tr('色值')}
                      <span className="inline-block h-3.5 w-3.5 rounded-sm ring-1 ring-white/20"
                        style={{ background: hoverInfo ? `rgb(${hoverInfo.r}, ${hoverInfo.g}, ${hoverInfo.b})` : 'transparent' }} />
                      <span className="inline-block w-[96px] text-white/90">{hoverInfo ? formatColor(hoverInfo.r, hoverInfo.g, hoverInfo.b, colorFormat) : '—'}</span>
                    </span>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* 导出设置浮层 */}
      {exportOpen && (
        <div data-shot-export-panel className="fixed left-1/2 top-16 z-30 w-[min(420px,calc(100vw-40px))] -translate-x-1/2 rounded-xl border border-white/15 bg-[#171b24]/98 p-3 text-white shadow-2xl backdrop-blur">
          <div className="mb-2 flex items-center justify-between text-[12.5px] font-medium">
            <span>{tr('导出设置')}</span>
            <button onClick={() => setExportOpen(false)} title={tr('关闭')} className="flex h-6 w-6 items-center justify-center rounded text-white/70 hover:bg-white/10"><X className="h-3.5 w-3.5" /></button>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            <label className="flex items-center gap-1">{tr('格式')}
              <select data-shot-export-format value={exportFormat} onChange={(e) => setExportFormat(e.target.value as ExportFormat)} className={`${selectCls} w-[76px]`}>
                <option value="png" className="bg-[#171b24]">PNG</option>
                <option value="jpeg" className="bg-[#171b24]">JPG</option>
                <option value="webp" className="bg-[#171b24]">WebP</option>
              </select>
            </label>
            {exportFormat !== 'png' && (
              <label className="flex items-center gap-1">{tr('质量')}
                <input data-shot-export-quality type="range" min={0.3} max={1} step={0.02} value={exportQuality}
                  onChange={(e) => setExportQuality(Number(e.target.value))} className="w-24 accent-[var(--color-accent)]" />
                <span className="w-8 tabular-nums text-white/70">{Math.round(exportQuality * 100)}%</span>
              </label>
            )}
            <label className="flex items-center gap-1">
              <input data-shot-export-rounded type="checkbox" checked={exportRounded} onChange={(e) => setExportRounded(e.target.checked)} className="accent-[var(--color-accent)]" />{tr('圆角')}
            </label>
            <label className="flex items-center gap-1">
              <input data-shot-export-shadow type="checkbox" checked={exportShadow} onChange={(e) => setExportShadow(e.target.checked)} className="accent-[var(--color-accent)]" />{tr('阴影')}
            </label>
          </div>
          <label className="mt-2 flex items-center gap-2 text-[12px]">{tr('水印')}
            <input data-shot-export-watermark value={exportWatermark} maxLength={80} onChange={(e) => setExportWatermark(e.target.value)}
              placeholder={tr('留空 = 不加水印')} className="h-7 flex-1 rounded-md border border-white/15 bg-white/5 px-2 text-[12px] text-white/90 outline-none" />
          </label>
        </div>
      )}

      {/* 底部提示 */}
      <div data-shot-hint className="fixed bottom-4 left-1/2 z-20 -translate-x-1/2 rounded-lg bg-black/65 px-3 py-1.5 text-[11.5px] text-white/80 backdrop-blur">
        {!sel
          ? hoverWin
            ? tr('点击选中窗口（{w}×{h}）；按住拖动框选任意区域，选定后显示工具栏', { w: Math.round(hoverWin.width * ((baseRef.current?.width ?? init.width) / init.width)), h: Math.round(hoverWin.height * ((baseRef.current?.height ?? init.height) / init.height)) })
            : tr('按住拖动框选任意区域，或点击窗口选中；选定后显示工具栏')
          : `${tr('选区 {w}×{h}', { w: Math.round((selBounds?.w ?? 0)), h: Math.round((selBounds?.h ?? 0)) })} · ${selectedOps.length > 1 ? tr('已选 {n} 个标注：拖动移动、Delete 删除、Ctrl+C 复制', { n: selectedOps.length }) : primarySelected ? tr('拖动边角缩放，Delete 删除') : tool === 'magnifier' ? tr('移动查看放大区域，点击固定放大镜') : tool === 'select' ? tr('拖动边角调整选区，拖内部移动；点击空白像素复制颜色值；Shift 点击/框选多个标注') : tr('在选区内绘制，Esc 取消')}`}
      </div>

      {colorToast && (
        <div data-shot-color-toast className="pointer-events-none fixed left-1/2 top-4 z-40 -translate-x-1/2 rounded-lg bg-black/80 px-3 py-1.5 text-[12px] text-white shadow-xl backdrop-blur">
          {colorToast}
        </div>
      )}

      {/* 快捷键帮助 */}
      {helpOpen && (
        <div data-shot-help-panel className="fixed inset-0 z-40 flex items-center justify-center bg-black/45" onClick={() => setHelpOpen(false)}>
          <div className="w-[min(520px,calc(100vw-40px))] rounded-xl border border-white/15 bg-[#171b24]/98 p-4 text-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between text-[13px] font-medium">
              <span className="flex items-center gap-1.5"><HelpCircle className="h-4 w-4 text-[var(--color-accent)]" />{tr('快捷键与操作')}</span>
              <button onClick={() => setHelpOpen(false)} title={tr('关闭')} className="flex h-6 w-6 items-center justify-center rounded text-white/70 hover:bg-white/10"><X className="h-3.5 w-3.5" /></button>
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[12px] text-white/80">
              {[
                [tr('工具快捷键'), 'V R O A L P T M B Z H N'],
                [tr('撤销 / 重做'), 'Ctrl+Z / Ctrl+Y'],
                [tr('复制 / 粘贴标注'), 'Ctrl+C / Ctrl+V'],
                [tr('全选标注 / 删除'), 'Ctrl+A / Delete'],
                [tr('移动选区或标注'), tr('方向键（Shift 10px）')],
                [tr('多选标注'), tr('Shift+点击 / Shift+拖动框选')],
                [tr('确认 / 取消'), 'Enter / Esc'],
                [tr('缩放 / 平移'), tr('滚轮 / 空格或中键拖动')],
                [tr('取色'), tr('选择模式下点击选区内空白像素，复制颜色值')],
                [tr('贴图置顶'), tr('工具栏「贴图」按钮')],
                [tr('快捷键帮助'), '?'],
              ].map(([k, v]) => (
                <div key={k} className="flex items-start justify-between gap-2 border-b border-white/5 py-1">
                  <span className="shrink-0 text-white/55">{k}</span><span className="text-right text-white/85">{v}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {ocrOpen && (
        <div data-shot-ocr-panel className="fixed left-1/2 top-1/2 z-40 flex w-[min(600px,calc(100vw-40px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-2 rounded-xl border border-white/15 bg-[#171b24]/98 p-3 text-white shadow-2xl backdrop-blur">
          <div className="flex items-center justify-between text-[12.5px] font-medium">
            <span className="flex items-center gap-1.5"><ScanText className="h-4 w-4 text-[var(--color-accent)]" />{tr('识别文字')}</span>
            <div className="flex items-center gap-2">
              <select data-shot-ocr-lang value={ocrLang} onChange={(e) => setOcrLang(e.target.value)} title={tr('识别语言')} className={`${selectCls} w-[112px]`}>
                <option value="" className="bg-[#171b24]">{tr('自动')}</option>
                {ocrLang && !ocrLangs.includes(ocrLang) && <option value={ocrLang} className="bg-[#171b24]">{ocrLang}</option>}
                {ocrLangs.map((l) => <option key={l} value={l} className="bg-[#171b24]">{l}</option>)}
              </select>
              <button data-shot-ocr-close onClick={() => setOcrOpen(false)} title={tr('关闭')}
                className="flex h-7 w-7 items-center justify-center rounded-md text-white/70 hover:bg-white/10 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          {ocrLoading ? (
            <div className="flex h-28 items-center justify-center text-[12px] text-white/70">{tr('正在识别文字…')}</div>
          ) : ocrError ? (
            <div data-shot-ocr-error className="rounded-lg bg-red-500/10 px-3 py-3 text-[12px] leading-relaxed text-red-200">{ocrError}</div>
          ) : (
            <textarea data-shot-ocr-text value={ocrText} onChange={(e) => setOcrText(e.target.value)}
              className="h-48 w-full resize-none rounded-lg border border-white/15 bg-black/30 p-2 text-[12.5px] leading-relaxed whitespace-pre-wrap text-white/90 outline-none" />
          )}
          {!ocrLoading && !ocrError && (
            <div className="flex items-center justify-end gap-2">
              {ocrCopied && <span className="mr-auto text-[11.5px] text-[var(--color-accent)]">{tr('已复制到剪贴板')}</span>}
              <button data-shot-ocr-attach onClick={() => insertOcr('attach')} disabled={!ocrText.trim()} title={tr('作为文本附件加入当前对话')}
                className="flex h-7 items-center rounded-md border border-white/20 px-2.5 text-[12px] text-white/85 hover:bg-white/10 disabled:opacity-40">
                {tr('作为文本附件')}
              </button>
              <button data-shot-ocr-insert onClick={() => insertOcr('insert')} disabled={!ocrText.trim()} title={tr('插入当前对话输入框')}
                className="flex h-7 items-center rounded-md border border-[color:color-mix(in_srgb,var(--color-accent)_50%,transparent)] px-2.5 text-[12px] text-[var(--color-accent)] hover:bg-[color:color-mix(in_srgb,var(--color-accent)_15%,transparent)] disabled:opacity-40">
                {tr('插入输入框')}
              </button>
              <button data-shot-ocr-copy onClick={copyOcr} disabled={!ocrText.trim()}
                className="flex h-7 items-center rounded-md bg-[var(--color-accent)] px-2.5 text-[12px] font-medium text-[var(--color-bg-base)] hover:bg-[var(--color-accent-dim)] disabled:opacity-40">
                {tr('复制')}
              </button>
              <button data-shot-ocr-done onClick={() => setOcrOpen(false)}
                className="flex h-7 items-center rounded-md px-2.5 text-[12px] text-white/80 hover:bg-white/10 hover:text-white">
                {tr('关闭')}
              </button>
            </div>
          )}
        </div>
      )}

      {textPos && (
        <div ref={editRef} data-shot-text contentEditable suppressContentEditableWarning spellCheck={false}
          role="textbox" aria-multiline="true" data-placeholder={tr('输入文字…')}
          className="shot-text-edit fixed z-30"
          onInput={(e) => { textValRef.current = readEditableText(e.currentTarget) }}
          onPaste={(e) => {
            e.preventDefault()
            const text = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n')
            if (text) insertEditableText(text)
          }}
          onPointerDown={(e) => e.stopPropagation()}
          onBlur={() => closeText(true)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); closeText(true) }
            else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeText(false) }
            else if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); insertEditableText('\n') }
          }}
          style={{
            left: textPos.x * view.scale + view.tx,
            top: textPos.y * view.scale + view.ty,
            width: textAlign === 'left' ? 'max-content' : editMaxW * view.scale,
            maxWidth: editMaxW * view.scale,
            minWidth: 24,
            minHeight: textSize * 1.25 * view.scale,
            color: isTransparent(color) ? '#ffffff' : color,
            fontFamily: FONT_FAMILY,
            fontWeight: textWeight,
            fontSize: textSize * view.scale,
            lineHeight: 1.25,
            padding: 0,
            border: 'none',
            outline: '1.5px solid var(--color-accent)',
            borderRadius: 2,
            background: textBg ? 'rgba(0,0,0,0.55)' : 'rgba(0,0,0,0.35)',
            boxSizing: 'border-box',
            overflow: 'hidden',
            whiteSpace: 'pre-wrap',
            overflowWrap: 'break-word',
            wordBreak: 'break-word',
            caretColor: 'var(--color-accent)',
            textAlign,
          }} />
      )}
    </div>
  )
}

function clampRectToDisplay(r: ScreenshotRect, W: number, H: number): Rect {
  const x = clamp(Math.round(r.x), 0, Math.max(0, W - 4))
  const y = clamp(Math.round(r.y), 0, Math.max(0, H - 4))
  const w = clamp(Math.round(r.w), 4, Math.max(4, W - x))
  const h = clamp(Math.round(r.h), 4, Math.max(4, H - y))
  return { x, y, w, h }
}
