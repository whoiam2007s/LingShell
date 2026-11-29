import { useEffect, useRef, useState, type RefObject } from 'react'
import { tr, type PlanProgress } from '@lingshell/shared'
import { cn } from '../../lib/cn.js'
import { useLook } from '../../lib/appearance.js'

// 输入框上方的计划进度条：段数 = 步骤数，三态用三段明显不同的颜色：
//   done   → 亮蓝 → 亮紫（已完成）
//   active → 紫红 → 品红（进行中）
//   pending→ 灰色 + 蓝色流光扫过（未开始）
// 进度用 clip-path 从左往右「揭开」渐变；canvas 只叠动效层（pointer-events-none）。
// 注意：粒子动效不跟随系统「减少动画」——用户明确要看到粒子，不能被系统设置静默关掉。

const BAR_H = 13
const C_DONE_FROM = '#2E6BFF'   // 亮蓝
const C_DONE_TO = '#A855F7'     // 亮紫
const C_ACTIVE_FROM = '#A855F7' // 与 done 终点同色，交界连续
const C_ACTIVE_TO = '#FF2D78'   // 品红
const C_PENDING = '#2E2E33'     // 灰

/** 确定性伪随机（0–1）：让粒子相位 / 位置 / 速度错开，不要一排整齐下落 */
const hash = (n: number) => {
  const s = Math.sin(n * 12.9898) * 43758.5453
  return s - Math.floor(s)
}

function gradientOf(n: number, doneCount: number, hasActive: boolean): string {
  if (!n) return C_PENDING
  const dEnd = (doneCount / n) * 100
  const aEnd = Math.min(100, ((doneCount + 1) / n) * 100)
  const stops: string[] = []
  if (doneCount > 0) {
    stops.push(`${C_DONE_FROM} 0%`, `${C_DONE_TO} ${dEnd}%`)
  }
  if (doneCount < n) {
    if (hasActive) stops.push(`${C_ACTIVE_FROM} ${dEnd}%`, `${C_ACTIVE_TO} ${aEnd}%`)
    stops.push(`${C_PENDING} ${hasActive ? aEnd : dEnd}%`, `${C_PENDING} 100%`)
  }
  return `linear-gradient(90deg, ${stops.join(', ')})`
}

