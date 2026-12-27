// 支持的外部客户端平台元数据（供 Claude Code / Codex 适配器、主进程检测、设置页与既有配置导入共用）
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface ExternalPlatformDescriptor {
  id: string
  label: string
  /** 默认 CLI 可执行文件名（PATH 里找） */
  defaultCli: string
  /** 默认数据目录（存放会话 JSONL 的客户端目录） */
  defaultDataDir(home?: string): string
}

export const EXTERNAL_PLATFORMS: ExternalPlatformDescriptor[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    defaultCli: 'claude',
    defaultDataDir: (home = homedir()) => join(home, '.claude'),
  },
  {
    id: 'codex',
    label: 'Codex',
    defaultCli: 'codex',
    defaultDataDir: (home = homedir()) => join(home, '.codex'),
  },
]

export function platformDescriptor(id: string): ExternalPlatformDescriptor | undefined {
  return EXTERNAL_PLATFORMS.find((p) => p.id === id)
}

/** 既有「第三方导入」覆盖的客户端目录清单（保持原 id / 名称 / 顺序不变） */
export interface ClientDataDirPlatform {
  id: string
  label: string
  dataDir(home?: string): string
}

export const IMPORT_CLIENT_PLATFORMS: ClientDataDirPlatform[] = [
  { id: 'claude', label: 'Claude Code', dataDir: (home = homedir()) => join(home, '.claude') },
  { id: 'codex', label: 'Codex', dataDir: (home = homedir()) => join(home, '.codex') },
  { id: 'cursor', label: 'Cursor', dataDir: (home = homedir()) => join(home, '.cursor') },
  { id: 'dsh', label: 'DeepSeek Harness', dataDir: (home = homedir()) => join(home, '.dsh') },
  { id: 'openclaw', label: 'OpenClaw', dataDir: (home = homedir()) => join(home, '.openclaw') },
  { id: 'openharness', label: 'OpenHarness', dataDir: (home = homedir()) => join(home, '.openharness') },
  { id: 'pi', label: 'PI', dataDir: (home = homedir()) => join(home, '.pi') },
  { id: 'gemini', label: 'Gemini CLI', dataDir: (home = homedir()) => join(home, '.gemini') },
  { id: 'qwen', label: 'Qwen Code', dataDir: (home = homedir()) => join(home, '.qwen') },
  { id: 'glm', label: 'GLM', dataDir: (home = homedir()) => join(home, '.glm') },
  { id: 'minimax', label: 'MiniMax', dataDir: (home = homedir()) => join(home, '.minimax') },
  { id: 'kimi', label: 'Kimi', dataDir: (home = homedir()) => join(home, '.kimi') },
  { id: 'opencode', label: 'OpenCode', dataDir: (home = homedir()) => join(home, '.config', 'opencode') },
  { id: 'agents', label: 'Agents', dataDir: (home = homedir()) => join(home, '.agents') },
]
