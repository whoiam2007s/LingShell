// 外部客户端（Claude Code / Codex）IPC：平台检测、会话读取、发送与交互桥、直接切换模型 / 权限
// 渲染层参数一律按不可信校验；不修改客户端源文件，不把缓存写进 dsh 会话目录。
import { ipcMain } from 'electron'
import { isAbsolute } from 'node:path'
import type { LocalSkills } from '@lingshell/dsh-controller'
import { ExternalClientsService } from '@lingshell/external-clients'
import {
  CONTEXT_KINDS,
  CONTEXT_MAX_CHARS,
  IMAGE_MAX_PER_MESSAGE,
  IMAGE_MAX_SOURCE_BYTES,
  tr,
  type ContextKind,
  type ExternalClientsConfigPatch,
  type ExternalControlRequest,
  type ExternalInteractionResponse,
  type ExternalPermissionRequest,
  type ExternalReasoningEffortRequest,
  type ExternalSendAttachment,
  type ExternalSendRequest,
  type ExternalTermBlock,
  type ExternalUsageRequest,
  type ImageMediaType,
} from '@lingshell/shared'
import { log, type MainContext } from '../core/index.js'

export type ExternalIpcService = ExternalClientsService

const MEDIA = new Set<string>(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_PATHS = 50
const MAX_CONTEXTS = 20
const MAX_SKILLS = 10
const MAX_TERM_BLOCKS = 20
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function str(v: unknown, what: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new Error(tr('非法的{what}', { what }))
  return v
}

export function parseExternalAttachments(v: unknown): ExternalSendAttachment[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw new Error(tr('非法的附件列表'))
  const out: ExternalSendAttachment[] = []
  for (const raw of v as Record<string, unknown>[]) {
    const a = raw ?? {}
    if ((a.kind === 'file' || a.kind === 'dir') && typeof a.path === 'string' && isAbsolute(a.path)) {
      out.push({ kind: a.kind, path: a.path })
    } else if (a.kind === 'image' && typeof a.data === 'string' && MEDIA.has(String(a.mediaType))) {
      if (a.data.length > Math.ceil(IMAGE_MAX_SOURCE_BYTES / 3) * 4) throw new Error(tr('图片超过 10MB'))
      out.push({
        kind: 'image',
        name: String(a.name ?? tr('图片')).slice(0, 120),
        mediaType: a.mediaType as ImageMediaType,
        data: a.data,
      })
    } else if (a.kind === 'context' && CONTEXT_KINDS.includes(a.ctx as ContextKind) && typeof a.text === 'string') {
      out.push({
        kind: 'context',
        ctx: a.ctx as ContextKind,
        name: String(a.name ?? '').slice(0, 120),
        text: a.text.slice(0, CONTEXT_MAX_CHARS),
      })
    } else {
      throw new Error(tr('非法的附件'))
    }
  }
  if (out.filter((a) => a.kind === 'image').length > IMAGE_MAX_PER_MESSAGE) {
    throw new Error(tr('每条消息最多 {n} 张图片', { n: IMAGE_MAX_PER_MESSAGE }))
  }
  if (out.filter((a) => a.kind === 'file' || a.kind === 'dir').length > MAX_PATHS) {
    throw new Error(tr('每条消息最多附 {n} 个文件 / 目录', { n: MAX_PATHS }))
  }
  if (out.filter((a) => a.kind === 'context').length > MAX_CONTEXTS) {
    throw new Error(tr('每条消息最多 {n} 个上下文标签', { n: MAX_CONTEXTS }))
  }
  return out
}

function parseTermBlocks(v: unknown): ExternalTermBlock[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw new Error(tr('非法的终端块列表'))
  return v.slice(0, MAX_TERM_BLOCKS).map((raw) => {
    const b = (raw ?? {}) as Record<string, unknown>
    if (typeof b.terminalTitle !== 'string' || typeof b.output !== 'string') throw new Error(tr('非法的终端块'))
    return {
      terminalTitle: b.terminalTitle.slice(0, 120),
      output: b.output.slice(0, 128 * 1024),
      ...(typeof b.command === 'string' ? { command: b.command.slice(0, 8192) } : {}),
      ...(typeof b.exitCode === 'number' ? { exitCode: b.exitCode } : {}),
      ...(typeof b.cwd === 'string' ? { cwd: b.cwd.slice(0, 1024) } : {}),
    }
  })
}

function parseSelectedSkills(v: unknown): Array<{ name: string; body?: string }> {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw new Error(tr('非法的 Skill 列表'))
  const out: Array<{ name: string; body?: string }> = []
  for (const raw of v.slice(0, MAX_SKILLS) as Record<string, unknown>[]) {
    const name = String(raw?.name ?? '').trim()
    if (!SKILL_NAME_RE.test(name)) throw new Error(tr('非法的 Skill 名称'))
    const body = typeof raw?.body === 'string' && raw.body.trim() ? raw.body.slice(0, 512 * 1024) : undefined
    out.push({ name, ...(body ? { body } : {}) })
  }
  return out
}

async function resolveSkills(
  skills: LocalSkills | undefined,
  selected: Array<{ name: string; body?: string }>,
): Promise<Array<{ name: string; body?: string }>> {
  const out: Array<{ name: string; body?: string }> = []
  for (const s of selected) {
    let body = s.body
    if (!body && skills) {
      try {
        const info = await skills.read(s.name)
        if (info?.body) body = info.body
      } catch { /* 读取失败就按无正文处理 */ }
    }
    out.push({ name: s.name, ...(body ? { body } : {}) })
  }
  return out
}

export function registerExternalIpc(
  ctx: MainContext,
  deps: { skills?: LocalSkills },
): { external: ExternalIpcService } {
  const service = new ExternalClientsService({
    rootDir: ctx.paths.root,
    configDir: ctx.paths.config,
    onEvent: (ev) => ctx.send(ev),
    log: (level, msg, data) => log(level, 'main', 'external', msg, data),
  })

  interface TerminalLink {
    key: string
    platform: string
    sessionId?: string
    draftId?: string
    terminalId: string
    offExit: () => void
    timer?: ReturnType<typeof setTimeout>
  }
  const links = new Map<string, TerminalLink>()
  const activeByTarget = new Map<string, string>()
  const linkKey = (platform: string, sessionId?: string, draftId?: string): string =>
    `${platform}:${sessionId ? `s:${sessionId}` : draftId ? `d:${draftId}` : 'default'}`
  const emitLink = (l: Pick<TerminalLink, 'platform' | 'sessionId' | 'draftId' | 'terminalId'>, active: boolean): void => {
    ctx.send({
      type: 'external:terminalLink',
      platform: l.platform,
      ...(l.sessionId ? { sessionId: l.sessionId } : {}),
      ...(l.draftId ? { draftId: l.draftId } : {}),
      terminalId: l.terminalId,
      active,
    })
  }
  const dropLink = (terminalId: string, emitEnded: boolean): void => {
    const l = links.get(terminalId)
    if (!l) return
    links.delete(terminalId)
    if (activeByTarget.get(l.key) === terminalId) activeByTarget.delete(l.key)
    l.offExit()
    if (l.timer) clearTimeout(l.timer)
    if (emitEnded) emitLink(l, false)
  }
  const liveLink = (platform: string, sessionId?: string, draftId?: string): string | undefined => {
    const key = linkKey(platform, sessionId, draftId)
    const terminalId = activeByTarget.get(key)
    if (!terminalId) return undefined
    const t = ctx.terminals.list().find((x) => x.id === terminalId)
    if (t && t.status === 'running') return terminalId
    dropLink(terminalId, true)
    return undefined
  }
  const assertNoTerminal = (platform: string, sessionId?: string, draftId?: string): void => {
    if (liveLink(platform, sessionId, draftId)) {
      throw new Error(tr('当前会话已在终端中打开，请先在终端中操作'))
    }
  }
  const parseSessionIds = (v: unknown): string[] => {
    if (!Array.isArray(v) || v.length === 0 || v.length > 500) throw new Error(tr('非法的请求'))
    const out: string[] = []
    for (const item of v) {
      if (typeof item !== 'string' || !item.trim()) throw new Error(tr('非法的会话 id'))
      const id = item.trim()
      if (!out.includes(id)) out.push(id)
    }
    return out
  }

  ipcMain.handle('external:platforms', (_e, force) => service.platforms(force === true))

  ipcMain.handle('external:diagnose', (_e, platforms) => {
    if (platforms !== undefined && !Array.isArray(platforms)) throw new Error(tr('非法的平台列表'))
    return service.diagnose(Array.isArray(platforms) ? platforms.map(String) : undefined)
  })

  ipcMain.handle('external:listSessions', (_e, platform, query) => {
    const p = str(platform, tr('arg|平台'))
    const q = query && typeof query === 'object' ? query as {
      limit?: unknown; cwd?: unknown; query?: unknown
    } : undefined
    return service.listSessions(p, q ? {
      ...(typeof q.limit === 'number' ? { limit: q.limit } : {}),
      ...(typeof q.cwd === 'string' ? { cwd: q.cwd } : {}),
      ...(typeof q.query === 'string' ? { query: q.query } : {}),
    } : undefined)
  })

  ipcMain.handle('external:getSession', (_e, platform, id) =>
    service.getSession(str(platform, tr('arg|平台')), str(id, tr('arg|会话'))))

  ipcMain.handle('external:refresh', (_e, platform) => service.refresh(str(platform, tr('arg|平台'))))

  ipcMain.handle('external:renameSession', async (_e, platform, id, title) => {
    const p = str(platform, tr('arg|平台'))
    const sid = str(id, tr('arg|会话'))
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 200) throw new Error(tr('非法的请求'))
    await service.renameSession(p, sid, title.trim())
  })

  ipcMain.handle('external:setArchived', async (_e, platform, ids, archived) => {
    const p = str(platform, tr('arg|平台'))
    await service.setArchived(p, parseSessionIds(ids), archived === true)
  })

  ipcMain.handle('external:deleteSessions', async (_e, platform, ids) => {
    const p = str(platform, tr('arg|平台'))
    const list = parseSessionIds(ids)
    for (const id of list) {
      if (liveLink(p, id)) throw new Error(tr('当前会话已在终端中打开，请先在终端中操作'))
    }
    await service.deleteSessions(p, list)
  })

  ipcMain.handle('external:refreshModels', (_e, platform) => service.refreshModels(str(platform, tr('arg|平台'))))

  ipcMain.handle('external:saveConfig', (_e, patch) => {
    if (!patch || typeof patch !== 'object') throw new Error(tr('非法的配置'))
    const p = patch as { platforms?: unknown }
    const platformsRaw = p.platforms
    if (platformsRaw !== undefined && (typeof platformsRaw !== 'object' || platformsRaw === null || Array.isArray(platformsRaw))) {
      throw new Error(tr('非法的配置'))
    }
    const clean: ExternalClientsConfigPatch = {}
    if (platformsRaw && typeof platformsRaw === 'object') {
      clean.platforms = {}
      for (const [pid, v] of Object.entries(platformsRaw as Record<string, unknown>)) {
        const o = (v ?? {}) as Record<string, unknown>
        clean.platforms[pid] = {
          ...('cliPath' in o ? { cliPath: typeof o.cliPath === 'string' ? o.cliPath : null } : {}),
          ...('dataDir' in o ? { dataDir: typeof o.dataDir === 'string' ? o.dataDir : null } : {}),
        }
      }
    }
    return service.saveConfig(clean)
  })

  ipcMain.handle('external:clearCache', (_e, platform) =>
    service.clearCache(typeof platform === 'string' && platform ? platform : undefined))

  ipcMain.handle('external:setModel', (_e, req) => {
    const r = (req ?? {}) as Record<string, unknown>
    const request: ExternalControlRequest = {
      platform: str(r.platform, tr('arg|平台')),
      model: str(r.model, tr('arg|模型')),
      ...(typeof r.sessionId === 'string' && r.sessionId ? { sessionId: r.sessionId } : {}),
      ...(typeof r.draftId === 'string' && r.draftId ? { draftId: r.draftId } : {}),
      ...(typeof r.cwd === 'string' && r.cwd ? { cwd: r.cwd } : {}),
    }
    assertNoTerminal(request.platform, request.sessionId, request.draftId)
    return service.setModel(request)
  })

  ipcMain.handle('external:setPermissionMode', (_e, req) => {
    const r = (req ?? {}) as Record<string, unknown>
    const mode = r.mode
    if (mode !== 'preview' && mode !== 'confirm' && mode !== 'auto' && mode !== 'trust') {
      throw new Error(tr('非法的执行模式'))
    }
    const request: ExternalPermissionRequest = {
      platform: str(r.platform, tr('arg|平台')),
      mode,
      ...(typeof r.sessionId === 'string' && r.sessionId ? { sessionId: r.sessionId } : {}),
      ...(typeof r.draftId === 'string' && r.draftId ? { draftId: r.draftId } : {}),
      ...(typeof r.cwd === 'string' && r.cwd ? { cwd: r.cwd } : {}),
      ...(r.riskAck === true ? { riskAck: true } : {}),
    }
    assertNoTerminal(request.platform, request.sessionId, request.draftId)
    return service.setPermissionMode(request)
  })

  ipcMain.handle('external:setReasoningEffort', (_e, req) => {
    const r = (req ?? {}) as Record<string, unknown>
    const request: ExternalReasoningEffortRequest = {
      platform: str(r.platform, tr('arg|平台')),
      effort: str(r.effort, tr('arg|思考等级')).slice(0, 64),
      ...(typeof r.sessionId === 'string' && r.sessionId ? { sessionId: r.sessionId } : {}),
      ...(typeof r.draftId === 'string' && r.draftId ? { draftId: r.draftId } : {}),
      ...(typeof r.cwd === 'string' && r.cwd ? { cwd: r.cwd } : {}),
    }
    assertNoTerminal(request.platform, request.sessionId, request.draftId)
    return service.setReasoningEffort(request)
  })

  ipcMain.handle('external:getUsage', (_e, req) => {
    const r = (req ?? {}) as Record<string, unknown>
    const request: ExternalUsageRequest = {
      platform: str(r.platform, tr('arg|平台')),
      ...(typeof r.sessionId === 'string' && r.sessionId ? { sessionId: r.sessionId } : {}),
      ...(typeof r.draftId === 'string' && r.draftId ? { draftId: r.draftId } : {}),
      ...(typeof r.cwd === 'string' && r.cwd ? { cwd: r.cwd } : {}),
      ...(r.refresh === true ? { refresh: true } : {}),
    }
    assertNoTerminal(request.platform, request.sessionId, request.draftId)
    return service.getUsage(request)
  })

  ipcMain.handle('external:send', async (_e, raw) => {
    const r = (raw ?? {}) as Record<string, unknown>
    const platform = str(r.platform, tr('arg|平台'))
    const text = typeof r.text === 'string' ? r.text.slice(0, 2 * 1024 * 1024) : ''
    const selected = parseSelectedSkills(r.skills)
    const skills = await resolveSkills(deps.skills, selected)
    const req: ExternalSendRequest = {
      platform,
      text,
      attachments: parseExternalAttachments(r.attachments),
      termBlocks: parseTermBlocks(r.termBlocks),
      ...(skills.length ? { skills } : {}),
      ...(typeof r.sessionId === 'string' && r.sessionId ? { sessionId: r.sessionId } : {}),
      ...(typeof r.draftId === 'string' && r.draftId ? { draftId: r.draftId } : {}),
      ...(typeof r.cwd === 'string' && r.cwd ? { cwd: r.cwd } : {}),
    }
    assertNoTerminal(req.platform, req.sessionId, req.draftId)
    return service.send(req)
  })

  ipcMain.handle('external:cancel', (_e, runId) => service.cancel(str(runId, tr('arg|运行 id'))))

  ipcMain.handle('external:respondInteraction', (_e, runId, raw) => {
    const r = (raw ?? {}) as Record<string, unknown>
    let questionAnswers: Record<string, string[]> | undefined
    if (r.questionAnswers && typeof r.questionAnswers === 'object' && !Array.isArray(r.questionAnswers)) {
      const entries = Object.entries(r.questionAnswers as Record<string, unknown>).slice(0, 50)
      const parsed: Record<string, string[]> = {}
      for (const [key, value] of entries) {
        if (!Array.isArray(value)) continue
        parsed[key.slice(0, 200)] = value.map(String).map((s) => s.slice(0, 4000)).slice(0, 50)
      }
      if (Object.keys(parsed).length) questionAnswers = parsed
    }
    const response: ExternalInteractionResponse = {
      interactionId: str(r.interactionId, tr('arg|交互 id')),
      ...(typeof r.decision === 'string' && ['allow', 'allow_session', 'deny', 'approve', 'reject'].includes(r.decision)
        ? { decision: r.decision as ExternalInteractionResponse['decision'] } : {}),
      ...(Array.isArray(r.answers) ? { answers: r.answers.map(String).slice(0, 50) } : {}),
      ...(questionAnswers ? { questionAnswers } : {}),
      ...(typeof r.text === 'string' ? { text: r.text.slice(0, 8000) } : {}),
    }
    return service.respondInteraction(str(runId, tr('arg|运行 id')), response)
  })

  ipcMain.handle('external:openInteractive', async (_e, raw) => {
    const r = (raw ?? {}) as Record<string, unknown>
    const platform = str(r.platform, tr('arg|平台'))
    const sessionId = typeof r.sessionId === 'string' && r.sessionId ? r.sessionId : undefined
    const draftId = typeof r.draftId === 'string' && r.draftId ? r.draftId : undefined
    const cwd = typeof r.cwd === 'string' && r.cwd ? r.cwd : undefined
    const existing = liveLink(platform, sessionId, draftId)
    if (existing) return { terminalId: existing }
    const { commandLine, cwd: workDir } = await service.interactiveInvocation({ platform, sessionId, cwd })
    const again = liveLink(platform, sessionId, draftId)
    if (again) return { terminalId: again }
    const info = ctx.terminals.createLocal({ cwd: workDir })
    ctx.termHostKey.set(info.id, 'local')
    ctx.wireNewTerminal(info)
    const link: TerminalLink = {
      key: linkKey(platform, sessionId, draftId),
      platform,
      ...(sessionId ? { sessionId } : {}),
      ...(draftId ? { draftId } : {}),
      terminalId: info.id,
      offExit: () => {},
    }
    link.offExit = ctx.terminals.onExit(info.id, () => { dropLink(info.id, true) })
    links.set(info.id, link)
    activeByTarget.set(link.key, info.id)
    link.timer = setTimeout(() => {
      link.timer = undefined
      if (!links.has(info.id)) return
      try { ctx.terminals.write(info.id, `${commandLine}\r`) } catch (e) {
        log('warn', 'main', 'external', 'write interactive command failed', { err: String(e) })
      }
    }, 250)
    emitLink(link, true)
    return { terminalId: info.id }
  })

  return { external: service }
}
