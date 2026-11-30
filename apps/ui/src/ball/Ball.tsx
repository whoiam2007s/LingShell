// 悬浮球（独立小窗，见 desktop/main/app/background.ts）：球身显示状态；悬停展开状态卡（窗口临时变大，球位置不动）；
// 拖动用 JS（-webkit-app-region: drag 会吞掉点击 / 右键）：按下后移动超过 4px 才算拖，否则是点击；右键弹原生菜单。
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Lock } from 'lucide-react'
import { tr, type BallView } from '@lingshell/shared'
import { Logo } from '../components/Logo'
import { cn } from '../lib/cn.js'

interface BallApi { onState(h: (v: BallView) => void): () => void; send(channel: string, ...args: unknown[]): void }
const api = (): BallApi | undefined => (window as unknown as { ballAPI?: BallApi }).ballAPI

const BALL = 52
const HOVER_DELAY_MS = 250

export function Ball() {
  const [v, setV] = useState<BallView | null>(null)
  // 窗口当前尺寸：主进程先把窗口放大、渲染层下一帧才拿到新方向/展开态，
  // 中间那一帧球会按旧方向画在错误的角上。这一帧干脆不画球（只有 ~16ms，看不出来）。
  const [win, setWin] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }))
  const [hover, setHover] = useState(false)
  const cardRef = useRef<HTMLDivElement>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)

  // 拖动结束的兜底：pointer capture 在窗口被移动时可能丢失，元素上的 pointerup 就收不到了
  // （表现：松开鼠标后球还一直跟着光标）。这里在窗口级再挂一层，任何松开/取消/失焦都结束拖动。
  useEffect(() => {
    const end = (e: PointerEvent) => {
      const d = drag.current
      if (!d) return
      drag.current = null
      if (d.moved) api()?.send('ball:dragEnd', e.screenX - d.x, e.screenY - d.y)
    }
    const cancel = () => {
      const d = drag.current
      drag.current = null
      if (d?.moved) api()?.send('ball:dragEnd', 0, 0)
    }
    window.addEventListener('pointerup', end, true)
    window.addEventListener('pointercancel', cancel, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('pointerup', end, true)
      window.removeEventListener('pointercancel', cancel, true)
      window.removeEventListener('blur', cancel)
    }
  }, [])

  useEffect(() => {
    const onSize = () => setWin({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', onSize)
    return () => window.removeEventListener('resize', onSize)
  }, [])

  useEffect(() => {
    const a = api()
    if (!a) return
    const off = a.onState((s) => {
      const el = document.documentElement
      el.dataset.theme = s.theme; el.dataset.kind = s.kind
      setV(s)
    })
    a.send('ball:ready')
    return off
  }, [])

  // 悬停：先在窗口外量出卡片高度，交给主进程放大窗口（主进程回推 expanded / 展开方向）。
  // 只有「可能改变高度」的字段变了才重量；高度变化不到 2px 不发 —— 状态每秒推一次，
  // 每次都发就会每秒把透明小窗 resize 一次，看起来就是卡。
  const heightKey = v ? `${v.locked}|${v.approvals.length}|${v.sessions.length}|${v.transfers.active}|${v.watchdog.firing}|${v.error ? 1 : 0}` : ''
  const measured = useRef(0)
  useLayoutEffect(() => {
    if (!hover || v?.expanded || !cardRef.current) return
    const h = cardRef.current.offsetHeight
    if (Math.abs(h - measured.current) < 2) return
    measured.current = h
    api()?.send('ball:expand', h)
  }, [hover, heightKey])

  // 主进程推来新的 side/valign 后，这一帧的布局已经落地（球在正确的角上）—— 回它一句，
  // 它才会去放大窗口。这就是「先摆好球、再放大」的握手。
  useLayoutEffect(() => {
    if (!v || v.expanded) return
    api()?.send('ball:layoutReady')
  }, [v?.side, v?.valign, v?.expanded])

  const enter = () => {
    api()?.send('ball:enter')
    clearTimeout(hoverTimer.current)
    hoverTimer.current = setTimeout(() => { if (!drag.current) setHover(true) }, HOVER_DELAY_MS)
  }
  const leave = () => {
    clearTimeout(hoverTimer.current)
    if (drag.current) return
    measured.current = 0   // 下次悬停要重新量一次，否则「高度没变」会被当成已经展开过、不再发 expand
    setHover(false)
    api()?.send('ball:leave')
  }

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    drag.current = { x: e.screenX, y: e.screenY, moved: false }
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* 拿不到捕获也没关系：窗口级监听兜底 */ }
  }
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = e.screenX - d.x, dy = e.screenY - d.y
    if (!d.moved && Math.hypot(dx, dy) > 4) { d.moved = true; clearTimeout(hoverTimer.current); setHover(false); api()?.send('ball:dragStart', dx, dy) }
  }
  // 捕获意外丢失（切窗口等）也要结束拖动，否则主进程会一直让球跟着光标
  const onLost = () => {
    const d = drag.current
    if (d?.moved) { drag.current = null; api()?.send('ball:dragEnd', 0, 0) }
  }
  const onUp = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    drag.current = null
    if (d.moved) api()?.send('ball:dragEnd', e.screenX - d.x, e.screenY - d.y)
    else api()?.send('ball:click')
  }

  if (!v) return null
  const expanded = v.expanded && hover
  // 球的落点完全由 side / valign 决定（窗口位置主进程已经算好，保证球的屏幕坐标不变）：
  // 卡片用绝对定位铺满窗口，球也用绝对定位贴在对应角上 —— 两者互不影响布局，
  // 所以「窗口先变大、内容后渲染」的那一帧里球也不会跑到左上角去。
  const orbAt = cn('absolute z-10', v.side === 'left' ? 'right-0' : 'left-0', v.valign === 'bottom' ? 'bottom-0' : 'top-0')
  const origin = `${v.valign === 'bottom' ? 'bottom' : 'top'} ${v.side === 'left' ? 'right' : 'left'}`
  const orb = (
    <div data-ball-orb data-look={v.look} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onLostPointerCapture={onLost}
      onContextMenu={(e) => { e.preventDefault(); api()?.send('ball:menu') }}
      className={cn('flex shrink-0 cursor-pointer select-none items-center justify-center rounded-full', orbAt)} style={{ width: BALL, height: BALL }}>
      <Orb v={v} />
    </div>
  )
  const card = <Card v={v} />
  return (
    <div data-ball-root className="relative h-screen w-screen overflow-hidden" onMouseEnter={enter} onMouseLeave={leave}>
      {expanded && (
        <div data-ball-card style={{ transformOrigin: origin }}
          className={cn('animate-ball-in absolute inset-0 flex overflow-hidden rounded-2xl border border-[var(--color-border-default)] bg-[var(--color-bg-raised)] text-[var(--color-text-primary)]',
            v.valign === 'top' ? 'flex-col' : 'flex-col-reverse')}>
          {/* 第一行给球让位（球是绝对定位贴角的），标题跟球同一行 */}
          <div className={cn('flex shrink-0 items-center', v.side === 'right' ? 'flex-row' : 'flex-row-reverse')} style={{ height: BALL }}>
            <span className="shrink-0" style={{ width: BALL }} aria-hidden />
            <Head v={v} />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 pb-3 pt-1">{card}</div>
        </div>
      )}
      {/* 窗口比球大、卡片却还没显示 = 正处在放大后的那一帧，先不画球 */}
      {!expanded && (win.w > BALL + 2 || win.h > BALL + 2) ? null : orb}
      {/* 量高度用（同卡片结构）：不可见、不占位。悬停期间一直挂着 —— 展开时不卸载，
          免得「卸载测量块 + 挂真卡片 + 窗口 resize」三件事挤在同一帧 */}
      {hover && (
        <div ref={cardRef} aria-hidden className="pointer-events-none invisible absolute left-0 top-0 w-[280px] border">
          <div style={{ height: BALL }} /><div className="px-3 pb-3 pt-1">{card}</div>
        </div>
      )}
    </div>
  )
}

