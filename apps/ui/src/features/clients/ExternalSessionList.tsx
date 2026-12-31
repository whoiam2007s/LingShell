// 外部客户端会话列表（左栏页签内容）：直接读客户端本地数据，按工作目录作为「项目」分组；
// 交互与原生项目/会话列表保持一致：折叠分组、搜索、单条菜单、批量归档/删除、删除二次确认。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Archive, Check, ChevronDown, ChevronRight, Folder, FolderOpen, ListChecks, Loader2, MessageSquare, MoreHorizontal, Pencil, Plus, RefreshCw, Search, Settings2, Trash2, X } from 'lucide-react'
import { searchTokens, sessionTime, tr, type ExternalPlatformId, type ExternalPlatformInfo, type ExternalSessionSummary } from '@lingshell/shared'
import { client } from '../../client/index.js'
import { errMsg } from '../chat/index.js'
import { useNow } from '../../lib/useNow.js'
import { Highlight } from '../help/index.js'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.js'
import { RunStateDot } from '../sessions/index.js'
import { useExternalRunStates } from './runStore.js'

const COLLAPSED_KEY = 'external.projects.collapsed'
const ARCHIVED_GROUP = '@archived'

const loadCollapsed = (): Record<string, boolean> => {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(COLLAPSED_KEY)
    const j = raw ? (JSON.parse(raw) as unknown) : null
    if (j && typeof j === 'object' && !Array.isArray(j)) return j as Record<string, boolean>
  } catch { /* 坏值当作没有 */ }
  return {}
}

function baseName(p?: string): string {
  if (!p) return ''
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p
}

/** 按工作目录分组时的规范化键：Windows 路径大小写、分隔符、末尾斜杠统一 */
export function cwdGroupKey(cwd?: string): string {
  const p = (cwd ?? '').trim()
  if (!p) return ''
  if (/^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('\\\\')) {
    return p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
  }
  return p.replace(/\/+$/, '') || '/'
}

