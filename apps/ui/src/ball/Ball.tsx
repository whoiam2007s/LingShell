// 悬浮球（独立小窗，见 desktop/main/app/background.ts）：
// - 球身显示状态；悬停展开状态卡（窗口临时变大，球位置不动）
// - 左键点击球弹出迷你快速输入条（只有一个输入框，直接输入消息发给 AI，不打开主窗口）；再点一次或 Esc / 失焦收起
// - 双击球隐藏悬浮球（可在托盘或设置里重新打开）；右键弹原生菜单
// - 拖动用 JS（-webkit-app-region: drag 会吞掉点击 / 右键）：按下后移动超过 4px 才算拖，否则是点击
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUpCircle, Lock } from 'lucide-react'
import {
  tr, type BallView, type BallUpdate, type SpeechAudioResult, type SpeechEndResult, type SpeechPolishResult,
  type SpeechStartResult, type SpeechStatus,
} from '@lingshell/shared'
import { Logo } from '../components/Logo'
import { cn } from '../lib/cn.js'
import { useVoiceSession, VoiceKnob, VoiceMicButton, type VoiceSpeechApi } from '../features/voice/index.js'
import { applyQuickVoice, formatElapsed, levelTone } from './ballFormat.js'

interface BallSpeechApi {
  status(): Promise<SpeechStatus>
  stopEngine(): Promise<SpeechStatus>
  startSession(): Promise<SpeechStartResult>
  audio(sessionId: string, pcm: Int16Array): Promise<SpeechAudioResult>
  endSession(sessionId: string): Promise<SpeechEndResult>
  cancelSession(sessionId: string): Promise<void>
  polish(id: string, text: string, context?: string): Promise<SpeechPolishResult>
  cancelPolish(id: string): Promise<void>
  prefs(): Promise<{ silenceStopSec?: number; polish?: boolean }>
}
interface BallApi {
  onState(h: (v: BallView) => void): () => void
  send(channel: string, ...args: unknown[]): void
  speech?: BallSpeechApi
}
const api = (): BallApi | undefined => (window as unknown as { ballAPI?: BallApi }).ballAPI

// 没有 ballAPI（如浏览器预览）时的兜底，状态永远未就绪，麦克风按钮不会出现
const NO_SPEECH: VoiceSpeechApi = {
  status: async () => ({ runtimeAvailable: false, localReady: false, init: { phase: 'idle' }, engine: { state: 'stopped' } }),
  stopEngine: async () => ({ runtimeAvailable: false, localReady: false, init: { phase: 'idle' }, engine: { state: 'stopped' } }),
  startSession: async () => { throw new Error(tr('语音输入失败')) },
  audio: async () => ({ text: '' }),
  endSession: async () => ({ text: '' }),
  cancelSession: async () => {},
  polish: async (_id, text) => ({ text, polished: false }),
  cancelPolish: async () => {},
}

const HOVER_DELAY_MS = 250