/** 球身：圆形 Logo（随主题强调色）+ 外环表示状态：强调色（空闲）/ 蓝色转环（运行中）/ 橙色闪烁 + 数字（待授权）/ 红色（看门狗报警、最近出错）/ 锁（已锁定） */
function Orb({ v }: { v: BallView }) {
  const ring = v.look === 'running' ? 'border-[var(--color-user)] border-t-transparent animate-spin-slow'
    : v.look === 'waiting' ? 'border-[var(--color-warn)] animate-pulse-dim'
    : v.look === 'alert' ? 'border-[var(--color-danger)]'
    : 'border-[color:color-mix(in_srgb,var(--color-accent)_75%,transparent)]'   // 空闲也用强调色：深浅背景上都看得清
  return (
    <>
      <span className={cn('absolute inset-[3px] rounded-full border-[3px]', ring)} />
      {/* 外圈浅描边 + 投影：叠在任何颜色的桌面 / 窗口上都有轮廓 */}
      <span className="absolute inset-[1px] rounded-full shadow-lg ring-1 ring-[color:color-mix(in_srgb,var(--color-text-primary)_30%,transparent)]" />
      <span className={cn('flex h-[38px] w-[38px] items-center justify-center overflow-hidden rounded-full bg-[var(--color-bg-raised)] shadow-md',
        v.look === 'alert' && 'ring-2 ring-[color:color-mix(in_srgb,var(--color-danger)_45%,transparent)]')}>
        {v.look === 'locked'
          ? <Lock className="h-5 w-5 text-[var(--color-text-secondary)]" />
          : <Logo shape="circle" className="h-full w-full" />}
      </span>
      {v.badge > 0 && (
        <span data-ball-badge className="absolute right-[2px] top-[2px] flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--color-warn)] px-1 text-[11px] font-semibold leading-none text-[var(--color-bg-base)] animate-pulse-dim">
          {v.badge > 99 ? '99+' : v.badge}
        </span>
      )}
    </>
  )
}

