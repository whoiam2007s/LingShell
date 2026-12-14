// 项目概览：主目录 + 关联目录（仅登记展示）、会话列表、最近进展。
// 目录只是项目档案，改变不了任何会话的读写范围。
import { useEffect, useState } from 'react'
import { Folder, FolderTree, Plus, X } from 'lucide-react'
import { tr, type ProjectActivity, type ProjectView as Project, type SessionMeta } from '@lingshell/shared'
import { client } from '../../client/index.js'

const fmt = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }

export function ProjectOverview({ project, sessions, onClose, onSelectSession, onNewSession }: {
  project: Project
  sessions: SessionMeta[]
  onClose: () => void
  onSelectSession: (id: string) => void
  onNewSession: (projectId: string) => void
}) {
  const [activity, setActivity] = useState<ProjectActivity[]>([])
  useEffect(() => {
    client.project.activity(project.id, 20).then(setActivity).catch(() => setActivity([]))
  }, [project.id])
  const mine = sessions.filter((s) => s.projectId === project.id)
  const open = (p: string) => { void client.fs.openLocal(p).catch(() => {}) }
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="flex h-[min(680px,86vh)] w-[min(760px,92vw)] flex-col overflow-hidden rounded-lg border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] shadow-xl">
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--color-border-subtle)] px-4">
          <Folder className="h-4 w-4 text-[var(--color-accent)]" />
          <span className="text-[13px] font-semibold text-[var(--color-text-primary)]">{project.name}</span>
          <span className="truncate font-mono text-[11px] text-[var(--color-text-muted)]">{project.rootDir}</span>
          <button onClick={() => onNewSession(project.id)} title={tr('新建会话（默认用主目录）')}
            className="ml-auto flex h-6 items-center gap-1 rounded-md px-1.5 text-[11.5px] text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]">
            <Plus className="h-3.5 w-3.5" />{tr('新建会话')}
          </button>
          <button onClick={onClose} title={tr('关闭')} className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mb-3">
            <div className="mb-1 text-[11.5px] text-[var(--color-text-secondary)]">{tr('目录（仅登记展示，不影响会话的工作目录）')}</div>
            <div className="flex items-center gap-1.5 text-[11.5px]">
              <span className="rounded bg-[var(--color-bg-raised)] px-1 text-[10px] text-[var(--color-text-muted)]">{tr('默认')}</span>
              <span className="min-w-0 flex-1 truncate font-mono" title={project.rootDir}>{project.rootDir}</span>
              <button onClick={() => open(project.rootDir)} title={tr('打开目录')} className="text-[var(--color-text-muted)] hover:text-[var(--color-accent)]"><FolderTree className="h-3.5 w-3.5" /></button>
            </div>
            {(project.extraDirs ?? []).map((d) => (
              <div key={d} className="mt-1 flex items-center gap-1.5 text-[11.5px]">
                <span className="rounded px-1 text-[10px] text-[var(--color-text-muted)]">{tr('关联')}</span>
                <span className="min-w-0 flex-1 truncate font-mono" title={d}>{d}</span>
                <button onClick={() => open(d)} title={tr('打开目录')} className="text-[var(--color-text-muted)] hover:text-[var(--color-accent)]"><FolderTree className="h-3.5 w-3.5" /></button>
              </div>
            ))}
          </div>
          <div className="mb-3">
            <div className="mb-1 text-[11.5px] text-[var(--color-text-secondary)]">{tr('会话（{n}）', { n: mine.length })}</div>
            {mine.length === 0 && <div className="text-[11.5px] text-[var(--color-text-muted)]">{tr('还没有会话')}</div>}
            {mine.map((s) => (
              <button key={s.id} onClick={() => onSelectSession(s.id)}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[12px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">
                <span className="min-w-0 flex-1 truncate">{tr(s.title)}</span>
                <span className="shrink-0 font-mono text-[10.5px] text-[var(--color-text-muted)]">{s.workDir ?? ''}</span>
              </button>
            ))}
          </div>
          <div>
            <div className="mb-1 text-[11.5px] text-[var(--color-text-secondary)]">{tr('最近进展（同项目会话共享）')}</div>
            {activity.length === 0 && <div className="text-[11.5px] text-[var(--color-text-muted)]">{tr('还没有记录')}</div>}
            {activity.map((a, i) => (
              <div key={`${a.at}:${i}`} className="flex items-center gap-2 py-0.5 text-[11.5px] text-[var(--color-text-muted)]">
                <span className="shrink-0 tabular-nums">{fmt(a.at)}</span>
                <span className="shrink-0 truncate max-w-[140px]" title={a.sessionTitle ?? a.sessionId}>{a.sessionTitle ?? tr('其他会话')}</span>
                <span className={a.ok ? '' : 'text-[var(--color-danger)]'}>{a.kind === 'write' ? tr('改了') : tr('执行了')}</span>
                <span className="min-w-0 flex-1 truncate font-mono" title={a.target}>{a.target}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
