// 对话区的跨组件通道（同 quoteToChat：组件树隔得远，用模块级状态 + 窗口事件直连）：
//  - 跳到某会话的某条消息（跨会话搜索结果点击：先切会话，ChatPanel 等历史回放到了再滚过去）；
//  - 往输入框加上下文标签（「问 AI：上次怎么解决…」把检索片段作为标签附上，send=true 时直接发出）。
import type { ContextKind } from '@lingshell/shared'

export interface ChatJump { sessionId: string; itemId?: string; q?: string; at: number }
let jump: ChatJump | null = null
const JUMP_EVT = 'lingshell:chat-jump'
export function requestChatJump(j: Omit<ChatJump, 'at'>): void { jump = { ...j, at: Date.now() }; window.dispatchEvent(new Event(JUMP_EVT)) }
/** 取走属于该会话、10 秒内的跳转请求（不属于就留着，等切过去） */
export function peekChatJump(sessionId: string): ChatJump | null {
  if (jump && Date.now() - jump.at > 10_000) jump = null
  return jump?.sessionId === sessionId ? jump : null
}
export const clearChatJump = () => { jump = null }
export function onChatJump(h: () => void): () => void { window.addEventListener(JUMP_EVT, h); return () => window.removeEventListener(JUMP_EVT, h) }

export interface ChatContextPush { chips: { ctx: ContextKind; name: string; text: string }[]; text?: string; send?: boolean }
const CTX_EVT = 'lingshell:chat-context'
export function pushChatContext(p: ChatContextPush): void { window.dispatchEvent(new CustomEvent<ChatContextPush>(CTX_EVT, { detail: p })) }
export function onChatContext(h: (p: ChatContextPush) => void): () => void {
  const f = (e: Event) => h((e as CustomEvent<ChatContextPush>).detail)
  window.addEventListener(CTX_EVT, f)
  return () => window.removeEventListener(CTX_EVT, f)
}

// 会话列表的操作菜单 → 让 ChatPanel 对某个会话执行导出 / 打开流程图。
// 目标不是当前会话时先排队：点菜单会先切会话，等 ChatPanel 拿到该会话的历史（切过去 / 回放完成）再消费。
export type SessionAction = 'export-chat' | 'export-report' | 'export-html' | 'flow'
export interface ChatSessionAction { sessionId: string; action: SessionAction }
const SESSION_ACTION_EVT = 'lingshell:chat-session-action'
let pendingAction: (ChatSessionAction & { at: number }) | null = null
export function requestSessionAction(a: ChatSessionAction): void {
  pendingAction = { ...a, at: Date.now() }
  window.dispatchEvent(new CustomEvent<ChatSessionAction>(SESSION_ACTION_EVT, { detail: a }))
}
export function takePendingSessionAction(sessionId: string): ChatSessionAction | null {
  if (pendingAction && Date.now() - pendingAction.at > 15_000) pendingAction = null
  if (!pendingAction || pendingAction.sessionId !== sessionId) return null
  const { sessionId: sid, action } = pendingAction
  pendingAction = null
  return { sessionId: sid, action }
}
export function clearPendingSessionAction(): void { pendingAction = null }
export function onSessionAction(h: (a: ChatSessionAction) => void): () => void {
  const f = (e: Event) => h((e as CustomEvent<ChatSessionAction>).detail)
  window.addEventListener(SESSION_ACTION_EVT, f)
  return () => window.removeEventListener(SESSION_ACTION_EVT, f)
}

// 对话里点击文件路径 → 让上层（ChatPanel）弹出文件预览（本地文件）
const PATH_EVT = 'lingshell:open-path-preview'
export function openPathPreview(path: string): void { window.dispatchEvent(new CustomEvent<string>(PATH_EVT, { detail: path })) }
export function onOpenPathPreview(h: (path: string) => void): () => void {
  const f = (e: Event) => h((e as CustomEvent<string>).detail)
  window.addEventListener(PATH_EVT, f)
  return () => window.removeEventListener(PATH_EVT, f)
}
