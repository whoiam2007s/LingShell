// 外部客户端用量详情：复用原生用量弹窗的外壳、卡片和统计样式
import { useEffect, useState } from 'react'
import { Gauge, RefreshCw, X } from 'lucide-react'
import { fmtCost, tr, type ExternalPlatformInfo } from '@lingshell/shared'
import { Card, Stat } from '../usage/index.js'
import { fmtCount } from '../chat/index.js'
import {
  formatQuotaReset,
  quotaProgressColor,
  quotaWindowLabel,
  type ExternalUsageState,
} from './ExternalUsageMenu.js'

function clampPct(v: number): number {
  return Math.max(0, Math.min(100, v))
}

export function ExternalUsageModal({
  open, onClose, platform, usage,
}: {
  open: boolean
  onClose: () => void
  platform: ExternalPlatformInfo
  usage: ExternalUsageState
}) {
  const [view, setView] = useState<'session' | 'quota'>('session')
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose])
  useEffect(() => { if (open) setView('session') }, [open, usage.targetKey])

  if (!open) return null
  const s = usage.session
  const quota = usage.snapshot?.quota
  const totalTokens = s?.totalTokens ?? (
    (s?.inputTokens ?? 0) + (s?.outputTokens ?? 0) + (s?.cacheReadTokens ?? 0) + (s?.cacheWriteTokens ?? 0)
  )
  const hasUsage = !!s && (s.totalTokens !== undefined || s.inputTokens !== undefined
    || s.outputTokens !== undefined || s.cacheReadTokens !== undefined || s.cacheWriteTokens !== undefined
    || s.contextUsedTokens !== undefined)
  const ctxUsed = s?.contextUsedTokens
  const ctxMax = s?.contextMaxTokens
  const ctxPct = s?.contextUsedPercent !== undefined
    ? clampPct(s.contextUsedPercent)
    : ctxUsed !== undefined && ctxMax && ctxMax > 0 ? clampPct((ctxUsed / ctxMax) * 100) : undefined
  const ctxRemain = s?.contextRemainingTokens
    ?? (ctxUsed !== undefined && ctxMax !== undefined ? Math.max(0, ctxMax - ctxUsed) : undefined)
  const lastOutput = s?.lastOutputTokens
  const lastMs = s?.lastDurationMs
  const lastInput = s?.lastInputTokens
  const lastCacheRead = s?.lastCacheReadTokens
  const lastRate = lastOutput !== undefined && lastMs && lastMs > 0 ? lastOutput / (lastMs / 1000) : undefined
  const lastCacheBase = (lastInput ?? 0) + (lastCacheRead ?? 0)
  const lastCacheRate = lastCacheBase > 0 && lastCacheRead !== undefined ? lastCacheRead / lastCacheBase : undefined

  return (
    <div
      data-external-usage-modal
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm animate-fade-in"
      onClick={onClose}
    >
      <div
        className="flex h-[min(760px,88vh)] w-[min(1080px,92vw)] overflow-hidden rounded-xl border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <nav className="flex w-[160px] shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-[var(--color-border-subtle)] bg-[var(--color-bg-base)] p-2.5">
          <div className="px-2.5 pb-2 pt-1.5 text-[13px] font-semibold text-[var(--color-text-primary)]">{tr('用量统计')}</div>
          {([
            { id: 'session', label: tr('会话用量') },
            { id: 'quota', label: tr('套餐额度') },
          ] as const).map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-external-usage-view={tab.id}
              onClick={() => setView(tab.id)}
              className={`flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                view === tab.id
                  ? 'bg-[var(--color-bg-raised)] text-[var(--color-text-primary)]'
                  : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'
              }`}
            >
              <Gauge className="h-4 w-4 text-[var(--color-accent)]" />{tab.label}
            </button>
          ))}
          <div className="mt-auto px-2.5 pb-1 text-[10.5px] leading-relaxed text-[var(--color-text-muted)]">
            {platform.label}
            {quota?.plan && <div className="mt-0.5">{quota.plan}</div>}
          </div>
        </nav>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--color-border-subtle)] px-4">
            <span className="text-[13px] font-semibold text-[var(--color-text-primary)]">
              {view === 'session' ? tr('会话用量') : tr('套餐额度')}
            </span>
            <button
              type="button"
              data-external-usage-refresh
              disabled={usage.loading}
              onClick={() => { void usage.reload(true) }}
              title={tr('刷新额度和用量')}
              className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)] disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${usage.loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              title={tr('关闭（Esc）')}
              className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <div className="mx-auto max-w-[880px] space-y-3">
              {usage.error && (
                <div className="rounded-md border border-[color:color-mix(in_srgb,var(--color-danger)_35%,transparent)] bg-[color:color-mix(in_srgb,var(--color-danger)_8%,transparent)] px-3 py-2 text-[12px] text-[var(--color-danger)]">
                  {tr('读取用量失败：{msg}', { msg: usage.error })}
                </div>
              )}
              {view === 'session' ? (
                !hasUsage ? (
                  <div className="py-8 text-center text-[12px] text-[var(--color-text-muted)]">{tr('暂无本会话用量记录')}</div>
                ) : (
                  <>
                    <div className="grid grid-cols-5 gap-2">
                      <Stat label={tr('总 tokens')} value={fmtCount(totalTokens ?? 0)} hint={tr('本次会话累计')} />
                      <Stat label={tr('输入 tokens')} value={fmtCount((s?.inputTokens ?? 0) + (s?.cacheWriteTokens ?? 0))} hint={tr('未命中缓存')} />
                      <Stat label={tr('缓存 tokens')} value={fmtCount(s?.cacheReadTokens ?? 0)} hint={tr('命中缓存')} />
                      <Stat label={tr('输出 tokens')} value={fmtCount(s?.outputTokens ?? 0)} />
                      <Stat
                        label={tr('估算花费')}
                        value={s?.costUsd !== undefined ? fmtCost(s.costUsd, 'USD') : '—'}
                        muted={s?.costUsd === undefined}
                      />
                    </div>

                    <Card title={tr('上下文')}>
                      <div className="flex items-baseline justify-between gap-2 text-[12px] tabular-nums">
                        <span className="text-[var(--color-text-secondary)]">
                          {ctxUsed !== undefined && ctxMax !== undefined
                            ? tr('{used} / {max}（{pct}%）', { used: fmtCount(ctxUsed), max: fmtCount(ctxMax), pct: Math.round(ctxPct ?? 0) })
                            : ctxUsed !== undefined ? fmtCount(ctxUsed) : '—'}
                        </span>
                        {ctxRemain !== undefined && (
                          <span className="text-[11px] text-[var(--color-text-muted)]">{tr('剩余 {n} tokens', { n: fmtCount(ctxRemain) })}</span>
                        )}
                      </div>
                      {ctxPct !== undefined && (
                        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--color-bg-hover)]">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${ctxPct}%`,
                              background: ctxPct >= 95
                                ? 'var(--color-danger)'
                                : ctxPct >= 80 ? 'var(--color-warn)' : 'var(--color-accent)',
                            }}
                          />
                        </div>
                      )}
                    </Card>

                    <Card title={tr('最近一次请求')}>
                      <div className="grid grid-cols-4 gap-x-4 gap-y-2 text-[12px] tabular-nums">
                        <div>
                          <div className="text-[11px] text-[var(--color-text-muted)]">{tr('输出速度')}</div>
                          <div className="mt-0.5 text-[var(--color-text-primary)]">{lastRate !== undefined ? `${lastRate >= 100 ? Math.round(lastRate) : lastRate.toFixed(1)} tok/s` : '—'}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[var(--color-text-muted)]">{tr('缓存命中率')}</div>
                          <div className="mt-0.5 text-[var(--color-text-primary)]">{lastCacheRate !== undefined ? `${(lastCacheRate * 100).toFixed(1)}%` : '—'}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[var(--color-text-muted)]">{tr('输出 tokens')}</div>
                          <div className="mt-0.5 text-[var(--color-text-primary)]">{lastOutput !== undefined ? fmtCount(lastOutput) : '—'}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[var(--color-text-muted)]">{tr('耗时')}</div>
                          <div className="mt-0.5 text-[var(--color-text-primary)]">{lastMs !== undefined ? tr('{n} 秒', { n: (lastMs / 1000).toFixed(1) }) : '—'}</div>
                        </div>
                      </div>
                    </Card>

                    {(s?.cacheWriteTokens !== undefined || s?.thinkingTokens !== undefined) && (
                      <Card title={tr('会话用量')}>
                        <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[12px] tabular-nums">
                          {s?.cacheWriteTokens !== undefined && (
                            <>
                              <span className="text-[var(--color-text-muted)]">{tr('缓存写入')}</span>
                              <span className="text-right text-[var(--color-text-primary)]">{fmtCount(s.cacheWriteTokens)}</span>
                            </>
                          )}
                          {s?.thinkingTokens !== undefined && (
                            <>
                              <span className="text-[var(--color-text-muted)]">{tr('思考')}</span>
                              <span className="text-right text-[var(--color-text-primary)]">{fmtCount(s.thinkingTokens)}</span>
                            </>
                          )}
                        </div>
                      </Card>
                    )}
                  </>
                )
              ) : (
                <>
                  <Card title={tr('套餐额度')}>
                    {quota?.available && quota.windows.length > 0 ? (
                      <div className="space-y-2">
                        {quota.windows.map((w) => {
                          const remain = Math.round((w.remainingPercent ?? 100 - w.usedPercent) * 10) / 10
                          const used = Math.round(w.usedPercent * 10) / 10
                          return (
                            <div key={w.id} data-usage-window={w.id} className="rounded-md bg-[var(--color-bg-raised)] px-2.5 py-2">
                              <div className="flex items-center justify-between gap-2 text-[11.5px]">
                                <span className="min-w-0 truncate font-medium text-[var(--color-text-primary)]">{quotaWindowLabel(w.id, w.label)}</span>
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
                                <div className="h-full rounded-full transition-[width]" style={{ width: `${clampPct(w.usedPercent)}%`, background: quotaProgressColor(w.usedPercent, w.status) }} />
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-[var(--color-text-muted)]">
                                {w.resetsAt !== undefined && <span>{formatQuotaReset(w.resetsAt)}</span>}
                                {(w.usedAmount !== undefined || w.limitAmount !== undefined) && (
                                  <span>
                                    {tr('金额：{used} / {limit}', { used: w.usedAmount ?? '—', limit: w.limitAmount ?? '—' })}
                                    {w.currency ? ` ${w.currency}` : ''}
                                  </span>
                                )}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    ) : (
                      <div className="rounded-md bg-[var(--color-bg-raised)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--color-text-muted)]">
                        {quota?.note || (usage.loading ? tr('正在读取套餐额度…') : tr('暂无套餐额度信息'))}
                      </div>
                    )}
                  </Card>
                  {quota?.credits && (
                    <Card title={tr('额度余额')}>
                      <div className="text-[13px] font-medium text-[var(--color-text-primary)]">
                        {quota.credits.unlimited
                          ? tr('无限')
                          : quota.credits.hasCredits
                            ? (quota.credits.balance ?? tr('可用'))
                            : tr('无可用余额')}
                      </div>
                    </Card>
                  )}
                  {usage.snapshot?.updatedAt !== undefined && (
                    <div className="text-right text-[10px] tabular-nums text-[var(--color-text-muted)]">
                      {tr('更新于 {time}', { time: new Date(usage.snapshot.updatedAt).toLocaleTimeString() })}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