export function Ball() {
  const [v, setV] = useState<BallView | null>(null)
  // 窗口当前尺寸：主进程先把窗口放大、渲染层下一帧才拿到新方向/展开态，
  // 中间那一帧球会按旧方向画在错误的角上。这一帧干脆不画球（只有 ~16ms，看不出来）。
  const [win, setWin] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }))
  const [hover, setHover] = useState(false)
  const [quickText, setQuickText] = useState('')
  const cardRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const quickTextRef = useRef(quickText)
  quickTextRef.current = quickText
  const selectionRef = useRef({ start: 0, end: 0 })
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)

  const submitQuickText = (value: string) => {
    const text = value.trim()
    if (!text) return
    api()?.send('ball:quickSubmit', 'ask', text)
    quickTextRef.current = ''
    setQuickText('')
  }

  // 悬浮球快速输入复用同一套语音状态机：录音 / 识别 / 整理，整理时把输入框已有内容作为上下文；
  // 最终文字插入快速输入框；句尾带「发送」口令时直接发出（其余情况仍由用户确认后回车）。
  const voice = useVoiceSession({
    speech: api()?.speech ?? NO_SPEECH,
    loadPrefs: () => api()?.speech?.prefs() ?? Promise.resolve({}),
    getContext: () => quickTextRef.current,
    onBegin: () => {
      const el = inputRef.current
      const len = quickTextRef.current.length
      const start = Math.min(el?.selectionStart ?? len, len)
      const end = Math.min(Math.max(start, el?.selectionEnd ?? len), len)
      selectionRef.current = { start, end }
      el?.blur()
    },
    onFinal: (text, action) => {
      const { start, end } = selectionRef.current
      const r = applyQuickVoice(quickTextRef.current, text, action, start, end)
      quickTextRef.current = r.value
      setQuickText(r.value)
      if (action === 'send') {
        if (r.submit) submitQuickText(r.submit)
        return
      }
      requestAnimationFrame(() => {
        const el = inputRef.current
        if (el) {
          el.focus()
          el.setSelectionRange(r.caret, r.caret)
        }
      })
    },
    readyKey: v?.quickOpen ? 1 : 0,
  })

  // 快速输入条收起（失焦 / 提交 / 切走）时中止语音，不把结果写到别处
  useEffect(() => {
    if (!v?.quickOpen && voice.overlayOpen) voice.cancel()
  }, [v?.quickOpen, voice.overlayOpen, voice.cancel])

  // 拖动结束的兜底：pointer capture 在窗口被移动时可能丢失，元素上的 pointerup 就收不到了
  // （表现：松开鼠标后球还一直跟着光标）。这里在窗口级再挂一层，任何松开/取消/失焦都结束拖动。
  useEffect(() => {
    const end = (e: PointerEvent) => {
      const d = drag.current
      if (!d || !d.moved) return   // 没拖动的松开交给元素自己的 onPointerUp 当作单击处理，这里不能先清空 drag
      drag.current = null
      api()?.send('ball:dragEnd', e.screenX - d.x, e.screenY - d.y)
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

  // 快速输入条展开后把焦点放进输入框
  useEffect(() => {
    if (!v?.quickOpen || !v.expanded) return
    const t = setTimeout(() => { inputRef.current?.focus(); inputRef.current?.select() }, 30)
    return () => clearTimeout(t)
  }, [v?.quickOpen, v?.expanded])

  // 悬停：先在窗口外量出卡片高度，交给主进程放大窗口（主进程回推 expanded / 展开方向）。
  // 只有「可能改变高度」的字段变了才重量；高度变化不到 2px 不发 —— 状态每秒推一次，
  // 每次都发就会每秒把透明小窗 resize 一次，看起来就是卡。
  const heightKey = v ? [
    v.locked, v.approvals.length, v.sessions.length, v.transfers.active, v.watchdog.firing,
    v.error ? 1 : 0, v.errorSessionId ?? '', v.update?.state ?? '', v.update?.percent ?? '',
    v.stats ? `${v.stats.title}|${v.stats.cpuPct ?? ''}|${v.stats.memPct ?? ''}` : '', v.quickOpen ? 1 : 0, v.size,
    voice.overlayOpen ? 1 : 0,
  ].join('|') : ''
  const measured = useRef(0)
  // 打开 / 收起快速输入条时强制重新量一次（可能和悬停卡片高度差不多，不重置会被「高度差 <2px」跳过，导致面板永远不展开）
  useLayoutEffect(() => { measured.current = 0 }, [v?.quickOpen])
  useLayoutEffect(() => {
    if ((!hover && !v?.quickOpen) || v?.expanded || !cardRef.current) return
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
    else if (v?.quickOpen) api()?.send('ball:quickClose')
    else api()?.send('ball:quickToggle')
  }

  const submitQuick = () => {
    if (voice.overlayOpen) return
    submitQuickText(quickTextRef.current)
  }
  const onQuickKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); api()?.send('ball:quickClose'); return }
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); submitQuick() }
  }

  if (!v) return null
  const BALL = v.size
  const expanded = v.expanded && (hover || v.quickOpen)
  // 球的落点完全由 side / valign 决定（窗口位置主进程已经算好，保证球的屏幕坐标不变）：
  // 卡片用绝对定位铺满窗口，球也用绝对定位贴在对应角上 —— 两者互不影响布局，
  // 所以「窗口先变大、内容后渲染」的那一帧里球也不会跑到左上角去。
  const orbAt = cn('absolute z-10', v.side === 'left' ? 'right-0' : 'left-0', v.valign === 'bottom' ? 'bottom-0' : 'top-0')
  const origin = `${v.valign === 'bottom' ? 'bottom' : 'top'} ${v.side === 'left' ? 'right' : 'left'}`
  const orb = (
    <div data-ball-orb data-look={v.look} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onLostPointerCapture={onLost}
      onDoubleClick={(e) => { e.preventDefault(); api()?.send('ball:hideBall') }}
      onContextMenu={(e) => { e.preventDefault(); api()?.send('ball:menu') }}
      className={cn('flex shrink-0 cursor-pointer select-none items-center justify-center rounded-full', orbAt)} style={{ width: BALL, height: BALL }}>
      <Orb v={v} />
    </div>
  )
  const voiceStatus = voice.phase === 'starting' ? tr('正在启动本地语音引擎…')
    : voice.phase === 'recording' ? tr('正在聆听…')
    : voice.phase === 'finalizing' ? tr('正在识别最后一句…')
    : voice.phase === 'polishing' ? tr('正在整理文字…')
    : voice.phase === 'error' ? voice.error : ''
  const showVoiceTimer = voice.phase === 'recording' || voice.phase === 'finalizing' || voice.phase === 'polishing'
  const voiceElapsed = `${String(Math.floor(voice.elapsedMs / 60000)).padStart(2, '0')}:${String(Math.floor(voice.elapsedMs / 1000) % 60).padStart(2, '0')}`
  const quickPanel = (measure: boolean) => (
    <div data-ball-quick className="text-[12px]">
      <div className="flex items-center gap-1">
        <input ref={measure ? undefined : inputRef} value={quickText} disabled={measure}
          readOnly={voice.overlayOpen}
          onChange={(e) => setQuickText(e.target.value)} onKeyDown={measure ? undefined : onQuickKey}
          placeholder={tr('给 AI 发消息，回车发送')}
          className="h-7 min-w-0 flex-1 rounded-md border border-[var(--color-border-default)] bg-[var(--color-bg-base)] px-2 text-[12px] text-[var(--color-text-primary)] outline-none placeholder:text-[var(--color-text-muted)] focus:border-[color:color-mix(in_srgb,var(--color-accent)_60%,transparent)] read-only:opacity-80" />
        {measure
          ? <span className="h-7 w-7 shrink-0" aria-hidden="true" />
          : voice.overlayOpen
            ? <VoiceKnob phase={voice.phase} level={voice.level} spectrum={voice.spectrum}
                onClick={voice.phase === 'recording' ? voice.stop : voice.phase === 'error' ? voice.retry : voice.cancel} />
            : voice.ready && <VoiceMicButton active={false} onClick={voice.start} />}
      </div>
      <div data-ball-quick-hint className="mt-1 flex h-4 items-center gap-1.5 text-[10px] leading-none">
        {voice.overlayOpen ? (
          <>
            <span className={cn('min-w-0 flex-1 truncate', voice.phase === 'error' ? 'text-[var(--color-danger)]' : 'text-[var(--color-text-secondary)]')}>
              {voice.phase === 'recording' && voice.transcript ? voice.transcript : voiceStatus}
            </span>
            {showVoiceTimer && <span className="shrink-0 font-mono tabular-nums text-[var(--color-text-muted)]">{voiceElapsed}</span>}
          </>
        ) : (
          <span className="truncate text-[var(--color-text-muted)]">{tr('Enter 发送 · Esc 关闭')}</span>
        )}
      </div>
    </div>
  )
  const card = v.quickOpen ? quickPanel(false) : <Card v={v} />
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
      {/* 量高度用（同卡片结构）：不可见、不占位。悬停 / 快速输入期间一直挂着 —— 展开时不卸载，
          免得「卸载测量块 + 挂真卡片 + 窗口 resize」三件事挤在同一帧 */}
      {(hover || v.quickOpen) && (
        <div ref={cardRef} aria-hidden className="pointer-events-none invisible absolute left-0 top-0 w-[280px] border">
          <div style={{ height: BALL }} /><div className="px-3 pb-3 pt-1">{v.quickOpen ? quickPanel(true) : <Card v={v} />}</div>
        </div>
      )}
    </div>
  )
}