export function ExternalSessionList({ platform, info, activeId, onOpenSession, onNewChat, onOpenSettings }: {
  platform: ExternalPlatformId
  info?: ExternalPlatformInfo
  activeId: string | null
  onOpenSession: (s: ExternalSessionSummary) => void
  onNewChat: (cwd?: string) => void
  onOpenSettings: () => void
}) {
  const now = useNow(60_000)
  const sessionRunState = useExternalRunStates(platform)
  const [sessions, setSessions] = useState<ExternalSessionSummary[]>([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(loadCollapsed)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [sessMenu, setSessMenu] = useState<{ s: ExternalSessionSummary; left: number; top: number } | null>(null)
  const [groupMenu, setGroupMenu] = useState<{ key: string; cwd: string; left: number; top: number } | null>(null)
  const [editing, setEditing] = useState('')
  const [draft, setDraft] = useState('')
  const [deleteAsk, setDeleteAsk] = useState<{ ids: string[]; title: string; message: string } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const aliveRef = useRef(true)
  const reqSeq = useRef(0)
  const loadedRef = useRef(false)

  const load = useCallback(async (ref: boolean) => {
    const seq = ++reqSeq.current
    const initial = !loadedRef.current
    if (ref) setRefreshing(true)
    else if (initial) setLoading(true)
    if (initial) setError('')
    try {
      const list = ref ? await client.external.refresh(platform) : await client.external.listSessions(platform)
      if (!aliveRef.current || seq !== reqSeq.current) return
      loadedRef.current = true
      setSessions(list)
      setError('')
    } catch (e) {
      if (aliveRef.current && seq === reqSeq.current && !loadedRef.current) setError(errMsg(e))
    } finally {
      if (aliveRef.current && seq === reqSeq.current) { setLoading(false); setRefreshing(false) }
    }
  }, [platform])

  useEffect(() => {
    aliveRef.current = true
    loadedRef.current = false
    setSessions([])
    setQuery('')
    setError('')
    setSelecting(false)
    setSelected(new Set())
    setSessMenu(null)
    setGroupMenu(null)
    setEditing('')
    void load(false)
    return () => { aliveRef.current = false }
  }, [platform, load])

  useEffect(() => {
    try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsed)) } catch { /* 写不了不影响使用 */ }
  }, [collapsed])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = client.on((ev) => {
      if (ev.type !== 'external:sessionsChanged' || ev.platform !== platform) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { void load(false) }, 300)
    })
    return () => { off(); if (timer) clearTimeout(timer) }
  }, [platform, load])

  useEffect(() => {
    setSelected((prev) => {
      if (!prev.size) return prev
      const alive = new Set(sessions.map((s) => s.id))
      const next = new Set([...prev].filter((id) => alive.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [sessions])

  useEffect(() => {
    if (!sessMenu) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSessMenu(null) }
    const onDoc = (e: MouseEvent) => {
      const t = e.target as HTMLElement
      if (!t.closest?.('[data-external-session-menu-pop]') && !t.closest?.('[data-external-session-menu]')) setSessMenu(null)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDoc)
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDoc) }
  }, [sessMenu])

  useEffect(() => {
    if (!groupMenu) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setGroupMenu(null) }
    const onDoc = (e: MouseEvent) => {
      const t = e.target as HTMLElement
      if (!t.closest?.('[data-external-group-menu-pop]') && !t.closest?.('[data-external-group-menu]')) setGroupMenu(null)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDoc)
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDoc) }
  }, [groupMenu])

  const q = query.trim().toLowerCase()
  const tokens = searchTokens(q)

  const groups = useMemo(() => {
    const map = new Map<string, ExternalSessionSummary[]>()
    const cwds = new Map<string, string>()
    for (const s of sessions) {
      if (s.archived) continue
      const key = cwdGroupKey(s.cwd)
      const arr = map.get(key)
      if (arr) arr.push(s)
      else {
        map.set(key, [s])
        if (s.cwd) cwds.set(key, s.cwd)
      }
    }
    const list = [...map.entries()].map(([key, items]) => ({
      cwd: cwds.get(key) ?? '',
      key: key || '@none',
      items: items.sort((a, b) => b.updatedAt - a.updatedAt),
      latest: Math.max(...items.map((i) => i.updatedAt)),
    })).sort((a, b) => b.latest - a.latest)
    // 不同绝对路径但同名目录（如 D:\a\app 与 D:\b\app）显示完整路径，避免看起来像重复项目
    const nameCounts = new Map<string, number>()
    for (const g of list) {
      const name = baseName(g.cwd) || tr('未记录工作目录')
      nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1)
    }
    return list.map((g) => {
      const base = baseName(g.cwd) || tr('未记录工作目录')
      const duplicated = (nameCounts.get(base) ?? 0) > 1
      return { ...g, label: duplicated && g.cwd ? g.cwd : base }
    })
  }, [sessions])

  const archivedSessions = useMemo(
    () => sessions.filter((s) => s.archived).sort((a, b) => b.updatedAt - a.updatedAt),
    [sessions],
  )

  const hitGroups = useMemo(() => {
    if (!q) return []
    return groups.filter((g) => g.cwd.toLowerCase().includes(q) || (baseName(g.cwd) || tr('未记录工作目录')).toLowerCase().includes(q))
  }, [groups, q])

  const hitSessions = useMemo(() => {
    if (!q) return []
    return sessions.filter((s) => [s.title, s.preview, s.cwd, s.id, s.model].some((x) => (x ?? '').toLowerCase().includes(q)))
  }, [sessions, q])

  const hitGroupSessionIds = useMemo(
    () => new Set(hitGroups.flatMap((g) => g.items.map((s) => s.id))),
    [hitGroups],
  )

  const toggleCollapsed = (key: string, defaultCollapsed = false) => setCollapsed((m) => ({ ...m, [key]: !(m[key] ?? defaultCollapsed) }))
  const groupCollapseKey = (key: string) => `${platform}:${key}`

  const toggleSelect = (id: string) => setSelected((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })
  const exitSelecting = () => { setSelecting(false); setSelected(new Set()) }

  const openSessionMenu = (e: React.MouseEvent, s: ExternalSessionSummary) => {
    e.stopPropagation()
    if (sessMenu?.s.id === s.id) { setSessMenu(null); return }
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const W = 180, H = 132
    setGroupMenu(null)
    setSessMenu({ s, left: Math.max(8, Math.min(r.right - W, window.innerWidth - W - 8)), top: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - H - 8)) })
  }

  const openGroupMenu = (e: React.MouseEvent, g: { key: string; cwd: string }) => {
    e.stopPropagation()
    if (groupMenu?.key === g.key) { setGroupMenu(null); return }
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const W = 180, H = 104
    setSessMenu(null)
    setGroupMenu({ key: g.key, cwd: g.cwd, left: Math.max(8, Math.min(r.right - W, window.innerWidth - W - 8)), top: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - H - 8)) })
  }

  const rename = async (s: ExternalSessionSummary, title: string) => {
    try {
      await client.external.renameSession(platform, s.id, title)
      setSessions((prev) => prev.map((x) => (x.id === s.id ? { ...x, title } : x)))
    } catch (e) {
      setError(errMsg(e))
    }
  }

  const commitRename = (s: ExternalSessionSummary) => {
    const next = draft.trim()
    setEditing('')
    if (!next || next === s.title) return
    void rename(s, next)
  }

  const setArchived = async (ids: string[], archived: boolean) => {
    if (!ids.length) return
    try {
      await client.external.setArchived(platform, ids, archived)
      setSessions((prev) => prev.map((s) => (ids.includes(s.id) ? { ...s, archived: archived ? true : undefined } : s)))
    } catch (e) {
      setError(errMsg(e))
    }
  }

  const requestDelete = (items: ExternalSessionSummary[]) => {
    const list = items.filter((s) => s.id !== activeId)
    if (!list.length) return
    const label = info?.label ?? platform
    const message = list.length === 1
      ? tr('删除外部会话「{title}」？会同时删除 {label} 的本地会话文件，且无法恢复。', { title: list[0].title || tr('未命名会话'), label })
      : tr('删除选中的 {n} 个外部会话？会同时删除它们在 {label} 里的本地会话文件，且无法恢复。', { n: list.length, label })
    setDeleteAsk({ ids: list.map((s) => s.id), title: tr('删除外部会话'), message })
  }

  const confirmDelete = async () => {
    const ask = deleteAsk
    if (!ask || deleting) return
    setDeleting(true)
    try {
      await client.external.deleteSessions(platform, ask.ids)
      setSessions((prev) => prev.filter((s) => !ask.ids.includes(s.id)))
      setSelected((prev) => {
        const next = new Set(prev)
        for (const id of ask.ids) next.delete(id)
        return next
      })
      setDeleteAsk(null)
    } catch (e) {
      setError(errMsg(e))
      setDeleteAsk(null)
    } finally {
      setDeleting(false)
    }
  }

  const menuItem = (label: string, Icon: typeof Archive, fn: () => void, o?: { danger?: boolean }) => (
    <button role="menuitem" onClick={fn}
      className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[11.5px] ${o?.danger ? 'text-[var(--color-danger)]' : 'text-[var(--color-text-secondary)]'} hover:bg-[var(--color-bg-hover)]`}>
      <Icon className="h-3.5 w-3.5 shrink-0" />{label}
    </button>
  )

  const sessionRow = (s: ExternalSessionSummary) => {
    const isActive = s.id === activeId
    const checked = selected.has(s.id)
    const titleText = s.title || tr('未命名会话')
    const t = sessionTime({
      ...(s.createdAt && Number.isFinite(s.createdAt) ? { createdAt: new Date(s.createdAt).toISOString() } : {}),
      ...(Number.isFinite(s.updatedAt) ? { lastActiveAt: new Date(s.updatedAt).toISOString() } : {}),
    }, now)
    return (
      <div key={s.id} className="relative mb-0.5 rounded-md">
        <div
          data-external-session={s.id}
          onClick={() => (selecting ? toggleSelect(s.id) : onOpenSession(s))}
          title={titleText}
          role="button"
          tabIndex={0}
          aria-pressed={selecting ? checked : undefined}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (selecting) toggleSelect(s.id); else onOpenSession(s) }
          }}
          className={`group flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md py-1 pl-7 pr-2 text-[12px] outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent)] ${isActive ? 'bg-[var(--color-bg-raised)] text-[var(--color-text-primary)]' : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'}`}>
          {selecting && (
            <span data-session-check className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${checked ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-white' : 'border-[var(--color-border-default)]'}`}>
              {checked && <Check className="h-2.5 w-2.5" />}
            </span>
          )}
          <span className="relative flex shrink-0 items-center">
            <MessageSquare className={`h-3 w-3 ${isActive ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'}`} />
            <RunStateDot state={sessionRunState(s.id)} />
          </span>
          {editing === s.id ? (
            <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === 'Enter') commitRename(s); else if (e.key === 'Escape') setEditing('') }}
              onBlur={() => commitRename(s)}
              className="min-w-0 flex-1 rounded bg-[var(--color-bg-base)] px-1 text-[var(--color-text-primary)] outline-none" />
          ) : (
            <span className="min-w-0 flex-1 truncate">{q ? <Highlight text={titleText} tokens={tokens} /> : titleText}</span>
          )}
          {isActive && editing !== s.id && <span className="shrink-0 text-[10px] text-[var(--color-text-muted)]">{tr('当前')}</span>}
          {editing !== s.id && t && (
            <span data-session-time className="shrink-0 tabular-nums text-[10.5px] text-[var(--color-text-muted)] group-hover:hidden" title={t.title}>{t.text}</span>
          )}
          {editing === s.id ? (
            <button onClick={(e) => { e.stopPropagation(); commitRename(s) }} title={tr('确定')}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded transition-colors hover:bg-[var(--color-bg-hover)]">
              <Check className="h-3 w-3 text-[var(--color-success)]" />
            </button>
          ) : !selecting && (
            <button onClick={(e) => openSessionMenu(e, s)} data-external-session-menu={s.id} aria-haspopup="menu" aria-expanded={sessMenu?.s.id === s.id} title={tr('会话操作')}
              className={`${sessMenu?.s.id === s.id ? 'flex' : 'hidden group-hover:flex group-focus-within:flex'} h-5 w-5 shrink-0 items-center justify-center rounded transition-colors hover:bg-[var(--color-bg-hover)]`}>
              <MoreHorizontal className="h-3.5 w-3.5 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]" />
            </button>
          )}
        </div>
      </div>
    )
  }

  const projectRow = (g: { cwd: string; key: string; label: string; items: ExternalSessionSummary[] }) => {
    const key = groupCollapseKey(g.key)
    const open = q ? true : !(collapsed[key] ?? false)
    const menuOpen = groupMenu?.key === g.key
    return (
      <div key={g.key} data-external-group={g.key}>
        <div className="group flex items-center gap-1 rounded-md px-2 py-1 text-[12px] hover:bg-[var(--color-bg-hover)]">
          <button onClick={() => toggleCollapsed(key)} title={open ? tr('收起') : tr('展开')} aria-expanded={open}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]">
            {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          </button>
          <button onClick={() => toggleCollapsed(key)} title={g.cwd || undefined} className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
            <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]" />
            <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--color-text-primary)]">{g.label}</span>
            <span className="shrink-0 tabular-nums text-[10.5px] text-[var(--color-text-muted)]">{g.items.length}</span>
          </button>
          <button onClick={(e) => { e.stopPropagation(); onNewChat(g.cwd || undefined) }} title={tr('在这个工作目录里新建对话')}
            className="hidden h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-accent)] group-hover:flex group-focus-within:flex">
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button onClick={(e) => openGroupMenu(e, g)} data-external-group-menu={g.key} aria-haspopup="menu" aria-expanded={menuOpen} title={tr('项目操作')}
            className={`${menuOpen ? 'flex' : 'hidden group-hover:flex group-focus-within:flex'} h-5 w-5 shrink-0 items-center justify-center rounded transition-colors hover:bg-[var(--color-bg-hover)]`}>
            <MoreHorizontal className="h-3.5 w-3.5 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]" />
          </button>
        </div>
        {open && g.items.map(sessionRow)}
      </div>
    )
  }

  const archivedKey = groupCollapseKey(ARCHIVED_GROUP)
  const archivedOpen = !(collapsed[archivedKey] ?? true)

  return (
    <>
      <div data-external-sessions className="flex h-full flex-col">
        <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-[var(--color-border-subtle)] px-3">
          <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-[var(--color-text-primary)]">
            {info?.label ?? platform}
          </span>
          <button onClick={() => { if (selecting) exitSelecting(); else setSelecting(true) }} title={tr('批量管理会话')} aria-pressed={selecting}
            className={`flex h-6 w-6 items-center justify-center rounded-md hover:bg-[var(--color-bg-hover)] ${selecting ? 'bg-[var(--color-bg-raised)] text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'}`}>
            <ListChecks className="h-3.5 w-3.5" />
          </button>
          <button onClick={() => void load(true)} disabled={refreshing || loading} title={tr('刷新会话列表')}
            className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-accent)] disabled:opacity-40">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
          <button onClick={() => onNewChat()} data-external-new-chat title={tr('新对话')}
            className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[11.5px] text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]">
            <Plus className="h-3.5 w-3.5" />{tr('新对话')}
          </button>
        </div>
        {info && (!info.cli.found || !info.dataDirExists) && (
          <div data-external-list-warning className="shrink-0 border-b border-[var(--color-border-subtle)] bg-[color:color-mix(in_srgb,var(--color-warn)_8%,transparent)] px-3 py-2 text-[11px] leading-relaxed text-[var(--color-text-secondary)]">
            {!info.cli.found
              ? tr('未检测到 {label} CLI，只能浏览已有会话；配置 CLI 路径后可发送消息。', { label: info.label })
              : tr('未找到 {label} 的数据目录：{path}', { label: info.label, path: info.dataDir })}
            <button onClick={onOpenSettings} className="ml-1 inline-flex items-center gap-0.5 text-[var(--color-accent)] hover:underline">
              <Settings2 className="h-3 w-3" />{tr('去设置')}
            </button>
          </div>
        )}
        <div className="shrink-0 border-b border-[var(--color-border-subtle)] p-2">
          <div className="flex items-center gap-1.5 rounded-md border border-[var(--color-border-default)] bg-[var(--color-bg-base)] px-2 py-1 focus-within:border-[color:color-mix(in_srgb,var(--color-accent)_60%,transparent)]">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--color-text-muted)]" />
            <input data-external-session-search value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr('搜索项目名称、对话名称')}
              onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery('') } }}
              className="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--color-text-primary)] outline-none placeholder:text-[var(--color-text-muted)]" />
            {query && <button onClick={() => setQuery('')} title={tr('清空')}><X className="h-3 w-3 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]" /></button>}
          </div>
        </div>
        <div className="relative min-h-0 flex-1 overflow-y-auto p-1.5">
          {loading && !sessions.length && (
            <div className="flex items-center justify-center gap-2 py-8 text-[12px] text-[var(--color-text-muted)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />{tr('正在读取会话…')}
            </div>
          )}
          {error && (
            <div className="mx-1 my-2 rounded-md border border-[color:color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color:color-mix(in_srgb,var(--color-danger)_8%,transparent)] px-2.5 py-2 text-[11.5px] text-[var(--color-danger)]">
              {tr('读取会话失败：{msg}', { msg: error })}
              <button onClick={() => void load(false)} className="ml-2 text-[var(--color-accent)] hover:underline">{tr('重试')}</button>
            </div>
          )}
          {q && (
            <>
              {!hitGroups.length && !hitSessions.length && (
                <div className="px-2 py-3 text-center text-[11px] text-[var(--color-text-muted)]">{tr('没有匹配的项目或对话')}</div>
              )}
              {hitGroups.map(projectRow)}
              {hitSessions.filter((s) => !hitGroupSessionIds.has(s.id)).map(sessionRow)}
            </>
          )}
          {!q && (
            <>
              {groups.map(projectRow)}
              {archivedSessions.length > 0 && (
                <>
                  <button onClick={() => toggleCollapsed(archivedKey, true)} title={archivedOpen ? tr('收起') : tr('展开')} aria-expanded={archivedOpen}
                    className="mt-2 mx-1 flex w-[calc(100%-8px)] items-center gap-1 rounded px-2 py-0.5 text-left text-[10.5px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]">
                    {archivedOpen ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
                    <span className="flex-1">{tr('已归档会话')}</span>
                    <span className="tabular-nums">{archivedSessions.length}</span>
                  </button>
                  {archivedOpen && archivedSessions.map(sessionRow)}
                </>
              )}
              {!sessions.length && (
                <div className="px-2 py-6 text-center text-[11px] text-[var(--color-text-muted)]">{tr('还没有会话')}</div>
              )}
            </>
          )}
        </div>
        {selecting && (() => {
          const picked = sessions.filter((s) => selected.has(s.id))
          const toArchive = picked.filter((s) => !s.archived).map((s) => s.id)
          const toUnarchive = picked.filter((s) => s.archived).map((s) => s.id)
          const toDelete = picked.filter((s) => s.id !== activeId)
          const btn = 'rounded-md px-2 py-1 text-[11.5px] hover:bg-[var(--color-bg-hover)] disabled:pointer-events-none disabled:opacity-40'
          return (
            <div data-batch-bar className="flex shrink-0 flex-wrap items-center gap-1 border-t border-[var(--color-border-subtle)] px-2 py-1.5 text-[11.5px]">
              <span className="mr-auto text-[var(--color-text-muted)]">{tr('已选 {n} 项', { n: picked.length })}</span>
              <button className={btn} disabled={!toArchive.length} onClick={() => { void setArchived(toArchive, true); exitSelecting() }}>{tr('归档')}</button>
              <button className={btn} disabled={!toUnarchive.length} onClick={() => { void setArchived(toUnarchive, false); exitSelecting() }}>{tr('取消归档')}</button>
              <button className={`${btn} text-[var(--color-danger)]`} disabled={!toDelete.length} onClick={() => { exitSelecting(); requestDelete(toDelete) }}>{tr('删除')}</button>
              <button className={btn} onClick={exitSelecting}>{tr('取消')}</button>
            </div>
          )
        })()}
      </div>
      {groupMenu && createPortal(
        <div data-external-group-menu-pop role="menu" style={{ left: groupMenu.left, top: groupMenu.top }}
          className="fixed z-[400] w-[180px] rounded-md border border-[var(--color-border-default)] bg-[var(--color-bg-raised)] p-1 shadow-lg">
          {menuItem(tr('新建会话'), Plus, () => { const cwd = groupMenu.cwd || undefined; setGroupMenu(null); onNewChat(cwd) })}
          {groupMenu.cwd && menuItem(tr('打开目录'), FolderOpen, () => {
            const cwd = groupMenu.cwd
            setGroupMenu(null)
            void client.fs.openLocal(cwd).catch((e) => setError(errMsg(e)))
          })}
        </div>,
        document.body,
      )}
      {sessMenu && createPortal(
        <div data-external-session-menu-pop role="menu" style={{ left: sessMenu.left, top: sessMenu.top }}
          className="fixed z-[400] w-[180px] rounded-md border border-[var(--color-border-default)] bg-[var(--color-bg-raised)] p-1 shadow-lg">
          {menuItem(tr('重命名'), Pencil, () => {
            const s = sessMenu.s
            setSessMenu(null)
            setEditing(s.id)
            setDraft(s.title)
          })}
          <div className="my-1 h-px bg-[var(--color-border-subtle)]" />
          {menuItem(sessMenu.s.archived ? tr('取消归档') : tr('归档'), Archive, () => {
            const s = sessMenu.s
            setSessMenu(null)
            void setArchived([s.id], !s.archived)
          })}
          {sessMenu.s.id !== activeId && menuItem(tr('删除'), Trash2, () => {
            const s = sessMenu.s
            setSessMenu(null)
            requestDelete([s])
          }, { danger: true })}
        </div>,
        document.body,
      )}
      <ConfirmDialog
        open={!!deleteAsk}
        title={deleteAsk?.title ?? tr('删除外部会话')}
        message={deleteAsk?.message ?? ''}
        confirmText={tr('删除')}
        confirmDisabled={deleting}
        onCancel={() => { if (!deleting) setDeleteAsk(null) }}
        onConfirm={() => { void confirmDelete() }}
      />
    </>
  )
}
