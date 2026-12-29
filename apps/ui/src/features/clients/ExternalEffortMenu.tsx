// 外部客户端思考等级选择器：等级列表来自 CLI 模型元数据，切换走原生协议
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronUp, Gauge, Loader2 } from 'lucide-react'
import { tr, type ExternalReasoningEffortOption } from '@lingshell/shared'

export function effortLevelLabel(id: string, fallback?: string): string {
  if (id === 'minimal') return tr('最低')
  if (id === 'low') return tr('低')
  if (id === 'medium') return tr('中')
  if (id === 'high') return tr('高')
  if (id === 'xhigh') return tr('超高')
  if (id === 'max') return tr('最高')
  if (id === 'ultra') return tr('极致')
  if (id === 'persistent') return tr('持续')
  return fallback ?? id
}

export function ExternalEffortMenu({
  efforts, current, pending, disabledReason, onPick,
}: {
  efforts: ExternalReasoningEffortOption[]
  /** 当前生效的思考等级；为空表示使用 CLI 默认 */
  current?: string
  pending?: string
  disabledReason?: string
  onPick: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey, true) }
  }, [open])
  if (!efforts.length) return null
  const cur = efforts.find((e) => e.id === current)
  const pendingOption = pending ? efforts.find((e) => e.id === pending) : undefined
  const label = pendingOption
    ? effortLevelLabel(pendingOption.id, pendingOption.label)
    : cur
      ? effortLevelLabel(cur.id, cur.label)
      : tr('默认')
  return (
    <div ref={ref} className="relative shrink-0">
      <button data-external-effort-picker disabled={!!disabledReason} onClick={() => setOpen((v) => !v)}
        title={disabledReason ?? tr('切换思考等级（通过 CLI 原生协议立即生效）')}
        className="flex h-7 max-w-[150px] items-center gap-1 rounded-md px-1.5 text-[11.5px] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-bg-hover)] disabled:opacity-45">
        {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--color-accent)]" /> : <Gauge className="h-3.5 w-3.5 shrink-0" />}
        <span className="min-w-0 truncate">{tr('思考：{level}', { level: label })}</span>
        <ChevronUp className={`h-3 w-3 shrink-0 text-[var(--color-text-muted)] transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && !disabledReason && (
        <div data-external-effort-menu className="absolute bottom-full left-0 z-50 mb-1 w-[230px] rounded-lg border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] p-1.5 shadow-2xl">
          <div className="max-h-[260px] overflow-y-auto">
            {efforts.map((e) => {
              const on = e.id === (pending ?? current)
              const name = effortLevelLabel(e.id, e.label)
              return (
                <button key={e.id} data-external-effort={e.id} onClick={() => { setOpen(false); onPick(e.id) }}
                  className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-[12px] transition-colors hover:bg-[var(--color-bg-hover)]">
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate ${on ? 'font-medium text-[var(--color-accent)]' : 'text-[var(--color-text-primary)]'}`}>{name}</span>
                    {e.description && <span className="mt-0.5 block text-[10.5px] leading-snug text-[var(--color-text-muted)]">{e.description}</span>}
                  </span>
                  {on && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]" />}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
