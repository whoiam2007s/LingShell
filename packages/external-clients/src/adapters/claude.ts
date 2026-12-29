// Claude Code 适配器：~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl
import { readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { ExternalTimelineItem, ExternalUsage } from '@lingshell/shared'
import { readHeadLines, readJsonFile, readJsonlLines } from '../fsUtil.js'
import { CLAUDE_PERMISSIONS, createClaudeHost, probeClaude } from '../protocol/claude.js'
import {
  asRecord,
  asString,
  clipTitle,
  formatClaudeSubagentResult,
  formatClaudeTaskNotificationResult,
  isClaudeSubagentTool,
  isClaudeTaskNotification,
  normalizeClaudeSubagentInput,
  parseClaudeTaskNotification,
  parseJson,
  stringifyToolResult,
  textOfContent,
  toMs,
} from './common.js'
import type { ExternalAdapter, ParsedDetail, ParsedSummary } from './types.js'

/** 读取 <session-id>/subagents/agent-*.jsonl，把子代理内部对话挂到父工具调用下 */
async function readClaudeSubagentItems(filePath: string, fallbackParent?: string): Promise<ExternalTimelineItem[]> {
  const stem = basename(filePath).replace(/\.jsonl$/i, '')
  const subDir = join(dirname(filePath), stem, 'subagents')
  let entries: import('node:fs').Dirent[]
  try {
    entries = await readdir(subDir, { withFileTypes: true })
  } catch {
    return []
  }
  const out: ExternalTimelineItem[] = []
  for (const entry of entries) {
    if (!entry.isFile() || !/\.jsonl$/i.test(entry.name)) continue
    const full = join(subDir, entry.name)
    const agentId = entry.name.replace(/\.jsonl$/i, '')
    const meta = await readJsonFile<Record<string, unknown>>(full.replace(/\.jsonl$/i, '.meta.json'))
    const parentId = asString(meta?.toolUseId) ?? fallbackParent
    if (!parentId) continue
    const toolNames = new Map<string, string>()
    const nestedSubagents = new Set<string>()
    for await (const rec of readJsonlLines(full)) {
      if (rec.bad) continue
      const r = asRecord(rec.parsed)
      if (!r) continue
      const ts = asString(r.timestamp)
      const tsPart = ts ? { ts } : {}
      const msg = asRecord(r.message)
      const content = msg?.content ?? r.content
      if (r.type === 'user') {
        if (typeof content === 'string') {
          if (content.trim()) {
            out.push({ id: `sub:${agentId}:${rec.lineNo}:u`, kind: 'user', text: content, parentId, ...tsPart })
          }
          continue
        }
        if (Array.isArray(content)) {
          content.forEach((b, i) => {
            const blk = asRecord(b)
            if (!blk) return
            const id = `sub:${agentId}:${rec.lineNo}:u${i}`
            if (blk.type === 'tool_result') {
              const callId = asString(blk.tool_use_id)
              const rawName = callId ? toolNames.get(callId) : undefined
              const subagent = !!callId && nestedSubagents.has(callId)
              const name = subagent ? 'spawn_subagent' : rawName
              const subResult = asRecord(r.toolUseResult ?? r.tool_use_result)
              const statusRaw = asString(subResult?.status)
              const failed = blk.is_error === true || statusRaw === 'failed' || statusRaw === 'error'
              out.push({
                id,
                kind: 'tool_result',
                ...(name ? { name } : {}),
                ...(callId ? { callId } : {}),
                parentId,
                output: subagent
                  ? formatClaudeSubagentResult({
                      toolUseResult: r.toolUseResult ?? r.tool_use_result,
                      content: blk.content ?? blk.output,
                      isError: failed,
                      callId,
                    })
                  : stringifyToolResult(blk.content ?? blk.output),
                ...(failed ? { status: 'failed' as const } : {}),
                ...tsPart,
              })
            } else if (blk.type === 'text' && asString(blk.text)?.trim()) {
              out.push({ id, kind: 'user', text: blk.text as string, parentId, ...tsPart })
            }
          })
        }
        continue
      }
      if (r.type !== 'assistant') continue
      if (typeof content === 'string') {
        if (content.trim()) out.push({ id: `sub:${agentId}:${rec.lineNo}:a`, kind: 'assistant', text: content, parentId, ...tsPart })
        continue
      }
      if (!Array.isArray(content)) continue
      content.forEach((b, i) => {
        const blk = asRecord(b)
        if (!blk) return
        const id = `sub:${agentId}:${rec.lineNo}:a${i}`
        if (blk.type === 'text' && typeof blk.text === 'string' && blk.text.trim()) {
          out.push({ id, kind: 'assistant', text: blk.text, parentId, ...tsPart })
        } else if (blk.type === 'thinking' && typeof blk.thinking === 'string' && blk.thinking.trim()) {
          out.push({ id, kind: 'thinking', text: blk.thinking, parentId, ...tsPart })
        } else if (blk.type === 'tool_use') {
          const callId = asString(blk.id) ?? id
          const rawName = asString(blk.name)
          if (rawName) toolNames.set(callId, rawName)
          const subagent = isClaudeSubagentTool(rawName)
          if (subagent) nestedSubagents.add(callId)
          out.push({
            id: `sub:${agentId}:tool:${callId}`,
            kind: 'tool_call',
            ...(subagent ? { name: 'spawn_subagent' } : rawName ? { name: rawName } : {}),
            callId,
            input: subagent ? normalizeClaudeSubagentInput(blk.input) : blk.input,
            status: 'completed',
            parentId,
            ...tsPart,
          })
        }
      })
    }
  }
  return out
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
    // Claude Code 2.x 会在首条助手消息前写入很大的附件 / api-request-shape 记录，
    // 64KB 头部读不到模型名；适当放大头部预算，仍保持有界读取。
    const { lines } = await readHeadLines(filePath, 512 * 1024, 300)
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
      const reqParams = asRecord(r.params)
      if (asString(reqParams?.model)) model = reqParams?.model as string
      const t = titleOf(r)
      if (t) summaryTitle = t
      if (r.type === 'user' && !firstUser && r.isMeta !== true) {
        const u = userTextOf(msg?.content ?? r.content)
        const text = u.text.trim()
        if (text && !u.hasToolResult && !isClaudeTaskNotification(r, text)) firstUser = clipTitle(text, 160)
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
    const subagentCalls = new Set<string>()
    const subagentCallItems = new Map<string, ExternalTimelineItem>()
    const subagentResultItems = new Map<string, ExternalTimelineItem>()
    const usageMessageIds = new Set<string>()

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
        const notificationText = typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content.map((b) => {
                const blk = asRecord(b)
                return blk?.type === 'text' && typeof blk.text === 'string' ? blk.text : ''
              }).filter(Boolean).join('\n')
            : ''
        if (notificationText && isClaudeTaskNotification(r, notificationText)) {
          const n = parseClaudeTaskNotification(notificationText)
          if (n.toolUseId) {
            const output = formatClaudeTaskNotificationResult(n)
            const failed = n.status === 'failed' || n.status === 'error' || n.status === 'errored'
            const status = failed ? 'failed' as const : 'completed' as const
            const call = subagentCallItems.get(n.toolUseId)
            if (call) { call.output = output; call.status = status }
            const res = subagentResultItems.get(n.toolUseId)
            if (res) { res.output = output; res.status = status }
          }
          continue
        }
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
              const rawName = callId ? toolNames.get(callId) : undefined
              const subagent = !!callId && subagentCalls.has(callId)
              const name = subagent ? 'spawn_subagent' : rawName
              const toolUseResult = r.toolUseResult ?? r.tool_use_result
              const resultStatus = asString(asRecord(toolUseResult)?.status)
              const asyncLaunch = subagent && (resultStatus === 'async_launched' || asRecord(toolUseResult)?.isAsync === true)
              const isError = blk.is_error === true
              const failed = isError || resultStatus === 'failed' || resultStatus === 'error'
              const item: ExternalTimelineItem = {
                id: bid,
                kind: 'tool_result',
                ...(name ? { name } : {}),
                ...(callId ? { callId } : {}),
                output: subagent
                  ? formatClaudeSubagentResult({
                      toolUseResult,
                      content: blk.content ?? blk.output,
                      isError,
                      callId,
                    })
                  : stringifyToolResult(blk.content ?? blk.output),
                ...(failed ? { status: 'failed' as const } : asyncLaunch ? { status: 'in_progress' as const } : {}),
                ...(ts ? { ts } : {}),
              }
              items.push(item)
              if (subagent && callId) {
                subagentResultItems.set(callId, item)
                if (asyncLaunch) {
                  const call = subagentCallItems.get(callId)
                  if (call) {
                    call.status = 'in_progress'
                    call.output = item.output
                  }
                }
              }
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
        // 新版 Claude 会把同一条 API 响应的多个内容块拆成多行 assistant 记录，
        // 每行都带同一份 usage；按 message.id 去重，避免重复累计 token。
        const usageRaw = msg && asRecord(msg.usage)
        if (usageRaw) {
          const mid = asString(msg?.id)
          if (!mid || !usageMessageIds.has(mid)) {
            usage = addUsage(usage, usageRaw as Record<string, unknown>)
            if (mid) usageMessageIds.add(mid)
          }
        }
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
              const rawName = asString(blk.name)
              if (rawName) toolNames.set(callId, rawName)
              const subagent = isClaudeSubagentTool(rawName)
              const name = subagent ? 'spawn_subagent' : rawName
              const callItem: ExternalTimelineItem = {
                id: callId,
                kind: 'tool_call',
                ...(name ? { name } : {}),
                callId,
                input: subagent ? normalizeClaudeSubagentInput(blk.input) : blk.input,
                status: 'completed',
                ...(ts ? { ts } : {}),
              }
              items.push(callItem)
              if (subagent) {
                subagentCalls.add(callId)
                subagentCallItems.set(callId, callItem)
              }
            }
          })
        }
      }
    }

    if (subagentCalls.size) {
      const fallbackParent = subagentCalls.size === 1 ? [...subagentCalls][0] : undefined
      const subItems = await readClaudeSubagentItems(filePath, fallbackParent)
      if (subItems.length) items.push(...subItems)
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
