// 外部客户端主服务：平台检测、配置、会话索引、CLI 模型 / 权限直接切换、发送与交互桥
import { createHash, randomBytes } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, rm, stat as statPath, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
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
  type ExternalRunEvent,
  type ExternalSendRequest,
  type ExternalSendResult,
  type ExternalSessionDetail,
  type ExternalSessionQuery,
  type ExternalSessionSummary,
} from '@lingshell/shared'
import { getAdapter } from './adapters/index.js'
import type { ExternalAdapter, OutputParseState } from './adapters/types.js'
import { killChildTree, resolveExecutable, runCli, spawnCli } from './cliExec.js'
import { isDirectory, readJsonFile, writeJsonAtomic } from './fsUtil.js'
import { EXTERNAL_PLATFORMS, platformDescriptor, type ExternalPlatformDescriptor } from './platforms.js'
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
  sessionId?: string
  draftId?: string
  cwd: string
  child: ChildProcess
  state: OutputParseState
  pending: Map<string, ExternalInteraction>
  stderr: string
  cancelled: boolean
  finished: boolean
  startedAt: number
}

const STALE_ATTACHMENT_MS = 7 * 24 * 60 * 60 * 1000
const ATTACHMENT_CACHE_MAX_BYTES = 200 * 1024 * 1024
const MAX_CONCURRENT_RUNS = 4
const CONTROL_SUPERSEDED = '切换请求已被更新的操作取代'

