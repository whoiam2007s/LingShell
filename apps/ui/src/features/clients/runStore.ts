// 外部 CLI 运行事件的前端聚合：所有面板共享一份（切页签 / 隐藏面板不丢运行状态）。
import { useSyncExternalStore } from 'react'
import type {
  ExternalInteraction,
  ExternalPlatformId,
  ExternalRunEvent,
  ExternalRunStatus,
  ExternalTimelineItem,
} from '@lingshell/shared'
import { client } from '../../client/index.js'
import type { SelectedSkill } from '../chat/index.js'
import type { RunState } from '../../lib/sessionStates.js'

export interface LiveInteraction extends ExternalInteraction {
  resolved?: boolean
  resolvedDecision?: string
  expired?: boolean
}

export interface ExternalRunView {
  runId: string
  platform?: ExternalPlatformId
  targetKey?: string
  sessionId?: string
  draftId?: string
  cwd?: string
  status: ExternalRunStatus
  message?: string
  error?: string
  userText?: string
  userSkills?: SelectedSkill[]
  attachmentCount?: number
  items: ExternalTimelineItem[]
  interactions: LiveInteraction[]
  startedAt: number
  endedAt?: number
}

type RunMap = Record<string, ExternalRunView>

const TERMINAL: ExternalRunStatus[] = ['completed', 'failed', 'cancelled']

let runs: RunMap = {}
let initialized = false
const listeners = new Set<() => void>()

function emitChange(): void {
  for (const fn of listeners) fn()
}

function trim(next: RunMap): RunMap {
  const ids = Object.keys(next)
  if (ids.length <= 80) return next
  const sorted = ids.map((id) => next[id]).sort((a, b) => b.startedAt - a.startedAt)
  const keep = new Set<string>()
  for (const r of sorted) {
    if (keep.size < 60 || !TERMINAL.includes(r.status)) keep.add(r.runId)
  }
  const out: RunMap = {}
  for (const id of keep) out[id] = next[id]
  return out
}

function upsertItem(run: ExternalRunView, item: ExternalTimelineItem): ExternalTimelineItem[] {
  const i = run.items.findIndex((x) => x.id === item.id)
  if (i < 0) return [...run.items, item]
  const next = run.items.slice()
  next[i] = item
  return next
}

/** 纯函数：把一条运行事件折叠进单个运行视图（便于测试） */
export function applyRunEventToView(prev: ExternalRunView | undefined, ev: ExternalRunEvent): ExternalRunView {
  const base: ExternalRunView = prev ?? {
    runId: ev.type === 'started' ? ev.runId : ev.runId,
    status: 'starting',
    items: [],
    interactions: [],
    startedAt: ev.at,
  }
  if (ev.type === 'started') {
    const targetKey = ev.sessionId ? `s:${ev.sessionId}` : ev.draftId ? `d:${ev.draftId}` : (ev.cwd ? `c:${ev.cwd}` : undefined)
    return {
      ...base,
      platform: ev.platform,
      sessionId: ev.sessionId ?? base.sessionId,
      draftId: ev.draftId ?? base.draftId,
      cwd: ev.cwd ?? base.cwd,
      targetKey: base.targetKey ?? targetKey,
      status: base.status === 'starting' ? 'running' : base.status,
      startedAt: Math.min(base.startedAt, ev.at),
    }
  }
  if (ev.type === 'status') {
    return { ...base, status: ev.status, ...(ev.message ? { message: ev.message } : {}) }
  }
  if (ev.type === 'delta') {
    const prevItem = base.items.find((x) => x.id === ev.itemId)
    const parentId = ev.parentId ?? prevItem?.parentId
    const item: ExternalTimelineItem = {
      id: ev.itemId,
      kind: ev.kind,
      text: `${prevItem?.text ?? ''}${ev.text}`,
      ...(parentId ? { parentId } : {}),
    }
    return { ...base, items: upsertItem(base, item) }
  }
  if (ev.type === 'item') {
    return { ...base, items: upsertItem(base, ev.item) }
  }
  if (ev.type === 'interaction') {
    const exists = base.interactions.some((x) => x.id === ev.interaction.id)
    const interactions = exists
      ? base.interactions.map((x) => (x.id === ev.interaction.id
        ? {
            ...ev.interaction,
            ...(x.resolved ? { resolved: true } : {}),
            ...(x.resolvedDecision ? { resolvedDecision: x.resolvedDecision } : {}),
            ...(x.expired ? { expired: true } : {}),
          }
        : x))
      : [...base.interactions, { ...ev.interaction }]
    return { ...base, interactions }
  }
  if (ev.type === 'interactionResolved') {
    return {
      ...base,
      interactions: base.interactions.map((x) => (x.id === ev.interactionId
        ? { ...x, resolved: true, ...(ev.decision ? { resolvedDecision: ev.decision } : {}) }
        : x)),
    }
  }
  if (ev.type === 'completed') {
    const sessionId = ev.sessionId ?? base.sessionId
    const targetKey = base.targetKey ?? (sessionId ? `s:${sessionId}` : undefined)
    return { ...base, status: 'completed', sessionId, targetKey, endedAt: ev.at, ...(ev.message ? { message: ev.message } : {}) }
  }
  if (ev.type === 'failed') {
    return {
      ...base,
      status: 'failed',
      error: ev.error,
      endedAt: ev.at,
      interactions: base.interactions.map((x) => (!x.resolved ? { ...x, resolved: true, expired: true } : x)),
    }
  }
  if (ev.type === 'cancelled') {
    return {
      ...base,
      status: 'cancelled',
      endedAt: ev.at,
      // 停止 / 取消默认拒绝待处理交互
      interactions: base.interactions.map((x) => (!x.resolved ? { ...x, resolved: true, resolvedDecision: 'deny' } : x)),
    }
  }
  return base
}

