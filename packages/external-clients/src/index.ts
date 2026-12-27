// 外部客户端包入口（@lingshell/external-clients）
export { ExternalClientsService, type ExternalClientsServiceOptions } from './service.js'
export { EXTERNAL_PLATFORMS, IMPORT_CLIENT_PLATFORMS, platformDescriptor, type ExternalPlatformDescriptor, type ClientDataDirPlatform } from './platforms.js'
export { getAdapter, listAdapters } from './adapters/index.js'
export type { ExternalAdapter, ParsedDetail, ParsedSummary } from './adapters/types.js'
export { claudeAdapter } from './adapters/claude.js'
export { codexAdapter } from './adapters/codex.js'
export { ExternalSessionIndex } from './sessionIndex.js'
export { resolveExecutable, runCli, spawnCli, killChildTree } from './cliExec.js'
