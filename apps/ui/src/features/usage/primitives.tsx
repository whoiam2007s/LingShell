// 用量界面通用卡片 / 指标块：原生用量弹窗与外部客户端用量弹窗共用
import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { tr } from '@lingshell/shared'
import { cn } from '../../lib/cn.js'
import { HelpTip } from '../../components/ui/form.js'

export function Card({ title, tip, onMore, children, className }: { title: string; tip?: ReactNode; onMore?: () => void; children: ReactNode; className?: string }) {
  return (
    <section onClick={onMore} className={cn('rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-bg-base)]', onMore && 'cursor-pointer transition-colors hover:border-[var(--color-border-default)]', className)}>
      <div className="flex items-center gap-1.5 px-3.5 pb-1 pt-2.5">
        <span className="text-[12px] font-semibold text-[var(--color-text-primary)]">{title}</span>
        {tip && <span onClick={(e) => e.stopPropagation()}><HelpTip>{tip}</HelpTip></span>}
        {onMore && <span className="ml-auto flex items-center text-[11px] text-[var(--color-text-muted)]">{tr('详情')}<ChevronRight className="h-3.5 w-3.5" /></span>}
      </div>
      <div className="px-3.5 pb-3 pt-1">{children}</div>
    </section>
  )
}

export function Stat({ label, value, hint, muted, onClick }: { label: string; value: string; hint?: string; muted?: boolean; onClick?: () => void }) {
  return (
    <button onClick={onClick} title={hint} className="min-w-0 rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-bg-base)] px-3 py-2.5 text-left transition-colors hover:border-[var(--color-border-default)]">
      <div className="text-[11px] text-[var(--color-text-muted)]">{label}</div>
      <div className={cn('mt-0.5 truncate tabular-nums', muted ? 'text-[13px] leading-[22px] text-[var(--color-text-muted)]' : 'text-[18px] font-medium leading-[22px] text-[var(--color-text-primary)]')}>{value}</div>
      <div className="h-4 truncate text-[10.5px] text-[var(--color-text-muted)]">{hint}</div>
    </button>
  )
}
