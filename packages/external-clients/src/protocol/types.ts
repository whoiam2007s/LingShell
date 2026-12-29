// 外部 CLI 实时协议宿主接口：由 Claude stream-json 与 Codex app-server 实现
import type {
  ExternalCapabilities,
  ExternalControlResult,
  ExternalControlState,
  ExternalInteraction,
  ExternalInteractionResponse,
  ExternalModelOption,
  ExternalPermissionMode,
  ExternalQuotaInfo,
  ExternalSessionUsage,
  ExternalTimelineItem,
} from '@lingshell/shared'

export interface LiveTarget {
  sessionId?: string
  draftId?: string
  cwd: string
}

export interface CliProbeResult {
  capabilities: ExternalCapabilities
  models: ExternalModelOption[]
  modelsError?: string
  /** 握手失败时的原因（CLI 找到了但协议不可用） */
  error?: string
}

export type LiveEvent =
  | { type: 'meta'; sessionId?: string; cwd?: string; model?: string }
  | { type: 'control'; state: ExternalControlState }
  | { type: 'usage'; session?: ExternalSessionUsage; quota?: ExternalQuotaInfo }
  | { type: 'delta'; runId: string; itemId: string; kind: 'assistant' | 'thinking'; text: string; parentId?: string }
  | { type: 'item'; runId: string; item: ExternalTimelineItem }
  | { type: 'interaction'; runId: string; interaction: ExternalInteraction }
  | { type: 'interactionResolved'; runId: string; interactionId: string; decision?: string }
  | { type: 'status'; runId: string; status: 'waiting_interaction' | 'running'; message?: string }
  | { type: 'completed'; runId: string; sessionId?: string }
  | { type: 'failed'; runId: string; error: string }
  | { type: 'cancelled'; runId: string }

export interface LiveHost {
  /** 实际调用 CLI 的能力握手 + 模型列表 */
  probe(): Promise<CliProbeResult>
  /** 立即调用 CLI 切换模型，返回 CLI 确认后的状态 */
  setModel(target: LiveTarget, model: string, models: ExternalModelOption[]): Promise<ExternalControlResult>
  /** 立即调用 CLI 切换原生执行模式，返回 CLI 确认后的状态 */
  setPermissionMode(
    target: LiveTarget,
    mode: string,
    mapping: ExternalPermissionMode,
  ): Promise<ExternalControlResult>
  /** 调用原生协议切换思考等级 */
  setReasoningEffort(target: LiveTarget, effort: string, models: ExternalModelOption[]): Promise<ExternalControlResult>
  /** 读取套餐额度窗口 + 当前会话消耗 / 上下文剩余 */
  getUsage(target: LiveTarget): Promise<{ session?: ExternalSessionUsage; quota?: ExternalQuotaInfo }>
  send(target: LiveTarget, prompt: string, runId: string, emit: (ev: LiveEvent) => void): Promise<void>
  respond(runId: string, response: ExternalInteractionResponse): Promise<void>
  cancel(runId: string): Promise<void>
  close(): void
}

export interface HostOptions {
  cliPath: string
  /** 默认工作目录（探测 / 控制时没有 cwd 时使用） */
  homeDir: string
  /** 额外环境变量（如 CODEX_HOME） */
  env?: NodeJS.ProcessEnv
  log?: (level: 'debug' | 'info' | 'warn', message: string, meta?: Record<string, unknown>) => void
}
