// Codex 适配器：~/.codex/sessions/YYYY/MM/DD/*.jsonl（以及 legacy 平铺目录）
import type { ExternalTimelineItem, ExternalUsage } from '@lingshell/shared'
import { readHeadLines, readJsonlLines } from '../fsUtil.js'
import { CODEX_PERMISSIONS, codexItemToTimeline, createCodexHost, probeCodex } from '../protocol/codex.js'
import {
  asRecord,
  asString,
  clipTitle,
  parseJson,
  stringifyToolResult,
  textOfContent,
  toMs,
} from './common.js'
import type { ExternalAdapter, ParsedDetail, ParsedSummary } from './types.js'

function messageText(content: unknown): string {
  return textOfContent(content)
}

/** Codex 会在用户消息流里注入上下文/中断标记，不属于真实用户输入 */
function isSyntheticUserText(text: string): boolean {
  const t = text.trimStart()
  return t.startsWith('<environment_context>') || t.startsWith('<turn_aborted>')
}

function numField(r: Record<string, unknown>, key: string): number | undefined {
  const v = r[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

/** 历史文件里的 token_usage 记录（snake_case）→ 详情页累计用量 */
function usageFromCodex(raw: unknown): ExternalUsage | undefined {
  const u = asRecord(raw)
  if (!u) return undefined
  const input = numField(u, 'input_tokens') ?? 0
  const output = numField(u, 'output_tokens') ?? 0
  const cached = numField(u, 'cached_input_tokens') ?? 0
  const cacheWrite = numField(u, 'cache_write_input_tokens') ?? 0
  if (!input && !output && !cached && !cacheWrite) return undefined
  return {
    // 与 Claude / 实时协议口径一致：输入 token 不含缓存命中，缓存单列
    inputTokens: Math.max(0, input - cached),
    outputTokens: output,
    ...(cached ? { cacheReadTokens: cached } : {}),
    ...(cacheWrite ? { cacheWriteTokens: cacheWrite } : {}),
  }
}

export const codexAdapter: ExternalAdapter = {
  id: 'codex',
  label: 'Codex',

  permissions: () => CODEX_PERMISSIONS,
  createHost: (opts) => createCodexHost(opts),
  probe: (opts) => probeCodex(opts),

  async readSummary(filePath, fileId, mtimeMs): Promise<ParsedSummary> {
    const { lines } = await readHeadLines(filePath, 64 * 1024, 100)
    let id = fileId
    let cwd: string | undefined
    let createdAt: number | undefined
    let model: string | undefined
    let firstUser: string | undefined
    let preview: string | undefined

    for (const line of lines) {
      const r = asRecord(parseJson(line))
      if (!r) continue
      const ts = toMs(r.timestamp)
      if (ts !== undefined && createdAt === undefined) createdAt = ts
      if (r.type === 'session_meta') {
        const p = asRecord(r.payload)
        if (asString(p?.id)) id = p?.id as string
        if (asString(p?.cwd)) cwd = p?.cwd as string
        if (asString(p?.model)) model = p?.model as string
      } else if (r.type === 'turn_context') {
        const p = asRecord(r.payload)
        if (asString(p?.cwd)) cwd = p?.cwd as string
        if (asString(p?.model)) model = p?.model as string
      } else if (r.type === 'response_item') {
        const p = asRecord(r.payload)
        if (p?.type === 'message' && p.role === 'user' && !firstUser) {
          const t = messageText(p.content).trim()
          if (t && !isSyntheticUserText(t)) firstUser = t
        } else if (p?.type === 'message' && p.role === 'assistant' && !preview) {
          const t = messageText(p.content).trim()
          if (t) preview = t
        }
      } else if (r.type === 'event_msg') {
        const p = asRecord(r.payload)
        if (p?.type === 'user_message' && !firstUser) {
          const t = asString(p.message)?.trim()
          if (t && !isSyntheticUserText(t)) firstUser = t
        } else if (p?.type === 'agent_message' && !preview) {
          preview = asString(p.message)?.trim()
        }
      }
    }

    const first = firstUser ? clipTitle(firstUser, 160) : undefined
    return {
      id,
      title: clipTitle(firstUser ?? preview ?? '未命名会话', 80),
      ...(cwd ? { cwd } : {}),
      ...(createdAt !== undefined ? { createdAt } : {}),
      updatedAt: mtimeMs,
      ...(model ? { model } : {}),
      ...(first ? { preview: first } : preview ? { preview: clipTitle(preview, 160) } : {}),
    }
  },

  async parseDetail(filePath): Promise<ParsedDetail> {
    const items: ExternalTimelineItem[] = []
    let warnings = 0
    let id: string | undefined
    let cwd: string | undefined
    let model: string | undefined
    let createdAt: number | undefined
    let updatedAt: number | undefined
    let title: string | undefined
    let usage: ExternalUsage | undefined
    let sawResponseUser = false
    let sawResponseAssistant = false
    const toolNames = new Map<string, string>()

    for await (const rec of readJsonlLines(filePath)) {
      if (rec.bad) { warnings++; continue }
      const r = asRecord(rec.parsed)
      if (!r) continue
      const ts = asString(r.timestamp)
      const tsMs = toMs(r.timestamp)
      if (tsMs !== undefined) {
        createdAt = createdAt === undefined ? tsMs : Math.min(createdAt, tsMs)
        updatedAt = updatedAt === undefined ? tsMs : Math.max(updatedAt, tsMs)
      }
      if (r.type === 'session_meta') {
        const p = asRecord(r.payload)
        if (asString(p?.id)) id = p?.id as string
        if (asString(p?.cwd)) cwd = p?.cwd as string
        if (asString(p?.model)) model = p?.model as string
        continue
      }
      if (r.type === 'turn_context') {
        const p = asRecord(r.payload)
        if (asString(p?.cwd)) cwd = p?.cwd as string
        if (asString(p?.model)) model = p?.model as string
        continue
      }
      if (r.type === 'token_usage_record') {
        const p = asRecord(r.payload)
        const next = usageFromCodex(p?.thread_token_usage) ?? usageFromCodex(p?.usage)
        if (next) usage = next
        continue
      }
      if (r.type === 'response_item') {
        const p = asRecord(r.payload)
        if (!p) continue
        const pt = asString(p.type)
        const baseId = asString(p.call_id) ?? asString(p.id) ?? `l${rec.lineNo}`
        if (pt === 'message') {
          const role = asString(p.role)
          const text = messageText(p.content)
          if (role === 'user') {
            if (text.trim() && !isSyntheticUserText(text)) {
              sawResponseUser = true
              items.push({ id: `${baseId}:u`, kind: 'user', text, ...(ts ? { ts } : {}) })
              if (!title) title = clipTitle(text, 80)
            }
          } else if (role === 'assistant') {
            sawResponseAssistant = true
            if (text.trim()) {
              items.push({ id: `${baseId}:a`, kind: 'assistant', text, ...(ts ? { ts } : {}) })
              if (!title) title = clipTitle(text, 80)
            }
          } else if (role !== 'developer' && text.trim()) {
            items.push({ id: `${baseId}:m`, kind: 'system', text, ...(ts ? { ts } : {}) })
          }
        } else if (pt === 'function_call') {
          let input: unknown = p.arguments
          if (typeof p.arguments === 'string') {
            try { input = JSON.parse(p.arguments) } catch { input = p.arguments }
          }
          const name = asString(p.name) ?? 'tool'
          toolNames.set(baseId, name)
          items.push({
            id: baseId,
            kind: 'tool_call',
            name,
            callId: baseId,
            input,
            status: 'completed',
            ...(ts ? { ts } : {}),
          })
        } else if (pt === 'function_call_output') {
          const name = toolNames.get(baseId)
          items.push({
            id: `${baseId}:out`,
            kind: 'tool_result',
            ...(name ? { name } : {}),
            callId: baseId,
            output: stringifyToolResult(p.output),
            ...(ts ? { ts } : {}),
          })
        } else if (pt === 'reasoning') {
          const text = messageText(p.content) || messageText(p.summary)
          if (text.trim()) items.push({ id: `${baseId}:r`, kind: 'thinking', text, ...(ts ? { ts } : {}) })
        }
        continue
      }
      if (r.type === 'event_msg') {
        const p = asRecord(r.payload)
        if (!p) continue
        const pt = asString(p.type)
        if (pt === 'user_message' && !sawResponseUser) {
          const t = asString(p.message)?.trim()
          if (t && !isSyntheticUserText(t)) {
            items.push({ id: `l${rec.lineNo}:u`, kind: 'user', text: t, ...(ts ? { ts } : {}) })
            if (!title) title = clipTitle(t, 80)
          }
        } else if (pt === 'agent_message' && !sawResponseAssistant) {
          const t = asString(p.message)?.trim()
          if (t) {
            items.push({ id: `l${rec.lineNo}:a`, kind: 'assistant', text: t, ...(ts ? { ts } : {}) })
            if (!title) title = clipTitle(t, 80)
          }
        } else if (pt === 'token_count') {
          const info = asRecord(p.info)
          const next = usageFromCodex(info?.total_token_usage)
          if (next) usage = next
        } else if (pt === 'item_completed' || pt === 'item_started') {
          const item = asRecord(p.item)
          const rawType = asString(item?.type)
          const normType = rawType ? `${rawType.charAt(0).toLowerCase()}${rawType.slice(1)}` : ''
          if (normType === 'collabAgentToolCall' || normType === 'subAgentActivity') {
            const mapped = codexItemToTimeline(item ?? {}, pt === 'item_started' ? 'started' : 'completed')
            if (mapped) {
              const withTs = { ...mapped, ...(ts ? { ts } : {}) }
              const idx = items.findIndex((x) => x.id === withTs.id)
              if (idx >= 0) items[idx] = withTs
              else items.push(withTs)
              if (!title && withTs.kind === 'tool_call') {
                const input = asRecord(withTs.input)
                const t = asString(input?.title)
                if (t) title = clipTitle(t, 80)
              }
            }
          }
        }
      }
    }

    return {
      ...(id ? { id } : {}),
      ...(title ? { title } : {}),
      ...(cwd ? { cwd } : {}),
      ...(model ? { model } : {}),
      ...(createdAt !== undefined ? { createdAt } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
      items,
      warnings,
      ...(usage ? { usage } : {}),
    }
  },
}
