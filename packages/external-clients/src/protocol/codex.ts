// Codex 原生 app-server JSON-RPC 协议：持久进程 + 模型列表 / 线程 / 回合 +
// 审批与提问服务端请求往返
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
  ExternalQuotaCredits,
  ExternalQuotaInfo,
  ExternalQuotaWindow,
  ExternalSessionUsage,
  ExternalTimelineItem,
} from '@lingshell/shared'
import { killChildTree, spawnCli } from '../cliExec.js'
import { asRecord, asString, parseJson, stringifyToolResult } from '../adapters/common.js'
import type { CliProbeResult, HostOptions, LiveEvent, LiveHost, LiveTarget } from './types.js'

const CODEX_SANDBOXES = ['read-only', 'workspace-write', 'danger-full-access'] as const
const CODEX_APPROVALS = ['untrusted', 'on-request', 'never'] as const

function codexModeId(sandbox: string, approvalPolicy: string): string {
  return `${sandbox} / ${approvalPolicy}`
}

/** Codex 原生沙箱 × 审批策略组合，直接使用原生字段值，不做二次映射 */
export const CODEX_PERMISSIONS: ExternalPermissionMode[] = CODEX_SANDBOXES.flatMap((sandbox) =>
  CODEX_APPROVALS.map((approvalPolicy) => ({
    id: codexModeId(sandbox, approvalPolicy),
    label: codexModeId(sandbox, approvalPolicy),
    sandbox,
    approvalPolicy,
    supported: true,
    ...(sandbox === 'read-only' && approvalPolicy === 'untrusted' ? { isDefault: true } : {}),
    ...(sandbox === 'danger-full-access' || approvalPolicy === 'never'
      ? {
          needsRiskAck: true,
          reason: sandbox === 'danger-full-access'
            ? '会关闭沙箱，CLI 可直接读写任意目录并执行任意命令'
            : '审批策略为 never，CLI 不会弹权限确认（未授权操作可能被直接拒绝）',
        }
      : {}),
  })),
)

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

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** 官方子代理路径形如 /root/toolchain；界面显示去掉 /root/ 前缀的相对名 */
export function codexSubagentDisplayName(value: string | undefined, fallback = 'subagent'): string {
  const raw = value?.trim() ?? ''
  if (!raw) return fallback
  const stripped = raw.startsWith('/root/') ? raw.slice('/root/'.length) : raw.replace(/^\/+/, '')
  return stripped || fallback
}

function targetKey(target: LiveTarget): string {
  if (target.sessionId) return `s:${target.sessionId}`
  if (target.draftId) return `d:${target.draftId}`
  return `c:${target.cwd}`
}

function normalizeSandbox(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    if (raw === 'read-only' || raw === 'workspace-write' || raw === 'danger-full-access') return raw
    return undefined
  }
  const r = asRecord(raw)
  const type = asString(r?.type)
  if (type === 'readOnly') return 'read-only'
  if (type === 'workspaceWrite') return 'workspace-write'
  if (type === 'dangerFullAccess') return 'danger-full-access'
  return undefined
}

function sandboxPolicyOf(sandbox: string): Record<string, unknown> {
  if (sandbox === 'workspace-write') return { type: 'workspaceWrite' }
  if (sandbox === 'danger-full-access') return { type: 'dangerFullAccess' }
  return { type: 'readOnly' }
}



function parseCodexModels(raw: unknown): ExternalModelOption[] {
  const data = Array.isArray(raw) ? raw : (asRecord(raw)?.data as unknown[])
  const models: ExternalModelOption[] = []
  const seen = new Set<string>()
  if (!Array.isArray(data)) return models
  for (const item of data) {
    const r = asRecord(item)
    const id = asString(r?.id) ?? asString(r?.model) ?? (typeof item === 'string' ? item : undefined)
    if (!id || seen.has(id)) continue
    seen.add(id)
    const description = asString(r?.description)
    const efforts: NonNullable<ExternalModelOption['reasoningEfforts']> = []
    if (Array.isArray(r?.supportedReasoningEfforts)) {
      for (const rawEffort of r.supportedReasoningEfforts) {
        const e = asRecord(rawEffort)
        const effortId = asString(e?.reasoningEffort) ?? asString(e?.id) ?? (typeof rawEffort === 'string' ? rawEffort : undefined)
        if (!effortId || efforts.some((x) => x.id === effortId)) continue
        const effortDescription = asString(e?.description)
        efforts.push({
          id: effortId,
          ...(effortDescription ? { description: effortDescription } : {}),
        })
      }
    }
    const defaultEffort = asString(r?.defaultReasoningEffort)
    models.push({
      id,
      label: asString(r?.displayName) ?? id,
      ...(description ? { description } : {}),
      ...(r?.isDefault === true ? { isDefault: true } : {}),
      ...(efforts.length ? { reasoningEfforts: efforts } : {}),
      ...(defaultEffort ? { defaultReasoningEffort: defaultEffort } : {}),
    })
  }
  if (models.length && !models.some((m) => m.isDefault)) models[0] = { ...models[0], isDefault: true }
  return models
}

function numOf(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v)
  return undefined
}

function pctOf(v: number): number {
  return Math.max(0, Math.min(100, Math.round(v * 10) / 10))
}

function codexWindowLabel(id: string, durationMins?: number, limitName?: string): string {
  if (durationMins === 300) return '5 小时额度'
  if (durationMins === 10080) return '7 天额度'
  if (durationMins && durationMins > 0) {
    if (durationMins % 1440 === 0) return `${durationMins / 1440} 天额度`
    if (durationMins % 60 === 0) return `${durationMins / 60} 小时额度`
    return `${durationMins} 分钟额度`
  }
  if (id === 'primary') return '主额度'
  if (id === 'secondary') return '次额度'
  return limitName || '额度'
}

function addCodexRateWindows(
  windows: ExternalQuotaWindow[],
  snapshot: Record<string, unknown>,
  prefix = '',
): void {
  for (const key of ['primary', 'secondary'] as const) {
    const w = asRecord(snapshot[key])
    if (!w) continue
    const usedRaw = numOf(w.usedPercent)
    if (usedRaw === undefined) continue
    const usedPercent = pctOf(usedRaw)
    const durationMins = numOf(w.windowDurationMins)
    const resetsRaw = numOf(w.resetsAt)
    const resetsAt = resetsRaw !== undefined ? (resetsRaw < 1e12 ? resetsRaw * 1000 : resetsRaw) : undefined
    const id = prefix ? `${prefix}:${key}` : key
    windows.push({
      id,
      label: codexWindowLabel(id, durationMins, asString(snapshot.limitName)),
      usedPercent,
      remainingPercent: pctOf(100 - usedPercent),
      ...(resetsAt ? { resetsAt } : {}),
      ...(durationMins !== undefined ? { durationMins } : {}),
    })
  }
}

function parseCodexRateLimitResponse(raw: unknown): ExternalQuotaInfo | undefined {
  const r = asRecord(raw)
  if (!r) return undefined
  const snapshot = asRecord(r.rateLimits)
  if (!snapshot) return { available: false, windows: [], note: '当前账号没有可用的套餐额度信息' }
  const windows: ExternalQuotaWindow[] = []
  addCodexRateWindows(windows, snapshot)
  const rawCredits = asRecord(snapshot.credits)
  let credits: ExternalQuotaCredits | undefined
  if (rawCredits) {
    const balance = asString(rawCredits.balance)
    credits = {
      ...(typeof rawCredits.hasCredits === 'boolean' ? { hasCredits: rawCredits.hasCredits } : {}),
      ...(typeof rawCredits.unlimited === 'boolean' ? { unlimited: rawCredits.unlimited } : {}),
      ...(balance ? { balance } : {}),
    }
  }
  const plan = asString(snapshot.planType)
  return {
    available: windows.length > 0 || !!credits?.hasCredits || credits?.unlimited === true,
    ...(plan ? { plan } : {}),
    windows,
    ...(credits ? { credits } : {}),
    ...(windows.length ? {} : { note: '当前账号没有可用的套餐额度窗口' }),
  }
}

function mergeCodexQuota(prev: ExternalQuotaInfo | undefined, next: ExternalQuotaInfo): ExternalQuotaInfo {
  if (!prev || !prev.windows.length) return next
  const windows = [...prev.windows]
  for (const w of next.windows) {
    const idx = windows.findIndex((x) => x.id === w.id)
    if (idx >= 0) windows[idx] = { ...windows[idx], ...w }
    else windows.push(w)
  }
  return {
    ...next,
    windows,
    ...(next.credits ?? prev.credits ? { credits: next.credits ?? prev.credits } : {}),
    ...(next.plan ?? prev.plan ? { plan: next.plan ?? prev.plan } : {}),
  }
}

