import { describe, it, expect } from 'vitest'
import { fillDays, sortRows, shares, modelSeries } from './usageData.js'
import type { ModelDayTotals, UsageSummary, UsageTotals } from '@lingshell/shared'

const t = (n: number) => ({ requests: 1, input: n, cacheRead: 0, output: 0, unpriced: 1 })

describe('用量统计弹窗逻辑', () => {
  it('7 天补零：每天一项，有记录的保留原值', () => {
    const now = new Date(2026, 9, 14, 15)
    const r = fillDays({ range: '7d', days: [{ day: '2026-10-10', ...t(5) }] }, now)
    expect(r.map((d) => d.day)).toEqual(['2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12', '2026-10-13', '2026-10-14'])
    expect(r[2].input).toBe(5)
    expect(r[0].requests).toBe(0)
  })
  it('「全部」从第一条记录那天起；没记录只有今天', () => {
    const now = new Date(2026, 9, 14, 15)
    expect(fillDays({ range: 'all', days: [{ day: '2026-10-12', ...t(1) }] }, now)).toHaveLength(3)
    expect(fillDays({ range: 'all', days: [] }, now).map((d) => d.day)).toEqual(['2026-10-14'])
  })
  it('排序稳定、支持数字和文字、不改原数组', () => {
    const rows = [{ k: 'b', v: 2 }, { k: 'a', v: 2 }, { k: 'c', v: 1 }]
    expect(sortRows(rows, (r) => r.v, 'desc').map((r) => r.k)).toEqual(['b', 'a', 'c'])
    expect(sortRows(rows, (r) => r.k, 'asc').map((r) => r.k)).toEqual(['a', 'b', 'c'])
    expect(rows[0].k).toBe('b')
  })
  it('占比：尾部并入「其它」，0 值丢掉，总量 0 返回空', () => {
    const r = shares([{ label: 'a', value: 5 }, { label: 'b', value: 3 }, { label: 'c', value: 1 }, { label: 'd', value: 1 }, { label: 'z', value: 0 }], 3)
    expect(r.map((x) => [x.label, x.value])).toEqual([['a', 5], ['b', 3], ['其它', 2]])
    expect(r[0].ratio).toBeCloseTo(0.5)
    expect(shares([{ label: 'a', value: 0 }])).toEqual([])
  })
  it('模型每日趋势：天数轴与按日趋势一致（补零），只取 tokens 最多的 N 个，速率只算带耗时的请求', () => {
    const now = new Date(2026, 9, 14, 15)
    const z = (o: Partial<UsageTotals> = {}): UsageTotals => ({ requests: 0, input: 0, cacheRead: 0, output: 0, unpriced: 0, ...o })
    const md = (day: string, model: string, o: Partial<ModelDayTotals> = {}): ModelDayTotals => ({ ...z(), ms: 0, msReqs: 0, provider: 'p', model, day, ...o })
    const model = (m: string, o: Partial<UsageTotals> = {}) => ({ ...z(), provider: 'p', model: m, ...o })
    const sum = {
      range: '7d', currency: 'CNY', totals: z(), days: [], sessions: [],
      models: [model('a', { requests: 1, output: 50 }), model('b', { requests: 1, output: 20 })],
      modelDays: [md('2026-10-13', 'a', { requests: 1, output: 50, ms: 1000, msReqs: 1 }), md('2026-10-12', 'b', { requests: 1, output: 20 })],
      bySource: { chat: z(), inspection: z(), other: z() },
    } as unknown as UsageSummary

    const tokens = modelSeries(sum, 'tokens', { now })
    expect(tokens.days).toHaveLength(7)
    expect(tokens.days.at(-1)).toBe('2026-10-14')
    expect(tokens.rows.map((r) => r.label)).toEqual(['a', 'b'])
    expect(tokens.rows[0].points.at(-2)).toBe(50)      // 10-13 有记录
    expect(tokens.rows[0].points.at(-1)).toBe(0)       // 今天没记录补 0
    expect(tokens.rows[0].total).toBe(50)

    const rate = modelSeries(sum, 'rate', { now })
    expect(rate.rows[0].points.at(-2)).toBe(50)        // 50 tokens / 1000ms = 50 tok/s
    expect(rate.rows[0].points.at(-1)).toBeNull()      // 没数据 → 断线，不当 0 画
    expect(rate.rows[1].points.at(-3)).toBeNull()      // b 有记录但没有耗时

    expect(modelSeries(sum, 'tokens', { now, top: 1 }).rows.map((r) => r.label)).toEqual(['a'])
  })
})
