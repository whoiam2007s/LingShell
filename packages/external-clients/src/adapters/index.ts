// 适配器注册表
import type { ExternalAdapter } from './types.js'
import { claudeAdapter } from './claude.js'
import { codexAdapter } from './codex.js'

const ADAPTERS = new Map<string, ExternalAdapter>([
  ['claude', claudeAdapter],
  ['codex', codexAdapter],
])

export function getAdapter(platform: string): ExternalAdapter | undefined {
  return ADAPTERS.get(platform)
}

export function listAdapters(): ExternalAdapter[] {
  return [...ADAPTERS.values()]
}