export function applyExternalRunEvent(ev: ExternalRunEvent): void {
  const prev = runs[ev.runId]
  const next = applyRunEventToView(prev, ev)
  runs = trim({ ...runs, [ev.runId]: next })
  emitChange()
}

export function mergeExternalRunMeta(runId: string, meta: {
  platform: ExternalPlatformId
  targetKey?: string
  sessionId?: string
  draftId?: string
  cwd?: string
  userText?: string
  userSkills?: SelectedSkill[]
  attachmentCount?: number
}): void {
  const prev = runs[runId]
  const base: ExternalRunView = prev ?? {
    runId,
    platform: meta.platform,
    status: 'starting',
    items: [],
    interactions: [],
    startedAt: Date.now(),
  }
  runs = trim({
    ...runs,
    [runId]: {
      ...base,
      platform: base.platform ?? meta.platform,
      targetKey: base.targetKey ?? meta.targetKey,
      sessionId: base.sessionId ?? meta.sessionId,
      draftId: base.draftId ?? meta.draftId,
      cwd: base.cwd ?? meta.cwd,
      userText: meta.userText ?? base.userText,
      userSkills: meta.userSkills ?? base.userSkills,
      attachmentCount: meta.attachmentCount ?? base.attachmentCount,
    },
  })
  emitChange()
}

function init(): void {
  if (initialized) return
  initialized = true
  client.on((ev) => {
    if (ev.type === 'external:runEvent') applyExternalRunEvent(ev.event)
  })
}

function subscribe(fn: () => void): () => void {
  init()
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

function getSnapshot(): RunMap {
  return runs
}

export function useExternalRuns(platform?: ExternalPlatformId): ExternalRunView[] {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const list = Object.values(snap).filter((r) => !platform || r.platform === platform)
  return list.sort((a, b) => b.startedAt - a.startedAt)
}

function runStateOfStatus(status: ExternalRunStatus): RunState | undefined {
  if (status === 'starting' || status === 'running') return 'running'
  if (status === 'waiting_interaction') return 'awaiting'
  if (status === 'failed') return 'failed'
  return undefined
}

/** 每个会话取最新一次运行，按原生会话状态口径给左下角列表画状态点 */
export function useExternalRunStates(platform?: ExternalPlatformId): (sessionId: string) => RunState | undefined {
  const runs = useExternalRuns(platform)
  const latest = new Map<string, ExternalRunView>()
  for (const run of runs) {
    const sid = run.sessionId ?? (run.targetKey?.startsWith('s:') ? run.targetKey.slice(2) : undefined)
    if (sid && !latest.has(sid)) latest.set(sid, run)
  }
  return (sessionId) => {
    const run = latest.get(sessionId)
    return run ? runStateOfStatus(run.status) : undefined
  }
}
