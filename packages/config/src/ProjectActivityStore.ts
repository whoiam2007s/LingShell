import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ProjectActivity } from '@lingshell/shared'

// 项目活动流：<配置目录>/projects/<id>/activity.jsonl（一行一条）。
// 不放 dsh-sessions 下：那儿的根目录只允许 dsh 自己写，一级目录里出现 *.jsonl 会让全部会话打不开。
const MAX_BYTES = 2 * 1024 * 1024
const MAX_ENTRIES = 500

/** 项目 id 来自本应用生成（prj_xxx），这里再兜一层，避免任何路径字符穿透目录 */
const dirName = (projectId: string) => projectId.replace(/[^A-Za-z0-9_-]/g, '_')

export class ProjectActivityStore {
  private baseDir: string
  constructor(configDir: string) { this.baseDir = join(configDir, 'projects') }

  /** 追加一条。写失败交给调用方记日志（不阻塞对话）；文件超限时先滚成最近 MAX_ENTRIES 条 */
  append(projectId: string, entry: ProjectActivity): void {
    if (!projectId || !entry) return
    const file = this.fileOf(projectId)
    mkdirSync(join(this.baseDir, dirName(projectId)), { recursive: true })
    appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8')
    this.trim(file)
  }

  /** 最近 n 条（新的在前）；坏行跳过 */
  recent(projectId: string, n = 20): ProjectActivity[] { return this.tail(this.fileOf(projectId), n) }

  clear(projectId: string): void {
    const file = this.fileOf(projectId)
    if (existsSync(file)) writeFileSync(file, '', 'utf8')
  }

  private fileOf(projectId: string): string { return join(this.baseDir, dirName(projectId), 'activity.jsonl') }

  private tail(file: string, n: number): ProjectActivity[] {
    if (!existsSync(file)) return []
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
    const out: ProjectActivity[] = []
    for (let i = lines.length - 1; i >= 0 && out.length < n; i--) {
      try {
        const e = JSON.parse(lines[i]) as ProjectActivity
        if (e && typeof e.at === 'string' && typeof e.target === 'string') out.push(e)
      } catch { /* 半截行 / 坏行跳过 */ }
    }
    return out
  }

  /** 超过 MAX_BYTES 才重写（不是每次都读整个文件） */
  private trim(file: string): void {
    const size = ((): number => { try { return statSync(file).size } catch { return 0 } })()
    if (size <= MAX_BYTES) return
    const keep = this.tail(file, MAX_ENTRIES).reverse()
    writeFileSync(file, keep.map((e) => `${JSON.stringify(e)}\n`).join(''), 'utf8')
  }
}
