// 适配器公共解析：内容块、标题截断、时间戳
export const asRecord = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined

export const asString = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

export const toMs = (v: unknown): number | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string') {
    const n = Date.parse(v)
    if (Number.isFinite(n)) return n
  }
  return undefined
}

export function clipTitle(s: string, max = 80): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

export function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const b of content) {
      const r = asRecord(b)
      if (!r) continue
      if (typeof r.text === 'string') parts.push(r.text)
      else if (typeof r.content === 'string') parts.push(r.content)
      else if (typeof r.thinking === 'string') parts.push(r.thinking)
    }
    return parts.join('\n')
  }
  const r = asRecord(content)
  if (r && typeof r.text === 'string') return r.text
  return ''
}

export function stringifyToolResult(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((b) => {
        const r = asRecord(b)
        if (r && typeof r.text === 'string') return r.text
        if (r && typeof r.content === 'string') return r.content
        return ''
      })
      .filter(Boolean)
      .join('\n')
  }
  if (content === undefined || content === null) return ''
  try {
    return JSON.stringify(content)
  } catch {
    return String(content)
  }
}

/** 尝试解析 JSON 行；失败返回 undefined */
export function parseJson(line: string): unknown {
  const t = line.trim()
  if (!t || (t[0] !== '{' && t[0] !== '[')) return undefined
  try {
    return JSON.parse(t)
  } catch {
    return undefined
  }
}

/** Claude Code 的子代理工具名（新版 Agent，旧版 Task） */
export function isClaudeSubagentTool(name: string | undefined): boolean {
  return name === 'Agent' || name === 'Task'
}

/** 把 Claude 子代理工具调用归一成原生 spawn_subagent 的入参形状 */
export function normalizeClaudeSubagentInput(raw: unknown): Record<string, unknown> {
  const input = asRecord(raw) ?? {}
  const prompt = typeof input.prompt === 'string' ? input.prompt : typeof input.task === 'string' ? input.task : ''
  const description = typeof input.description === 'string' ? input.description : ''
  const subagentType = asString(input.subagent_type) ?? asString(input.agent_type)
  const agentName = asString(input.name)
  const title = (description || agentName || subagentType || prompt.split('\n')[0] || 'Agent').trim()
  return {
    ...input,
    title,
    task: prompt || description,
    ...(subagentType ? { subagent_type: subagentType } : {}),
  }
}

function numOrUndef(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v)
  return undefined
}

function cleanHandback(text: string): string {
  const withoutUsage = text.replace(/<usage>[\s\S]*?<\/usage>/gi, '').trim()
  const marker = /\[Subagent hand-back\][\s\S]*?report follows:\s*/i
  return withoutUsage.replace(marker, '').trim() || withoutUsage
}

/** 把 Claude 子代理的 tool_use_result / tool_result 文本归一成原生 SubagentResult JSON */
export function formatClaudeSubagentResult(opts: {
  toolUseResult?: unknown
  content?: unknown
  isError?: boolean
  callId?: string
  statusHint?: string
  summaryHint?: string
  elapsedMsHint?: number
  tokensHint?: number
  toolUsesHint?: number
  agentIdHint?: string
}): string {
  const r = asRecord(opts.toolUseResult)
  const rawText = opts.summaryHint ?? stringifyToolResult(r?.content ?? r?.result ?? r?.output ?? opts.content)
  const summary = rawText ? cleanHandback(rawText) : ''
  const statusRaw = asString(r?.status) ?? opts.statusHint
  const failed = opts.isError === true || statusRaw === 'failed' || statusRaw === 'error' || statusRaw === 'errored'
  // 异步启动的后台子代理：工具立即返回 async_launched，此时还没有结果，状态应为 running
  const launched = !failed && statusRaw !== 'blocked'
    && (statusRaw === 'async_launched' || statusRaw === 'running' || statusRaw === 'in_progress'
      || (r?.isAsync === true && !statusRaw))
  const status = failed ? 'failed' : statusRaw === 'blocked' ? 'blocked' : launched ? 'running' : 'done'
  const agentId = asString(r?.agentId) ?? asString(r?.agent_id) ?? asString(r?.subagentId)
    ?? opts.agentIdHint ?? opts.callId ?? 'subagent'
  const elapsed = numOrUndef(r?.totalDurationMs) ?? numOrUndef(r?.durationMs) ?? numOrUndef(r?.duration_ms)
    ?? opts.elapsedMsHint ?? 0
  const tokens = numOrUndef(r?.totalTokens) ?? numOrUndef(r?.tokens) ?? opts.tokensHint
  const toolUses = numOrUndef(r?.totalToolUseCount) ?? numOrUndef(r?.toolUses) ?? opts.toolUsesHint
  return JSON.stringify({
    subagentId: agentId,
    status,
    summary: summary || (failed ? '子代理执行失败' : launched ? '正在后台运行' : '子代理已完成'),
    elapsedMs: launched ? 0 : elapsed,
    ...(tokens !== undefined ? { tokens } : {}),
    ...(toolUses !== undefined ? { toolUses } : {}),
  })
}

