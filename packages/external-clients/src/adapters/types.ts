// 外部客户端适配器接口：会话历史解析 + 平台原生权限映射 + 协议宿主创建
import type { ExternalPermissionMapping, ExternalTimelineItem, ExternalUsage } from '@lingshell/shared'
import type { CliProbeResult, HostOptions, LiveHost } from '../protocol/types.js'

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

export interface ExternalAdapter {
  id: string
  label: string
  permissions(): ExternalPermissionMapping[]
  createHost(opts: HostOptions): LiveHost
  probe(opts: HostOptions): Promise<CliProbeResult>
  readSummary(filePath: string, fileId: string, mtimeMs: number, birthtimeMs: number): Promise<ParsedSummary>
  parseDetail(filePath: string): Promise<ParsedDetail>
}
