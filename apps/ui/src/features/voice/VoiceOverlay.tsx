// 语音输入覆盖层：环形声波 + 横向声波翼（Canvas 2D）。
// 中央圆环就是频谱本体（环形尖刺、向内点状射线、虚线轨道、旋转亮弧）；
// 左右两侧的横向频谱线直接从圆环边缘生出、向外展开，和圆环共用同一组频率、同一条轮廓光。
// 录音阶段读取 AnalyserNode 的真实频率数据；启动 / 收尾阶段用合成律动保持生命感。
// 只做视觉动效，不保存原始音频。动效跟随「设置 → 通用 → 界面动效」；关掉时画静态形状。
import { useEffect, useRef } from 'react'
import { Loader2, RotateCcw, Square, X } from 'lucide-react'
import { tr } from '@lingshell/shared'
import { useLook } from '../../lib/appearance.js'
import type { VoicePhase } from './useVoiceInput.js'
import { mapSpectrum, SPECTRUM_BAR_COUNT } from './spectrum.js'

interface Particle { x: number; y: number; r: number; vx: number; vy: number; a: number; ph: number }
interface Mote { side: -1 | 1; q: number; sp: number; off: number; r: number; ph: number }
type RGB = [number, number, number]

const WING_SAMPLES = 32

function parseRGB(color: string): RGB {
  const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(color)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [45, 212, 191]
}

function rgba([r, g, b]: RGB, a: number): string {
  const alpha = Math.max(0, Math.min(1, a))
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function lighten([r, g, b]: RGB, t: number): RGB {
  return [Math.round(r + (255 - r) * t), Math.round(g + (255 - g) * t), Math.round(b + (255 - b) * t)]
}

function mixRGB(a: RGB, b: RGB, t: number): RGB {
  const k = Math.max(0, Math.min(1, t))
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ]
}

function formatTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

