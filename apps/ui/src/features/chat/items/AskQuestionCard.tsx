// 原生提问卡的可复用展示层：原生 AskRequestItem 与外部 Claude/Codex 提问共用同一套卡片与控件
import type { ReactNode } from 'react'
import { MessageCircleQuestion } from 'lucide-react'
import { tr } from '@lingshell/shared'
import { Checkbox } from '../../../components/ui/Checkbox.js'
import { Input } from '../../../components/ui/Input.js'
import { Radio } from '../../../components/ui/Radio.js'
import { cn } from '../../../lib/cn.js'

export const ASK_OTHER = '\u0000other'

export interface AskQuestionOptionView {
  id: string
  label: string
  description?: string
}

export interface AskQuestionView {
  id: string
  header?: string
  question: string
  options: AskQuestionOptionView[]
  multiSelect?: boolean
  allowOther?: boolean
}

export function AskQuestionCard({
  question, selected, other, disabled, pending, onSelectedChange, onOtherChange, onEnter, footer,
}: {
  question: AskQuestionView
  selected: string[]
  other: string
  disabled?: boolean
  pending?: boolean
  onSelectedChange: (next: string[]) => void
  onOtherChange: (value: string) => void
  onEnter?: () => void
  footer?: ReactNode
}) {
  const locked = !!disabled || !!pending
  const pick = (id: string) => {
    if (locked) return
    if (question.multiSelect) {
      onSelectedChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id])
    } else {
      onSelectedChange([id])
    }
  }
  const otherOn = selected.includes(ASK_OTHER)
  const mark = (on: boolean, id: string) => question.multiSelect
    ? <Checkbox checked={on} onCheckedChange={() => pick(id)} disabled={locked} />
    : <Radio checked={on} onSelect={() => pick(id)} disabled={locked} />

  return (
    <div data-ask-card={question.id} className="animate-fade-in px-3 py-1">
      <div className="overflow-hidden rounded-md border border-[color:color-mix(in_srgb,var(--color-accent)_45%,transparent)] bg-[var(--color-bg-raised)]">
        <div className="flex items-start gap-2 px-2.5 py-2">
          <MessageCircleQuestion className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]" />
          <span className="min-w-0 flex-1">
            {question.header && <span className="mb-0.5 block text-[10.5px] font-medium text-[var(--color-text-muted)]">{question.header}</span>}
            <span className="block text-[12.5px] font-semibold leading-snug text-[var(--color-text-primary)]">{question.question}</span>
          </span>
          <span className="shrink-0 rounded bg-[var(--color-bg-base)] px-1.5 py-0.5 text-[10.5px] text-[var(--color-text-muted)]">{question.multiSelect ? tr('可多选') : tr('单选')}</span>
        </div>
        <div className="border-t border-[var(--color-border-subtle)] bg-[var(--color-bg-base)] px-3 py-2">
          <div className="space-y-1">
            {question.options.map((o) => {
              const on = selected.includes(o.id)
              return (
                <label key={o.id} data-ask-option={o.label} data-ask-option-id={o.id}
                  className={cn('flex cursor-pointer items-start gap-2 rounded border px-2 py-1.5 transition-colors',
                    on ? 'border-[color:color-mix(in_srgb,var(--color-accent)_55%,transparent)] bg-[color:color-mix(in_srgb,var(--color-accent)_8%,transparent)]' : 'border-[var(--color-border-subtle)] hover:bg-[var(--color-bg-hover)]',
                    locked && 'cursor-default')}>
                  <span className="mt-0.5">{mark(on, o.id)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-[12px] text-[var(--color-text-primary)]">{o.label}</span>
                    {o.description && <span className="block whitespace-pre-wrap break-words text-[11px] leading-snug text-[var(--color-text-muted)]">{o.description}</span>}
                  </span>
                </label>
              )
            })}
            {question.allowOther && (
              <div className={cn('flex items-center gap-2 rounded border px-2 py-1.5', otherOn ? 'border-[color:color-mix(in_srgb,var(--color-accent)_55%,transparent)]' : 'border-[var(--color-border-subtle)]')}>
                {mark(otherOn, ASK_OTHER)}
                <Input size="sm" value={other} disabled={pending} placeholder={tr('其他：自己写（回车提交）')} data-ask-other
                  onChange={(e) => {
                    onOtherChange(e.target.value)
                    if (e.target.value.trim() && !otherOn) pick(ASK_OTHER)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); onEnter?.() }
                  }} />
              </div>
            )}
          </div>
          {footer}
        </div>
      </div>
    </div>
  )
}