export class ExternalClientsService {
  readonly homeDir: string
  private rootDir: string
  private configDir: string
  private cacheDir: string
  private configFile: string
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
  private runs = new Map<string, ActiveRun>()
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
      this.platformCache.delete(id)
      this.detectedPaths.delete(id)
      const idx = this.indexes.get(id)
      if (idx) {
        const d = platformDescriptor(id)
        if (d) idx.setDataDir(this.effectiveDataDir(d, next))
      }
      this.emit({ type: 'external:sessionsChanged', platform: id, reason: 'refresh' })
    }
    return next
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
    let probe: ReturnType<ExternalAdapter['parseProbe']>
    if (!exe) {
      cli = { found: false, error: `未找到 ${command}` }
      probe = undefined
    } else {
      const ver = await runCli(exe, ['--version'], { timeoutMs: 4000, cwd: this.homeDir })
      if (ver.error || ver.code === null) {
        cli = { found: false, error: ver.error ?? '执行 --version 失败' }
        probe = undefined
      } else {
        const version = (ver.stdout || ver.stderr).split(/\r?\n/).map((s) => s.trim()).find(Boolean)
        cli = { found: true, path: exe, ...(version ? { version } : {}) }
        this.detectedPaths.set(platform, exe)
        const capRes = await runCli(exe, adapter.probeArgs(), { timeoutMs: 4000, cwd: this.homeDir })
        probe = capRes.code === 0 && !capRes.error ? adapter.parseProbe(capRes.stdout) : undefined
      }
    }

    const found = cli.found
    const capabilities: ExternalCapabilities = {
      send: found,
      resume: found,
      setModel: found && probe?.setModel === true,
      setPermissionMode: found && probe?.setPermissionMode === true,
      interactions: found && probe?.interactions === true,
      modelsList: found && probe?.modelsList === true,
    }

    let models: ExternalModelOption[] = []
    let modelsAvailable = false
    let modelsError: string | undefined
    if (capabilities.modelsList && cli.path) {
      const mr = await runCli(cli.path, adapter.modelsArgs(), { timeoutMs: 5000, cwd: this.homeDir })
      if (mr.code === 0 && !mr.error) {
        models = adapter.parseModels(mr.stdout)
        modelsAvailable = models.length > 0
        if (!modelsAvailable) modelsError = 'CLI 未返回模型列表'
      } else {
        modelsError = (mr.stderr || mr.error || '读取模型列表失败').trim().slice(0, 300)
      }
    } else if (!found) {
      modelsError = '未检测到 CLI'
    }

    const permissions = adapter.permissions().map((p) => {
      if (!p.supported) return p
      if (!capabilities.setPermissionMode) {
        return {
          ...p,
          supported: false,
          reason: found
            ? '当前 CLI 版本不支持直接切换执行模式，可使用「在终端中打开」'
            : '未检测到 CLI',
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

  async listSessions(platform: string, query?: ExternalSessionQuery): Promise<ExternalSessionSummary[]> {
    const idx = await this.getIndex(platform)
    return idx.list(query)
  }

  async getSession(platform: string, id: string): Promise<ExternalSessionDetail> {
    const idx = await this.getIndex(platform)
    return idx.getDetail(id)
  }

  async refresh(platform: string): Promise<ExternalSessionSummary[]> {
    const idx = await this.getIndex(platform)
    return idx.refresh()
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

  async setModel(req: ExternalControlRequest): Promise<ExternalControlResult> {
    const platform = req.platform
    const adapter = this.adapter(platform)
    return this.queueControl(platform, req, async (seq, key, state) => {
      const info = await this.buildPlatformInfo(platform, false)
      const fail = (error: string): ExternalControlResult => ({ ok: false, state, error })
      if (!info.cli.found || !info.cli.path) return fail(info.cli.error || '未检测到 CLI')
      if (!info.capabilities.setModel) return fail('当前 CLI 版本不支持直接切换模型')
      if (!info.modelsAvailable || !info.models.length) return fail(info.modelsError || '当前 CLI 未提供模型列表，无法切换模型')
      if (!info.models.some((m) => m.id === req.model)) return fail('该模型不在 CLI 返回的模型列表中')
      const blocked = this.activeRunBlocks(platform, req.sessionId, req.draftId, req.cwd)
        || this.pendingSendBlocks(platform, req.sessionId, req.draftId, req.cwd)
      if (blocked) return fail('当前会话有正在运行或等待交互的请求，请先停止或等待完成')
      const cwd = req.cwd && (await isDirectory(req.cwd)) ? req.cwd : this.homeDir
      const r = await runCli(info.cli.path, adapter.controlArgs('model', req.model), { cwd, timeoutMs: 10_000 })
      if (this.controlSeq.get(key) !== seq) return fail(CONTROL_SUPERSEDED)
      if (r.error || r.code !== 0) {
        return fail((r.stderr || r.error || `CLI 退出码 ${r.code}`).trim().slice(0, 500))
      }
      state.model = req.model
      this.setControlState(platform, req.sessionId, req.draftId, state)
      this.emit({
        type: 'external:controlStateChanged',
        platform,
        ...(req.sessionId ? { sessionId: req.sessionId } : {}),
        ...(req.draftId ? { draftId: req.draftId } : {}),
        state,
      })
      return { ok: true, state }
    })
  }

  async setPermissionMode(req: ExternalPermissionRequest): Promise<ExternalControlResult> {
    const platform = req.platform
    const adapter = this.adapter(platform)
    return this.queueControl(platform, req, async (seq, key, state) => {
      const info = await this.buildPlatformInfo(platform, false)
      const fail = (error: string): ExternalControlResult => ({ ok: false, state, error })
      if (!info.cli.found || !info.cli.path) return fail(info.cli.error || '未检测到 CLI')
      const mapping = info.permissions.find((p) => p.mode === req.mode)
      if (!mapping) return fail('不支持该执行模式')
      if (!mapping.supported) return fail(mapping.reason || '当前 CLI 版本不支持直接切换该执行模式')
      if (!info.capabilities.setPermissionMode) return fail('当前 CLI 版本不支持直接切换执行模式')
      if (mapping.needsRiskAck && req.riskAck !== true) return fail('该模式风险较高，需要先确认风险后才能切换')
      const blocked = this.activeRunBlocks(platform, req.sessionId, req.draftId, req.cwd)
        || this.pendingSendBlocks(platform, req.sessionId, req.draftId, req.cwd)
      if (blocked) return fail('当前会话有正在运行或等待交互的请求，请先停止或等待完成')
      const cwd = req.cwd && (await isDirectory(req.cwd)) ? req.cwd : this.homeDir
      const r = await runCli(info.cli.path, adapter.controlArgs('permission', mapping.cliMode), { cwd, timeoutMs: 10_000 })
      if (this.controlSeq.get(key) !== seq) return fail(CONTROL_SUPERSEDED)
      if (r.error || r.code !== 0) {
        return fail((r.stderr || r.error || `CLI 退出码 ${r.code}`).trim().slice(0, 500))
      }
      state.permissionMode = req.mode
      state.cliPermissionMode = mapping.cliMode
      this.setControlState(platform, req.sessionId, req.draftId, state)
      this.emit({
        type: 'external:controlStateChanged',
        platform,
        ...(req.sessionId ? { sessionId: req.sessionId } : {}),
        ...(req.draftId ? { draftId: req.draftId } : {}),
        state,
      })
      return { ok: true, state }
    })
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
    const adapter = this.adapter(platform)
    const info = await this.buildPlatformInfo(platform, false)
    if (!info.cli.found || !info.cli.path) throw new Error(info.cli.error || `未检测到 ${d.label} CLI`)
    if (!info.capabilities.send) throw new Error(`当前 ${d.label} CLI 不支持发送对话`)

    const idx = await this.getIndex(platform)
    const sessionId = req.sessionId?.trim() || undefined
    let cwd = req.cwd?.trim() || undefined
    if (sessionId) {
      const sum = await idx.resolve(sessionId)
      if (!sum) throw new Error(`找不到外部会话：${sessionId}`)
      if (!cwd) cwd = sum.cwd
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
    let child: ChildProcess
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
          const ext = /^\.(png|jpe?g|webp|gif)$/.test(rawExt) ? rawExt : (extByMedia[img.mediaType] ?? '.png')
          const hash = createHash('sha256').update(buf).digest('hex').slice(0, 32)
          const filePath = join(this.attachmentDir, `${hash}${ext}`)
          if (!existsSync(filePath)) await writeFile(filePath, buf)
          paths.push({ kind: 'file', path: filePath })
        }
      }
      const prompt = buildExternalPromptText({
        text,
        skills: req.skills?.filter((s) => s.name?.trim()),
        contexts,
        termBlocks: req.termBlocks,
        paths,
        platform: process.platform,
      })
      if (!prompt.trim()) throw new Error('消息内容为空')
      const args = adapter.buildRunArgs({ prompt, sessionId, cwd })
      try {
        child = spawnCli(info.cli.path, args, { cwd, detachedGroup: true })
      } catch (e) {
        throw new Error(`启动 CLI 失败：${String((e as Error)?.message ?? e)}`, { cause: e })
      }
    } catch (e) {
      this.pendingSends.delete(targetKey)
      throw e
    }

    const run: ActiveRun = {
      runId,
      platform,
      adapter,
      ...(sessionId ? { sessionId } : {}),
      ...(draftId ? { draftId } : {}),
      cwd,
      child,
      state: { textSeen: false },
      pending: new Map(),
      stderr: '',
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
      this.runs.delete(runId)
      this.emit({ type: 'external:runEvent', event: ev })
    }

    const handleLine = (line: string): void => {
      let events
      try {
        events = adapter.parseOutputLine(line, run.state)
      } catch (e) {
        this.log?.('warn', 'external output parse failed', { platform, runId, err: String(e) })
        return
      }
      for (const ev of events) {
        if (run.finished) return
        if (ev.type === 'meta') {
          if (ev.sessionId) run.sessionId = ev.sessionId
          if (ev.cwd) run.cwd = ev.cwd
          continue
        }
        if (ev.type === 'delta') {
          this.emit({
            type: 'external:runEvent',
            event: {
              type: 'delta',
              runId,
              itemId: ev.itemId ?? (ev.kind === 'thinking' ? 'thinking' : 'assistant'),
              kind: ev.kind,
              text: ev.text,
              at: this.now(),
            },
          })
        } else if (ev.type === 'item') {
          this.emit({ type: 'external:runEvent', event: { type: 'item', runId, item: ev.item, at: this.now() } })
        } else if (ev.type === 'interaction') {
          const it = ev.interaction
          run.pending.set(it.id, it)
          this.emit({ type: 'external:runEvent', event: { type: 'status', runId, status: 'waiting_interaction', at: this.now() } })
          this.emit({ type: 'external:runEvent', event: { type: 'interaction', runId, interaction: it, at: this.now() } })
        }
      }
    }

    if (child.stdout) {
      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
      rl.on('line', handleLine)
    }
    child.stderr?.on('data', (d: Buffer | string) => {
      run.stderr = (run.stderr + d.toString()).slice(-8000)
    })
    child.on('error', (e: Error) => {
      const err = String(e?.message ?? e)
      this.log?.('warn', 'external cli spawn error', { platform, runId, err })
      finish({ type: 'failed', runId, error: err, at: this.now() })
    })
    child.on('close', (code) => {
      if (run.finished) return
      if (run.cancelled) {
        finish({ type: 'cancelled', runId, at: this.now() })
        return
      }
      if (run.state.errorSeen) {
        finish({
          type: 'failed',
          runId,
          error: run.state.errorMessage || run.stderr.trim() || `CLI 返回错误（退出码 ${code ?? '未知'}）`,
          ...(code !== null ? { exitCode: code } : {}),
          at: this.now(),
        })
        return
      }
      if (code !== 0) {
        finish({
          type: 'failed',
          runId,
          error: (run.stderr.trim() || `CLI 退出码 ${code ?? '未知'}`).slice(0, 2000),
          ...(code !== null ? { exitCode: code } : {}),
          at: this.now(),
        })
        return
      }
      finish({
        type: 'completed',
        runId,
        ...(run.sessionId ? { sessionId: run.sessionId } : {}),
        ...(code !== null ? { exitCode: code } : {}),
        at: this.now(),
      })
      if (run.sessionId && run.draftId) {
        const draftState = this.getControlState(platform, undefined, run.draftId)
        if (Object.keys(draftState).length) {
          this.setControlState(platform, run.sessionId, undefined, draftState)
          this.emit({ type: 'external:controlStateChanged', platform, sessionId: run.sessionId, state: draftState })
        }
      }
      this.emit({ type: 'external:sessionsChanged', platform, reason: 'run' })
    })

    return {
      runId,
      platform,
      ...(sessionId ? { sessionId } : {}),
      ...(draftId ? { draftId } : {}),
      cwd,
    }
  }

  async cancel(runId: string): Promise<void> {
    const run = this.runs.get(runId)
    if (!run || run.finished) return
    run.cancelled = true
    run.pending.clear()
    killChildTree(run.child)
    if (!run.finished) {
      run.finished = true
      this.runs.delete(runId)
      this.emit({ type: 'external:runEvent', event: { type: 'cancelled', runId, at: this.now() } })
    }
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
      if (answers.length === 0 && !text) throw new Error('请填写或选择回答')
    } else if (!response.decision) {
      throw new Error('缺少审批决定')
    }
    const stdin = run.child.stdin
    if (!stdin || stdin.destroyed || !stdin.writable) throw new Error('CLI 的交互输入通道不可用')
    const line = run.adapter.formatInteractionResponse(response)
    await new Promise<void>((resolve, reject) => {
      const onError = (e: Error): void => {
        stdin.off('error', onError)
        reject(new Error(`写回 CLI 失败：${String(e?.message ?? e)}`, { cause: e }))
      }
      stdin.once('error', onError)
      try {
        stdin.write(line, (err?: Error | null) => {
          stdin.off('error', onError)
          if (err) reject(new Error(`写回 CLI 失败：${String(err.message ?? err)}`, { cause: err }))
          else resolve()
        })
      } catch (e) {
        stdin.off('error', onError)
        reject(new Error(`写回 CLI 失败：${String((e as Error)?.message ?? e)}`, { cause: e }))
      }
    })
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

  /** 为「在终端中打开」准备交互式 CLI 命令与工作目录 */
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
      killChildTree(run.child)
      run.finished = true
    }
    this.runs.clear()
    this.pendingSends.clear()
    for (const idx of this.indexes.values()) idx.dispose()
    this.indexes.clear()
  }
}
