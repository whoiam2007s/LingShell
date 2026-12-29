// 外部客户端原生执行模式选择器：沿用原生 ModeChip 的按钮 / 菜单样式，选项直接来自 CLI 原生权限模式
import { useEffect, useRef, useState } from 'react'
import { FlaskConical, ShieldAlert, ShieldCheck, Zap, type LucideIcon } from 'lucide-react'
import { tr, type ExternalPermissionMode } from '@lingshell/shared'

function iconOf(id: string): LucideIcon {
  const s = id.toLowerCase()
  if (s.includes('plan') || s.includes('read-only') || s === 'read-only') return FlaskConical
  if (s.includes('bypass') || s.includes('danger') || s.includes('never')) return ShieldAlert
  if (s.includes('accept') || s.includes('auto') || s.includes('workspace-write') || s.includes('on-request')) return Zap
  return ShieldCheck
}

export function ExternalModeChip({ modes, mode, disabled, canSwitch, onPick }: {
  modes: ExternalPermissionMode[]
  mode: string
  disabled?: boolean
  canSwitch: boolean
  onPick: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown); document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey, true) }
  }, [open])
  const cur = modes.find((m) => m.id === mode) ?? modes.find((m) => m.isDefault) ?? modes[0]
  if (!cur) return null
  const curId = cur.id
  const Icon = iconOf(curId)
  const isDefault = cur.isDefault === true
  return (
    <span ref={ref} className="relative shrink-0">
      <button data-exec-mode onClick={() => setOpen((v) => !v)} title={`${tr('执行模式：{m}', { m: cur.label })}\n${cur.description ?? ''}`}
        aria-label={tr('执行模式：{m}', { m: cur.label })} aria-expanded={open}
        className={`flex h-7 max-w-[220px] items-center gap-1 rounded-md px-1.5 text-[11px] transition-colors ${isDefault ? 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]' : 'bg-[var(--color-accent-bg)] font-medium text-[var(--color-accent)]'}`}>
        <Icon className="h-4 w-4 shrink-0" />
        <span className="truncate">{cur.label}</span>
      </button>
      {open && (
        <div className="absolute bottom-full right-0 z-50 mb-1 max-h-[min(420px,60vh)] w-[320px] overflow-y-auto rounded-lg border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] p-1.5 shadow-2xl">
          {modes.map((m) => {
            const ItIcon = iconOf(m.id)
            const unavailable = !m.supported || !canSwitch || disabled
            const tip = !m.supported
              ? (m.reason ?? tr('当前 CLI 不支持该模式'))
              : !canSwitch
                ? tr('当前 CLI 协议不支持直接切换执行模式')
                : disabled
                  ? tr('当前正在运行，暂不能切换执行模式')
                  : [m.description, m.needsRiskAck ? tr('切换前需确认风险') : ''].filter(Boolean).join(' · ')
            return (
              <button key={m.id} data-mode-pick={m.id} disabled={unavailable} onClick={() => { onPick(m.id); setOpen(false) }}
                className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-[var(--color-bg-hover)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent">
                <ItIcon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${m.id === curId ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-secondary)]'}`} />
                <span className="min-w-0 flex-1">
                  <span className={`block text-[12px] ${m.id === curId ? 'font-medium text-[var(--color-accent)]' : 'text-[var(--color-text-primary)]'}`}>{m.label}</span>
                  {tip && <span className="block text-[11px] leading-[1.5] text-[var(--color-text-muted)]">{tip}</span>}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </span>
  )
}
