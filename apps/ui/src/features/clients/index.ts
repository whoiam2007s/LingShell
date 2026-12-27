// 外部客户端（Claude Code / Codex 等）功能入口
export { SessionSourceTabs, NATIVE_SOURCE } from './SessionSourceTabs.js'
export { ExternalSessionList } from './ExternalSessionList.js'
export { ExternalChatPanel } from './ExternalChatPanel.js'
export { applyRunEventToView, useExternalRuns, type ExternalRunView, type LiveInteraction } from './runStore.js'
export { EXTERNAL_PLATFORMS_EVENT, emitExternalPlatformsChanged } from './platformsEvent.js'

