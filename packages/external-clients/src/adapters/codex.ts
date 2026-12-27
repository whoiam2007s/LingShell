// Codex 适配器：~/.codex/sessions/YYYY/MM/DD/*.jsonl（以及 legacy 平铺目录）
import type {
  ExternalCapabilities,
  ExternalInteractionResponse,
  ExternalPermissionMapping,
  ExternalTimelineItem,
} from '@lingshell/shared'
import { readHeadLines, readJsonlLines } from '../fsUtil.js'
import {
  asRecord,
  asString,
  clipTitle,
  parseControlLine,
  parseJson,
  parseModelsJson,
  parseProbeJson,
  stringifyToolResult,
  textOfContent,
  toMs,
} from './common.js'
import type {
  AdapterOutputEvent,
  CliProbeResult,
  ExternalAdapter,
  OutputParseState,
  ParsedDetail,
  ParsedSummary,
} from './types.js'

const PERMISSIONS: ExternalPermissionMapping[] = [
  { mode: 'preview', cliMode: 'read-only', supported: true },
  { mode: 'confirm', cliMode: 'on-request', supported: true },
  { mode: 'auto', cliMode: 'workspace-write', supported: true },
  {
    mode: 'trust',
    cliMode: 'danger-full-access',
    supported: true,
    needsRiskAck: true,
    reason: '会关闭沙箱与确认，CLI 可直接读写任意目录并执行任意命令',
  },
]

const CAPABILITIES: ExternalCapabilities = {
  send: true,
  resume: true,
  setModel: true,
  setPermissionMode: true,
  interactions: true,
  modelsList: true,
}

function messageText(content: unknown): string {
  return textOfContent(content)
}

function codexToolName(type: string): string {
  if (type === 'command_execution') return 'shell'
  if (type === 'file_change') return 'edit'
  if (type === 'mcp_tool_call') return 'mcp'
  return type
}

function itemTypeOf(r: Record<string, unknown>): string {
  return asString(r.type) ?? ''
}

