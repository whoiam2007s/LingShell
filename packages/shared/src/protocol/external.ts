// 外部客户端（Claude Code / Codex 等）的协议类型：平台能力、会话、时间线、控制与运行事件。
// 只描述契约；具体读取与 CLI 调用在主进程 / @lingshell/external-clients 里实现。
import type { ContextAttachment, ImageMediaType } from '../ai/attachments.js'

export type ExternalPlatformId = string

export interface ExternalCliInfo {
  found: boolean
  path?: string
  version?: string
  error?: string
}

export interface ExternalReasoningEffortOption {
  id: string
  label?: string
  description?: string
}

export interface ExternalModelOption {
  id: string
  label: string
  description?: string
  isDefault?: boolean
  /** 模型支持的思考等级（Claude supportedEffortLevels / Codex supportedReasoningEfforts） */
  reasoningEfforts?: ExternalReasoningEffortOption[]
  /** 模型默认思考等级（Codex defaultReasoningEffort；Claude 未下发时省略） */
  defaultReasoningEffort?: string
}

/** 客户端原生执行模式（Claude permission mode / Codex sandbox + approvalPolicy）；supported=false 时界面禁用该项并展示原因 */
export interface ExternalPermissionMode {
  id: string
  label: string
  description?: string
  supported: boolean
  reason?: string
  /** 切到越权模式（如 bypassPermissions / danger-full-access）前需要风险确认 */
  needsRiskAck?: boolean
  isDefault?: boolean
  /** Codex 原生双参数 */
  approvalPolicy?: string
  sandbox?: string
}

export interface ExternalCapabilities {
  send: boolean
  resume: boolean
  setModel: boolean
  setPermissionMode: boolean
  setReasoningEffort: boolean
  interactions: boolean
  modelsList: boolean
}

export interface ExternalControlState {
  model?: string
  permissionMode?: string
  /** 当前思考等级（Claude effortLevel / Codex reasoningEffort） */
  reasoningEffort?: string
}

export interface ExternalPlatformConfig {
  cliPath?: string
  dataDir?: string
}

export interface ExternalClientsConfig {
  platforms: Record<string, ExternalPlatformConfig>
}

export interface ExternalClientsConfigPatch {
  platforms?: Record<string, { cliPath?: string | null; dataDir?: string | null }>
}

export interface ExternalPlatformInfo {
  id: ExternalPlatformId
  label: string
  dataDir: string
  dataDirExists: boolean
  cli: ExternalCliInfo
  modelsAvailable: boolean
  models: ExternalModelOption[]
  modelsError?: string
  permissions: ExternalPermissionMode[]
  capabilities: ExternalCapabilities
  config: ExternalPlatformConfig
  control: ExternalControlState
}

export interface ExternalSessionSummary {
  platform: ExternalPlatformId
  id: string
  title: string
  cwd?: string
  sourcePath: string
  createdAt?: number
  updatedAt: number
  model?: string
  resumable: boolean
  preview?: string
  /** 客户端自动派生的子代理 / 内部线程（如 Codex subagent rollout）：不放进顶层会话列表 */
  isSubagent?: boolean
  /** 子代理线程的父线程 id */
  parentId?: string
  /** 子代理在父线程里的路径（如 /root/toolchain） */
  agentPath?: string
  /** 已归档：只存灵壳本地状态，不修改客户端会话文件 */
  archived?: boolean
}

export interface ExternalSessionQuery {
  limit?: number
  cwd?: string
  query?: string
}

export type ExternalTimelineKind =
  | 'user'
  | 'assistant'
  | 'thinking'
  | 'tool_call'
  | 'tool_result'
  | 'system'
  | 'summary'
  | 'subagent'

export interface ExternalTimelineItem {
  id: string
  kind: ExternalTimelineKind
  text?: string
  /** 工具名（tool_call / tool_result 用；不要放调用 ID） */
  name?: string
  /** CLI 侧的调用 ID，用于把 tool_result 关联回 tool_call */
  callId?: string
  /** 子代理内部的条目：指向父工具调用的 callId，界面折叠到对应子代理卡片里 */
  parentId?: string
  input?: unknown
  output?: string
  status?: 'in_progress' | 'completed' | 'failed'
  ts?: string
}

