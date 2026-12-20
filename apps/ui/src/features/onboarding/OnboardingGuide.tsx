// 新手引导：全屏遮罩 + 高亮目标 + 分步卡片。首次启动或引导版本更新（onboardingDoneVersion ≠ 当前版本）时由 App 自动挂载；
// 帮助 →「快速开始」也能重新打开（同一组件，完成标记已写过就不再写）。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { ArrowLeft, ArrowRight, Check, X } from 'lucide-react'
import { tr } from '@lingshell/shared'
import { saveSystemPatch } from '../../lib/systemSave.js'
import { useLook } from '../../lib/appearance.js'
import { ONBOARDING_STEPS, ONBOARDING_VERSION, type OnboardingStep } from './steps.js'

const CARD_WIDTH = 360

interface Props {
  onClose: () => void
  /** 切到某一步时通知宿主（例如「项目」步骤需要先展开项目面板） */
  onStep?: (step: OnboardingStep) => void
}

export function OnboardingGuide({ onClose, onStep }: Props) {
  const [index, setIndex] = useState(0)
  const [box, setBox] = useState<{ sel: string; rect: DOMRect } | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const [cardSize, setCardSize] = useState({ w: CARD_WIDTH, h: 320 })
  const { look } = useLook()
  const step = ONBOARDING_STEPS[index]
  // 只认当前步骤的测量结果：切步骤的同一帧里旧 rect 不会拿来画，高亮和粒子立即消失
  const rect = box && box.sel === step.selector ? box.rect : null
  const last = index === ONBOARDING_STEPS.length - 1
  const total = ONBOARDING_STEPS.length

  // 通知宿主当前步骤（用 ref 存回调，只在切步骤时触发，宿主重渲染不重复通知）
  const onStepRef = useRef(onStep)
  onStepRef.current = onStep
  useEffect(() => {
    onStepRef.current?.(step)
  }, [step])

  // 定位高亮目标：步骤切换、窗口缩放 / 滚动时重算。
  // 目标可能晚一帧才显示（如引导自动展开的项目面板）：可见前逐帧重试（最多 1 秒），
  // 期间先用左侧对话区兜底（每一步都要有区域），都没有才退化成居中卡片。
  // 切步骤先清空，避免上一步的框 / 粒子残留一帧。
  useEffect(() => {
    setBox(null)
    const sel = step.selector
    if (!sel) return
    let raf = 0
    let tries = 0
    let lastKey = ''
    const target = () => document.querySelector(sel) as HTMLElement | null
    const fallback = () => document.querySelector('[data-onboarding="chat-panel"]') as HTMLElement | null
    const visible = (el: HTMLElement | null): el is HTMLElement => {
      if (!el) return false
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    }
    const apply = (el: HTMLElement | null) => {
      if (!el) { setBox(null); return }
      const r = el.getBoundingClientRect()
      const key = `${r.x},${r.y},${r.width},${r.height}`
      if (key === lastKey) return
      lastKey = key
      setBox({ sel, rect: r })
    }
    const measure = () => {
      const t = target()
      if (visible(t)) { apply(t); return }
      const fb = fallback()
      if (visible(fb)) apply(fb)
      if (tries++ < 60) { raf = requestAnimationFrame(measure); return }
      if (!visible(fb)) setBox(null)
    }
    measure()
    const remeasure = () => {
      const el = target()
      const shown = visible(el) ? el : fallback()
      if (visible(shown)) apply(shown)
    }
    window.addEventListener('resize', remeasure)
    window.addEventListener('scroll', remeasure, true)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', remeasure)
      window.removeEventListener('scroll', remeasure, true)
    }
  }, [step.selector])

  // 量一下卡片的实际尺寸：定位时用它避开高亮区（不同步骤内容高度不同）
  useEffect(() => {
    const el = cardRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    if (r.width && r.height) setCardSize({ w: r.width, h: r.height })
  }, [index])

  // 高亮框外圈的浮尘粒子：沿矩形周长分布，向外飘 + 闪烁。界面动效关掉时不画。
  // 确定性伪随机错开相位，避免一排整齐；canvas 只做动效层，不接鼠标。
  useEffect(() => {
    const cv = canvasRef.current
    if (!cv || !rect || !look.uiEffects) return
    const ctx = cv.getContext('2d')
    if (!ctx) return
    const hash = (n: number) => { const s = Math.sin(n * 12.9898) * 43758.5453; return s - Math.floor(s) }
    let raf = 0
    let last = 0
    const draw = (t: number) => {
      raf = requestAnimationFrame(draw)
      if (document.hidden) return
      if (t - last < 33) return   // ~30fps，与计划进度条一致
      last = t
      const dpr = window.devicePixelRatio || 1
      const w = cv.clientWidth
      const h = cv.clientHeight
      if (!w || !h) return
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr)
        cv.height = Math.round(h * dpr)
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)

      const bx = rect.left - 10
      const by = rect.top - 10
      const bw = rect.width + 20
      const bh = rect.height + 20
      const per = 2 * (bw + bh)

      for (let k = 0; k < 64; k++) {
        const r1 = hash(k * 1.7)
        const r2 = hash(k * 2.3 + 1)
        const r3 = hash(k * 3.1 + 2)
        // 沿周长缓慢流动，每个粒子速度不同
        const d = (r1 * per + t * (0.01 + r3 * 0.025)) % per
        let px: number
        let py: number
        let nx = 0
        let ny = 0
        if (d < bw) { px = bx + d; py = by; ny = -1 }
        else if (d < bw + bh) { px = bx + bw; py = by + (d - bw); nx = 1 }
        else if (d < 2 * bw + bh) { px = bx + bw - (d - bw - bh); py = by + bh; ny = 1 }
        else { px = bx; py = by + bh - (d - 2 * bw - bh); nx = -1 }

        // 向外飘（呼吸式）+ 横向微摆 + 缓慢上浮
        const out = 4 + 12 * (0.5 + 0.5 * Math.sin(t / 420 + k * 1.7)) + r2 * 8
        const swing = Math.sin(t / 320 + k * 2.1) * 3.5
        const rise = (t * 0.008 + r1 * 40) % 14
        const X = px + nx * out + (ny !== 0 ? swing : 0)
        const Y = py + ny * out + (nx !== 0 ? swing : 0) - rise
        const a = 0.3 + 0.55 * (0.5 + 0.5 * Math.sin(t / 260 + k * 1.3))
        const size = 1.1 + r3 * 2.1

        ctx.shadowColor = 'rgba(217,70,239,0.9)'
        ctx.shadowBlur = 6
        ctx.fillStyle = `rgba(255,${170 + Math.round(r2 * 60)},255,${a.toFixed(3)})`
        ctx.beginPath()
        ctx.arc(X, Y, size, 0, Math.PI * 2)
        ctx.fill()
        if (r2 > 0.84) {   // 少量亮白核心，让粒子有层次
          ctx.fillStyle = `rgba(255,255,255,${Math.min(1, a + 0.2).toFixed(3)})`
          ctx.beginPath()
          ctx.arc(X, Y, size * 0.4, 0, Math.PI * 2)
          ctx.fill()
        }
      }
      ctx.shadowBlur = 0
    }
    raf = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(raf)
      ctx.clearRect(0, 0, cv.width, cv.height)   // 切步骤 / 关引导时立即擦掉残留粒子
    }
  }, [rect, look.uiEffects])

  /** 完成 / 跳过都写标记：下次启动不再自动弹；帮助里仍可重看 */
  const markDone = useCallback(() => {
    void saveSystemPatch({ onboardingDoneVersion: ONBOARDING_VERSION }).catch(() => {})
  }, [])

  const finish = useCallback(() => {
    markDone()
    onClose()
  }, [markDone, onClose])

  const next = useCallback(() => {
    if (last) finish()
    else setIndex((i) => i + 1)
  }, [last, finish])

  const prev = useCallback(() => { setIndex((i) => Math.max(0, i - 1)) }, [])

  // 键盘：Esc 跳过、Enter 下一步、← 上一步。捕获阶段先于全局快捷键
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); finish() }
      else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); next() }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); prev() }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [finish, next, prev])

  // 卡片定位：依次试「下方 → 上方 → 右侧 → 左侧」，选第一个完全在视口内、且不压住高亮区的。
  // 都放不下（目标几乎占满窗口）时，退到重叠面积最小的位置。
  const cardStyle = useMemo<CSSProperties>(() => {
    if (!rect) return { left: '50%', top: '50%', transform: 'translate(-50%, -50%)' }
    const vw = window.innerWidth
    const vh = window.innerHeight
    const { w: cw, h: ch } = cardSize
    const gap = 14
    const clampX = (x: number) => Math.min(Math.max(8, x), Math.max(8, vw - cw - 8))
    const clampY = (y: number) => Math.min(Math.max(8, y), Math.max(8, vh - ch - 8))
    const fits = (l: number, t: number) => l >= 8 && l + cw <= vw - 8 && t >= 8 && t + ch <= vh - 8
    const overlapArea = (l: number, t: number) => {
      const w = Math.max(0, Math.min(l + cw, rect.right) - Math.max(l, rect.left))
      const h = Math.max(0, Math.min(t + ch, rect.bottom) - Math.max(t, rect.top))
      return w * h
    }
    const cands = [
      { left: clampX(rect.left + rect.width / 2 - cw / 2), top: rect.bottom + gap },      // 下
      { left: clampX(rect.left + rect.width / 2 - cw / 2), top: rect.top - gap - ch },    // 上
      { left: rect.right + gap, top: clampY(rect.top + rect.height / 2 - ch / 2) },       // 右
      { left: rect.left - gap - cw, top: clampY(rect.top + rect.height / 2 - ch / 2) },   // 左
    ]
    const ok = cands.find((c) => fits(c.left, c.top) && overlapArea(c.left, c.top) === 0)
    if (ok) return ok
    const inside = cands.filter((c) => fits(c.left, c.top))
    const best = inside.sort((a, b) => overlapArea(a.left, a.top) - overlapArea(b.left, b.top))[0]
    return best ?? { left: clampX(12), top: clampY(12) }
  }, [rect, cardSize])

  return (
    <div className="fixed inset-0 z-[10000]" data-testid="onboarding-guide">
      {/* 高亮：目标外压暗 + 双层光晕；没有目标就整屏压暗 */}
      {rect ? (
        <>
          {/* 压暗层：巨大外阴影从高亮框向外铺开 */}
          <div
            className="pointer-events-none absolute rounded-xl"
            style={{
              left: rect.left - 8, top: rect.top - 8,
              width: rect.width + 16, height: rect.height + 16,
              boxShadow: '0 0 0 9999px rgba(0,0,0,0.74)',
            }}
          />
          {/* 光晕层：亮紫描边 + 外发光，盖在压暗层之上 */}
          <div
            className="pointer-events-none absolute rounded-xl"
            style={{
              left: rect.left - 8, top: rect.top - 8,
              width: rect.width + 16, height: rect.height + 16,
              border: '2px solid var(--color-accent)',
              boxShadow: '0 0 0 1px color-mix(in srgb, var(--color-accent) 55%, transparent), 0 0 20px 5px color-mix(in srgb, var(--color-accent) 60%, transparent)',
            }}
          />
        </>
      ) : <div className="absolute inset-0 bg-black/70" />}

      {/* 粒子层：沿高亮框外圈漂浮；界面动效关掉时不画 */}
      <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />

      {/* 挡住点击穿透：引导期间只有卡片可操作 */}
      <div className="absolute inset-0" />

      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label={tr('新手引导')}
        data-testid="onboarding-card"
        className="absolute max-h-[85vh] w-[360px] max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] p-4 shadow-2xl"
        style={cardStyle}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-[var(--color-text-muted)]">{tr('第 {n} / {total} 步', { n: index + 1, total })}</span>
          <button
            onClick={finish}
            title={tr('跳过引导')}
            aria-label={tr('跳过引导')}
            className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <h3 className="mt-2 text-[14px] font-semibold text-[var(--color-text-primary)]">{tr(step.title)}</h3>
        <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--color-text-secondary)]">{tr(step.body)}</p>

        <div className="mt-4 flex items-center justify-between gap-2">
          <button
            onClick={finish}
            data-testid="onboarding-skip"
            className="rounded-md px-2 py-1.5 text-[11.5px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-secondary)]"
          >
            {tr('跳过')}
          </button>
          <div className="flex items-center gap-1.5">
            {index > 0 && (
              <button
                onClick={prev}
                data-testid="onboarding-prev"
                className="flex items-center gap-1 rounded-md border border-[var(--color-border-default)] px-2.5 py-1.5 text-[11.5px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
              >
                <ArrowLeft className="h-3 w-3" />{tr('上一步')}
              </button>
            )}
            <button
              onClick={next}
              data-testid="onboarding-next"
              className="flex items-center gap-1 rounded-md bg-[var(--color-accent)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--color-text-on-accent)] hover:opacity-90"
            >
              {last ? <Check className="h-3 w-3" /> : null}
              {last ? tr('完成') : tr('下一步')}
              {last ? null : <ArrowRight className="h-3 w-3" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
