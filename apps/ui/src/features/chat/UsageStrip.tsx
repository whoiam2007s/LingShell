import { Loader2 } from 'lucide-react'
import { tr, type UsageTotals } from '@lingshell/shared'

export interface TurnStatsView { outputTokens: number; inputTokens: number; cacheReadTokens: number; ms: number; thinkingTokens?: number; thinkingChars?: number }

export interface UsageStripProps {
  /** 上一次调用的输出速度（tok/s）；没有调用过时显示 -- */
  tokPerSec?: number
  stats?: TurnStatsView
  /** 本会话累计（tokens / 花费）；总量与 tooltip 用 */
  totals?: UsageTotals | null
  /** 已格式化的花费（带货币符号，如 ¥0.0123）；由调用方用 fmtCost 生成 */
  costText?: string
  cacheRate?: number
  ctxTokens?: number
  window?: number
  /** 自动压缩阈值（tokens） */
  compactAt?: number
  pct?: number
  compacting?: boolean
  note?: 'ok' | 'fail'
  onCompact?: () => void
  /** 没有原生压缩能力时（外部 CLI），点圆环可以改为查看用量详情 */
  onCtxClick?: () => void
}

/** 大数字按 G / M / K 折算，不做成清一色 K */
export const fmtCount = (n: number): string => {
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}G`
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K`
  return String(Math.round(n))
}
const rate = (n: number) => (n >= 100 ? String(Math.round(n)) : n.toFixed(1))

/**
 * 输入框底部的性能指标，只放数字与单位：`94.1 tok/s · 92.5% · 12.3K · ◔20%`。
 * 每一项的含义放各自 tooltip；圆环是唯一可点的（压缩上下文，会先弹确认）。
 */
export function UsageStrip({ tokPerSec, stats, totals, costText, cacheRate, ctxTokens, window: win, compactAt, pct, compacting, note, onCompact, onCtxClick }: UsageStripProps) {
  // 缓存命中只按「上一次调用」算：没有调用记录就是 --，不拿会话累计冒充
  const hitRate = stats && cacheRate !== undefined ? (cacheRate * 100).toFixed(1) : undefined
  const totalTokens = totals ? totals.input + totals.cacheRead + totals.output : undefined
  const line = (...xs: (string | undefined)[]) => xs.filter(Boolean).join('\n')

  // 四个 tooltip 按用户定的口径：不写标题行，数字不带单位后缀，输入统一拆成「合计 = 缓存命中 + 未命中」。
  const tipRate = tokPerSec !== undefined
    ? line(
      tr('本次请求：{n} tok/s', { n: rate(tokPerSec) }),
      tr('输出：{n}', { n: fmtCount(stats?.outputTokens ?? 0) }),
      // 思考 token 只有真拿到值才显示（dsh 目前会丢掉 reasoning，等它修好这里自动就有）
      stats?.thinkingTokens ? tr('思考：{n}', { n: fmtCount(stats.thinkingTokens) }) : undefined,
      tr('耗时：{n} 秒', { n: ((stats?.ms ?? 0) / 1000).toFixed(1) }),
    )
    : tr('还没有调用记录')
  const tipCache = line(
    tr('缓存率：{n}%', { n: hitRate ?? '--' }),
    tr('输入：{n}', { n: fmtCount((stats?.inputTokens ?? 0) + (stats?.cacheReadTokens ?? 0)) }),
    tr('缓存命中：{n}', { n: fmtCount(stats?.cacheReadTokens ?? 0) }),
    tr('未命中：{n}', { n: fmtCount(stats?.inputTokens ?? 0) }),
  )
  const tipTotal = totals
    ? line(
      totals.requests ? tr('请求：{n} 次', { n: totals.requests }) : undefined,
      tr('输入：{n}', { n: fmtCount(totals.input + totals.cacheRead) }),
      tr('缓存命中：{n}', { n: fmtCount(totals.cacheRead) }),
      tr('未命中：{n}', { n: fmtCount(totals.input) }),
      tr('输出：{n}', { n: fmtCount(totals.output) }),
      tr('总 token：{n}', { n: fmtCount(totalTokens ?? 0) }),
      tr('总花费：{n}', { n: costText ?? '—' }),
    )
    : tr('本会话还没有用量记录')
  const tipCtx = pct !== undefined
    ? [
      win ? tr('上下文：{used} / {window}（{pct}%）', { used: fmtCount(ctxTokens ?? 0), window: fmtCount(win), pct }) : tr('上下文：{used}（未设上限）', { used: fmtCount(ctxTokens ?? 0) }),
      compactAt ? tr('自动压缩阈值：{at}（{pct}%）', { at: fmtCount(compactAt), pct: win ? Math.round((compactAt / win) * 100) : 0 }) : '',
      !onCompact && onCtxClick ? tr('点击查看用量') : '',
    ].filter(Boolean).join('\n')
    : ''
  const onCtx = onCompact ?? onCtxClick

  return (
    <div className="flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums text-[var(--color-text-muted)]" data-usage-strip>
      <span data-tok-rate title={tipRate} className="hidden md:inline">{tokPerSec !== undefined ? rate(tokPerSec) : '--'} tok/s</span>
      <span className="hidden text-[var(--color-border-default)] md:inline">·</span>
      <span data-cache-rate title={tipCache} className="hidden md:inline">{hitRate ?? '--'}%</span>
      <span className="hidden text-[var(--color-border-default)] md:inline">·</span>
      <span data-usage-total title={tipTotal} className="hidden md:inline">{totalTokens !== undefined ? fmtCount(totalTokens) : '--'}</span>
      {pct !== undefined && <span className="text-[var(--color-border-default)]">·</span>}
      {pct !== undefined && (
        <button type="button" data-ctx-ring onClick={onCtx} disabled={compacting || !onCtx}
          title={tipCtx} aria-label={tipCtx}
          className="flex items-center gap-1 rounded px-0.5 transition-colors hover:text-[var(--color-text-secondary)] disabled:opacity-60">
          <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 -rotate-90" aria-hidden>
            <circle cx="8" cy="8" r="6" fill="none" strokeWidth="2.5" style={{ stroke: 'var(--color-bg-hover)' }} />
            <circle cx="8" cy="8" r="6" fill="none" strokeWidth="2.5" strokeLinecap="round" pathLength={100}
              strokeDasharray={`${Math.max(pct, 1)} 100`} style={{ stroke: pct >= 95 ? 'var(--color-danger)' : pct >= 80 ? 'var(--color-warn)' : 'var(--color-accent)' }}
              className="transition-[stroke-dasharray]" />
          </svg>
          {compacting
            ? <Loader2 className="h-3 w-3 animate-spin" />
            : <span style={{ color: note ? (note === 'ok' ? 'var(--color-success)' : 'var(--color-danger)') : undefined }}>
                {note ? (note === 'ok' ? tr('已压缩') : tr('失败')) : `${pct}%`}
              </span>}
        </button>
      )}
    </div>
  )
}
