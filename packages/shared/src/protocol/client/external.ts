// 外部客户端（Claude Code / Codex 等）的 AppClient 领域接口。
import type {
  ExternalClientsConfig,
  ExternalClientsConfigPatch,
  ExternalControlRequest,
  ExternalControlResult,
  ExternalInteractionResponse,
  ExternalOpenInteractiveRequest,
  ExternalOpenInteractiveResult,
  ExternalPermissionRequest,
  ExternalPlatformId,
  ExternalPlatformInfo,
  ExternalReasoningEffortRequest,
  ExternalSendRequest,
  ExternalSendResult,
  ExternalSessionDetail,
  ExternalSessionQuery,
  ExternalSessionSummary,
  ExternalUsageRequest,
  ExternalUsageSnapshot,
} from '../external.js'

export interface ExternalApi {
  external: {
    platforms(force?: boolean): Promise<ExternalPlatformInfo[]>
    diagnose(platforms?: ExternalPlatformId[]): Promise<ExternalPlatformInfo[]>
    listSessions(platform: ExternalPlatformId, query?: ExternalSessionQuery): Promise<ExternalSessionSummary[]>
    getSession(platform: ExternalPlatformId, id: string): Promise<ExternalSessionDetail>
    refresh(platform: ExternalPlatformId): Promise<ExternalSessionSummary[]>
    renameSession(platform: ExternalPlatformId, id: string, title: string): Promise<void>
    setArchived(platform: ExternalPlatformId, ids: string[], archived: boolean): Promise<void>
    deleteSessions(platform: ExternalPlatformId, ids: string[]): Promise<void>
    refreshModels(platform: ExternalPlatformId): Promise<ExternalPlatformInfo>
    saveConfig(patch: ExternalClientsConfigPatch): Promise<ExternalClientsConfig>
    clearCache(platform?: ExternalPlatformId): Promise<void>
    setModel(req: ExternalControlRequest): Promise<ExternalControlResult>
    setPermissionMode(req: ExternalPermissionRequest): Promise<ExternalControlResult>
    setReasoningEffort(req: ExternalReasoningEffortRequest): Promise<ExternalControlResult>
    getUsage(req: ExternalUsageRequest): Promise<ExternalUsageSnapshot>
    send(req: ExternalSendRequest): Promise<ExternalSendResult>
    cancel(runId: string): Promise<void>
    respondInteraction(runId: string, response: ExternalInteractionResponse): Promise<void>
    openInteractive(req: ExternalOpenInteractiveRequest): Promise<ExternalOpenInteractiveResult>
  }
}