/** 球身：圆形 Logo（随主题强调色）+ 外环表示状态：强调色（空闲）/ 蓝色转环（运行中）/ 橙色闪烁 + 数字（待授权）/ 红色（看门狗报警、最近出错、主机过载）/ 锁（已锁定）
 *  传输进行中叠一圈进度弧；有应用更新时左下角出角标 */
function Orb({ v }: { v: BallView }) {
  const ring = v.look === 'running' ? 'border-[var(--color-user)] border-t-transparent animate-spin-slow'
    : v.look === 'waiting' ? 'border-[var(--color-warn)] animate-pulse-dim'
    : v.look === 'alert' ? 'border-[var(--color-danger)]'
    : 'border-[color:color-mix(in_srgb,var(--color-accent)_75%,transparent)]'   // 空闲也用强调色：深浅背景上都看得清
  const inner = Math.round(v.size * 0.73)
  const pct = v.transfers.percent
  const update = v.update
  return (
    <>
      <span className={cn('absolute inset-[3px] rounded-full border-[3px]', ring)} />
      {/* 外圈浅描边 + 投影：叠在任何颜色的桌面 / 窗口上都有轮廓 */}
      <span className="absolute inset-[1px] rounded-full shadow-lg ring-1 ring-[color:color-mix(in_srgb,var(--color-text-primary)_30%,transparent)]" />
      {/* 传输进度弧：外圈细弧 */}
      {v.transfers.active > 0 && (
        <svg data-ball-transfer viewBox="0 0 52 52" aria-hidden
          className={cn('pointer-events-none absolute inset-0 h-full w-full -rotate-90', pct === undefined && 'animate-spin-slow')}>
          <circle cx="26" cy="26" r="24.5" fill="none" strokeWidth="2.5" strokeLinecap="round" pathLength={100}
            strokeDasharray={pct === undefined ? '25 75' : `${Math.max(2, Math.min(100, pct))} 100`}
            style={{ stroke: 'var(--color-user)' }} />
        </svg>
      )}
      <span className={cn('flex items-center justify-center overflow-hidden rounded-full bg-[var(--color-bg-raised)] shadow-md',
        v.look === 'alert' && 'ring-2 ring-[color:color-mix(in_srgb,var(--color-danger)_45%,transparent)]')}
        style={{ width: inner, height: inner }}>
        {v.look === 'locked'
          ? <Lock className={v.size >= 60 ? 'h-6 w-6 text-[var(--color-text-secondary)]' : 'h-5 w-5 text-[var(--color-text-secondary)]'} />
          : <Logo shape="circle" className="h-full w-full" />}
      </span>
      {v.badge > 0 && (
        <span data-ball-badge className="absolute right-[2px] top-[2px] flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--color-warn)] px-1 text-[11px] font-semibold leading-none text-[var(--color-bg-base)] animate-pulse-dim">
          {v.badge > 99 ? '99+' : v.badge}
        </span>
      )}
      {update && (
        <span data-ball-update title={updateCardText(update)}
          className="absolute bottom-[1px] left-[1px] flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-[var(--color-danger)] px-1 text-[8.5px] font-semibold leading-none text-[var(--color-bg-base)]">
          {update.state === 'downloading' && update.percent !== undefined
            ? `${Math.round(update.percent)}%`
            : <ArrowUpCircle className="h-3 w-3" />}
        </span>
      )}
    </>
  )
}

