// 外部客户端主服务：平台检测、配置、会话索引、真实 CLI 协议宿主（模型 / 权限 / 交互）
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, rm, stat as statPath, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  buildExternalPromptText,
  splitExternalAttachments,
  type AppEvent,
  type ExternalCapabilities,
  type ExternalCliInfo,
  type ExternalClientsConfig,
  type ExternalClientsConfigPatch,
  type ExternalControlRequest,
  type ExternalControlResult,
  type ExternalControlState,
  type ExternalInteraction,
  type ExternalInteractionResponse,
  type ExternalModelOption,
  type ExternalPermissionRequest,
  type ExternalPlatformInfo,
  type ExternalQuotaInfo,
  type ExternalReasoningEffortRequest,
  type ExternalRunEvent,
  type ExternalSendRequest,
  type ExternalSendResult,
  type ExternalSessionDetail,
  type ExternalSessionQuery,
  type ExternalSessionSummary,
  type ExternalSessionUsage,
  type ExternalUsageRequest,
  type ExternalUsageSnapshot,
} from '@lingshell/shared'
import { getAdapter } from './adapters/index.js'
import type { ExternalAdapter } from './adapters/types.js'
import { resolveExecutable, runCli } from './cliExec.js'
import { isDirectory, readJsonFile, writeJsonAtomic } from './fsUtil.js'
import { EXTERNAL_PLATFORMS, platformDescriptor, type ExternalPlatformDescriptor } from './platforms.js'
import type { LiveEvent, LiveHost, LiveTarget } from './protocol/types.js'
import { ExternalSessionIndex } from './sessionIndex.js'

export interface ExternalClientsServiceOptions {
  /** 应用数据根目录（~/.lingshell）：只把缓存写到这里，绝不写 sessions/dsh-sessions */
  rootDir: string
  configDir: string
  cacheDir?: string
  homeDir?: string
  now?: () => number
  onEvent?: (ev: AppEvent) => void
  log?: (level: 'info' | 'warn', msg: string, data?: unknown) => void
}

interface ActiveRun {
  runId: string
  platform: string
  adapter: ExternalAdapter
  host: LiveHost
  sessionId?: string
  draftId?: string
  cwd: string
  pending: Map<string, ExternalInteraction>
  cancelled: boolean
  finished: boolean
  startedAt: number
}

interface ExternalSessionStateFile {
  version: 1
  archived: string[]
  titles?: Record<string, string>
}

interface HostEntry {
  host: LiveHost
  cliPath: string
  dataDir: string
}

const STALE_ATTACHMENT_MS = 7 * 24 * 60 * 60 * 1000
const ATTACHMENT_CACHE_MAX_BYTES = 200 * 1024 * 1024
const MAX_CONCURRENT_RUNS = 4
const CONTROL_SUPERSEDED = '切换请求已被更新的操作取代'
const NO_CAPS: ExternalCapabilities = {
  send: false,
  resume: false,
  setModel: false,
  setPermissionMode: false,
  setReasoningEffort: false,
  interactions: false,
  modelsList: false,
}

const QUOTA_CACHE_TTL_MS = 30_000
const SESSION_USAGE_CACHE_TTL_MS = 15_000

function errText(e: unknown): string {
  return String((e as Error)?.message ?? e)
}

export class ExternalClientsService {
  readonly homeDir: string
  private rootDir: string
  private configDir: string
  private cacheDir: string
  private configFile: string
  private sessionStateFile: string
  private archivedKeys?: Set<string>
  private titleOverrides?: Map<string, string>
  private sessionCacheDir: string
  private attachmentDir: string
  private onEvent?: (ev: AppEvent) => void
  private log?: ExternalClientsServiceOptions['log']
  private now: () => number
  private config?: ExternalClientsConfig
  private platformCache = new Map<string, ExternalPlatformInfo>()
  private detectedPaths = new Map<string, string>()
  private controlStates = new Map<string, ExternalControlState>()
  private controlChains = new Map<string, Promise<void>>()
  private controlSeq = new Map<string, number>()
  private indexes = new Map<string, ExternalSessionIndex>()
  private hosts = new Map<string, HostEntry>()
  private runs = new Map<string, ActiveRun>()
  private quotas = new Map<string, { value: ExternalQuotaInfo; at: number }>()
  private sessionUsages = new Map<string, { value: ExternalSessionUsage; at: number }>()
  private pendingSends = new Set<string>()
  private disposed = false
  private lastAttachmentCleanup = 0

  constructor(opts: ExternalClientsServiceOptions) {
    this.rootDir = opts.rootDir
    this.configDir = opts.configDir
    this.cacheDir = opts.cacheDir ?? join(opts.rootDir, 'cache')
    this.sessionCacheDir = join(this.cacheDir, 'external-sessions')
    this.attachmentDir = join(this.cacheDir, 'external-attachments')
    this.configFile = join(this.configDir, 'external-clients.json')
    this.sessionStateFile = join(this.configDir, 'external-session-state.json')
    this.homeDir = opts.homeDir ?? homedir()
    this.onEvent = opts.onEvent
    this.log = opts.log
    this.now = opts.now ?? (() => Date.now())
  }

  private emit(ev: AppEvent): void {
    try { this.onEvent?.(ev) } catch (e) { this.log?.('warn', 'external event emit failed', { err: String(e) }) }
  }

  private descriptor(platform: string): ExternalPlatformDescriptor {
    const d = platformDescriptor(platform)
    if (!d) throw new Error(`不支持的外部客户端平台：${platform}`)
    return d
  }

  private adapter(platform: string): ExternalAdapter {
    const a = getAdapter(platform)
    if (!a) throw new Error(`没有适配器：${platform}`)
    return a
  }

