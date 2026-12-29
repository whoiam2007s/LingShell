// 外部客户端会话用量：只取数据，底部展示复用原生 UsageStrip，详情弹窗复用原生用量外壳
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  tr,
  fmtCost,
  type ExternalPlatformId,
  type ExternalSessionUsage,
  type ExternalUsage,
  type ExternalUsageSnapshot,
  type UsageTotals,
} from '@lingshell/shared'
import { client } from '../../client/index.js'
import { UsageStrip } from '../chat/index.js'

function errorText(e: unknown): string {
  return String((e as Error)?.message ?? e)
}

function clampPct(v: number): number {
  return Math.max(0, Math.min(100, v))
}

function mergeSnapshot(prev: ExternalUsageSnapshot | undefined, next: ExternalUsageSnapshot): ExternalUsageSnapshot {
  return {
    ...(prev ?? {}),
    ...next,
    quota: next.quota ?? prev?.quota,
    session: next.session ? { ...(prev?.session ?? {}), ...next.session } : prev?.session,
  }
}

function sessionFromDetail(detailUsage?: ExternalUsage): ExternalSessionUsage | undefined {
  if (!detailUsage) return undefined
  const input = detailUsage.inputTokens ?? 0
  const output = detailUsage.outputTokens ?? 0
  const cacheRead = detailUsage.cacheReadTokens ?? 0
  const cacheWrite = detailUsage.cacheWriteTokens ?? 0
  const total = input + output + cacheRead + cacheWrite
  if (!total && !detailUsage.inputTokens && !detailUsage.outputTokens) return undefined
  return {
    ...(detailUsage.inputTokens !== undefined ? { inputTokens: input } : {}),
    ...(detailUsage.outputTokens !== undefined ? { outputTokens: output } : {}),
    ...(detailUsage.cacheReadTokens !== undefined ? { cacheReadTokens: cacheRead } : {}),
    ...(detailUsage.cacheWriteTokens !== undefined ? { cacheWriteTokens: cacheWrite } : {}),
    totalTokens: total,
  }
}

export interface ExternalUsageState {
  snapshot?: ExternalUsageSnapshot
  session?: ExternalSessionUsage
  loading: boolean
  error: string
  targetKey: string
  reload: (refresh?: boolean) => Promise<void>
}

