import { useEffect, useRef } from 'react'
import { tr } from '@lingshell/shared'
import { useLook } from '../../lib/appearance.js'

/** 档位显示名（模型面板与滑杆共用，避免两处各写一份） */
export function thinkingLabel(lv: string, fallback?: string): string {
  if (lv === 'off' || lv === 'none' || lv === 'disabled') return tr('关')
  if (lv === 'minimal') return tr('最低')
  if (lv === 'low') return tr('低')
  if (lv === 'medium') return tr('中')
  if (lv === 'high') return tr('高')
  if (lv === 'xhigh') return tr('超高')
  if (lv === 'max') return tr('最高')
  if (lv === 'ultra') return tr('极致')
  if (lv === 'persistent') return tr('持续')
  return fallback ?? lv
}

export type ElectricIntensity = 0 | 1 | 2 | 3

const OFF_LEVELS = new Set(['off', 'none', 'disabled'])

/** 外圈电流强度：高 3（快、密）> 中 2 > 低 1（慢、疏），关 0 */
export function electricLevelOf<T extends string>(value: T, levels: readonly T[]): ElectricIntensity {
  if (levels.length < 2 || !levels.includes(value) || OFF_LEVELS.has(value)) return 0
  if (value === 'high' || value === 'xhigh' || value === 'max' || value === 'ultra' || value === 'persistent') return 3
  if (value === 'medium') return 2
  if (value === 'minimal' || value === 'low') return 1
  const usable = levels.filter((lv) => !OFF_LEVELS.has(lv))
  const idx = usable.indexOf(value)
  if (idx < 0) return 0
  const ratio = usable.length > 1 ? idx / (usable.length - 1) : 1
  return ratio <= 1 / 3 ? 1 : ratio <= 2 / 3 ? 2 : 3
}

const isElectricLevel = (n: ElectricIntensity): n is 1 | 2 | 3 => n > 0

/** 是否是该模型的最高推理档 */
export const isMaxThinkingLevel = (value: string, levels: readonly string[]): boolean =>
  levels.length > 1 && levels[levels.length - 1] === value

// 档位越高粒子越快、越密；off 也留几颗，表示"还活着"而不是一根死条
const SPEED: Record<ElectricIntensity, number> = { 0: 0.12, 1: 0.32, 2: 0.62, 3: 1.15 }
const COUNT: Record<ElectricIntensity, number> = { 0: 8, 1: 13, 2: 20, 3: 30 }

const TRACK_H = 22
// 左右留出空间给逸散出来的电弧和电子（原来 10px 会贴着画布边缘裁掉）
const PAD_X = 18
const MAX_PARTICLES = 30
const RING_INSET = 3.5

interface Particle { x: number; y: number; r: number; v: number; o: number }
interface RingPoint { x: number; y: number; nx: number; ny: number }
interface ElectricGeometry { x: number; y: number; w: number; h: number; r: number }
interface CurrentTint { body: string; glow: string; core: string }
interface ElectricMote {
  x: number; y: number; px: number; py: number
  vx: number; vy: number; age: number; max: number
  r: number; tint: number; seed: number
}
interface EscapedArc {
  t: number; ang: number; len: number; width: number
  age: number; max: number; tint: number; seed: number; fork: number
}

const CURRENT_TINTS: CurrentTint[] = [
  { body: 'rgba(196, 181, 253, 0.95)', glow: 'rgba(139, 92, 246, 0.95)', core: 'rgba(255, 255, 255, 0.95)' },
  { body: 'rgba(125, 211, 252, 0.95)', glow: 'rgba(56, 189, 248, 0.9)', core: 'rgba(255, 255, 255, 0.95)' },
  { body: 'rgba(224, 231, 255, 0.95)', glow: 'rgba(165, 180, 252, 0.9)', core: 'rgba(255, 255, 255, 1)' },
]
const ELECTRON_RGB = ['rgba(196, 181, 253,', 'rgba(125, 211, 252,', 'rgba(255, 255, 255,']

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.arcTo(x + w, y, x + w, y + h, rr)
  ctx.arcTo(x + w, y + h, x, y + h, rr)
  ctx.arcTo(x, y + h, x, y, rr)
  ctx.arcTo(x, y, x + w, y, rr)
  ctx.closePath()
}

