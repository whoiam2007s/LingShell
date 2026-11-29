/* eslint-disable @typescript-eslint/no-explicit-any */
// 计划进度（propose_plan 批准后，输入框上方的分段进度条）。
//
// 职责：
//  - 维护「当前计划 → 每步 pending / active / done」的状态机；
//  - 落盘到 <数据目录>/sessions/plans/<sessionId>.json（在 dsh 会话存档之外，遵守「存档一级目录只允许 dsh 写」）；
//  - 10 分钟无更新自动结束（不弹提示，由最后的任务总结说明）；
//  - 给系统提示提供 order 999 的摘要段（上下文压缩后模型仍能接着报进度）。
//
// 模型不需要报「开始」：批准即第 1 步 active，之后只报完成 / 失败 / 放弃。
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { tr, type PlanProgress, type PlanProgressStep } from '@lingshell/shared'

/** 多久没更新算「计划已结束」（10 分钟） */
export const PLAN_STALE_MS = 10 * 60_000
/** 系统提示里单条命令的展示上限 */
export const PLAN_COMMAND_MAX = 160

export type PlanAction = 'done' | 'fail' | 'abandon'

export interface PlanSeedStep {
  command: string
  purpose?: string
}

export class PlanProgressStore {
  private cache = new Map<string, PlanProgress>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  constructor(
    private dir: string,
    private emit: (sessionId: string, p: PlanProgress | null) => void,
    private log?: (level: 'warn', msg: string, data?: unknown) => void,
  ) {}

  /** 会话 id 只用安全字符（要拼进文件名，绝不接受路径分隔符） */
  private okSid(sessionId: string): boolean {
    return /^[A-Za-z0-9_-]{1,80}$/.test(sessionId)
  }

  private fileOf(sessionId: string): string {
    return join(this.dir, `${sessionId}.json`)
  }

  /** 批准新计划：重置该会话的进度（旧计划被替换，旧数据归档在文件里） */
  async init(sessionId: string, title: string, steps: PlanSeedStep[]): Promise<PlanProgress> {
    if (!this.okSid(sessionId)) throw new Error(tr('非法的会话 id'))
    if (!steps.length) throw new Error(tr('计划没有步骤'))
    const now = Date.now()
    const p: PlanProgress = {
      planId: `${sessionId}-${now}-${randomUUID().slice(0, 6)}`,
      sessionId,
      title,
      steps: steps.map((s, i) => ({
        index: i + 1,
        command: s.command,
        ...(s.purpose ? { purpose: s.purpose } : {}),
        status: i === 0 ? 'active' : 'pending',
      })),
      status: 'active',
      startedAt: now,
      updatedAt: now,
    }
    this.set(p)
    this.arm(sessionId)
    this.emit(sessionId, p)   // 批准即展示：不等落盘完成
    await this.persist(p)
    return p
  }

  /** 当前计划（惰性处理 10 分钟超时）；没有 / 已结束返回 undefined 或 done 态 */
  current(sessionId: string): PlanProgress | undefined {
    const p = this.cache.get(sessionId)
    if (!p) return undefined
    if (p.status === 'active' && Date.now() - p.updatedAt > PLAN_STALE_MS) this.finish(p)
    return p
  }

  /** 报进度：done / fail 必须给步骤号；abandon 立即清除进度条 */
  async update(sessionId: string, action: PlanAction, step?: number, note?: string): Promise<PlanProgress> {
    const p = this.current(sessionId)
    if (!p || p.status !== 'active') throw new Error(tr('当前没有进行中的计划：先让用户批准一个计划再报进度'))
    if (action === 'abandon') {
      p.status = 'done'
      p.updatedAt = Date.now()
      this.cache.delete(sessionId)
      this.disarm(sessionId)
      await this.persist(p)
      this.emit(sessionId, null)
      return p
    }
    const doneCount = p.steps.filter((s) => s.status === 'done').length
    const n = Number(step)
    if (!Number.isInteger(n) || n <= doneCount) throw new Error(tr('步骤序号必须大于已完成的最大步（当前已完成 {n} 步）', { n: doneCount }))
    if (n > p.steps.length) throw new Error(tr('步骤序号超出范围（共 {n} 步）', { n: p.steps.length }))
    for (const s of p.steps) if (s.index <= n) s.status = 'done'
    if (action === 'fail') {
      const at = p.steps[n - 1]
      at.failed = true
      if (note?.trim()) at.note = note.trim()
      p.status = 'done'
    } else if (n === p.steps.length) {
      p.status = 'done'
    } else {
      p.steps[n].status = 'active'
    }
    p.updatedAt = Date.now()
    if (p.status === 'done') this.disarm(sessionId)
    else this.arm(sessionId)
    await this.persist(p)
    this.emit(sessionId, p)
    return p
  }

  /** 打开会话时读回：active 步降级为 pending（重启前可能没来得及报进度） */
  async load(sessionId: string): Promise<PlanProgress | undefined> {
    if (!this.dir || !this.okSid(sessionId)) return undefined
    try {
      const p = JSON.parse(await readFile(this.fileOf(sessionId), 'utf8')) as PlanProgress
      if (!p || p.sessionId !== sessionId || !Array.isArray(p.steps)) return undefined
      if (p.status === 'active' && Date.now() - p.updatedAt > PLAN_STALE_MS) p.status = 'done'
      if (p.status === 'active') {
        const active = p.steps.find((s) => s.status === 'active')
        if (active) {
          active.status = 'pending'
          if (!active.note) active.note = tr('进度可能未同步')
        }
        this.set(p)
        this.arm(sessionId)
      } else {
        this.cache.delete(sessionId)
      }
      return p
    } catch { return undefined }
  }

