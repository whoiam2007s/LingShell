// 空会话欢迎区：图标 + 欢迎语 + 能力提示卡片（点击填入输入框引导上手）。
// 面向「开发 + 运维」：两边各放两条，别让示例全是运维。
import { Bug, FlaskConical, Server, Sparkles, Terminal } from 'lucide-react'
import { tk, tr } from '@lingshell/shared'

const SUGGESTIONS = [
  { icon: Terminal, title: tk('执行终端命令'), prompt: tk('在本地终端执行 `git status`，告诉我当前仓库状态') },
  { icon: FlaskConical, title: tk('补写测试'), prompt: tk('帮我给最近改动的模块补一组单元测试，覆盖边界情况') },
  { icon: Bug, title: tk('排查问题'), prompt: tk('帮我看看这个项目最近的报错日志，定位是什么原因') },
  { icon: Server, title: tk('操作远程主机'), prompt: tk('连上我的 SSH 主机，检查磁盘使用情况和运行中的服务') },
]

export function EmptyState({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center px-6">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[color:color-mix(in_srgb,var(--color-accent)_25%,transparent)] to-[color:color-mix(in_srgb,var(--color-accent)_5%,transparent)] ring-1 ring-[color:color-mix(in_srgb,var(--color-accent)_20%,transparent)]">
        <Sparkles className="h-7 w-7 text-[var(--color-accent)]" />
      </div>
      <div className="mt-4 text-[15px] font-semibold text-[var(--color-text-primary)]">{tr('开始和 AI 对话')}</div>
      <div className="mt-1.5 max-w-[280px] text-center text-[12px] leading-relaxed text-[var(--color-text-muted)]">
        {tr('它能调用工具、规划任务、操作本地和 SSH 终端。试试下面的例子，或直接输入你的问题。')}
      </div>
      <div className="mt-6 grid w-full max-w-[520px] grid-cols-2 gap-2.5">
        {SUGGESTIONS.map((s) => (
          <button key={s.title} onClick={() => onPick(tr(s.prompt))}
            className="group flex flex-col gap-1.5 rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-bg-base)] px-3.5 py-3 text-left transition-colors hover:border-[color:color-mix(in_srgb,var(--color-accent)_50%,transparent)] hover:bg-[var(--color-bg-hover)]">
            <div className="flex items-center gap-2">
              <s.icon className="h-4 w-4 shrink-0 text-[var(--color-accent)]" />
              <span className="text-[12.5px] font-medium text-[var(--color-text-primary)]">{tr(s.title)}</span>
            </div>
            <span className="line-clamp-2 text-[11px] leading-snug text-[var(--color-text-muted)]">{tr(s.prompt).replace(/`/g, '')}</span>
          </button>
        ))}
      </div>
    </div>
  )
}