/** 圆角矩形边框上按比例 t（0..1，顺时针）取点及外法线，供电流沿轨道运动 */
function ringPointAt(t: number, x: number, y: number, w: number, h: number, r: number): RingPoint {
  const rr = Math.min(r, w / 2, h / 2)
  const a = Math.max(0, w - 2 * rr)
  const b = Math.max(0, h - 2 * rr)
  const arc = (Math.PI * rr) / 2
  const total = 2 * a + 2 * b + 4 * arc
  let d = (((t % 1) + 1) % 1) * total
  if (d < a) return { x: x + rr + d, y, nx: 0, ny: -1 }
  d -= a
  if (d < arc) { const ang = -Math.PI / 2 + d / Math.max(rr, 0.0001); return { x: x + w - rr + Math.cos(ang) * rr, y: y + rr + Math.sin(ang) * rr, nx: Math.cos(ang), ny: Math.sin(ang) } }
  d -= arc
  if (d < b) return { x: x + w, y: y + rr + d, nx: 1, ny: 0 }
  d -= b
  if (d < arc) { const ang = d / Math.max(rr, 0.0001); return { x: x + w - rr + Math.cos(ang) * rr, y: y + h - rr + Math.sin(ang) * rr, nx: Math.cos(ang), ny: Math.sin(ang) } }
  d -= arc
  if (d < a) return { x: x + w - rr - d, y: y + h, nx: 0, ny: 1 }
  d -= a
  if (d < arc) { const ang = Math.PI / 2 + d / Math.max(rr, 0.0001); return { x: x + rr + Math.cos(ang) * rr, y: y + h - rr + Math.sin(ang) * rr, nx: Math.cos(ang), ny: Math.sin(ang) } }
  d -= arc
  if (d < b) return { x, y: y + h - rr - d, nx: -1, ny: 0 }
  d -= b
  const ang = Math.PI + d / Math.max(rr, 0.0001)
  return { x: x + rr + Math.cos(ang) * rr, y: y + rr + Math.sin(ang) * rr, nx: Math.cos(ang), ny: Math.sin(ang) }
}

const ringGeometryOf = (usable: number, top: number): ElectricGeometry => ({
  x: PAD_X - RING_INSET,
  y: top - RING_INSET,
  w: usable + RING_INSET * 2,
  h: TRACK_H + RING_INSET * 2,
  r: (TRACK_H + RING_INSET * 2) / 2,
})

/** 加法混合描线：外发光 + 白热芯，电流叠加处自然过曝 */
function drawGlowLine(ctx: CanvasRenderingContext2D, pts: { x: number; y: number }[], tint: CurrentTint, width: number, alpha: number) {
  if (pts.length < 2 || alpha <= 0.02) return
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.globalAlpha = alpha
  ctx.shadowColor = tint.glow
  ctx.shadowBlur = 8
  ctx.strokeStyle = tint.body
  ctx.lineWidth = width
  ctx.beginPath()
  pts.forEach((p, i) => { if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y) })
  ctx.stroke()
  ctx.shadowBlur = 0
  ctx.strokeStyle = tint.core
  ctx.lineWidth = Math.max(0.55, width * 0.42)
  ctx.stroke()
  ctx.restore()
}

/** 轨道外层的等离子体辉光（电子弥散的底层） */
function drawElectricAura(ctx: CanvasRenderingContext2D, g: ElectricGeometry, electric: 1 | 2 | 3) {
  const alpha = electric === 3 ? 0.13 : electric === 2 ? 0.08 : 0.05
  const width = electric === 3 ? 13 : electric === 2 ? 9 : 7
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  ctx.lineJoin = 'round'
  ctx.shadowColor = 'rgba(124, 92, 255, 0.9)'
  ctx.shadowBlur = 12
  roundRect(ctx, g.x, g.y, g.w, g.h, g.r)
  ctx.strokeStyle = `rgba(139, 92, 246, ${alpha})`
  ctx.lineWidth = width
  ctx.stroke()
  ctx.restore()
}