/** 子代理通知（task_notification）里的 usage 字段 */
export function claudeTaskUsage(raw: unknown): { elapsedMs?: number; tokens?: number; toolUses?: number } {
  const r = asRecord(raw)
  return {
    ...(numOrUndef(r?.duration_ms) !== undefined ? { elapsedMs: numOrUndef(r?.duration_ms) } : {}),
    ...(numOrUndef(r?.total_tokens) !== undefined ? { tokens: numOrUndef(r?.total_tokens) } : {}),
    ...(numOrUndef(r?.tool_uses) !== undefined ? { toolUses: numOrUndef(r?.tool_uses) } : {}),
  }
}

export interface ClaudeTaskNotification {
  taskId?: string
  toolUseId?: string
  outputFile?: string
  status?: string
  summary?: string
  result?: string
  usage: { elapsedMs?: number; tokens?: number; toolUses?: number }
}

/** Claude 后台子代理完成时注入的 <task-notification> 记录（不应作为用户消息展示） */
export function isClaudeTaskNotification(r: Record<string, unknown>, text?: string): boolean {
  if (asString(asRecord(r.origin)?.kind) === 'task-notification') return true
  return !!text && /^\s*<task-notification[\s>]/.test(text)
}

/** 解析 <task-notification>...</task-notification> XML 文本 */
export function parseClaudeTaskNotification(text: string): ClaudeTaskNotification {
  const tag = (name: string): string | undefined => {
    const m = new RegExp(`<${name}>([\\s\\S]*?)<\\/${name}>`, 'i').exec(text)
    const v = m?.[1]?.trim()
    return v || undefined
  }
  const numTag = (name: string): number | undefined => {
    const raw = tag(name)
    return raw !== undefined ? numOrUndef(raw) : undefined
  }
  const elapsedMs = numTag('duration_ms')
  const tokens = numTag('subagent_tokens') ?? numTag('total_tokens')
  const toolUses = numTag('tool_uses')
  return {
    ...(tag('task-id') ? { taskId: tag('task-id') } : {}),
    ...(tag('tool-use-id') ? { toolUseId: tag('tool-use-id') } : {}),
    ...(tag('output-file') ? { outputFile: tag('output-file') } : {}),
    ...(tag('status') ? { status: tag('status') } : {}),
    ...(tag('summary') ? { summary: tag('summary') } : {}),
    ...(tag('result') ? { result: tag('result') } : {}),
    usage: {
      ...(elapsedMs !== undefined ? { elapsedMs } : {}),
      ...(tokens !== undefined ? { tokens } : {}),
      ...(toolUses !== undefined ? { toolUses } : {}),
    },
  }
}

/** 把子代理完成通知归一成 spawn_subagent 工具卡 / 右上角徽标使用的 SubagentResult JSON */
export function formatClaudeTaskNotificationResult(n: ClaudeTaskNotification, fallbackCallId?: string): string {
  const summary = n.result ?? n.summary
  return formatClaudeSubagentResult({
    callId: n.toolUseId ?? fallbackCallId,
    ...(n.status ? { statusHint: n.status } : {}),
    ...(summary ? { summaryHint: summary } : {}),
    ...(n.taskId ? { agentIdHint: n.taskId } : {}),
    ...(n.usage.elapsedMs !== undefined ? { elapsedMsHint: n.usage.elapsedMs } : {}),
    ...(n.usage.tokens !== undefined ? { tokensHint: n.usage.tokens } : {}),
    ...(n.usage.toolUses !== undefined ? { toolUsesHint: n.usage.toolUses } : {}),
  })
}
