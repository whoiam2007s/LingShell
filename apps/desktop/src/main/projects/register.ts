// 项目（project:*）：会话归组 + 共享记忆的管理接口。
// 项目只是管理单元：rootDir 是新建会话时的工作目录默认值，extraDirs 仅登记展示，
// 不注入提示词、不影响会话的读写范围 / 规则 / skill（那些只跟会话自己的 workDir 走）。
import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { ProjectMeta, ProjectProgress, ProjectView, SessionMeta } from '@lingshell/shared'
import { tr, tk } from '@lingshell/shared'

export interface ProjectIpcDeps {
  handle(channel: string, fn: (e: unknown, ...args: unknown[]) => unknown): void
  store: {
    list(): ProjectMeta[]
    get(id: string): ProjectMeta | undefined
    upsert(meta: ProjectMeta): void
    remove(id: string): void
    touch(id: string, at: string): void
  }
  progress: { recent(projectId: string, n?: number): ProjectProgress[]; clear(projectId: string): void }
  /** 会话元数据：项目删除 / 会话改归属时用（只动磁盘，内存里的会话由控制器自己同步） */
  sessions: { list(): SessionMeta[]; upsert(meta: SessionMeta): void }
  /** 控制器提供的改归属：同时更新内存中的会话，避免运行中的会话下次 upsert 把旧 projectId 写回 */
  setSessionProject?: (sessionId: string, projectId: string | null) => void
  log?: (level: 'info' | 'warn', msg: string, data?: unknown) => void
  now?: () => Date
  /** 项目记忆条数（记忆库存在 memory.json，这里只读个数） */
  memoryCount?: (projectId: string) => number
}

const str = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new Error(tr('{what}不能为空', { what: tr(what) }))
  return v.trim()
}
const isDir = (p: string): boolean => { try { return statSync(p).isDirectory() } catch { return false } }

/** 主目录 / 关联目录的规整：绝对路径、去重、主目录不能同时出现在关联里；不存在只提示不拦（网络盘可能没挂） */
function normalizeDirs(rootDir: string, extraDirs: unknown, warn: (m: string) => void): string[] {
  if (!isAbsolute(rootDir)) throw new Error(tr('主目录必须是绝对路径'))
  const out: string[] = []
  for (const raw of Array.isArray(extraDirs) ? extraDirs : []) {
    if (typeof raw !== 'string') continue
    const p = raw.trim()
    if (!p || p === rootDir || out.includes(p)) continue
    if (!isAbsolute(p)) { warn(tr('关联目录不是绝对路径，已忽略：{p}', { p })); continue }
    if (!existsSync(p)) warn(tr('关联目录当前不可访问（仍会保留登记）：{p}', { p }))
    out.push(p)
  }
  return out
}

export function registerProject(d: ProjectIpcDeps) {
  const now = d.now ?? (() => new Date())
  const warn = (m: string) => d.log?.('warn', m)
  const views = (): ProjectView[] => {
    const sessions = d.sessions.list()
    return d.store.list().map((p) => ({
      ...p,
      sessionCount: sessions.filter((s) => s.projectId === p.id && !s.archived).length,
      memoryCount: d.memoryCount?.(p.id) ?? 0,
    }))
  }
  const projectOf = (id: unknown): ProjectMeta => {
    const key = str(id, tk('arg|项目 id'))
    const p = d.store.get(key)
    if (!p) throw new Error(tr('项目不存在：{id}', { id: key }))
    return p
  }

  d.handle('project:list', () => views())

  d.handle('project:create', (_e, input) => {
    const i = (input ?? {}) as { name?: unknown; rootDir?: unknown; extraDirs?: unknown; defaultAgentId?: unknown }
    const name = str(i.name, tk('名称'))
    const rootDir = str(i.rootDir, tk('主目录'))
    if (!existsSync(rootDir) || !isDir(rootDir)) throw new Error(tr('主目录不存在或不是文件夹：{p}', { p: rootDir }))
    const at = now().toISOString()
    const meta: ProjectMeta = {
      id: `prj_${randomUUID().slice(0, 8)}`,
      name,
      rootDir,
      extraDirs: normalizeDirs(rootDir, i.extraDirs, warn),
      createdAt: at,
      lastActiveAt: at,
      ...(typeof i.defaultAgentId === 'string' && i.defaultAgentId ? { defaultAgentId: i.defaultAgentId } : {}),
    }
    d.store.upsert(meta)
    d.log?.('info', 'project created', { id: meta.id, dirs: 1 + (meta.extraDirs?.length ?? 0) })
    return meta
  })

  d.handle('project:update', (_e, id, patch) => {
    const p = projectOf(id)
    const i = (patch ?? {}) as { name?: unknown; rootDir?: unknown; extraDirs?: unknown; pinned?: unknown; archived?: unknown; defaultAgentId?: unknown }
    const next: ProjectMeta = { ...p }
    if (i.name !== undefined) next.name = str(i.name, tk('名称'))
    if (i.rootDir !== undefined) {
      const rootDir = str(i.rootDir, tk('主目录'))
      if (!existsSync(rootDir) || !isDir(rootDir)) throw new Error(tr('主目录不存在或不是文件夹：{p}', { p: rootDir }))
      next.rootDir = rootDir
    }
    if (i.extraDirs !== undefined) next.extraDirs = normalizeDirs(next.rootDir, i.extraDirs, warn)
    if (typeof i.pinned === 'boolean') next.pinned = i.pinned
    if (typeof i.archived === 'boolean') next.archived = i.archived
    if (i.defaultAgentId !== undefined) next.defaultAgentId = typeof i.defaultAgentId === 'string' && i.defaultAgentId ? i.defaultAgentId : undefined
    d.store.upsert(next)
    return next
  })

  d.handle('project:remove', (_e, id) => {
    const p = projectOf(id)
    // 会话不删：只把归属清空 → 界面落到「未归类」；原项目里的手动排序不再适用，一并清掉
    for (const s of d.sessions.list()) {
      if (s.projectId !== p.id) continue
      if (d.setSessionProject) d.setSessionProject(s.id, null)
      else {
        const next = { ...s }
        delete next.projectId
        delete next.sortOrder
        d.sessions.upsert(next)
      }
    }
    d.store.remove(p.id)
    d.log?.('info', 'project removed', { id: p.id })
    return { ok: true }
  })

  /** 会话改归属：只动 projectId，不动 workDir（会话的工作目录是它自己的） */
  d.handle('project:setSessionProject', (_e, sessionId, projectId) => {
    const sid = str(sessionId, tk('arg|会话 id'))
    const s = d.sessions.list().find((x) => x.id === sid)
    if (!s) throw new Error(tr('会话不存在：{id}', { id: sid }))
    const pid = projectId === null || projectId === undefined || projectId === '' ? undefined : str(projectId, tk('arg|项目 id'))
    if (pid && !d.store.get(pid)) throw new Error(tr('项目不存在：{id}', { id: pid }))
    if (d.setSessionProject) d.setSessionProject(sid, pid ?? null)
    else d.sessions.upsert({ ...s, projectId: pid })
    if (pid) d.store.touch(pid, now().toISOString())
    return { ok: true }
  })

  d.handle('project:progress', (_e, id, n) => d.progress.recent(projectOf(id).id, typeof n === 'number' ? n : 20))
  d.handle('project:clearProgress', (_e, id) => { d.progress.clear(projectOf(id).id); return { ok: true } })

  return { views }
}