/** 底环 + 沿轨道环绕的多股锯齿电流（高 > 中 > 低：速度、粗细、股数递减） */
function drawRingAndOrbitArcs(ctx: CanvasRenderingContext2D, g: ElectricGeometry, electric: 1 | 2 | 3, time: number, animate: boolean) {
  const flickBase = electric === 3 ? 0.5 : electric === 2 ? 0.34 : 0.24
  const flick = animate ? 0.82 + 0.18 * Math.sin(time * 0.031) * Math.sin(time * 0.017 + 1) : 1
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  ctx.shadowColor = 'rgba(139, 92, 246, 0.9)'
  ctx.shadowBlur = 7
  roundRect(ctx, g.x, g.y, g.w, g.h, g.r)
  ctx.strokeStyle = `rgba(196, 181, 253, ${flickBase * flick})`
  ctx.lineWidth = electric === 3 ? 1.3 : electric === 2 ? 1 : 0.9
  ctx.stroke()
  ctx.restore()

  const phaseSpeed = electric === 3 ? 0.00062 : electric === 2 ? 0.00028 : 0.00016
  const phase = animate ? (time * phaseSpeed) % 1 : 0.12
  const amp = electric === 3 ? 2.6 : electric === 2 ? 1.5 : 1
  const specs = electric === 3
    ? [
        { off: 0, len: 0.16, width: 2.4, tint: 0 },
        { off: 0.36, len: 0.12, width: 1.8, tint: 1 },
        { off: 0.68, len: 0.1, width: 1.5, tint: 2 },
      ]
    : electric === 2
      ? [
          { off: 0.05, len: 0.14, width: 1.9, tint: 0 },
          { off: 0.56, len: 0.1, width: 1.5, tint: 1 },
        ]
      : [
          { off: 0.08, len: 0.12, width: 1.4, tint: 1 },
        ]
  for (let di = 0; di < specs.length; di++) {
    const s = specs[di]
    const start = (phase + s.off) % 1
    const steps = 22
    const pts: { x: number; y: number }[] = []
    for (let i = 0; i <= steps; i++) {
      const tt = start + s.len * (i / steps)
      const p = ringPointAt(tt, g.x, g.y, g.w, g.h, g.r)
      // 中段抖动形成锯齿电弧，两端收回到环线上
      const edge = Math.sin((Math.PI * i) / steps)
      const jitter = animate
        ? (Math.sin(tt * 560 + time * 0.022 + di * 2.1) * Math.cos(tt * 233 - time * 0.013 + di) * 0.65
            + Math.sin(tt * 1103 + time * 0.041 + di * 4.3) * 0.35) * amp * edge
        : Math.sin(tt * 560 + di) * Math.cos(tt * 233) * amp * 0.7 * edge
      pts.push({ x: p.x + p.nx * jitter, y: p.y + p.ny * jitter })
    }
    drawGlowLine(ctx, pts, CURRENT_TINTS[s.tint], s.width, flick)
  }
}

/** 从环上随机向外逸散的短电弧；路径每帧轻微抽动，像噼啪放电 */
function drawEscapedArcs(ctx: CanvasRenderingContext2D, arcs: EscapedArc[], g: ElectricGeometry, time: number) {
  for (const a of arcs) {
    const prog = Math.min(1, Math.max(0, a.age / a.max))
    const alpha = Math.sin(Math.PI * prog) * (0.72 + 0.28 * Math.sin(a.seed * 1.7 + time * 0.08))
    if (alpha <= 0.02) continue
    const p = ringPointAt(a.t, g.x, g.y, g.w, g.h, g.r)
    const ca = Math.cos(a.ang)
    const sa = Math.sin(a.ang)
    const nx = -sa
    const ny = ca
    const sx = p.x + p.nx * 1.2
    const sy = p.y + p.ny * 1.2
    const segs = 5
    const pts: { x: number; y: number }[] = [{ x: sx, y: sy }]
    for (let j = 1; j <= segs; j++) {
      const f = j / segs
      const kink = j === segs
        ? 0
        : ((j % 2 ? 1 : -1) * 0.55 + Math.sin(a.seed * 7 + j * 4.7 + time * 0.045) * 0.45) * 2.1 * (1 - f * 0.45)
      pts.push({ x: sx + ca * a.len * f + nx * kink, y: sy + sa * a.len * f + ny * kink })
    }
    const tint = CURRENT_TINTS[a.tint]
    drawGlowLine(ctx, pts, tint, a.width, alpha)
    if (a.fork) {
      const fk = 0.52
      const bx = sx + ca * a.len * fk
      const by = sy + sa * a.len * fk
      const bang = a.ang + a.fork * (0.55 + 0.25 * Math.sin(a.seed * 3 + time * 0.03))
      const bc = Math.cos(bang)
      const bs = Math.sin(bang)
      const bl = a.len * 0.45
      const bpts: { x: number; y: number }[] = [{ x: bx, y: by }]
      for (let j = 1; j <= 3; j++) {
        const f = j / 3
        const wob = j === 3 ? 0 : (j % 2 ? 1 : -1) * 1.1
        bpts.push({ x: bx + bc * bl * f - bs * wob, y: by + bs * bl * f + bc * wob })
      }
      drawGlowLine(ctx, bpts, tint, a.width * 0.65, alpha * 0.8)
    }
  }
}

