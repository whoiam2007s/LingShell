// 外部客户端会话列表（左栏页签内容）：直接读客户端本地数据，按工作目录分组
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Folder, Loader2, MessageSquare, Plus, RefreshCw, Search, Settings2, X } from 'lucide-react'
import { tr, type ExternalPlatformId, type ExternalPlatformInfo, type ExternalSessionSummary } from '@lingshell/shared'
import { client } from '../../client/index.js'
import { errMsg } from '../chat/index.js'

function fmtTime(ts: number): string {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  try {
    return sameDay
      ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleDateString(undefined, { month: '2-digit', day: '2-digit' })
  } catch { return ts ? String(ts) : '' }
}

function baseName(p?: string): string {
  if (!p) return ''
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p
}

export function ExternalSessionList({ platform, info, activeId, onOpenSession, onNewChat, onOpenSettings }: {
  platform: ExternalPlatformId
  info?: ExternalPlatformInfo
  activeId: string | null
  onOpenSession: (s: ExternalSessionSummary) => void
  onNewChat: () => void
  onOpenSettings: () => void
}) {
  const [sessions, setSessions] = useState<ExternalSessionSummary[]>([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const aliveRef = useRef(true)
  const reqSeq = useRef(0)

  const load = useCallback(async (ref: boolean) => {
    const seq = ++reqSeq.current
    if (ref) setRefreshing(true); else setLoading(true)
    setError('')
    try {
      const list = ref ? await client.external.refresh(platform) : await client.external.listSessions(platform)
      if (aliveRef.current && seq === reqSeq.current) setSessions(list)
    } catch (e) {
      if (aliveRef.current && seq === reqSeq.current) {
        setError(errMsg(e))
        if (ref) setSessions([])
      }
    } finally {
      if (aliveRef.current && seq === reqSeq.current) { setLoading(false); setRefreshing(false) }
    }
  }, [platform])

  useEffect(() => {
    aliveRef.current = true
    setSessions([])
    setQuery('')
    void load(false)
    return () => { aliveRef.current = false }
  }, [platform, load])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = client.on((ev) => {
      if (ev.type !== 'external:sessionsChanged' || ev.platform !== platform) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { void load(false) }, 300)
    })
    return () => { off(); if (timer) clearTimeout(timer) }
  }, [platform, load])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return sessions
    return sessions.filter((s) => [s.title, s.preview, s.cwd, s.id, s.model].some((x) => (x ?? '').toLowerCase().includes(q)))
  }, [sessions, query])

  const groups = useMemo(() => {
    const map = new Map<string, ExternalSessionSummary[]>()
    for (const s of filtered) {
      const key = s.cwd || ''
      const arr = map.get(key)
      if (arr) arr.push(s); else map.set(key, [s])
    }
    const list = [...map.entries()].map(([cwd, items]) => ({
      cwd,
      items: items.sort((a, b) => b.updatedAt - a.updatedAt),
      latest: Math.max(...items.map((i) => i.updatedAt)),
    }))
    return list.sort((a, b) => b.latest - a.latest)
  }, [filtered])

  return (
    <div data-external-sessions className="flex h-full flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--color-border-subtle)] px-3">
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-[var(--color-text-primary)]">
          {info?.label ?? platform}
        </span>
        <span className="shrink-0 text-[10.5px] text-[var(--color-text-muted)]">{tr('{n} 个会话', { n: sessions.length })}</span>
        <button onClick={() => void load(true)} disabled={refreshing || loading} title={tr('刷新会话列表')}
          className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-accent)] disabled:opacity-40">
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
        </button>
        <button onClick={onNewChat} data-external-new-chat title={tr('新对话')}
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
          <input data-external-session-search value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr('搜索会话标题、预览、工作目录')}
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
        {!loading && error && (
          <div className="mx-1 my-2 rounded-md border border-[color:color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color:color-mix(in_srgb,var(--color-danger)_8%,transparent)] px-2.5 py-2 text-[11.5px] text-[var(--color-danger)]">
            {tr('读取会话失败：{msg}', { msg: error })}
            <button onClick={() => void load(false)} className="ml-2 text-[var(--color-accent)] hover:underline">{tr('重试')}</button>
          </div>
        )}
        {!loading && !error && !filtered.length && (
          <div className="px-2 py-8 text-center text-[11.5px] leading-relaxed text-[var(--color-text-muted)]">
            {query ? tr('没有匹配的会话') : tr('暂无外部会话。在客户端里用过之后会出现在这里，也可以直接点「新对话」。')}
          </div>
        )}
        {groups.map((g) => (
          <div key={g.cwd || '__none__'} className="mb-2">
            <div className="flex items-center gap-1.5 px-2 py-1 text-[10.5px] text-[var(--color-text-muted)]" title={g.cwd || undefined}>
              <Folder className="h-3 w-3 shrink-0" />
              <span className="min-w-0 truncate">{baseName(g.cwd) || tr('未记录工作目录')}</span>
              {g.cwd && <span className="min-w-0 flex-1 truncate opacity-70">{g.cwd}</span>}
            </div>
            {g.items.map((s) => {
              const on = s.id === activeId
              return (
                <button key={`${g.cwd}:${s.id}`} data-external-session={s.id} onClick={() => onOpenSession(s)} title={s.sourcePath}
                  className={`group flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors ${on
                    ? 'bg-[var(--color-bg-raised)] text-[var(--color-text-primary)]'
                    : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'}`}>
                  <div className="flex items-center gap-1.5">
                    <MessageSquare className={`h-3.5 w-3.5 shrink-0 ${on ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'}`} />
                    <span className="min-w-0 flex-1 truncate text-[12px]">{s.title || tr('未命名会话')}</span>
                    <span className="shrink-0 tabular-nums text-[10.5px] text-[var(--color-text-muted)]">{fmtTime(s.updatedAt)}</span>
                  </div>
                  {s.preview && <div className="pl-5 text-[11px] leading-relaxed text-[var(--color-text-muted)] line-clamp-2">{s.preview}</div>}
                  <div className="flex items-center gap-2 pl-5 text-[10.5px] text-[var(--color-text-muted)]">
                    {s.model && <span className="truncate">{s.model}</span>}
                    {on && <span className="text-[var(--color-accent)]">{tr('当前')}</span>}
                  </div>
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