export function VoiceOverlay({ phase, transcript, elapsedMs, level, spectrum, error, onStop, onCancel, onRetry }: {
  phase: VoicePhase
  transcript: string
  elapsedMs: number
  level: number
  /** 实时字节频谱（0–255）；未录音时返回 null */
  spectrum: () => Uint8Array | null
  error: string
  onStop: () => void
  onCancel: () => void
  onRetry: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const levelRef = useRef(level)
  levelRef.current = level
  const spectrumRef = useRef(spectrum)
  spectrumRef.current = spectrum
  const fx = useLook().look.uiEffects

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const accent = parseRGB(getComputedStyle(canvas).color)
    const accentLight = lighten(accent, 0.66)
    const accentDeep: RGB = [Math.round(accent[0] * 0.42), Math.round(accent[1] * 0.5), Math.round(accent[2] * 0.64)]
    const N = SPECTRUM_BAR_COUNT
    const mapped = new Float32Array(N)
    const bars = new Float32Array(N)
    const ringTipX = new Float32Array(N)
    const ringTipY = new Float32Array(N)
    const wingX = new Float32Array(WING_SAMPLES)
    const wingUp = new Float32Array(WING_SAMPLES)
    const wingDown = new Float32Array(WING_SAMPLES)
    const particles: Particle[] = Array.from({ length: 18 }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: 0.8 + Math.random() * 1.2,
      vx: (Math.random() - 0.5) * 0.02,
      vy: 0.04 + Math.random() * 0.07,
      a: 0.2 + Math.random() * 0.32,
      ph: Math.random() * Math.PI * 2,
    }))
    const orbiters = Array.from({ length: 10 }, (_, i) => ({
      a: (i / 10) * Math.PI * 2 + Math.random() * 0.5,
      rad: 1.08 + Math.random() * 0.3,
      sp: (i % 2 === 0 ? 1 : -1) * (0.25 + Math.random() * 0.3),
      r: 0.7 + Math.random() * 1.1,
      ph: Math.random() * Math.PI * 2,
    }))
    const motes: Mote[] = Array.from({ length: 12 }, (_, i) => ({
      side: i % 2 === 0 ? -1 : 1,
      q: Math.random(),
      sp: 0.18 + Math.random() * 0.28,
      off: Math.random() * 2 - 1,
      r: 0.6 + Math.random() * 0.9,
      ph: Math.random() * Math.PI * 2,
    }))

    let w = 0
    let h = 0
    let dpr = 1
    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      const host = canvas.parentElement?.getBoundingClientRect()
      w = Math.max(1, rect.width || canvas.clientWidth || host?.width || 0)
      h = Math.max(1, rect.height || canvas.clientHeight || host?.height || 0)
      dpr = Math.min(1.5, window.devicePixelRatio || 1)
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    let lastT = 0
    const draw = (t: number) => {
      const dt = lastT ? Math.min(0.05, Math.max(0.001, (t - lastT) / 1000)) : 0.016
      lastT = t
      const time = t / 1000
      const errorPhase = phase === 'error'
      const lv = errorPhase ? 0 : Math.max(0, Math.min(1, levelRef.current))
      const raw = phase === 'recording' ? spectrumRef.current?.() : null
      const live = raw && raw.length ? mapSpectrum(raw, mapped) : null
      let livePeak = 0
      if (live) {
        for (let i = 0; i < N; i++) if (live[i] > livePeak) livePeak = live[i]
      }
      const hasLive = live !== null && livePeak > 0.045

      // 柱值：真实频谱快攻慢放；没有有效频谱时按阶段生成合成律动
      let sum = 0
      for (let i = 0; i < N; i++) {
        const u = i / (N - 1)
        let target = 0
        if (hasLive && live && !errorPhase) {
          // 静音时也保留微弱呼吸，等待第一句话时画面不会死掉
          const idle = 0.035 + 0.025 * Math.sin(time * 2 + i * 0.4)
          target = Math.min(1, Math.pow(live[i], 0.8) * (0.9 + 0.45 * u) + idle)
        } else if (!fx && !errorPhase) {
          // 关掉界面动效时给一张静态频谱形状，不留空白
          const bell = Math.pow(Math.sin(u * Math.PI), 2)
          target = 0.14 + 0.34 * bell * (0.62 + 0.38 * Math.sin(i * 0.72 + 0.9)) + 0.06 * Math.sin(i * 0.37 + 1.7)
        } else if (phase === 'recording') {
          const scanA = (time * 0.65) % 1
          const scanB = 1 - (time * 0.42) % 1
          const sweep = Math.exp(-Math.pow((u - scanA) * 4.2, 2)) * 0.32 + Math.exp(-Math.pow((u - scanB) * 5.2, 2)) * 0.2
          target = 0.1 + sweep + lv * 0.42 * (0.5 + 0.5 * Math.sin(time * 5 + i * 0.42)) + 0.05 * Math.sin(time * 3 + i * 0.35)
        } else if (phase === 'starting') {
          const scan = (time * 0.38) % 1
          const sweep = Math.exp(-Math.pow((u - scan) * 5.5, 2))
          target = 0.1 + sweep * 0.45 + 0.06 * Math.sin(time * 2.2 + i * 0.4)
        } else if (phase === 'finalizing') {
          target = Math.max(0.06, 0.16 + 0.15 * Math.sin(u * Math.PI) * (0.65 + 0.35 * Math.sin(time * 3.2)) + 0.06 * Math.sin(i * 0.42 + time * 4))
        } else if (phase === 'polishing') {
          const scan = (time * 0.55) % 1
          const sweep = Math.exp(-Math.pow((u - scan) * 6.5, 2))
          target = 0.08 + sweep * 0.24 + 0.08 * (0.5 + 0.5 * Math.sin(i * 0.3 - time * 3.4))
        }
        target = Math.max(0, Math.min(1, target))
        if (!fx) bars[i] = target
        else bars[i] = target > bars[i] ? bars[i] + (target - bars[i]) * 0.55 : Math.max(target, bars[i] * 0.9)
        sum += bars[i]
      }
      const avg = sum / N

      ctx.clearRect(0, 0, w, h)

      const compact = w < 420
      const marginX = compact ? 14 : Math.max(18, Math.min(30, w * 0.035))
      const R = compact ? Math.max(11, Math.min(14, h * 0.115)) : Math.max(20, Math.min(30, h * 0.27))
      const spikeAmp = compact ? Math.max(4, Math.min(6, h * 0.055)) : Math.max(8, Math.min(14, h * 0.125))
      const wingAmp = compact ? Math.max(11, Math.min(20, h * 0.17)) : Math.max(20, Math.min(38, h * 0.33))
      // 窄版把「小圆环 + 两侧短翼」放进右侧空区，左侧留给文字，并和文本留出间距
      const cx = compact ? w * 0.74 : w / 2
      const cy = h * (compact ? 0.45 : 0.52)
      const spin = fx && !errorPhase ? time : 0
      const fade = (errorPhase ? 0.45 : 1) * (compact ? 0.64 : 1)
      const wingFade = errorPhase ? 0.45 : (compact ? 0.82 : 1)

      const leftWingW = compact
        ? Math.max(24, Math.min(cx - R - marginX, cx - R - w * 0.58))
        : cx - R - marginX
      const rightWingW = compact
        ? Math.max(0, w - marginX - (cx + R) - 8)
        : w - marginX - (cx + R)

      // 背景光晕 + 横向声场带
      const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w * 0.55, 140))
      glow.addColorStop(0, rgba(accent, (0.1 + avg * 0.2 + lv * 0.06) * fade))
      glow.addColorStop(0.48, rgba(accent, (0.04 + avg * 0.07) * fade))
      glow.addColorStop(1, rgba(accent, 0))
      ctx.fillStyle = glow
      ctx.fillRect(0, 0, w, h)

      const band = ctx.createLinearGradient(0, cy - wingAmp, 0, cy + wingAmp * 0.7)
      band.addColorStop(0, rgba(accent, 0))
      band.addColorStop(0.45, rgba(accent, (0.03 + avg * 0.05) * fade))
      band.addColorStop(0.55, rgba(accent, (0.03 + avg * 0.05) * fade))
      band.addColorStop(1, rgba(accent, 0))
      ctx.fillStyle = band
      ctx.fillRect(0, 0, w, h)

      // 横向声波翼：从圆环左右边缘生出，低频率贴近圆环、向两侧逐渐收束
      const barGrad = ctx.createLinearGradient(0, cy - wingAmp, 0, cy + wingAmp * 0.5)
      barGrad.addColorStop(0, rgba(accentLight, 1))
      barGrad.addColorStop(0.56, rgba(accent, 0.95))
      barGrad.addColorStop(0.58, rgba(accent, 0.62))
      barGrad.addColorStop(1, rgba(accent, 0.05))

      const drawWing = (side: -1 | 1, width: number) => {
        if (width < 24) return
        const edgeX = cx + side * R
        const outerX = edgeX + side * width
        const M = compact ? Math.max(6, Math.min(10, Math.round(width / 8))) : 28
        const step = width / M

        for (let k = 0; k < M; k++) {
          const q = (k + 0.5) / M
          const x = edgeX + side * q * width
          const fi = q * (N - 1)
          const j = Math.min(N - 1, Math.floor(fi))
          const frac = fi - j
          const rawV = bars[j] + (bars[Math.min(N - 1, j + 1)] - bars[j]) * frac
          // 贴环处收得更细，避免和圆环轮廓、尖刺挤成一团
          const taper = Math.max(0, Math.sin(Math.PI * Math.pow(q, 0.9)))
          const up = Math.max(1.2, Math.min(1, rawV) * wingAmp) * taper
          wingX[k] = x
          wingUp[k] = up
          wingDown[k] = up * 0.45
        }

        // 上包络线路径（从圆环边缘的基线出发，最后回到外层基线）
        const traceTop = () => {
          ctx.beginPath()
          ctx.moveTo(edgeX, cy)
          if (M === 1) {
            ctx.quadraticCurveTo(wingX[0], cy - wingUp[0], outerX, cy)
            return
          }
          ctx.quadraticCurveTo(
            wingX[0], cy - wingUp[0],
            (wingX[0] + wingX[1]) / 2, cy - (wingUp[0] + wingUp[1]) / 2,
          )
          for (let k = 1; k < M - 1; k++) {
            ctx.quadraticCurveTo(
              wingX[k], cy - wingUp[k],
              (wingX[k] + wingX[k + 1]) / 2, cy - (wingUp[k] + wingUp[k + 1]) / 2,
            )
          }
          ctx.quadraticCurveTo(wingX[M - 1], cy - wingUp[M - 1], outerX, cy)
        }

        // 线下渐变面积
        traceTop()
        ctx.lineTo(edgeX, cy)
        ctx.closePath()
        const area = ctx.createLinearGradient(0, cy - wingAmp, 0, cy)
        area.addColorStop(0, rgba(accent, (0.18 + avg * 0.18) * wingFade))
        area.addColorStop(1, rgba(accent, 0))
        ctx.fillStyle = area
        ctx.fill()

        // 频谱柱（上半明亮，下半倒影）
        ctx.lineCap = 'round'
        const barW = Math.max(1.8, Math.min(3.8, step * 0.34))
        ctx.strokeStyle = barGrad
        for (let k = 0; k < M; k++) {
          const v = wingUp[k] / Math.max(1, wingAmp)
          const x = wingX[k]
          ctx.lineWidth = barW
          ctx.globalAlpha = (0.24 + Math.min(1, v * 1.6) * 0.68) * wingFade
          ctx.beginPath()
          ctx.moveTo(x, cy - wingUp[k])
          ctx.lineTo(x, cy)
          ctx.stroke()
          ctx.globalAlpha = (0.1 + Math.min(1, v * 1.6) * 0.38) * wingFade
          ctx.beginPath()
          ctx.moveTo(x, cy + 0.8)
          ctx.lineTo(x, cy + wingDown[k])
          ctx.stroke()
        }
        ctx.globalAlpha = 1

        // 发光包络线：和圆环外轮廓同一质感的频谱主线
        traceTop()
        ctx.strokeStyle = rgba(accent, (0.14 + avg * 0.16) * wingFade)
        ctx.lineWidth = 6
        ctx.stroke()
        traceTop()
        ctx.strokeStyle = rgba(accentLight, (errorPhase ? 0.3 : 0.88) * wingFade)
        ctx.lineWidth = 2
        ctx.stroke()
      }

      drawWing(-1, leftWingW)
      drawWing(1, rightWingW)

      // 从圆环向两侧声波翼飘出的火花
      if (!errorPhase && fx) {
        ctx.save()
        ctx.globalCompositeOperation = 'lighter'
        for (const m of motes) {
          m.q += m.sp * (0.25 + avg * 1.8 + lv * 0.5) * dt
          if (m.q > 1) {
            m.q -= 1
            m.off = Math.random() * 2 - 1
          }
          const width = m.side < 0 ? leftWingW : rightWingW
          if (width < 30) continue
          const taper = Math.max(0, Math.sin(Math.PI * Math.pow(0.9 + 0.1 * Math.max(0, Math.min(1, m.q)), 0.9)))
          const px = cx + m.side * (R + m.q * width)
          const py = cy + m.off * wingAmp * 0.42 * taper
          const alpha = (0.2 + avg * 0.3) * taper * (0.6 + 0.4 * Math.sin(spin * 3 + m.ph)) * wingFade
          if (alpha <= 0.015) continue
          ctx.fillStyle = rgba(accentLight, alpha)
          ctx.beginPath()
          ctx.arc(px, py, compact ? m.r * 0.8 : m.r, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.restore()
      }

      // 中央圆环：环上尖刺与两侧声波翼共用相同的低频（贴近左右侧最亮）
      const S = compact ? 24 : 40
      ctx.save()
      ctx.lineCap = 'round'
      for (let i = 0; i < S; i++) {
        const theta = -Math.PI / 2 + (i / S) * Math.PI * 2
        const cos = Math.cos(theta)
        const sin = Math.sin(theta)
        // 左右两侧对应低频（指数 0），上下对应高频，让圆环的能量自然流向声波翼
        const fi = (1 - Math.abs(cos)) * (N - 1)
        const j = Math.min(N - 1, Math.floor(fi))
        const frac = fi - j
        const v = bars[j] + (bars[Math.min(N - 1, j + 1)] - bars[j]) * frac
        const shimmer = 0.5 + 0.5 * Math.sin(spin * 3.4 + i * 0.72)
        // 左右与声波翼衔接处收尖，形成环向翼张开的「开口」，不在接缝处堆毛刺
        const sideSuppress = 0.08 + 0.92 * Math.min(1, Math.abs(sin) / 0.36)
        const len = (1.2 + Math.pow(v, 1.2) * spikeAmp + shimmer * (0.25 + v * 0.6)) * sideSuppress
        const r1 = R + 0.4
        const r2 = R + len
        ringTipX[i] = cx + cos * r2
        ringTipY[i] = cy + sin * r2
        const shade = 0.5 + 0.5 * Math.sin(theta * 1.5 - 0.6)
        const col = mixRGB(accentDeep, accentLight, 0.16 + shade * 0.74)
        ctx.strokeStyle = rgba(col, (0.16 + v * 0.66) * fade)
        ctx.lineWidth = 0.9 + v * 1.25
        ctx.beginPath()
        ctx.moveTo(cx + cos * r1, cy + sin * r1)
        ctx.lineTo(ringTipX[i], ringTipY[i])
        ctx.stroke()
      }

      const traceRing = () => {
        ctx.beginPath()
        ctx.moveTo((ringTipX[0] + ringTipX[1]) / 2, (ringTipY[0] + ringTipY[1]) / 2)
        for (let i = 1; i <= S; i++) {
          const a = i % S
          const b = (i + 1) % S
          ctx.quadraticCurveTo(ringTipX[a], ringTipY[a], (ringTipX[a] + ringTipX[b]) / 2, (ringTipY[a] + ringTipY[b]) / 2)
        }
        ctx.closePath()
      }

      // 圆环声场光晕
      const halo = ctx.createRadialGradient(cx, cy, R * 0.25, cx, cy, R + spikeAmp + 14)
      halo.addColorStop(0, rgba(accent, (0.06 + avg * 0.12) * fade))
      halo.addColorStop(0.62, rgba(accent, (0.04 + avg * 0.08) * fade))
      halo.addColorStop(1, rgba(accent, 0))
      ctx.fillStyle = halo
      ctx.beginPath()
      ctx.arc(cx, cy, R + spikeAmp + 14, 0, Math.PI * 2)
      ctx.fill()

      // 环内填充 + 闭合轮廓线（与翼的包络同一语言）
      traceRing()
      const ringFill = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R + spikeAmp)
      ringFill.addColorStop(0, rgba(accent, (0.13 + avg * 0.14) * fade))
      ringFill.addColorStop(0.7, rgba(accent, (0.05 + avg * 0.06) * fade))
      ringFill.addColorStop(1, rgba(accent, 0))
      ctx.fillStyle = ringFill
      ctx.fill()
      traceRing()
      ctx.strokeStyle = rgba(accent, (0.12 + avg * 0.14) * fade)
      ctx.lineWidth = 5
      ctx.stroke()
      traceRing()
      ctx.strokeStyle = rgba(accentLight, (errorPhase ? 0.3 : 0.88) * fade)
      ctx.lineWidth = 1.6
      ctx.stroke()

      // 基础圆环 + 虚线内轨：让圆形轮廓更明确
      ctx.strokeStyle = rgba(accent, 0.48 * fade)
      ctx.lineWidth = 1.25
      ctx.beginPath()
      ctx.arc(cx, cy, R, 0, Math.PI * 2)
      ctx.stroke()
      if (!errorPhase) {
        ctx.setLineDash([2, 5])
        ctx.lineDashOffset = spin * -9
        ctx.strokeStyle = rgba(accent, 0.26 * fade)
        ctx.beginPath()
        ctx.arc(cx, cy, R * 0.68, 0, Math.PI * 2)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.lineDashOffset = 0

        // 指向圆心的点状射线
        ctx.save()
        ctx.globalCompositeOperation = 'lighter'
        const rays = compact ? 3 : 8
        const dots = compact ? 3 : 4
        for (let k = 0; k < rays; k++) {
          const idx = Math.round((k * N) / rays) % N
          const theta = -Math.PI / 2 + (idx / N) * Math.PI * 2
          const cos = Math.cos(theta)
          const sin = Math.sin(theta)
          const fi = (1 - Math.abs(cos)) * (N - 1)
          const j = Math.min(N - 1, Math.floor(fi))
          const frac = fi - j
          const v = bars[j] + (bars[Math.min(N - 1, j + 1)] - bars[j]) * frac
          const span = R * (0.32 + v * 0.6)
          const startR = R - (compact ? 2.2 : 3.2)
          for (let d = 0; d < dots; d++) {
            const frac2 = (d + 0.5) / dots
            const rr = startR - frac2 * span
            const twinkle = 0.62 + 0.38 * Math.sin(time * 4.2 - frac2 * 5 + k * 1.3)
            const alpha = (0.1 + v * 0.56) * (1 - frac2 * 0.45) * twinkle * fade
            if (alpha <= 0.015) continue
            ctx.fillStyle = rgba(accentLight, alpha)
            ctx.beginPath()
            ctx.arc(cx + cos * rr, cy + sin * rr, (compact ? 0.65 : 0.85) + v * (compact ? 0.45 : 0.7) * (1 - frac2 * 0.35), 0, Math.PI * 2)
            ctx.fill()
          }
        }
        ctx.restore()

        // 沿圆环旋转的声纳亮弧
        const arcCount = compact ? 1 : 3
        for (let k = 0; k < arcCount; k++) {
          const dir = k % 2 === 0 ? 1 : -1
          const a0 = spin * (0.42 + k * 0.11) * dir + k * 2.07
          const a1 = a0 + 0.34 + avg * 0.42 + lv * 0.22
          ctx.strokeStyle = rgba(accent, (0.14 + avg * 0.1) * fade)
          ctx.lineWidth = 6
          ctx.beginPath()
          ctx.arc(cx, cy, R, a0, a1)
          ctx.stroke()
          ctx.strokeStyle = rgba(accentLight, (0.48 + avg * 0.3) * fade)
          ctx.lineWidth = 1.8
          ctx.beginPath()
          ctx.arc(cx, cy, R, a0, a1)
          ctx.stroke()
        }

        // 圆心呼吸光核
        const coreR = (1.8 + lv * 2.4 + avg * 1.6) * (compact ? 0.75 : 1)
        const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR * 3.8)
        core.addColorStop(0, rgba(accentLight, (0.46 + lv * 0.18) * fade))
        core.addColorStop(0.38, rgba(accent, (0.2 + avg * 0.14) * fade))
        core.addColorStop(1, rgba(accent, 0))
        ctx.fillStyle = core
        ctx.beginPath()
        ctx.arc(cx, cy, coreR * 3.8, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = rgba(accentLight, 0.7 * fade)
        ctx.beginPath()
        ctx.arc(cx, cy, Math.max(1, coreR * 0.36), 0, Math.PI * 2)
        ctx.fill()
      }

      // 环绕圆环的轨道粒子
      if (!errorPhase && fx) {
        ctx.save()
        ctx.globalCompositeOperation = 'lighter'
        const orbiterCount = compact ? 2 : 8
        for (let oi = 0; oi < orbiterCount; oi++) {
          const o = orbiters[oi]
          const ang = o.a + spin * o.sp * (0.4 + avg * 1.6 + lv * 0.35)
          const rr = R * o.rad + Math.sin(spin * 1.7 + o.ph) * 2.2
          const a = (0.26 + 0.42 * Math.max(0, Math.sin(spin * 2.2 + o.ph)) + avg * 0.22) * fade
          ctx.fillStyle = rgba(accentLight, Math.min(0.9, a))
          ctx.beginPath()
          ctx.arc(cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr, o.r, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.restore()
      }
      ctx.restore()

      // 漂浮粒子：随音量加速、明暗呼吸
      if (!errorPhase && fx) {
        for (const p of particles) {
          p.x += (p.vx + Math.sin(time * 0.7 + p.ph) * 0.006) * dt
          p.y -= p.vy * (0.5 + avg * 3 + lv * 1.3) * dt
          if (p.y < -0.04) { p.y = 1.03; p.x = Math.random() }
          if (p.x < -0.02) p.x = 1.02
          else if (p.x > 1.02) p.x = -0.02
        }
        ctx.save()
        ctx.globalCompositeOperation = 'lighter'
        const particleCount = compact ? 4 : particles.length
        for (let pi = 0; pi < particleCount; pi++) {
          const p = particles[pi]
          const alpha = p.a * (0.45 + avg * 0.8 + lv * 0.2) * (0.55 + 0.45 * Math.sin(time * 1.3 + p.ph)) * fade
          if (alpha <= 0.01) continue
          ctx.globalAlpha = Math.max(0, Math.min(1, alpha))
          ctx.fillStyle = rgba(accentLight, 1)
          ctx.beginPath()
          ctx.arc(marginX + p.x * Math.max(1, w - marginX * 2), p.y * h, p.r, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.restore()
      }
      ctx.globalAlpha = 1
    }

    let raf = 0
    let stopped = false
    const animate = fx && phase !== 'error'
    const loop = (t: number) => {
      if (stopped) return
      draw(t)
      raf = requestAnimationFrame(loop)
    }
    resize()
    if (animate) raf = requestAnimationFrame(loop)
    else draw(0)
    const ro = new ResizeObserver(() => {
      if (stopped) return
      resize()
      // 改 canvas 宽高会清空画布，立即补画一帧，避免闪白
      draw(animate ? performance.now() : 0)
    })
    ro.observe(canvas)
    return () => {
      stopped = true
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [phase, fx])

  const label = phase === 'starting' ? tr('正在启动本地语音引擎…')
    : phase === 'recording' ? (transcript ? tr('正在聆听，停顿后自动结束') : tr('请开始说话…'))
    : phase === 'finalizing' ? tr('正在识别最后一句…')
    : phase === 'polishing' ? tr('正在整理文字…')
    : tr('语音输入失败')
  const busy = phase === 'starting' || phase === 'finalizing' || phase === 'polishing'
  const showTimer = phase === 'recording' || phase === 'finalizing' || phase === 'polishing'

  return (
    <div data-voice-overlay
      className="absolute inset-0 z-30 overflow-hidden rounded-lg border border-[color:color-mix(in_srgb,var(--color-accent)_50%,var(--color-border-default))] bg-[color:color-mix(in_srgb,var(--color-bg-base)_92%,var(--color-accent)_8%)] shadow-[inset_0_0_36px_color-mix(in_srgb,var(--color-accent)_12%,transparent)]">
      <canvas ref={canvasRef} aria-hidden="true" data-voice-canvas
        className="pointer-events-none absolute inset-0 block h-full w-full"
        style={{ color: phase === 'error' ? 'var(--color-danger)' : 'var(--color-accent)' }} />
      {/* 左侧文字区压暗一层底色，降低频谱对文字的干扰 */}
      <div aria-hidden="true" data-voice-scrim className="pointer-events-none absolute inset-0 z-[5]"
        style={{ background: 'linear-gradient(90deg, color-mix(in srgb, var(--color-bg-base) 78%, transparent) 0%, color-mix(in srgb, var(--color-bg-base) 56%, transparent) 36%, transparent 58%)' }} />
      <div className="relative z-10 flex h-full flex-col px-3.5 py-2">
        <div className="flex shrink-0 items-center gap-2 text-[12px]">
          {phase === 'recording'
            ? <span className="relative flex h-2 w-2 shrink-0"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--color-accent)] opacity-60" /><span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--color-accent)]" /></span>
            : busy ? <Loader2 className="h-3 w-3 shrink-0 animate-spin-slow text-[var(--color-accent)]" />
            : <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--color-danger)]" />}
          <span className="truncate font-medium text-[var(--color-text-primary)] [text-shadow:0_1px_6px_var(--color-bg-base),0_0_14px_var(--color-bg-base)]">{label}</span>
          {showTimer && (
            <span className="ml-auto shrink-0 rounded-full border border-[var(--color-border-subtle)] bg-[color:color-mix(in_srgb,var(--color-bg-base)_72%,transparent)] px-1.5 py-0.5 font-mono text-[10.5px] leading-none tabular-nums text-[var(--color-text-secondary)]">
              {formatTime(elapsedMs)}
            </span>
          )}
        </div>
        <div data-voice-transcript
          className="relative mt-1 min-h-0 flex-1 overflow-y-auto pr-1 text-[13px] leading-[20px] [text-shadow:0_1px_6px_var(--color-bg-base),0_0_14px_var(--color-bg-base)]">
          {phase === 'error'
            ? <div className="text-[var(--color-danger)]">{error}</div>
            : transcript
              ? <span className="text-[var(--color-text-primary)]">{transcript}<span className="ml-0.5 inline-block h-3.5 w-[2px] animate-pulse bg-[var(--color-accent)] align-middle" /></span>
              : <span className="text-[12.5px] text-[var(--color-text-secondary)]">
                  {phase === 'starting' ? tr('首次使用需要加载本地模型，请稍候…')
                    : phase === 'finalizing' || phase === 'polishing' ? tr('正在处理，请稍候…')
                    : tr('说话内容会实时显示在这里')}
                </span>}
        </div>
        <div className="flex shrink-0 items-center justify-end gap-1.5">
          {phase === 'recording' && (
            <button type="button" data-voice-stop onClick={onStop}
              title={tr('停止并整理')} aria-label={tr('停止并整理')}
              className="flex h-7 w-7 items-center justify-center rounded-md bg-[var(--color-accent)] text-[var(--color-bg-base)] transition-colors hover:bg-[var(--color-accent-dim)]">
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          )}
          {phase === 'error' && (
            <button type="button" data-voice-retry onClick={onRetry}
              title={tr('重试')} aria-label={tr('重试')}
              className="flex h-7 w-7 items-center justify-center rounded-md bg-[var(--color-accent)] text-[var(--color-bg-base)] transition-colors hover:bg-[var(--color-accent-dim)]">
              <RotateCcw className="h-4 w-4" />
            </button>
          )}
          <button type="button" data-voice-cancel onClick={onCancel} title={tr('取消（Esc）')}
            aria-label={phase === 'error' ? tr('关闭') : tr('取消')}
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]">
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  )
}