/** 逸散出来的电子：点状亮核 + 柔和光晕，高速时带一小段拖尾 */
function drawElectrons(ctx: CanvasRenderingContext2D, electrons: ElectricMote[], w: number, h: number) {
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  for (const e of electrons) {
    const fadeIn = Math.min(1, e.age / 0.12)
    const remain = e.max - e.age
    const fadeOut = Math.min(1, remain / 0.5)
    // 靠近画布边缘淡出，避免粒子被硬裁成半颗
    const edge = Math.max(0, Math.min(1, e.x / 7, (w - e.x) / 7, e.y / 7, (h - e.y) / 7))
    const a = Math.max(0, fadeIn * fadeOut * edge)
    if (a <= 0.02) continue
    const rgb = ELECTRON_RGB[e.tint]
    ctx.fillStyle = `${rgb}${(a * 0.28).toFixed(3)})`
    ctx.beginPath()
    ctx.arc(e.x, e.y, e.r * 2.8, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = `${rgb}${(a * 0.92).toFixed(3)})`
    ctx.beginPath()
    ctx.arc(e.x, e.y, e.r, 0, Math.PI * 2)
    ctx.fill()
    const sp = Math.hypot(e.vx, e.vy)
    if (sp > 12) {
      ctx.strokeStyle = `${rgb}${(a * 0.35).toFixed(3)})`
      ctx.lineWidth = Math.max(0.5, e.r * 0.7)
      ctx.beginPath()
      ctx.moveTo(e.px, e.py)
      ctx.lineTo(e.x, e.y)
      ctx.stroke()
    }
  }
  ctx.restore()
}

// CSS 自定义属性取出来是 var() 字面量，喂给 canvas 会变成黑色；这里用固定色值（深浅主题都可见）

/**
 * 推理等级滑杆：渐变轨道 + 粒子，四档吸附（thinking 只有离散档位，不做连续值）。
 * 高 / 中 / 低档外圈都有环绕电流 + 随机逸散电弧 + 电子弥散（高 > 中 > 低：速度与密度递减）。
 * 只在模型面板打开时挂载，卸载即停 rAF；界面动效关掉时退化为静态渐变（不跟随系统「减少动画」）。
 */
export function ThinkingBar<T extends string>({ value, levels, onChange, disabled, labelOf }: {
  value: T
  levels: readonly T[]   // 该模型可用的档位（升序），通常就是 THINKING_LEVELS
  onChange: (lv: T) => void
  disabled?: boolean
  /** 档位名称；外部 CLI 可传入自己的文案 */
  labelOf?: (lv: T) => string
}) {
  const fx = useLook().look.uiEffects
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const fracRef = useRef(0)
  const levelRef = useRef(value)
  const levelsRef = useRef(levels)
  const paintRef = useRef<() => void>(() => {})

  const idx = Math.max(0, levels.indexOf(value))
  const electric = electricLevelOf(value, levels)
  // 端点贴边：off 在最左、high 在最右，不留空档
  const frac = levels.length > 1 ? idx / (levels.length - 1) : 0

  useEffect(() => { fracRef.current = frac }, [frac])
  useEffect(() => { levelRef.current = value }, [value])
  useEffect(() => { levelsRef.current = levels }, [levels])

  useEffect(() => {
    const wrap = wrapRef.current
    const canvas = canvasRef.current
    if (!wrap || !canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    // 粒子是用户明确要的视觉效果：即使系统开了「减少动效」也保留（只降低密度），否则看起来就是一根死条
    let w = 0
    let h = 0
    const accent = '#7c5cff'
    const gradTo = '#c084fc'
    const track = '#3f3f46'

    const readColors = () => {
      // 固定色值：自定义属性取出来可能是 var()/oklch 字面量，喂给 canvas 会画不出来
    }
    readColors()

    const particles: Particle[] = []
    for (let i = 0; i < MAX_PARTICLES; i++) {
      particles.push({
        x: Math.random() * 320,
        y: 0.18 + Math.random() * 0.64,
        r: 0.6 + Math.random() * 1.5,
        v: 0.45 + Math.random() * 0.9,
        o: 0.25 + Math.random() * 0.6,
      })
    }

    const electrons: ElectricMote[] = []
    const escaped: EscapedArc[] = []
    let electronAcc = 0
    let arcAcc = 0
    let lastElectric: ElectricIntensity = 0

    const spawnElectron = (lv: 1 | 2 | 3, g: ElectricGeometry) => {
      const p = ringPointAt(Math.random(), g.x, g.y, g.w, g.h, g.r)
      const spread = lv === 3 ? 1.9 : lv === 2 ? 1.2 : 0.85
      const ang = Math.atan2(p.ny, p.nx) + (Math.random() - 0.5) * spread
      const speed = lv === 3 ? 10 + Math.random() * 26 : lv === 2 ? 4 + Math.random() * 11 : 2 + Math.random() * 5
      const x = p.x + p.nx * 1.5
      const y = p.y + p.ny * 1.5
      electrons.push({
        x, y, px: x, py: y,
        vx: Math.cos(ang) * speed - p.ny * (Math.random() - 0.5) * 10,
        vy: Math.sin(ang) * speed + p.nx * (Math.random() - 0.5) * 10,
        age: 0,
        max: lv === 3 ? 0.7 + Math.random() * 1.3 : lv === 2 ? 1.1 + Math.random() * 1.5 : 1.4 + Math.random() * 1.6,
        r: 0.45 + Math.random() * (lv === 3 ? 1.3 : lv === 2 ? 0.9 : 0.7),
        tint: Math.floor(Math.random() * ELECTRON_RGB.length),
        seed: Math.random() * 100,
      })
    }

    const spawnArc = (lv: 1 | 2 | 3, g: ElectricGeometry) => {
      const t = Math.random()
      const p = ringPointAt(t, g.x, g.y, g.w, g.h, g.r)
      const nAng = Math.atan2(p.ny, p.nx)
      escaped.push({
        t,
        ang: nAng + (Math.random() - 0.5) * (lv === 3 ? 1.7 : lv === 2 ? 1.2 : 0.9),
        len: lv === 3 ? 4 + Math.random() * 7 : lv === 2 ? 2.5 + Math.random() * 4 : 1.8 + Math.random() * 3,
        width: lv === 3 ? 1.1 + Math.random() * 1.1 : lv === 2 ? 0.8 + Math.random() * 0.6 : 0.7 + Math.random() * 0.4,
        age: 0,
        max: lv === 3 ? 0.14 + Math.random() * 0.22 : lv === 2 ? 0.18 + Math.random() * 0.24 : 0.2 + Math.random() * 0.24,
        tint: Math.floor(Math.random() * CURRENT_TINTS.length),
        seed: Math.random() * 100,
        fork: Math.random() < (lv === 3 ? 0.45 : lv === 2 ? 0.2 : 0.1) ? (Math.random() < 0.5 ? -1 : 1) : 0,
      })
    }

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      w = wrap.clientWidth
      h = wrap.clientHeight
      canvas.width = Math.max(1, Math.round(w * dpr))
      canvas.height = Math.max(1, Math.round(h * dpr))
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(wrap)

    // 换主题 / 换深浅色时色值会变，重读一次（只监听根节点，不影响性能）
    const mo = new MutationObserver(readColors)
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] })

    const draw = (now: number, dt: number) => {
      const lv = levelRef.current
      const lvs = levelsRef.current
      const lvElectric = electricLevelOf(lv, lvs)
      const speed = SPEED[lvElectric] ?? 0.3
      const count = Math.min(COUNT[lvElectric] ?? 12, MAX_PARTICLES)
      const usable = Math.max(1, w - PAD_X * 2)
      const fillW = Math.max(0, usable * fracRef.current)
      const top = (h - TRACK_H) / 2
      const geo = ringGeometryOf(usable, top)

      ctx.clearRect(0, 0, w, h)

      roundRect(ctx, PAD_X, top, usable, TRACK_H, TRACK_H / 2)
      ctx.fillStyle = track
      ctx.fill()

      const g = ctx.createLinearGradient(PAD_X, 0, PAD_X + fillW, 0)
      g.addColorStop(0, accent)
      g.addColorStop(1, gradTo)

      ctx.save()
      roundRect(ctx, PAD_X, top, fillW, TRACK_H, TRACK_H / 2)
      ctx.clip()
      ctx.fillStyle = g
      if (fillW > 0.5) ctx.fillRect(PAD_X, top, fillW, TRACK_H)

      // 粒子：亮色 + 阴影，深浅主题下都能看见（界面动效关掉时整段跳过）
      if (fx) {
        ctx.globalCompositeOperation = 'lighter'
        for (let i = 0; i < count; i++) {
          const p = particles[i]
          p.x += (0.15 + p.v * speed) * dt * 0.00022 * usable
          if (p.x > usable + 6) p.x = -6
          p.y += (Math.random() - 0.5) * 0.01
          p.y = Math.min(0.85, Math.max(0.15, p.y))
          ctx.beginPath()
          ctx.arc(PAD_X + p.x, top + p.y * TRACK_H, p.r, 0, Math.PI * 2)
          ctx.fillStyle = `rgba(255,255,255,${p.o})`
          ctx.fill()
        }
        ctx.globalCompositeOperation = 'source-over'
      }
      ctx.restore()

      // 最高档 / 中等档：轨道外圈电流 + 随机逸散电弧 + 电子弥散
      if (isElectricLevel(lvElectric)) {
        if (fx) {
          const dtSec = dt / 1000
          if (dtSec > 0) {
            if (lastElectric === 0) {
              const n = lvElectric === 3 ? 26 : lvElectric === 2 ? 12 : 6
              for (let i = 0; i < n; i++) spawnElectron(lvElectric, geo)
              for (let i = 0; i < (lvElectric === 3 ? 3 : 1); i++) spawnArc(lvElectric, geo)
            } else if (lvElectric > lastElectric) {
              for (let i = 0; i < (lvElectric === 3 ? 4 : 2); i++) spawnArc(lvElectric, geo)
            }
            lastElectric = lvElectric
            electronAcc += (lvElectric === 3 ? 78 : lvElectric === 2 ? 24 : 10) * dtSec
            const maxElectrons = lvElectric === 3 ? 140 : lvElectric === 2 ? 70 : 30
            while (electronAcc >= 1) {
              electronAcc -= 1
              if (electrons.length < maxElectrons) spawnElectron(lvElectric, geo)
            }
            arcAcc += (lvElectric === 3 ? 13 : lvElectric === 2 ? 4.5 : 1.8) * dtSec
            const maxArcs = lvElectric === 3 ? 10 : lvElectric === 2 ? 5 : 2
            while (arcAcc >= 1) {
              arcAcc -= 1
              if (escaped.length < maxArcs) spawnArc(lvElectric, geo)
            }
            const damp = Math.exp(-2.1 * dtSec)
            for (let i = electrons.length - 1; i >= 0; i--) {
              const e = electrons[i]
              e.age += dtSec
              if (e.age >= e.max) { electrons.splice(i, 1); continue }
              e.px = e.x; e.py = e.y
              e.vx += Math.sin(e.seed + now * 0.005) * 8 * dtSec
              e.vy += Math.cos(e.seed * 1.7 + now * 0.004) * 8 * dtSec
              e.vx *= damp
              e.vy *= damp
              e.x += e.vx * dtSec
              e.y += e.vy * dtSec
            }
            for (let i = escaped.length - 1; i >= 0; i--) {
              escaped[i].age += dtSec
              if (escaped[i].age >= escaped[i].max) escaped.splice(i, 1)
            }
          }
          drawElectricAura(ctx, geo, lvElectric)
          drawElectrons(ctx, electrons, w, h)
          drawRingAndOrbitArcs(ctx, geo, lvElectric, now, true)
          drawEscapedArcs(ctx, escaped, geo, now)
        } else {
          drawElectricAura(ctx, geo, lvElectric)
          drawRingAndOrbitArcs(ctx, geo, lvElectric, 0, false)
        }
      } else if (fx && (lastElectric !== 0 || electrons.length || escaped.length)) {
        lastElectric = 0
        electronAcc = 0
        arcAcc = 0
        electrons.length = 0
        escaped.length = 0
      }

      // 拖柄：放在填充末端，和吸附档位对齐
      const knobX = PAD_X + fillW
      ctx.save()
      ctx.shadowColor = 'rgba(15, 23, 42, 0.28)'
      ctx.shadowBlur = 7
      ctx.shadowOffsetY = 1
      ctx.beginPath()
      ctx.arc(knobX, h / 2, 10, 0, Math.PI * 2)
      ctx.fillStyle = '#ffffff'
      ctx.fill()
      ctx.restore()
      ctx.beginPath()
      ctx.arc(knobX, h / 2, 10, 0, Math.PI * 2)
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.08)'
      ctx.lineWidth = 1
      ctx.stroke()

      // 不支持的档位标个灰点，说明"这里理论上有一档"
      if (lvs.length > 1) {
        for (let i = 0; i < lvs.length; i++) {
          const x = PAD_X + usable * (i / (lvs.length - 1))
          if (Math.abs(x - knobX) < 11) continue
          ctx.beginPath()
          ctx.arc(x, h / 2, 1.6, 0, Math.PI * 2)
          ctx.fillStyle = 'rgba(255, 255, 255, 0.55)'
          ctx.fill()
        }
      }
    }

    paintRef.current = () => draw(performance.now(), 0)

    let raf = 0
    let last = 0
    if (fx) {
      const loop = (now: number) => {
        const dt = last ? Math.min(48, now - last) : 16
        last = now
        draw(now, dt)
        raf = requestAnimationFrame(loop)
      }
      raf = requestAnimationFrame(loop)
    } else {
      paintRef.current()   // 没有动效：静态画一帧（渐变 + 拖柄），档位变化时再补
    }

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      mo.disconnect()
    }
  }, [fx])

  // 动效关闭时没有 rAF，档位变了手动补一帧
  useEffect(() => { paintRef.current() }, [value, levels.length])

  const pickAt = (clientX: number) => {
    const wrap = wrapRef.current
    const lvs = levelsRef.current
    if (!wrap || disabled || lvs.length === 0) return
    const rect = wrap.getBoundingClientRect()
    const usable = rect.width - PAD_X * 2
    if (usable <= 0) return
    const fr = Math.max(0, Math.min(1, (clientX - rect.left - PAD_X) / usable))
    let best = -1
    let bd = Infinity
    for (let i = 0; i < lvs.length; i++) {
      const d = Math.abs((lvs.length > 1 ? i / (lvs.length - 1) : 0) - fr)
      if (d < bd) { bd = d; best = i }
    }
    const next = lvs[best]
    if (next && next !== value) onChange(next)
  }

  const onKey = (e: React.KeyboardEvent) => {
    if (disabled || levels.length === 0) return
    const step = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1
      : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const next = levels[Math.max(0, Math.min(levels.length - 1, idx + step))]
    if (next && next !== value) onChange(next)
  }

  const levelText = labelOf ? labelOf(value) : thinkingLabel(value)
  return (
    <div className={`px-3 pb-1.5 pt-1 select-none ${disabled ? 'opacity-50' : ''}`} data-thinking-bar data-thinking-max={electric === 3 ? 'true' : undefined} data-thinking-electric={electric > 0 ? String(electric) : undefined}>
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[12px] text-[var(--color-text-secondary)]">{tr('推理等级')}</span>
        <span className="text-[12px] font-medium text-[var(--color-accent)]" data-thinking-level={value}>
          {levelText}
        </span>
      </div>
      <div
        ref={wrapRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={tr('推理等级')}
        aria-valuemin={1}
        aria-valuemax={levels.length}
        aria-valuenow={idx + 1}
        aria-valuetext={levelText}
        aria-disabled={disabled || undefined}
        data-thinking-track
        onKeyDown={onKey}
        onPointerDown={(e) => {
          if (disabled) return
          e.currentTarget.setPointerCapture(e.pointerId)
          pickAt(e.clientX)
        }}
        onPointerMove={(e) => { if (e.buttons === 1) pickAt(e.clientX) }}
        className="relative h-16 w-full cursor-pointer touch-none rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[color:color-mix(in_srgb,var(--color-accent)_45%,transparent)]"
      >
        <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />
      </div>
    </div>
  )
}
