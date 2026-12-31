// Claude Code 原生 stream-json 控制协议：持久进程 + initialize / set_model /
// set_permission_mode / interrupt + can_use_tool 交互往返
import type { ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import type {
  ExternalControlResult,
  ExternalControlState,
  ExternalInteraction,
  ExternalInteractionQuestion,
  ExternalInteractionResponse,
  ExternalModelOption,
  ExternalPermissionMode,
  ExternalQuotaInfo,
  ExternalQuotaWindow,
  ExternalSessionUsage,
  ExternalTimelineItem,
} from '@lingshell/shared'
import { killChildTree, spawnCli } from '../cliExec.js'
import {
  asRecord,
  asString,
  claudeTaskUsage,
  formatClaudeSubagentResult,
  formatClaudeTaskNotificationResult,
  isClaudeSubagentTool,
  isClaudeTaskNotification,
  normalizeClaudeSubagentInput,
  parseClaudeTaskNotification,
  parseJson,
  stringifyToolResult,
  type ClaudeTaskNotification,
} from '../adapters/common.js'
import type { CliProbeResult, HostOptions, LiveEvent, LiveHost, LiveTarget } from './types.js'

export const CLAUDE_PERMISSIONS: ExternalPermissionMode[] = [
  {
    id: 'default',
    label: 'default',
    description: '每次调用前询问权限（手动确认）',
    isDefault: true,
    supported: true,
  },
  {
    id: 'acceptEdits',
    label: 'acceptEdits',
    description: '自动接受文件编辑，其余操作仍按权限规则确认',
    supported: true,
  },
  {
    id: 'plan',
    label: 'plan',
    description: '规划模式：只做分析与只读操作，不执行修改',
    supported: true,
  },
  {
    id: 'bypassPermissions',
    label: 'bypassPermissions',
    description: '跳过全部权限确认（高风险）',
    supported: true,
    needsRiskAck: true,
    reason: '会跳过全部权限确认，CLI 可直接执行任意命令 / 删除文件',
  },
  {
    id: 'auto',
    label: 'auto',
    description: '由 Claude 自动判断是否允许调用',
    supported: true,
  },
  {
    id: 'dontAsk',
    label: 'dontAsk',
    description: '不询问：未获授权的操作直接拒绝',
    supported: true,
  },
]

const ALL_CAPS: CliProbeResult['capabilities'] = {
  send: true,
  resume: true,
  setModel: true,
  setPermissionMode: true,
  setReasoningEffort: true,
  interactions: true,
  modelsList: true,
}

const NO_CAPS: CliProbeResult['capabilities'] = {
  send: false,
  resume: false,
  setModel: false,
  setPermissionMode: false,
  setReasoningEffort: false,
  interactions: false,
  modelsList: false,
}

function idOf(v: unknown): string | undefined {
  if (typeof v === 'string' && v) return v
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return undefined
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function targetKey(target: LiveTarget): string {
  if (target.sessionId) return `s:${target.sessionId}`
  if (target.draftId) return `d:${target.draftId}`
  return `c:${target.cwd}`
}

function parseClaudeModels(raw: unknown): {
  models: ExternalModelOption[]
  resolved: Map<string, string>
} {
  const models: ExternalModelOption[] = []
  const resolved = new Map<string, string>()
  const seen = new Set<string>()
  if (!Array.isArray(raw)) return { models, resolved }
  for (const item of raw) {
    const r = asRecord(item)
    if (!r) continue
    const id = asString(r.value) ?? asString(r.id) ?? asString(r.resolvedModel)
    if (!id || seen.has(id)) continue
    seen.add(id)
    const description = asString(r.description)
    const rawLevels = Array.isArray(r.supportedEffortLevels) ? r.supportedEffortLevels : []
    const levels: string[] = []
    for (const rawLevel of rawLevels) {
      const level = asString(rawLevel)
      if (level && !levels.includes(level)) levels.push(level)
    }
    const reasoningEfforts = r.supportsEffort !== false && levels.length
      ? levels.map((level) => ({ id: level }))
      : undefined
    models.push({
      id,
      label: asString(r.displayName) ?? id,
      ...(description ? { description } : {}),
      ...(id === 'default' || r.isDefault === true ? { isDefault: true } : {}),
      ...(reasoningEfforts?.length ? { reasoningEfforts } : {}),
    })
    const resolvedId = asString(r.resolvedModel)
    if (resolvedId) resolved.set(id, resolvedId)
  }
  if (models.length && !models.some((m) => m.isDefault)) models[0] = { ...models[0], isDefault: true }
  return { models, resolved }
}

function numOf(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v)
  return undefined
}

function pctOf(v: number): number {
  return Math.max(0, Math.min(100, Math.round(v * 10) / 10))
}

function claudeWindowLabel(id: string): string | undefined {
  if (id === 'five_hour') return '5 小时额度'
  if (id === 'seven_day') return '7 天额度'
  if (id === 'seven_day_oauth_apps') return '7 天额度（OAuth 应用）'
  if (id === 'seven_day_opus') return '7 天 Opus 额度'
  if (id === 'seven_day_sonnet') return '7 天 Sonnet 额度'
  if (id === 'overage') return '超额用量'
  return undefined
}

function claudeEffortFromSettings(raw: unknown): string | undefined {
  const r = asRecord(raw)
  const applied = asRecord(r?.applied)
  const effective = asRecord(r?.effective)
  return asString(applied?.effort) ?? asString(effective?.effortLevel)
}

function addClaudeQuotaWindow(windows: ExternalQuotaWindow[], id: string, raw: unknown, label?: string): void {
  const r = asRecord(raw)
  if (!r) return
  const usedRaw = numOf(r.utilization_precise) ?? numOf(r.utilization)
  if (usedRaw === undefined) return
  const usedPercent = pctOf(usedRaw)
  const resetsText = asString(r.resets_at)
  const resetsMs = resetsText ? Date.parse(resetsText) : undefined
  const resolvedLabel = label ?? claudeWindowLabel(id)
  windows.push({
    id,
    ...(resolvedLabel ? { label: resolvedLabel } : {}),
    usedPercent,
    remainingPercent: pctOf(100 - usedPercent),
    ...(resetsMs && Number.isFinite(resetsMs) ? { resetsAt: resetsMs } : {}),
  })
}

function parseClaudeQuota(raw: unknown): ExternalQuotaInfo | undefined {
  const u = asRecord(raw)
  if (!u) return undefined
  const rl = asRecord(u.rate_limits)
  const available = u.rate_limits_available === true && !!rl
  const windows: ExternalQuotaWindow[] = []
  if (available && rl) {
    addClaudeQuotaWindow(windows, 'five_hour', rl.five_hour)
    addClaudeQuotaWindow(windows, 'seven_day', rl.seven_day)
    addClaudeQuotaWindow(windows, 'seven_day_oauth_apps', rl.seven_day_oauth_apps)
    addClaudeQuotaWindow(windows, 'seven_day_opus', rl.seven_day_opus)
    addClaudeQuotaWindow(windows, 'seven_day_sonnet', rl.seven_day_sonnet)
    if (Array.isArray(rl.model_scoped)) {
      rl.model_scoped.forEach((item, i) => {
        const m = asRecord(item)
        const name = asString(m?.display_name) ?? `model_${i + 1}`
        addClaudeQuotaWindow(windows, `model:${name}`, m, `7 天 ${name} 额度`)
      })
    }
    const extra = asRecord(rl.extra_usage)
    if (extra && extra.is_enabled === true) {
      const used = numOf(extra.used_credits)
      const limit = numOf(extra.monthly_limit)
      const util = numOf(extra.utilization) ?? (used !== undefined && limit && limit > 0 ? (used / limit) * 100 : undefined)
      if (util !== undefined) {
        const usedPercent = pctOf(util)
        windows.push({
          id: 'extra_usage',
          label: '额外用量',
          usedPercent,
          remainingPercent: pctOf(100 - usedPercent),
          ...(used !== undefined ? { usedAmount: used } : {}),
          ...(limit !== undefined ? { limitAmount: limit } : {}),
          ...(asString(extra.currency) ? { currency: asString(extra.currency) } : {}),
        })
      }
    }
  }
  const plan = asString(u.subscription_type)
  return {
    available,
    ...(plan ? { plan } : {}),
    windows,
    ...(available ? {} : { note: '当前账号没有可用的套餐额度信息（按量计费）' }),
  }
}

function sumClaudeModelUsage(modelUsage: Record<string, unknown>): Partial<ExternalSessionUsage> {
  let input = 0
  let output = 0
  let cacheRead = 0
  let cacheWrite = 0
  let thinking = 0
  let cost = 0
  let any = false
  for (const raw of Object.values(modelUsage)) {
    const r = asRecord(raw)
    if (!r) continue
    any = true
    input += numOf(r.inputTokens) ?? numOf(r.input_tokens) ?? 0
    output += numOf(r.outputTokens) ?? numOf(r.output_tokens) ?? 0
    cacheRead += numOf(r.cacheReadInputTokens) ?? numOf(r.cache_read_input_tokens) ?? 0
    cacheWrite += numOf(r.cacheCreationInputTokens) ?? numOf(r.cache_creation_input_tokens) ?? 0
    thinking += numOf(r.thinkingTokens) ?? numOf(r.thinking_tokens) ?? 0
    cost += numOf(r.costUSD) ?? numOf(r.cost_usd) ?? 0
  }
  if (!any) return {}
  return {
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    ...(thinking ? { thinkingTokens: thinking } : {}),
    totalTokens: input + cacheRead + cacheWrite + output,
    ...(cost ? { costUsd: cost } : {}),
  }
}

function parseClaudeUsage(rawUsage: unknown, rawContext: unknown): {
  session?: ExternalSessionUsage
  quota?: ExternalQuotaInfo
} {
  const u = asRecord(rawUsage)
  const sessionRaw = asRecord(u?.session)
  const session: ExternalSessionUsage = {}
  const cost = numOf(sessionRaw?.total_cost_usd)
  if (cost !== undefined) session.costUsd = cost
  const modelUsage = asRecord(sessionRaw?.model_usage)
  if (modelUsage) Object.assign(session, sumClaudeModelUsage(modelUsage))
  if (!session.totalTokens) {
    const usage = asRecord(u?.usage)
    if (usage) {
      const input = numOf(usage.input_tokens) ?? 0
      const output = numOf(usage.output_tokens) ?? 0
      const cacheRead = numOf(usage.cache_read_input_tokens) ?? 0
      const cacheWrite = numOf(usage.cache_creation_input_tokens) ?? 0
      const total = input + output + cacheRead + cacheWrite
      if (total) {
        session.inputTokens = input
        session.outputTokens = output
        session.cacheReadTokens = cacheRead
        session.cacheWriteTokens = cacheWrite
        session.totalTokens = total
      }
    }
  }
  const ctx = asRecord(rawContext)
  if (ctx) {
    const used = numOf(ctx.totalTokens)
    const max = numOf(ctx.maxTokens) ?? numOf(ctx.rawMaxTokens)
    const pct = numOf(ctx.percentage)
    if (used !== undefined) session.contextUsedTokens = used
    if (max !== undefined) session.contextMaxTokens = max
    if (pct !== undefined) session.contextUsedPercent = pctOf(pct)
    else if (used !== undefined && max && max > 0) session.contextUsedPercent = pctOf((used / max) * 100)
    if (used !== undefined && max !== undefined) session.contextRemainingTokens = Math.max(0, max - used)
  }
  const quota = parseClaudeQuota(u)
  if (Object.keys(session).length) session.updatedAt = Date.now()
  return {
    ...(Object.keys(session).length ? { session } : {}),
    ...(quota ? { quota } : {}),
  }
}

function parseClaudeResultUsage(raw: unknown): ExternalSessionUsage | undefined {
  const j = asRecord(raw)
  if (!j) return undefined
  const session: ExternalSessionUsage = {}
  const cost = numOf(j.total_cost_usd)
  if (cost !== undefined) session.costUsd = cost
  const modelUsage = asRecord(j.modelUsage)
  if (modelUsage) Object.assign(session, sumClaudeModelUsage(modelUsage))
  if (!session.totalTokens) {
    const usage = asRecord(j.usage)
    if (usage) {
      const input = numOf(usage.input_tokens) ?? 0
      const output = numOf(usage.output_tokens) ?? 0
      const cacheRead = numOf(usage.cache_read_input_tokens) ?? 0
      const cacheWrite = numOf(usage.cache_creation_input_tokens) ?? 0
      const total = input + output + cacheRead + cacheWrite
      if (total) {
        session.inputTokens = input
        session.outputTokens = output
        session.cacheReadTokens = cacheRead
        session.cacheWriteTokens = cacheWrite
        session.totalTokens = total
      }
    }
  }
  const lastUsage = asRecord(j.usage)
  if (lastUsage) {
    const input = numOf(lastUsage.input_tokens)
    const output = numOf(lastUsage.output_tokens)
    const cacheRead = numOf(lastUsage.cache_read_input_tokens)
    const cacheWrite = numOf(lastUsage.cache_creation_input_tokens)
    const details = asRecord(lastUsage.output_tokens_details)
    const thinking = numOf(details?.thinking_tokens) ?? numOf(lastUsage.thinking_tokens)
    if (input !== undefined) session.lastInputTokens = input
    if (output !== undefined) session.lastOutputTokens = output
    if (cacheRead !== undefined) session.lastCacheReadTokens = cacheRead
    if (cacheWrite !== undefined) session.lastCacheWriteTokens = cacheWrite
    if (thinking !== undefined) session.lastThinkingTokens = thinking
  }
  const duration = numOf(j.duration_ms) ?? numOf(j.durationMs)
  if (duration !== undefined) session.lastDurationMs = duration
  if (!Object.keys(session).length) return undefined
  session.updatedAt = Date.now()
  return session
}

/** CLI 早期把 default 报成 manual；统一成原生 mode id */
function normalizeClaudeMode(mode: string | undefined): string | undefined {
  if (!mode) return undefined
  return mode === 'manual' ? 'default' : mode
}

function parseClaudeQuestions(raw: unknown): ExternalInteractionQuestion[] {
  if (!Array.isArray(raw)) return []
  const out: ExternalInteractionQuestion[] = []
  raw.forEach((item, i) => {
    const q = asRecord(item)
    if (!q) return
    const question = asString(q.question) ?? asString(q.text) ?? ''
    if (!question.trim()) return
    const options = Array.isArray(q.options)
      ? q.options
          .map((o) => {
            const r = asRecord(o)
            if (!r) return undefined
            const label = asString(r.label) ?? asString(r.text)
            if (!label) return undefined
            const description = asString(r.description)
            return { id: label, label, ...(description ? { description } : {}) }
          })
          .filter((x): x is { id: string; label: string; description?: string } => !!x)
      : undefined
    const header = asString(q.header)
    out.push({
      id: `q${i}`,
      ...(header ? { header } : {}),
      question,
      ...(options?.length ? { options } : {}),
      ...(typeof q.multiSelect === 'boolean' ? { multiSelect: q.multiSelect } : {}),
      allowFreeText: true,
    })
  })
  return out
}

function toolDetail(input: Record<string, unknown>): string | undefined {
  const command = input.command
  if (typeof command === 'string' && command.trim()) return command
  if (typeof input.file_path === 'string') return input.file_path
  if (typeof input.path === 'string') return input.path
  try {
    const s = JSON.stringify(input, null, 2)
    return s && s !== '{}' ? s : undefined
  } catch {
    return undefined
  }
}

interface PendingControl {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

interface PendingInteraction {
  requestId: string
  protocol: 'control_request' | 'user_dialog'
  toolName?: string
  input: Record<string, unknown>
  suggestions?: unknown[]
  kind: ExternalInteraction['kind']
}

interface ActiveRun {
  runId: string
  emit: (ev: LiveEvent) => void
  cancelled: boolean
  textSeen: boolean
  toolNames: Map<string, string>
  subagentCalls: Set<string>
  toolItems: Map<string, ExternalTimelineItem>
  /** 子代理调用对应的 tool_result 条目（异步启动后收到完成通知时要同步更新） */
  subagentResults: Map<string, ExternalTimelineItem>
  streamMsgIds: Map<string, string>
  streamSeq: number
  resultSeq: number
}

interface ClaudeSession {
  key: string
  cwd: string
  sessionId?: string
  child?: ChildProcess
  ready?: Promise<void>
  reqSeq: number
  pending: Map<string, PendingControl>
  interactions: Map<string, PendingInteraction>
  control: ExternalControlState
  active?: ActiveRun
  models: ExternalModelOption[]
  resolvedModels: Map<string, string>
  usage?: ExternalSessionUsage
  stderr: string
  closed: boolean
}

export function createClaudeHost(opts: HostOptions): LiveHost {
  return new ClaudeHost(opts)
}

class ClaudeHost implements LiveHost {
  private readonly sessions = new Map<string, ClaudeSession>()
  private readonly runs = new Map<string, { sess: ClaudeSession; run: ActiveRun }>()
  private quota?: ExternalQuotaInfo

  constructor(private readonly opts: HostOptions) {}

  async probe(): Promise<CliProbeResult> {
    return probeClaude(this.opts)
  }

  private findSession(target: LiveTarget): ClaudeSession | undefined {
    const key = targetKey(target)
    const direct = this.sessions.get(key)
    if (direct) return direct
    if (target.draftId) {
      for (const s of this.sessions.values()) if (!s.sessionId && s.key === `d:${target.draftId}`) return s
    }
    return undefined
  }

  private ensureSession(target: LiveTarget): ClaudeSession {
    const existing = this.findSession(target)
    let inheritedControl: ExternalControlState | undefined
    let inheritedModels: ExternalModelOption[] | undefined
    let inheritedResolved: Map<string, string> | undefined
    if (existing && !existing.closed && existing.child && existing.child.exitCode === null) {
      // 同一会话进程的 cwd 不能在运行时改变；草稿在首轮前切目录后必须换一个进程。
      // 有运行中的回合时不打断，交给 send 的“正在运行”保护。
      if (existing.cwd === target.cwd || existing.active) return existing
      inheritedControl = { ...existing.control }
      inheritedModels = existing.models
      inheritedResolved = existing.resolvedModels
      this.dropSession(existing)
    } else if (existing) {
      this.dropSession(existing)
    }
    const key = targetKey(target)
    const sess: ClaudeSession = {
      key,
      cwd: target.cwd,
      ...(target.sessionId ? { sessionId: target.sessionId } : {}),
      reqSeq: 0,
      pending: new Map(),
      interactions: new Map(),
      control: inheritedControl ?? {},
      models: inheritedModels ?? [],
      resolvedModels: inheritedResolved ?? new Map(),
      stderr: '',
      closed: false,
    }
    this.sessions.set(key, sess)
    return sess
  }

  private rekeySession(sess: ClaudeSession, sessionId: string): void {
    if (sess.sessionId === sessionId) return
    sess.sessionId = sessionId
    const newKey = `s:${sessionId}`
    const prev = this.sessions.get(newKey)
    if (prev && prev !== sess) this.dropSession(prev)
    sess.key = newKey
    this.sessions.set(newKey, sess)
  }

  private dropSession(sess: ClaudeSession): void {
    sess.closed = true
    for (const [k, v] of [...this.sessions.entries()]) {
      if (v === sess) this.sessions.delete(k)
    }
    for (const [, p] of sess.pending) p.reject(new Error('Claude 会话已结束'))
    sess.pending.clear()
    sess.interactions.clear()
    if (sess.active) {
      this.runs.delete(sess.active.runId)
      sess.active = undefined
    }
    if (sess.child) killChildTree(sess.child)
  }

  private ensureStarted(sess: ClaudeSession): Promise<void> {
    if (sess.ready) return sess.ready
    const restoreControl = !!(sess.control.model || sess.control.permissionMode || sess.control.reasoningEffort)
    const args = [
      '--output-format', 'stream-json',
      '--verbose',
      '--input-format', 'stream-json',
      '--permission-prompt-tool=stdio',
      '--include-partial-messages',
      '--forward-subagent-text',
      '--allow-dangerously-skip-permissions',
    ]
    if (sess.sessionId) args.push('--resume', sess.sessionId)
    let child: ChildProcess
    try {
      child = spawnCli(this.opts.cliPath, args, { cwd: sess.cwd, env: this.opts.env })
    } catch (e) {
      sess.closed = true
      return Promise.reject(new Error(`启动 Claude CLI 失败：${errText(e)}`))
    }
    sess.child = child
    sess.stderr = ''
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    if (child.stdout) {
      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
      rl.on('line', (line) => this.handleLine(sess, line))
    }
    child.stderr?.on('data', (d: string) => {
      sess.stderr = (sess.stderr + d).slice(-4000)
    })
    child.on('error', (e: Error) => {
      this.failSession(sess, `Claude CLI 启动失败：${errText(e)}`)
    })
    child.on('exit', (code, signal) => {
      if (sess.closed) return
      this.failSession(sess, `Claude CLI 已退出（${code ?? signal ?? '未知'}）${sess.stderr.trim() ? `：${sess.stderr.trim().slice(-500)}` : ''}`)
    })
    sess.ready = this.controlRequest(sess, { subtype: 'initialize', hooks: {} }).then(async (res) => {
      const parsed = parseClaudeModels(asRecord(res)?.models)
      sess.models = parsed.models
      if (!sess.resolvedModels.size) sess.resolvedModels = parsed.resolved
      const curMode = asString(asRecord(res)?.current_permission_mode)
      if (curMode && !sess.control.permissionMode) {
        sess.control = {
          ...sess.control,
          permissionMode: normalizeClaudeMode(curMode) ?? curMode,
        }
      }
      // 因工作目录变化而重建的进程要恢复之前选好的模型 / 权限 / 思考等级
      if (restoreControl && !sess.closed && (sess.control.model || sess.control.permissionMode || sess.control.reasoningEffort)) {
        try {
          if (sess.control.model) {
            const r = await this.controlRequest(sess, { subtype: 'set_model', model: sess.control.model })
            const resolved = asString(asRecord(r)?.model)
            if (resolved) sess.resolvedModels.set(sess.control.model, resolved)
          }
          if (sess.control.permissionMode) {
            const mode = normalizeClaudeMode(sess.control.permissionMode) ?? sess.control.permissionMode
            await this.controlRequest(sess, { subtype: 'set_permission_mode', mode })
          }
          if (sess.control.reasoningEffort) {
            await this.controlRequest(sess, {
              subtype: 'apply_flag_settings',
              settings: { effortLevel: sess.control.reasoningEffort },
            })
          }
        } catch {
          /* 恢复控制项失败时保留 CLI 初始化状态，不阻塞本轮发送 */
        }
      }
      this.emitControl(sess)
      void this.readAppliedEffort(sess).then((effort) => {
        if (sess.closed || !effort || sess.control.reasoningEffort !== undefined) return
        sess.control = { ...sess.control, reasoningEffort: effort }
        this.emitControl(sess)
      })
    })
    return sess.ready
  }

  private async readAppliedEffort(sess: ClaudeSession): Promise<string | undefined> {
    try {
      const res = await this.controlRequest(sess, { subtype: 'get_settings' }, 5000)
      return claudeEffortFromSettings(res)
    } catch {
      return undefined
    }
  }

  private failSession(sess: ClaudeSession, message: string): void {
    if (sess.closed) return
    const run = sess.active
    const interactions = [...sess.interactions.keys()]
    sess.closed = true
    for (const [, p] of sess.pending) p.reject(new Error(message))
    sess.pending.clear()
    for (const [k, v] of [...this.sessions.entries()]) {
      if (v === sess) this.sessions.delete(k)
    }
    if (run) {
      sess.active = undefined
      if (run.runId) this.runs.delete(run.runId)
      if (!run.cancelled) run.emit({ type: 'failed', runId: run.runId, error: message })
    }
    void interactions
    sess.interactions.clear()
  }

  private emitControl(sess: ClaudeSession): void {
    const run = sess.active
    if (run && !run.cancelled) run.emit({ type: 'control', state: sess.control })
  }

  private handleRateLimitEvent(sess: ClaudeSession, frame: Record<string, unknown>): void {
    const info = asRecord(frame.rate_limit_info)
    if (!info) return
    const usedRaw = numOf(info.utilization)
    if (usedRaw === undefined) return
    const id = asString(info.rateLimitType) ?? 'five_hour'
    const usedPercent = pctOf(usedRaw)
    const resetsRaw = numOf(info.resetsAt)
    const resetsAt = resetsRaw !== undefined ? (resetsRaw < 1e12 ? resetsRaw * 1000 : resetsRaw) : undefined
    const statusRaw = asString(info.status)
    const status: ExternalQuotaWindow['status'] = statusRaw === 'rejected'
      ? 'exhausted'
      : statusRaw === 'allowed_warning' ? 'warning' : 'ok'
    const label = claudeWindowLabel(id)
    const next: ExternalQuotaWindow = {
      id,
      ...(label ? { label } : {}),
      usedPercent,
      remainingPercent: pctOf(100 - usedPercent),
      ...(resetsAt ? { resetsAt } : {}),
      status,
    }
    const windows = [...(this.quota?.windows ?? [])]
    const idx = windows.findIndex((w) => w.id === id)
    if (idx >= 0) windows[idx] = { ...windows[idx], ...next }
    else windows.push(next)
    this.quota = {
      available: true,
      ...(this.quota?.plan ? { plan: this.quota.plan } : {}),
      windows,
      ...(this.quota?.credits ? { credits: this.quota.credits } : {}),
    }
    const run = sess.active
    if (run && !run.cancelled) run.emit({ type: 'usage', quota: this.quota })
  }

  private controlRequest(sess: ClaudeSession, request: Record<string, unknown>, timeoutMs = 15000): Promise<unknown> {
    const requestId = `ls_${++sess.reqSeq}_${Math.random().toString(36).slice(2, 8)}`
    if (!sess.child?.stdin || sess.child.killed) return Promise.reject(new Error('Claude CLI 未运行'))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        sess.pending.delete(requestId)
        reject(new Error(`Claude CLI 控制请求超时（${String(request.subtype ?? 'control')}）`))
      }, timeoutMs)
      timer.unref?.()
      sess.pending.set(requestId, {
        resolve: (v) => { clearTimeout(timer); resolve(v) },
        reject: (e) => { clearTimeout(timer); reject(e) },
      })
      try {
        sess.child?.stdin?.write(`${JSON.stringify({ type: 'control_request', request_id: requestId, request })}\n`)
      } catch (e) {
        sess.pending.get(requestId)?.reject(new Error(errText(e)))
        sess.pending.delete(requestId)
      }
    })
  }

  private writeLine(sess: ClaudeSession, obj: Record<string, unknown>): void {
    sess.child?.stdin?.write(`${JSON.stringify(obj)}\n`)
  }

  private respondRaw(sess: ClaudeSession, requestId: string, result: unknown, error?: string): void {
    const response = error
      ? { subtype: 'error', request_id: requestId, error }
      : { subtype: 'success', request_id: requestId, response: result }
    this.writeLine(sess, { type: 'control_response', response })
  }

  private handleLine(sess: ClaudeSession, line: string): void {
    const text = line.trim()
    if (!text) return
    const j = asRecord(parseJson(text))
    if (!j) {
      this.opts.log?.('warn', 'claude stdout non-json line', { line: text.slice(0, 300) })
      return
    }
    const type = asString(j.type)
    if (type === 'rate_limit_event') {
      this.handleRateLimitEvent(sess, j)
      return
    }
    if (type === 'control_response') {
      const resp = asRecord(j.response)
      const rid = idOf(resp?.request_id)
      if (!rid) return
      const pending = sess.pending.get(rid)
      if (!pending) return
      sess.pending.delete(rid)
      if (resp?.subtype === 'success') pending.resolve(resp.response)
      else pending.reject(new Error(asString(resp?.error) ?? 'Claude 控制请求失败'))
      return
    }
    if (type === 'control_cancel_request') {
      const rid = idOf(j.request_id)
      if (!rid) return
      for (const [id, p] of sess.interactions) {
        if (p.requestId === rid) {
          sess.interactions.delete(id)
          const run = sess.active
          if (run) run.emit({ type: 'interactionResolved', runId: run.runId, interactionId: id })
          break
        }
      }
      return
    }
    if (type === 'control_request') {
      void this.handleIncomingRequest(sess, j)
      return
    }
    if (type === 'system') {
      const sub = asString(j.subtype)
      if (sub === 'init') {
        const sid = asString(j.session_id)
        const cwd = asString(j.cwd)
        const model = asString(j.model)
        const permissionMode = asString(j.permissionMode) ?? asString(j.permission_mode)
        if (sid) this.rekeySession(sess, sid)
        if (cwd) sess.cwd = cwd
        const run = sess.active
        if (run && sid) run.emit({ type: 'meta', sessionId: sid, ...(cwd ? { cwd } : {}), ...(model ? { model } : {}) })
        const next: ExternalControlState = { ...sess.control }
        if (permissionMode) {
          next.permissionMode = normalizeClaudeMode(permissionMode) ?? permissionMode
        }
        if (model && !next.model) next.model = this.modelIdFor(sess, model) ?? model
        sess.control = next
        this.emitControl(sess)
      } else if (sub === 'status') {
        const permissionMode = asString(j.permissionMode) ?? asString(j.permission_mode)
        if (permissionMode) {
          sess.control = {
            ...sess.control,
            permissionMode: normalizeClaudeMode(permissionMode) ?? permissionMode,
          }
          this.emitControl(sess)
        }
      } else if (sub === 'task_started' || sub === 'task_updated' || sub === 'task_notification') {
        const run = sess.active
        if (run && !run.cancelled) this.handleSubagentTaskEvent(run, sub, j)
      }
      return
    }
    const run = sess.active
    if (!run || run.cancelled) return
    const parentId = asString(j.parent_tool_use_id) || undefined
    if (type === 'stream_event') {
      this.handleStreamEvent(run, asRecord(j.event), parentId)
      return
    }
    if (type === 'assistant') {
      const msg = asRecord(j.message)
      const streamKey = parentId ?? ''
      const mid = asString(msg?.id) ?? run.streamMsgIds.get(streamKey) ?? `m${run.streamSeq}`
      const prefix = parentId ? `claude:sub:${parentId}:` : 'claude:'
      const content = msg?.content
      if (Array.isArray(content)) {
        content.forEach((raw, i) => {
          const blk = asRecord(raw)
          if (!blk) return
          const itemId = `${prefix}${mid}:${i}`
          if (blk.type === 'text' && typeof blk.text === 'string' && blk.text.trim()) {
            if (!parentId) run.textSeen = true
            run.emit({
              type: 'item',
              runId: run.runId,
              item: {
                id: itemId,
                kind: 'assistant',
                text: blk.text,
                ...(parentId ? { parentId } : {}),
              },
            })
          } else if (blk.type === 'thinking' && typeof blk.thinking === 'string' && blk.thinking.trim()) {
            run.emit({
              type: 'item',
              runId: run.runId,
              item: {
                id: itemId,
                kind: 'thinking',
                text: blk.thinking,
                ...(parentId ? { parentId } : {}),
              },
            })
          } else if (blk.type === 'tool_use') {
            const callId = asString(blk.id) ?? itemId
            const rawName = asString(blk.name)
            if (rawName) run.toolNames.set(callId, rawName)
            const subagent = isClaudeSubagentTool(rawName)
            if (subagent) run.subagentCalls.add(callId)
            const name = subagent ? 'spawn_subagent' : rawName
            const input = subagent ? normalizeClaudeSubagentInput(blk.input) : blk.input
            const item: ExternalTimelineItem = {
              id: `claude:tool:${callId}`,
              kind: 'tool_call',
              ...(name ? { name } : {}),
              callId,
              input,
              status: 'in_progress',
              ...(parentId ? { parentId } : {}),
            }
            run.toolItems.set(item.id, item)
            run.emit({ type: 'item', runId: run.runId, item })
          }
        })
      }
      return
    }
    if (type === 'user') {
      const msg = asRecord(j.message)
      const content = msg?.content ?? j.content
      const notificationText = typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content.map((raw) => {
              const blk = asRecord(raw)
              return blk?.type === 'text' && typeof blk.text === 'string' ? blk.text : ''
            }).filter(Boolean).join('\n')
          : ''
      if (notificationText && isClaudeTaskNotification(j, notificationText)) {
        this.applyClaudeTaskNotification(run, parseClaudeTaskNotification(notificationText))
        return
      }
      if (!Array.isArray(content)) return
      for (const raw of content) {
        const blk = asRecord(raw)
        if (!blk || blk.type !== 'tool_result') continue
        const callId = asString(blk.tool_use_id)
        const rawName = callId ? run.toolNames.get(callId) : undefined
        const subagent = !!callId && run.subagentCalls.has(callId)
        const name = subagent ? 'spawn_subagent' : rawName
        const toolUseResult = j.tool_use_result ?? j.toolUseResult
        const rawStatus = asString(asRecord(toolUseResult)?.status)
        const asyncLaunch = subagent && (rawStatus === 'async_launched' || asRecord(toolUseResult)?.isAsync === true)
        const output = subagent
          ? formatClaudeSubagentResult({
              toolUseResult,
              content: blk.content ?? blk.output,
              isError: blk.is_error === true,
              callId,
            })
          : stringifyToolResult(blk.content ?? blk.output)
        const item: ExternalTimelineItem = {
          id: `claude:result:${++run.resultSeq}`,
          kind: 'tool_result',
          ...(name ? { name } : {}),
          ...(callId ? { callId } : {}),
          ...(parentId ? { parentId } : {}),
          output,
          status: blk.is_error === true ? 'failed' : asyncLaunch ? 'in_progress' : 'completed',
        }
        run.emit({ type: 'item', runId: run.runId, item })
        if (subagent && callId) run.subagentResults.set(callId, item)
      }
      return
    }
    if (type === 'result') {
      const sid = asString(j.session_id)
      if (sid) {
        const prevSid = sess.sessionId
        this.rekeySession(sess, sid)
        if (prevSid !== sid) run.emit({ type: 'meta', sessionId: sid, cwd: sess.cwd })
      }
      const resultUsage = parseClaudeResultUsage(j)
      if (resultUsage) {
        sess.usage = { ...sess.usage, ...resultUsage }
        run.emit({ type: 'usage', session: sess.usage })
      }
      const resultText = asString(j.result)
      if (j.is_error === true) {
        run.emit({ type: 'failed', runId: run.runId, error: resultText || 'Claude CLI 返回错误' })
      } else {
        if (resultText && !run.textSeen) {
          run.emit({ type: 'item', runId: run.runId, item: { id: 'claude:result', kind: 'assistant', text: resultText } })
        }
        run.emit({ type: 'completed', runId: run.runId, ...(sid ?? sess.sessionId ? { sessionId: sid ?? sess.sessionId } : {}) })
      }
      sess.active = undefined
      this.runs.delete(run.runId)
    }
  }

  private handleSubagentTaskEvent(run: ActiveRun, sub: string, j: Record<string, unknown>): void {
    const callId = asString(j.tool_use_id)
    if (!callId) return
    const itemId = `claude:tool:${callId}`
    const existing = run.toolItems.get(itemId)
    if (sub === 'task_started') {
      if (existing) return
      const description = asString(j.description)
      const subagentType = asString(j.subagent_type)
      const prompt = asString(j.prompt)
      const item: ExternalTimelineItem = {
        id: itemId,
        kind: 'tool_call',
        name: 'spawn_subagent',
        callId,
        input: normalizeClaudeSubagentInput({ description, prompt, subagent_type: subagentType }),
        status: 'in_progress',
      }
      run.toolItems.set(itemId, item)
      run.emit({ type: 'item', runId: run.runId, item })
      return
    }
    if (sub !== 'task_notification') return
    const usage = claudeTaskUsage(j.usage)
    const summary = asString(j.summary)
    const result = asString(j.result)
    const agentId = asString(j.agent_id) ?? asString(j.agentId)
    this.applyClaudeTaskNotification(run, {
      ...(agentId ? { taskId: agentId } : {}),
      toolUseId: callId,
      ...(asString(j.status) ? { status: asString(j.status) } : {}),
      ...(summary ? { summary } : {}),
      ...(result ? { result } : {}),
      usage,
    })
  }

  private applyClaudeTaskNotification(run: ActiveRun, n: ClaudeTaskNotification): void {
    const callId = n.toolUseId
    if (!callId) return
    const failed = n.status === 'failed' || n.status === 'error' || n.status === 'errored'
    const status = failed ? 'failed' as const : 'completed' as const
    const output = formatClaudeTaskNotificationResult(n, callId)
    const itemId = `claude:tool:${callId}`
    const existing = run.toolItems.get(itemId)
    const item: ExternalTimelineItem = {
      ...(existing ?? {
        id: itemId,
        kind: 'tool_call' as const,
        name: 'spawn_subagent',
        callId,
        input: { title: n.summary ?? 'Agent', task: '' },
        status: 'in_progress' as const,
      }),
      output,
      status,
    }
    run.toolItems.set(itemId, item)
    run.emit({ type: 'item', runId: run.runId, item })
    const resultItem = run.subagentResults.get(callId)
    if (resultItem) {
      const next = { ...resultItem, output, status }
      run.subagentResults.set(callId, next)
      run.emit({ type: 'item', runId: run.runId, item: next })
    }
  }

  private handleStreamEvent(run: ActiveRun, event: Record<string, unknown> | undefined, parentId?: string): void {
    if (!event) return
    const et = asString(event.type)
    const streamKey = parentId ?? ''
    if (et === 'message_start') {
      const msg = asRecord(event.message)
      const mid = asString(msg?.id)
      if (mid) run.streamMsgIds.set(streamKey, mid)
      return
    }
    if (et === 'content_block_delta') {
      const delta = asRecord(event.delta)
      const text = asString(delta?.text) ?? asString(delta?.thinking)
      if (!delta || !text) return
      const mid = run.streamMsgIds.get(streamKey) ?? `m${run.streamSeq}`
      const prefix = parentId ? `claude:sub:${parentId}:` : 'claude:'
      const itemId = `${prefix}${mid}:${idOf(event.index) ?? '0'}`
      if (delta.type === 'thinking_delta') {
        run.emit({ type: 'delta', runId: run.runId, itemId, kind: 'thinking', text, ...(parentId ? { parentId } : {}) })
      } else if (delta.type === 'text_delta') {
        if (!parentId) run.textSeen = true
        run.emit({ type: 'delta', runId: run.runId, itemId, kind: 'assistant', text, ...(parentId ? { parentId } : {}) })
      }
    }
  }

  private modelIdFor(sess: ClaudeSession, resolvedModel: string): string | undefined {
    for (const m of sess.models) {
      if (m.id === resolvedModel) return m.id
    }
    for (const [id, resolved] of sess.resolvedModels) {
      if (resolved === resolvedModel) {
        if (id === 'default') return id
      }
    }
    for (const [id, resolved] of sess.resolvedModels) {
      if (resolved === resolvedModel) return id
    }
    return undefined
  }

  private activeInteraction(
    sess: ClaudeSession,
    it: ExternalInteraction,
    pending: PendingInteraction,
  ): void {
    sess.interactions.set(it.id, pending)
    const run = sess.active
    if (run && !run.cancelled) {
      run.emit({ type: 'status', runId: run.runId, status: 'waiting_interaction' })
      run.emit({ type: 'interaction', runId: run.runId, interaction: it })
    } else {
      sess.interactions.delete(it.id)
      this.respondRaw(sess, pending.requestId, { behavior: 'deny', message: '当前没有运行中的对话' })
    }
  }

  private async handleIncomingRequest(sess: ClaudeSession, frame: Record<string, unknown>): Promise<void> {
    const requestId = idOf(frame.request_id)
    const req = asRecord(frame.request)
    if (!requestId || !req) return
    const subtype = asString(req.subtype)
    if (subtype === 'can_use_tool') {
      const toolName = asString(req.tool_name) ?? 'tool'
      const input = asRecord(req.input) ?? {}
      const now = Date.now()
      if (toolName === 'AskUserQuestion') {
        const questions = parseClaudeQuestions(input.questions)
        const first = questions[0]
        const interaction: ExternalInteraction = {
          id: `claude:${requestId}`,
          kind: 'question',
          title: asString(req.title) ?? '需要回答',
          ...(asString(req.description) ? { message: asString(req.description) } : {}),
          ...(first?.options ? { options: first.options } : {}),
          ...(first?.multiSelect !== undefined ? { multiSelect: first.multiSelect } : {}),
          allowFreeText: true,
          ...(questions.length ? { questions } : {}),
          createdAt: now,
        }
        this.activeInteraction(sess, interaction, {
          requestId,
          protocol: 'control_request',
          toolName,
          input,
          kind: 'question',
        })
        return
      }
      if (toolName === 'ExitPlanMode') {
        const plan = asString(input.plan) ?? (() => {
          try { return JSON.stringify(input, null, 2) } catch { return '' }
        })()
        const interaction: ExternalInteraction = {
          id: `claude:${requestId}`,
          kind: 'plan',
          title: '批准计划',
          message: 'Claude 已完成计划，确认是否按此执行',
          detail: plan,
          createdAt: now,
        }
        this.activeInteraction(sess, interaction, {
          requestId,
          protocol: 'control_request',
          toolName,
          input,
          kind: 'plan',
        })
        return
      }
      const title = asString(req.title) ?? asString(req.display_name) ?? `允许 ${toolName}？`
      const message = asString(req.description) ?? asString(req.decision_reason) ?? (asString(req.blocked_path) ? `路径：${asString(req.blocked_path)}` : undefined)
      const risk = toolName === 'Bash' || toolName === 'PowerShell' ? 'high' : 'medium'
      const interaction: ExternalInteraction = {
        id: `claude:${requestId}`,
        kind: 'permission',
        title,
        ...(message ? { message } : {}),
        tool: toolName,
        ...(toolDetail(input) ? { detail: toolDetail(input) } : {}),
        risk,
        createdAt: now,
      }
      const suggestions = Array.isArray(req.permission_suggestions) ? req.permission_suggestions : undefined
      this.activeInteraction(sess, interaction, {
        requestId,
        protocol: 'control_request',
        toolName,
        input,
        ...(suggestions ? { suggestions } : {}),
        kind: 'permission',
      })
      return
    }
    if (subtype === 'request_user_dialog') {
      const payload = asRecord(req.payload) ?? {}
      const questions = parseClaudeQuestions(payload.questions)
      if (questions.length) {
        const first = questions[0]
        const interaction: ExternalInteraction = {
          id: `claude:${requestId}`,
          kind: 'question',
          title: asString(payload.title) ?? '需要回答',
          ...(first?.options ? { options: first.options } : {}),
          ...(first?.multiSelect !== undefined ? { multiSelect: first.multiSelect } : {}),
          allowFreeText: true,
          questions,
          createdAt: Date.now(),
        }
        this.activeInteraction(sess, interaction, {
          requestId,
          protocol: 'user_dialog',
          input: payload,
          kind: 'question',
        })
        return
      }
      if (asString(payload.plan)) {
        const interaction: ExternalInteraction = {
          id: `claude:${requestId}`,
          kind: 'plan',
          title: '批准计划',
          detail: asString(payload.plan),
          createdAt: Date.now(),
        }
        this.activeInteraction(sess, interaction, {
          requestId,
          protocol: 'user_dialog',
          input: payload,
          kind: 'plan',
        })
        return
      }
      this.respondRaw(sess, requestId, { behavior: 'cancelled' })
      return
    }
    this.respondRaw(sess, requestId, undefined, `不支持的交互请求：${subtype ?? 'unknown'}`)
  }

  private claudeAnswers(input: Record<string, unknown>, response: ExternalInteractionResponse): Record<string, string> {
    const rawQuestions = Array.isArray(input.questions) ? input.questions : []
    const qs = rawQuestions.map((x) => asRecord(x)).filter((x): x is Record<string, unknown> => !!x)
    const out: Record<string, string> = {}
    qs.forEach((q, i) => {
      const question = asString(q.question) ?? asString(q.text) ?? ''
      if (!question) return
      const qid = `q${i}`
      const picked = response.questionAnswers?.[qid]
      const fallback = i === 0 && response.answers?.length ? response.answers : undefined
      const values = picked?.length ? picked : fallback
      if (values?.length) {
        out[question] = values.join(', ')
      } else if (i === 0 && response.text?.trim()) {
        out[question] = response.text.trim()
      }
    })
    if (!Object.keys(out).length) {
      const first = qs[0]
      const question = asString(first?.question) ?? asString(first?.text) ?? 'response'
      const text = response.text?.trim() || response.answers?.join(', ') || ''
      if (text) out[question] = text
    }
    return out
  }

  private responseResult(pending: PendingInteraction, response: ExternalInteractionResponse): unknown {
    if (pending.protocol === 'user_dialog') {
      if (pending.kind === 'question') {
        return { behavior: 'completed', result: { answers: this.claudeAnswers(pending.input, response) } }
      }
      return { behavior: 'completed', result: { approved: response.decision === 'approve' || response.decision === 'allow' } }
    }
    if (pending.kind === 'question' || pending.toolName === 'AskUserQuestion') {
      if (response.decision === 'deny' || response.decision === 'reject') {
        return { behavior: 'deny', message: '用户跳过或拒绝了提问' }
      }
      return { behavior: 'allow', updatedInput: { ...pending.input, answers: this.claudeAnswers(pending.input, response) } }
    }
    if (pending.kind === 'plan') {
      const ok = response.decision === 'approve' || response.decision === 'allow'
      return ok
        ? { behavior: 'allow' }
        : { behavior: 'deny', message: '用户拒绝了该计划' }
    }
    if (response.decision === 'allow_session') {
      return {
        behavior: 'allow',
        ...(pending.suggestions?.length ? { updatedPermissions: pending.suggestions } : {}),
      }
    }
    if (response.decision === 'allow') return { behavior: 'allow' }
    return { behavior: 'deny', message: '用户拒绝了该操作' }
  }

  async setModel(target: LiveTarget, model: string, models: ExternalModelOption[]): Promise<ExternalControlResult> {
    const sess = this.ensureSession(target)
    try {
      if (models.length && !models.some((m) => m.id === model)) {
        return { ok: false, state: sess.control, error: `CLI 未提供模型：${model}` }
      }
      await this.ensureStarted(sess)
      const res = await this.controlRequest(sess, { subtype: 'set_model', model })
      const resolved = asString(asRecord(res)?.model)
      if (resolved) sess.resolvedModels.set(model, resolved)
      const appliedEffort = await this.readAppliedEffort(sess)
      const nextControl: ExternalControlState = { ...sess.control, model }
      if (appliedEffort) nextControl.reasoningEffort = appliedEffort
      sess.control = nextControl
      this.emitControl(sess)
      return { ok: true, state: sess.control }
    } catch (e) {
      return { ok: false, state: sess.control, error: errText(e) }
    }
  }

  async setPermissionMode(
    target: LiveTarget,
    mode: string,
    mapping: ExternalPermissionMode,
  ): Promise<ExternalControlResult> {
    const sess = this.ensureSession(target)
    try {
      if (!mapping.supported) return { ok: false, state: sess.control, error: mapping.reason ?? '当前模式不支持' }
      const native = normalizeClaudeMode(mode) ?? mode
      await this.ensureStarted(sess)
      const res = await this.controlRequest(sess, { subtype: 'set_permission_mode', mode: native })
      const effective = normalizeClaudeMode(asString(asRecord(res)?.mode) ?? native) ?? native
      sess.control = { ...sess.control, permissionMode: effective }
      this.emitControl(sess)
      return { ok: true, state: sess.control }
    } catch (e) {
      return { ok: false, state: sess.control, error: errText(e) }
    }
  }

  async setReasoningEffort(
    target: LiveTarget,
    effort: string,
    _models: ExternalModelOption[],
  ): Promise<ExternalControlResult> {
    const sess = this.ensureSession(target)
    try {
      await this.ensureStarted(sess)
      await this.controlRequest(sess, {
        subtype: 'apply_flag_settings',
        settings: { effortLevel: effort },
      })
      const applied = await this.readAppliedEffort(sess)
      sess.control = { ...sess.control, reasoningEffort: applied ?? effort }
      this.emitControl(sess)
      return { ok: true, state: sess.control }
    } catch (e) {
      return { ok: false, state: sess.control, error: errText(e) }
    }
  }

  async getUsage(target: LiveTarget): Promise<{ session?: ExternalSessionUsage; quota?: ExternalQuotaInfo }> {
    const sess = this.ensureSession(target)
    await this.ensureStarted(sess)
    const [usageRes, ctxRes] = await Promise.allSettled([
      this.controlRequest(sess, { subtype: 'get_usage', skip_behaviors: true }, 8000),
      this.controlRequest(sess, { subtype: 'get_context_usage', detail: 'summary' }, 8000),
    ])
    const usageRaw = usageRes.status === 'fulfilled' ? usageRes.value : undefined
    const ctxRaw = ctxRes.status === 'fulfilled' ? ctxRes.value : undefined
    if (usageRaw === undefined && ctxRaw === undefined) {
      const reason = usageRes.status === 'rejected'
        ? usageRes.reason
        : ctxRes.status === 'rejected' ? ctxRes.reason : undefined
      if (this.quota || sess.usage) {
        return {
          ...(sess.usage ? { session: sess.usage } : {}),
          ...(this.quota ? { quota: this.quota } : {}),
        }
      }
      throw new Error(errText(reason ?? '读取 Claude 用量失败'))
    }
    const parsed = parseClaudeUsage(usageRaw, ctxRaw)
    if (parsed.quota) this.quota = parsed.quota
    const session = parsed.session ?? sess.usage
    if (session) sess.usage = session
    return {
      ...(session ? { session } : {}),
      ...(this.quota ? { quota: this.quota } : {}),
    }
  }

  async send(target: LiveTarget, prompt: string, runId: string, emit: (ev: LiveEvent) => void): Promise<void> {
    const sess = this.ensureSession(target)
    if (sess.active) throw new Error('Claude 会话正在运行中，请先停止')
    await this.ensureStarted(sess)
    if (sess.closed) throw new Error('Claude CLI 已退出')
    const run: ActiveRun = {
      runId,
      emit,
      cancelled: false,
      textSeen: false,
      toolNames: new Map(),
      subagentCalls: new Set(),
      toolItems: new Map(),
      subagentResults: new Map(),
      streamMsgIds: new Map(),
      streamSeq: 0,
      resultSeq: 0,
    }
    sess.active = run
    this.runs.set(runId, { sess, run })
    if (sess.sessionId) run.emit({ type: 'meta', sessionId: sess.sessionId, cwd: sess.cwd })
    this.emitControl(sess)
    this.writeLine(sess, {
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: prompt }] },
      parent_tool_use_id: null,
    })
  }

  async respond(runId: string, response: ExternalInteractionResponse): Promise<void> {
    const hit = this.runs.get(runId)
    const sess = hit?.sess ?? this.findSessionByInteraction(response.interactionId)
    if (!sess) throw new Error('交互请求已失效')
    const pending = sess.interactions.get(response.interactionId)
    if (!pending) throw new Error('交互请求已失效')
    const result = this.responseResult(pending, response)
    this.respondRaw(sess, pending.requestId, result)
    sess.interactions.delete(response.interactionId)
    const run = hit?.run ?? sess.active
    if (run) {
      const decision = response.decision ?? (pending.kind === 'question' ? 'answered' : undefined)
      run.emit({
        type: 'interactionResolved',
        runId: run.runId,
        interactionId: response.interactionId,
        ...(decision ? { decision } : {}),
      })
      if (sess.interactions.size === 0 && !run.cancelled) {
        run.emit({ type: 'status', runId: run.runId, status: 'running' })
      }
    }
  }

  private findSessionByInteraction(interactionId: string): ClaudeSession | undefined {
    for (const s of this.sessions.values()) {
      if (s.interactions.has(interactionId)) return s
    }
    return undefined
  }

  async cancel(runId: string): Promise<void> {
    const hit = this.runs.get(runId)
    if (!hit) return
    const { sess, run } = hit
    run.cancelled = true
    sess.active = undefined
    this.runs.delete(runId)
    for (const [id, pending] of [...sess.interactions.entries()]) {
      sess.interactions.delete(id)
      const result = pending.kind === 'question'
        ? { behavior: 'deny', message: '用户已停止本轮' }
        : { behavior: 'deny', message: '用户已停止本轮' }
      this.respondRaw(sess, pending.requestId, result)
    }
    try {
      await this.controlRequest(sess, { subtype: 'interrupt' }, 4000)
    } catch {
      /* 进程退出时由 failSession 统一处理 */
    }
  }

  close(): void {
    for (const sess of new Set(this.sessions.values())) this.dropSession(sess)
    this.sessions.clear()
    this.runs.clear()
  }
}