  private async ensureConfig(): Promise<ExternalClientsConfig> {
    if (this.config) return this.config
    const loaded = await readJsonFile<ExternalClientsConfig>(this.configFile)
    const cfg: ExternalClientsConfig = { platforms: {} }
    if (loaded && loaded.platforms && typeof loaded.platforms === 'object') {
      for (const [id, p] of Object.entries(loaded.platforms)) {
        if (!p || typeof p !== 'object') continue
        const clean: { cliPath?: string; dataDir?: string } = {}
        if (typeof p.cliPath === 'string' && p.cliPath.trim()) clean.cliPath = p.cliPath.trim()
        if (typeof p.dataDir === 'string' && p.dataDir.trim()) clean.dataDir = p.dataDir.trim()
        if (clean.cliPath || clean.dataDir) cfg.platforms[id] = clean
      }
    }
    this.config = cfg
    return cfg
  }

  private effectiveDataDir(descriptor: ExternalPlatformDescriptor, cfg: ExternalClientsConfig): string {
    const custom = cfg.platforms[descriptor.id]?.dataDir
    return custom?.trim() ? custom.trim() : descriptor.defaultDataDir(this.homeDir)
  }

  private hostEnv(platform: string, cfg: ExternalClientsConfig): NodeJS.ProcessEnv {
    const custom = cfg.platforms[platform]?.dataDir?.trim()
    if (!custom) return {}
    if (platform === 'claude') return { CLAUDE_CONFIG_DIR: custom }
    if (platform === 'codex') return { CODEX_HOME: custom }
    return {}
  }

