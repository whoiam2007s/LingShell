// 悬浮球语音旋钮：把环形频谱动效收进麦克风圆钮里（尺寸很小，只保留最清晰的圆环 + 尖刺）。
import { useEffect, useRef } from 'react'
import { Loader2, RotateCcw, Square } from 'lucide-react'
import { tr } from '@lingshell/shared'
import { useLook } from '../../lib/appearance.js'
import type { VoicePhase } from './useVoiceInput.js'
import { mapSpectrum } from './spectrum.js'

type RGB = [number, number, number]

const KNOB_BARS = 16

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

export function VoiceKnob({ phase, level, spectrum, onClick }: {
  phase: VoicePhase
  level: number
  /** 实时字节频谱（0–255）；未录音时返回 null */
  spectrum: () => Uint8Array | null
  onClick: () => void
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
    const accentLight = lighten(accent, 0.62)
    const mapped = new Float32Array(KNOB_BARS)
    const bars = new Float32Array(KNOB_BARS)
    const tipX = new Float32Array(KNOB_BARS)
    const tipY = new Float32Array(KNOB_BARS)

    let w = 0
    let h = 0
    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      const host = canvas.parentElement?.getBoundingClientRect()
      w = Math.max(1, rect.width || canvas.clientWidth || host?.width || 28)
      h = Math.max(1, rect.height || canvas.clientHeight || host?.height || 28)
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    const draw = (t: number) => {
      const time = t / 1000
      const errorPhase = phase === 'error'
      const lv = errorPhase ? 0 : Math.max(0, Math.min(1, levelRef.current))
      const raw = phase === 'recording' ? spectrumRef.current?.() : null
      const live = raw && raw.length ? mapSpectrum(raw, mapped) : null
      let livePeak = 0
      if (live) {
        for (let i = 0; i < KNOB_BARS; i++) if (live[i] > livePeak) livePeak = live[i]
      }
      const hasLive = live !== null && livePeak > 0.045

      for (let i = 0; i < KNOB_BARS; i++) {
        const u = i / (KNOB_BARS - 1)
        let target: number
        if (hasLive && live && !errorPhase) {
          target = Math.min(1, Math.pow(live[i], 0.8) * (0.9 + 0.35 * u) + 0.04 + 0.025 * Math.sin(time * 2 + i * 0.5))
        } else if (!fx && !errorPhase) {
          target = 0.2 + 0.45 * Math.pow(Math.sin(u * Math.PI), 2) * (0.55 + 0.45 * Math.sin(i * 0.9 + 0.8))
        } else if (phase === 'recording') {
          const scan = (time * 0.75) % 1
          const sweep = Math.exp(-Math.pow((u - scan) * 4, 2)) * 0.42
          target = 0.16 + sweep + lv * 0.5 * (0.5 + 0.5 * Math.sin(time * 5 + i * 0.55))
        } else if (phase === 'starting') {
          const scan = (time * 0.5) % 1
          target = 0.14 + Math.exp(-Math.pow((u - scan) * 5, 2)) * 0.5
        } else {
          target = 0.16 + 0.26 * Math.pow(Math.sin(u * Math.PI), 2) * (0.6 + 0.4 * Math.sin(time * 4 + i * 0.5))
        }
        target = Math.max(0, Math.min(1, target))
        bars[i] = fx ? (target > bars[i] ? bars[i] + (target - bars[i]) * 0.55 : Math.max(target, bars[i] * 0.9)) : target
      }

      ctx.clearRect(0, 0, w, h)
      const cx = w / 2
      const cy = h / 2
      const baseR = Math.min(w, h) * 0.3
      const spikeAmp = Math.min(w, h) * 0.115
      const spin = fx && !errorPhase ? time : 0

      // 圆环声场光晕
      const glow = ctx.createRadialGradient(cx, cy, baseR * 0.2, cx, cy, baseR + spikeAmp + 1)
      glow.addColorStop(0, rgba(accent, errorPhase ? 0.1 : 0.22 + lv * 0.12))
      glow.addColorStop(0.7, rgba(accent, 0.08))
      glow.addColorStop(1, rgba(accent, 0))
      ctx.fillStyle = glow
      ctx.beginPath()
      ctx.arc(cx, cy, baseR + spikeAmp + 1, 0, Math.PI * 2)
      ctx.fill()

      // 环形尖刺：和主覆盖层同一套形状，缩小到圆钮里
      ctx.lineCap = 'round'
      for (let i = 0; i < KNOB_BARS; i++) {
        const theta = -Math.PI / 2 + (i / KNOB_BARS) * Math.PI * 2
        const cos = Math.cos(theta)
        const sin = Math.sin(theta)
        const v = bars[i]
        const shimmer = 0.5 + 0.5 * Math.sin(spin * 4 + i * 0.8)
        const len = 0.7 + Math.pow(v, 1.1) * spikeAmp + shimmer * (0.18 + v * 0.45)
        const r2 = baseR + len
        tipX[i] = cx + cos * r2
        tipY[i] = cy + sin * r2
        ctx.strokeStyle = rgba(accentLight, 0.3 + v * 0.62)
        ctx.lineWidth = 0.8 + v * 0.75
        ctx.beginPath()
        ctx.moveTo(cx + cos * (baseR + 0.2), cy + sin * (baseR + 0.2))
        ctx.lineTo(tipX[i], tipY[i])
        ctx.stroke()
      }

      // 闭合轮廓线
      ctx.beginPath()
      ctx.moveTo((tipX[0] + tipX[1]) / 2, (tipY[0] + tipY[1]) / 2)
      for (let i = 1; i <= KNOB_BARS; i++) {
        const a = i % KNOB_BARS
        const b = (i + 1) % KNOB_BARS
        ctx.quadraticCurveTo(tipX[a], tipY[a], (tipX[a] + tipX[b]) / 2, (tipY[a] + tipY[b]) / 2)
      }
      ctx.closePath()
      ctx.strokeStyle = rgba(accent, 0.22)
      ctx.lineWidth = 2.5
      ctx.stroke()
      ctx.strokeStyle = rgba(accentLight, errorPhase ? 0.4 : 0.86)
      ctx.lineWidth = 1
      ctx.stroke()

      // 基础圆环 + 旋转声纳亮弧
      ctx.strokeStyle = rgba(accent, 0.45)
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.arc(cx, cy, baseR, 0, Math.PI * 2)
      ctx.stroke()
      if (!errorPhase) {
        const a0 = spin * 0.9 - 0.6
        ctx.strokeStyle = rgba(accentLight, 0.3 + lv * 0.35)
        ctx.lineWidth = 1.4
        ctx.beginPath()
        ctx.arc(cx, cy, baseR, a0, a0 + 0.7 + lv * 0.4)
        ctx.stroke()
      }

      // 圆心呼吸光点（图标会盖在上面，只留一圈底光）
      const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, baseR * 0.9)
      core.addColorStop(0, rgba(accentLight, errorPhase ? 0.12 : 0.34 + lv * 0.16))
      core.addColorStop(1, rgba(accent, 0))
      ctx.fillStyle = core
      ctx.beginPath()
      ctx.arc(cx, cy, baseR * 0.9, 0, Math.PI * 2)
      ctx.fill()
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
      draw(animate ? performance.now() : 0)
    })
    ro.observe(canvas)
    return () => {
      stopped = true
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [phase, fx])

  const title = phase === 'recording' ? tr('点击停止并整理')
    : phase === 'error' ? tr('重试语音输入')
    : tr('取消语音输入')

  return (
    <button
      type="button"
      data-voice-knob
      data-voice-btn
      onClick={onClick}
      title={title}
      aria-label={title}
      className={`relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full border transition-colors ${
        phase === 'error'
          ? 'border-[color:color-mix(in_srgb,var(--color-danger)_55%,transparent)] bg-[color:color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)]'
          : 'border-[color:color-mix(in_srgb,var(--color-accent)_45%,transparent)] bg-[color:color-mix(in_srgb,var(--color-accent)_12%,transparent)] text-[var(--color-accent)] hover:bg-[color:color-mix(in_srgb,var(--color-accent)_20%,transparent)]'
      }`}
    >
      <canvas ref={canvasRef} aria-hidden="true" data-voice-knob-canvas
        className="pointer-events-none absolute inset-0 block h-full w-full"
        style={{ color: phase === 'error' ? 'var(--color-danger)' : 'var(--color-accent)' }} />
      <span className="pointer-events-none relative z-10 flex items-center justify-center">
        {phase === 'recording'
          ? <Square className="h-2 w-2 fill-current" />
          : phase === 'error'
            ? <RotateCcw className="h-3 w-3" />
            : <Loader2 className="h-3 w-3 animate-spin-slow" />}
      </span>
    </button>
  )
}