function parseCodexTokenUsage(raw: unknown): ExternalSessionUsage | undefined {
  const tu = asRecord(raw)
  if (!tu) return undefined
  const total = asRecord(tu.total)
  const last = asRecord(tu.last)
  if (!total && !last) return undefined
  const mapBreakdown = (b: Record<string, unknown> | undefined) => {
    if (!b) return undefined
    const input = numOf(b.inputTokens) ?? 0
    const cached = numOf(b.cachedInputTokens) ?? 0
    const cacheWrite = numOf(b.cacheWriteInputTokens) ?? 0
    const output = numOf(b.outputTokens) ?? 0
    const reasoning = numOf(b.reasoningOutputTokens) ?? 0
    const totalTokens = numOf(b.totalTokens) ?? (input + cached + cacheWrite + output)
    return { input, cached, cacheWrite, output, reasoning, totalTokens }
  }
  const t = mapBreakdown(total)
  const l = mapBreakdown(last)
  const session: ExternalSessionUsage = {}
  if (t) {
    session.inputTokens = Math.max(0, t.input - t.cached - t.cacheWrite)
    session.outputTokens = t.output
    session.cacheReadTokens = t.cached
    session.cacheWriteTokens = t.cacheWrite
    session.thinkingTokens = t.reasoning
    session.totalTokens = t.totalTokens
  }
  const max = numOf(tu.modelContextWindow)
  if (max !== undefined) session.contextMaxTokens = max
  const used = l?.totalTokens ?? (l ? l.input + l.cached + l.cacheWrite + l.output : undefined)
  if (used !== undefined) {
    session.contextUsedTokens = used
    session.lastInputTokens = Math.max(0, (l?.input ?? 0) - (l?.cached ?? 0) - (l?.cacheWrite ?? 0))
    session.lastOutputTokens = l?.output ?? 0
    session.lastCacheReadTokens = l?.cached ?? 0
    if (l?.cacheWrite) session.lastCacheWriteTokens = l.cacheWrite
    if (l?.reasoning) session.lastThinkingTokens = l.reasoning
    if (max !== undefined) {
      session.contextRemainingTokens = Math.max(0, max - used)
      if (max > 0) session.contextUsedPercent = pctOf((used / max) * 100)
    }
  }
  session.updatedAt = Date.now()
  return Object.keys(session).length ? session : undefined
}

function mergeCodexAccountUsage(existing: ExternalSessionUsage | undefined, raw: unknown): ExternalSessionUsage | undefined {
  const r = asRecord(raw)
  const tu = asRecord(r?.threadUsage)
  if (!tu) return existing
  const next: ExternalSessionUsage = { ...(existing ?? {}) }
  const costUsdMicros = numOf(tu.nativeUsageUsdMicros) ?? numOf(tu.estimatedUsageUsdMicros)
  if (costUsdMicros !== undefined) next.costUsd = costUsdMicros / 1e6
  const groups = Array.isArray(tu.groups) ? tu.groups : []
  if (groups.length && !next.totalTokens) {
    let input = 0
    let cached = 0
    let output = 0
    let total = 0
    for (const group of groups) {
      const g = asRecord(group)
      if (!g) continue
      input += numOf(g.inputTokens) ?? 0
      cached += numOf(g.cachedInputTokens) ?? 0
      output += numOf(g.outputTokens) ?? 0
      total += numOf(g.totalTokens) ?? 0
    }
    if (total || input || output) {
      next.inputTokens = input
      next.cacheReadTokens = cached
      next.outputTokens = output
      next.totalTokens = total || input + cached + output
    }
  }
  if (!Object.keys(next).length) return existing
  next.updatedAt = Date.now()
  return next
}

function parseCodexQuestions(raw: unknown): ExternalInteractionQuestion[] {
  if (!Array.isArray(raw)) return []
  const out: ExternalInteractionQuestion[] = []
  raw.forEach((item, i) => {
    const q = asRecord(item)
    if (!q) return
    const question = asString(q.question) ?? asString(q.text) ?? ''
    if (!question.trim()) return
    const qid = asString(q.id) ?? `q${i}`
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
      id: qid,
      ...(header ? { header } : {}),
      question,
      ...(options?.length ? { options } : {}),
      multiSelect: false,
      allowFreeText: true,
    })
  })
  return out
}

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

interface PendingInteraction {
  requestId: string | number
  method: string
  params: Record<string, unknown>
  kind: ExternalInteraction['kind']
  questionIds?: string[]
}

interface CodexRun {
  runId: string
  emit: (ev: LiveEvent) => void
  threadId: string
  turnId?: string
  cancelled: boolean
  toolNames: Map<string, string>
  seq: number
}

interface CodexThread {
  key: string
  cwd: string
  isDraft: boolean
  hasTurns: boolean
  threadId?: string
  loaded: boolean
  model?: string
  reasoningEffort?: string
  approvalPolicy: string
  sandbox: string
  modeId: string
  control: ExternalControlState
  active?: CodexRun
  interactions: Map<string, PendingInteraction>
  overrideModel?: string
  overridePermission?: boolean
  overrideEffort?: string
  startSeq: number
  /** 已取消 / 已被新回合取代的 turnId，迟到的 started / completed 通知必须忽略 */
  staleTurnIds: Set<string>
}

function textList(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) {
    return raw
      .map((x) => {
        if (typeof x === 'string') return x
        const r = asRecord(x)
        if (!r) return ''
        return asString(r.text) ?? asString(r.content) ?? asString(r.thinking) ?? ''
      })
      .filter(Boolean)
      .join('\n')
  }
  const r = asRecord(raw)
  if (!r) return ''
  return asString(r.text) ?? asString(r.content) ?? ''
}

function strOf(raw: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const v = asString(raw[key])
    if (v !== undefined && v !== '') return v
  }
  return undefined
}

function numOfField(raw: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const v = raw[key]
    if (typeof v === 'number' && Number.isFinite(v)) return v
  }
  return undefined
}

function pathText(raw: Record<string, unknown>): string | undefined {
  const direct = strOf(raw, 'path', 'pathUri', 'path_uri')
  if (direct) return direct
  const p = asRecord(raw.path)
  if (p) {
    const inner = strOf(p, 'path', 'uri')
    if (inner) return inner
  }
  return undefined
}

/** 官方 strip_user_message_prefix：去掉模型上下文前缀，只保留真正的用户请求 */
export function stripCodexUserMessagePrefix(text: string): string {
  const marker = '## My request for Codex:'
  const idx = text.indexOf(marker)
  return (idx >= 0 ? text.slice(idx + marker.length) : text).trim()
}

/** 提取 Codex 用户输入内容（文本 + 图片/音频/技能/提及占位，兼容 snake_case / camelCase / 旧格式） */
export function codexUserContentText(content: unknown): string {
  if (typeof content === 'string') return content
  const list = Array.isArray(content)
    ? content
    : (content === undefined || content === null ? [] : [content])
  const parts: string[] = []
  for (const entry of list) {
    if (typeof entry === 'string') {
      if (entry) parts.push(entry)
      continue
    }
    const r = asRecord(entry)
    if (!r) continue
    const t = (asString(r.type) ?? '').toLowerCase()
    if (t === 'image' || t === 'input_image' || t === 'local_image') {
      const p = t === 'local_image' ? pathText(r) : undefined
      parts.push(p ? `[图片: ${p}]` : '[图片]')
      continue
    }
    if (t === 'audio' || t === 'input_audio' || t === 'local_audio') {
      const p = t === 'local_audio' ? pathText(r) : undefined
      parts.push(p ? `[音频: ${p}]` : '[音频]')
      continue
    }
    if (t === 'skill') {
      const name = asString(r.name)
      parts.push(name ? `[技能: ${name}]` : '[技能]')
      continue
    }
    if (t === 'mention') {
      const name = asString(r.name)
      parts.push(name ? `[提及: ${name}]` : '[提及]')
      continue
    }
    const text = strOf(r, 'text', 'content', 'thinking')
    if (text !== undefined) {
      if (text) parts.push(text)
      continue
    }
    const p = pathText(r)
    if (p) parts.push(`[附件: ${p}]`)
  }
  return parts.join('\n')
}

/** 工具输出 / FunctionCallOutput 内容转成可展示文本；图片不把 base64 塞进界面 */
export function codexStringifyOutput(output: unknown): string {
  if (output === undefined || output === null) return ''
  if (typeof output === 'string') return output
  if (Array.isArray(output)) {
    const parts: string[] = []
    for (const entry of output) {
      if (typeof entry === 'string') {
        if (entry) parts.push(entry)
        continue
      }
      const r = asRecord(entry)
      if (!r) continue
      const t = (asString(r.type) ?? '').toLowerCase()
      if (t.includes('image')) {
        const p = t.includes('local') ? pathText(r) : undefined
        parts.push(p ? `[图片: ${p}]` : '[图片]')
        continue
      }
      if (t.includes('audio')) {
        const p = t.includes('local') ? pathText(r) : undefined
        parts.push(p ? `[音频: ${p}]` : '[音频]')
        continue
      }
      const text = strOf(r, 'text', 'content', 'output')
      if (text !== undefined) {
        if (text) parts.push(text)
        continue
      }
      parts.push(stringifyToolResult(r))
    }
    return parts.join('\n')
  }
  const r = asRecord(output)
  if (r) {
    if (r.body !== undefined) return codexStringifyOutput(r.body)
    if (Array.isArray(r.contentItems)) return codexStringifyOutput(r.contentItems)
    if (Array.isArray(r.content_items)) return codexStringifyOutput(r.content_items)
    if (typeof r.content === 'string') return r.content
    if (r.content && typeof r.content === 'object') return codexStringifyOutput(r.content)
    const text = strOf(r, 'text', 'output')
    if (text !== undefined) return text
  }
  try {
    return JSON.stringify(output)
  } catch {
    return String(output)
  }
}

function decodeXmlText(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_, ent: string) => {
    const e = ent.toLowerCase()
    if (e === 'lt') return '<'
    if (e === 'gt') return '>'
    if (e === 'amp') return '&'
    if (e === 'quot') return '"'
    if (e === 'apos') return "'"
    if (e.startsWith('#x')) return String.fromCodePoint(Number.parseInt(e.slice(2), 16))
    if (e.startsWith('#')) return String.fromCodePoint(Number.parseInt(e.slice(1), 10))
    return ent
  })
}

