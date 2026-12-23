// 左栏「项目」列表：项目分组（可折叠）→ 其下会话；末尾「未归类」放没有项目 / 项目已删的会话。
// 项目只是管理单元：会话各自的工作目录独立，这里只负责归组与入口。
// 会话管理（按项目名称 / 对话名称搜索、改名、删除、状态点、时间）都在这里，不再有单独的历史会话抽屉。
// 拖拽：拖会话到另一条会话上调整顺序；拖到项目 / 未归类标题上改归属（只改归属，不动工作目录）。
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Archive, Check, ChevronDown, ChevronLeft, ChevronRight, Download, FileText, Folder, FolderInput, FolderOpen, ListChecks, MoreHorizontal, Pencil, Pin, Plus, Search, Trash2, Workflow, X } from 'lucide-react'
import { searchTokens, sessionTime, tr, type ProjectPatch, type ProjectView, type SessionMeta } from '@lingshell/shared'
import { useNow } from '../../lib/useNow.js'
import { Highlight } from '../help/index.js'
import { requestSessionAction } from '../../lib/chatBus.js'
import { useRunStates } from '../../lib/sessionStates.js'
import { RunStateDot } from '../sessions/index.js'

const ROW = 'group flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-[12px] outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent)]'
const DROP_RING = 'ring-1 ring-[var(--color-accent)] bg-[color:color-mix(in_srgb,var(--color-accent)_8%,transparent)]'
/** 折叠状态落盘：项目 id → 是否收起；「已归档」「未归类」「已归档会话」用特殊键，且默认收起 */
const COLLAPSED_KEY = 'projects.collapsed'
const ARCHIVED_GROUP = '@archived'
const UNGROUPED_GROUP = '@ungrouped'
const ARCHIVED_SESSIONS_GROUP = '@archived-sessions'
const loadCollapsed = (): Record<string, boolean> => {
  let saved: Record<string, boolean> = {}
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(COLLAPSED_KEY)
    const j = raw ? (JSON.parse(raw) as unknown) : null
    if (j && typeof j === 'object' && !Array.isArray(j)) saved = j as Record<string, boolean>
  } catch { /* 坏值当作没有 */ }
  // 三个分组默认收起；用户点开 / 收起过之后以保存的为准
  return { [ARCHIVED_GROUP]: true, [UNGROUPED_GROUP]: true, [ARCHIVED_SESSIONS_GROUP]: true, ...saved }
}