export function useExternalUsage({
  platform, sessionId, draftId, cwd, detailUsage, enabled = true,
}: {
  platform: ExternalPlatformId
  sessionId?: string
  draftId?: string
  cwd?: string
  detailUsage?: ExternalUsage
  enabled?: boolean
}): ExternalUsageState {
  const [snapshot, setSnapshot] = useState<ExternalUsageSnapshot>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const seqRef = useRef(0)
  const targetKey = `${platform}:${sessionId ? `s:${sessionId}` : `d:${draftId ?? ''}`}`
  const prevTargetRef = useRef({ platform, sessionId: sessionId ?? null, draftId })

  useEffect(() => {
    const prev = prevTargetRef.current
    const nextSid = sessionId ?? null
    const changed = prev.platform !== platform || prev.sessionId !== nextSid || (!nextSid && prev.draftId !== draftId)
    if (!changed) return
    prevTargetRef.current = { platform, sessionId: nextSid, draftId }
    seqRef.current++
    setError('')
    // 同平台保留套餐额度（平台级数据），会话用量清掉
    setSnapshot((cur) => (cur?.quota && prev.platform === platform
      ? { platform, quota: cur.quota, updatedAt: cur.updatedAt }
      : undefined))
  }, [platform, sessionId, draftId])

  const load = useCallback(async (refresh = false) => {
    const seq = ++seqRef.current
    setLoading(true)
    setError('')
    try {
      const snap = await client.external.getUsage({
        platform,
        ...(sessionId ? { sessionId } : {}),
        ...(!sessionId && draftId ? { draftId } : {}),
        ...(cwd ? { cwd } : {}),
        ...(refresh ? { refresh: true } : {}),
      })
      if (seq !== seqRef.current) return
      setSnapshot((cur) => mergeSnapshot(cur, snap))
      if (snap.error) setError(snap.error)
    } catch (e) {
      if (seq !== seqRef.current) return
      setError(errorText(e))
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [platform, sessionId, draftId, cwd])

  useEffect(() => { if (enabled) void load(false) }, [enabled, load])

  useEffect(() => {
    const off = client.on((ev) => {
      if (ev.type !== 'external:usageChanged' || ev.platform !== platform) return
      const matchSession = !!sessionId && ev.sessionId === sessionId
      const matchDraft = !sessionId && !!ev.draftId && ev.draftId === draftId
      if (!matchSession && !matchDraft) return
      setSnapshot((cur) => mergeSnapshot(cur, ev.snapshot))
      if (ev.snapshot.error) setError(ev.snapshot.error)
    })
    return off
  }, [platform, sessionId, draftId])

  const baseDetail = sessionFromDetail(detailUsage)
  const session = baseDetail
    ? { ...baseDetail, ...(snapshot?.session ?? {}) }
    : snapshot?.session
  return { snapshot, session, loading, error, targetKey, reload: load }
}

/** 输入框底部指标：与原生 UsageStrip 保持同一套显示口径与 tooltip */
export function ExternalUsageStrip({ usage, onOpen }: {
  usage: ExternalUsageState
  onOpen: () => void
}) {
  const s = usage.session
  const hasTotals = !!s && (s.totalTokens !== undefined || s.inputTokens !== undefined
    || s.outputTokens !== undefined || s.cacheReadTokens !== undefined || s.cacheWriteTokens !== undefined)
  const ctxUsed = s?.contextUsedTokens
  const ctxMax = s?.contextMaxTokens
  const ctxPct = s?.contextUsedPercent !== undefined
    ? Math.round(s.contextUsedPercent)
    : ctxUsed !== undefined && ctxMax && ctxMax > 0
      ? Math.round((ctxUsed / ctxMax) * 100)
      : undefined
  const hasLast = !!s && (s.lastOutputTokens !== undefined || s.lastInputTokens !== undefined
    || s.lastCacheReadTokens !== undefined || s.lastDurationMs !== undefined)
  const stats = hasLast ? {
    outputTokens: s?.lastOutputTokens ?? 0,
    inputTokens: s?.lastInputTokens ?? 0,
    cacheReadTokens: s?.lastCacheReadTokens ?? 0,
    ms: s?.lastDurationMs ?? 0,
    thinkingTokens: s?.lastThinkingTokens,
  } : undefined
  const tokPerSec = stats && stats.ms > 0 ? stats.outputTokens / (stats.ms / 1000) : undefined
  const reqTotal = stats ? stats.inputTokens + stats.cacheReadTokens : 0
  const cacheRate = stats && reqTotal > 0 ? stats.cacheReadTokens / reqTotal : undefined
  const totals: UsageTotals | null = hasTotals ? {
    requests: 0,
    input: (s?.inputTokens ?? 0) + (s?.cacheWriteTokens ?? 0),
    cacheRead: s?.cacheReadTokens ?? 0,
    output: s?.outputTokens ?? 0,
    ...(s?.costUsd !== undefined ? { cost: s.costUsd } : {}),
    unpriced: 0,
  } : null
  if (!hasTotals && !stats && ctxPct === undefined) return null
  return (
    <UsageStrip
      tokPerSec={tokPerSec}
      stats={stats}
      totals={totals}
      costText={s?.costUsd !== undefined ? fmtCost(s.costUsd, 'USD') : undefined}
      cacheRate={cacheRate}
      ctxTokens={ctxUsed}
      window={ctxMax || undefined}
      pct={ctxPct !== undefined ? clampPct(ctxPct) : undefined}
      onCtxClick={onOpen}
    />
  )
}

export function quotaWindowLabel(id: string, fallback?: string): string {
  if (id === 'five_hour') return tr('5 小时额度')
  if (id === 'seven_day') return tr('7 天额度')
  if (id === 'seven_day_oauth_apps') return tr('7 天额度（OAuth 应用）')
  if (id === 'seven_day_opus') return tr('7 天 Opus 额度')
  if (id === 'seven_day_sonnet') return tr('7 天 Sonnet 额度')
  if (id === 'extra_usage') return tr('额外用量')
  if (id === 'overage') return tr('超额用量')
  if (id === 'primary') return tr('主额度')
  if (id === 'secondary') return tr('次额度')
  if (id.startsWith('model:')) return tr('7 天 {model} 额度', { model: id.slice(6) })
  return fallback || id
}

export function formatQuotaReset(at: number): string {
  const diff = at - Date.now()
  if (diff <= 0) return tr('即将重置')
  const totalMin = Math.ceil(diff / 60_000)
  const d = Math.floor(totalMin / 1440)
  const h = Math.floor((totalMin % 1440) / 60)
  const m = totalMin % 60
  if (d > 0) return h > 0 ? tr('{d} 天 {h} 小时后重置', { d, h }) : tr('{d} 天后重置', { d })
  if (h > 0) return m > 0 ? tr('{h} 小时 {m} 分钟后重置', { h, m }) : tr('{h} 小时后重置', { h })
  return tr('{m} 分钟后重置', { m })
}

export function quotaProgressColor(usedPercent: number, status?: string): string {
  const used = clampPct(usedPercent)
  if (status === 'exhausted' || used >= 95) return 'var(--color-danger)'
  if (status === 'warning' || used >= 80) return 'var(--color-warn)'
  return 'var(--color-accent)'
}

export function clampPercent(v: number): number {
  return clampPct(v)
}
