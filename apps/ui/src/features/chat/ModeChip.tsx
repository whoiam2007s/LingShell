import { useEffect, useRef, useState } from 'react'
import { FlaskConical, ShieldAlert, ShieldCheck, Zap, type LucideIcon } from 'lucide-react'
import { tr, type ExecMode } from '@lingshell/shared'

export interface ModeChipOption {
  label: string
  tip: string
  disabled?: boolean
}

function defaultMeta(): Record<ExecMode, ModeChipOption> {
  return {
    preview: { label: tr('预演'), tip: tr('只做只读排查、把要改的列成方案，不执行任何写操作（删除与危险命令也拦）') },
    confirm: { label: tr('逐条确认'), tip: tr('每条写操作都要确认；只读命令批过一次就记住。删除与危险命令同样逐条问') },
    auto: { label: tr('确认一次'), tip: tr('同类操作批过一次就不再问，换主机也复用（写文件只记工作目录内的）；目录外的写、删除与危险命令仍问') },
    trust: { label: tr('信任'), tip: tr('工作目录内的写和只读命令直接放行；目录外的写、会改东西的命令、删除仍要确认') },
  }
}

const ICONS: Record<ExecMode, LucideIcon> = {
  preview: FlaskConical,
  confirm: ShieldCheck,
  auto: Zap,
  trust: ShieldAlert,
}

// 四档执行模式选择器：一个按钮 + 展开的四个选项（当前档高亮，hover 有说明）
// meta 供外部客户端按 CLI 能力覆盖文案 / 禁用不支持的档位
export function ModeChip({ mode, onPick, onTogglePreview, meta }: {
  mode: ExecMode
  onPick: (m: ExecMode) => void
  onTogglePreview?: () => void
  meta?: Partial<Record<ExecMode, ModeChipOption>>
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
  const opts = (m: ExecMode): ModeChipOption => ({ ...defaultMeta()[m], ...meta?.[m] })
  const cur = opts(mode)
  const Icon = ICONS[mode]
  return (
    <span ref={ref} className="relative shrink-0">
      <button data-exec-mode onClick={() => setOpen((v) => !v)} title={`${tr('执行模式：{m}', { m: cur.label })}\n${cur.tip}`}
        aria-label={tr('执行模式：{m}', { m: cur.label })} aria-expanded={open}
        className={`flex h-7 items-center gap-1 rounded-md px-1.5 text-[11px] transition-colors ${mode === 'confirm' ? 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]' : 'bg-[var(--color-accent-bg)] font-medium text-[var(--color-accent)]'}`}>
        <Icon className="h-4 w-4" />
      </button>
      {open && (
        <div className="absolute bottom-full right-0 z-50 mb-1 w-[260px] rounded-lg border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] p-1.5 shadow-2xl">
          {(Object.keys(ICONS) as ExecMode[]).map((m) => {
            const it = opts(m)
            const ItIcon = ICONS[m]
            return (
              <button key={m} data-mode-pick={m} disabled={it.disabled} onClick={() => {
                onPick(m); setOpen(false)
                // 老接口同步：进/出预演时把 preview 开关也跟着切，保证两处状态一致
                if (onTogglePreview && ((m === 'preview') !== (mode === 'preview'))) onTogglePreview()
              }}
                className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-[var(--color-bg-hover)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent">
                <ItIcon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${m === mode ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-secondary)]'}`} />
                <span className="min-w-0 flex-1">
                  <span className={`block text-[12px] ${m === mode ? 'font-medium text-[var(--color-accent)]' : 'text-[var(--color-text-primary)]'}`}>{it.label}</span>
                  <span className="block text-[11px] leading-[1.5] text-[var(--color-text-muted)]">{it.tip}</span>
                </span>
              </button>
            )
          })}
        </div>
      )}
    </span>
  )
}