/** 旧版 rollout 把 hook prompt 作为用户 XML 文本保存，转成可读片段 */
export function parseHookPromptXml(text: string): string | undefined {
  if (!/<hook_prompt\b/i.test(text)) return undefined
  const chunks: string[] = []
  const re = /<hook_prompt\b[^>]*>([\s\S]*?)<\/hook_prompt>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const t = decodeXmlText(m[1]).trim()
    if (t) chunks.push(t)
  }
  return chunks.length ? chunks.join('\n') : undefined
}

function hookPromptText(raw: Record<string, unknown>): string {
  const fragments = raw.fragments
  if (Array.isArray(fragments)) {
    return fragments
      .map((f) => typeof f === 'string'
        ? f
        : (textList(f) || strOf(asRecord(f) ?? {}, 'text') || ''))
      .filter(Boolean)
      .join('\n')
  }
  if (typeof fragments === 'string') return fragments
  return strOf(raw, 'text') ?? ''
}

/** 按 Codex 官方 render_review_output_text 规则格式化审查结果 */
export function codexReviewText(raw: Record<string, unknown>): string {
  const direct = strOf(raw, 'review')
  if (direct) return direct
  const out = asRecord(raw.reviewOutput) ?? asRecord(raw.review_output)
  if (out) {
    const explanation = (strOf(out, 'overallExplanation', 'overall_explanation') ?? '').trim()
    const findingsRaw = Array.isArray(out.findings) ? out.findings : []
    const findings = findingsRaw.map((entry) => {
      const f = asRecord(entry) ?? {}
      const codeLoc = asRecord(f.codeLocation) ?? asRecord(f.code_location) ?? {}
      const range = asRecord(codeLoc.lineRange) ?? asRecord(codeLoc.line_range)
      const start = numOfField(range ?? {}, 'start')
      const end = numOfField(range ?? {}, 'end')
      const filePath = strOf(codeLoc, 'absoluteFilePath', 'absolute_file_path', 'path')
      const location = filePath
        ? `${filePath}${start !== undefined ? `:${start}-${end ?? start}` : ''}`
        : ''
      return {
        title: strOf(f, 'title') ?? '',
        body: strOf(f, 'body') ?? '',
        location,
      }
    })
    const sections: string[] = []
    if (explanation) sections.push(explanation)
    if (findings.length) {
      const lines: string[] = [
        findings.length > 1 ? 'Full review comments:' : 'Review comment:',
      ]
      for (const f of findings) {
        lines.push('')
        lines.push(`- ${f.title}${f.location ? ` — ${f.location}` : ''}`)
        for (const bodyLine of f.body.split('\n')) lines.push(`  ${bodyLine}`)
      }
      sections.push(lines.join('\n'))
    }
    return sections.join('\n\n').trim() || 'Reviewer failed to output a response.'
  }
  const hint = strOf(raw, 'userFacingHint', 'user_facing_hint', 'hint', 'text')
  if (hint) return hint
  const reviewObj = asRecord(raw.review)
  if (reviewObj) return codexReviewText({ review_output: reviewObj })
  return ''
}

function reviewEnteredText(raw: Record<string, unknown>): string {
  const hint = strOf(raw, 'review', 'userFacingHint', 'user_facing_hint', 'text')
  if (hint) return hint
  const target = raw.target
  if (typeof target === 'string' && target.trim()) return target
  const tr = asRecord(target)
  if (tr) {
    const desc = strOf(tr, 'description', 'url', 'title', 'path', 'branch', 'commit')
    if (desc) return desc
    const kind = strOf(tr, 'type', 'kind')
    if (kind) return `Review: ${kind}`
  }
  return 'Review requested.'
}

function webSearchFields(raw: Record<string, unknown>): {
  query: string
  action: unknown
  results: unknown
} {
  const action = raw.action
  const actionRecord = asRecord(action)
  const query =
    strOf(raw, 'query')
    ?? strOf(actionRecord ?? {}, 'query')
    ?? (() => {
      const queries = actionRecord?.queries
      if (Array.isArray(queries)) {
        const list = queries.filter((x): x is string => typeof x === 'string')
        return list.join('\n')
      }
      return undefined
    })()
    ?? strOf(actionRecord ?? {}, 'url', 'pattern')
    ?? ''
  return { query, action, results: raw.results }
}

function imageGenerationOutput(raw: Record<string, unknown>): {
  revisedPrompt?: string
  savedPath?: string
  fileId?: string
  failure?: unknown
  result?: string
} {
  const revisedPrompt = strOf(raw, 'revisedPrompt', 'revised_prompt')
  let savedPath = strOf(raw, 'savedPath', 'saved_path', 'savedPathDisplay', 'saved_path_display')
  if (!savedPath) {
    const pathUri = raw.savedPathUri ?? raw.saved_path_uri
    if (typeof pathUri === 'string') savedPath = pathUri
    else {
      const uriRecord = asRecord(pathUri)
      savedPath = strOf(uriRecord ?? {}, 'path', 'uri')
    }
  }
  const fileId = strOf(raw, 'fileId', 'file_id')
  const failure = raw.failure
  const inlineResult = asString(raw.result)
  const result = inlineResult
    ? (inlineResult.startsWith('data:') || inlineResult.length > 4000 ? '[image]' : inlineResult)
    : undefined
  return {
    ...(revisedPrompt ? { revisedPrompt } : {}),
    ...(savedPath ? { savedPath } : {}),
    ...(fileId ? { fileId } : {}),
    ...(failure !== undefined && failure !== null ? { failure } : {}),
    ...(result ? { result } : {}),
  }
}

export function isDeliveredPromptOutput(raw: Record<string, unknown>): boolean {
  if (raw.isSteer === true || raw.is_steer === true) return true
  const kind = (asString(raw.kind) ?? '').toLowerCase()
  if (kind === 'delegation' || kind === 'automation') return true
  if (kind && kind !== 'toolresult' && kind !== 'tool_result') return false
  const ns = (strOf(raw, 'namespace') ?? '').toLowerCase()
  const name = (strOf(raw, 'name') ?? '').toLowerCase()
  if (!['codex_app', 'codex_tui'].includes(ns)) return false
  return ['create_thread', 'send_message_to_thread', 'automation_run', 'automation_update']
    .includes(name)
}