function Head({ v }: { v: BallView }) {
  const line = v.locked ? tr('已锁定')
    : v.badge ? tr('{n} 个待授权', { n: v.badge })
    : v.sessionCount ? tr('{n} 个会话进行中', { n: v.sessionCount })
    : tr('空闲')
  return (
    <div className={cn('min-w-0 flex-1 px-1', v.side === 'left' && 'text-right')}>
      <div className="text-[12.5px] font-semibold">{tr('灵壳')}</div>
      <div className={cn('truncate text-[11px]', v.approvals.length ? 'text-[var(--color-warn)]' : 'text-[var(--color-text-muted)]')}>{line}</div>
    </div>
  )
}

const Title = ({ children }: { children: React.ReactNode }) => <div className="mb-1 mt-2 text-[10.5px] font-medium text-[var(--color-text-muted)] first:mt-0">{children}</div>

function Card({ v }: { v: BallView }) {
  if (v.locked) return <div className="py-1 text-[12px] text-[var(--color-text-secondary)]">{tr('应用已锁定，解锁后显示状态')}</div>
  const quiet = !v.approvals.length && !v.sessions.length && !v.transfers.active && !v.watchdog.firing && !v.error
  return (
    <div className="text-[12px]">
      {v.approvals.length > 0 && <>
        <Title>{tr('待授权')}</Title>
        {v.approvals.map((a) => (
          <div key={a.approvalId} className="mb-1 flex items-center gap-2 rounded-md bg-[var(--color-bg-panel)] px-2 py-1.5">
            <div className="min-w-0 flex-1">
              <div className="truncate font-mono text-[11.5px]" title={a.command}>{a.command}</div>
              {a.host && <div className="truncate text-[10.5px] text-[var(--color-text-muted)]">{a.host}</div>}
            </div>
            <button data-ball-go onClick={() => api()?.send('ball:openSession', a.sessionId)}
              className="shrink-0 rounded bg-[var(--color-warn)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-bg-base)] hover:opacity-90">{tr('去处理')}</button>
          </div>
        ))}
        {v.badge > v.approvals.length && <div className="text-[10.5px] text-[var(--color-text-muted)]">{tr('还有 {n} 条，请在主窗口处理', { n: v.badge - v.approvals.length })}</div>}
      </>}
      {v.sessions.length > 0 && <>
        <Title>{tr('进行中的会话')}</Title>
        {v.sessions.map((s) => (
          <button key={s.id} type="button" onClick={() => api()?.send('ball:openSession', s.id)}
            title={tr('打开这个会话')}
            className="flex w-full items-center gap-2 rounded-md py-0.5 text-left hover:bg-[var(--color-bg-hover)]">
            <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', s.status === 'waiting' ? 'bg-[var(--color-warn)]' : 'bg-[var(--color-user)]')} />
            <span className="min-w-0 flex-1 truncate">{tr(s.title)}</span>
            <span className="shrink-0 text-[10.5px] text-[var(--color-text-muted)]">{s.status === 'waiting' ? tr('待授权') : tr('运行中')}</span>
          </button>
        ))}
        {v.sessionCount > v.sessions.length && <div className="text-[10.5px] text-[var(--color-text-muted)]">{tr('还有 {n} 个会话，请在主窗口查看', { n: v.sessionCount - v.sessions.length })}</div>}
      </>}
      {v.error && <div className="mt-2 truncate text-[11.5px] text-[var(--color-danger)]">{tr('「{title}」出错了', { title: tr(v.error) })}</div>}
      <Title>{tr('状态')}</Title>
      <Line k={tr('看门狗')} val={v.watchdog.paused ? tr('已暂停') : v.watchdog.firing ? tr('{n} 个告警', { n: v.watchdog.firing }) : tr('正常')} warn={!v.watchdog.paused && v.watchdog.firing > 0} />
      {v.transfers.active > 0 && <Line k={tr('传输')} val={tr('{n} 个进行中', { n: v.transfers.active }) + (v.transfers.percent !== undefined ? ` · ${v.transfers.percent}%` : '')} />}
      {v.stats && <Line k={tr(v.stats.title)} val={[v.stats.cpuPct !== undefined && `CPU ${Math.round(v.stats.cpuPct)}%`, v.stats.memPct !== undefined && tr('内存 {pct}%', { pct: Math.round(v.stats.memPct) })].filter(Boolean).join(' · ') || '—'} />}
      {quiet && <div className="mt-1 text-[11px] text-[var(--color-text-muted)]">{tr('没有进行中的任务')}</div>}
    </div>
  )
}

const Line = ({ k, val, warn }: { k: string; val: string; warn?: boolean }) => (
  <div className="flex items-center gap-2 py-0.5">
    <span className="min-w-0 flex-1 truncate text-[var(--color-text-secondary)]">{k}</span>
    <span className={cn('shrink-0', warn ? 'text-[var(--color-danger)]' : 'text-[var(--color-text-primary)]')}>{val}</span>
  </div>
)
