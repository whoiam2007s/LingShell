// 外部客户端（Claude Code / Codex）的 IPC 实现
import type {
  AppClient,
  ExternalClientsConfigPatch,
  ExternalControlRequest,
  ExternalInteractionResponse,
  ExternalOpenInteractiveRequest,
  ExternalPermissionRequest,
  ExternalReasoningEffortRequest,
  ExternalSendRequest,
  ExternalUsageRequest,
} from '@lingshell/shared'

export function createExternalIpc(): Pick<AppClient, 'external'> {
  return {
    external: {
      platforms: (force?: boolean) => window.electronAPI.invoke('external:platforms', force === true) as ReturnType<AppClient['external']['platforms']>,
      diagnose: (platforms?: string[]) => window.electronAPI.invoke('external:diagnose', platforms) as ReturnType<AppClient['external']['diagnose']>,
      listSessions: (platform, query) => window.electronAPI.invoke('external:listSessions', platform, query) as ReturnType<AppClient['external']['listSessions']>,
      getSession: (platform, id) => window.electronAPI.invoke('external:getSession', platform, id) as ReturnType<AppClient['external']['getSession']>,
      refresh: (platform) => window.electronAPI.invoke('external:refresh', platform) as ReturnType<AppClient['external']['refresh']>,
      renameSession: (platform, id, title) => window.electronAPI.invoke('external:renameSession', platform, id, title) as ReturnType<AppClient['external']['renameSession']>,
      setArchived: (platform, ids, archived) => window.electronAPI.invoke('external:setArchived', platform, ids, archived) as ReturnType<AppClient['external']['setArchived']>,
      deleteSessions: (platform, ids) => window.electronAPI.invoke('external:deleteSessions', platform, ids) as ReturnType<AppClient['external']['deleteSessions']>,
      refreshModels: (platform) => window.electronAPI.invoke('external:refreshModels', platform) as ReturnType<AppClient['external']['refreshModels']>,
      saveConfig: (patch: ExternalClientsConfigPatch) => window.electronAPI.invoke('external:saveConfig', patch) as ReturnType<AppClient['external']['saveConfig']>,
      clearCache: (platform?: string) => window.electronAPI.invoke('external:clearCache', platform) as ReturnType<AppClient['external']['clearCache']>,
      setModel: (req: ExternalControlRequest) => window.electronAPI.invoke('external:setModel', req) as ReturnType<AppClient['external']['setModel']>,
      setPermissionMode: (req: ExternalPermissionRequest) => window.electronAPI.invoke('external:setPermissionMode', req) as ReturnType<AppClient['external']['setPermissionMode']>,
      setReasoningEffort: (req: ExternalReasoningEffortRequest) => window.electronAPI.invoke('external:setReasoningEffort', req) as ReturnType<AppClient['external']['setReasoningEffort']>,
      getUsage: (req: ExternalUsageRequest) => window.electronAPI.invoke('external:getUsage', req) as ReturnType<AppClient['external']['getUsage']>,
      send: (req: ExternalSendRequest) => window.electronAPI.invoke('external:send', req) as ReturnType<AppClient['external']['send']>,
      cancel: (runId: string) => window.electronAPI.invoke('external:cancel', runId) as ReturnType<AppClient['external']['cancel']>,
      respondInteraction: (runId: string, response: ExternalInteractionResponse) => window.electronAPI.invoke('external:respondInteraction', runId, response) as ReturnType<AppClient['external']['respondInteraction']>,
      openInteractive: (req: ExternalOpenInteractiveRequest) => window.electronAPI.invoke('external:openInteractive', req) as ReturnType<AppClient['external']['openInteractive']>,
    },
  }
}