/** 把 Codex 线程条目（实时通知与历史 event_msg）映射成外部时间线条目 */
export function codexItemToTimeline(raw: Record<string, unknown>, stage: 'started' | 'completed'): ExternalTimelineItem | undefined {
  const id = asString(raw.id) ?? `item_${Date.now()}`
  const rawType = asString(raw.type) ?? 'tool'
  const type = rawType ? `${rawType.charAt(0).toLowerCase()}${rawType.slice(1)}` : 'tool'
  const statusRaw = asString(raw.status)
  const normalizedStatus = statusRaw
    ? statusRaw.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`).toLowerCase()
    : ''
  const failed = normalizedStatus === 'failed' || normalizedStatus === 'declined'
    || normalizedStatus === 'interrupted' || raw.success === false
    || (raw.error !== undefined && raw.error !== null)
  const inProgress = !failed
    && (stage === 'started' || normalizedStatus === 'in_progress')
  const status: ExternalTimelineItem['status'] =
    failed ? 'failed' : inProgress ? 'in_progress' : 'completed'
  const base: { id: string; callId: string; status: ExternalTimelineItem['status'] } = {
    id: `codex:${id}`,
    callId: id,
    status,
  }
  if (type === 'userMessage') return undefined
  if (type === 'agentMessage') {
    const text = [asString(raw.text), codexUserContentText(raw.content), asString(raw.message)]
      .find((text) => !!text?.trim()) ?? ''
    if (!text.trim()) return undefined
    return { id: `codex:${id}`, kind: 'assistant', text }
  }
  if (type === 'reasoning') {
    const summary = textList(raw.summary ?? raw.summary_text)
    const content = textList(raw.content ?? raw.raw_content)
    const parts = [summary, content]
      .map((s) => s.trim())
      .filter((s, i, a) => !!s && a.indexOf(s) === i)
    const text = parts.join('\n') || asString(raw.text) || ''
    if (!text.trim()) return undefined
    return { id: `codex:${id}`, kind: 'thinking', text }
  }
  if (type === 'plan') {
    const text = asString(raw.text) ?? ''
    return text.trim() ? { id: `codex:${id}`, kind: 'assistant', text } : undefined
  }
  if (type === 'commandExecution') {
    const rawCommand = raw.command ?? raw.cmd ?? ''
    const command = Array.isArray(rawCommand)
      ? rawCommand.map((x) => typeof x === 'string' ? x : stringifyToolResult(x)).join(' ')
      : rawCommand
    const input: Record<string, unknown> = { command }
    const cwd = strOf(raw, 'cwd')
      ?? strOf(asRecord(raw.cwd) ?? {}, 'path', 'uri')
      ?? pathText(raw)
    if (cwd) input.cwd = cwd
    const output = strOf(
      raw,
      'aggregatedOutput', 'aggregated_output',
      'formattedOutput', 'formatted_output',
    ) ?? [strOf(raw, 'stdout'), strOf(raw, 'stderr')].filter(Boolean).join('\n')
    const exitCode = numOfField(raw, 'exitCode', 'exit_code')
    const itemStatus: ExternalTimelineItem['status'] =
      base.status === 'failed' || (statusRaw === undefined && exitCode !== undefined && exitCode !== 0)
        ? 'failed'
        : base.status
    return {
      ...base,
      status: itemStatus,
      kind: 'tool_call',
      name: 'Bash',
      input,
      ...(output ? { output } : {}),
    }
  }
  if (type === 'fileChange') {
    const output = [strOf(raw, 'stdout'), strOf(raw, 'stderr')].filter(Boolean).join('\n')
    return {
      ...base,
      kind: 'tool_call',
      name: 'Edit',
      input: { changes: raw.changes ?? [] },
      ...(output ? { output } : {}),
    }
  }
  if (type === 'mcpToolCall') {
    const server = asString(raw.server) ?? 'mcp'
    const tool = asString(raw.tool) ?? 'tool'
    let output = ''
    if (raw.error !== undefined && raw.error !== null) {
      if (typeof raw.error === 'string') output = raw.error
      else {
        const err = asRecord(raw.error)
        output = strOf(err ?? {}, 'message') ?? stringifyToolResult(raw.error)
      }
    } else if (raw.result !== undefined && raw.result !== null) {
      const result = asRecord(raw.result)
      if (result) {
        const contentText = codexStringifyOutput(result.content)
        if (contentText) output = contentText
        else if (result.structuredContent !== undefined) {
          output = codexStringifyOutput(result.structuredContent)
        } else if (result.structured_content !== undefined) {
          output = codexStringifyOutput(result.structured_content)
        } else {
          output = codexStringifyOutput(result)
        }
      } else {
        output = codexStringifyOutput(raw.result)
      }
    }
    const resultRecord = asRecord(raw.result)
    const resultFailed = resultRecord?.isError === true || resultRecord?.is_error === true
    return {
      ...base,
      status: resultFailed ? 'failed' : base.status,
      kind: 'tool_call',
      name: `mcp__${server}__${tool}`,
      input: raw.arguments,
      ...(output ? { output } : {}),
    }
  }
  if (type === 'webSearch') {
    const fields = webSearchFields(raw)
    const output = fields.results !== undefined && fields.results !== null
      ? codexStringifyOutput(fields.results)
      : ''
    return {
      ...base,
      kind: 'tool_call',
      name: 'WebSearch',
      input: {
        query: fields.query,
        ...(fields.action !== undefined ? { action: fields.action } : {}),
      },
      ...(output ? { output } : {}),
    }
  }
  if (type === 'imageGeneration') {
    const gen = imageGenerationOutput(raw)
    const prompt = strOf(raw, 'prompt') ?? gen.revisedPrompt ?? ''
    const failedGen = raw.failure !== undefined && raw.failure !== null
      || (() => {
        const st = normalizedStatus
        return !!st && !['completed', 'success', 'succeeded', 'in_progress', 'generating'].includes(st)
      })()
    const output = Object.keys(gen).length ? JSON.stringify(gen) : ''
    return {
      ...base,
      status: failedGen ? 'failed' : base.status,
      kind: 'tool_call',
      name: 'ImageGeneration',
      input: { prompt },
      ...(output ? { output } : {}),
    }
  }
  if (type === 'collabAgentToolCall') {
    const rawTool = asString(raw.tool) ?? 'spawnAgent'
    const toolKey = rawTool.replace(/_/g, '').toLowerCase()
    const prompt = asString(raw.prompt) ?? ''
    const receiversRaw = Array.isArray(raw.receiverThreadIds)
      ? raw.receiverThreadIds
      : Array.isArray(raw.receiver_thread_ids) ? raw.receiver_thread_ids : []
    const receivers = receiversRaw.map((x) => asString(x)).filter((x): x is string => !!x)
    const states = asRecord(raw.agentsStates) ?? asRecord(raw.agents_states) ?? {}
    const entries = Object.entries(states).map(([threadId, val]) => {
      const st = asRecord(val)
      let statusValue = asString(st?.status) ?? asString(val) ?? ''
      let message = asString(st?.message)
      if (!statusValue && st) {
        for (const [k, v] of Object.entries(st)) {
          const nk = k.replace(/_/g, '').toLowerCase()
          if (['pendinginit', 'running', 'completed', 'errored', 'interrupted', 'shutdown', 'notfound'].includes(nk)) {
            statusValue = k
            if (!message) message = asString(v) ?? asString(asRecord(v)?.message)
            break
          }
        }
      }
      return {
        threadId,
        status: statusValue.replace(/_/g, '').toLowerCase(),
        message,
      }
    })
    const messages = entries.map((e) => e.message).filter((x): x is string => !!x?.trim())
    const doneStatuses = new Set(['completed', 'errored', 'interrupted', 'shutdown', 'notfound'])
    const allDone = entries.length > 0 && entries.every((e) => doneStatuses.has(e.status))
    const failedCollab = entries.some((e) => ['errored', 'interrupted', 'notfound'].includes(e.status))
    const model = asString(raw.model)
    const reasoningEffort = asString(raw.reasoningEffort) ?? asString(raw.reasoning_effort)
    const itemStatus: ExternalTimelineItem['status'] = failedCollab ? 'failed' : base.status
    // 只有真正的 spawnAgent 才创建子代理卡片；send_message / wait / closeAgent 等
    // 是普通的协作工具调用，不能重复算成新子代理。
    if (toolKey === 'spawnagent') {
      const firstLine = prompt.trim().split('\n')[0] ?? ''
      const title = (firstLine || rawTool).trim().slice(0, 120)
      const output = allDone || messages.length
        ? JSON.stringify({
            subagentId: receivers[0] ?? id,
            status: failedCollab ? 'failed' : 'done',
            summary: messages.join('\n') || (failedCollab ? '子代理执行失败' : '子代理已完成'),
            elapsedMs: 0,
          })
        : undefined
      return {
        ...base,
        status: itemStatus,
        kind: 'tool_call',
        name: 'spawn_subagent',
        input: {
          title,
          task: prompt,
          collab_tool: rawTool,
          ...(receivers.length ? { receiver_thread_ids: receivers } : {}),
          ...(model ? { model } : {}),
          ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        },
        ...(output ? { output } : {}),
      }
    }
    const output = messages.length
      ? messages.join('\n')
      : (Object.keys(states).length ? JSON.stringify(states) : undefined)
    return {
      ...base,
      status: itemStatus,
      kind: 'tool_call',
      name: rawTool,
      input: {
        ...(prompt ? { prompt } : {}),
        ...(receivers.length ? { receiver_thread_ids: receivers } : {}),
        ...(Object.keys(states).length ? { agents_states: states } : {}),
        ...(model ? { model } : {}),
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
      },
      ...(output ? { output } : {}),
    }
  }
  if (type === 'subAgentActivity') {
    const kind = asString(raw.kind) ?? 'started'
    // 交互事件不是子代理生命周期变化，也不代表新子代理
    if (kind === 'interacted') return undefined
    const model = asString(raw.model)
    const effort = asString(raw.reasoningEffort) ?? asString(raw.reasoning_effort)
    const agentPath = asString(raw.agentPath) ?? asString(raw.agent_path)
      ?? asString(raw.agentThreadId) ?? asString(raw.agent_thread_id)
    const agentThreadId = asString(raw.agentThreadId) ?? asString(raw.agent_thread_id)
    const displayName = codexSubagentDisplayName(agentPath ?? agentThreadId)
    const actStatus: ExternalTimelineItem['status'] =
      kind === 'completed' ? 'completed'
        : kind === 'interrupted' ? 'failed'
          : 'in_progress'
    const stateLabel = kind === 'completed' ? '已完成'
      : kind === 'interrupted' ? '已中断'
        : kind === 'started' ? '运行中' : ''
    const text = [stateLabel, model, effort].filter(Boolean).join(' · ')
    return {
      id: `codex:${id}`,
      callId: id,
      kind: 'subagent',
      name: displayName,
      ...(text ? { text } : {}),
      status: actStatus,
    }
  }
  if (type === 'error') {
    const text = asString(raw.message) ?? asString(asRecord(raw.error)?.message) ?? 'Codex 返回错误'
    return { id: `codex:${id}`, kind: 'system', text }
  }
  if (type === 'hookPrompt') {
    const text = hookPromptText(raw)
    if (!text.trim()) return undefined
    return { id: `codex:${id}`, kind: 'system', text }
  }
  if (type === 'functionCallOutput') {
    const output = codexStringifyOutput(raw.output)
    if (isDeliveredPromptOutput(raw) && output.trim()) {
      return { id: `codex:${id}`, kind: 'user', text: output }
    }
    const name = strOf(raw, 'name')
    const callId = strOf(raw, 'callId', 'call_id') ?? base.callId
    return {
      ...base,
      callId,
      kind: 'tool_result',
      ...(name ? { name } : {}),
      output,
    }
  }
  if (type === 'dynamicToolCall') {
    const ns = strOf(raw, 'namespace')
    const tool = strOf(raw, 'tool') ?? 'tool'
    const content = raw.contentItems ?? raw.content_items
    const errorText = raw.error !== undefined && raw.error !== null
      ? codexStringifyOutput(raw.error)
      : ''
    const output = errorText || codexStringifyOutput(content)
    return {
      ...base,
      kind: 'tool_call',
      name: ns ? `${ns}__${tool}` : tool,
      input: raw.arguments,
      ...(output ? { output } : {}),
    }
  }
  if (type === 'imageView') {
    const path = pathText(raw)
    const environmentId = strOf(raw, 'environmentId', 'environment_id')
    return {
      ...base,
      kind: 'tool_call',
      name: 'ViewImage',
      input: {
        ...(path ? { path } : {}),
        ...(environmentId ? { environment_id: environmentId } : {}),
      },
    }
  }
  if (type === 'enteredReviewMode') {
    return { id: `codex:${id}`, kind: 'system', text: reviewEnteredText(raw) }
  }
  if (type === 'exitedReviewMode') {
    const text = codexReviewText(raw) || 'Reviewer failed to output a response.'
    return { id: `codex:${id}`, kind: 'assistant', text }
  }
  if (type === 'contextCompaction') {
    return { id: `codex:${id}`, kind: 'summary', text: '上下文已压缩' }
  }
  if (type === 'sleep') {
    const durationMs = numOfField(raw, 'durationMs', 'duration_ms')
    const text = durationMs !== undefined
      ? `等待 ${Number.isInteger(durationMs / 1000) ? durationMs / 1000 : (durationMs / 1000).toFixed(1)} 秒`
      : '等待'
    return { id: `codex:${id}`, kind: 'system', text }
  }
  if (type === 'extension') {
    const kind = (strOf(raw, 'kind') ?? '').toLowerCase()
    if (kind === 'clock.sleep' || kind === 'sleep') {
      return codexItemToTimeline({ ...raw, type: 'sleep' }, stage)
    }
    if (kind === 'web.search' || kind === 'websearch') {
      return codexItemToTimeline({ ...raw, type: 'webSearch' }, stage)
    }
    if (kind === 'image_gen.generation' || kind === 'imagegeneration' || kind === 'image_generation') {
      return codexItemToTimeline({ ...raw, type: 'imageGeneration' }, stage)
    }
    return {
      ...base,
      kind: 'tool_call',
      name: `Extension: ${strOf(raw, 'kind') ?? 'unknown'}`,
      input: raw,
    }
  }
  return {
    ...base,
    kind: 'tool_call',
    name: type || 'tool',
    input: raw,
  }
}


export function createCodexHost(opts: HostOptions): LiveHost {
  return new CodexHost(opts)
}

class CodexHost implements LiveHost {
  private proc?: ChildProcess
  private ready?: Promise<void>
  private rpcSeq = 0
  private pendingRpc = new Map<number, PendingRpc>()
  private threads = new Map<string, CodexThread>()
  private runs = new Map<string, { thread: CodexThread; run: CodexRun }>()
  private quota?: ExternalQuotaInfo
  private usageByThread = new Map<string, ExternalSessionUsage>()

  constructor(private readonly opts: HostOptions) {}

  async probe(): Promise<CliProbeResult> {
    return probeCodex(this.opts)
  }

  private findThread(target: LiveTarget): CodexThread | undefined {
    if (target.sessionId) {
      const hit = this.threads.get(`s:${target.sessionId}`)
      if (hit) return hit
    }
    if (target.draftId) {
      const hit = this.threads.get(`d:${target.draftId}`)
      if (hit) return hit
    }
    return this.threads.get(`c:${target.cwd}`)
  }

  private ensureThread(target: LiveTarget): CodexThread {
    const found = this.findThread(target)
    if (found) {
      // 草稿在首轮对话前可能已因切模型 / 权限创建过空线程；工作目录改了之后
      // 需要丢弃旧的 thread/start 结果，按新 cwd 重新建空线程（保留模型 / 权限选择）。
      if (found.cwd !== target.cwd && !found.hasTurns && !found.active) {
        found.cwd = target.cwd
        found.loaded = false
      }
      return found
    }
    const mode = CODEX_PERMISSIONS.find((p) => p.isDefault) ?? CODEX_PERMISSIONS[0]
    const sandbox = mode.sandbox ?? 'read-only'
    const approvalPolicy = mode.approvalPolicy ?? 'untrusted'
    const modeId = codexModeId(sandbox, approvalPolicy)
    const thread: CodexThread = {
      key: targetKey(target),
      cwd: target.cwd,
      isDraft: !target.sessionId,
      hasTurns: !!target.sessionId,
      ...(target.sessionId ? { threadId: target.sessionId } : {}),
      loaded: false,
      approvalPolicy,
      sandbox,
      modeId,
      control: { permissionMode: modeId },
      interactions: new Map(),
      startSeq: 0,
      staleTurnIds: new Set(),
    }
    this.threads.set(thread.key, thread)
    return thread
  }

  private findThreadById(threadId: string): CodexThread | undefined {
    for (const t of new Set(this.threads.values())) {
      if (t.threadId === threadId) return t
    }
    return undefined
  }

  private setThreadId(thread: CodexThread, threadId: string): void {
    if (thread.threadId === threadId) {
      this.threads.set(`s:${threadId}`, thread)
      return
    }
    if (thread.threadId) {
      const prevKey = `s:${thread.threadId}`
      if (this.threads.get(prevKey) === thread) this.threads.delete(prevKey)
    }
    thread.threadId = threadId
    this.threads.set(`s:${threadId}`, thread)
    if (thread.key.startsWith('c:')) {
      this.threads.delete(thread.key)
      thread.key = `s:${threadId}`
      this.threads.set(thread.key, thread)
    }
  }

  private applyThreadResponse(thread: CodexThread, result: unknown): void {
    const r = asRecord(result)
    if (!r) return
    const th = asRecord(r.thread)
    const tid = asString(th?.id) ?? asString(r.threadId)
    if (tid) this.setThreadId(thread, tid)
    const model = asString(r.model) ?? asString(th?.model)
    if (model) thread.model = model
    const effort = asString(r.reasoningEffort)
    if (effort) thread.reasoningEffort = effort
    const approval = asString(r.approvalPolicy) ?? asString(r.approval)
    if (approval) thread.approvalPolicy = approval
    const sandbox = normalizeSandbox(r.sandbox)
    if (sandbox) thread.sandbox = sandbox
    thread.modeId = codexModeId(thread.sandbox, thread.approvalPolicy)
    thread.control = {
      ...thread.control,
      ...(thread.model ? { model: thread.model } : {}),
      ...(thread.reasoningEffort ? { reasoningEffort: thread.reasoningEffort } : {}),
      permissionMode: thread.modeId,
    }
    thread.loaded = true
  }

  private async ensureProcess(): Promise<void> {
    if (this.proc && this.proc.exitCode === null && this.ready) return this.ready
    const child = spawnCli(this.opts.cliPath, ['app-server', '--stdio'], {
      cwd: this.opts.homeDir,
      env: this.opts.env,
    })
    this.proc = child
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    if (child.stdout) {
      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
      rl.on('line', (line) => this.handleLine(line))
    }
    child.stderr?.on('data', (d: string) => {
      this.opts.log?.('warn', 'codex app-server stderr', { text: d.slice(-500) })
    })
    child.on('error', (e: Error) => {
      this.failProcess(`Codex app-server 启动失败：${errText(e)}`)
    })
    child.on('exit', (code, signal) => {
      if (this.proc !== child) return
      this.failProcess(`Codex app-server 已退出（${code ?? signal ?? '未知'}）`)
    })
    this.ready = this.rawRpc('initialize', {
      clientInfo: { name: 'lingshell', version: '0.4.0', title: 'LingShell' },
    }, 12000).then(() => undefined).catch((e) => {
      this.failProcess(`Codex app-server 握手失败：${errText(e)}`)
      throw e
    })
    return this.ready
  }

  private rawRpc(method: string, params?: unknown, timeoutMs = 30000): Promise<unknown> {
    if (!this.proc?.stdin || this.proc.killed) return Promise.reject(new Error('Codex app-server 未运行'))
    const id = ++this.rpcSeq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(id)
        reject(new Error(`Codex app-server 请求超时：${method}`))
      }, timeoutMs)
      timer.unref?.()
      this.pendingRpc.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v) },
        reject: (e) => { clearTimeout(timer); reject(e) },
      })
      const frame: Record<string, unknown> = { jsonrpc: '2.0', id, method }
      if (params !== undefined) frame.params = params
      try {
        this.proc?.stdin?.write(`${JSON.stringify(frame)}\n`)
      } catch (e) {
        this.pendingRpc.get(id)?.reject(new Error(errText(e)))
        this.pendingRpc.delete(id)
      }
    })
  }

  private async rpc(method: string, params?: unknown, timeoutMs = 30000): Promise<unknown> {
    await this.ensureProcess()
    return this.rawRpc(method, params, timeoutMs)
  }

  private failProcess(message: string): void {
    const proc = this.proc
    this.proc = undefined
    this.ready = undefined
    if (proc) {
      try { killChildTree(proc) } catch { /* ignore */ }
    }
    for (const [, p] of this.pendingRpc) p.reject(new Error(message))
    this.pendingRpc.clear()
    for (const thread of new Set(this.threads.values())) {
      thread.loaded = false
      const run = thread.active
      thread.active = undefined
      thread.interactions.clear()
      if (run) {
        this.runs.delete(run.runId)
        if (!run.cancelled) run.emit({ type: 'failed', runId: run.runId, error: message })
      }
    }
  }

  private handleLine(line: string): void {
    const text = line.trim()
    if (!text) return
    const j = asRecord(parseJson(text))
    if (!j) {
      this.opts.log?.('warn', 'codex stdout non-json line', { line: text.slice(0, 300) })
      return
    }
    const hasId = j.id !== undefined
    const method = asString(j.method)
    if (hasId && method === undefined) {
      const rid = typeof j.id === 'number' ? j.id : Number(j.id)
      const pending = Number.isFinite(rid) ? this.pendingRpc.get(rid) : undefined
      if (!pending) return
      this.pendingRpc.delete(rid)
      if (j.error !== undefined) {
        const err = asRecord(j.error)
        pending.reject(new Error(asString(err?.message) ?? 'Codex 请求失败'))
      } else {
        pending.resolve(j.result)
      }
      return
    }
    if (hasId && method) {
      void this.handleServerRequest(j.id as string | number, method, asRecord(j.params) ?? {})
      return
    }
    if (method) this.handleNotification(method, asRecord(j.params) ?? {})
  }

  private activeRunOfThread(threadId: string | undefined): { thread: CodexThread; run: CodexRun } | undefined {
    if (!threadId) return undefined
    const thread = this.findThreadById(threadId)
    if (!thread?.active) return undefined
    return { thread, run: thread.active }
  }

  private async startThread(thread: CodexThread): Promise<void> {
    const params: Record<string, unknown> = {
      cwd: thread.cwd,
      approvalPolicy: thread.approvalPolicy,
      sandbox: thread.sandbox,
    }
    if (thread.model) params.model = thread.model
    if (thread.reasoningEffort) params.config = { model_reasoning_effort: thread.reasoningEffort }
    const res = await this.rpc('thread/start', params, 20000)
    this.applyThreadResponse(thread, res)
    thread.isDraft = false
    thread.hasTurns = false
    thread.overrideModel = undefined
    thread.overridePermission = false
    thread.overrideEffort = undefined
  }

  private async ensureThreadLoaded(thread: CodexThread): Promise<void> {
    if (thread.loaded) return
    await this.ensureProcess()
    if (thread.threadId && thread.hasTurns) {
      try {
        const res = await this.rpc('thread/resume', { threadId: thread.threadId, cwd: thread.cwd }, 20000)
        this.applyThreadResponse(thread, res)
        return
      } catch (e) {
        if (!thread.isDraft) throw e
      }
    }
    await this.startThread(thread)
  }

  private emitControl(thread: CodexThread): void {
    const run = thread.active
    if (run && !run.cancelled) run.emit({ type: 'control', state: thread.control })
  }

  async setModel(target: LiveTarget, model: string, models: ExternalModelOption[]): Promise<ExternalControlResult> {
    const thread = this.ensureThread(target)
    const modelOption = models.find((m) => m.id === model)
    if (models.length && !modelOption) {
      return { ok: false, state: thread.control, error: `CLI 未提供模型：${model}` }
    }
    if (thread.active) {
      return { ok: false, state: thread.control, error: '当前会话正在运行中，请先停止再切换模型' }
    }
    try {
      await this.ensureProcess()
      if (thread.reasoningEffort && modelOption) {
        const allowed = (modelOption.reasoningEfforts ?? []).map((e) => e.id)
        const supported = allowed.length > 0 && allowed.includes(thread.reasoningEffort)
        const fallback = modelOption.defaultReasoningEffort && (!allowed.length || allowed.includes(modelOption.defaultReasoningEffort))
          ? modelOption.defaultReasoningEffort
          : undefined
        thread.reasoningEffort = supported ? thread.reasoningEffort : fallback
      }
      if (!thread.threadId || !thread.hasTurns) {
        // 草稿 / 尚无对话的线程：直接用新模型重新开一个线程，避免对空线程做 resume
        thread.model = model
        thread.overrideModel = undefined
        await this.startThread(thread)
        this.emitControl(thread)
        return { ok: true, state: thread.control }
      }
      thread.model = model
      thread.overrideModel = model
      const nextControl: ExternalControlState = { ...thread.control, model }
      if (thread.reasoningEffort) {
        nextControl.reasoningEffort = thread.reasoningEffort
        thread.overrideEffort = thread.reasoningEffort
      } else {
        delete nextControl.reasoningEffort
        thread.overrideEffort = undefined
      }
      thread.control = nextControl
      this.emitControl(thread)
      if (thread.threadId) {
        void this.rpc('thread/resume', {
          threadId: thread.threadId,
          cwd: thread.cwd,
          model,
          approvalPolicy: thread.approvalPolicy,
          sandbox: thread.sandbox,
        }, 12000).catch(() => { /* 运行中的线程由下次 turn/start 覆盖 */ })
      }
      return { ok: true, state: thread.control }
    } catch (e) {
      return { ok: false, state: thread.control, error: errText(e) }
    }
  }

  async setPermissionMode(
    target: LiveTarget,
    mode: string,
    mapping: ExternalPermissionMode,
  ): Promise<ExternalControlResult> {
    const thread = this.ensureThread(target)
    if (!mapping.supported) return { ok: false, state: thread.control, error: mapping.reason ?? '当前模式不支持' }
    if (thread.active) {
      return { ok: false, state: thread.control, error: '当前会话正在运行中，请先停止再切换执行模式' }
    }
    const sandbox = mapping.sandbox ?? 'read-only'
    const approvalPolicy = mapping.approvalPolicy ?? 'untrusted'
    try {
      await this.ensureProcess()
      thread.approvalPolicy = approvalPolicy
      thread.sandbox = sandbox
      thread.modeId = mode
      thread.control = { ...thread.control, permissionMode: thread.modeId }
      if (!thread.threadId || !thread.hasTurns) {
        thread.overridePermission = false
        await this.startThread(thread)
        this.emitControl(thread)
        return { ok: true, state: thread.control }
      }
      thread.overridePermission = true
      this.emitControl(thread)
      if (thread.threadId) {
        void this.rpc('thread/resume', {
          threadId: thread.threadId,
          cwd: thread.cwd,
          ...(thread.model ? { model: thread.model } : {}),
          approvalPolicy,
          sandbox,
        }, 12000).catch(() => { /* 运行中的线程由下次 turn/start 覆盖 */ })
      }
      return { ok: true, state: thread.control }
    } catch (e) {
      return { ok: false, state: thread.control, error: errText(e) }
    }
  }

  async setReasoningEffort(
    target: LiveTarget,
    effort: string,
    _models: ExternalModelOption[],
  ): Promise<ExternalControlResult> {
    const thread = this.ensureThread(target)
    if (thread.active) {
      return { ok: false, state: thread.control, error: '当前会话正在运行中，请先停止再切换思考等级' }
    }
    try {
      await this.ensureProcess()
      thread.reasoningEffort = effort
      thread.control = { ...thread.control, reasoningEffort: effort }
      if (!thread.threadId || !thread.hasTurns) {
        thread.overrideEffort = undefined
        await this.startThread(thread)
        this.emitControl(thread)
        return { ok: true, state: thread.control }
      }
      // 已有对话的线程：下一次 turn/start 用 effort 覆盖，不改写历史线程文件
      thread.overrideEffort = effort
      this.emitControl(thread)
      return { ok: true, state: thread.control }
    } catch (e) {
      return { ok: false, state: thread.control, error: errText(e) }
    }
  }

  async getUsage(target: LiveTarget): Promise<{ session?: ExternalSessionUsage; quota?: ExternalQuotaInfo }> {
    await this.ensureProcess()
    const threadId = target.sessionId
    const [limitsRes, accountRes] = await Promise.allSettled([
      this.rpc('account/rateLimits/read', {
        excludeResetCreditDetails: true,
        ...(threadId ? { threadId } : {}),
      }, 8000),
      this.rpc('account/read', {}, 5000),
    ])
    if (limitsRes.status === 'fulfilled') {
      const parsed = parseCodexRateLimitResponse(limitsRes.value)
      if (parsed) this.quota = mergeCodexQuota(this.quota, parsed)
    } else if (!this.quota) {
      const account = accountRes.status === 'fulfilled' ? asRecord(accountRes.value) : undefined
      const unauth = account?.requiresOpenaiAuth === true && !account.account
      const rawMsg = errText(limitsRes.reason)
      this.quota = {
        available: false,
        windows: [],
        note: unauth || /auth|login/i.test(rawMsg)
          ? '当前未登录 ChatGPT，无法读取套餐额度信息'
          : '无法读取套餐额度信息',
      }
    }
    let session = threadId ? this.usageByThread.get(threadId) : undefined
    if (threadId) {
      try {
        const raw = await this.rpc('account/usage/read', { threadId }, 6000)
        const merged = mergeCodexAccountUsage(session, raw)
        if (merged) {
          session = merged
          this.usageByThread.set(threadId, merged)
        }
      } catch {
        /* 未登录 / 不支持账户用量时保留本地 token 统计 */
      }
    }
    return {
      ...(session ? { session } : {}),
      ...(this.quota ? { quota: this.quota } : { quota: { available: false, windows: [], note: '暂无套餐额度信息' } }),
    }
  }

  private itemToTimeline(raw: Record<string, unknown>, stage: 'started' | 'completed'): ExternalTimelineItem | undefined {
    return codexItemToTimeline(raw, stage)
  }

  private handleNotification(method: string, params: Record<string, unknown>): void {
    const threadId = asString(params.threadId)
    const hit = this.activeRunOfThread(threadId)
    if (method === 'account/rateLimits/updated') {
      const snapshot = asRecord(params.rateLimits)
      if (!snapshot) return
      const parsed = parseCodexRateLimitResponse({ rateLimits: snapshot })
      if (!parsed) return
      this.quota = mergeCodexQuota(this.quota, parsed)
      const seen = new Set<string>()
      for (const thread of new Set(this.threads.values())) {
        const run = thread.active
        if (!run || run.cancelled || seen.has(run.runId)) continue
        seen.add(run.runId)
        run.emit({ type: 'usage', quota: this.quota })
      }
      return
    }
    if (method === 'thread/tokenUsage/updated') {
      if (!threadId) return
      const parsed = parseCodexTokenUsage(params.tokenUsage)
      if (!parsed) return
      const merged: ExternalSessionUsage = { ...(this.usageByThread.get(threadId) ?? {}), ...parsed }
      this.usageByThread.set(threadId, merged)
      if (hit && !hit.run.cancelled) hit.run.emit({ type: 'usage', session: merged })
      return
    }
    if (method === 'item/agentMessage/delta') {
      if (!hit) return
      const delta = asString(params.delta) ?? ''
      if (!delta) return
      const itemId = `codex:${asString(params.itemId) ?? 'assistant'}`
      hit.run.emit({ type: 'delta', runId: hit.run.runId, itemId, kind: 'assistant', text: delta })
      return
    }
    if (method === 'item/reasoning/textDelta' || method === 'item/reasoning/summaryTextDelta' || method === 'item/plan/delta') {
      if (!hit) return
      const delta = asString(params.delta) ?? ''
      if (!delta) return
      const kind = method === 'item/plan/delta' ? 'assistant' : 'thinking'
      const itemId = `codex:${asString(params.itemId) ?? (kind === 'thinking' ? 'reasoning' : 'plan')}`
      hit.run.emit({ type: 'delta', runId: hit.run.runId, itemId, kind, text: delta })
      return
    }
    if (method === 'item/started' || method === 'item/completed') {
      if (!hit) return
      const item = asRecord(params.item)
      if (!item) return
      const mapped = this.itemToTimeline(item, method === 'item/started' ? 'started' : 'completed')
      if (!mapped) return
      hit.run.emit({ type: 'item', runId: hit.run.runId, item: mapped })
      return
    }
    if (method === 'turn/started') {
      const thread = (threadId ? this.findThreadById(threadId) : undefined) ?? hit?.thread
      const run = thread?.active ?? hit?.run
      if (!thread || !run) return
      const turn = asRecord(params.turn)
      const tid = asString(turn?.id)
      if (!tid) return
      if (thread.staleTurnIds.has(tid)) return
      // 新回合已经拿到 turnId 后，迟到的旧 turn/started 不能覆盖它
      if (run.turnId && run.turnId !== tid) {
        thread.staleTurnIds.add(tid)
        return
      }
      run.turnId = tid
      return
    }
    if (method === 'turn/completed') {
      const thread = this.findThreadById(threadId ?? '')
      const run = thread?.active
      if (!thread || !run || !threadId) return
      const turn = asRecord(params.turn)
      const tid = asString(turn?.id)
      // 旧回合取消 / 被新回合取代后，服务端仍可能补发它的完成通知；
      // 必须按 turnId 过滤，不能把当前新回合误标成完成（或写坏 thread.active）。
      if (tid && thread.staleTurnIds.has(tid)) return
      if (tid && run.turnId && run.turnId !== tid) {
        thread.staleTurnIds.add(tid)
        return
      }
      if (tid) thread.staleTurnIds.add(tid)
      const status = asString(turn?.status) ?? 'completed'
      if (status === 'failed' || status === 'error') {
        const err = asRecord(turn?.error)
        run.emit({
          type: 'failed',
          runId: run.runId,
          error: asString(err?.message) ?? asString(err?.codexErrorInfo) ?? 'Codex 回合失败',
        })
      } else if (status === 'interrupted' || status === 'cancelled') {
        run.emit({ type: 'cancelled', runId: run.runId })
      } else {
        run.emit({ type: 'completed', runId: run.runId, sessionId: thread.threadId })
      }
      if (thread.active === run) thread.active = undefined
      this.runs.delete(run.runId)
      return
    }
    if (method === 'error') {
      if (!hit) return
      const err = asRecord(params.error)
      const msg = asString(err?.message) ?? asString(params.message) ?? ''
      if (!msg) return
      hit.run.emit({
        type: 'item',
        runId: hit.run.runId,
        item: { id: `codex:error:${++hit.run.seq}`, kind: 'system', text: msg },
      })
      return
    }
    if (method === 'thread/settings/updated') {
      const thread = this.findThreadById(threadId ?? '')
      if (!thread) return
      const model = asString(params.model)
      const effort = asString(params.reasoningEffort) ?? asString(params.effort)
      const approval = asString(params.approvalPolicy)
      const sandbox = normalizeSandbox(params.sandbox)
      if (model) thread.model = model
      if (effort) thread.reasoningEffort = effort
      if (approval) thread.approvalPolicy = approval
      if (sandbox) thread.sandbox = sandbox
      thread.modeId = codexModeId(thread.sandbox, thread.approvalPolicy)
      thread.control = {
        ...thread.control,
        ...(thread.model ? { model: thread.model } : {}),
        ...(thread.reasoningEffort ? { reasoningEffort: thread.reasoningEffort } : {}),
        permissionMode: thread.modeId,
      }
      this.emitControl(thread)
    }
  }

  private writeServerResponse(requestId: string | number, result: unknown, error?: { code: number; message: string }): void {
    if (!this.proc?.stdin) return
    const frame: Record<string, unknown> = error
      ? { jsonrpc: '2.0', id: requestId, error }
      : { jsonrpc: '2.0', id: requestId, result }
    this.proc.stdin.write(`${JSON.stringify(frame)}\n`)
  }

  private denyPending(pending: PendingInteraction, message: string): void {
    if (pending.kind === 'question') {
      const answers: Record<string, { answers: string[] }> = {}
      for (const qid of pending.questionIds ?? []) answers[qid] = { answers: [] }
      this.writeServerResponse(pending.requestId, { answers })
      return
    }
    if (pending.method === 'item/permissions/requestApproval') {
      this.writeServerResponse(pending.requestId, undefined, { code: -32000, message })
      return
    }
    this.writeServerResponse(pending.requestId, { decision: 'decline' })
  }

  private async handleServerRequest(
    requestId: string | number,
    method: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    const threadId = asString(params.threadId)
    const thread = threadId ? this.findThreadById(threadId) : undefined
    const run = thread?.active
    const interactionId = `codex:${String(requestId)}`
    const now = Date.now()
    if (!thread || !run) {
      let kind: ExternalInteraction['kind'] = 'permission'
      let questionIds: string[] | undefined
      if (method === 'item/tool/requestUserInput') {
        kind = 'question'
        questionIds = parseCodexQuestions(params.questions).map((q) => q.id)
      }
      this.denyPending({ requestId, method, params, kind, ...(questionIds ? { questionIds } : {}) }, '当前没有运行中的对话')
      return
    }
    if (method === 'item/commandExecution/requestApproval') {
      const command = asString(params.command) ?? ''
      const reason = asString(params.reason)
      const cwd = asString(params.cwd)
      const interaction: ExternalInteraction = {
        id: interactionId,
        kind: 'permission',
        title: '允许执行命令？',
        ...(reason ? { message: reason } : cwd ? { message: `目录：${cwd}` } : {}),
        tool: 'shell',
        ...(command ? { detail: command } : {}),
        risk: 'high',
        createdAt: now,
      }
      thread.interactions.set(interactionId, { requestId, method, params, kind: 'permission' })
      run.emit({ type: 'status', runId: run.runId, status: 'waiting_interaction' })
      run.emit({ type: 'interaction', runId: run.runId, interaction })
      return
    }
    if (method === 'item/fileChange/requestApproval') {
      const reason = asString(params.reason)
      const root = asString(params.grantRoot)
      const interaction: ExternalInteraction = {
        id: interactionId,
        kind: 'permission',
        title: '允许修改文件？',
        ...(reason ? { message: reason } : root ? { message: `目录：${root}` } : {}),
        tool: 'Edit',
        risk: 'medium',
        createdAt: now,
      }
      thread.interactions.set(interactionId, { requestId, method, params, kind: 'permission' })
      run.emit({ type: 'status', runId: run.runId, status: 'waiting_interaction' })
      run.emit({ type: 'interaction', runId: run.runId, interaction })
      return
    }
    if (method === 'item/tool/requestUserInput') {
      const questions = parseCodexQuestions(params.questions)
      const first = questions[0]
      const interaction: ExternalInteraction = {
        id: interactionId,
        kind: 'question',
        title: '需要回答',
        ...(first?.options ? { options: first.options } : {}),
        allowFreeText: true,
        ...(questions.length ? { questions } : {}),
        createdAt: now,
      }
      thread.interactions.set(interactionId, {
        requestId,
        method,
        params,
        kind: 'question',
        questionIds: questions.map((q) => q.id),
      })
      run.emit({ type: 'status', runId: run.runId, status: 'waiting_interaction' })
      run.emit({ type: 'interaction', runId: run.runId, interaction })
      return
    }
    if (method === 'item/permissions/requestApproval') {
      const reason = asString(params.reason)
      const cwd = asString(params.cwd)
      const interaction: ExternalInteraction = {
        id: interactionId,
        kind: 'permission',
        title: '允许额外权限？',
        ...(reason ? { message: reason } : cwd ? { message: `目录：${cwd}` } : {}),
        detail: stringifyToolResult(params.permissions),
        risk: 'high',
        createdAt: now,
      }
      thread.interactions.set(interactionId, { requestId, method, params, kind: 'permission' })
      run.emit({ type: 'status', runId: run.runId, status: 'waiting_interaction' })
      run.emit({ type: 'interaction', runId: run.runId, interaction })
      return
    }
    this.writeServerResponse(requestId, undefined, { code: -32601, message: `不支持的交互请求：${method}` })
  }

  private questionAnswersFor(pending: PendingInteraction, response: ExternalInteractionResponse): Record<string, { answers: string[] }> {
    const out: Record<string, { answers: string[] }> = {}
    const ids = pending.questionIds ?? []
    ids.forEach((qid, i) => {
      const picked = response.questionAnswers?.[qid]
      const fallback = i === 0 && response.answers?.length ? response.answers : undefined
      let values = picked?.length ? picked : fallback
      if (!values?.length && i === 0 && response.text?.trim()) values = [response.text.trim()]
      out[qid] = { answers: values ?? [] }
    })
    if (!ids.length) {
      const firstId = 'response'
      const values = response.answers?.length ? response.answers : response.text?.trim() ? [response.text.trim()] : []
      out[firstId] = { answers: values }
    }
    return out
  }

  async send(target: LiveTarget, prompt: string, runId: string, emit: (ev: LiveEvent) => void): Promise<void> {
    const thread = this.ensureThread(target)
    if (thread.active) throw new Error('Codex 会话正在运行中，请先停止')
    await this.ensureProcess()
    await this.ensureThreadLoaded(thread)
    if (!thread.threadId) throw new Error('Codex 线程未创建')
    const run: CodexRun = {
      runId,
      emit,
      threadId: thread.threadId,
      cancelled: false,
      toolNames: new Map(),
      seq: 0,
    }
    thread.active = run
    this.runs.set(runId, { thread, run })
    run.emit({ type: 'meta', sessionId: thread.threadId, cwd: thread.cwd, ...(thread.model ? { model: thread.model } : {}) })
    this.emitControl(thread)
    const params: Record<string, unknown> = {
      threadId: thread.threadId,
      input: [{ type: 'text', text: prompt }],
    }
    if (thread.overrideModel) params.model = thread.overrideModel
    if (thread.overrideEffort) params.effort = thread.overrideEffort
    if (thread.overridePermission) {
      params.approvalPolicy = thread.approvalPolicy
      params.sandboxPolicy = sandboxPolicyOf(thread.sandbox)
    }
    try {
      const res = await this.rpc('turn/start', params, 20000)
      const turn = asRecord(asRecord(res)?.turn)
      const tid = asString(turn?.id)
      if (run.cancelled) {
        // 取消发生在 turn/start 响应回来之前：补发中断，且不要碰可能已经开始的新回合
        if (tid) {
          thread.staleTurnIds.add(tid)
          const thid = thread.threadId
          if (thid) {
            try {
              await this.rpc('turn/interrupt', { threadId: thid, turnId: tid }, 5000)
            } catch {
              /* 回合可能已经退出；忽略即可 */
            }
          }
        }
        return
      }
      if (tid) {
        if (thread.staleTurnIds.has(tid)) return
        if (run.turnId && run.turnId !== tid) {
          thread.staleTurnIds.add(tid)
          return
        }
        run.turnId = tid
      }
      thread.hasTurns = true
      if (thread.active === run) {
        thread.overrideModel = undefined
        thread.overridePermission = false
        thread.overrideEffort = undefined
      }
    } catch (e) {
      if (thread.active === run) thread.active = undefined
      this.runs.delete(runId)
      if (run.cancelled) return
      throw e
    }
  }

  async respond(runId: string, response: ExternalInteractionResponse): Promise<void> {
    const hit = this.runs.get(runId)
    const thread = hit?.thread ?? this.findThreadByIdForInteraction(response.interactionId)
    if (!thread) throw new Error('交互请求已失效')
    const pending = thread.interactions.get(response.interactionId)
    if (!pending) throw new Error('交互请求已失效')
    if (pending.kind === 'question') {
      const answers = this.questionAnswersFor(pending, response)
      const empty = pending.questionIds?.some((qid) => !(answers[qid]?.answers.length)) ?? false
      if (empty) throw new Error('请先回答所有问题')
      this.writeServerResponse(pending.requestId, { answers })
    } else if (pending.method === 'item/permissions/requestApproval') {
      if (response.decision === 'allow' || response.decision === 'allow_session') {
        this.writeServerResponse(pending.requestId, {
          permissions: pending.params.permissions ?? {},
          scope: response.decision === 'allow_session' ? 'session' : 'turn',
        })
      } else {
        this.writeServerResponse(pending.requestId, undefined, { code: -32000, message: '用户拒绝了权限请求' })
      }
    } else {
      const decision = response.decision === 'allow'
        ? 'accept'
        : response.decision === 'allow_session'
          ? 'acceptForSession'
          : 'decline'
      this.writeServerResponse(pending.requestId, { decision })
    }
    thread.interactions.delete(response.interactionId)
    const run = hit?.run ?? thread.active
    if (run) {
      const decision = response.decision ?? (pending.kind === 'question' ? 'answered' : undefined)
      run.emit({
        type: 'interactionResolved',
        runId: run.runId,
        interactionId: response.interactionId,
        ...(decision ? { decision } : {}),
      })
      if (thread.interactions.size === 0 && !run.cancelled) {
        run.emit({ type: 'status', runId: run.runId, status: 'running' })
      }
    }
  }

  private findThreadByIdForInteraction(interactionId: string): CodexThread | undefined {
    for (const t of new Set(this.threads.values())) {
      if (t.interactions.has(interactionId)) return t
    }
    return undefined
  }

  async cancel(runId: string): Promise<void> {
    const hit = this.runs.get(runId)
    if (!hit) return
    const { thread, run } = hit
    run.cancelled = true
    if (run.turnId) thread.staleTurnIds.add(run.turnId)
    if (thread.active === run) thread.active = undefined
    this.runs.delete(runId)
    for (const [id, pending] of [...thread.interactions.entries()]) {
      thread.interactions.delete(id)
      this.denyPending(pending, '用户已停止本轮')
    }
    if (thread.threadId && run.turnId) {
      try {
        await this.rpc('turn/interrupt', { threadId: thread.threadId, turnId: run.turnId }, 5000)
      } catch {
        /* 停止失败时服务仍会立即结束本轮，进程退出会清理状态 */
      }
    }
  }

  close(): void {
    const proc = this.proc
    this.proc = undefined
    this.ready = undefined
    for (const [, p] of this.pendingRpc) p.reject(new Error('Codex 服务已关闭'))
    this.pendingRpc.clear()
    for (const thread of new Set(this.threads.values())) {
      thread.active = undefined
      thread.interactions.clear()
    }
    this.threads.clear()
    this.runs.clear()
    if (proc) killChildTree(proc)
  }
}

export async function probeCodex(opts: HostOptions): Promise<CliProbeResult> {
  return new Promise((resolve) => {
    let done = false
    let stderr = ''
    let seq = 0
    const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
    let child: ChildProcess
    const finish = (result: CliProbeResult): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      for (const [, p] of pending) p.reject(new Error('probe done'))
      pending.clear()
      try { killChildTree(child) } catch { /* ignore */ }
      resolve(result)
    }
    const sendRpc = (method: string, params?: unknown): Promise<unknown> => {
      const id = ++seq
      return new Promise((res, rej) => {
        pending.set(id, { resolve: res, reject: rej })
        const frame: Record<string, unknown> = { jsonrpc: '2.0', id, method }
        if (params !== undefined) frame.params = params
        child.stdin?.write(`${JSON.stringify(frame)}\n`)
      })
    }
    try {
      child = spawnCli(opts.cliPath, ['app-server', '--stdio'], { cwd: opts.homeDir, env: opts.env })
    } catch (e) {
      resolve({ capabilities: NO_CAPS, models: [], error: errText(e) })
      return
    }
    const timer = setTimeout(() => {
      finish({
        capabilities: NO_CAPS,
        models: [],
        error: `Codex app-server 协议握手超时${stderr.trim() ? `：${stderr.trim().slice(-300)}` : ''}`,
      })
    }, 10000)
    timer.unref?.()
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (d: string) => { stderr = (stderr + d).slice(-2000) })
    if (child.stdout) {
      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
      rl.on('line', (line) => {
        const j = asRecord(parseJson(line))
        if (!j || j.id === undefined || asString(j.method)) return
        const id = typeof j.id === 'number' ? j.id : Number(j.id)
        const p = pending.get(id)
        if (!p) return
        pending.delete(id)
        if (j.error !== undefined) {
          const err = asRecord(j.error)
          p.reject(new Error(asString(err?.message) ?? 'Codex 请求失败'))
        } else {
          p.resolve(j.result)
        }
      })
    }
    child.on('error', (e: Error) => {
      finish({ capabilities: NO_CAPS, models: [], error: `启动 Codex CLI 失败：${errText(e)}` })
    })
    child.on('exit', (code, signal) => {
      if (done) return
      finish({
        capabilities: NO_CAPS,
        models: [],
        error: `Codex app-server 提前退出（${code ?? signal ?? '未知'}）${stderr.trim() ? `：${stderr.trim().slice(-300)}` : ''}`,
      })
    })
    void (async () => {
      try {
        await sendRpc('initialize', { clientInfo: { name: 'lingshell', version: '0.4.0', title: 'LingShell' } })
        try {
          const list = await sendRpc('model/list', { includeHidden: false, limit: 100 })
          const models = parseCodexModels(list)
          finish({
            capabilities: { ...ALL_CAPS, modelsList: models.length > 0 },
            models,
            ...(models.length ? {} : { modelsError: 'CLI 未返回模型列表' }),
          })
        } catch (e) {
          finish({ capabilities: { ...ALL_CAPS, modelsList: false }, models: [], modelsError: errText(e) })
        }
      } catch (e) {
        finish({ capabilities: NO_CAPS, models: [], error: `Codex app-server 握手失败：${errText(e)}` })
      }
    })()
  })
}