export async function probeClaude(opts: HostOptions): Promise<CliProbeResult> {
  return new Promise((resolve) => {
    const args = [
      '--output-format', 'stream-json',
      '--verbose',
      '--input-format', 'stream-json',
      '--permission-prompt-tool=stdio',
      '--no-session-persistence',
    ]
    let done = false
    let stderr = ''
    let child: ChildProcess
    const finish = (result: CliProbeResult): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { killChildTree(child) } catch { /* ignore */ }
      resolve(result)
    }
    try {
      child = spawnCli(opts.cliPath, args, { cwd: opts.homeDir, env: opts.env })
    } catch (e) {
      resolve({ capabilities: NO_CAPS, models: [], error: errText(e) })
      return
    }
    const timer = setTimeout(() => {
      finish({
        capabilities: NO_CAPS,
        models: [],
        error: `Claude CLI 协议握手超时${stderr.trim() ? `：${stderr.trim().slice(-300)}` : ''}`,
      })
    }, 8000)
    timer.unref?.()
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (d: string) => { stderr = (stderr + d).slice(-2000) })
    if (child.stdout) {
      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
      rl.on('line', (line) => {
        const j = asRecord(parseJson(line))
        if (!j || j.type !== 'control_response') return
        const resp = asRecord(j.response)
        if (!resp) return
        if (resp.subtype !== 'success') {
          finish({ capabilities: NO_CAPS, models: [], error: asString(resp.error) ?? 'Claude CLI 协议握手失败' })
          return
        }
        const payload = asRecord(resp.response)
        const parsed = parseClaudeModels(payload?.models)
        if (!parsed.models.length) {
          finish({ capabilities: NO_CAPS, models: [], modelsError: 'CLI 未返回可用模型列表', error: 'Claude CLI 未返回可用模型列表' })
          return
        }
        finish({ capabilities: { ...ALL_CAPS, modelsList: true }, models: parsed.models })
      })
    }
    child.on('error', (e: Error) => {
      finish({ capabilities: NO_CAPS, models: [], error: `启动 Claude CLI 失败：${errText(e)}` })
    })
    child.on('exit', (code, signal) => {
      if (done) return
      finish({
        capabilities: NO_CAPS,
        models: [],
        error: `Claude CLI 提前退出（${code ?? signal ?? '未知'}）${stderr.trim() ? `：${stderr.trim().slice(-300)}` : ''}`,
      })
    })
    try {
      child.stdin?.write(`${JSON.stringify({
        type: 'control_request',
        request_id: 'probe_1',
        request: { subtype: 'initialize', hooks: {} },
      })}\n`)
    } catch (e) {
      finish({ capabilities: NO_CAPS, models: [], error: errText(e) })
    }
  })
}
