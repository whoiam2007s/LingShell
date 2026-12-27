// 外部会话时间线：用户消息 / 助手回复 / 思考 / 工具调用与输出 / 系统与摘要
import { Bot, Brain, FileText, Info, TerminalSquare, User, Wrench } from 'lucide-react'
import { tr, type ExternalTimelineItem } from '@lingshell/shared'

const MAX_PREVIEW = 12_000

function clip(s: string): string {
  return s.length > MAX_PREVIEW ? `${s.slice(0, MAX_PREVIEW)}\n…` : s
}

function fmtInput(input: unknown): string {
  if (input === undefined || input === null) return ''
  if (typeof input === 'string') return clip(input)
  try { return clip(JSON.stringify(input, null, 2)) } catch { return clip(String(input)) }
}

export function ExternalTimeline({ items }: { items: ExternalTimelineItem[] }) {
  return (
    <div data-external-timeline className="space-y-2">
      {items.map((it) => <TimelineRow key={it.id} item={it} />)}
    </div>
  )
}

function TimelineRow({ item }: { item: ExternalTimelineItem }) {
  if (item.kind === 'user') {
    return (
      <div className="flex justify-end">
        <div data-timeline-kind="user" className="max-w-[88%] rounded-lg border border-[color:color-mix(in_srgb,var(--color-accent)_35%,transparent)] bg-[color:color-mix(in_srgb,var(--color-accent)_10%,transparent)] px-3 py-2">
          <div className="mb-1 flex items-center gap-1.5 text-[10.5px] text-[var(--color-text-muted)]"><User className="h-3 w-3" />{tr('你')}</div>
          <div className="whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-[var(--color-text-primary)]">{item.text || ''}</div>
        </div>
      </div>
    )
  }
  if (item.kind === 'assistant') {
    return (
      <div data-timeline-kind="assistant" className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-bg-base)] px-3 py-2">
        <div className="mb-1 flex items-center gap-1.5 text-[10.5px] text-[var(--color-text-muted)]"><Bot className="h-3 w-3" />{tr('助手')}</div>
        <div className="whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-[var(--color-text-primary)]">{item.text || ''}</div>
      </div>
    )
  }
  if (item.kind === 'thinking') {
    return (
      <div data-timeline-kind="thinking" className="rounded-md border border-dashed border-[var(--color-border-subtle)] px-3 py-2 text-[11.5px] leading-relaxed text-[var(--color-text-muted)]">
        <div className="mb-1 flex items-center gap-1.5"><Brain className="h-3 w-3" />{tr('思考过程')}</div>
        <div className="whitespace-pre-wrap break-words">{item.text || ''}</div>
      </div>
    )
  }
  if (item.kind === 'tool_call') {
    const body = fmtInput(item.input)
    return (
      <div data-timeline-kind="tool_call" className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-bg-panel)] px-3 py-2">
        <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--color-text-secondary)]">
          <Wrench className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]" />
          <span className="font-medium text-[var(--color-text-primary)]">{item.name || tr('工具调用')}</span>
        </div>
        {body && <pre className="mt-1.5 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-md bg-[var(--color-bg-base)] p-2 font-mono text-[11px] leading-relaxed text-[var(--color-text-secondary)]">{body}</pre>}
      </div>
    )
  }
  if (item.kind === 'tool_result') {
    return (
      <div data-timeline-kind="tool_result" className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-bg-panel)] px-3 py-2">
        <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--color-text-secondary)]">
          <TerminalSquare className="h-3.5 w-3.5 shrink-0 text-[var(--color-text-muted)]" />
          <span className="font-medium text-[var(--color-text-primary)]">{item.name ? tr('{name} 输出', { name: item.name }) : tr('工具输出')}</span>
        </div>
        {item.output && <pre className="mt-1.5 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md bg-[var(--color-bg-base)] p-2 font-mono text-[11px] leading-relaxed text-[var(--color-text-secondary)]">{clip(item.output)}</pre>}
      </div>
    )
  }
  const Icon = item.kind === 'summary' ? FileText : Info
  return (
    <div data-timeline-kind={item.kind} className="flex items-start gap-1.5 rounded-md bg-[var(--color-bg-panel)] px-2.5 py-1.5 text-[11.5px] leading-relaxed text-[var(--color-text-muted)]">
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">{item.text || item.name || ''}</div>
    </div>
  )
}