export const codexAdapter: ExternalAdapter = {
  id: 'codex',
  label: 'Codex',
  staticCapabilities: CAPABILITIES,

  probeArgs: () => ['capabilities', '--json'],
  parseProbe(stdout: string): CliProbeResult | undefined {
    const o = parseProbeJson(stdout)
    if (!o) return undefined
    const bool = (v: unknown) => v === true
    return {
      interactions: bool(o.interactions),
      modelsList: bool(o.modelsList ?? o.models),
      setModel: bool(o.setModel),
      setPermissionMode: bool(o.setPermissionMode),
      resume: o.resume !== false,
    }
  },

  permissions: () => PERMISSIONS,
  modelsArgs: () => ['models', 'list', '--json'],
  parseModels: (stdout) => parseModelsJson(stdout),

  controlArgs(kind, value) {
    return ['config', 'set', kind === 'model' ? 'model' : 'permissionMode', value]
  },

  buildRunArgs({ prompt, sessionId }) {
    return sessionId
      ? ['exec', 'resume', sessionId, '--json', prompt]
      : ['exec', '--json', prompt]
  },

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
          if (t) firstUser = t
        }
      } else if (r.type === 'event_msg') {
        const p = asRecord(r.payload)
        if (p?.type === 'user_message' && !firstUser) {
          const t = asString(p.message)?.trim()
          if (t) firstUser = t
        } else if (p?.type === 'agent_message' && !preview) {
          preview = asString(p.message)?.trim()
        }
      }
    }

    return {
      id,
      title: clipTitle(firstUser ?? id, 80),
      ...(cwd ? { cwd } : {}),
      ...(createdAt !== undefined ? { createdAt } : {}),
      updatedAt: mtimeMs,
      ...(model ? { model } : {}),
      ...(firstUser ? { preview: clipTitle(preview ?? firstUser, 160) } : preview ? { preview: clipTitle(preview, 160) } : {}),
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
    let sawResponseUser = false
    let sawResponseAssistant = false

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
      if (r.type === 'response_item') {
        const p = asRecord(r.payload)
        if (!p) continue
        const pt = asString(p.type)
        const baseId = asString(p.call_id) ?? asString(p.id) ?? `l${rec.lineNo}`
        if (pt === 'message') {
          const role = asString(p.role)
          const text = messageText(p.content)
          if (role === 'user') {
            sawResponseUser = true
            if (text.trim()) {
              items.push({ id: `${baseId}:u`, kind: 'user', text, ...(ts ? { ts } : {}) })
              if (!title) title = clipTitle(text, 80)
            }
          } else if (role === 'assistant') {
            sawResponseAssistant = true
            if (text.trim()) items.push({ id: `${baseId}:a`, kind: 'assistant', text, ...(ts ? { ts } : {}) })
          } else if (text.trim()) {
            items.push({ id: `${baseId}:m`, kind: 'system', text, ...(ts ? { ts } : {}) })
          }
        } else if (pt === 'function_call') {
          let input: unknown = p.arguments
          if (typeof p.arguments === 'string') {
            try { input = JSON.parse(p.arguments) } catch { input = p.arguments }
          }
          items.push({
            id: baseId,
            kind: 'tool_call',
            name: asString(p.name) ?? 'tool',
            input,
            ...(ts ? { ts } : {}),
          })
        } else if (pt === 'function_call_output') {
          items.push({
            id: `${baseId}:out`,
            kind: 'tool_result',
            name: baseId,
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
          if (t) {
            items.push({ id: `l${rec.lineNo}:u`, kind: 'user', text: t, ...(ts ? { ts } : {}) })
            if (!title) title = clipTitle(t, 80)
          }
        } else if (pt === 'agent_message' && !sawResponseAssistant) {
          const t = asString(p.message)?.trim()
          if (t) items.push({ id: `l${rec.lineNo}:a`, kind: 'assistant', text: t, ...(ts ? { ts } : {}) })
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
    }
  },

  parseOutputLine(line: string, state: OutputParseState): AdapterOutputEvent[] {
    const ctrl = parseControlLine(line, state)
    if (ctrl) return ctrl
    const j = asRecord(parseJson(line))
    if (!j) {
      const text = line.trim()
      if (!text) return []
      state.textSeen = true
      return [{ type: 'delta', kind: 'assistant', itemId: 'stdout', text: `${line}\n` }]
    }
    const type = asString(j.type) ?? ''
    if (type === 'thread.started' || type === 'session.started') {
      const out: AdapterOutputEvent = { type: 'meta' }
      if (asString(j.thread_id)) { out.sessionId = j.thread_id as string; state.sessionId = out.sessionId }
      if (asString(j.session_id)) { out.sessionId = j.session_id as string; state.sessionId = out.sessionId }
      if (asString(j.cwd)) { out.cwd = j.cwd as string; state.cwd = out.cwd }
      if (asString(j.model)) { out.model = j.model as string; state.model = out.model }
      return [out]
    }
    if (type === 'item.completed') {
      const item = asRecord(j.item)
      if (!item) return []
      const it = itemTypeOf(item)
      const id = asString(item.id) ?? `item-${Date.now()}`
      const text = asString(item.text) ?? messageText(item.content) ?? asString(item.command) ?? ''
      if (it === 'agent_message' || it === 'assistant_message') {
        if (!text.trim()) return []
        state.textSeen = true
        return [{ type: 'item', item: { id, kind: 'assistant', text } }]
      }
      if (it === 'reasoning') {
        const thinking = asString(item.text) ?? messageText(item.content) ?? messageText(item.summary)
        return thinking.trim() ? [{ type: 'item', item: { id, kind: 'thinking', text: thinking } }] : []
      }
      if (it === 'error') {
        state.errorSeen = true
        state.errorMessage = text || 'CLI 返回错误'
        return [{ type: 'item', item: { id, kind: 'system', text: state.errorMessage } }]
      }
      return [{
        type: 'item',
        item: {
          id,
          kind: 'tool_call',
          name: codexToolName(it),
          input: item.command ?? item.commands ?? item.changes ?? item,
        },
      }]
    }
    if (type === 'item.updated' || type === 'item.delta') {
      const delta = asString(j.delta) ?? asString(asRecord(j.item)?.delta)
      if (delta) {
        state.textSeen = true
        return [{ type: 'delta', kind: 'assistant', itemId: asString(asRecord(j.item)?.id) ?? 'codex', text: delta }]
      }
      return []
    }
    if (type === 'turn.failed' || type === 'error') {
      const errObj = asRecord(j.error)
      const msg = asString(errObj?.message) ?? asString(j.message) ?? 'CLI 返回错误'
      state.errorSeen = true
      state.errorMessage = msg
      return [{ type: 'item', item: { id: `err-${Date.now()}`, kind: 'system', text: msg } }]
    }
    return []
  },

  formatInteractionResponse(response: ExternalInteractionResponse): string {
    return `${JSON.stringify({ type: 'lingshell.interactionResponse', ...response })}\n`
  },
}
