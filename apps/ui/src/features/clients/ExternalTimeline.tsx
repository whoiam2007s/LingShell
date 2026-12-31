// 外部会话时间线：用灵壳原生消息 / 思考 / 工具组件渲染，工具结果按 callId 合并回工具卡
// 子代理内部过程不内联展开，统一放到标题栏右上角「子代理」下拉（与原生一致）
import { useMemo } from 'react'
import { FileText, Info } from 'lucide-react'
import { tr, type ExternalTimelineItem } from '@lingshell/shared'
import {
  ChatWorkDirContext, MessageItem, ReasoningItem, ToolItem,
  type ConvItem,
} from '../chat/index.js'

const MAX_OUTPUT = 12_000

function clipOutput(s: string): string {
  return s.length > MAX_OUTPUT ? `${s.slice(0, MAX_OUTPUT)}\n…` : s
}

function looksLikeCallId(name: string | undefined, callId?: string): boolean {
  if (!name) return true
  if (callId && name === callId) return true
  return /^(call_[A-Za-z0-9_]+|toolu_[A-Za-z0-9_]+)$/.test(name)
}

function toolDisplayName(name: string | undefined, callId?: string, fallback?: string): string {
  if (name && !looksLikeCallId(name, callId)) return name
  if (fallback && !looksLikeCallId(fallback, callId)) return fallback
  return tr('工具')
}

interface Row {
  item: ExternalTimelineItem
  result?: ExternalTimelineItem
  standaloneResult?: boolean
  /** 子代理内部对话 / 工具调用，挂在这个 tool_call 卡片下 */
  children?: Row[]
}

/** 把 tool_result 配对回对应 tool_call（优先 callId，旧数据无 callId 时按顺序 + 工具名兜底） */
function pairRowsSingle(items: ExternalTimelineItem[]): Row[] {
  const rows: Row[] = []
  const byCallId = new Map<string, Row>()
  const unmatchedCalls: Row[] = []

  for (const raw of items) {
    const item: ExternalTimelineItem = { ...raw }
    if (item.kind === 'tool_result') {
      const callId = item.callId
      const exact = callId ? byCallId.get(callId) : undefined
      if (exact && !exact.result) {
        exact.result = item
        if (!exact.item.name && item.name) exact.item.name = item.name
        continue
      }
      const fallback = [...unmatchedCalls].reverse().find((r) => {
        if (r.result) return false
        if (callId && r.item.callId && r.item.callId !== callId) return false
        if (item.name && r.item.name && item.name !== r.item.name) return false
        return true
      })
      if (fallback) {
        fallback.result = item
        if (!fallback.item.name && item.name) fallback.item.name = item.name
        continue
      }
      const name = item.name && !looksLikeCallId(item.name, item.callId)
        ? item.name
        : tr('工具输出')
      rows.push({
        item: {
          id: item.id,
          kind: 'tool_call',
          name,
          ...(item.callId ? { callId: item.callId } : {}),
          ...(item.output ? { output: item.output } : {}),
          ...(item.status ? { status: item.status } : {}),
          ...(item.ts ? { ts: item.ts } : {}),
        },
        standaloneResult: true,
      })
      continue
    }
    const row: Row = { item }
    rows.push(row)
    if (item.kind === 'tool_call') {
      unmatchedCalls.push(row)
      if (item.callId) byCallId.set(item.callId, row)
    }
  }
  return rows
}

/** 根级条目正常配对；带 parentId 的条目按父 callId 挂成子行（递归支持多层） */
function pairRows(items: ExternalTimelineItem[]): Row[] {
  const root = pairRowsSingle(items.filter((x) => !x.parentId))
  const grouped = new Map<string, ExternalTimelineItem[]>()
  for (const it of items) {
    if (!it.parentId) continue
    const arr = grouped.get(it.parentId)
    if (arr) arr.push(it)
    else grouped.set(it.parentId, [it])
  }
  const attached = new Set<string>()
  const attach = (rows: Row[], ancestors: Set<string>) => {
    for (const row of rows) {
      const key = row.item.callId
      if (!key || attached.has(key) || ancestors.has(key)) continue
      const childItems = grouped.get(key)
      if (!childItems?.length) continue
      attached.add(key)
      const childRows = pairRowsSingle(childItems)
      row.children = [...(row.children ?? []), ...childRows]
      // 子条目的 callId 可能与父 callId 相同（如 Codex subAgentActivity started），
      // 也可能互相引用成环；用已挂载集合截断，避免无限递归导致整窗白/黑屏。
      const nextAncestors = new Set(ancestors)
      nextAncestors.add(key)
      attach(childRows, nextAncestors)
    }
  }
  attach(root, new Set())
  for (const [parentId, childItems] of grouped) {
    if (attached.has(parentId)) continue
    root.push(...pairRowsSingle(childItems))
  }
  return root
}

