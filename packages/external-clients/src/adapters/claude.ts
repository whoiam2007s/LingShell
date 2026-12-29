// Claude Code 适配器：~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl
import type { ExternalTimelineItem, ExternalUsage } from '@lingshell/shared'
import { readHeadLines, readJsonlLines } from '../fsUtil.js'
import { CLAUDE_PERMISSIONS, createClaudeHost, probeClaude } from '../protocol/claude.js'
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

function titleOf(r: Record<string, unknown>): string | undefined {
  if (r.type === 'summary' && asString(r.summary)) return asString(r.summary)
  if (r.type === 'custom-title' || r.type === 'ai-title') {
    return asString(r.title) ?? asString(r.customTitle) ?? asString(r.aiTitle)
  }
  return undefined
}

export const claudeAdapter: ExternalAdapter = {
  id: 'claude',
  label: 'Claude Code',

  permissions: () => CLAUDE_PERMISSIONS,
  createHost: (opts) => createClaudeHost(opts),
  probe: (opts) => probeClaude(opts),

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
      const tsMs = toMs(r.timestamp)
      if (tsMs !== undefined) {
        createdAt = createdAt === undefined ? tsMs : Math.min(createdAt, tsMs)
        updatedAt = updatedAt === undefined ? tsMs : Math.max(updatedAt, tsMs)
      }
      const msg = asRecord(r.message)
      if (asString(msg?.model)) model = msg?.model as string
      if (asString(r.model)) model = r.model as string
      const t = titleOf(r)
      if (t) summaryTitle = t
      if (r.type === 'user' && !firstUser) {
        const u = userTextOf(msg?.content ?? r.content)
        const text = u.text.trim()
        if (text && !u.hasToolResult) firstUser = clipTitle(text, 160)
      }
    }

    return {
      id,
      title: clipTitle(summaryTitle ?? firstUser ?? '未命名会话', 80),
      ...(cwd ? { cwd } : {}),
      ...(createdAt !== undefined ? { createdAt } : {}),
      updatedAt: Math.max(mtimeMs, updatedAt ?? 0),
      ...(model ? { model } : {}),
      ...(firstUser ? { preview: firstUser } : summaryTitle ? { preview: clipTitle(summaryTitle, 160) } : {}),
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
      if (asString(r.sessionId)) id = r.sessionId as string
      if (asString(r.cwd)) cwd = r.cwd as string
      const msg = asRecord(r.message)
      if (asString(msg?.model)) model = msg?.model as string
      if (asString(r.model)) model = r.model as string
      const titleCandidate = titleOf(r)
      if (titleCandidate) title = titleCandidate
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
            if (!title) title = clipTitle(content, 80)
          }
          continue
        }
        if (Array.isArray(content)) {
          content.forEach((b, i) => {
            const blk = asRecord(b)
            if (!blk) return
            const bid = `${asString(r.uuid) ?? `l${rec.lineNo}`}:u${i}`
            if (blk.type === 'tool_result') {
              const callId = asString(blk.tool_use_id)
              const name = callId ? toolNames.get(callId) : undefined
              items.push({
                id: bid,
                kind: 'tool_result',
                ...(name ? { name } : {}),
                ...(callId ? { callId } : {}),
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
              const callId = asString(blk.id) ?? bid
              const name = asString(blk.name)
              if (name) toolNames.set(callId, name)
              items.push({
                id: callId,
                kind: 'tool_call',
                ...(name ? { name } : {}),
                callId,
                input: blk.input,
                status: 'completed',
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
}