/** canvas 动效：done 蓝紫落雪、active 品红流动粒子、pending 蓝色流光；effects=false 时整层不画 */
function useCanvasFx(canvas: RefObject<HTMLCanvasElement | null>, progress: PlanProgress, hidden: boolean, effects: boolean) {
  useEffect(() => {
    const cv = canvas.current
    if (!cv || hidden || !effects) return
    const ctx = cv.getContext('2d')
    if (!ctx) return
    let raf = 0
    let last = 0
    const draw = (t: number) => {
      raf = requestAnimationFrame(draw)
      if (document.hidden) return
      if (t - last < 33) return   // ~30fps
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
      const n = progress.steps.length
      if (!n) return
      const segW = w / n
      for (let i = 0; i < n; i++) {
        const s = progress.steps[i]
        const x0 = i * segW
        if (s.status === 'done') {
          // 蓝紫落雪：相位 / 横向位置 / 速度都伪随机，避免一排整齐下落；比之前快得多
          ctx.shadowColor = 'rgba(180,200,255,0.9)'
          ctx.shadowBlur = 3
          for (let k = 0; k < 24; k++) {
            const r1 = hash(k * 1.7 + i * 0.31)
            const r2 = hash(k * 2.3 + i * 0.77)
            const r3 = hash(k * 3.1 + i * 1.13)
            const speed = 0.0002 + r3 * 0.00045   // 2–5 秒落完一屏
            const fall = ((t * speed + r1) % 1)
            const px = x0 + r2 * Math.max(1, segW - 3) + Math.sin(t / 260 + k * 1.9) * 1.4
            const py = 1 + fall * (h - 3)
            const a = 0.5 + 0.45 * (1 - fall)
            const size = 2 + r3 * 1.5
            ctx.fillStyle = `rgba(205,220,255,${a.toFixed(3)})`
            ctx.beginPath()
            ctx.arc(px + size / 2, py + size / 2, size / 2, 0, Math.PI * 2)
            ctx.fill()
            if (fall > 0.9) {
              ctx.fillStyle = 'rgba(150,120,255,0.6)'
              ctx.beginPath()
              ctx.arc(px + 1, h - 1.5, 1.8, 0, Math.PI * 2)
              ctx.fill()
            }
          }
          ctx.shadowBlur = 0
        } else if (s.status === 'active') {
          // 品红光带 + 横向流动的亮粒子（与 done 的蓝紫一眼区分）
          const band = ctx.createLinearGradient(x0, 0, x0 + segW, 0)
          band.addColorStop(0, 'rgba(217,70,239,0.22)')
          band.addColorStop(0.5, 'rgba(255,190,240,0.40)')
          band.addColorStop(1, 'rgba(255,45,120,0.22)')
          ctx.fillStyle = band
          ctx.fillRect(x0, 0, segW, h)
          ctx.shadowColor = 'rgba(255,220,250,0.95)'
          ctx.shadowBlur = 4
          for (let k = 0; k < 26; k++) {
            const speed = 0.045 + (k % 6) * 0.012   // px / ms
            const px = x0 + ((t * speed + k * 41) % Math.max(1, segW))
            const py = 1.5 + ((k * 37) % Math.max(1, h - 5))
            const a = 0.65 + 0.35 * (Math.sin(t / 140 + k * 1.7) * 0.5 + 0.5)
            ctx.fillStyle = `rgba(255,255,255,${a.toFixed(3)})`
            ctx.beginPath()
            ctx.arc(px + 1.6, py + 1.6, 1.6, 0, Math.PI * 2)
            ctx.fill()
            ctx.fillStyle = `rgba(255,80,190,${(a * 0.6).toFixed(3)})`
            ctx.beginPath()
            ctx.arc(px - 2.4, py + 1.6, 1.4, 0, Math.PI * 2)
            ctx.fill()
          }
          ctx.shadowBlur = 0
        }
      }
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [canvas, progress, hidden, effects])
}

export function PlanStepBar({ progress, onHidden }: { progress: PlanProgress; onHidden?: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const { look } = useLook()
  const [hover, setHover] = useState<number | null>(null)
  const [hidden, setHidden] = useState(false)
  // 已经「揭开」到整条的百分之多少：done 段 + 当前 active 段（让激活的那一格也亮起来）
  const [pct, setPct] = useState(0)

  const n = progress.steps.length
  const doneCount = progress.steps.filter((s) => s.status === 'done').length
  const hasActive = progress.status === 'active' || progress.steps.some((s) => s.status === 'active')
  const target = n ? Math.min(100, ((doneCount + (hasActive ? 1 : 0)) / n) * 100) : 0
  const barBg = gradientOf(n, doneCount, hasActive)
  // pending 区起点（百分比）：active 段之后；没有 active 就从 done 结束处开始
  const aEnd = n ? Math.min(100, ((doneCount + 1) / n) * 100) : 100
  const pendingStart = hasActive ? aEnd : n ? (doneCount / n) * 100 : 100

  // 下一帧再设目标值：挂载 / 推进时都能触发 clip-path 过渡（从左往右涨）
  useEffect(() => {
    const id = requestAnimationFrame(() => setPct(target))
    return () => cancelAnimationFrame(id)
  }, [target])

  // 结束态 30 秒后收起：只在当前会话可见时计时（切走 / 最小化不扣时间）
  useEffect(() => {
    setHidden(false)
    if (progress.status !== 'done') return
    let left = 30_000
    let last = Date.now()
    const timer = setInterval(() => {
      const now = Date.now()
      if (document.visibilityState === 'visible') left -= now - last
      last = now
      if (left <= 0) {
        clearInterval(timer)
        setHidden(true)
        onHidden?.()
      }
    }, 500)
    return () => clearInterval(timer)
    // 进度有变化就重新计 30 秒
  }, [progress.planId, progress.status, progress.updatedAt, onHidden])

  useCanvasFx(canvas, progress, hidden || !n, look.uiEffects)
  if (hidden || !n) return null   // 没有步骤的计划不该画出一条空进度条

  return (
    <div data-plan-stepbar className="relative shrink-0 select-none px-0.5 py-1">
      <div className="relative w-full overflow-hidden rounded-full" style={{ height: BAR_H, backgroundColor: C_PENDING }}>
        {/* 渐变层用 clip-path 从左往右揭开：步骤推进时能看到渐变「涨」到下一段 */}
        <div
          className="absolute inset-0"
          style={{ background: barBg, clipPath: `inset(0 ${100 - pct}% 0 0)`, transition: 'clip-path 650ms cubic-bezier(0.22, 1, 0.36, 1)' }}
        />
        <canvas ref={canvas} className="pointer-events-none absolute inset-0 h-full w-full" />
        {/* pending 区：斜向蓝色光晕扫过（纯 CSS，不占 canvas） */}
        {hasActive && (
          <div className="pointer-events-none absolute inset-y-0 overflow-hidden" style={{ left: `${pendingStart}%`, right: 0 }}>
            <div className="plan-pending-glow" />
          </div>
        )}
        {/* 每段一个透明热区：hover 出 tooltip；段间留 1px 深色分隔 */}
        <div className="absolute inset-0 flex">
          {progress.steps.map((s) => (
            <div
              key={s.index}
              onMouseEnter={() => setHover(s.index)}
              onMouseLeave={() => setHover((cur) => (cur === s.index ? null : cur))}
              className={cn('h-full min-w-0 flex-1', s.index > 1 && 'border-l border-[color:color-mix(in_srgb,var(--color-bg-base)_55%,transparent)]')}
            />
          ))}
        </div>
      </div>
      {hover !== null && (() => {
        const s = progress.steps.find((x) => x.index === hover)
        if (!s) return null
        return (
          <div
            data-plan-step-tip
            className="pointer-events-none absolute bottom-full right-0 z-30 mb-1 w-max max-w-[min(420px,80vw)] rounded-md border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] px-2 py-1.5 text-[11px] leading-relaxed text-[var(--color-text-secondary)] shadow-lg"
          >
            <div className="font-medium text-[var(--color-text-primary)]">
              {tr('第 {n} 步', { n: s.index })}
              {s.status === 'done' && !s.failed ? <span className="ml-1.5 text-[var(--color-success)]">{tr('已完成')}</span> : null}
              {s.failed ? <span className="ml-1.5 text-[var(--color-danger)]">{tr('失败')}</span> : null}
              {s.status === 'active' ? <span className="ml-1.5 text-[var(--color-accent)]">{tr('进行中')}</span> : null}
            </div>
            <div className="mt-0.5 whitespace-pre-wrap break-words font-mono text-[10.5px]">{s.command}</div>
            {s.purpose && <div className="mt-0.5 text-[var(--color-text-muted)]">{s.purpose}</div>}
            {s.note && <div className="mt-0.5 text-[var(--color-warn)]">{s.note}</div>}
          </div>
        )
      })()}
    </div>
  )
}
