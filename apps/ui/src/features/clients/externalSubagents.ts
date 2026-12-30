// 从外部会话时间线推导原生 SubagentView（供右上角 SubagentBadgeView 使用）
import { tr, type ExternalTimelineItem, type SubagentView } from '@lingshell/shared'

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined
}

function asText(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

function looksLikeCallId(name: string | undefined, callId?: string): boolean {
  if (!name) return true
  if (callId && name === callId) return true
  return /^(call_[A-Za-z0-9_]+|toolu_[A-Za-z0-9_]+)$/.test(name)
}

function toolName(item: ExternalTimelineItem): string {
  if (item.name && !looksLikeCallId(item.name, item.callId)) return item.name
  return tr('工具')
}

function oneLine(text: string, max = 120): string {
  const s = text.replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max)}…` : s
}

function toolStepLabel(item: ExternalTimelineItem): string {
  const name = toolName(item)
  const input = asRecord(item.input)
  const detail = asText(input?.command) ?? asText(input?.file_path) ?? asText(input?.path)
    ?? asText(input?.description) ?? asText(input?.query) ?? asText(input?.pattern)
    ?? asText(input?.title) ?? asText(input?.task)
  return detail ? `${name} ${oneLine(detail)}` : name
}

function parseOutput(output: string | undefined): { parsed: Record<string, unknown>; summary?: string; isJson: boolean } {
  if (!output) return { parsed: {}, isJson: false }
  try {
    const j = asRecord(JSON.parse(output))
    if (j) {
      return {
        parsed: j,
        isJson: true,
        ...(asText(j.summary) ? { summary: asText(j.summary) } : {}),
      }
    }
  } catch { /* 非 JSON：原样作为总结 */ }
  return { parsed: {}, summary: output, isJson: false }
}

function validIso(v: string | undefined, fallback: string): string {
  if (v && !Number.isNaN(Date.parse(v))) return v
  return fallback
}

function stepOf(item: ExternalTimelineItem, at: string): { kind: 'tool' | 'text'; label: string; at: string } | undefined {
  if (item.kind === 'tool_call') {
    return { kind: 'tool', label: toolStepLabel(item), at: validIso(item.ts, at) }
  }
  if (item.kind === 'assistant' || item.kind === 'thinking') {
    const text = asText(item.text)
    if (!text) return undefined
    return { kind: 'text', label: oneLine(text), at: validIso(item.ts, at) }
  }
  return undefined
}

export function deriveExternalSubagents(
  items: ExternalTimelineItem[],
  opts: { live?: boolean } = {},
): SubagentView[] {
  const fallbackIso = new Date().toISOString()
  const children = new Map<string, ExternalTimelineItem[]>()
  for (const item of items) {
    if (!item.parentId) continue
    const arr = children.get(item.parentId)
    if (arr) arr.push(item)
    else children.set(item.parentId, [item])
  }
  const results = new Map<string, ExternalTimelineItem>()
  for (const item of items) {
    if (item.kind === 'tool_result' && item.callId) results.set(item.callId, item)
  }

  const out = new Map<string, SubagentView>()
  // 同一调用可能同时出现在历史详情与实时事件里：后出现的（实时）版本覆盖前者
  const spawnCalls = new Map<string, ExternalTimelineItem>()
  for (const item of items) {
    if (item.kind === 'tool_call' && item.name === 'spawn_subagent') {
      spawnCalls.set(item.callId ?? item.id, item)
    }
  }
  for (const [sid, item] of spawnCalls) {
    const input = asRecord(item.input) ?? {}
    const result = results.get(sid)
    const { parsed, summary: rawSummary, isJson } = parseOutput(result?.output ?? item.output)
    const task = asText(input.task) ?? asText(input.prompt) ?? asText(input.description) ?? ''
    const title = asText(input.title) ?? asText(input.description) ?? (task ? oneLine(task, 40) : undefined) ?? item.name ?? tr('子代理')
    const seenKids = new Set<string>()
    const kids = (children.get(sid) ?? []).filter((k) => {
      if (seenKids.has(k.id)) return false
      seenKids.add(k.id)
      return true
    })
    const startedAt = validIso(
      [...kids.map((k) => k.ts), item.ts].find((ts) => ts && !Number.isNaN(Date.parse(ts))),
      fallbackIso,
    )
    const steps = kids
      .filter((k) => k.kind !== 'tool_result' && k.kind !== 'subagent')
      .map((k) => stepOf(k, startedAt))
      .filter((s): s is NonNullable<typeof s> => !!s)
    const rawStatus = asText(parsed.status)
    const lifecycleKids = kids.filter((k) => k.kind === 'subagent')
    const lifecycleFailed = lifecycleKids.some((k) => k.status === 'failed')
    const lifecycleDone = lifecycleKids.some((k) => k.status === 'completed')
    const lifecycleRunning = lifecycleKids.some((k) => k.status === 'in_progress')
    const failed = result?.status === 'failed' || item.status === 'failed' || lifecycleFailed
      || rawStatus === 'failed' || rawStatus === 'error' || rawStatus === 'errored'
    const blocked = rawStatus === 'blocked'
    const markRunning = rawStatus === 'running' || rawStatus === 'async_launched'
      || rawStatus === 'in_progress' || rawStatus === 'pending' || result?.status === 'in_progress'
      || (lifecycleRunning && !lifecycleDone)
    const done = !!rawStatus || !!result || !!item.output || item.status === 'completed' || lifecycleDone
    const status: SubagentView['status'] = failed
      ? 'failed'
      : blocked ? 'blocked' : markRunning ? 'running' : done ? 'done' : opts.live ? 'running' : 'done'
    const elapsedRaw = parsed.elapsedMs
    const elapsedMs = status !== 'running' && typeof elapsedRaw === 'number' && Number.isFinite(elapsedRaw)
      ? elapsedRaw : undefined
    const agentReports = kids
      .filter((k) => k.kind === 'assistant')
      .map((k) => asText(k.text))
      .filter((x): x is string => !!x)
    const summary = rawSummary ?? agentReports[agentReports.length - 1]
      ?? (isJson ? undefined : (result?.output ?? item.output))
    const step = steps[steps.length - 1]
    out.set(sid, {
      subagentId: sid,
      title,
      task,
      permission: 'read',
      status,
      startedAt,
      ...(elapsedMs !== undefined ? { elapsedMs } : {}),
      ...(summary ? { summary } : {}),
      ...(steps.length ? { steps, stepsTotal: steps.length } : {}),
      ...(status === 'running' && step ? { step } : {}),
    })
  }

  // 只有生命周期事件（Codex subAgentActivity 等）的子代理；同名事件合并成一条。
  // 已经挂在 spawn_subagent 调用下面的生命周期条目（parentId）只用于更新状态，不再另起卡片。
  const seenSubEvents = new Set<string>()
  for (const item of items) {
    if (item.kind !== 'subagent' || item.parentId) continue
    if (seenSubEvents.has(item.id)) continue
    seenSubEvents.add(item.id)
    const key = item.name || item.id
    const at = validIso(item.ts, fallbackIso)
    const label = asText(item.text) ?? item.name ?? tr('子代理')
    const status: SubagentView['status'] = item.status === 'failed'
      ? 'failed'
      : item.status === 'in_progress' ? (opts.live ? 'running' : 'done') : 'done'
    const prev = out.get(key)
    if (prev) {
      const prevSteps = prev.steps ?? []
      out.set(key, {
        ...prev,
        status: prev.status === 'failed' ? 'failed' : status,
        steps: [...prevSteps, { kind: 'text', label: oneLine(label), at }],
        stepsTotal: prevSteps.length + 1,
      })
      continue
    }
    const step = { kind: 'text' as const, label: oneLine(label), at }
    out.set(key, {
      subagentId: key,
      title: item.name || tr('子代理'),
      task: label,
      permission: 'read',
      status,
      startedAt: at,
      steps: [step],
      stepsTotal: 1,
      ...(status === 'running' ? { step } : {}),
    })
  }
  return [...out.values()]
}
