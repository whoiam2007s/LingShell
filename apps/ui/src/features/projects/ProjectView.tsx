// 项目概览：主目录 + 关联目录（仅登记展示）、会话列表、最近进展。
// 目录只是项目档案，改变不了任何会话的读写范围。
import { useEffect, useState } from 'react'
import { Folder, FolderTree, Plus, X } from 'lucide-react'
import { tr, type ProjectProgress, type ProjectView as Project, type SessionMeta } from '@lingshell/shared'
import { client } from '../../client/index.js'

const fmt = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
const fmtFull = (iso: string) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function ProjectOverview({ project, sessions, onClose, onSelectSession, onNewSession }: {
  project: Project
  sessions: SessionMeta[]
  onClose: () => void
  onSelectSession: (id: string) => void
  onNewSession: (projectId: string) => void
}) {
  const [progress, setProgress] = useState<ProjectProgress[]>([])
  const [active, setActive] = useState<number | null>(null)
  useEffect(() => {
    let alive = true
    setProgress([])
    setActive(null)
    client.project.progress(project.id, 20).then((list) => { if (alive) setProgress(list) }).catch(() => { if (alive) setProgress([]) })
    return () => { alive = false }
  }, [project.id])
  const mine = sessions.filter((s) => s.projectId === project.id && !s.archived)
  const titleOf = (a: ProjectProgress) => {
    const cur = sessions.find((s) => s.id === a.sessionId)?.title
    return cur || a.sessionTitle || tr('其他会话')
  }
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
            {progress.length === 0 && <div className="text-[11.5px] text-[var(--color-text-muted)]">{tr('还没有记录')}</div>}
            {progress.map((a, i) => {
              const expanded = active === i
              return (
                <div key={`${a.at}:${a.sessionId}:${i}`}>
                  <button type="button" onClick={() => setActive(expanded ? null : i)}
                    aria-expanded={expanded} aria-label={tr('详情')}
                    className={`flex w-full items-start gap-2 rounded px-1.5 py-1 text-left text-[11.5px] text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-bg-hover)] ${expanded ? 'bg-[var(--color-bg-raised)]' : ''}`}>
                    <span className="shrink-0 tabular-nums">{fmt(a.at)}</span>
                    <span className="shrink-0 truncate max-w-[140px]">{tr(titleOf(a))}</span>
                    {a.branch && <span className="shrink-0 rounded bg-[var(--color-bg-raised)] px-1 font-mono text-[10px]">{a.branch}</span>}
                    <span className="min-w-0 flex-1 truncate">{a.summary}</span>
                  </button>
                  {/* 展开抽屉：只为当前展开的这条渲染，切换/收起即卸载（不用 display:none 全量挂在 DOM 里） */}
                  {expanded && (
                    <div data-progress-drawer className="mb-1.5 ml-1.5 mt-0.5 rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-bg-base)] px-3 py-2">
                      <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px] text-[var(--color-text-muted)]">
                        <span className="tabular-nums">{fmtFull(a.at)}</span>
                        <span className="min-w-0 truncate">{tr(titleOf(a))}</span>
                        {a.branch && <span className="shrink-0 rounded bg-[var(--color-bg-raised)] px-1 font-mono text-[10px]">{a.branch}</span>}
                        <span className="ml-auto shrink-0 font-mono text-[10px]">{tr('详情文件')}: {a.file}</span>
                      </div>
                      {a.prompt && (
                        <section className="mb-2">
                          <div className="mb-0.5 text-[10.5px] text-[var(--color-text-muted)]">{tr('用户问题')}</div>
                          <div className="whitespace-pre-wrap break-words rounded bg-[var(--color-bg-raised)] px-2 py-1.5 text-[11.5px] leading-relaxed text-[var(--color-text-primary)]">{a.prompt}</div>
                        </section>
                      )}
                      <section>
                        <div className="mb-0.5 text-[10.5px] text-[var(--color-text-muted)]">{tr('助手答复')}</div>
                        <div className="whitespace-pre-wrap break-words text-[11.5px] leading-relaxed text-[var(--color-text-primary)]">{a.summary}</div>
                      </section>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
