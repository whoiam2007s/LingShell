// 项目活动流：把一次工具调用规整成一条「进展」记录，并在系统提示里压成摘要。
// 只记写文件 / 执行命令（含跨主机）/ 它们的失败；读文件、搜索、纯问答都不记（避免噪音）。
import type { ProjectActivity } from '../protocol/types.js'

export const ACTIVITY_TARGET_MAX = 200
const WRITE_TOOLS = new Set(['write_file', 'edit_file', 'apply_patch'])
const EXEC_TOOLS = new Set(['exec_in_terminal', 'run_on_hosts'])

export interface ActivityInput {
  tool: string
  args?: Record<string, unknown>
  ok: boolean
  at?: string
  sessionId?: string
  sessionTitle?: string
}

/** 工具调用 → 一条活动记录；不关心的工具返回 undefined */
export function toActivity(i: ActivityInput): ProjectActivity | undefined {
  const name = String(i.tool ?? '')
  const kind: ProjectActivity['kind'] | undefined = WRITE_TOOLS.has(name) ? 'write' : EXEC_TOOLS.has(name) ? 'exec' : undefined
  if (!kind) return undefined
  const args = i.args ?? {}
  const target = kind === 'write'
    ? String(args.path ?? args.file_path ?? '')
    : String(args.command ?? '')
  if (!target.trim()) return undefined
  return {
    at: i.at ?? new Date().toISOString(),
    sessionId: i.sessionId ?? '',
    ...(i.sessionTitle ? { sessionTitle: i.sessionTitle } : {}),
    kind,
    target: target.trim().slice(0, ACTIVITY_TARGET_MAX),
    ok: i.ok,
  }
}

/**
 * 最近活动 → 注入系统提示的一段（新的在前，超长截断成「另有 N 条」）。
 * 只给「谁改了什么 / 跑了什么、成没成」，不给完整命令输出。
 */
export function buildActivityDigest(entries: ProjectActivity[], limit = 1000): string {
  if (!entries.length) return ''
  const lines: string[] = []
  let len = 0
  let dropped = 0
  for (const e of entries) {
    const who = e.sessionTitle ? `「${e.sessionTitle}」` : '其他会话'   // i18n-ignore 注入系统提示的项目进展段
    const verb = e.kind === 'write' ? '改了' : '执行了'   // i18n-ignore 注入系统提示的项目进展段
    const line = `- ${who}${verb} ${e.target}${e.ok ? '' : '（失败）'}`   // i18n-ignore 注入系统提示的项目进展段
    if (len + line.length > limit) { dropped++; continue }
    lines.push(line); len += line.length + 1
  }
  if (!lines.length) return ''
  const head = '## 项目最近进展（同项目其他会话做过的，供你了解上下文；不必逐条复述）\n'   // i18n-ignore 注入系统提示的项目进展段
  return head + lines.join('\n') + (dropped ? `\n（另有 ${dropped} 条更早的未展开）` : '')   // i18n-ignore 注入系统提示的项目进展段
}
