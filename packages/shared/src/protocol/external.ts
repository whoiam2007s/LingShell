// 外部客户端（Claude Code / Codex 等）的协议类型：平台能力、会话、时间线、控制与运行事件。
// 只描述契约；具体读取与 CLI 调用在主进程 / @lingshell/external-clients 里实现。
import type { ExecMode } from '../ai/execMode.js'
import type { ContextAttachment, ImageMediaType } from '../ai/attachments.js'

export type ExternalPlatformId = string

export interface ExternalCliInfo {
  found: boolean
  path?: string
  version?: string
  error?: string
}

export interface ExternalModelOption {
  id: string
  label: string
  isDefault?: boolean
}

/** 四档执行模式与 CLi 原生权限模式的映射；supported=false 时界面禁用该项并展示原因 */
export interface ExternalPermissionMapping {
  mode: ExecMode
  cliMode: string
  supported: boolean
  reason?: string
  /** 映射到越权档位（如 bypassPermissions / danger-full-access）时切换前需要风险确认 */
  needsRiskAck?: boolean
}

export interface ExternalCapabilities {
  send: boolean
  resume: boolean
  setModel: boolean
  setPermissionMode: boolean
  interactions: boolean
  modelsList: boolean
}

export interface ExternalControlState {
  model?: string
  permissionMode?: ExecMode
  cliPermissionMode?: string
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
  permissions: ExternalPermissionMapping[]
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

export interface ExternalTimelineItem {
  id: string
  kind: ExternalTimelineKind
  text?: string
  name?: string
  input?: unknown
  output?: string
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
  mode: ExecMode
  riskAck?: boolean
}

export interface ExternalControlResult {
  ok: boolean
  state: ExternalControlState
  error?: string
}

export type ExternalInteractionKind = 'permission' | 'question' | 'plan' | 'unknown'

export interface ExternalInteractionOption {
  id: string
  label: string
  description?: string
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
  createdAt: number
}

export interface ExternalInteractionResponse {
  interactionId: string
  decision?: 'allow' | 'allow_session' | 'deny' | 'approve' | 'reject'
  answers?: string[]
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
