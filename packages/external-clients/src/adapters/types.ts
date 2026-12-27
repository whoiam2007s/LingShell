// 外部客户端适配器接口：各 CLI 的会话发现 / 解析 / 运行参数 / 输出解析 / 模型与权限控制
import type {
  ExternalCapabilities,
  ExternalInteraction,
  ExternalInteractionResponse,
  ExternalModelOption,
  ExternalPermissionMapping,
  ExternalTimelineItem,
  ExternalUsage,
} from '@lingshell/shared'

export interface ParsedSummary {
  id: string
  title: string
  cwd?: string
  createdAt?: number
  updatedAt?: number
  model?: string
  preview?: string
}

export interface ParsedDetail {
  id?: string
  title?: string
  cwd?: string
  model?: string
  createdAt?: number
  updatedAt?: number
  items: ExternalTimelineItem[]
  warnings: number
  usage?: ExternalUsage
}

export type AdapterOutputEvent =
  | { type: 'delta'; kind: 'assistant' | 'thinking'; itemId?: string; text: string }
  | { type: 'item'; item: ExternalTimelineItem }
  | { type: 'interaction'; interaction: ExternalInteraction }
  | { type: 'meta'; sessionId?: string; cwd?: string; model?: string }

export interface OutputParseState {
  textSeen: boolean
  errorSeen?: boolean
  errorMessage?: string
  sessionId?: string
  cwd?: string
  model?: string
  /** Claude stream_event 当前消息标识，避免不同消息同一 content block 下标串行合并 */
  streamMessageId?: string
  streamMessageSeq?: number
}

export interface CliProbeResult {
  interactions: boolean
  modelsList: boolean
  setModel: boolean
  setPermissionMode: boolean
  resume: boolean
}

export interface ExternalAdapter {
  id: string
  label: string
  staticCapabilities: ExternalCapabilities
  /** CLI 直接切换能力探测参数（需要 CLI 返回 JSON 能力表；不支持时探测失败，界面禁用对应控件） */
  probeArgs(): string[]
  parseProbe(stdout: string): CliProbeResult | undefined
  permissions(): ExternalPermissionMapping[]
  modelsArgs(): string[]
  parseModels(stdout: string): ExternalModelOption[]
  controlArgs(kind: 'model' | 'permission', value: string): string[]
  buildRunArgs(input: { prompt: string; sessionId?: string; cwd?: string }): string[]
  readSummary(filePath: string, fileId: string, mtimeMs: number, birthtimeMs: number): Promise<ParsedSummary>
  parseDetail(filePath: string): Promise<ParsedDetail>
  parseOutputLine(line: string, state: OutputParseState): AdapterOutputEvent[]
  formatInteractionResponse(response: ExternalInteractionResponse): string
}

