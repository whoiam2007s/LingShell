import { useEffect, useRef, useState } from 'react'
import { Folder, FolderOpen, RefreshCw, ChevronUp } from 'lucide-react'
import { tr } from '@lingshell/shared'
import { client } from '../../client/index.js'

/**
 * 底栏的工作区选择（`+` 之后、Agent 之前）：显示当前文件夹名，点开向上弹出
 * 「当前工作区 / 切换工作区 / 打开工作区」。原来标题栏那个目录 tag 已去掉。
 */
export function WorkDirPicker({ workDir, disabled, onPick }: {
  workDir?: string
  disabled?: boolean
  onPick: () => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const name = workDir ? (workDir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || workDir) : ''
  const display = name || tr('工作区')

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

  const ROW = 'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12.5px] transition-colors hover:bg-[var(--color-bg-hover)] disabled:pointer-events-none disabled:opacity-40'
  return (
    <div ref={ref} className="relative shrink-0">
      <button disabled={disabled} onClick={() => setOpen((o) => !o)} title={workDir ? tr('工作区：{path}', { path: workDir }) : tr('选择工作区')} data-workdir-picker
        className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[11.5px] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-bg-hover)] disabled:opacity-40">
        <Folder className={`h-3 w-3 ${workDir ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'}`} />
        <span className="max-w-[110px] truncate">{display}</span>
        <ChevronUp className={`h-3 w-3 text-[var(--color-text-muted)] transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div data-workdir-menu className="absolute bottom-full left-0 z-40 mb-1 w-[300px] rounded-lg border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] p-1.5 shadow-2xl">
          <div className="px-2.5 py-1.5">
            <div className="text-[10.5px] text-[var(--color-text-muted)]">{tr('当前工作区')}</div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-[var(--color-text-primary)]">
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]" />
              <span className="min-w-0 flex-1 truncate">{name || tr('默认工作区（未绑定）')}</span>
            </div>
            {workDir && <div className="mt-0.5 break-all font-mono text-[10.5px] text-[var(--color-text-muted)]">{workDir}</div>}
          </div>
          <div className="my-0.5 border-t border-[var(--color-border-subtle)]" />
          <button onClick={() => { setOpen(false); onPick() }} className={ROW} title={tr('重新选择一个文件夹作为本会话的工作区')}>
            <RefreshCw className="h-4 w-4 shrink-0 text-[var(--color-text-muted)]" />
            <span className="text-[var(--color-text-primary)]">{tr('切换工作区…')}</span>
          </button>
          <button onClick={() => { setOpen(false); if (workDir) void client.fs.openLocal(workDir).catch(() => {}) }} disabled={!workDir} className={ROW}
            title={workDir ? tr('在资源管理器中打开 {path}', { path: workDir }) : tr('还没有绑定工作区')}>
            <FolderOpen className="h-4 w-4 shrink-0 text-[var(--color-text-muted)]" />
            <span className="text-[var(--color-text-primary)]">{tr('打开工作区')}</span>
          </button>
        </div>
      )}
    </div>
  )
}
