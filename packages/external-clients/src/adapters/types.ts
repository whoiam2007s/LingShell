// 外部客户端适配器接口：会话历史解析 + 平台原生权限模式 + 协议宿主创建
import type {
  ExternalPermissionMode,
  ExternalSessionSummary,
  ExternalTimelineItem,
  ExternalUsage,
} from '@lingshell/shared'
import type { CliProbeResult, HostOptions, LiveHost } from '../protocol/types.js'

export interface ParsedSummary {
  id: string
  title: string
  cwd?: string
  createdAt?: number
  updatedAt?: number
  model?: string
  preview?: string
  /** 客户端自动派生的子代理 / 内部线程：索引层默认隐藏，避免混进顶层会话列表 */
  isSubagent?: boolean
  parentId?: string
  agentPath?: string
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

export interface ExternalSessionFileInfo {
  path: string
  size: number
  mtimeMs: number
  summary: ExternalSessionSummary
}

export interface ExternalAdapter {
  id: string
  label: string
  permissions(): ExternalPermissionMode[]
  createHost(opts: HostOptions): LiveHost
  probe(opts: HostOptions): Promise<CliProbeResult>
  readSummary(filePath: string, fileId: string, mtimeMs: number, birthtimeMs: number): Promise<ParsedSummary>
  /** allFiles 是当前数据目录里已扫描到的全部会话文件（跨线程 fork 追溯 history_base 用） */
  parseDetail(filePath: string, allFiles?: ExternalSessionFileInfo[]): Promise<ParsedDetail>
  /**
   * 同一个逻辑会话分散在多个物理文件时（如 Codex 分页 / 回退续写的 rollout），
   * 合并成列表中的一条摘要。files 按 updatedAt 升序传入，最后一项是当前主文件。
   */
  mergeGroupSummary?(files: ExternalSessionFileInfo[]): ExternalSessionSummary
  /** 按逻辑会话解析完整历史；不实现时只解析主文件 */
  parseGroupDetail?(files: ExternalSessionFileInfo[], allFiles?: ExternalSessionFileInfo[]): Promise<ParsedDetail>
}
