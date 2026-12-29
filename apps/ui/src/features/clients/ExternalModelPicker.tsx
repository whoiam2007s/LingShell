// 外部客户端模型与思考等级：复用原生 ModelChip / ModelPicker 的外观与交互
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, ChevronUp, Cpu, Loader2, Settings2 } from 'lucide-react'
import {
  tr,
  type ExternalModelOption,
  type ExternalReasoningEffortOption,
} from '@lingshell/shared'
import { ThinkingBar, thinkingLabel } from '../chat/index.js'

export function effortLevelLabel(id: string, fallback?: string): string {
  return thinkingLabel(id, fallback)
}

export function ExternalModelPicker({
  models,
  current,
  pending,
  efforts,
  currentEffort,
  pendingEffort,
  defaultEffort,
  disabledReason,
  effortDisabledReason,
  onPick,
  onPickEffort,
  onManage,
  onViewUsage,
}: {
  models: ExternalModelOption[]
  /** 当前生效的模型 id；为空表示使用 CLI 默认 */
  current?: string
  pending?: string
  efforts: ExternalReasoningEffortOption[]
  /** 当前生效的思考等级；为空表示使用 CLI 默认 */
  currentEffort?: string
  pendingEffort?: string
  defaultEffort?: string
  disabledReason?: string
  effortDisabledReason?: string
  onPick: (id: string) => void
  onPickEffort: (id: string) => void
  onManage?: () => void
  onViewUsage?: () => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  const cur = models.find((m) => m.id === current) ?? models.find((m) => m.isDefault) ?? models[0]
  const label = pending ? (models.find((m) => m.id === pending)?.label ?? pending) : cur?.label ?? tr('默认模型')
  const levels = efforts.map((e) => e.id)
  const effortValue = pendingEffort ?? currentEffort ?? (defaultEffort && levels.includes(defaultEffort) ? defaultEffort : levels[0])
  const effortText = effortValue ? effortLevelLabel(effortValue, efforts.find((e) => e.id === effortValue)?.label) : ''
  const showThinking = levels.length > 1 && !!effortValue
  const ROW = 'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors'

  return (
    <span ref={ref} className="relative shrink-0">
      <button
        data-external-model-picker
        type="button"
        disabled={!!disabledReason}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={label}
        title={disabledReason ?? label}
        className={`flex h-6 max-w-[200px] items-center gap-1 rounded-md px-1.5 text-[11.5px] transition-colors hover:bg-[var(--color-bg-hover)] disabled:opacity-45 ${pending ? 'text-[var(--color-warn)]' : 'text-[var(--color-text-secondary)]'}`}
      >
        {pending
          ? <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--color-accent)]" />
          : <Cpu className="h-3 w-3 shrink-0 text-[var(--color-accent)]" />}
        <span className="truncate">{label}</span>
        {effortText && <span className="shrink-0 text-[11px] text-[var(--color-text-muted)]">{effortText}</span>}
        <ChevronUp className={`h-3 w-3 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && !disabledReason && (
        <div data-external-model-menu className="absolute bottom-full left-0 z-50 mb-2 rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] shadow-2xl animate-fade-in">
          <div className="flex w-[300px] flex-col" data-external-model-picker-panel>
            <div className="max-h-[292px] overflow-y-auto p-1.5">
              {models.map((m) => {
                const on = m.id === (pending ?? current ?? cur?.id)
                return (
                  <button
                    key={m.id}
                    data-external-model={m.id}
                    type="button"
                    title={m.description ?? m.label}
                    onClick={() => { setOpen(false); onPick(m.id) }}
                    className={`${ROW} ${on ? 'bg-[color:color-mix(in_srgb,var(--color-accent)_10%,transparent)]' : 'hover:bg-[var(--color-bg-hover)]'}`}
                  >
                    <Cpu className={`h-[18px] w-[18px] shrink-0 ${on ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-secondary)]'}`} />
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate text-[13px] text-[var(--color-text-primary)] ${on ? 'font-medium' : ''}`}>{m.label}</span>
                      {m.description && (
                        <span className="mt-0.5 block truncate text-[10.5px] leading-snug text-[var(--color-text-muted)]">{m.description}</span>
                      )}
                    </span>
                    {m.isDefault && (
                      <span className="shrink-0 rounded-full bg-[var(--color-bg-hover)] px-1.5 py-0.5 text-[10.5px] text-[var(--color-text-muted)]">{tr('默认')}</span>
                    )}
                    <Check className={`h-3.5 w-3.5 shrink-0 ${on ? 'text-[var(--color-accent)]' : 'invisible'}`} />
                  </button>
                )
              })}
              {!models.length && (
                <div className="px-3 py-6 text-center text-[12px] text-[var(--color-text-muted)]">{tr('还没有可用模型')}</div>
              )}
            </div>

            {showThinking && (
              <div className="border-t border-[var(--color-border-subtle)]">
                <ThinkingBar
                  value={effortValue}
                  levels={levels}
                  labelOf={(lv) => effortLevelLabel(lv, efforts.find((e) => e.id === lv)?.label)}
                  disabled={!!effortDisabledReason}
                  onChange={(lv) => onPickEffort(lv)}
                />
                {effortDisabledReason && (
                  <div className="px-3 pb-2 text-[10.5px] text-[var(--color-text-muted)]">{effortDisabledReason}</div>
                )}
              </div>
            )}

            <div className="border-t border-[var(--color-border-subtle)] p-1.5">
              <button
                data-usage-entry
                type="button"
                onClick={() => { setOpen(false); onViewUsage?.() }}
                className={`${ROW} justify-between text-[12px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]`}
              >
                <span className="flex items-center gap-2"><Cpu className="h-[15px] w-[15px]" />{tr('查看用量')}</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
              {onManage && (
                <button
                  type="button"
                  onClick={() => { setOpen(false); onManage() }}
                  className={`${ROW} text-[12px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]`}
                >
                  <Settings2 className="h-[15px] w-[15px]" />{tr('客户端设置…')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </span>
  )
}
