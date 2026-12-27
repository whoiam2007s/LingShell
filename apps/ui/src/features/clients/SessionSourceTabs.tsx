// 项目面板顶部的会话来源页签：默认「灵壳」，其余是各外部客户端（Claude Code / Codex 等）
import { Settings2 } from 'lucide-react'
import { tr, type ExternalPlatformInfo } from '@lingshell/shared'

export const NATIVE_SOURCE = 'native'

export function SessionSourceTabs({ platforms, source, onChange, onOpenSettings }: {
  platforms: ExternalPlatformInfo[]
  source: string
  onChange: (source: string) => void
  onOpenSettings: () => void
}) {
  const tabs: { id: string; label: string; warn?: string }[] = [
    { id: NATIVE_SOURCE, label: tr('灵壳') },
    ...platforms.map((p) => ({
      id: p.id,
      label: p.label,
      ...(!p.cli.found ? { warn: p.cli.error || tr('未检测到 CLI') } : {}),
    })),
  ]
  // 持久化过某个已下线平台：仍然给一个页签，避免当前页签凭空消失
  if (source !== NATIVE_SOURCE && !tabs.some((t) => t.id === source)) {
    tabs.push({ id: source, label: source })
  }
  return (
    <div data-source-tabs className="flex h-10 shrink-0 items-center gap-1 border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-panel)] px-2">
      <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
        {tabs.map((t) => {
          const on = t.id === source
          return (
            <button key={t.id} data-source-tab={t.id} onClick={() => onChange(t.id)} title={t.warn ?? t.label}
              className={`flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[12px] transition-colors ${on
                ? 'bg-[var(--color-bg-raised)] font-medium text-[var(--color-text-primary)]'
                : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'}`}>
              <span className="max-w-[110px] truncate">{t.label}</span>
              {t.warn && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-warn)]" aria-label={t.warn} />}
            </button>
          )
        })}
      </div>
      <button onClick={onOpenSettings} title={tr('外部客户端设置')} data-source-settings
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-accent)]">
        <Settings2 className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}
