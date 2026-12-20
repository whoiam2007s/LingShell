// 会话切换器：不再占一行 tab —— 就是标题栏的会话名本身，点击展开最近会话列表。
//
// 约定（与用户定稿）：
//  - 当前会话用**主题色高亮**，不打勾。
//  - 列表是当前项目（或未归类）内的**最近 RECENT_N 条**会话（由 ChatPanel 按归属过滤后传入）。
//  - 列表用 tooltip 的方式浮在最上层（挂 body + fixed 定位），不受父级层叠上下文影响。
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { tr, type SessionMeta } from '@lingshell/shared'
import { cn } from '../../lib/cn.js'
import { RECENT_N, recentSessions, tabTitle } from './sessionTabsModel.js'
import { useRunStates } from '../../lib/sessionStates.js'
import { RunStateDot } from '../sessions/index.js'

export interface SessionSwitcherProps {
  sessions: SessionMeta[]
  activeId: string
  /** 会话完整名称（按钮文本 + hover 提示） */
  title: string
  /** 当前会话是否在跑（转圈） */
  activeBusy?: boolean
  activeAttention?: 'confirm' | 'failed'
  onSwitch: (id: string) => void
  onNew?: () => void
  onOpenHistory?: () => void
}

const whenOf = (iso?: string): string => {
  if (!iso) return ''
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return ''
  const mins = Math.floor((Date.now() - t) / 60000)
  if (mins < 1) return tr('刚刚')
  if (mins < 60) return tr('{n} 分钟前', { n: mins })
  const hours = Math.floor(mins / 60)
  if (hours < 24) return tr('{n} 小时前', { n: hours })
  return tr('{n} 天前', { n: Math.floor(hours / 24) })
}

export function SessionSwitcher(p: SessionSwitcherProps) {
  const [open, setOpen] = useState(false)
  const runState = useRunStates()   // 每个会话的执行状态（与历史会话列表同一套）
  const boxRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  // 浮层挂 body、fixed 定位（同全局 tooltip）：不会被消息气泡 / 工具卡片盖住
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node
      if (!boxRef.current?.contains(t) && !menuRef.current?.contains(t)) setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDoc)
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDoc) }
  }, [open])

  // 位置：贴标题下方，超出视口就往上翻，左右夹在视口里
  useLayoutEffect(() => {
    if (!open || !boxRef.current || !menuRef.current) return
    const a = boxRef.current.getBoundingClientRect()
    const m = menuRef.current.getBoundingClientRect()
    const pad = 8
    const left = Math.min(Math.max(a.left, pad), Math.max(pad, window.innerWidth - pad - m.width))
    const below = a.bottom + 4
    const top = below + m.height <= window.innerHeight - pad ? below : Math.max(pad, a.top - 4 - m.height)
    setAt((cur) => (cur && Math.abs(cur.left - left) < 0.5 && Math.abs(cur.top - top) < 0.5 ? cur : { left, top }))
  }, [open])

  const recent = recentSessions(p.sessions, p.activeId, RECENT_N)
  if (!p.sessions.length) return null

  const dot = () => {
    if (p.activeBusy) return <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--color-accent)]" />
    if (p.activeAttention === 'confirm') return <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-warn)]" />
    if (p.activeAttention === 'failed') return <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-danger)]" />
    return null
  }

  return (
    <div ref={boxRef} data-session-switcher className="relative min-w-0">
      <button data-session-switcher-btn aria-expanded={open} aria-haspopup="menu"
        title={p.title}
        onClick={() => setOpen((v) => !v)}
        className={cn('flex min-w-0 max-w-[420px] items-center truncate rounded px-1 py-0.5 text-left text-[12px] font-medium transition-colors hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-accent)]',
          open ? 'bg-[var(--color-bg-hover)] text-[var(--color-accent)]' : 'text-[var(--color-text-primary)]')}>
        <span className="truncate">{p.title}</span>
      </button>
      {open && createPortal(
        <div ref={menuRef} data-session-switcher-menu role="menu"
          style={{ left: at?.left ?? -9999, top: at?.top ?? -9999 }}
          className="fixed z-[1000] w-[300px] overflow-hidden rounded-md border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] shadow-2xl ring-1 ring-black/40">
          <div className="flex items-center gap-1.5 px-2.5 py-1 text-[10.5px] text-[var(--color-text-muted)]">
            <span>{tr('最近的会话')}</span>{dot()}
          </div>
          <div className="max-h-[320px] overflow-y-auto">
            {recent.map((s) => {
              const active = s.id === p.activeId
              return (
                <button key={s.id} data-session-menu-item={s.id} role="menuitem"
                  onClick={() => { p.onSwitch(s.id); setOpen(false) }}
                  className={cn('flex w-full items-center gap-2 px-2.5 py-1 text-left text-[11.5px] transition-colors hover:bg-[var(--color-bg-hover)]',
                    active
                      ? 'bg-[color:color-mix(in_srgb,var(--color-accent)_14%,transparent)] text-[var(--color-accent)]'
                      : 'text-[var(--color-text-secondary)]')}>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{tabTitle(s.title) || tr('新会话')}</span>
                    {s.workDir && <span data-session-workdir className="truncate text-[10px] text-[var(--color-text-muted)]">{s.workDir}</span>}
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    {/* 状态点与历史会话列表同一套逻辑（RunStateDot） */}
                    <RunStateDot state={runState(s.id)} corner={false} />
                    <span className="text-[10px] text-[var(--color-text-muted)]">{whenOf(s.lastActiveAt)}</span>
                  </span>
                </button>
              )
            })}
          </div>
          <div className="border-t border-[var(--color-border-subtle)]">
            {p.onOpenHistory && (
              <button role="menuitem" onClick={() => { setOpen(false); p.onOpenHistory?.() }}
                className="flex w-full items-center px-2.5 py-1 text-left text-[11.5px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">{tr('全部会话…')}</button>
            )}
            {p.onNew && (
              <button role="menuitem" onClick={() => { setOpen(false); p.onNew?.() }}
                className="flex w-full items-center px-2.5 py-1 text-left text-[11.5px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">{tr('新建会话')}</button>
            )}
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