  private hostLog(): (level: 'debug' | 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void {
    return (level, msg, data) => {
      this.log?.(level === 'debug' ? 'info' : level, msg, data)
    }
  }

  private async probePlatform(
    platform: string,
    exe: string,
    cfg: ExternalClientsConfig,
  ) {
    return this.adapter(platform).probe({
      cliPath: exe,
      homeDir: this.homeDir,
      env: this.hostEnv(platform, cfg),
      log: this.hostLog(),
    })
  }

  async saveConfig(patch: ExternalClientsConfigPatch): Promise<ExternalClientsConfig> {
    const cfg = await this.ensureConfig()
    const next: ExternalClientsConfig = { platforms: { ...cfg.platforms } }
    const changed: string[] = []
    for (const [id, p] of Object.entries(patch.platforms ?? {})) {
      const d = platformDescriptor(id)
      if (!d) throw new Error(`不支持的外部客户端平台：${id}`)
      const cur = { ...(next.platforms[id] ?? {}) }
      if (p && 'cliPath' in p) {
        if (p.cliPath === null || p.cliPath === undefined || !String(p.cliPath).trim()) delete cur.cliPath
        else cur.cliPath = String(p.cliPath).trim()
      }
      if (p && 'dataDir' in p) {
        if (p.dataDir === null || p.dataDir === undefined || !String(p.dataDir).trim()) delete cur.dataDir
        else cur.dataDir = String(p.dataDir).trim()
      }
      if (cur.cliPath || cur.dataDir) next.platforms[id] = cur
      else delete next.platforms[id]
      changed.push(id)
    }
    await writeJsonAtomic(this.configFile, next)
    this.config = next
    for (const id of changed) {
      this.disposeHost(id)
      this.platformCache.delete(id)
      this.detectedPaths.delete(id)
      this.clearControlStates(id)
      const idx = this.indexes.get(id)
      if (idx) {
        const d = platformDescriptor(id)
        if (d) idx.setDataDir(this.effectiveDataDir(d, next))
      }
      this.emit({ type: 'external:sessionsChanged', platform: id, reason: 'refresh' })
    }
    return next
  }

  private clearControlStates(platform: string): void {
    for (const k of [...this.controlStates.keys()]) {
      if (k.startsWith(`${platform}:`)) this.controlStates.delete(k)
    }
  }

  private disposeHost(platform: string): void {
    const entry = this.hosts.get(platform)
    if (!entry) return
    this.hosts.delete(platform)
    this.quotas.delete(platform)
    for (const k of [...this.sessionUsages.keys()]) {
      if (k.startsWith(`${platform}:`)) this.sessionUsages.delete(k)
    }
    try { entry.host.close() } catch { /* ignore */ }
  }

  private async ensureHost(platform: string, info?: ExternalPlatformInfo): Promise<LiveHost> {
    const p = info ?? await this.buildPlatformInfo(platform, false)
    if (!p.cli.found || !p.cli.path) throw new Error(p.cli.error || '未检测到 CLI')
    const cfg = await this.ensureConfig()
    const dataDir = this.effectiveDataDir(this.descriptor(platform), cfg)
    const existing = this.hosts.get(platform)
    if (existing && existing.cliPath === p.cli.path && existing.dataDir === dataDir) return existing.host
    if (existing) this.disposeHost(platform)
    const host = this.adapter(platform).createHost({
      cliPath: p.cli.path,
      homeDir: this.homeDir,
      env: this.hostEnv(platform, cfg),
      log: this.hostLog(),
    })
    this.hosts.set(platform, { host, cliPath: p.cli.path, dataDir })
    return host
  }

  private controlKey(platform: string, sessionId?: string, draftId?: string): string {
    return `${platform}:${sessionId ? `s:${sessionId}` : draftId ? `d:${draftId}` : 'default'}`
  }

  private getControlState(platform: string, sessionId?: string, draftId?: string): ExternalControlState {
    return this.controlStates.get(this.controlKey(platform, sessionId, draftId)) ?? {}
  }

  private setControlState(platform: string, sessionId: string | undefined, draftId: string | undefined, state: ExternalControlState): void {
    this.controlStates.set(this.controlKey(platform, sessionId, draftId), state)
  }

  private async buildPlatformInfo(platform: string, force: boolean): Promise<ExternalPlatformInfo> {
    if (!force) {
      const cached = this.platformCache.get(platform)
      if (cached) return cached
    }
    const d = this.descriptor(platform)
    const adapter = this.adapter(platform)
    const cfg = await this.ensureConfig()
    const custom = cfg.platforms[platform] ?? {}
    const dataDir = this.effectiveDataDir(d, cfg)
    const dataDirExists = await isDirectory(dataDir)

    const command = custom.cliPath?.trim() || d.defaultCli
    const exe = resolveExecutable(command)
    let cli: ExternalCliInfo
    let probe: Awaited<ReturnType<ExternalAdapter['probe']>> | undefined
    if (!exe) {
      cli = { found: false, error: `未找到 ${command}` }
    } else {
      const ver = await runCli(exe, ['--version'], { timeoutMs: 5000, cwd: this.homeDir, env: this.hostEnv(platform, cfg) })
      if (ver.error || ver.code === null) {
        cli = { found: false, error: ver.error ?? '执行 --version 失败' }
      } else {
        const version = (ver.stdout || ver.stderr).split(/\r?\n/).map((s) => s.trim()).find(Boolean)
        cli = { found: true, path: exe, ...(version ? { version } : {}) }
        this.detectedPaths.set(platform, exe)
        probe = await this.probePlatform(platform, exe, cfg).catch((e) => ({
          capabilities: NO_CAPS,
          models: [] as ExternalModelOption[],
          error: errText(e),
        }))
      }
    }

    const found = cli.found
    const rawCaps = probe?.capabilities ?? NO_CAPS
    const models = probe?.models ?? []
    const modelsAvailable = models.length > 0
    const capabilities: ExternalCapabilities = {
      send: found && rawCaps.send === true,
      resume: found && rawCaps.resume === true,
      setModel: found && rawCaps.setModel === true && modelsAvailable,
      setPermissionMode: found && rawCaps.setPermissionMode === true,
      setReasoningEffort: found && rawCaps.setReasoningEffort === true && modelsAvailable,
      interactions: found && rawCaps.interactions === true,
      modelsList: found && rawCaps.modelsList === true && modelsAvailable,
    }

    let modelsError: string | undefined
    if (!found) modelsError = '未检测到 CLI'
    else if (!modelsAvailable) {
      modelsError = probe?.modelsError ?? probe?.error ?? 'CLI 未返回模型列表'
    }

    const permissions = adapter.permissions().map((p) => {
      if (!p.supported) return p
      if (!found) {
        return { ...p, supported: false, reason: '未检测到 CLI' }
      }
      if (!capabilities.setPermissionMode) {
        return {
          ...p,
          supported: false,
          reason: probe?.error ?? '当前 CLI 的协议不支持在对话中切换执行模式',
        }
      }
      return p
    })

    const info: ExternalPlatformInfo = {
      id: platform,
      label: d.label,
      dataDir,
      dataDirExists,
      cli,
      modelsAvailable,
      models,
      ...(modelsError ? { modelsError } : {}),
      permissions,
      capabilities,
      config: {
        ...(custom.cliPath ? { cliPath: custom.cliPath } : {}),
        ...(custom.dataDir ? { dataDir: custom.dataDir } : {}),
      },
      control: this.getControlState(platform),
    }
    this.platformCache.set(platform, info)
    return info
  }

  async platforms(force = false): Promise<ExternalPlatformInfo[]> {
    return Promise.all(EXTERNAL_PLATFORMS.map((p) => this.buildPlatformInfo(p.id, force)))
  }

  async diagnose(platforms?: string[]): Promise<ExternalPlatformInfo[]> {
    const ids = platforms?.length ? platforms : EXTERNAL_PLATFORMS.map((p) => p.id)
    for (const id of ids) {
      this.descriptor(id)
      this.platformCache.delete(id)
      this.detectedPaths.delete(id)
    }
    return Promise.all(ids.map((id) => this.buildPlatformInfo(id, true)))
  }

  async refreshModels(platform: string): Promise<ExternalPlatformInfo> {
    this.platformCache.delete(platform)
    this.detectedPaths.delete(platform)
    return this.buildPlatformInfo(platform, true)
  }

  private async getIndex(platform: string): Promise<ExternalSessionIndex> {
    const d = this.descriptor(platform)
    const adapter = this.adapter(platform)
    const cfg = await this.ensureConfig()
    const dataDir = this.effectiveDataDir(d, cfg)
    let idx = this.indexes.get(platform)
    if (!idx) {
      idx = new ExternalSessionIndex({
        platform,
        adapter,
        dataDir,
        cacheFile: join(this.sessionCacheDir, `${platform}.json`),
        onChanged: (p, reason) => {
          if (reason === 'watch' || reason === 'refresh') {
            this.emit({ type: 'external:sessionsChanged', platform: p, reason })
          }
        },
      })
      this.indexes.set(platform, idx)
    } else {
      idx.setDataDir(dataDir)
    }
    return idx
  }

  private async ensureSessionState(): Promise<Set<string>> {
    if (this.archivedKeys && this.titleOverrides) return this.archivedKeys
    const archived = new Set<string>()
    const titles = new Map<string, string>()
    const loaded = await readJsonFile<ExternalSessionStateFile>(this.sessionStateFile)
    if (loaded && loaded.version === 1) {
      if (Array.isArray(loaded.archived)) {
        for (const key of loaded.archived) if (typeof key === 'string' && key) archived.add(key)
      }
      if (loaded.titles && typeof loaded.titles === 'object' && !Array.isArray(loaded.titles)) {
        for (const [key, title] of Object.entries(loaded.titles)) {
          if (typeof title === 'string' && title.trim()) titles.set(key, title.trim())
        }
      }
    }
    this.archivedKeys = archived
    this.titleOverrides = titles
    return archived
  }

  private async saveSessionState(): Promise<void> {
    const titles = Object.fromEntries(this.titleOverrides ?? [])
    const state: ExternalSessionStateFile = {
      version: 1,
      archived: [...(this.archivedKeys ?? [])].sort(),
      ...(Object.keys(titles).length ? { titles } : {}),
    }
    await writeJsonAtomic(this.sessionStateFile, state)
  }

  private applySessionMeta(platform: string, summary: ExternalSessionSummary): ExternalSessionSummary {
    const key = `${platform}:${summary.id}`
    const title = this.titleOverrides?.get(key)
    return {
      ...summary,
      ...(title ? { title } : {}),
      ...(this.archivedKeys?.has(key) ? { archived: true } : {}),
    }
  }

  async listSessions(platform: string, query?: ExternalSessionQuery): Promise<ExternalSessionSummary[]> {
    const idx = await this.getIndex(platform)
    await this.ensureSessionState()
    const list = await idx.list(query)
    return list.map((s) => this.applySessionMeta(platform, s))
  }

  async setArchived(platform: string, ids: string[], archived: boolean): Promise<void> {
    this.descriptor(platform)
    const keys = await this.ensureSessionState()
    let changed = false
    for (const id of ids) {
      const key = `${platform}:${id}`
      if (archived) {
        if (!keys.has(key)) { keys.add(key); changed = true }
      } else if (keys.delete(key)) {
        changed = true
      }
    }
    if (!changed) return
    await this.saveSessionState()
    this.emit({ type: 'external:sessionsChanged', platform, reason: 'refresh' })
  }

  async deleteSessions(platform: string, ids: string[]): Promise<void> {
    this.descriptor(platform)
    const idx = await this.getIndex(platform)
    const targets: ExternalSessionSummary[] = []
    for (const id of ids) {
      if (this.activeRunBlocks(platform, id) || this.pendingSendBlocks(platform, id)) {
        throw new Error('当前会话有正在运行的请求，请先停止或等待完成')
      }
      const summary = await idx.resolve(id)
      if (summary) targets.push(summary)
    }
    if (!targets.length) return
    const state = await this.ensureSessionState()
    for (const summary of targets) {
      const paths = await idx.sourcePaths(summary.id)
      for (const p of paths.length ? paths : [summary.sourcePath]) {
        await rm(p, { force: true })
      }
      const key = `${platform}:${summary.id}`
      state.delete(key)
      this.titleOverrides?.delete(key)
      this.sessionUsages.delete(this.usageKey(platform, summary.id))
      for (const ck of [...this.controlStates.keys()]) {
        if (ck === this.controlKey(platform, summary.id)) this.controlStates.delete(ck)
      }
    }
    await this.saveSessionState()
    await idx.refresh()
  }

  async getSession(platform: string, id: string): Promise<ExternalSessionDetail> {
    const idx = await this.getIndex(platform)
    const detail = await idx.getDetail(id)
    await this.ensureSessionState()
    const title = this.titleOverrides?.get(`${platform}:${detail.id}`)
    return title ? { ...detail, title } : detail
  }

  async renameSession(platform: string, id: string, title: string): Promise<void> {
    this.descriptor(platform)
    const idx = await this.getIndex(platform)
    const summary = await idx.resolve(id)
    if (!summary) throw new Error(`找不到外部会话：${id}`)
    const next = title.trim()
    if (!next) throw new Error('会话标题不能为空')
    await this.ensureSessionState()
    const key = `${platform}:${summary.id}`
    if (this.titleOverrides!.get(key) === next) return
    this.titleOverrides!.set(key, next)
    await this.saveSessionState()
    this.emit({ type: 'external:sessionsChanged', platform, reason: 'refresh' })
  }

  async refresh(platform: string): Promise<ExternalSessionSummary[]> {
    const idx = await this.getIndex(platform)
    const list = await idx.refresh()
    await this.ensureSessionState()
    return list.map((s) => this.applySessionMeta(platform, s))
  }

  async clearCache(platform?: string): Promise<void> {
    const ids = platform ? [platform] : EXTERNAL_PLATFORMS.map((p) => p.id)
    for (const id of ids) {
      this.descriptor(id)
      const idx = this.indexes.get(id)
      if (idx) await idx.clear({ deleteDisk: true })
      else {
        try { await rm(join(this.sessionCacheDir, `${id}.json`), { force: true }) } catch { /* ignore */ }
      }
      this.emit({ type: 'external:sessionsChanged', platform: id, reason: 'cache' })
    }
  }

  private activeRunBlocks(platform: string, sessionId?: string, draftId?: string, cwd?: string): ActiveRun | undefined {
    for (const r of this.runs.values()) {
      if (r.platform !== platform || r.finished) continue
      if (sessionId && r.sessionId === sessionId) return r
      if (draftId && r.draftId === draftId) return r
      if (!sessionId && !draftId && cwd && r.cwd === cwd) return r
    }
    return undefined
  }

  private sendTargetKey(platform: string, sessionId?: string, draftId?: string, cwd?: string): string {
    return `${platform}:${sessionId ? `s:${sessionId}` : draftId ? `d:${draftId}` : `c:${cwd ?? ''}`}`
  }

  private pendingSendBlocks(platform: string, sessionId?: string, draftId?: string, cwd?: string): boolean {
    return this.pendingSends.has(this.sendTargetKey(platform, sessionId, draftId, cwd))
  }

  /** 同一目标的控制动作串行执行并按序号丢弃过期结果（只接受最新一次切换） */
  private async queueControl(
    platform: string,
    req: { sessionId?: string; draftId?: string },
    task: (seq: number, key: string, state: ExternalControlState) => Promise<ExternalControlResult>,
  ): Promise<ExternalControlResult> {
    const key = this.controlKey(platform, req.sessionId, req.draftId)
    const seq = (this.controlSeq.get(key) ?? 0) + 1
    this.controlSeq.set(key, seq)
    const prev = this.controlChains.get(key) ?? Promise.resolve()
    const p = prev.catch(() => undefined).then(async () => {
      const state: ExternalControlState = { ...this.getControlState(platform, req.sessionId, req.draftId) }
      if (this.controlSeq.get(key) !== seq) return { ok: false, state, error: CONTROL_SUPERSEDED }
      return task(seq, key, state)
    })
    const tail = p.then(() => undefined, () => undefined)
    this.controlChains.set(key, tail)
    try {
      return await p
    } finally {
      if (this.controlChains.get(key) === tail) this.controlChains.delete(key)
    }
  }

  /** 历史会话始终以索引里的 cwd 为准，防止 UI 切换瞬间/旧详情把别的目录带进来 */
  private async resolveRequestCwd(
    platform: string,
    req: { sessionId?: string; draftId?: string; cwd?: string },
  ): Promise<string | undefined> {
    if (req.sessionId) {
      try {
        const idx = await this.getIndex(platform)
        const sum = await idx.resolve(req.sessionId)
        if (sum?.cwd) return sum.cwd
      } catch {
        /* 索引暂时不可用时退回请求里的 cwd */
      }
    }
    const cwd = req.cwd?.trim()
    if (cwd && await isDirectory(cwd)) return cwd
    return undefined
  }

  private async resolveTarget(platform: string, req: { sessionId?: string; draftId?: string; cwd?: string }): Promise<LiveTarget> {
    const cwd = (await this.resolveRequestCwd(platform, req)) ?? this.homeDir
    return {
      cwd,
      ...(req.sessionId ? { sessionId: req.sessionId } : {}),
      ...(req.draftId ? { draftId: req.draftId } : {}),
    }
  }

  private commitControlState(
    platform: string,
    req: { sessionId?: string; draftId?: string; mode?: string },
    state: ExternalControlState,
  ): void {
    this.setControlState(platform, req.sessionId, req.draftId, state)
    this.emit({
      type: 'external:controlStateChanged',
      platform,
      ...(req.sessionId ? { sessionId: req.sessionId } : {}),
      ...(req.draftId ? { draftId: req.draftId } : {}),
      state,
    })
  }

  async setModel(req: ExternalControlRequest): Promise<ExternalControlResult> {
    const platform = req.platform
    return this.queueControl(platform, req, async (seq, _key, state) => {
      const fail = (error: string): ExternalControlResult => ({ ok: false, state, error })
      const info = await this.buildPlatformInfo(platform, false)
      if (!info.cli.found || !info.cli.path) return fail(info.cli.error || '未检测到 CLI')
      if (!info.capabilities.setModel) return fail('当前 CLI 协议不支持直接切换模型')
      if (!info.modelsAvailable || !info.models.length) return fail(info.modelsError || '当前 CLI 未提供模型列表，无法切换模型')
      if (!info.models.some((m) => m.id === req.model)) return fail('该模型不在 CLI 返回的模型列表中')
      const blocked = this.activeRunBlocks(platform, req.sessionId, req.draftId, req.cwd)
        || this.pendingSendBlocks(platform, req.sessionId, req.draftId, req.cwd)
      if (blocked) return fail('当前会话有正在运行或等待交互的请求，请先停止或等待完成')
      try {
        const host = await this.ensureHost(platform, info)
        const target = await this.resolveTarget(platform, req)
        const r = await host.setModel(target, req.model, info.models)
        if (this.controlSeq.get(this.controlKey(platform, req.sessionId, req.draftId)) !== seq) {
          return fail(CONTROL_SUPERSEDED)
        }
        if (!r.ok) return fail(r.error || 'CLI 切换模型失败')
        const next: ExternalControlState = { ...state, ...r.state, model: r.state.model ?? req.model }
        this.commitControlState(platform, req, next)
        return { ok: true, state: next }
      } catch (e) {
        return fail(errText(e))
      }
    })
  }

  async setPermissionMode(req: ExternalPermissionRequest): Promise<ExternalControlResult> {
    const platform = req.platform
    return this.queueControl(platform, req, async (seq, _key, state) => {
      const fail = (error: string): ExternalControlResult => ({ ok: false, state, error })
      const info = await this.buildPlatformInfo(platform, false)
      if (!info.cli.found || !info.cli.path) return fail(info.cli.error || '未检测到 CLI')
      const mode = info.permissions.find((p) => p.id === req.mode)
      if (!mode) return fail('不支持该执行模式')
      if (!mode.supported) return fail(mode.reason || '当前 CLI 协议不支持切换该执行模式')
      if (!info.capabilities.setPermissionMode) return fail('当前 CLI 协议不支持直接切换执行模式')
      if (mode.needsRiskAck && req.riskAck !== true) return fail('该模式风险较高，需要先确认风险后才能切换')
      const blocked = this.activeRunBlocks(platform, req.sessionId, req.draftId, req.cwd)
        || this.pendingSendBlocks(platform, req.sessionId, req.draftId, req.cwd)
      if (blocked) return fail('当前会话有正在运行或等待交互的请求，请先停止或等待完成')
      try {
        const host = await this.ensureHost(platform, info)
        const target = await this.resolveTarget(platform, req)
        const r = await host.setPermissionMode(target, req.mode, mode)
        if (this.controlSeq.get(this.controlKey(platform, req.sessionId, req.draftId)) !== seq) {
          return fail(CONTROL_SUPERSEDED)
        }
        if (!r.ok) return fail(r.error || 'CLI 切换执行模式失败')
        const next: ExternalControlState = {
          ...state,
          ...r.state,
          permissionMode: r.state.permissionMode ?? req.mode,
        }
        this.commitControlState(platform, req, next)
        return { ok: true, state: next }
      } catch (e) {
        return fail(errText(e))
      }
    })
  }

  async setReasoningEffort(req: ExternalReasoningEffortRequest): Promise<ExternalControlResult> {
    const platform = req.platform
    return this.queueControl(platform, req, async (seq, _key, state) => {
      const fail = (error: string): ExternalControlResult => ({ ok: false, state, error })
      const info = await this.buildPlatformInfo(platform, false)
      if (!info.cli.found || !info.cli.path) return fail(info.cli.error || '未检测到 CLI')
      if (!info.capabilities.setReasoningEffort) return fail('当前 CLI 协议不支持直接切换思考等级')
      if (!info.modelsAvailable || !info.models.length) return fail(info.modelsError || '当前 CLI 未提供模型列表，无法切换思考等级')
      const currentModel = state.model ?? info.models.find((m) => m.isDefault)?.id
      const modelOption = info.models.find((m) => m.id === currentModel)
      const efforts = modelOption?.reasoningEfforts ?? []
      if (!modelOption || !efforts.length) return fail('当前模型不支持调整思考等级')
      if (!efforts.some((e) => e.id === req.effort)) return fail('该思考等级不在当前模型支持的范围内')
      const blocked = this.activeRunBlocks(platform, req.sessionId, req.draftId, req.cwd)
        || this.pendingSendBlocks(platform, req.sessionId, req.draftId, req.cwd)
      if (blocked) return fail('当前会话有正在运行或等待交互的请求，请先停止或等待完成')
      try {
        const host = await this.ensureHost(platform, info)
        const target = await this.resolveTarget(platform, req)
        const r = await host.setReasoningEffort(target, req.effort, info.models)
        if (this.controlSeq.get(this.controlKey(platform, req.sessionId, req.draftId)) !== seq) {
          return fail(CONTROL_SUPERSEDED)
        }
        if (!r.ok) return fail(r.error || 'CLI 切换思考等级失败')
        const next: ExternalControlState = {
          ...state,
          ...r.state,
          ...(currentModel ? { model: r.state.model ?? currentModel } : {}),
          reasoningEffort: r.state.reasoningEffort ?? req.effort,
        }
        this.commitControlState(platform, req, next)
        return { ok: true, state: next }
      } catch (e) {
        return fail(errText(e))
      }
    })
  }

  private usageKey(platform: string, sessionId: string): string {
    return `${platform}:${sessionId}`
  }

  async getUsage(req: ExternalUsageRequest): Promise<ExternalUsageSnapshot> {
    const platform = req.platform
    const info = await this.buildPlatformInfo(platform, false)
    if (!info.cli.found || !info.cli.path) throw new Error(info.cli.error || '未检测到 CLI')
    const now = this.now()
    const cachedQuota = this.quotas.get(platform)
    const quotaFresh = cachedQuota && now - cachedQuota.at <= QUOTA_CACHE_TTL_MS
    const cachedSession = req.sessionId ? this.sessionUsages.get(this.usageKey(platform, req.sessionId)) : undefined
    const sessionFresh = cachedSession && now - cachedSession.at <= SESSION_USAGE_CACHE_TTL_MS
    if (!req.refresh && quotaFresh && (!req.sessionId || sessionFresh)) {
      return {
        platform,
        ...(req.sessionId ? { sessionId: req.sessionId } : {}),
        ...(req.draftId ? { draftId: req.draftId } : {}),
        ...(cachedQuota ? { quota: cachedQuota.value } : {}),
        ...(cachedSession ? { session: cachedSession.value } : {}),
        updatedAt: now,
      }
    }
    const cwd = (await this.resolveRequestCwd(platform, req)) ?? this.homeDir
    const target: LiveTarget = {
      cwd,
      ...(req.sessionId ? { sessionId: req.sessionId } : {}),
      ...(req.draftId ? { draftId: req.draftId } : {}),
    }
    try {
      const host = await this.ensureHost(platform, info)
      const raw = await host.getUsage(target)
      const at = this.now()
      if (raw.quota) this.quotas.set(platform, { value: raw.quota, at })
      const quota = raw.quota ?? this.quotas.get(platform)?.value
      let session = raw.session
      if (session && req.sessionId) {
        const key = this.usageKey(platform, req.sessionId)
        const prev = this.sessionUsages.get(key)?.value
        session = prev ? { ...prev, ...session } : session
        this.sessionUsages.set(key, { value: session, at })
      }
      return {
        platform,
        ...(req.sessionId ? { sessionId: req.sessionId } : {}),
        ...(req.draftId ? { draftId: req.draftId } : {}),
        ...(quota ? { quota } : {}),
        ...(session ? { session } : {}),
        updatedAt: at,
      }
    } catch (e) {
      const quota = cachedQuota?.value
      const session = cachedSession?.value
      return {
        platform,
        ...(req.sessionId ? { sessionId: req.sessionId } : {}),
        ...(req.draftId ? { draftId: req.draftId } : {}),
        ...(quota ? { quota } : {}),
        ...(session ? { session } : {}),
        error: errText(e),
        updatedAt: this.now(),
      }
    }
  }

  private async cleanOldAttachments(): Promise<void> {
    const now = this.now()
    if (now - this.lastAttachmentCleanup < 60_000) return
    this.lastAttachmentCleanup = now
    try {
      const entries = await readdir(this.attachmentDir, { withFileTypes: true }).catch(() => [])
      const keep: { path: string; size: number; mtimeMs: number }[] = []
      for (const e of entries) {
        const p = join(this.attachmentDir, e.name)
        const st = await statPath(p).catch(() => undefined)
        if (!st) continue
        if (now - st.mtimeMs > STALE_ATTACHMENT_MS) {
          await rm(p, { recursive: true, force: true }).catch(() => {})
          continue
        }
        if (e.isFile()) keep.push({ path: p, size: st.size, mtimeMs: st.mtimeMs })
      }
      keep.sort((a, b) => b.mtimeMs - a.mtimeMs)
      let total = 0
      for (const f of keep) {
        total += f.size
        if (total > ATTACHMENT_CACHE_MAX_BYTES) await rm(f.path, { force: true }).catch(() => {})
      }
    } catch { /* 清理失败不影响使用 */ }
  }

  async send(req: ExternalSendRequest): Promise<ExternalSendResult> {
    const platform = req.platform
    const d = this.descriptor(platform)
    const info = await this.buildPlatformInfo(platform, false)
    if (!info.cli.found || !info.cli.path) throw new Error(info.cli.error || `未检测到 ${d.label} CLI`)
    if (!info.capabilities.send) throw new Error(`当前 ${d.label} CLI 的协议不可用，无法在对话中发送`)

    const idx = await this.getIndex(platform)
    const sessionId = req.sessionId?.trim() || undefined
    let cwd = req.cwd?.trim() || undefined
    if (sessionId) {
      const sum = await idx.resolve(sessionId)
      if (!sum) throw new Error(`找不到外部会话：${sessionId}`)
      if (sum.cwd) cwd = sum.cwd
    }
    if (!cwd) cwd = this.homeDir
    if (!(await isDirectory(cwd))) throw new Error(`工作目录不存在：${cwd}`)

    const draftId = req.draftId?.trim() || (sessionId ? undefined : `draft_${randomBytes(3).toString('hex')}`)
    const text = (req.text ?? '').trim()
    if (!text && !(req.attachments?.length) && !(req.termBlocks?.length) && !(req.skills?.length)) {
      throw new Error('消息内容为空')
    }
    const targetKey = this.sendTargetKey(platform, sessionId, draftId, cwd)
    const blocked = this.activeRunBlocks(platform, sessionId, draftId, cwd)
    if (blocked || this.pendingSends.has(targetKey)) {
      throw new Error('当前会话有正在运行或等待交互的请求，请等待完成或先停止')
    }
    if (this.runs.size + this.pendingSends.size >= MAX_CONCURRENT_RUNS) {
      throw new Error(`同时运行的外部客户端任务已达上限（${MAX_CONCURRENT_RUNS}），请等待其他会话完成或先停止`)
    }
    this.pendingSends.add(targetKey)
    const runId = `ext_${randomBytes(4).toString('hex')}`
    let host: LiveHost
    let prompt: string
    try {
      const { contexts, paths, images } = splitExternalAttachments(req.attachments)
      if (images.length) {
        await this.cleanOldAttachments()
        await mkdir(this.attachmentDir, { recursive: true })
        const extByMedia: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' }
        for (const img of images) {
          const buf = Buffer.from(img.data, 'base64')
          if (!buf.length) throw new Error(`图片内容为空：${img.name}`)
          const rawExt = (img.name.match(/\.[A-Za-z0-9]{1,8}$/)?.[0] ?? '').toLowerCase()
          const ext = /\.(png|jpe?g|webp|gif)$/.test(rawExt) ? rawExt : (extByMedia[img.mediaType] ?? '.png')
          const hash = createHash('sha256').update(buf).digest('hex').slice(0, 32)
          const filePath = join(this.attachmentDir, `${hash}${ext}`)
          if (!existsSync(filePath)) await writeFile(filePath, buf)
          paths.push({ kind: 'file', path: filePath })
        }
      }
      prompt = buildExternalPromptText({
        text,
        skills: req.skills?.filter((s) => s.name?.trim()),
        contexts,
        termBlocks: req.termBlocks,
        paths,
        platform: process.platform,
      })
      if (!prompt.trim()) throw new Error('消息内容为空')
      host = await this.ensureHost(platform, info)
    } catch (e) {
      this.pendingSends.delete(targetKey)
      throw e
    }

    const run: ActiveRun = {
      runId,
      platform,
      adapter: this.adapter(platform),
      host,
      ...(sessionId ? { sessionId } : {}),
      ...(draftId ? { draftId } : {}),
      cwd,
      pending: new Map(),
      cancelled: false,
      finished: false,
      startedAt: this.now(),
    }
    this.runs.set(runId, run)
    this.pendingSends.delete(targetKey)
    this.emit({
      type: 'external:runEvent',
      event: { type: 'started', runId, platform, ...(sessionId ? { sessionId } : {}), ...(draftId ? { draftId } : {}), cwd, at: this.now() },
    })
    this.emit({ type: 'external:runEvent', event: { type: 'status', runId, status: 'running', at: this.now() } })

    const finish = (ev: ExternalRunEvent): void => {
      if (run.finished) return
      run.finished = true
      run.pending.clear()
      this.runs.delete(runId)
      this.emit({ type: 'external:runEvent', event: ev })
      if (ev.type === 'completed') {
        if (run.sessionId && run.draftId) {
          const draftState = this.getControlState(platform, undefined, run.draftId)
          if (Object.keys(draftState).length) {
            this.setControlState(platform, run.sessionId, undefined, draftState)
            this.emit({ type: 'external:controlStateChanged', platform, sessionId: run.sessionId, state: draftState })
          }
        }
        this.emit({ type: 'external:sessionsChanged', platform, reason: 'run' })
      }
    }

    const emitLive = (ev: LiveEvent): void => {
      if (run.finished) return
      if (ev.type === 'meta') {
        if (ev.sessionId) run.sessionId = ev.sessionId
        if (ev.cwd) run.cwd = ev.cwd
        if (ev.sessionId && run.draftId) {
          const draftState = this.getControlState(platform, undefined, run.draftId)
          if (Object.keys(draftState).length) {
            this.setControlState(platform, run.sessionId, undefined, draftState)
          }
        }
        return
      }
      if (ev.type === 'control') {
        const state: ExternalControlState = { ...ev.state }
        if (run.sessionId) this.setControlState(platform, run.sessionId, undefined, state)
        if (run.draftId) this.setControlState(platform, undefined, run.draftId, state)
        this.emit({
          type: 'external:controlStateChanged',
          platform,
          ...(run.sessionId ? { sessionId: run.sessionId } : {}),
          ...(run.draftId ? { draftId: run.draftId } : {}),
          state,
        })
        return
      }
      if (ev.type === 'usage') {
        const at = this.now()
        if (ev.quota) this.quotas.set(platform, { value: ev.quota, at })
        const quota = ev.quota ?? this.quotas.get(platform)?.value
        const sessionKey = run.sessionId ? this.usageKey(platform, run.sessionId) : undefined
        const cachedSession = sessionKey ? this.sessionUsages.get(sessionKey)?.value : undefined
        let session = ev.session ?? cachedSession
        if (ev.session && sessionKey) {
          const prev = cachedSession
          session = prev ? { ...prev, ...ev.session } : ev.session
          this.sessionUsages.set(sessionKey, { value: session, at })
        }
        const snapshot: ExternalUsageSnapshot = {
          platform,
          ...(run.sessionId ? { sessionId: run.sessionId } : {}),
          ...(run.draftId ? { draftId: run.draftId } : {}),
          ...(quota ? { quota } : {}),
          ...(session ? { session } : {}),
          updatedAt: at,
        }
        this.emit({
          type: 'external:usageChanged',
          platform,
          ...(run.sessionId ? { sessionId: run.sessionId } : {}),
          ...(run.draftId ? { draftId: run.draftId } : {}),
          snapshot,
        })
        return
      }
      if (ev.type === 'status') {
        this.emit({
          type: 'external:runEvent',
          event: { type: 'status', runId, status: ev.status, ...(ev.message ? { message: ev.message } : {}), at: this.now() },
        })
        return
      }
      if (ev.type === 'delta') {
        this.emit({
          type: 'external:runEvent',
          event: { type: 'delta', runId, itemId: ev.itemId, kind: ev.kind, text: ev.text, ...(ev.parentId ? { parentId: ev.parentId } : {}), at: this.now() },
        })
        return
      }
      if (ev.type === 'item') {
        this.emit({ type: 'external:runEvent', event: { type: 'item', runId, item: ev.item, at: this.now() } })
        return
      }
      if (ev.type === 'interaction') {
        run.pending.set(ev.interaction.id, ev.interaction)
        this.emit({ type: 'external:runEvent', event: { type: 'interaction', runId, interaction: ev.interaction, at: this.now() } })
        return
      }
      if (ev.type === 'interactionResolved') {
        run.pending.delete(ev.interactionId)
        this.emit({
          type: 'external:runEvent',
          event: {
            type: 'interactionResolved',
            runId,
            interactionId: ev.interactionId,
            ...(ev.decision ? { decision: ev.decision } : {}),
            at: this.now(),
          },
        })
        return
      }
      if (ev.type === 'completed') {
        if (ev.sessionId) run.sessionId = ev.sessionId
        finish({
          type: 'completed',
          runId,
          ...(run.sessionId ? { sessionId: run.sessionId } : {}),
          at: this.now(),
        })
        return
      }
      if (ev.type === 'failed') {
        finish({ type: 'failed', runId, error: ev.error, at: this.now() })
        return
      }
      if (ev.type === 'cancelled') {
        finish({ type: 'cancelled', runId, at: this.now() })
      }
    }

    const target: LiveTarget = {
      cwd,
      ...(sessionId ? { sessionId } : {}),
      ...(draftId ? { draftId } : {}),
    }
    try {
      await host.send(target, prompt, runId, emitLive)
    } catch (e) {
      const message = errText(e)
      if (!run.finished) finish({ type: 'failed', runId, error: message, at: this.now() })
      throw new Error(message, { cause: e })
    }

    return {
      runId,
      platform,
      ...(run.sessionId && !sessionId ? { sessionId: run.sessionId } : sessionId ? { sessionId } : {}),
      ...(draftId ? { draftId } : {}),
      cwd,
    }
  }

  async cancel(runId: string): Promise<void> {
    const run = this.runs.get(runId)
    if (!run || run.finished) return
    run.cancelled = true
    run.pending.clear()
    const host = run.host
    const done = host.cancel(runId).catch((e) => {
      this.log?.('warn', 'external run cancel failed', { platform: run.platform, runId, err: errText(e) })
    })
    if (!run.finished) {
      run.finished = true
      this.runs.delete(runId)
      this.emit({ type: 'external:runEvent', event: { type: 'cancelled', runId, at: this.now() } })
    }
    await done
  }

  async respondInteraction(runId: string, response: ExternalInteractionResponse): Promise<void> {
    const run = this.runs.get(runId)
    if (!run || run.finished) throw new Error('该请求已经结束')
    const id = response?.interactionId
    if (!id) throw new Error('缺少 interactionId')
    const pending = run.pending.get(id)
    if (!pending) throw new Error('该交互请求不存在或已处理')
    if (response.decision && pending.kind !== 'permission' && pending.kind !== 'plan') {
      throw new Error('该交互类型不接受审批决定')
    }
    if (response.answers && pending.kind !== 'question') {
      throw new Error('该交互类型不接受回答列表')
    }
    if (pending.kind === 'question') {
      const answers = Array.isArray(response.answers) ? response.answers.filter((a) => typeof a === 'string' && a.trim()) : []
      const text = typeof response.text === 'string' ? response.text.trim() : ''
      const perQuestion = response.questionAnswers && Object.values(response.questionAnswers)
        .some((arr) => Array.isArray(arr) && arr.some((v) => typeof v === 'string' && v.trim()))
      if (answers.length === 0 && !text && !perQuestion) throw new Error('请填写或选择回答')
    } else if (!response.decision) {
      throw new Error('缺少审批决定')
    }
    await run.host.respond(runId, response)
    if (run.finished || run.pending.get(id) !== pending) return
    run.pending.delete(id)
    this.emit({
      type: 'external:runEvent',
      event: {
        type: 'interactionResolved',
        runId,
        interactionId: id,
        ...(response.decision ? { decision: response.decision } : {}),
        at: this.now(),
      },
    })
    if (run.pending.size === 0) {
      this.emit({ type: 'external:runEvent', event: { type: 'status', runId, status: 'running', at: this.now() } })
    }
  }

  /** 为可选的「在终端中打开」准备交互式 CLI 命令与工作目录 */
  async interactiveInvocation(req: { platform: string; sessionId?: string; cwd?: string }): Promise<{ commandLine: string; cwd: string }> {
    const platform = req.platform
    const d = this.descriptor(platform)
    const info = await this.buildPlatformInfo(platform, false)
    if (!info.cli.found || !info.cli.path) throw new Error(info.cli.error || `未检测到 ${d.label} CLI`)
    let cwd = req.cwd?.trim() || undefined
    if (req.sessionId) {
      const idx = await this.getIndex(platform)
      const sum = await idx.resolve(req.sessionId)
      if (sum?.cwd) cwd = cwd || sum.cwd
    }
    if (!cwd) cwd = this.homeDir
    if (!(await isDirectory(cwd))) throw new Error(`工作目录不存在：${cwd}`)
    const args = platform === 'claude'
      ? (req.sessionId ? ['--resume', req.sessionId] : [])
      : (req.sessionId ? ['resume', req.sessionId] : [])
    const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`
    const exe = info.cli.path.replace(/\\/g, '/')
    const commandLine = [q(exe), ...args.map(q)].join(' ')
    return { commandLine, cwd }
  }

  async close(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    for (const run of [...this.runs.values()]) {
      run.cancelled = true
      run.finished = true
    }
    for (const platform of [...this.hosts.keys()]) this.disposeHost(platform)
    for (const run of [...this.runs.values()]) {
      run.host.close()
      run.finished = true
    }
    this.runs.clear()
    this.pendingSends.clear()
    for (const idx of this.indexes.values()) idx.dispose()
    this.indexes.clear()
  }
}
