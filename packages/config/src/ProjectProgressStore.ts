// i18n-ignore-file 生成给模型读的进展 Markdown / 索引内容（内部资料，非界面文案）
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ProjectProgress } from '@lingshell/shared'

// 项目进展（类似 Claude 的记忆文件管理）：<配置目录>/projects/<id>/progress/
//   INDEX.md        —— 唯一注入对话上下文的短索引（一行一次回合摘要，带分支和详情文件名）
//   <会话id>.md      —— 每个会话一份详情（完整摘要、分支、工作目录、用户问题）
//   BY_BRANCH.md    —— 按分支查的索引（分支 → 会话详情文件）
//   entries.json    —— 源数据（上限 300 条，旧的淘汰）
// 扁平放在一个目录里（不再分 sessions/ branches/ 子目录）：模型一眼能列全、索引里直接给文件名。
// 只属于该项目：别的项目 / 未归类会话既不读也不写。不进 dsh-sessions（那儿只允许 dsh 自己写）。

const MAX_ENTRIES = 300
const INDEX_MAX_CHARS = 1400
const INDEX_SUMMARY_MAX = 60
const INDEX_TITLE_MAX = 22
const INDEX_BRANCH_MAX = 20
const DETAIL_PROMPT_MAX = 500
const SUMMARY_DETAIL_MAX = 2000
const safe = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, '_') || '_'
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const fmtAt = (iso: string) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
const fmtShort = (iso: string) => fmtAt(iso).slice(5)

interface StoredEntry {
  at: string
  sessionId: string
  sessionTitle?: string
  branch?: string
  workDir?: string
  prompt?: string
  summary: string
}

export interface ProgressInput {
  at?: string
  sessionId: string
  sessionTitle?: string
  branch?: string
  workDir?: string
  prompt?: string
  summary: string
}

export class ProjectProgressStore {
  private baseDir: string
  constructor(configDir: string) { this.baseDir = join(configDir, 'projects') }

  dirOf(projectId: string): string { return join(this.baseDir, safe(projectId), 'progress') }
  private entriesFile(projectId: string): string { return join(this.dirOf(projectId), 'entries.json') }

  private readEntries(projectId: string): StoredEntry[] {
    try {
      const raw = JSON.parse(readFileSync(this.entriesFile(projectId), 'utf8')) as unknown
      return Array.isArray(raw) ? raw.filter((e): e is StoredEntry => !!e && typeof (e as StoredEntry).at === 'string' && typeof (e as StoredEntry).sessionId === 'string' && typeof (e as StoredEntry).summary === 'string') : []
    } catch { return [] }
  }

  /** 追加一次回合摘要并重建 INDEX.md / 会话详情 / BY_BRANCH.md */
  append(projectId: string, input: ProgressInput): ProjectProgress | undefined {
    const summary = String(input.summary ?? '').trim().slice(0, SUMMARY_DETAIL_MAX)
    if (!projectId || !input.sessionId || !summary) return undefined
    const entry: StoredEntry = {
      at: input.at ?? new Date().toISOString(),
      sessionId: String(input.sessionId),
      ...(input.sessionTitle ? { sessionTitle: input.sessionTitle } : {}),
      ...(input.branch ? { branch: input.branch } : {}),
      ...(input.workDir ? { workDir: input.workDir } : {}),
      ...(input.prompt ? { prompt: input.prompt.trim().slice(0, DETAIL_PROMPT_MAX) } : {}),
      summary,
    }
    const all = [...this.readEntries(projectId), entry].slice(-MAX_ENTRIES)
    const dir = this.dirOf(projectId)
    mkdirSync(dir, { recursive: true })
    writeFileSync(this.entriesFile(projectId), JSON.stringify(all), 'utf8')
    this.rebuild(projectId, all)
    return this.toView(entry)
  }

  /** 最近 n 条摘要（新的在前），供项目概览展示 */
  recent(projectId: string, n = 20): ProjectProgress[] {
    return this.readEntries(projectId).slice(-Math.max(1, n)).reverse().map((e) => this.toView(e))
  }

  /** 注入系统提示的一段：只放 INDEX.md 内容 + 详情目录提示，不把全部摘要塞进上下文 */
  promptText(projectId: string): string {
    const file = join(this.dirOf(projectId), 'INDEX.md')
    if (!existsSync(file)) return ''
    const index = readFileSync(file, 'utf8').trim()
    if (!index) return ''
    const dir = this.dirOf(projectId)
    return [
      '## 项目进展（索引；详情按需读取）',
      `进展目录：${dir}`,
      '下面只给了短索引 INDEX.md（摘要已截短）；完整内容在 progress 目录下的 <会话id>.md（索引里有文件名），按分支查找可读 BY_BRANCH.md。需要细节时用 read_file 读对应文件，不要把全部详情塞进上下文。',
      '',
      index,
    ].join('\n')
  }

