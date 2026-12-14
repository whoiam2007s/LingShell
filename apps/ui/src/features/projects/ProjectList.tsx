// 左栏「项目」列表：项目分组（可折叠）→ 其下会话；末尾「未归类」放没有项目 / 项目已删的会话。
// 项目只是管理单元：会话各自的工作目录独立，这里只负责归组与入口。
import { useState } from 'react'
import { ArrowRightLeft, ChevronDown, ChevronRight, Folder, MoreHorizontal, Plus } from 'lucide-react'
import { tr, type ProjectView, type SessionMeta } from '@lingshell/shared'

const ROW = 'group flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-[12px] outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent)]'

export function ProjectList({ projects, sessions, activeId, activeProjectId, onSelect, onSelectProject, onNewSession, onNewProject, onEdit, onDelete, onMoveSession }: {
  projects: ProjectView[]
  sessions: SessionMeta[]
  activeId: string
  activeProjectId: string
  onSelect: (id: string) => void
  onSelectProject: (id: string) => void
  onNewSession: (projectId: string) => void
  onNewProject: () => void
  onEdit: (p: ProjectView) => void
  onDelete: (p: ProjectView) => void
  onMoveSession: (sessionId: string, projectId: string | null) => void
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [menu, setMenu] = useState('')
  const [moveFor, setMoveFor] = useState('')
  const known = new Set(projects.map((p) => p.id))
  // 项目已删 / projectId 指向不存在的项目 → 落到「未归类」，不报错
  const ungrouped = sessions.filter((s) => !s.projectId || !known.has(s.projectId))
  const live = projects.filter((p) => !p.archived)
  const archived = projects.filter((p) => p.archived)
  const toggle = (id: string) => setCollapsed((m) => ({ ...m, [id]: !m[id] }))
  const sessionRow = (s: SessionMeta) => (
    <div key={s.id} className="relative">
      <button onClick={() => onSelect(s.id)} title={tr(s.title)}
        className={`${ROW} pl-7 pr-7 ${s.id === activeId ? 'bg-[var(--color-bg-raised)] text-[var(--color-text-primary)]' : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'}`}>
        <span className="min-w-0 flex-1 truncate">{tr(s.title)}</span>
        {s.id === activeId && <span className="shrink-0 text-[10px] text-[var(--color-text-muted)]">{tr('当前')}</span>}
      </button>
      {/* 移到别的项目：只改归属，不动这个会话的工作目录 */}
      <button onClick={() => setMoveFor((m) => (m === s.id ? '' : s.id))} title={tr('移到项目…')}
        className="absolute right-1 top-1.5 hidden h-5 w-5 items-center justify-center rounded text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-accent)] group-hover:flex">
        <ArrowRightLeft className="h-3 w-3" />
      </button>
      {moveFor === s.id && (
        <div className="ml-7 mb-1 rounded-md border border-[var(--color-border-default)] bg-[var(--color-bg-raised)] p-1">
          {projects.filter((p) => !p.archived && p.id !== s.projectId).map((p) => (
            <button key={p.id} onClick={() => { setMoveFor(''); onMoveSession(s.id, p.id) }}
              className="block w-full truncate rounded px-1.5 py-1 text-left text-[11.5px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">
              {p.name}
            </button>
          ))}
          {s.projectId && (
            <button onClick={() => { setMoveFor(''); onMoveSession(s.id, null) }}
              className="block w-full rounded px-1.5 py-1 text-left text-[11.5px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]">
              {tr('移出项目')}
            </button>
          )}
          {!projects.length && <div className="px-1.5 py-1 text-[11px] text-[var(--color-text-muted)]">{tr('还没有别的项目')}</div>}
        </div>
      )}
    </div>
  )
  const projectRow = (p: ProjectView) => {
    const open = !collapsed[p.id]
    const list = sessions.filter((s) => s.projectId === p.id)
    return (
      <div key={p.id}>
        <div className={`${ROW} ${p.id === activeProjectId ? 'text-[var(--color-text-primary)]' : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'}`}>
          <button onClick={() => toggle(p.id)} title={open ? tr('收起') : tr('展开')} className="shrink-0 text-[var(--color-text-muted)]">
            {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </button>
          <button onClick={() => onSelectProject(p.id)} title={p.rootDir} className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
            <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]" />
            <span className="min-w-0 flex-1 truncate">{p.name}</span>
            <span className="shrink-0 text-[10px] text-[var(--color-text-muted)]">{p.sessionCount || list.length}</span>
          </button>
          <button onClick={() => onNewSession(p.id)} title={tr('在这个项目里新建会话（默认用主目录）')}
            className="hidden h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-accent)] group-hover:flex">
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button onClick={() => setMenu((m) => (m === p.id ? '' : p.id))} title={tr('项目操作')}
            className="hidden h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] group-hover:flex">
            <MoreHorizontal className="h-3.5 w-3.5" />
          </button>
        </div>
        {menu === p.id && (
          <div className="ml-6 flex gap-1 pb-1 pl-1">
            <button onClick={() => { setMenu(''); onEdit(p) }} className="rounded px-1.5 py-0.5 text-[11px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">{tr('编辑')}</button>
            <button onClick={() => { setMenu(''); onDelete(p) }} className="rounded px-1.5 py-0.5 text-[11px] text-[var(--color-danger)] hover:bg-[var(--color-bg-hover)]">{tr('删除')}</button>
          </div>
        )}
        {open && list.map(sessionRow)}
        {open && !list.length && <div className="pl-7 pb-1 text-[11px] text-[var(--color-text-muted)]">{tr('还没有会话')}</div>}
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--color-border-subtle)] px-3">
        <span className="flex-1 text-[12.5px] font-semibold text-[var(--color-text-primary)]">{tr('项目')}</span>
        <button onClick={onNewProject} title={tr('新建项目')}
          className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[11.5px] text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]">
          <Plus className="h-3.5 w-3.5" />{tr('新建')}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {live.map(projectRow)}
        {archived.length > 0 && (
          <>
            <div className="mt-2 px-2 text-[10.5px] text-[var(--color-text-muted)]">{tr('已归档')}</div>
            {archived.map(projectRow)}
          </>
        )}
        {ungrouped.length > 0 && (
          <>
            <div className="mt-2 px-2 text-[10.5px] text-[var(--color-text-muted)]">{tr('未归类')}</div>
            {ungrouped.map(sessionRow)}
          </>
        )}
        {!projects.length && !sessions.length && (
          <div className="px-2 py-6 text-center text-[11px] text-[var(--color-text-muted)]">
            {tr('把常用的文件夹建成项目，项目里的会话会共享记忆')}
          </div>
        )}
      </div>
    </div>
  )
}
