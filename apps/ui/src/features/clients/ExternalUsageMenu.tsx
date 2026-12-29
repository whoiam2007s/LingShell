// 外部客户端额度与用量：读取 CLI 原生套餐额度窗口、会话累计消耗与上下文剩余
import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronUp, Gauge, Loader2, RefreshCw } from 'lucide-react'
import {
  tr,
  type ExternalPlatformId,
  type ExternalQuotaInfo,
  type ExternalQuotaWindow,
  type ExternalSessionUsage,
  type ExternalUsage,
  type ExternalUsageSnapshot,
} from '@lingshell/shared'
import { client } from '../../client/index.js'

function errorText(e: unknown): string {
  return String((e as Error)?.message ?? e)
}

function fmtCount(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}G`
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K`
  return String(Math.round(n))
}

function fmtUsd(v: number): string {
  if (v === 0) return '$0.0000'
  if (v < 1) return `$${v.toFixed(4)}`
  return `$${v.toFixed(2)}`
}

function pctNum(v: number): number {
  return Math.round(v * 10) / 10
}

function clampPct(v: number): number {
  return Math.max(0, Math.min(100, v))
}

function windowLabel(w: ExternalQuotaWindow): string {
  if (w.id === 'five_hour') return tr('5 小时额度')
  if (w.id === 'seven_day') return tr('7 天额度')
  if (w.id === 'seven_day_oauth_apps') return tr('7 天额度（OAuth 应用）')
  if (w.id === 'seven_day_opus') return tr('7 天 Opus 额度')
  if (w.id === 'seven_day_sonnet') return tr('7 天 Sonnet 额度')
  if (w.id === 'extra_usage') return tr('额外用量')
  if (w.id === 'overage') return tr('超额用量')
  if (w.id === 'primary') return tr('主额度')
  if (w.id === 'secondary') return tr('次额度')
  if (w.id.startsWith('model:')) return tr('7 天 {model} 额度', { model: w.id.slice(6) })
  return w.label || w.id
}

function shortWindowLabel(w: ExternalQuotaWindow): string {
  if (w.id === 'five_hour') return tr('5 小时')
  if (w.id === 'seven_day') return tr('7 天')
  if (w.id === 'primary') return tr('主额度')
  if (w.id === 'secondary') return tr('次额度')
  return windowLabel(w)
}

