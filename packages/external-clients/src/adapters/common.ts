// 适配器公共解析：结构化交互协议、内容块、模型 JSON、时间戳
import type {
  ExternalInteraction,
  ExternalInteractionOption,
  ExternalModelOption,
  ExternalTimelineItem,
} from '@lingshell/shared'
import type { AdapterOutputEvent, OutputParseState } from './types.js'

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

function normalizeOption(v: unknown): ExternalInteractionOption | undefined {
  const r = asRecord(v)
  if (!r) return undefined
  const label = asString(r.label) ?? asString(r.text)
  if (!label) return undefined
  return {
    id: asString(r.id) ?? label,
    label,
    ...(asString(r.description) ? { description: asString(r.description) } : {}),
  }
}

export function normalizeInteraction(raw: unknown, fallbackId: string): ExternalInteraction | undefined {
  const r = asRecord(raw)
  if (!r) return undefined
  const kindRaw = asString(r.kind) ?? asString(r.type) ?? ''
  const kind: ExternalInteraction['kind'] =
    kindRaw === 'permission' || kindRaw === 'permission_request' ? 'permission'
      : kindRaw === 'question' || kindRaw === 'question_request' || kindRaw === 'ask' ? 'question'
        : kindRaw === 'plan' || kindRaw === 'plan_request' ? 'plan'
          : 'unknown'
  const title = asString(r.title) ?? asString(r.tool) ?? (kind === 'permission' ? '权限请求' : kind === 'question' ? '需要回答' : '需要确认')
  const options = Array.isArray(r.options)
    ? r.options.map(normalizeOption).filter((x): x is ExternalInteractionOption => !!x)
    : undefined
  const riskRaw = asString(r.risk)
  const risk = riskRaw === 'low' || riskRaw === 'medium' || riskRaw === 'high' ? riskRaw : undefined
  // 无选项的提问必须有自由文本输入，否则卡片无法作答
  const allowFreeText = kind === 'question'
    ? (options?.length ? r.allowFreeText === true : true)
    : (typeof r.allowFreeText === 'boolean' ? r.allowFreeText : undefined)
  return {
    id: asString(r.id) ?? asString(r.interactionId) ?? fallbackId,
    kind,
    title,
    ...(asString(r.message) ? { message: asString(r.message) } : {}),
    ...(asString(r.tool) ? { tool: asString(r.tool) } : {}),
    ...(asString(r.detail) ? { detail: asString(r.detail) } : {}),
    ...(risk ? { risk } : {}),
    ...(options?.length ? { options } : {}),
    ...(typeof r.multiSelect === 'boolean' ? { multiSelect: r.multiSelect } : {}),
    ...(allowFreeText !== undefined ? { allowFreeText } : {}),
    createdAt: toMs(r.createdAt) ?? Date.now(),
  }
}

export function normalizeTimelineItem(raw: unknown, fallbackId: string): ExternalTimelineItem | undefined {
  const r = asRecord(raw)
  if (!r) return undefined
  const kindRaw = asString(r.kind)
  const kinds: ExternalTimelineItem['kind'][] = ['user', 'assistant', 'thinking', 'tool_call', 'tool_result', 'system', 'summary']
  const kind = kinds.includes(kindRaw as ExternalTimelineItem['kind'])
    ? (kindRaw as ExternalTimelineItem['kind'])
    : 'system'
  return {
    id: asString(r.id) ?? fallbackId,
    kind,
    ...(typeof r.text === 'string' ? { text: r.text } : {}),
    ...(typeof r.name === 'string' ? { name: r.name } : {}),
    ...(r.input !== undefined ? { input: r.input } : {}),
    ...(typeof r.output === 'string' ? { output: r.output } : {}),
    ...(typeof r.ts === 'string' ? { ts: r.ts } : {}),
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

/** 灵壳结构化输出协议（外部 CLI / 测试替身均可按行输出这些 JSON 事件） */
export function parseControlLine(line: string, state: OutputParseState): AdapterOutputEvent[] | undefined {
  const j = asRecord(parseJson(line))
  if (!j || typeof j.type !== 'string' || !j.type.startsWith('lingshell.')) return undefined
  switch (j.type) {
    case 'lingshell.delta': {
      const text = asString(j.text) ?? ''
      if (!text) return []
      if ((j.kind === 'assistant' || !j.kind) && text.trim()) state.textSeen = true
      return [{
        type: 'delta',
        kind: j.kind === 'thinking' ? 'thinking' : 'assistant',
        itemId: asString(j.itemId),
        text,
      }]
    }
    case 'lingshell.item': {
      const item = normalizeTimelineItem(j.item, asString(j.id) ?? `item-${Date.now()}`)
      if (!item) return []
      if (item.kind === 'assistant' && (item.text ?? '').trim()) state.textSeen = true
      return [{ type: 'item', item }]
    }
    case 'lingshell.interaction': {
      const it = normalizeInteraction(j.interaction ?? j, `interaction-${Date.now()}`)
      return it ? [{ type: 'interaction', interaction: it }] : []
    }
    case 'lingshell.meta': {
      const out: AdapterOutputEvent = { type: 'meta' }
      if (asString(j.sessionId)) { out.sessionId = asString(j.sessionId); state.sessionId = out.sessionId }
      if (asString(j.cwd)) { out.cwd = asString(j.cwd); state.cwd = out.cwd }
      if (asString(j.model)) { out.model = asString(j.model); state.model = out.model }
      return [out]
    }
    default:
      return []
  }
}

export function parseModelsJson(stdout: string): ExternalModelOption[] {
  const parsed = parseJson(stdout)
  let arr: unknown
  const obj = asRecord(parsed)
  if (Array.isArray(parsed)) arr = parsed
  else if (obj && Array.isArray(obj.models)) arr = obj.models
  else if (obj && Array.isArray(obj.data)) arr = obj.data
  if (!Array.isArray(arr)) return []
  const out: ExternalModelOption[] = []
  const seen = new Set<string>()
  for (const item of arr) {
    if (typeof item === 'string') {
      if (item && !seen.has(item)) { seen.add(item); out.push({ id: item, label: item }) }
      continue
    }
    const r = asRecord(item)
    if (!r) continue
    const id = asString(r.id) ?? asString(r.slug) ?? asString(r.model)
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      label: asString(r.label) ?? asString(r.displayName) ?? asString(r.name) ?? id,
      ...(r.isDefault === true || r.default === true ? { isDefault: true } : {}),
    })
  }
  return out
}

export function parseProbeJson(stdout: string): Record<string, unknown> | undefined {
  const p = parseJson(stdout)
  const o = asRecord(p)
  if (!o) return undefined
  return asRecord(o.capabilities) ?? o
}