  clear(projectId: string): void {
    rmSync(this.dirOf(projectId), { recursive: true, force: true })
  }

  private toView(e: StoredEntry): ProjectProgress {
    return {
      at: e.at,
      sessionId: e.sessionId,
      ...(e.sessionTitle ? { sessionTitle: e.sessionTitle } : {}),
      ...(e.branch ? { branch: e.branch } : {}),
      ...(e.workDir ? { workDir: e.workDir } : {}),
      ...(e.prompt ? { prompt: e.prompt } : {}),
      summary: e.summary,
      file: `${safe(e.sessionId)}.md`,
    }
  }

  private rebuild(projectId: string, entries: StoredEntry[]): void {
    const dir = this.dirOf(projectId)
    mkdirSync(dir, { recursive: true })
    // 兼容旧版两层结构：清掉 sessions/ branches/ 子目录
    for (const sub of ['sessions', 'branches']) rmSync(join(dir, sub), { recursive: true, force: true })
    const bySession = new Map<string, StoredEntry[]>()
    const byBranch = new Map<string, StoredEntry[]>()
    for (const e of entries) {
      const list = bySession.get(e.sessionId)
      if (list) list.push(e); else bySession.set(e.sessionId, [e])
      const br = e.branch || 'no-branch'
      const bl = byBranch.get(br)
      if (bl) bl.push(e); else byBranch.set(br, [e])
    }
    // 清理已不在 entries 里的旧会话文件（保留 INDEX.md / BY_BRANCH.md / entries.json）
    const keepFiles = new Set(['INDEX.md', 'BY_BRANCH.md', 'entries.json', ...[...bySession.keys()].map((id) => `${safe(id)}.md`)])
    try {
      for (const f of readdirSync(dir)) if (!keepFiles.has(f) && !f.startsWith('.')) rmSync(join(dir, f), { recursive: true, force: true })
    } catch { /* 清理失败不影响写入 */ }

    // 会话详情文件（扁平，文件名 = 会话 id）
    for (const [sid, list] of bySession) {
      const latest = list[list.length - 1]
      const title = latest.sessionTitle || sid
      const lines: string[] = [
        `# 会话进展：${title}`,
        '',
        `- 会话 id：${sid}`,
        ...(latest.workDir ? [`- 工作目录：${latest.workDir}`] : []),
        ...(latest.branch ? [`- 最近分支：${latest.branch}`] : []),
        '',
      ]
      for (const e of [...list].reverse()) {
        lines.push(`## ${fmtAt(e.at)}${e.branch ? ` · 分支 ${e.branch}` : ''}`)
        if (e.prompt) lines.push(`- 问题：${e.prompt}`)
        lines.push('', e.summary, '')
      }
      writeFileSync(join(dir, `${safe(sid)}.md`), lines.join('\n'), 'utf8')
    }

    // 按分支索引（单文件，模型按需读）
    const branchLines: string[] = ['# 项目进展 · 按分支索引', '']
    for (const [br, list] of [...byBranch.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      branchLines.push(`## ${br === 'no-branch' ? '（无分支）' : br}`)
      for (const e of [...list].reverse()) {
        const title = clip(e.sessionTitle || e.sessionId, INDEX_TITLE_MAX)
        const sum = clip(oneLine(e.summary), 40)
        branchLines.push(`- ${fmtShort(e.at)} · 会话「${title}」 · ${sum} → ${safe(e.sessionId)}.md`)
      }
      branchLines.push('')
    }
    writeFileSync(join(dir, 'BY_BRANCH.md'), branchLines.join('\n'), 'utf8')

    // 主索引（唯一进入上下文，限制长度，摘要截短、不放问题和目录等细节）
    let out = '# 项目进展索引（每行 = 一次会话回合；完整内容见对应 .md 文件）\n'
    let kept = 0
    const newestFirst = [...entries].reverse()
    for (const e of newestFirst) {
      const title = clip(e.sessionTitle || e.sessionId, INDEX_TITLE_MAX)
      const br = e.branch ? ` · ${clip(e.branch, INDEX_BRANCH_MAX)}` : ''
      const sum = clip(oneLine(e.summary), INDEX_SUMMARY_MAX)
      const line = `- ${fmtShort(e.at)} · ${title}${br} · ${sum} → ${safe(e.sessionId)}.md\n`
      if (out.length + line.length > INDEX_MAX_CHARS) break
      out += line
      kept++
    }
    if (kept < newestFirst.length) out += `- …另有 ${newestFirst.length - kept} 条更早未列出（看 BY_BRANCH.md 或同名会话 .md）\n`
    writeFileSync(join(dir, 'INDEX.md'), out.trimEnd() + '\n', 'utf8')
  }
}