export interface ExternalUsage {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

export interface ExternalSessionDetail {
  platform: ExternalPlatformId
  id: string
  title: string
  cwd?: string
  sourcePath: string
  createdAt?: number
  updatedAt: number
  model?: string
  items: ExternalTimelineItem[]
  warnings: number
  /** 源会话文件超过 50MB，详情按需流式解析 */
  large?: boolean
  usage?: ExternalUsage
}

/** 输入框附件：文件 / 目录只带路径，图片带压缩后的 base64（由主进程落临时文件） */
export type ExternalSendAttachment =
  | { kind: 'file' | 'dir'; path: string }
  | { kind: 'image'; name: string; mediaType: ImageMediaType; data: string }
  | ContextAttachment

export interface ExternalTermBlock {
  terminalTitle: string
  command?: string
  exitCode?: number
  cwd?: string
  output: string
}

export interface ExternalSelectedSkill {
  name: string
  body?: string
}

/** 发送请求：只带平台、会话恢复信息、工作目录与提示词素材，不带模型 / 权限模式配置 */
export interface ExternalSendRequest {
  platform: ExternalPlatformId
  sessionId?: string
  draftId?: string
  cwd?: string
  text: string
  skills?: ExternalSelectedSkill[]
  attachments?: ExternalSendAttachment[]
  termBlocks?: ExternalTermBlock[]
}

export interface ExternalSendResult {
  runId: string
  platform: ExternalPlatformId
  sessionId?: string
  draftId?: string
  cwd?: string
}

export interface ExternalControlRequest {
  platform: ExternalPlatformId
  sessionId?: string
  draftId?: string
  cwd?: string
  model: string
}

export interface ExternalPermissionRequest {
  platform: ExternalPlatformId
  sessionId?: string
  draftId?: string
  cwd?: string
  mode: string
  riskAck?: boolean
}

export interface ExternalReasoningEffortRequest {
  platform: ExternalPlatformId
  sessionId?: string
  draftId?: string
  cwd?: string
  effort: string
}

export interface ExternalControlResult {
  ok: boolean
  state: ExternalControlState
  error?: string
}

/** 套餐额度窗口（Claude 5h/7d、Codex primary/secondary 等）；百分比均为 0-100 */
export interface ExternalQuotaWindow {
  id: string
  label?: string
  usedPercent: number
  remainingPercent?: number
  /** 重置时间（毫秒时间戳） */
  resetsAt?: number
  durationMins?: number
  /** 额外用量金额（如 Claude extra_usage 或 Codex credits） */
  usedAmount?: number
  limitAmount?: number
  currency?: string
  status?: 'ok' | 'warning' | 'exhausted'
}

export interface ExternalQuotaCredits {
  balance?: string
  hasCredits?: boolean
  unlimited?: boolean
}

export interface ExternalQuotaInfo {
  available: boolean
  plan?: string
  windows: ExternalQuotaWindow[]
  credits?: ExternalQuotaCredits
  note?: string
}

/** 当前会话累计消耗与上下文剩余（来自原生协议） */
export interface ExternalSessionUsage {
  costUsd?: number
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  thinkingTokens?: number
  totalTokens?: number
  contextUsedTokens?: number
  contextMaxTokens?: number
  contextUsedPercent?: number
  contextRemainingTokens?: number
  /** 最近一次请求的统计（用于输入框底部的 UsageStrip） */
  lastInputTokens?: number
  lastOutputTokens?: number
  lastCacheReadTokens?: number
  lastCacheWriteTokens?: number
  lastThinkingTokens?: number
  lastDurationMs?: number
  updatedAt?: number
}

export interface ExternalUsageSnapshot {
  platform: ExternalPlatformId
  sessionId?: string
  draftId?: string
  quota?: ExternalQuotaInfo
  session?: ExternalSessionUsage
  error?: string
  updatedAt: number
}

export interface ExternalUsageRequest {
  platform: ExternalPlatformId
  sessionId?: string
  draftId?: string
  cwd?: string
  refresh?: boolean
}

export type ExternalInteractionKind = 'permission' | 'question' | 'plan' | 'unknown'

export interface ExternalInteractionOption {
  id: string
  label: string
  description?: string
}

export interface ExternalInteractionQuestion {
  id: string
  header?: string
  question: string
  options?: ExternalInteractionOption[]
  multiSelect?: boolean
  allowFreeText?: boolean
}

export interface ExternalInteraction {
  id: string
  kind: ExternalInteractionKind
  title: string
  message?: string
  tool?: string
  detail?: string
  risk?: 'low' | 'medium' | 'high'
  options?: ExternalInteractionOption[]
  multiSelect?: boolean
  allowFreeText?: boolean
  /** 多问题场景（Claude AskUserQuestion / Codex requestUserInput） */
  questions?: ExternalInteractionQuestion[]
  createdAt: number
}

export interface ExternalInteractionResponse {
  interactionId: string
  decision?: 'allow' | 'allow_session' | 'deny' | 'approve' | 'reject'
  answers?: string[]
  /** 按问题 id 返回所选选项 id / 自由文本（支持多问题与多选） */
  questionAnswers?: Record<string, string[]>
  text?: string
}

export type ExternalRunStatus =
  | 'starting'
  | 'running'
  | 'waiting_interaction'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type ExternalRunEvent =
  | {
      type: 'started'
      runId: string
      platform: ExternalPlatformId
      sessionId?: string
      draftId?: string
      cwd?: string
      at: number
    }
  | { type: 'status'; runId: string; status: ExternalRunStatus; message?: string; at: number }
  | {
      type: 'delta'
      runId: string
      itemId: string
      kind: 'assistant' | 'thinking'
      text: string
      parentId?: string
      at: number
    }
  | { type: 'item'; runId: string; item: ExternalTimelineItem; at: number }
  | { type: 'interaction'; runId: string; interaction: ExternalInteraction; at: number }
  | { type: 'interactionResolved'; runId: string; interactionId: string; decision?: string; at: number }
  | { type: 'completed'; runId: string; sessionId?: string; exitCode?: number; message?: string; at: number }
  | { type: 'failed'; runId: string; error: string; exitCode?: number; at: number }
  | { type: 'cancelled'; runId: string; at: number }

export interface ExternalOpenInteractiveRequest {
  platform: ExternalPlatformId
  sessionId?: string
  draftId?: string
  cwd?: string
}

export interface ExternalOpenInteractiveResult {
  terminalId: string
}
