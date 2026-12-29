// 外部客户端模型选择器：模型列表只来自 CLI，列表不可用时不渲染
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronUp, Cpu, Loader2 } from 'lucide-react'
import { tr, type ExternalModelOption } from '@lingshell/shared'

export function ExternalModelMenu({ models, current, pending, disabledReason, onPick, onRefresh }: {
  models: ExternalModelOption[]
  current?: string
  pending?: string
  disabledReason?: string
  onPick: (id: string) => void
  onRefresh?: () => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown); document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey, true) }
  }, [open])
  const cur = models.find((m) => m.id === current) ?? models.find((m) => m.isDefault) ?? models[0]
  const label = pending ? (models.find((m) => m.id === pending)?.label ?? pending) : cur?.label ?? tr('默认模型')
  return (
    <div ref={ref} className="relative shrink-0">
      <button data-external-model-picker disabled={!!disabledReason} onClick={() => setOpen((v) => !v)}
        title={disabledReason ?? tr('切换模型（通过 {label} 原生协议立即生效）', { label: 'CLI' })}
        className="flex h-7 max-w-[190px] items-center gap-1 rounded-md px-1.5 text-[11.5px] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-bg-hover)] disabled:opacity-45">
        {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--color-accent)]" /> : <Cpu className="h-3.5 w-3.5 shrink-0" />}
        <span className="min-w-0 truncate">{label}</span>
        <ChevronUp className={`h-3 w-3 shrink-0 text-[var(--color-text-muted)] transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && !disabledReason && (
        <div data-external-model-menu className="absolute bottom-full left-0 z-50 mb-1 w-[240px] rounded-lg border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] p-1.5 shadow-2xl">
          <div className="max-h-[260px] overflow-y-auto">
            {models.map((m) => {
              const on = m.id === (pending ?? current ?? cur?.id)
              return (
                <button key={m.id} data-external-model={m.id} onClick={() => { setOpen(false); onPick(m.id) }}
                  className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-[12px] transition-colors hover:bg-[var(--color-bg-hover)]">
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate ${on ? 'font-medium text-[var(--color-accent)]' : 'text-[var(--color-text-primary)]'}`}>{m.label}</span>
                    {m.description && <span className="mt-0.5 block text-[10.5px] leading-snug text-[var(--color-text-muted)]">{m.description}</span>}
                  </span>
                  {m.isDefault && <span className="mt-0.5 shrink-0 text-[10px] text-[var(--color-text-muted)]">{tr('默认')}</span>}
                  {on && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]" />}
                </button>
              )
            })}
          </div>
          {onRefresh && (
            <button onClick={() => { setOpen(false); onRefresh() }} className="mt-1 w-full border-t border-[var(--color-border-subtle)] px-2 py-1.5 text-left text-[11px] text-[var(--color-text-secondary)] hover:text-[var(--color-accent)]">
              {tr('重新拉取模型列表')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