function updateCardText(u: BallUpdate): string {
  const version = u.version ? ` ${u.version}` : ''
  if (u.state === 'downloading') return tr('正在下载新版本{version}（{percent}%）', { version, percent: Math.round(u.percent ?? 0) })
  if (u.state === 'downloaded') return tr('新版本{version}已下载，点击打开主窗口安装', { version })
  return tr('发现新版本{version}，点击打开主窗口更新', { version })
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
  const hasTimed = v.sessions.some((s) => !!s.startedAt)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!hasTimed) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [hasTimed])
  if (v.locked) return <div className="py-1 text-[12px] text-[var(--color-text-secondary)]">{tr('应用已锁定，解锁后显示状态')}</div>
  const quiet = !v.approvals.length && !v.sessions.length && !v.transfers.active && !v.watchdog.firing && !v.error && !v.update
  const statTones = [levelTone(v.stats?.cpuPct), levelTone(v.stats?.memPct)]
  const statTone = statTones.includes('danger') ? 'danger' : statTones.includes('warn') ? 'warn' : undefined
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
        {v.sessions.map((s) => {
          const elapsed = s.startedAt ? formatElapsed(s.startedAt, now) : ''
          const sub = [s.step ? tr(s.step) : '', elapsed].filter(Boolean).join(' · ')
          return (
            <button key={s.id} type="button" onClick={() => api()?.send('ball:openSession', s.id)}
              title={tr('打开这个会话')}
              className="flex w-full items-center gap-2 rounded-md py-0.5 text-left hover:bg-[var(--color-bg-hover)]">
              <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', s.status === 'waiting' ? 'bg-[var(--color-warn)]' : 'bg-[var(--color-user)]')} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{tr(s.title)}</span>
                {sub && <span className="block truncate text-[10px] tabular-nums text-[var(--color-text-muted)]">{sub}</span>}
              </span>
              <span className="shrink-0 text-[10.5px] text-[var(--color-text-muted)]">{s.status === 'waiting' ? tr('待授权') : tr('运行中')}</span>
            </button>
          )
        })}
        {v.sessionCount > v.sessions.length && <div className="text-[10.5px] text-[var(--color-text-muted)]">{tr('还有 {n} 个会话，请在主窗口查看', { n: v.sessionCount - v.sessions.length })}</div>}
      </>}
      {v.update && (
        <button type="button" data-ball-update-row onClick={() => api()?.send('ball:showMain')}
          className="mb-1 mt-2 flex w-full items-center gap-2 rounded-md bg-[var(--color-bg-panel)] px-2 py-1.5 text-left hover:bg-[var(--color-bg-hover)]">
          <ArrowUpCircle className="h-3.5 w-3.5 shrink-0 text-[var(--color-danger)]" />
          <span className="min-w-0 flex-1 truncate text-[11.5px]">{updateCardText(v.update)}</span>
        </button>
      )}
      {v.error && (v.errorSessionId
        ? <button type="button" data-ball-error onClick={() => api()?.send('ball:openSession', v.errorSessionId)}
            title={tr('打开这个会话')}
            className="mt-2 block w-full truncate text-left text-[11.5px] text-[var(--color-danger)] hover:underline">{tr('「{title}」出错了', { title: tr(v.error) })}</button>
        : <div className="mt-2 truncate text-[11.5px] text-[var(--color-danger)]">{tr('「{title}」出错了', { title: tr(v.error) })}</div>)}
      <Title>{tr('状态')}</Title>
      <div className="flex items-center gap-1.5 py-0.5">
        <span className="min-w-0 flex-1 truncate text-[var(--color-text-secondary)]">{tr('看门狗')}</span>
        <span className={cn('shrink-0', !v.watchdog.paused && v.watchdog.firing > 0 ? 'text-[var(--color-danger)]' : 'text-[var(--color-text-primary)]')}>
          {v.watchdog.paused ? tr('已暂停') : v.watchdog.firing ? tr('{n} 个告警', { n: v.watchdog.firing }) : tr('正常')}
        </span>
        <button type="button" data-ball-watchdog onClick={() => api()?.send('ball:watchdogPause', !v.watchdog.paused)}
          className="shrink-0 rounded border border-[var(--color-border-default)] px-1.5 text-[10.5px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]">
          {v.watchdog.paused ? tr('恢复') : tr('暂停')}
        </button>
      </div>
      {v.transfers.active > 0 && (
        <button type="button" data-ball-transfers onClick={() => api()?.send('ball:openTransfers')}
          className="flex w-full items-center gap-2 rounded-md py-0.5 text-left hover:bg-[var(--color-bg-hover)]">
          <span className="min-w-0 flex-1 truncate text-[var(--color-text-secondary)]">{tr('传输')}</span>
          <span className="shrink-0 text-[var(--color-text-primary)]">{tr('{n} 个进行中', { n: v.transfers.active }) + (v.transfers.percent !== undefined ? ` · ${v.transfers.percent}%` : '')}</span>
        </button>
      )}
      {v.stats && <Line k={tr(v.stats.title)} tone={statTone}
        val={[v.stats.cpuPct !== undefined && `CPU ${Math.round(v.stats.cpuPct)}%`, v.stats.memPct !== undefined && tr('内存 {pct}%', { pct: Math.round(v.stats.memPct) })].filter(Boolean).join(' · ') || '—'} />}
      {quiet && <div className="mt-1 text-[11px] text-[var(--color-text-muted)]">{tr('没有进行中的任务')}</div>}
    </div>
  )
}

const Line = ({ k, val, tone }: { k: string; val: string; tone?: 'warn' | 'danger' }) => (
  <div className="flex items-center gap-2 py-0.5">
    <span className="min-w-0 flex-1 truncate text-[var(--color-text-secondary)]">{k}</span>
    <span className={cn('shrink-0', tone === 'danger' ? 'text-[var(--color-danger)]' : tone === 'warn' ? 'text-[var(--color-warn)]' : 'text-[var(--color-text-primary)]')}>{val}</span>
  </div>
)