function rowStatus(row: Row, live?: boolean): ConvItem['status'] {
  const it = row.item
  const res = row.result
  if (res?.status === 'failed' || it.status === 'failed') return 'failed'
  if (res?.status === 'in_progress' || it.status === 'in_progress') return 'in_progress'
  if (res || it.output || it.status === 'completed') return 'completed'
  return live ? 'in_progress' : 'completed'
}

/** 后台子代理完成通知是 Claude 注入的 user 记录，不是用户发言，不应出现在对话时间线里 */
function isTaskNotificationUser(item: ExternalTimelineItem): boolean {
  return item.kind === 'user' && /^\s*<task-notification[\s>]/.test(item.text ?? '')
}

function renderRow(row: Row, live: boolean) {
  const it = row.item
  const status = rowStatus(row, live)
  if (it.kind === 'user') {
    const conv: ConvItem = {
      itemId: it.id,
      kind: 'user_message',
      status: 'completed',
      text: it.text ?? '',
    }
    return (
      <div key={it.id} data-timeline-kind="user" data-item-id={it.id}>
        <MessageItem item={conv} streaming={false} />
      </div>
    )
  }
  if (it.kind === 'assistant') {
    const conv: ConvItem = {
      itemId: it.id,
      kind: 'agent_message',
      status,
      text: it.text ?? '',
    }
    const streaming = live && status === 'in_progress'
    return (
      <div key={it.id} data-timeline-kind="assistant" data-item-id={it.id}>
        <MessageItem item={conv} streaming={streaming} />
      </div>
    )
  }
  if (it.kind === 'thinking') {
    const conv: ConvItem = {
      itemId: it.id,
      kind: 'agent_reasoning',
      status,
      text: it.text ?? '',
    }
    const streaming = live && status === 'in_progress'
    return (
      <div key={it.id} data-timeline-kind="thinking" data-item-id={it.id}>
        <ReasoningItem item={conv} streaming={streaming} live={streaming} />
      </div>
    )
  }
  if (it.kind === 'tool_call') {
    const output = row.result?.output ?? it.output
    const name = toolDisplayName(it.name, it.callId, row.result?.name)
    const conv: ConvItem = {
      itemId: it.id,
      kind: 'tool_call',
      status,
      text: '',
      tool: {
        toolId: it.callId ?? it.id,
        name,
        input: it.input,
        ...(output ? { output: clipOutput(output) } : {}),
      },
    }
    return (
      <div key={it.id} data-timeline-kind="tool_call" data-item-id={it.id}>
        <ToolItem item={conv} live={live && status === 'in_progress'} />
      </div>
    )
  }
  if (it.kind === 'subagent') return null
  const Icon = it.kind === 'summary' ? FileText : Info
  return (
    <div key={it.id} data-timeline-kind={it.kind} className="mx-3 my-1 flex items-start gap-1.5 px-1 text-[11.5px] leading-relaxed text-[var(--color-text-muted)]">
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">{it.text || it.name || ''}</div>
    </div>
  )
}

export function ExternalTimeline({ items, cwd, live = false }: {
  items: ExternalTimelineItem[]
  cwd?: string
  live?: boolean
}) {
  const rows = useMemo(() => pairRows(items), [items])
  const blocks = useMemo(() => {
    const next: ({ type: 'user'; row: Row } | { type: 'ai'; rows: Row[] } | { type: 'system'; row: Row })[] = []
    for (const row of rows) {
      if (row.item.kind === 'subagent' || isTaskNotificationUser(row.item)) continue
      if (row.item.kind === 'user') {
        next.push({ type: 'user', row })
      } else if (row.item.kind === 'system' || row.item.kind === 'summary') {
        next.push({ type: 'system', row })
      } else {
        const last = next[next.length - 1]
        if (last && last.type === 'ai') last.rows.push(row)
        else next.push({ type: 'ai', rows: [row] })
      }
    }
    return next
  }, [rows])
  return (
    <ChatWorkDirContext.Provider value={cwd}>
      <div data-external-timeline className="space-y-0.5">
        {blocks.map((block, bi) => {
          if (block.type === 'user') return renderRow(block.row, live)
          if (block.type === 'system') return renderRow(block.row, live)
          return (
            <div key={`ai-${bi}`} data-ai-turn className="flex pl-3">
              <div data-ai-avatar className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[color:color-mix(in_srgb,var(--color-accent)_30%,transparent)] text-[var(--color-accent)]">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-3.5 w-3.5" aria-hidden="true">
                  <rect x="4" y="8" width="16" height="11" rx="3" />
                  <path d="M9 13h.01M15 13h.01M9 5l1.5 3M15 5l-1.5 3" strokeLinecap="round" />
                </svg>
              </div>
              <div className="min-w-0 flex-1">
                {block.rows.map((row) => renderRow(row, live))}
              </div>
            </div>
          )
        })}
      </div>
    </ChatWorkDirContext.Provider>
  )
}
