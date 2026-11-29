// 会话运行状态（会话列表 / 会话下拉的状态点用）：纯前端维护，来源是主进程推来的事件。
//   running  = 有一轮正在跑（自动重试中也是）
//   awaiting = 正在等用户处理授权 / 计划 / 提问卡片
//   failed   = 该会话**最后一次返回**是失败的
// 口径（与用户定稿）：状态点只反映这一刻的执行状态，不是"历史出过错"——自动重试后正常了就不算失败；
// 用户主动停止也不算失败；正常结束不显示点。
// 只存在内存里：重启后没有在跑的会话，就不显示状态点（不落盘、不按"看过"清）。
//
// 轮次过滤（修 0.1.20 验收问题 6）：切回旧会话时主进程会重放历史，重放**不发 turnStarted**、
// 但历史里失败的轮会发 turnFailed。以前只看事件类型，重放一到就点亮红点且永不消除；
// 现在按 turnId 记账——没见过 turnStarted 的终态一律忽略，迟到的旧轮终态也忽略。
import { useEffect, useState } from 'react'

export type RunState = 'running' | 'awaiting' | 'failed'

interface Entry {
  state: RunState
  /** 这一轮是哪个 turn（turnStarted 记下，终态按它匹配） */
  turnId?: string
}

const states = new Map<string, Entry>()
const subs = new Set<() => void>()
const notify = () => { for (const f of subs) f() }

/** 喂一条主进程事件；不是会话相关的就忽略 */
export function noteSessionEvent(ev: { type?: string; sessionId?: string; turnId?: string; [k: string]: unknown }): void {
  const sid = ev.sessionId
  if (!sid || !ev.type) return
  const turnId = typeof ev.turnId === 'string' ? ev.turnId : undefined

  const set = (s: RunState | undefined, tid?: string) => {
    const prev = states.get(sid)
    if (s === undefined) {
      if (!prev) return
      states.delete(sid)
      notify()
      return
    }
    if (prev?.state === s && prev.turnId === tid) return
    states.set(sid, { state: s, ...(tid ? { turnId: tid } : {}) })
    notify()
  }

  switch (ev.type) {
    case 'agent:turnStarted':
      set('running', turnId)
      break
    // 等用户动手的三种卡片：保留当前轮的 turnId
    case 'auth:request':
    case 'plan:request':
    case 'ask:request':
      set('awaiting', states.get(sid)?.turnId)
      break
    case 'agent:turnCompleted':
    case 'agent:turnFailed': {
      const cur = states.get(sid)
      // 重放历史：没见过 turnStarted 的终态一律忽略（重放不发 turnStarted）
      if (!cur) return
      // 迟到的旧轮终态：turnId 对不上就忽略
      if (turnId && cur.turnId && turnId !== cur.turnId) return
      // 用户点「停止」发的是 turnFailed + stopped：不算失败，直接收起
      if (ev.type === 'agent:turnFailed' && ev.stopped === true) { set(undefined); return }
      set(ev.type === 'agent:turnFailed' ? 'failed' : undefined)
      break
    }
    // 格式错误后引擎会自动补一轮 / 网络、服务端、限流的自动重试：状态回到「进行中」，不要亮红点
    // 只更新已经见过的轮（重放不触发；没有 started 的 retrying 也忽略）
    case 'agent:turnRetrying':
    case 'agent:requestRetrying': {
      const cur = states.get(sid)
      if (!cur) return
      set('running', cur.turnId ?? turnId)
      break
    }
  }
}

/** 某个会话当前的状态（没有 = 正常/空闲） */
export const runStateOf = (sessionId: string): RunState | undefined => states.get(sessionId)?.state

/** 订阅状态变化，返回最新快照（会话列表 / 会话下拉用） */
export function useRunStates(): (sessionId: string) => RunState | undefined {
  const [, bump] = useState(0)
  useEffect(() => {
    const f = () => bump((n) => n + 1)
    subs.add(f)
    return () => { subs.delete(f) }
  }, [])
  return runStateOf
}
