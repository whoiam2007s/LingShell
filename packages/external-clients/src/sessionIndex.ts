// 外部会话索引：扫描客户端 JSONL 文件、有界读头部生成元数据、按 stat 指纹增量缓存、
// 可选 fs.watch 通知变化；详情流式解析并做 LRU 缓存。
import { watch as fsWatch, type FSWatcher } from 'node:fs'
import { rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type {
  ExternalSessionDetail,
  ExternalSessionQuery,
  ExternalSessionSummary,
} from '@lingshell/shared'
import type { ExternalAdapter, ExternalSessionFileInfo } from './adapters/types.js'
import { findJsonlFiles, isDirectory, readJsonFile, stripJsonlExt, writeJsonAtomic } from './fsUtil.js'

interface CacheEntry {
  size: number
  mtimeMs: number
  summary: ExternalSessionSummary
}

interface CacheFile {
  version: 5
  entries: Record<string, CacheEntry>
}

interface SessionGroup {
  summary: ExternalSessionSummary
  files: ExternalSessionFileInfo[]
  signature: string
}

export interface SessionIndexOptions {
  platform: string
  adapter: ExternalAdapter
  dataDir: string
  cacheFile: string
  onChanged?: (platform: string, reason: 'watch' | 'refresh' | 'run') => void
}

const DETAIL_LRU_MAX_ENTRIES = 8
const DETAIL_LRU_MAX_BYTES = 64 * 1024 * 1024

function rootsOf(platform: string, dataDir: string): string[] {
  if (platform === 'claude') {
    if (basename(dataDir) === 'projects') return [dataDir]
    return [join(dataDir, 'projects')]
  }
  if (platform === 'codex') {
    if (basename(dataDir) === 'sessions') return [dataDir, join(dataDir, 'archived_sessions')]
    return [join(dataDir, 'sessions'), join(dataDir, 'archived_sessions')]
  }
  return [dataDir]
}

export class ExternalSessionIndex {
  private adapter: ExternalAdapter
  private platform: string
  private dataDir: string
  private cacheFile: string
  private onChanged?: SessionIndexOptions['onChanged']
  private cache = new Map<string, CacheEntry>()
  private groups = new Map<string, SessionGroup>()
  private cacheLoaded = false
  private cacheDirty = false
  private detailCache = new Map<string, { signature: string; bytes: number; detail: ExternalSessionDetail }>()
  private detailBytes = 0
  private watchers: FSWatcher[] = []
  private watchedRoots = new Set<string>()
  private pendingWatchRoots = new Set<string>()
  private watchTimer?: ReturnType<typeof setTimeout>
  private disposed = false

  constructor(opts: SessionIndexOptions) {
    this.platform = opts.platform
    this.adapter = opts.adapter
    this.dataDir = opts.dataDir
    this.cacheFile = opts.cacheFile
    this.onChanged = opts.onChanged
  }

  setDataDir(dataDir: string): void {
    if (this.dataDir === dataDir) return
    this.dataDir = dataDir
    this.cache.clear()
    this.groups.clear()
    this.cacheLoaded = false
    this.detailCache.clear()
    this.detailBytes = 0
    this.closeWatcher()
  }

  private async ensureCache(): Promise<void> {
    if (this.cacheLoaded) return
    this.cacheLoaded = true
    const loaded = await readJsonFile<CacheFile>(this.cacheFile)
    if (!loaded || loaded.version !== 5 || !loaded.entries) return
    for (const [p, e] of Object.entries(loaded.entries)) {
      if (e && typeof e.size === 'number' && typeof e.mtimeMs === 'number' && e.summary) {
        this.cache.set(p, e)
      }
    }
  }

  private async saveCacheIfDirty(): Promise<void> {
    if (!this.cacheDirty) return
    this.cacheDirty = false
    const entries: Record<string, CacheEntry> = {}
    for (const [p, e] of this.cache) entries[p] = e
    const data: CacheFile = { version: 5, entries }
    try {
      await writeJsonAtomic(this.cacheFile, data)
    } catch {
      // 缓存写失败不影响列表读取；下次再试
      this.cacheDirty = true
    }
  }

  private async scan(): Promise<ExternalSessionSummary[]> {
    await this.ensureCache()
    const roots = rootsOf(this.platform, this.dataDir)
    // Claude Code 把子代理记录放在 <sessionId>/subagents/*.jsonl，属于父会话内部内容，
    // 由父会话 parseDetail 主动读取，不能当独立会话参与索引/分组。
    const files = await findJsonlFiles(
      roots,
      this.platform === 'claude' ? { excludeDir: (name) => name === 'subagents' } : undefined,
    )
    const seen = new Set<string>()
    let changed = false

    for (const file of files) {
      let st
      try {
        st = await stat(file)
      } catch {
        continue
      }
      if (!st.isFile()) continue
      seen.add(file)
      const old = this.cache.get(file)
      if (old && old.size === st.size && old.mtimeMs === st.mtimeMs) continue
      try {
        const fileId = stripJsonlExt(basename(file))
        const parsed = await this.adapter.readSummary(file, fileId, st.mtimeMs, st.birthtimeMs)
        const summary: ExternalSessionSummary = {
          platform: this.platform,
          id: parsed.id,
          title: parsed.title,
          ...(parsed.cwd ? { cwd: parsed.cwd } : {}),
          sourcePath: file,
          ...(parsed.createdAt !== undefined ? { createdAt: parsed.createdAt } : {}),
          updatedAt: parsed.updatedAt ?? st.mtimeMs,
          ...(parsed.model ? { model: parsed.model } : {}),
          resumable: true,
          ...(parsed.preview ? { preview: parsed.preview } : {}),
          ...(parsed.isSubagent ? { isSubagent: true } : {}),
          ...(parsed.parentId ? { parentId: parsed.parentId } : {}),
          ...(parsed.agentPath ? { agentPath: parsed.agentPath } : {}),
        }
        this.cache.set(file, { size: st.size, mtimeMs: st.mtimeMs, summary })
        changed = true
      } catch {
        // 单个坏文件不拖垮整个列表
      }
    }
    for (const key of [...this.cache.keys()]) {
      if (!seen.has(key)) {
        this.cache.delete(key)
        changed = true
      }
    }
    if (changed) {
      this.cacheDirty = true
      await this.saveCacheIfDirty()
    }
    this.rebuildGroups()
    const out = [...this.groups.values()].map((g) => g.summary)
    out.sort((a, b) => b.updatedAt - a.updatedAt || b.title.localeCompare(a.title))
    return out
  }

  /** 同一逻辑会话可能由多个物理 rollout 文件组成（Codex 分页 / 回退续写），按 id 合并成一条 */
  private rebuildGroups(): void {
    const byId = new Map<string, { file: string; entry: CacheEntry }[]>()
    for (const [file, entry] of this.cache) {
      const id = entry.summary.id || file
      const list = byId.get(id)
      if (list) list.push({ file, entry })
      else byId.set(id, [{ file, entry }])
    }
    const groups = new Map<string, SessionGroup>()
    for (const [id, list] of byId) {
      list.sort((a, b) =>
        a.entry.summary.updatedAt - b.entry.summary.updatedAt || a.file.localeCompare(b.file))
      const files: ExternalSessionFileInfo[] = list.map(({ file, entry }) => ({
        path: file,
        size: entry.size,
        mtimeMs: entry.mtimeMs,
        summary: entry.summary,
      }))
      const primary = files[files.length - 1]
      let summary = primary.summary
      if (files.length > 1 && this.adapter.mergeGroupSummary) {
        try {
          summary = this.adapter.mergeGroupSummary(files)
        } catch {
          summary = primary.summary
        }
      }
      const updatedAt = Math.max(...files.map((f) => f.summary.updatedAt))
      const createdAt = files
        .map((f) => f.summary.createdAt)
        .filter((x): x is number => typeof x === 'number')
      summary = {
        ...summary,
        platform: this.platform,
        id,
        sourcePath: primary.path,
        updatedAt,
        ...(createdAt.length ? { createdAt: Math.min(...createdAt) } : {}),
        resumable: true,
      }
      const signature = files.map((f) => `${f.path}:${f.size}:${f.mtimeMs}`).join('|')
      groups.set(id, { summary, files, signature })
    }
    this.groups = groups
  }

  async list(query?: ExternalSessionQuery): Promise<ExternalSessionSummary[]> {
    this.startWatcher()
    const all = await this.scan()
    let out = all.filter((s) => !s.isSubagent)
    if (query?.cwd) out = out.filter((s) => s.cwd === query.cwd)
    if (query?.query?.trim()) {
      const q = query.query.trim().toLowerCase()
      out = out.filter((s) =>
        s.title.toLowerCase().includes(q) ||
        (s.preview ?? '').toLowerCase().includes(q) ||
        (s.cwd ?? '').toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q))
    }
    const limit = query?.limit ?? 500
    return Number.isFinite(limit) && limit > 0 ? out.slice(0, limit) : out
  }

  async refresh(): Promise<ExternalSessionSummary[]> {
    this.startWatcher()
    for (const e of this.cache.values()) {
      // 标记失效，下次 scan 重新读头部
      e.size = -1
      e.mtimeMs = -1
    }
    this.cacheDirty = true
    const all = await this.scan()
    this.detailCache.clear()
    this.detailBytes = 0
    this.onChanged?.(this.platform, 'refresh')
    return all.filter((s) => !s.isSubagent)
  }

  async resolve(id: string): Promise<ExternalSessionSummary | undefined> {
    const all = await this.scan()
    const exact = all.find((s) => s.id === id)
    if (exact) return exact
    for (const g of this.groups.values()) {
      if (g.files.some((f) => stripJsonlExt(basename(f.path)) === id)) return g.summary
    }
    return undefined
  }

  async sourcePaths(id: string): Promise<string[]> {
    await this.scan()
    let group = this.groups.get(id)
    if (!group) {
      const summary = await this.resolve(id)
      if (!summary) return []
      group = this.groups.get(summary.id)
      if (!group) return [summary.sourcePath]
    }
    return group.files.map((f) => f.path)
  }

  async getDetail(id: string): Promise<ExternalSessionDetail> {
    const summary = await this.resolve(id)
    if (!summary) throw new Error(`找不到外部会话：${id}`)
    const group = this.groups.get(summary.id)
    const files = group?.files ?? [{
      path: summary.sourcePath,
      size: 0,
      mtimeMs: summary.updatedAt,
      summary,
    }]
    const cacheKey = `${this.platform}:${summary.id}`
    const signature = group?.signature ?? summary.sourcePath
    const hit = this.detailCache.get(cacheKey)
    if (hit && hit.signature === signature) {
      // 更新 LRU 顺序
      this.detailCache.delete(cacheKey)
      this.detailCache.set(cacheKey, hit)
      return hit.detail
    }
    let st
    try {
      st = await stat(summary.sourcePath)
    } catch {
      throw new Error(`会话文件不存在：${summary.sourcePath}`)
    }
    const allFiles: ExternalSessionFileInfo[] = [...this.cache.entries()].map(([path, entry]) => ({
      path, size: entry.size, mtimeMs: entry.mtimeMs, summary: entry.summary,
    }))
    const parsed = files.length > 1 && this.adapter.parseGroupDetail
      ? await this.adapter.parseGroupDetail(files, allFiles)
      : await this.adapter.parseDetail(summary.sourcePath, allFiles)
    const totalBytes = files.length > 1
      ? files.reduce((sum, f) => sum + f.size, 0)
      : st.size
    const large = totalBytes > 50 * 1024 * 1024
    const detail: ExternalSessionDetail = {
      platform: this.platform,
      id: summary.id,
      title: parsed.title ? summary.title || parsed.title : summary.title,
      ...(summary.cwd ?? parsed.cwd ? { cwd: summary.cwd ?? parsed.cwd } : {}),
      sourcePath: summary.sourcePath,
      ...(parsed.createdAt ?? summary.createdAt ? { createdAt: parsed.createdAt ?? summary.createdAt } : {}),
      updatedAt: summary.updatedAt,
      ...(parsed.model ?? summary.model ? { model: parsed.model ?? summary.model } : {}),
      items: parsed.items,
      warnings: parsed.warnings,
      ...(large ? { large: true } : {}),
      ...(parsed.usage ? { usage: parsed.usage } : {}),
    }
    const approxBytes = totalBytes
    if (hit) {
      this.detailCache.delete(cacheKey)
      this.detailBytes -= hit.bytes
    }
    this.detailCache.set(cacheKey, { signature, bytes: approxBytes, detail })
    this.detailBytes += approxBytes
    while (this.detailCache.size > DETAIL_LRU_MAX_ENTRIES || this.detailBytes > DETAIL_LRU_MAX_BYTES) {
      const oldest = this.detailCache.keys().next().value as string | undefined
      if (!oldest) break
      const e = this.detailCache.get(oldest)
      this.detailCache.delete(oldest)
      if (e) this.detailBytes -= e.bytes
      if (this.detailCache.size <= 1 && this.detailBytes > DETAIL_LRU_MAX_BYTES) break
    }
    return detail
  }

  private startWatcher(): void {
    if (this.disposed) return
    const roots = rootsOf(this.platform, this.dataDir).filter((r) =>
      !this.watchedRoots.has(r) && !this.pendingWatchRoots.has(r))
    for (const root of roots) {
      this.pendingWatchRoots.add(root)
      void (async () => {
        try {
          if (this.disposed || this.watchedRoots.has(root)) return
          if (!(await isDirectory(root))) return
          if (this.disposed || this.watchedRoots.has(root)) return
          if (!rootsOf(this.platform, this.dataDir).includes(root)) return
          const watcher = fsWatch(root, { recursive: true }, () => {
            if (this.watchTimer) clearTimeout(this.watchTimer)
            this.watchTimer = setTimeout(() => {
              this.onChanged?.(this.platform, 'watch')
            }, 500)
            this.watchTimer.unref?.()
          })
          watcher.on('error', () => {
            this.watchedRoots.delete(root)
            this.watchers = this.watchers.filter((w) => w !== watcher)
            try { watcher.close() } catch { /* ignore */ }
          })
          watcher.unref?.()
          this.watchers.push(watcher)
          this.watchedRoots.add(root)
        } catch {
          // 平台不支持 recursive watch 时静默降级，手动刷新仍可用
        } finally {
          this.pendingWatchRoots.delete(root)
        }
      })()
    }
  }

  private closeWatcher(): void {
    if (this.watchTimer) {
      clearTimeout(this.watchTimer)
      this.watchTimer = undefined
    }
    for (const w of this.watchers) {
      try { w.close() } catch { /* ignore */ }
    }
    this.watchers = []
    this.watchedRoots.clear()
  }

  async clear(options?: { deleteDisk?: boolean }): Promise<void> {
    this.cache.clear()
    this.groups.clear()
    this.cacheDirty = false
    this.cacheLoaded = true
    this.detailCache.clear()
    this.detailBytes = 0
    if (options?.deleteDisk !== false) {
      try { await rm(this.cacheFile, { force: true }) } catch { /* ignore */ }
    }
  }

  dispose(): void {
    this.disposed = true
    this.closeWatcher()
  }
}
