import { describe, it, expect } from 'vitest'
import { normalizeMemory, relevantCards, buildMemoryContext, filterMemory, type MemoryCard } from './memory.js'

const card = (p: Partial<MemoryCard>): MemoryCard => ({
  id: p.id ?? 'kb_x', scope: 'host', target: 'h1', title: 't', content: 'c', category: 'other', updatedAt: '2026-01-01T00:00:00Z', source: 'manual', ...p,
})

describe('normalizeMemory', () => {
  it('必填校验、分类回落、global 清空 target', () => {
    expect(() => normalizeMemory({ scope: 'host', target: '', title: 'a', content: 'b', category: 'logs', source: 'ai' })).toThrow(/主机/)
    expect(() => normalizeMemory({ scope: 'group', target: '', title: 'a', content: 'b', category: 'logs', source: 'ai' })).toThrow(/分组/)
    expect(() => normalizeMemory({ scope: 'host', target: 'h', title: ' ', content: 'b', category: 'logs', source: 'ai' })).toThrow(/标题/)
    expect(() => normalizeMemory({ scope: 'host', target: 'h', title: 'a', content: '', category: 'logs', source: 'ai' })).toThrow(/内容/)
    const n = normalizeMemory({ scope: 'global', target: 'x', title: ' 标题 ', content: ' 内容 ', category: 'bad' as never, source: 'x' as never })
    expect(n).toEqual({ scope: 'global', target: '', title: '标题', content: '内容', category: 'other', source: 'manual' })
  })
})

describe('relevantCards / buildMemoryContext', () => {
  const cards = [
    card({ id: 'g1', scope: 'global', target: '', title: '全局', updatedAt: '2026-01-03T00:00:00Z' }),
    card({ id: 'h1old', target: 'h1', title: '旧', updatedAt: '2026-01-01T00:00:00Z' }),
    card({ id: 'h1new', target: 'h1', title: '新', updatedAt: '2026-01-05T00:00:00Z', category: 'logs' }),
    card({ id: 'grp', scope: 'group', target: 'web', title: '组' }),
    card({ id: 'other', target: 'h2', title: '别的主机' }),
    card({ id: 'grp2', scope: 'group', target: 'db', title: '别的组' }),
  ]
  const hosts = [{ hostKey: 'h1', label: 'web-1', group: 'web' }]
  it('主机 → 分组 → 全局，段内新的在前；无关主机 / 分组不选', () => {
    expect(relevantCards(cards, hosts).map((c) => c.id)).toEqual(['h1new', 'h1old', 'grp', 'g1'])
  })
  it('全局 / 本地卡总是带上；项目卡只带所属项目；未归类无主机也带本地和全局', () => {
    const cs = [
      card({ id: 'g', scope: 'global', target: '', title: '全局' }),
      card({ id: 'l', target: 'local', title: '本地' }),
      card({ id: 'p1', scope: 'project', target: 'prj_a', title: '项目A' }),
      card({ id: 'p2', scope: 'project', target: 'prj_b', title: '项目B' }),
      card({ id: 'h', target: 'h9', title: '别的主机' }),
    ]
    expect(relevantCards(cs, []).map((c) => c.id)).toEqual(['l', 'g'])
    expect(relevantCards(cs, [], 'prj_a').map((c) => c.id)).toEqual(['p1', 'l', 'g'])
  })
  it('注入文本带 id / 标题 / 归属 / 分类；没有相关卡返回空', () => {
    const t = buildMemoryContext(cards, hosts)
    expect(t).toContain('## 主机记忆库')
    expect(t).toContain('[h1new] 新（主机「web-1」 · 日志位置 · 2026-01-05）')
    expect(t).toContain('分组「web」')
    expect(t).not.toContain('别的主机')
    expect(buildMemoryContext(cards, [{ hostKey: 'h9', label: 'x' }])).toContain('全局')   // 全局卡总是相关
    expect(buildMemoryContext([card({ target: 'h2' })], hosts)).toBe('')
  })
  it('总长超限：整卡放不下就只列题名，正文不截断', () => {
    const big = Array.from({ length: 10 }, (_, i) => card({ id: `b${i}`, title: `大卡${i}`, content: 'x'.repeat(900), updatedAt: `2026-02-${String(10 + i)}T00:00:00Z` }))
    const t = buildMemoryContext(big, hosts, 4000)
    expect(t.length).toBeLessThan(4000 + 500)
    expect(t).toContain('[b9] 大卡9')        // 最新的展开
    expect(t).toMatch(/另有 \d+ 条因篇幅未展开/)
    // 放得下的长卡：正文必须完整（读不截断），不再出现「已截断」
    const one = buildMemoryContext([card({ content: 'y'.repeat(3000) })], hosts, 8000)
    expect(one).toContain('y'.repeat(3000))
    expect(one).not.toContain('已截断')
    // 放不下：一个字都不给，只列题名（避免模型把半截内容当成全部）
    const tooLong = buildMemoryContext([card({ content: 'z'.repeat(3000) })], hosts, 1000)
    expect(tooLong).not.toContain('z')
    expect(tooLong).toMatch(/另有 1 条因篇幅未展开/)
  })
})

describe('filterMemory', () => {
  const cards = [
    card({ id: 'a', title: 'Nginx 日志', content: '/var/log/nginx', category: 'logs', updatedAt: '2026-01-02T00:00:00Z' }),
    card({ id: 'b', title: '部署', content: 'docker compose up', category: 'deploy', target: 'h2' }),
    card({ id: 'c', scope: 'global', target: '', title: '值班', content: '找张三' }),
  ]
  it('按归属 / 分类 / 全文（多词全中，不分大小写）', () => {
    expect(filterMemory(cards, {}).map((c) => c.id)).toEqual(['a', 'b', 'c'])
    expect(filterMemory(cards, { scope: 'host', target: 'h2' }).map((c) => c.id)).toEqual(['b'])
    expect(filterMemory(cards, { scope: 'global' }).map((c) => c.id)).toEqual(['c'])
    expect(filterMemory(cards, { category: 'logs' }).map((c) => c.id)).toEqual(['a'])
    expect(filterMemory(cards, { q: 'NGINX var' }).map((c) => c.id)).toEqual(['a'])
    expect(filterMemory(cards, { q: 'nginx 张三' })).toEqual([])
  })
})