  /** 会话关闭 / 新建计划：清掉内存态（文件保留，供再次打开时读回） */
  clear(sessionId: string): void {
    this.disarm(sessionId)
    this.cache.delete(sessionId)
  }

  /** 系统提示段（order 999）：没有进行中的计划返回空串 */
  textFor(sessionId: string): string {
    const p = this.current(sessionId)
    if (!p || p.status !== 'active') return ''
    const marks = p.steps.map((s: PlanProgressStep) => {
      const mark = s.status === 'done' ? '✓' : s.status === 'active' ? '▸' : ' '
      const cmd = s.command.length > PLAN_COMMAND_MAX ? `${s.command.slice(0, PLAN_COMMAND_MAX)}…` : s.command
      return `- [${mark}] ${s.index}. ${cmd}${s.failed ? `（${tr('失败')}：${s.note ?? ''}）` : ''}`   // i18n-ignore 发给模型的计划摘要
    })
    return `## ${tr('当前计划：{title}', { title: p.title })}\n${marks.join('\n')}\n${tr('每完成一步调 update_plan_progress（done / fail / abandon）。')}`   // i18n-ignore 系统提示段
  }

  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
  }

  private set(p: PlanProgress): void { this.cache.set(p.sessionId, p) }

  private finish(p: PlanProgress): void {
    p.status = 'done'
    p.updatedAt = Date.now()
    this.disarm(p.sessionId)
    this.emit(p.sessionId, p)
    void this.persist(p)
  }

  /** 10 分钟没有变更 → 自动结束（定时器 unref，不阻止应用退出） */
  private arm(sessionId: string): void {
    this.disarm(sessionId)
    const t = setTimeout(() => {
      const p = this.cache.get(sessionId)
      if (p?.status === 'active') this.finish(p)
    }, PLAN_STALE_MS + 1000)
    t.unref?.()
    this.timers.set(sessionId, t)
  }

  private disarm(sessionId: string): void {
    const t = this.timers.get(sessionId)
    if (t) { clearTimeout(t); this.timers.delete(sessionId) }
  }

  private async persist(p: PlanProgress): Promise<void> {
    if (!this.dir) return
    try {
      await mkdir(this.dir, { recursive: true })
      await writeFile(this.fileOf(p.sessionId), JSON.stringify(p, null, 2), 'utf8')
    } catch (e) {
      this.log?.('warn', 'plan progress persist failed', { sessionId: p.sessionId, err: String(e).slice(0, 200) })
    }
  }
}

/** update_plan_progress 工具：模型每完成一步调一次 */
export function planProgressToolDef(deps: {
  sessionIdOf?(agentId: string): string
  update(sessionId: string, action: PlanAction, step?: number, note?: string): Promise<PlanProgress>
}) {
  return {
    name: 'update_plan_progress',
    description: '上报当前计划的执行进度。每完成一步立刻调一次（action=done, step=N）；'   // i18n-ignore 模型提示词 / 工具说明
      + '某步失败用 action=fail 并写 note；计划被取消 / 中止 / 被新需求取代用 action=abandon 并写 note。'   // i18n-ignore 模型提示词 / 工具说明
      + '不允许一次性把所有步都标 done。没有进行中的计划时调用会报错。',   // i18n-ignore 模型提示词 / 工具说明
    parameters: {
      action: { type: 'string' as const, required: true as const, description: "done / fail / abandon" },   // i18n-ignore 模型提示词
      step: { type: 'integer' as const, description: '步骤号（1 起；done / fail 必填）' },   // i18n-ignore 模型提示词
      note: { type: 'string' as const, description: 'fail：失败原因；abandon：放弃原因（必填）' },   // i18n-ignore 模型提示词
    },
    output: { schema: { type: 'string' as const }, render: (_a: unknown, v: string) => [{ type: 'text' as const, text: v }] },
    async execute(args: any, exec: any) {
      const sessionId = deps.sessionIdOf?.(String(exec?.agent?.id ?? '')) ?? String(exec?.agent?.id ?? '')
      const action = args?.action
      if (action !== 'done' && action !== 'fail' && action !== 'abandon') throw new Error(tr('action 只能是 done / fail / abandon'))
      const note = typeof args?.note === 'string' ? args.note.trim() : ''
      if ((action === 'fail' || action === 'abandon') && !note) throw new Error(tr('fail / abandon 必须写 note（原因）'))
      const step = action === 'abandon' ? undefined : Number(args?.step)
      if (action !== 'abandon' && (!Number.isInteger(step) || step! < 1)) throw new Error(tr('done / fail 必须给步骤号（1 起）'))
      const p = await deps.update(sessionId, action, step, note || undefined)
      return JSON.stringify({
        ok: true, status: p.status, title: p.title,
        steps: p.steps.map((s) => ({ index: s.index, status: s.status, ...(s.failed ? { failed: true } : {}) })),
      })
    },
  }
}