export function ProjectList({ projects, sessions, activeId, activeProjectId, initialQuery, onSelect, onSelectProject, onNewSession, onNewUngrouped, onNewProject, onEdit, onUpdate, onDelete, onMoveSession, onDropSession, onRename, onArchiveSessions, onDeleteSessions }: {
  projects: ProjectView[]
  sessions: SessionMeta[]
  activeId: string
  activeProjectId: string
  initialQuery?: string   // 命令面板「搜索项目和对话」带进来的词
  onSelect: (id: string) => void
  onSelectProject: (id: string) => void
  onNewSession: (projectId: string) => void
  onNewUngrouped: () => void
  onNewProject: () => void
  onEdit: (p: ProjectView) => void
  onUpdate: (p: ProjectView, patch: ProjectPatch) => void
  onDelete: (p: ProjectView) => void
  onMoveSession: (sessionId: string, projectId: string | null) => void
  onDropSession: (sessionId: string, targetProjectId: string | null, orderedIds: string[]) => void
  onRename: (id: string, title: string) => void
  // 归档 / 取消归档（支持批量）：只打标记，不动对话数据、项目进展与项目记忆
  onArchiveSessions: (ids: string[], archived: boolean) => void
  // 删除（单删 / 批量共用）：调用方弹二次确认
  onDeleteSessions: (items: { id: string; title: string }[]) => void
}) {
  const now = useNow(60_000)   // 相对时间每分钟刷新
  const runState = useRunStates()
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(loadCollapsed)
  useEffect(() => {
    try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsed)) } catch { /* 写不了不影响使用 */ }
  }, [collapsed])
  const [menu, setMenu] = useState<{ p: ProjectView; left: number; top: number } | null>(null)
  const [sessMenu, setSessMenu] = useState<{ s: SessionMeta; mode: 'main' | 'move'; left: number; top: number } | null>(null)
  const [editing, setEditing] = useState('')
  const [draft, setDraft] = useState('')
  const commit = (s: SessionMeta) => { onRename(s.id, draft.trim() || s.title); setEditing('') }
  // 批量管理：进入选择模式后点行勾选，底部操作条统一归档 / 取消归档 / 删除
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const toggleSelect = (id: string) => setSelected((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })
  const exitSelecting = () => { setSelecting(false); setSelected(new Set()) }
  // 会话被外部删掉 / 刷新后，把已不在列表里的勾选清掉
  useEffect(() => {
    setSelected((prev) => {
      if (!prev.size) return prev
      const alive = new Set(sessions.map((s) => s.id))
      const next = new Set([...prev].filter((id) => alive.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [sessions])
  // 拖拽：dragRef 供 dragover/drop 同步读取，dragId 只用于渲染态（半透明 / 显示可拖入的「未归类」）
  const dragRef = useRef('')
  const [dragId, setDragId] = useState('')
  const [dropTarget, setDropTarget] = useState<{ type: 'project'; id: string } | { type: 'ungrouped' } | null>(null)
  const [lineTop, setLineTop] = useState<number | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const prevRects = useRef(new Map<string, DOMRect>())
  const endDrag = () => { dragRef.current = ''; setDragId(''); setDropTarget(null); setLineTop(null) }

  // 搜索：只按项目名称 / 对话（会话）名称做本地过滤（不搜对话内容、执行过的命令）
  const [query, setQuery] = useState(initialQuery ?? '')
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => { if (initialQuery !== undefined) { setQuery(initialQuery); inputRef.current?.focus() } }, [initialQuery])
  // 浮层菜单：点外面 / Esc 关闭
  useEffect(() => {
    if (!menu) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null) }
    const onDoc = (e: MouseEvent) => {
      const t = e.target as HTMLElement
      if (!t.closest?.('[data-project-menu-pop]') && !t.closest?.(`[data-project-menu="${menu.p.id}"]`)) setMenu(null)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDoc)
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDoc) }
  }, [menu])
  useEffect(() => {
    if (!sessMenu) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSessMenu(null) }
    const onDoc = (e: MouseEvent) => {
      const t = e.target as HTMLElement
      if (!t.closest?.('[data-session-menu-pop]') && !t.closest?.(`[data-session-menu="${sessMenu.s.id}"]`)) setSessMenu(null)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDoc)
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDoc) }
  }, [sessMenu])

  // 排序 / 跨项目移动后做 FLIP：按会话行前后位置做位移过渡，让「交换上去」有整体运动过程而不是瞬间跳
  useLayoutEffect(() => {
    const root = listRef.current
    if (!root) return
    const els = new Map<string, HTMLElement>()
    root.querySelectorAll<HTMLElement>('[data-session-row]').forEach((el) => {
      const id = el.dataset.sessionRow
      if (id) els.set(id, el)
    })
    for (const el of els.values()) { el.style.transition = 'none'; el.style.transform = '' }
    const next = new Map<string, DOMRect>()
    for (const [id, el] of els) next.set(id, el.getBoundingClientRect())
    const prev = prevRects.current
    const moves: { el: HTMLElement; dy: number }[] = []
    for (const [id, rect] of next) {
      const old = prev.get(id)
      if (!old) continue
      const dy = old.top - rect.top
      if (Math.abs(dy) >= 1) moves.push({ el: els.get(id)!, dy })
    }
    if (moves.length) {
      for (const m of moves) m.el.style.transform = `translateY(${m.dy}px)`
      void root.offsetHeight   // 提交起始位置后再过渡回 0
      for (const m of moves) {
        m.el.style.transition = 'transform 200ms cubic-bezier(0.2, 0.7, 0.2, 1)'
        m.el.style.transform = ''
      }
    }
    prevRects.current = next
  }, [sessions])

  const q = query.trim().toLowerCase()
  const tokens = searchTokens(q)

  const known = new Set(projects.map((p) => p.id))
  // 已归档会话单独收进「已归档会话」分组，不混在项目和未归类里
  const activeSessions = sessions.filter((s) => !s.archived)
  const archivedSessions = sessions.filter((s) => s.archived)
  // 项目已删 / projectId 指向不存在的项目 → 落到「未归类」，不报错
  const ungrouped = activeSessions.filter((s) => !s.projectId || !known.has(s.projectId))
  const live = projects.filter((p) => !p.archived)
  const archived = projects.filter((p) => p.archived)
  // 搜索结果：只看项目名称 / 对话名称（已归档会话和项目也搜得到）
  const hitSessions = q ? sessions.filter((s) => s.title.toLowerCase().includes(q) || tr(s.title).toLowerCase().includes(q)) : []
  const hitProjects = q ? [...live, ...archived].filter((p) => p.name.toLowerCase().includes(q) || tr(p.name).toLowerCase().includes(q)) : []
  const toggle = (id: string) => setCollapsed((m) => ({ ...m, [id]: !m[id] }))
  const archivedOpen = !collapsed[ARCHIVED_GROUP]
  const ungroupedOpen = !collapsed[UNGROUPED_GROUP]
  const archivedSessionsOpen = !collapsed[ARCHIVED_SESSIONS_GROUP]
  const groupOf = (s: SessionMeta): string | null => (s.projectId && known.has(s.projectId) ? s.projectId : null)
  const groupSessions = (pid: string | null) => (pid ? activeSessions.filter((s) => s.projectId === pid) : ungrouped)

  const openMenu = (e: React.MouseEvent, p: ProjectView) => {
    e.stopPropagation()
    if (menu?.p.id === p.id) { setMenu(null); return }
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const W = 168, H = 236
    setMenu({ p, left: Math.max(8, Math.min(r.right - W, window.innerWidth - W - 8)), top: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - H - 8)) })
  }
  const updateMenu = (patch: ProjectPatch) => { const p = menu?.p; setMenu(null); if (p) onUpdate(p, patch) }
  const openSessionMenu = (e: React.MouseEvent, s: SessionMeta) => {
    e.stopPropagation()
    if (sessMenu?.s.id === s.id) { setSessMenu(null); return }
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const W = 200, H = 290
    setSessMenu({ s, mode: 'main', left: Math.max(8, Math.min(r.right - W, window.innerWidth - W - 8)), top: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - H - 8)) })
  }
  // 拖进来的会话是否属于别的组（同一组内拖动只做排序，不触发「拖到项目」）
  const canDropTo = (pid: string | null) => {
    const id = dragRef.current
    if (!id) return false
    const src = sessions.find((s) => s.id === id)
    return !!src && groupOf(src) !== pid
  }
  // 光晕线的位置：按目标行在滚动容器里的实际坐标算（含滚动偏移），避免 offsetParent 差异算偏看不到
  const moveLineTo = (el: HTMLElement, bottom: boolean) => {
    const root = listRef.current
    if (!root) return
    const er = el.getBoundingClientRect()
    const rr = root.getBoundingClientRect()
    const top = er.top - rr.top + root.scrollTop + (bottom ? er.height : 0)
    setLineTop((cur) => (cur !== null && Math.abs(cur - top) < 0.5 ? cur : top))
  }

  // 拖到某条会话上：插入到它的前面 / 后面（同一组就是调顺序，跨组则同时改归属；已归档项目不接收别的会话）
  const dropOnSession = (e: React.DragEvent, target: SessionMeta) => {
    e.preventDefault(); e.stopPropagation()
    const id = dragRef.current
    if (!id || id === target.id) { endDrag(); return }
    const src = sessions.find((s) => s.id === id)
    if (!src) { endDrag(); return }
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const after = e.clientY >= r.top + r.height / 2
    const pid = groupOf(target)
    if (pid && archived.some((p) => p.id === pid) && groupOf(src) !== pid) { endDrag(); return }
    const list = groupSessions(pid).filter((s) => s.id !== id)
    const idx = list.findIndex((s) => s.id === target.id)
    const at = Math.max(0, idx + (after ? 1 : 0))
    const ordered = [...list.slice(0, at), src, ...list.slice(at)].map((s) => s.id)
    endDrag()
    onDropSession(id, pid, ordered)
  }
  // 拖到项目 / 未归类标题上：移入并排在最前
  const dropOnGroup = (pid: string | null) => {
    const id = dragRef.current
    if (!id) { endDrag(); return }
    const src = sessions.find((s) => s.id === id)
    if (!src) { endDrag(); return }
    const list = groupSessions(pid).filter((s) => s.id !== id)
    endDrag()
    onDropSession(id, pid, [id, ...list.map((s) => s.id)])
  }

  const sessionRow = (s: SessionMeta) => {
    const isActive = s.id === activeId
    const t = sessionTime(s, now)
    const checked = selected.has(s.id)
    // 选择模式下不拖拽；已归档会话也不参与拖拽排序（先取消归档再拖）
    const canDrag = !q && !selecting && !s.archived && editing !== s.id
    return (
      <div key={s.id}
        data-session-row={s.id}
        draggable={canDrag}
        onDragStart={canDrag ? (e) => {
          dragRef.current = s.id; setDragId(s.id); setLineTop(null)
          e.dataTransfer.setData('text/plain', s.id); e.dataTransfer.effectAllowed = 'move'
        } : undefined}
        onDragEnd={canDrag ? endDrag : undefined}
        onDragOver={canDrag ? (e) => {
          const id = dragRef.current
          if (!id || id === s.id) return
          e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'
          const el = e.currentTarget as HTMLElement
          const r = el.getBoundingClientRect()
          const pos = e.clientY < r.top + r.height / 2 ? 'before' : 'after'
          moveLineTo(el, pos === 'after')
          setDropTarget(null)
        } : undefined}
        onDrop={canDrag ? (e) => dropOnSession(e, s) : undefined}
        className={`relative mb-0.5 rounded-md ${dragId === s.id ? 'opacity-45' : ''}`}>
        <div onClick={() => (selecting ? toggleSelect(s.id) : onSelect(s.id))} title={tr(s.title)} role="button" tabIndex={0}
          aria-pressed={selecting ? checked : undefined}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return   // 行内按钮 / 输入框自己的键
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (selecting) toggleSelect(s.id); else onSelect(s.id) }
          }}
          className={`group flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md py-1 pl-7 pr-2 text-[12px] outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent)] ${isActive ? 'bg-[var(--color-bg-raised)] text-[var(--color-text-primary)]' : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'}`}>
          {selecting && (
            <span data-session-check className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${checked ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-white' : 'border-[var(--color-border-default)]'}`}>
              {checked && <Check className="h-2.5 w-2.5" />}
            </span>
          )}
          <RunStateDot state={runState(s.id)} corner={false} />
          {editing === s.id ? (
            <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === 'Enter') commit(s); else if (e.key === 'Escape') setEditing('') }}
              onBlur={() => commit(s)}
              className="min-w-0 flex-1 rounded bg-[var(--color-bg-base)] px-1 text-[var(--color-text-primary)] outline-none" />
          ) : (
            <span className="min-w-0 flex-1 truncate">{q ? <Highlight text={tr(s.title)} tokens={tokens} /> : tr(s.title)}</span>
          )}
          {isActive && editing !== s.id && <span className="shrink-0 text-[10px] text-[var(--color-text-muted)]">{tr('当前')}</span>}
          {editing !== s.id && t && (
            <span data-session-time className="shrink-0 tabular-nums text-[10.5px] text-[var(--color-text-muted)] group-hover:hidden" title={t.title}>{t.text}</span>
          )}
          {/* 会话操作菜单：重命名 / 导出会话 / 会话流程图 / 移到项目 / 归档 / 删除 */}
          {editing === s.id ? (
            <button onClick={(e) => { e.stopPropagation(); commit(s) }} title={tr('确定')}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded transition-colors hover:bg-[var(--color-bg-hover)]"><Check className="h-3 w-3 text-[var(--color-success)]" /></button>
          ) : !selecting && (
            <button onClick={(e) => openSessionMenu(e, s)} data-session-menu={s.id} aria-haspopup="menu" aria-expanded={sessMenu?.s.id === s.id} title={tr('会话操作')}
              className={`${sessMenu?.s.id === s.id ? 'flex' : 'hidden group-hover:flex group-focus-within:flex'} h-5 w-5 shrink-0 items-center justify-center rounded transition-colors hover:bg-[var(--color-bg-hover)]`}>
              <MoreHorizontal className="h-3.5 w-3.5 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]" />
            </button>
          )}
        </div>
      </div>
    )
  }

  const projectRow = (p: ProjectView) => {
    const open = q ? true : !collapsed[p.id]
    const list = activeSessions.filter((s) => s.projectId === p.id)
    const menuOpen = menu?.p.id === p.id
    const dropHere = dropTarget?.type === 'project' && dropTarget.id === p.id
    return (
      <div key={p.id}>
        <div
          onDragOver={(e) => {
            if (p.archived || !canDropTo(p.id)) return
            e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'
            moveLineTo(e.currentTarget as HTMLElement, true)
            setDropTarget((cur) => (cur?.type === 'project' && cur.id === p.id ? cur : { type: 'project', id: p.id }))
          }}
          onDrop={(e) => { if (p.archived || !canDropTo(p.id)) return; e.preventDefault(); e.stopPropagation(); dropOnGroup(p.id) }}
          className={`${ROW} ${dropHere ? DROP_RING : ''} ${p.id === activeProjectId ? 'text-[var(--color-text-primary)]' : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'}`}>
          <button onClick={() => toggle(p.id)} title={open ? tr('收起') : tr('展开')} className="shrink-0 text-[var(--color-text-muted)]">
            {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </button>
          <button onClick={() => onSelectProject(p.id)} title={p.rootDir} className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
            <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]" />
            <span className="min-w-0 flex-1 truncate">{q ? <Highlight text={p.name} tokens={tokens} /> : p.name}</span>
            <span className="shrink-0 text-[10px] text-[var(--color-text-muted)]">{p.sessionCount || list.length}</span>
            {p.pinned && <Pin className="h-3 w-3 shrink-0 text-[var(--color-text-muted)]" />}
          </button>
          {!p.archived && (
            <button onClick={() => onNewSession(p.id)} title={tr('在这个项目里新建会话（默认用主目录）')}
              className="hidden h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-accent)] group-hover:flex">
              <Plus className="h-3.5 w-3.5" />
            </button>
          )}
          <button onClick={(e) => openMenu(e, p)} data-project-menu={p.id} aria-haspopup="menu" aria-expanded={menuOpen} title={tr('项目操作')}
            className={`${menuOpen ? 'flex' : 'hidden group-hover:flex'} h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]`}>
            <MoreHorizontal className="h-3.5 w-3.5" />
          </button>
        </div>
        {open && list.map(sessionRow)}
        {open && !list.length && <div className="pl-7 pb-1 text-[11px] text-[var(--color-text-muted)]">{tr('还没有会话')}</div>}
      </div>
    )
  }

  const menuItem = (label: string, Icon: typeof Pin, fn: () => void, o?: { danger?: boolean; disabled?: boolean; title?: string }) => (
    <button role="menuitem" onClick={fn} disabled={o?.disabled} title={o?.title}
      className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[11.5px] ${o?.danger ? 'text-[var(--color-danger)]' : 'text-[var(--color-text-secondary)]'} ${o?.disabled ? 'cursor-not-allowed opacity-40' : 'hover:bg-[var(--color-bg-hover)]'}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" />{label}
    </button>
  )

  return (
    <div data-onboarding="projects-panel" className="flex h-full flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--color-border-subtle)] px-3">
        <span className="flex-1 text-[12.5px] font-semibold text-[var(--color-text-primary)]">{tr('项目')}</span>
        <button onClick={() => { if (selecting) exitSelecting(); else setSelecting(true) }} title={tr('批量管理会话')} aria-pressed={selecting}
          className={`flex h-6 w-6 items-center justify-center rounded-md hover:bg-[var(--color-bg-hover)] ${selecting ? 'bg-[var(--color-bg-raised)] text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'}`}>
          <ListChecks className="h-3.5 w-3.5" />
        </button>
        <button onClick={onNewProject} title={tr('新建项目')}
          className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[11.5px] text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]">
          <Plus className="h-3.5 w-3.5" />{tr('新建')}
        </button>
      </div>
      <div className="shrink-0 border-b border-[var(--color-border-subtle)] p-2">
        <div className="flex items-center gap-1.5 rounded-md border border-[var(--color-border-default)] bg-[var(--color-bg-base)] px-2 py-1 focus-within:border-[color:color-mix(in_srgb,var(--color-accent)_60%,transparent)]">
          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--color-text-muted)]" />
          <input ref={inputRef} data-history-search value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr('搜索项目名称、对话名称')}
            onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery('') } }}
            className="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--color-text-primary)] outline-none placeholder:text-[var(--color-text-muted)]" />
          {query && <button onClick={() => setQuery('')} title={tr('清空')}><X className="h-3 w-3 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]" /></button>}
        </div>
      </div>
      <div ref={listRef} className="relative min-h-0 flex-1 overflow-y-auto p-1.5">
        {q ? (
          <>
            {!hitProjects.length && !hitSessions.length && (
              <div className="px-2 py-3 text-center text-[11px] text-[var(--color-text-muted)]">{tr('没有匹配的项目或对话')}</div>
            )}
            {hitProjects.map(projectRow)}
            {hitSessions.filter((s) => !hitProjects.some((p) => p.id === s.projectId)).map(sessionRow)}
          </>
        ) : (
          <>
            {live.map(projectRow)}
            {archived.length > 0 && (
              <>
                <button onClick={() => toggle(ARCHIVED_GROUP)} title={archivedOpen ? tr('收起') : tr('展开')} aria-expanded={archivedOpen}
                  className="mt-2 mx-1 flex w-[calc(100%-8px)] items-center gap-1 rounded px-2 py-0.5 text-left text-[10.5px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]">
                  {archivedOpen ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
                  <span className="flex-1">{tr('已归档')}</span>
                  <span className="tabular-nums">{archived.length}</span>
                </button>
                {archivedOpen && archived.map(projectRow)}
              </>
            )}
            {/* 未归类：始终显示，允许在这里直接建临时会话（不属于任何项目） */}
            <div
              onDragOver={(e) => {
                if (!canDropTo(null)) return
                e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'
                moveLineTo(e.currentTarget as HTMLElement, true)
                setDropTarget((cur) => (cur?.type === 'ungrouped' ? cur : { type: 'ungrouped' }))
              }}
              onDrop={(e) => { if (!canDropTo(null)) return; e.preventDefault(); e.stopPropagation(); dropOnGroup(null) }}
              className={`group mt-2 mx-1 flex items-center gap-1 rounded px-2 py-0.5 text-[10.5px] text-[var(--color-text-muted)] ${dropTarget?.type === 'ungrouped' ? DROP_RING : ''}`}>
              <button onClick={() => toggle(UNGROUPED_GROUP)} title={ungroupedOpen ? tr('收起') : tr('展开')} aria-expanded={ungroupedOpen}
                className="flex min-w-0 flex-1 items-center gap-1 text-left">
                {ungroupedOpen ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
                <span className="flex-1">{tr('未归类')}</span>
                <span className="tabular-nums">{ungrouped.length}</span>
              </button>
              <button onClick={onNewUngrouped} title={tr('新建会话（未归类）')}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-accent)]">
                <Plus className="h-3 w-3" />
              </button>
            </div>
            {ungroupedOpen && ungrouped.map(sessionRow)}
            {/* 已归档会话：默认收起，不删数据；可从菜单 / 批量操作取消归档 */}
            {archivedSessions.length > 0 && (
              <>
                <button onClick={() => toggle(ARCHIVED_SESSIONS_GROUP)} title={archivedSessionsOpen ? tr('收起') : tr('展开')} aria-expanded={archivedSessionsOpen}
                  className="mt-2 mx-1 flex w-[calc(100%-8px)] items-center gap-1 rounded px-2 py-0.5 text-left text-[10.5px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]">
                  {archivedSessionsOpen ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
                  <span className="flex-1">{tr('已归档会话')}</span>
                  <span className="tabular-nums">{archivedSessions.length}</span>
                </button>
                {archivedSessionsOpen && archivedSessions.map(sessionRow)}
              </>
            )}
            {!projects.length && !sessions.length && (
              <div className="px-2 py-6 text-center text-[11px] text-[var(--color-text-muted)]">
                {tr('把常用的文件夹建成项目，项目里的会话会共享记忆')}
              </div>
            )}
          </>
        )}
        {dragId && lineTop !== null && (
          <div aria-hidden data-drop-line
            className="pointer-events-none absolute left-1.5 right-1.5 z-30 h-px"
            style={{ top: lineTop, transition: 'top 130ms cubic-bezier(0.2, 0.7, 0.2, 1), opacity 130ms ease' }}>
            {/* 中间大、两侧散开的光晕（扁平光源） */}
            <div className="absolute left-1/2 top-1/2 h-[7px] w-[68%] -translate-x-1/2 -translate-y-1/2 rounded-full blur-[3px]"
              style={{ background: 'radial-gradient(ellipse 50% 50% at 50% 50%, color-mix(in srgb, var(--color-accent) 55%, transparent) 0%, color-mix(in srgb, var(--color-accent) 22%, transparent) 45%, transparent 75%)' }} />
            {/* 1px 细线，两端渐变透明 */}
            <div className="relative h-px w-full"
              style={{ background: 'linear-gradient(90deg, transparent 0%, color-mix(in srgb, var(--color-accent) 80%, transparent) 18%, var(--color-accent) 50%, color-mix(in srgb, var(--color-accent) 80%, transparent) 82%, transparent 100%)' }} />
          </div>
        )}
      </div>
      {selecting && (() => {
        const picked = sessions.filter((s) => selected.has(s.id))
        const toArchive = picked.filter((s) => !s.archived).map((s) => s.id)
        const toUnarchive = picked.filter((s) => s.archived).map((s) => s.id)
        const toDelete = picked.filter((s) => s.id !== activeId).map((s) => ({ id: s.id, title: s.title }))
        const btn = 'rounded-md px-2 py-1 text-[11.5px] hover:bg-[var(--color-bg-hover)] disabled:pointer-events-none disabled:opacity-40'
        const done = (fn: () => void) => { fn(); exitSelecting() }
        return (
          <div data-batch-bar className="flex shrink-0 flex-wrap items-center gap-1 border-t border-[var(--color-border-subtle)] px-2 py-1.5 text-[11.5px]">
            <span className="mr-auto text-[var(--color-text-muted)]">{tr('已选 {n} 项', { n: picked.length })}</span>
            <button className={btn} disabled={!toArchive.length} onClick={() => done(() => onArchiveSessions(toArchive, true))}>{tr('归档')}</button>
            <button className={btn} disabled={!toUnarchive.length} onClick={() => done(() => onArchiveSessions(toUnarchive, false))}>{tr('取消归档')}</button>
            <button className={`${btn} text-[var(--color-danger)]`} disabled={!toDelete.length} onClick={() => done(() => onDeleteSessions(toDelete))}>{tr('删除')}</button>
            <button className={btn} onClick={exitSelecting}>{tr('取消')}</button>
          </div>
        )
      })()}
      {menu && createPortal(
        <div data-project-menu-pop role="menu" style={{ left: menu.left, top: menu.top }}
          className="fixed z-[400] w-[168px] rounded-md border border-[var(--color-border-default)] bg-[var(--color-bg-raised)] p-1 shadow-lg">
          {menuItem(tr('项目概览'), FolderOpen, () => { const p = menu.p; setMenu(null); onSelectProject(p.id) })}
          {!menu.p.archived && menuItem(tr('新建会话'), Plus, () => { const p = menu.p; setMenu(null); onNewSession(p.id) })}
          <div className="my-1 h-px bg-[var(--color-border-subtle)]" />
          {menuItem(tr('编辑'), Pencil, () => { const p = menu.p; setMenu(null); onEdit(p) })}
          {!menu.p.archived && menuItem(menu.p.pinned ? tr('取消置顶') : tr('置顶'), Pin, () => updateMenu({ pinned: !menu.p.pinned }))}
          {menuItem(menu.p.archived ? tr('取消归档') : tr('归档'), Archive, () => updateMenu({ archived: !menu.p.archived }))}
          <div className="my-1 h-px bg-[var(--color-border-subtle)]" />
          {menuItem(tr('删除'), Trash2, () => { const p = menu.p; setMenu(null); onDelete(p) }, { danger: true })}
        </div>,
        document.body,
      )}
      {sessMenu && createPortal(
        <div data-session-menu-pop role="menu" style={{ left: sessMenu.left, top: sessMenu.top }}
          className="fixed z-[400] w-[200px] rounded-md border border-[var(--color-border-default)] bg-[var(--color-bg-raised)] p-1 shadow-lg">
          {sessMenu.mode === 'move' ? (
            <>
              <button role="menuitem" onClick={() => setSessMenu({ ...sessMenu, mode: 'main' })}
                className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]">
                <ChevronLeft className="h-3.5 w-3.5" />{tr('返回')}
              </button>
              <div className="my-1 h-px bg-[var(--color-border-subtle)]" />
              {projects.filter((p) => !p.archived && p.id !== sessMenu.s.projectId).map((p) => (
                <button key={p.id} role="menuitem" onClick={() => { const s = sessMenu.s; setSessMenu(null); onMoveSession(s.id, p.id) }}
                  className="flex w-full items-center gap-2 truncate rounded px-2 py-1 text-left text-[11.5px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">
                  <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]" /><span className="min-w-0 flex-1 truncate">{p.name}</span>
                </button>
              ))}
              {sessMenu.s.projectId && (
                <button role="menuitem" onClick={() => { const s = sessMenu.s; setSessMenu(null); onMoveSession(s.id, null) }}
                  className="flex w-full items-center rounded px-2 py-1 text-left text-[11.5px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]">
                  {tr('移出项目')}
                </button>
              )}
              {!projects.filter((p) => !p.archived && p.id !== sessMenu.s.projectId).length && (
                <div className="px-2 py-1 text-[11px] text-[var(--color-text-muted)]">{tr('还没有别的项目')}</div>
              )}
            </>
          ) : (() => {
            const s = sessMenu.s
            const isActive = s.id === activeId
            const act = (action: 'export-chat' | 'export-report' | 'export-html' | 'flow') => {
              setSessMenu(null)
              if (!isActive) onSelect(s.id)
              requestSessionAction({ sessionId: s.id, action })
            }
            return (
              <>
                <div className="truncate px-2 py-0.5 text-[10.5px] text-[var(--color-text-muted)]" title={tr(s.title)}>{tr(s.title)}</div>
                {menuItem(tr('重命名'), Pencil, () => { setSessMenu(null); setEditing(s.id); setDraft(s.title) })}
                {menuItem(tr('移到项目…'), FolderInput, () => setSessMenu({ ...sessMenu, mode: 'move' }))}
                <div className="my-1 h-px bg-[var(--color-border-subtle)]" />
                {menuItem(tr('仅对话（Markdown）'), FileText, () => act('export-chat'))}
                {menuItem(tr('完整报告（Markdown）'), Download, () => act('export-report'))}
                {menuItem(tr('完整报告（HTML）'), FileText, () => act('export-html'))}
                {menuItem(tr('会话流程图'), Workflow, () => act('flow'))}
                <div className="my-1 h-px bg-[var(--color-border-subtle)]" />
                {menuItem(s.archived ? tr('取消归档') : tr('归档'), Archive, () => { setSessMenu(null); onArchiveSessions([s.id], !s.archived) })}
                {!isActive && menuItem(tr('删除'), Trash2, () => { setSessMenu(null); onDeleteSessions([{ id: s.id, title: s.title }]) }, { danger: true })}
              </>
            )
          })()}
        </div>,
        document.body,
      )}
    </div>
  )
}
