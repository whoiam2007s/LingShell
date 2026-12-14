import { join } from 'node:path'
import type { ProjectMeta } from '@lingshell/shared'
import { readJson, writeJson } from './jsonFile.js'

// 项目元数据持久化：<dir>/projects.json。无凭据，明文。原子写。
// 项目只是「把会话归到一起」的管理单元：rootDir 是新建会话时的工作目录默认值，extraDirs 仅登记展示。
export class ProjectStore {
  private filePath: string
  constructor(dir: string) { this.filePath = join(dir, 'projects.json') }

  /** 置顶的在前，其余按最近活跃倒序；缺字段的坏记录跳过（一个坏项目不能让整个列表消失） */
  list(): ProjectMeta[] {
    return this.read()
      .filter((m) => m && typeof m.id === 'string' && m.id && typeof m.rootDir === 'string' && m.rootDir)
      .map((m) => ({ ...m, extraDirs: Array.isArray(m.extraDirs) ? m.extraDirs.filter((d) => typeof d === 'string' && d) : [] }))
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (b.lastActiveAt ?? '').localeCompare(a.lastActiveAt ?? ''))
  }
  get(id: string): ProjectMeta | undefined { return this.list().find((p) => p.id === id) }
  upsert(meta: ProjectMeta): void {
    const all = this.read()
    const i = all.findIndex((m) => m.id === meta.id)
    if (i >= 0) all[i] = meta; else all.push(meta)
    this.write(all)
  }
  remove(id: string): void { this.write(this.read().filter((m) => m.id !== id)) }
  touch(id: string, at: string): void {
    const all = this.read()
    const m = all.find((x) => x.id === id)
    if (m) { m.lastActiveAt = at; this.write(all) }
  }

  private read(): ProjectMeta[] { return readJson<ProjectMeta[]>(this.filePath) ?? [] }
  private write(all: ProjectMeta[]): void { writeJson(this.filePath, all) }
}