function formatReset(at: number): string {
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

function progressColor(w: ExternalQuotaWindow): string {
  const used = clampPct(w.usedPercent)
  if (w.status === 'exhausted' || used >= 95) return 'var(--color-danger)'
  if (w.status === 'warning' || used >= 80) return 'var(--color-warn)'
  return 'var(--color-accent)'
}

export function ExternalUsageMenu({
  platform, sessionId, draftId, cwd, detailUsage,
}: {
  platform: ExternalPlatformId
  sessionId?: string
  draftId?: string
  cwd?: string
  detailUsage?: ExternalUsage
}) {
  const [open, setOpen] = useState(false)
  const [snapshot, setSnapshot] = useState<ExternalUsageSnapshot>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const seqRef = useRef(0)
  const ref = useRef<HTMLDivElement>(null)
  const targetKey = `${platform}:${sessionId ? `s:${sessionId}` : `d:${draftId ?? ''}`}`
  const prevTargetRef = useRef({ platform, sessionId: sessionId ?? null, draftId })

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey, true) }
  }, [open])

  // 切换平台 / 会话时清掉旧会话数据，只保留同平台的套餐额度（额度是平台级数据）
  useEffect(() => {
    const prev = prevTargetRef.current
    const prevSid = prev.sessionId
    const nextSid = sessionId ?? null
    const changed = prev.platform !== platform || prevSid !== nextSid || (!nextSid && prev.draftId !== draftId)
    if (!changed) return
    prevTargetRef.current = { platform, sessionId: nextSid, draftId }
    seqRef.current++
    setError('')
    setLoading(false)
    setSnapshot((cur) => (cur?.quota && prev.platform === platform
      ? { platform, quota: cur.quota, updatedAt: cur.updatedAt }
      : undefined))
  }, [platform, sessionId, draftId])

  const load = useCallback(async (refresh: boolean) => {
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

  useEffect(() => {
    if (open) void load(false)
  }, [open, load])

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
  const session: ExternalSessionUsage | undefined = baseDetail
    ? { ...baseDetail, ...(snapshot?.session ?? {}) }
    : snapshot?.session
  const totalTokens = session?.totalTokens
    ?? ((session?.inputTokens ?? 0) + (session?.outputTokens ?? 0) + (session?.cacheReadTokens ?? 0) + (session?.cacheWriteTokens ?? 0) || undefined)
  const ctxUsed = session?.contextUsedTokens
  const ctxMax = session?.contextMaxTokens
  const ctxPct = session?.contextUsedPercent
    ?? (ctxUsed !== undefined && ctxMax && ctxMax > 0 ? clampPct((ctxUsed / ctxMax) * 100) : undefined)
  const ctxRemain = session?.contextRemainingTokens
    ?? (ctxUsed !== undefined && ctxMax !== undefined ? Math.max(0, ctxMax - ctxUsed) : undefined)

  const quota: ExternalQuotaInfo | undefined = snapshot?.quota
  const primaryWindow = quota?.available ? quota.windows[0] : undefined
  let triggerText = tr('用量')
  if (primaryWindow) {
    const remain = pctNum(primaryWindow.remainingPercent ?? 100 - primaryWindow.usedPercent)
    triggerText = tr('{window} 剩 {pct}%', { window: shortWindowLabel(primaryWindow), pct: remain })
    if (ctxPct !== undefined) triggerText += ` · ${tr('上下文 {pct}%', { pct: Math.round(ctxPct) })}`
  } else if (ctxPct !== undefined) {
    triggerText = tr('上下文 {pct}%', { pct: Math.round(ctxPct) })
  } else if (totalTokens !== undefined) {
    triggerText = `${fmtCount(totalTokens)} tokens`
  } else if (session?.costUsd !== undefined) {
    triggerText = fmtUsd(session.costUsd)
  }

  const hasUsageRows = totalTokens !== undefined || session?.costUsd !== undefined
    || session?.inputTokens !== undefined || session?.outputTokens !== undefined
    || session?.cacheReadTokens !== undefined || session?.cacheWriteTokens !== undefined
    || session?.thinkingTokens !== undefined

  return (
    <div ref={ref} className="relative shrink-0" data-usage-target={targetKey}>
      <button type="button" data-external-usage-trigger onClick={() => setOpen((v) => !v)}
        title={tr('查看套餐额度与当前会话用量')}
        className="flex h-7 max-w-[280px] items-center gap-1 rounded-md px-1.5 text-[11px] tabular-nums text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-bg-hover)]">
        {loading && !snapshot ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--color-accent)]" /> : <Gauge className="h-3.5 w-3.5 shrink-0" />}
        <span className="min-w-0 truncate">{triggerText}</span>
        <ChevronUp className={`h-3 w-3 shrink-0 text-[var(--color-text-muted)] transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div data-external-usage-menu className="absolute bottom-full right-0 z-50 mb-1 max-h-[70vh] w-[320px] overflow-y-auto rounded-lg border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] p-3 shadow-2xl">
          <div className="mb-2 flex items-center gap-2">
            <Gauge className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]" />
            <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-[var(--color-text-primary)]">{tr('额度与用量')}</span>
            {quota?.plan && (
              <span className="shrink-0 rounded bg-[var(--color-bg-raised)] px-1.5 py-0.5 text-[10px] text-[var(--color-text-secondary)]">{quota.plan}</span>
            )}
            <button type="button" data-external-usage-refresh disabled={loading} onClick={() => { void load(true) }}
              title={tr('刷新额度和用量')}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-accent)] disabled:opacity-40">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {error && (
            <div className="mb-2 rounded-md border border-[color:color-mix(in_srgb,var(--color-danger)_35%,transparent)] bg-[color:color-mix(in_srgb,var(--color-danger)_8%,transparent)] px-2 py-1.5 text-[11px] leading-relaxed text-[var(--color-danger)]">
              {tr('读取用量失败：{msg}', { msg: error })}
            </div>
          )}

          <div className="space-y-1.5">
            {quota?.credits && (
              <div className="flex items-center justify-between rounded-md bg-[var(--color-bg-raised)] px-2.5 py-1.5 text-[11px]">
                <span className="text-[var(--color-text-secondary)]">{tr('额度余额')}</span>
                <span className="font-medium text-[var(--color-text-primary)]">
                  {quota.credits.unlimited
                    ? tr('无限')
                    : quota.credits.hasCredits
                      ? (quota.credits.balance ?? tr('可用'))
                      : tr('无可用余额')}
                </span>
              </div>
            )}
            {quota?.available && quota.windows.length > 0 ? (
              quota.windows.map((w) => {
                const remain = pctNum(w.remainingPercent ?? 100 - w.usedPercent)
                const used = pctNum(w.usedPercent)
                return (
                  <div key={w.id} data-usage-window={w.id} className="rounded-md bg-[var(--color-bg-raised)] px-2.5 py-2">
                    <div className="flex items-center justify-between gap-2 text-[11.5px]">
                      <span className="min-w-0 truncate font-medium text-[var(--color-text-primary)]">{windowLabel(w)}</span>
                      {w.status === 'exhausted' && (
                        <span className="shrink-0 rounded bg-[color:color-mix(in_srgb,var(--color-danger)_16%,transparent)] px-1.5 py-0.5 text-[10px] text-[var(--color-danger)]">{tr('已用尽')}</span>
                      )}
                      {w.status === 'warning' && (
                        <span className="shrink-0 rounded bg-[color:color-mix(in_srgb,var(--color-warn)_16%,transparent)] px-1.5 py-0.5 text-[10px] text-[var(--color-warn)]">{tr('接近上限')}</span>
                      )}
                    </div>
                    <div className="mt-1 flex items-baseline justify-between gap-2 text-[11px] tabular-nums">
                      <span className="text-[var(--color-text-secondary)]">{tr('已用 {used}%', { used })}</span>
                      <span className="font-medium text-[var(--color-text-primary)]">{tr('剩余 {remain}%', { remain })}</span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--color-bg-hover)]">
                      <div className="h-full rounded-full transition-[width]"
                        style={{ width: `${clampPct(w.usedPercent)}%`, background: progressColor(w) }} />
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-[var(--color-text-muted)]">
                      {w.resetsAt !== undefined && <span>{formatReset(w.resetsAt)}</span>}
                      {(w.usedAmount !== undefined || w.limitAmount !== undefined) && (
                        <span>
                          {tr('金额：{used} / {limit}', { used: w.usedAmount ?? '—', limit: w.limitAmount ?? '—' })}
                          {w.currency ? ` ${w.currency}` : ''}
                        </span>
                      )}
                    </div>
                  </div>
                )
              })
            ) : (
              <div className="rounded-md bg-[var(--color-bg-raised)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--color-text-muted)]">
                {quota?.note || (loading ? tr('正在读取套餐额度…') : tr('暂无套餐额度信息'))}
              </div>
            )}
          </div>

          <div className="mt-3 border-t border-[var(--color-border-subtle)] pt-2.5">
            <div className="mb-1.5 text-[11px] font-medium text-[var(--color-text-secondary)]">{tr('本会话消耗')}</div>
            <div className="rounded-md bg-[var(--color-bg-raised)] px-2.5 py-2">
              <div className="flex items-baseline justify-between gap-2 text-[11px] tabular-nums">
                <span className="text-[var(--color-text-secondary)]">{tr('上下文')}</span>
                <span className="text-[var(--color-text-primary)]">
                  {ctxUsed !== undefined && ctxMax !== undefined
                    ? tr('{used} / {max}（{pct}%）', { used: fmtCount(ctxUsed), max: fmtCount(ctxMax), pct: Math.round(ctxPct ?? 0) })
                    : ctxUsed !== undefined
                      ? fmtCount(ctxUsed)
                      : '—'}
                </span>
              </div>
              {ctxPct !== undefined && (
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--color-bg-hover)]">
                  <div className="h-full rounded-full"
                    style={{
                      width: `${clampPct(ctxPct)}%`,
                      background: ctxPct >= 95
                        ? 'var(--color-danger)'
                        : ctxPct >= 80 ? 'var(--color-warn)' : 'var(--color-accent)',
                    }} />
                </div>
              )}
              {ctxRemain !== undefined && (
                <div className="mt-1 text-[10.5px] tabular-nums text-[var(--color-text-muted)]">
                  {tr('剩余 {n} tokens', { n: fmtCount(ctxRemain) })}
                </div>
              )}
            </div>
            {hasUsageRows ? (
              <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] tabular-nums">
                {session?.costUsd !== undefined && (
                  <>
                    <span className="text-[var(--color-text-muted)]">{tr('花费')}</span>
                    <span className="text-right text-[var(--color-text-primary)]">{fmtUsd(session.costUsd)}</span>
                  </>
                )}
                {totalTokens !== undefined && (
                  <>
                    <span className="text-[var(--color-text-muted)]">{tr('总 tokens')}</span>
                    <span className="text-right text-[var(--color-text-primary)]">{fmtCount(totalTokens)}</span>
                  </>
                )}
                {session?.inputTokens !== undefined && (
                  <>
                    <span className="text-[var(--color-text-muted)]">{tr('输入')}</span>
                    <span className="text-right text-[var(--color-text-primary)]">{fmtCount(session.inputTokens)}</span>
                  </>
                )}
                {session?.cacheReadTokens !== undefined && (
                  <>
                    <span className="text-[var(--color-text-muted)]">{tr('缓存读取')}</span>
                    <span className="text-right text-[var(--color-text-primary)]">{fmtCount(session.cacheReadTokens)}</span>
                  </>
                )}
                {session?.cacheWriteTokens !== undefined && (
                  <>
                    <span className="text-[var(--color-text-muted)]">{tr('缓存写入')}</span>
                    <span className="text-right text-[var(--color-text-primary)]">{fmtCount(session.cacheWriteTokens)}</span>
                  </>
                )}
                {session?.outputTokens !== undefined && (
                  <>
                    <span className="text-[var(--color-text-muted)]">{tr('输出')}</span>
                    <span className="text-right text-[var(--color-text-primary)]">{fmtCount(session.outputTokens)}</span>
                  </>
                )}
                {session?.thinkingTokens !== undefined && (
                  <>
                    <span className="text-[var(--color-text-muted)]">{tr('思考')}</span>
                    <span className="text-right text-[var(--color-text-primary)]">{fmtCount(session.thinkingTokens)}</span>
                  </>
                )}
              </div>
            ) : (
              <div className="mt-2 text-[11px] text-[var(--color-text-muted)]">{tr('暂无本会话用量记录')}</div>
            )}
          </div>

          {snapshot?.updatedAt !== undefined && (
            <div className="mt-2 text-right text-[10px] tabular-nums text-[var(--color-text-muted)]">
              {tr('更新于 {time}', { time: new Date(snapshot.updatedAt).toLocaleTimeString() })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
