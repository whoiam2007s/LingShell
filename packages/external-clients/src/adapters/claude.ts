// Claude Code 适配器：~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl
import type {
  ExternalCapabilities,
  ExternalInteractionResponse,
  ExternalPermissionMapping,
  ExternalTimelineItem,
  ExternalUsage,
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
  { mode: 'preview', cliMode: 'plan', supported: true },
  { mode: 'confirm', cliMode: 'default', supported: true },
  { mode: 'auto', cliMode: 'acceptEdits', supported: true },
  {
    mode: 'trust',
    cliMode: 'bypassPermissions',
    supported: true,
    needsRiskAck: true,
    reason: '会跳过全部权限确认，CLI 可直接执行任意命令 / 删除文件',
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

function userTextOf(content: unknown): { text: string; hasToolResult: boolean } {
  if (typeof content === 'string') return { text: content, hasToolResult: false }
  if (!Array.isArray(content)) return { text: textOfContent(content), hasToolResult: false }
  let hasToolResult = false
  const texts: string[] = []
  for (const b of content) {
    const r = asRecord(b)
    if (!r) continue
    if (r.type === 'tool_result') hasToolResult = true
    else if (r.type === 'text' && typeof r.text === 'string') texts.push(r.text)
  }
  return { text: texts.join('\n'), hasToolResult }
}

function addUsage(acc: ExternalUsage | undefined, u: Record<string, unknown>): ExternalUsage {
  const n = (k: string): number => (typeof u[k] === 'number' ? (u[k] as number) : 0)
  const next: ExternalUsage = { ...(acc ?? {}) }
  const add = (key: keyof ExternalUsage, value: number): void => {
    if (value) next[key] = (next[key] ?? 0) + value
  }
  add('inputTokens', n('input_tokens'))
  add('outputTokens', n('output_tokens'))
  add('cacheReadTokens', n('cache_read_input_tokens'))
  add('cacheWriteTokens', n('cache_creation_input_tokens'))
  return next
}

export const claudeAdapter: ExternalAdapter = {
  id: 'claude',
  label: 'Claude Code',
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
    const base = ['-p', prompt, '--output-format', 'stream-json', '--verbose']
    return sessionId ? ['--resume', sessionId, ...base] : base
  },

  async readSummary(filePath, fileId, mtimeMs): Promise<ParsedSummary> {
    const { lines } = await readHeadLines(filePath, 64 * 1024, 100)
    let id = fileId
    let cwd: string | undefined
    let createdAt: number | undefined
    let updatedAt: number | undefined
    let model: string | undefined
    let summaryTitle: string | undefined
    let firstUser: string | undefined

    for (const line of lines) {
      const r = asRecord(parseJson(line))
      if (!r) continue
      if (asString(r.sessionId)) id = r.sessionId as string
      if (asString(r.cwd)) cwd = r.cwd as string
      const ts = toMs(r.timestamp)
      if (ts !== undefined) {
        createdAt = createdAt === undefined ? ts : Math.min(createdAt, ts)
        updatedAt = updatedAt === undefined ? ts : Math.max(updatedAt, ts)
      }
      const msg = asRecord(r.message)
      if (asString(msg?.model)) model = msg?.model as string
      if (asString(r.model)) model = r.model as string
      if (r.type === 'summary' && asString(r.summary)) summaryTitle = r.summary as string
      if (r.type === 'user' && r.isMeta !== true && !firstUser) {
        const { text, hasToolResult } = userTextOf(msg?.content ?? r.content)
        if (!hasToolResult && text.trim()) firstUser = text.trim()
      }
    }

    const title = clipTitle(summaryTitle ?? firstUser ?? id, 80)
    return {
      id,
      title,
      ...(cwd ? { cwd } : {}),
      ...(createdAt !== undefined ? { createdAt } : {}),
      updatedAt: Math.max(mtimeMs, updatedAt ?? 0),
      ...(model ? { model } : {}),
      ...(firstUser ? { preview: clipTitle(firstUser, 160) } : {}),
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
      if (asString(r.sessionId)) id = r.sessionId as string
      if (asString(r.cwd)) cwd = r.cwd as string
      const msg = asRecord(r.message)
      if (asString(msg?.model)) model = msg?.model as string
      if (asString(r.model)) model = r.model as string
      if (r.type === 'summary' && asString(r.summary)) {
        items.push({
          id: `summary:${rec.lineNo}`,
          kind: 'summary',
          text: r.summary as string,
          ...(ts ? { ts } : {}),
        })
        continue
      }
      if (r.type === 'system') {
        const text = asString(r.content) ?? asString(r.message) ?? textOfContent(msg?.content)
        if (text.trim() && text.length < 4000) {
          items.push({ id: `sys:${rec.lineNo}`, kind: 'system', text, ...(ts ? { ts } : {}) })
        }
        continue
      }
      if (r.type === 'user') {
        const content = msg?.content ?? r.content
        if (r.isMeta === true) continue
        if (typeof content === 'string') {
          if (content.trim()) {
            items.push({ id: `${asString(r.uuid) ?? `l${rec.lineNo}`}:u`, kind: 'user', text: content, ...(ts ? { ts } : {}) })
            if (!title && !r.isMeta) title = clipTitle(content, 80)
          }
          continue
        }
        if (Array.isArray(content)) {
          content.forEach((b, i) => {
            const blk = asRecord(b)
            if (!blk) return
            const bid = `${asString(r.uuid) ?? `l${rec.lineNo}`}:u${i}`
            if (blk.type === 'tool_result') {
              items.push({
                id: bid,
                kind: 'tool_result',
                name: asString(blk.tool_use_id),
                output: stringifyToolResult(blk.content ?? blk.output),
                ...(ts ? { ts } : {}),
              })
            } else if (blk.type === 'text' && asString(blk.text)?.trim()) {
              const text = blk.text as string
              items.push({ id: bid, kind: 'user', text, ...(ts ? { ts } : {}) })
              if (!title) title = clipTitle(text, 80)
            }
          })
        }
        continue
      }
      if (r.type === 'assistant') {
        if (msg && asRecord(msg.usage)) usage = addUsage(usage, asRecord(msg.usage) as Record<string, unknown>)
        const content = msg?.content ?? r.content
        if (typeof content === 'string') {
          if (content.trim()) items.push({ id: `${asString(r.uuid) ?? `l${rec.lineNo}`}:a`, kind: 'assistant', text: content, ...(ts ? { ts } : {}) })
          continue
        }
        if (Array.isArray(content)) {
          content.forEach((b, i) => {
            const blk = asRecord(b)
            if (!blk) return
            const bid = `${asString(r.uuid) ?? `l${rec.lineNo}`}:a${i}`
            if (blk.type === 'text' && typeof blk.text === 'string' && blk.text.trim()) {
              items.push({ id: bid, kind: 'assistant', text: blk.text, ...(ts ? { ts } : {}) })
            } else if (blk.type === 'thinking' && typeof blk.thinking === 'string' && blk.thinking.trim()) {
              items.push({ id: bid, kind: 'thinking', text: blk.thinking, ...(ts ? { ts } : {}) })
            } else if (blk.type === 'tool_use') {
              items.push({
                id: asString(blk.id) ?? bid,
                kind: 'tool_call',
                name: asString(blk.name),
                input: blk.input,
                ...(ts ? { ts } : {}),
              })
            }
          })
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
    if (j.type === 'system' && j.subtype === 'init') {
      const out: AdapterOutputEvent = { type: 'meta' }
      if (asString(j.session_id)) { out.sessionId = j.session_id as string; state.sessionId = out.sessionId }
      if (asString(j.cwd)) { out.cwd = j.cwd as string; state.cwd = out.cwd }
      if (asString(j.model)) { out.model = j.model as string; state.model = out.model }
      return [out]
    }
    if (j.type === 'stream_event') {
      const ev = asRecord(j.event)
      if (!ev) return []
      const idx = typeof ev.index === 'number' ? ev.index : 0
      if (ev.type === 'message_start') {
        state.streamMessageSeq = (state.streamMessageSeq ?? 0) + 1
        const msg = asRecord(ev.message)
        state.streamMessageId = asString(msg?.id) ?? undefined
        return []
      }
      if (ev.type === 'content_block_delta') {
        const d = asRecord(ev.delta)
        if (!d) return []
        const text = asString(d.text) ?? asString(d.thinking) ?? ''
        if (!text) return []
        const kind = d.type === 'thinking_delta' || d.thinking ? 'thinking' : 'assistant'
        if (kind === 'assistant') state.textSeen = true
        const mid = state.streamMessageId ?? (state.streamMessageSeq ? `m${state.streamMessageSeq}` : '')
        return [{ type: 'delta', kind, itemId: mid ? `claude:${mid}:${idx}` : `claude:${idx}`, text }]
      }
      return []
    }
    if (j.type === 'assistant') {
      const msg = asRecord(j.message)
      const content = msg?.content ?? j.content
      const mid = asString(msg?.id) ?? asString(j.uuid) ?? 'assistant'
      const out: AdapterOutputEvent[] = []
      if (asString(msg?.model)) {
        state.model = msg?.model as string
      }
      if (typeof content === 'string') {
        if (content.trim()) { state.textSeen = true; out.push({ type: 'item', item: { id: `${mid}:text`, kind: 'assistant', text: content } }) }
        return out
      }
      if (Array.isArray(content)) {
        content.forEach((b, i) => {
          const blk = asRecord(b)
          if (!blk) return
          if (blk.type === 'text' && typeof blk.text === 'string' && blk.text.trim()) {
            state.textSeen = true
            out.push({ type: 'item', item: { id: `${mid}:t${i}`, kind: 'assistant', text: blk.text } })
          } else if (blk.type === 'thinking' && typeof blk.thinking === 'string' && blk.thinking.trim()) {
            out.push({ type: 'item', item: { id: `${mid}:th${i}`, kind: 'thinking', text: blk.thinking } })
          } else if (blk.type === 'tool_use') {
            out.push({
              type: 'item',
              item: {
                id: asString(blk.id) ?? `${mid}:tool${i}`,
                kind: 'tool_call',
                name: asString(blk.name),
                input: blk.input,
              },
            })
          }
        })
      }
      return out
    }
    if (j.type === 'result') {
      const out: AdapterOutputEvent[] = []
      if (asString(j.session_id)) { state.sessionId = j.session_id as string; out.push({ type: 'meta', sessionId: state.sessionId }) }
      const resultText = asString(j.result)
      if (j.is_error === true) {
        state.errorSeen = true
        if (resultText) state.errorMessage = resultText
        out.push({ type: 'item', item: { id: 'result:error', kind: 'system', text: resultText || 'CLI 返回错误' } })
      } else if (resultText && !state.textSeen) {
        state.textSeen = true
        out.push({ type: 'item', item: { id: 'result', kind: 'assistant', text: resultText } })
      }
      return out
    }
    return []
  },

  formatInteractionResponse(response: ExternalInteractionResponse): string {
    return `${JSON.stringify({ type: 'lingshell.interactionResponse', ...response })}\n`
  },
}
