import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlanProgressStore, PLAN_STALE_MS, planProgressToolDef, type PlanAction } from './planProgress.js'

let dir: string
let emitted: unknown[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lingshell-plan-'))
  emitted = []
})
afterEach(async () => {
  vi.useRealTimers()
  await rm(dir, { recursive: true, force: true })
})

const mk = () => new PlanProgressStore(dir, (_sid, p) => emitted.push(p))

describe('PlanProgressStore', () => {
  it('批准后第 1 步 active，done 逐段推进到最后一步结束', async () => {
    const s = mk()
    const p = await s.init('sess_1', '修复登录', [{ command: 'a' }, { command: 'b' }, { command: 'c' }])
    expect(p.steps.map((x) => x.status)).toEqual(['active', 'pending', 'pending'])
    // 批准即推给界面（不等落盘）：进度条要马上出现，第 1 步 active
    expect(emitted.at(-1)).toMatchObject({ sessionId: 'sess_1', status: 'active', steps: [{ status: 'active' }, { status: 'pending' }, { status: 'pending' }] })
    const p2 = await s.update('sess_1', 'done', 1)
    expect(p2.steps.map((x) => x.status)).toEqual(['done', 'active', 'pending'])
    await s.update('sess_1', 'done', 2)
    const p4 = await s.update('sess_1', 'done', 3)
    expect(p4.status).toBe('done')
    expect(p4.steps.every((x) => x.status === 'done')).toBe(true)
  })

  it('乱序 / 越界 / 没有计划都报错', async () => {
    const s = mk()
    await expect(s.update('none', 'done', 1)).rejects.toThrow()
    await s.init('s', 't', [{ command: 'a' }, { command: 'b' }])
    await s.update('s', 'done', 1)
    await expect(s.update('s', 'done', 1)).rejects.toThrow()   // 序号必须递增
    await expect(s.update('s', 'done', 9)).rejects.toThrow()
  })

  it('fail 标记该步并结束计划', async () => {
    const s = mk()
    await s.init('s', 't', [{ command: 'a' }, { command: 'b' }])
    const p = await s.update('s', 'fail', 1, '命令不存在')
    expect(p.status).toBe('done')
    expect(p.steps[0].failed).toBe(true)
    expect(p.steps[0].note).toBe('命令不存在')
  })

  it('abandon 立即清除（推 null 给界面）', async () => {
    const s = mk()
    await s.init('s', 't', [{ command: 'a' }])
    await s.update('s', 'abandon', undefined, '需求变了')
    expect(s.current('s')).toBeUndefined()
    expect(emitted.at(-1)).toBeNull()
  })

  it('落盘后能读回：重启前 active 的步降为 pending 并标注', async () => {
    const s = mk()
    await s.init('s', 't', [{ command: 'a' }, { command: 'b' }])
    const raw = JSON.parse(await readFile(join(dir, 's.json'), 'utf8')) as { title: string; steps: { status: string }[] }
    expect(raw.title).toBe('t')
    const back = await mk().load('s')
    expect(back?.steps[0].status).toBe('pending')
    expect(back?.steps[0].note).toContain('未同步')
  })

  it('10 分钟无更新自动结束', async () => {
    vi.useFakeTimers()
    const s = mk()
    await s.init('s', 't', [{ command: 'a' }])
    vi.advanceTimersByTime(PLAN_STALE_MS + 2000)
    expect(s.current('s')?.status).toBe('done')
  })

  it('系统提示只在进行中注入，结束后消失', async () => {
    const s = mk()
    expect(s.textFor('s')).toBe('')
    await s.init('s', '修复登录', [{ command: 'pnpm test' }])
    const text = s.textFor('s')
    expect(text).toContain('当前计划：修复登录')
    expect(text).toContain('update_plan_progress')
    await s.update('s', 'done', 1)
    expect(s.textFor('s')).toBe('')
  })

  it('会话 id 含路径字符时拒绝落盘', async () => {
    await expect(mk().init('../evil', 't', [{ command: 'a' }])).rejects.toThrow()
  })
})

describe('update_plan_progress 工具', () => {
  const tool = (s: PlanProgressStore) => planProgressToolDef({
    sessionIdOf: (id) => id,
    update: (sid: string, action: PlanAction, step?: number, note?: string) => s.update(sid, action, step, note),
  })

  it('done 返回当前进度；fail 必须给原因', async () => {
    const s = mk()
    await s.init('sess_x', 't', [{ command: 'a' }])
    const t = tool(s)
    const ok = JSON.parse(await t.execute({ action: 'done', step: 1 }, { agent: { id: 'sess_x' } }) as string) as { status: string }
    expect(ok.status).toBe('done')
    await expect(t.execute({ action: 'fail', step: 2 }, { agent: { id: 'sess_x' } })).rejects.toThrow()
  })
})
