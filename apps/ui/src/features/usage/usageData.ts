// 用量统计弹窗的纯逻辑（可测）：菜单定义、补零的每日序列、排序、占比（尾部并入「其它」）、打开弹窗的窗口事件
import { dayKey, rangeStart, tk, totalTokens, type ModelDayTotals, type UsageSummary, type UsageTotals } from '@lingshell/shared'

export type UsageView = 'overview' | 'daily' | 'source' | 'session' | 'model' | 'prices'
export const USAGE_VIEWS: { id: UsageView; label: string }[] = [
  { id: 'overview', label: tk('总览') }, { id: 'daily', label: tk('按日趋势') }, { id: 'source', label: tk('按来源') },
  { id: 'session', label: tk('按会话') }, { id: 'model', label: tk('按模型') }, { id: 'prices', label: tk('单价设置') },
]
// label 显示时再 tr()
export const SOURCES = [['chat', tk('对话')], ['inspection', tk('定时巡检')], ['other', tk('其它（会话外调用）')]] as const

// 打开弹窗（标题栏按钮 / 命令面板 / 帮助链接 / 对话头部「本会话 tokens」都走这里，组件树隔得远，用窗口事件）
export const USAGE_OPEN_EVENT = 'lingshell:usage-open'
export function openUsage(view: UsageView = 'overview'): void {
  window.dispatchEvent(new CustomEvent<UsageView>(USAGE_OPEN_EVENT, { detail: view }))
}

const empty = (): UsageTotals => ({ requests: 0, input: 0, cacheRead: 0, output: 0, unpriced: 0 })

/** 范围内每天一项，没记录的日子补 0；「全部」从第一条记录那天起 */
export function fillDays(sum: Pick<UsageSummary, 'range' | 'days'>, now = new Date()): (UsageTotals & { day: string })[] {
  const by = new Map(sum.days.map((d) => [d.day, d]))
  const first = sum.range === 'all' ? (sum.days[0] ? new Date(`${sum.days[0].day}T00:00:00`).getTime() : now.getTime()) : rangeStart(sum.range, now)
  const out: (UsageTotals & { day: string })[] = []
  for (const d = new Date(first); d.getTime() <= now.getTime(); d.setDate(d.getDate() + 1)) {
    const k = dayKey(d)
    out.push(by.get(k) ?? { ...empty(), day: k })
  }
  return out
}

export type SortDir = 'asc' | 'desc'
/** 稳定排序，不改原数组 */
export function sortRows<T>(rows: T[], key: (r: T) => number | string, dir: SortDir): T[] {
  const f = dir === 'asc' ? 1 : -1
  return rows.map((r, i) => [r, i] as const).sort(([a, i], [b, j]) => {
    const x = key(a), y = key(b)
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))
    return c * f || i - j
  }).map(([r]) => r)
}

/** 占比：按 value 降序，前 top-1 项保留、其余并成「其它」；总量为 0 时返回空 */
export function shares<T extends { label: string; value: number }>(items: T[], top = 6): { label: string; value: number; ratio: number; item?: T }[] {
  const sum = items.reduce((s, x) => s + x.value, 0)
  if (sum <= 0) return []
  const sorted = [...items].filter((x) => x.value > 0).sort((a, b) => b.value - a.value)
  const head = sorted.length > top ? sorted.slice(0, top - 1) : sorted
  const rest = sorted.slice(head.length).reduce((s, x) => s + x.value, 0)
  const out: { label: string; value: number; ratio: number; item?: T }[] = head.map((x) => ({ label: x.label, value: x.value, ratio: x.value / sum, item: x }))
  if (rest > 0) out.push({ label: tk('其它'), value: rest, ratio: rest / sum })   // 显示处 tr()
  return out
}

// ── 按模型：每日折线图 ──
// tokens / 输出 / 请求数直接按天累加；输出速率 = 当天该模型的 output ÷ 带耗时记录的 ms 合计（tok/s）。
// 速率只统计记了 ms 的请求：早期版本没记耗时，那天就没有点（null，线断开），不能当 0 画。
export type ModelMetric = 'tokens' | 'output' | 'requests' | 'rate'
export const MODEL_METRICS: { id: ModelMetric; label: string }[] = [
  { id: 'tokens', label: tk('tokens 合计') }, { id: 'output', label: tk('输出 tokens') },
  { id: 'requests', label: tk('请求数') }, { id: 'rate', label: tk('输出速率') },
]

export interface ModelSeriesRow {
  key: string                  // provider + model，线用
  label: string                // 模型名（图例）
  points: (number | null)[]    // 与 days 一一对应；null = 那天没有可算的数据（速率）
  total: number                // 范围内的合计（速率不加总，恒 0）
}

/** 把「模型 × 日」摊成折线序列：天数轴与「按日趋势」一致（补零），只画 tokens 最多的 top 个模型 */
export function modelSeries(sum: UsageSummary, metric: ModelMetric, options: { top?: number; now?: Date } = {}): { days: string[]; rows: ModelSeriesRow[] } {
  const { top = 8, now = new Date() } = options
  const days = fillDays(sum, now).map((d) => d.day)
  const byModel = new Map<string, Map<string, ModelDayTotals>>()
  for (const md of sum.modelDays ?? []) {
    const k = `${md.provider}\n${md.model}`
    const m = byModel.get(k) ?? byModel.set(k, new Map()).get(k)!
    m.set(md.day, md)
  }
  const rows = sum.models.slice(0, top).map((p): ModelSeriesRow => {
    const byDay = byModel.get(`${p.provider}\n${p.model}`)
    const points = days.map((d): number | null => {
      const md = byDay?.get(d)
      if (metric === 'rate') return md && md.msReqs > 0 && md.ms > 0 ? (md.output / md.ms) * 1000 : null
      if (!md) return 0
      return metric === 'tokens' ? totalTokens(md) : metric === 'output' ? md.output : md.requests
    })
    const total = metric === 'rate' ? 0 : metric === 'tokens' ? totalTokens(p) : metric === 'output' ? p.output : p.requests
    return { key: `${p.provider}\n${p.model}`, label: p.model, points, total }
  })
  return { days, rows }
}
