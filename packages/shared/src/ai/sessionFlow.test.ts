import { describe, expect, it } from 'vitest'
import { buildSessionFlow, splitTurns, type FlowInput } from './sessionFlow.js'

const user = (id: string, text: string, chips?: FlowInput['chips']): FlowInput => ({ id, kind: 'user_message', status: 'completed', text, chips })
const tool = (id: string, name: string, input?: unknown, status: FlowInput['status'] = 'completed'): FlowInput => ({ id, kind: 'tool_call', status, tool: { name, input } })
const msg = (id: string, text: string): FlowInput => ({ id, kind: 'agent_message', status: 'completed', text })

describe('buildSessionFlow', () => {
  it('一轮拆成三层：提问 / 工具与文字 / 产物', () => {
    const f = buildSessionFlow([
      user('u1', '写个页面'),
      tool('t1', 'write_file', { path: 'D:/app/index.html' }),
      tool('t2', 'exec_in_terminal', { command: 'pnpm dev\n--port 5199' }),
      msg('m1', '好了'),
    ])
    expect(f.turns).toBe(1)
    const stage = (s: number) => f.nodes.filter((n) => n.stage === s)
    expect(stage(0).map((n) => n.kind)).toEqual(['ask'])
    expect(stage(1).map((n) => n.label)).toEqual(['write', 'exec', 'AI 说明'])
    expect(stage(2).map((n) => n.label)).toEqual(['index.html'])
  })

  it('节点只放短名，完整命令进悬停与详情', () => {
    const f = buildSessionFlow([user('u', 'x'), tool('t', 'exec_in_terminal', { command: 'tail -100 app.log\nawk ...' })])
    const t = f.nodes.find((n) => n.kind === 'tool')!
    expect(t.label).toBe('exec')
    expect(t.title).toContain('exec_in_terminal')
    expect(t.title).toContain('tail -100 app.log')
    expect(t.title).not.toContain('awk')          // 只取首行
    expect(t.detail).toContain('tail -100 app.log')
  })

  it('提问携带的 chip 单独成点，ref 命中工具参数就连过去', () => {
    const f = buildSessionFlow([
      user('u', '看看这个', [{ kind: 'terminal', label: '本地 2', ref: 'term_ab12' }]),
      tool('t', 'exec_in_terminal', { command: 'ls', terminal_id: 'term_ab12' }),
    ])
    const chip = f.nodes.find((n) => n.kind === 'chip')!
    expect(chip.label).toBe('本地 2')
    expect(chip.stage).toBe(0)
    expect(f.edges.some((e) => e.from === chip.id && e.kind === 'chip')).toBe(true)
  })

  it('同一轮重复写同一个文件只出一个产物节点，两条写入线', () => {
    const f = buildSessionFlow([
      user('u', '改配置'),
      tool('t1', 'write_file', { path: '/etc/app.yml' }),
      tool('t2', 'write_file', { path: '/etc/app.yml' }),
    ])
    expect(f.nodes.filter((n) => n.kind === 'file')).toHaveLength(1)
    expect(f.edges.filter((e) => e.kind === 'write')).toHaveLength(2)
  })

  it('轮与轮之间：上一轮末尾连到下一轮提问，不再跨轮直连文件', () => {
    const f = buildSessionFlow([
      user('u1', '第一版'),
      tool('t1', 'write_file', { path: 'a.ts' }),
      user('u2', '改一下'),
      tool('t2', 'write_file', { path: 'a.ts' }),
    ])
    expect(f.turns).toBe(2)
    const next = f.edges.filter((e) => e.kind === 'next')
    expect(next).toHaveLength(1)
    expect(next[0].from).toBe('0-file-0')   // 第一轮的产物（id 用当轮序号唯一化）
    expect(next[0].to).toBe('u2-ask')       // 指向第二轮的提问
    // 同轮内重复写同一个文件仍然两条写入线
    expect(f.edges.filter((e) => e.kind === 'write').length).toBeGreaterThanOrEqual(2)
  })

  it('阶段 1 的每个工具都从提问直接连一条，工具之间不串联', () => {
    const f = buildSessionFlow([
      user('u', '跑三步'),
      tool('t1', 'exec_in_terminal', { command: 'a' }),
      tool('t2', 'exec_in_terminal', { command: 'b' }),
      tool('t3', 'exec_in_terminal', { command: 'c' }),
    ])
    const asks = f.edges.filter((e) => e.kind === 'ask')
    expect(asks.map((e) => e.to).sort()).toEqual(['t1-tool', 't2-tool', 't3-tool'])
    expect(asks.every((e) => e.from === 'u-ask')).toBe(true)
    // 工具与工具之间没有任何连线
    expect(f.edges.some((e) => e.from.endsWith('-tool') && e.to.endsWith('-tool'))).toBe(false)
  })

  it('同一轮不同目录、同 basename 的产物 id 不冲突', () => {
    const f = buildSessionFlow([
      user('u', '写两个 index.ts'),
      tool('t1', 'write_file', { path: 'a/index.ts' }),
      tool('t2', 'write_file', { path: 'b/index.ts' }),
    ])
    const files = f.nodes.filter((n) => n.kind === 'file')
    expect(files).toHaveLength(2)
    expect(new Set(files.map((n) => n.id)).size).toBe(2)
    expect(f.edges.filter((e) => e.kind === 'write')).toHaveLength(2)
  })

  it('splitTurns：有 turnId 时按 turnId 切轮，同轮追问不另起一轮', () => {
    const turns = splitTurns([
      { ...msg('m1', '答'), turnId: 't1' },
      { ...user('u1', '第一问'), turnId: 't1' },
      { ...user('u2', '追问'), turnId: 't1' },
      { ...msg('m2', '再答'), turnId: 't2' },
      { ...user('u3', '第二问'), turnId: 't2' },
    ])
    expect(turns).toHaveLength(2)
    expect(turns[0].map((x) => x.id)).toEqual(['m1', 'u1', 'u2'])
    expect(turns[1].map((x) => x.id)).toEqual(['m2', 'u3'])
  })

  it('同一文件跨轮再写：上一版产物到这一版拉 weak 边', () => {
    const f = buildSessionFlow([
      user('u1', '第一版'),
      tool('t1', 'write_file', { path: 'a.ts' }),
      user('u2', '改一下'),
      tool('t2', 'write_file', { path: 'a.ts' }),
    ])
    const weak = f.edges.filter((e) => e.kind === 'weak')
    expect(weak).toHaveLength(1)
    expect(weak[0].from).toBe('0-file-0')
    expect(weak[0].to).toBe('1-file-0')
  })

  it('一列超过上限折叠成「其余 +N」，原连线改指折叠节点', () => {
    const many = Array.from({ length: 12 }, (_, i) => tool(`t${i}`, 'exec_in_terminal', { command: `cmd ${i}` }))
    const f = buildSessionFlow([user('u', '跑一堆'), ...many], { colMax: 5 })
    const mid = f.nodes.filter((n) => n.stage === 1)
    expect(mid).toHaveLength(5)
    const more = mid.at(-1)!
    expect(more.label).toBe('其余工具')
    expect(more.count).toBe(8)          // 12 - (5-1) = 8
    expect(f.folded).toBe(7)            // 8 个里 1 个当代表，其余 7 个藏起来
    expect(f.edges.some((e) => e.to === more.id)).toBe(true)
  })

  it('失败的工具带 ok=false；没有提问时也能成型', () => {
    const f = buildSessionFlow([tool('t', 'exec_in_terminal', { command: 'x' }, 'failed')])
    expect(f.turns).toBe(1)
    expect(f.nodes.find((n) => n.kind === 'tool')!.ok).toBe(false)
    expect(f.nodes.some((n) => n.kind === 'ask')).toBe(true)
  })

  it('splitTurns：第一条不是提问的内容算进第 0 轮', () => {
    const turns = splitTurns([msg('m', '开场'), user('u', '问'), msg('m2', '答')])
    expect(turns).toHaveLength(2)
    expect(turns[0]).toHaveLength(1)
    expect(turns[1]).toHaveLength(2)
  })

  it('MCP 工具名去掉命名空间前缀后截断', () => {
    const f = buildSessionFlow([user('u', 'x'), tool('t', 'mcp__github__create_issue', {})])
    expect(f.nodes.find((n) => n.kind === 'tool')!.label).toBe('create_issue'.slice(0, 12))
  })
})

describe('buildSessionFlow 窗口化', () => {
  // 造 10 轮，每轮一问一答
  const many = (n: number): FlowInput[] =>
    Array.from({ length: n }, (_, i) => [user(`u${i}`, `第 ${i} 问`), msg(`m${i}`, `第 ${i} 答`)]).flat()

  it('默认画全部轮次；totalTurns 与 from 正确', () => {
    const f = buildSessionFlow(many(10))
    expect(f.totalTurns).toBe(10)
    expect(f.turns).toBe(10)
    expect(f.from).toBe(0)
    expect(f.nodes.some((n) => n.id === 'more-earlier')).toBe(false)
  })

  it('指定 size 时默认贴到末尾（最新几轮），不再生成「更早的 N 轮」节点', () => {
    const f = buildSessionFlow(many(10), { size: 3 })
    expect(f.turns).toBe(3)
    expect(f.from).toBe(7)
    expect(f.totalTurns).toBe(10)
    // 翻页改由顶部导航负责，图上不再插「更早」节点
    expect(f.nodes.some((n) => n.id === 'more-earlier')).toBe(false)
    expect(f.nodes.filter((n) => n.kind === 'ask')).toHaveLength(3)
  })

  it('显式 from 取窗口中间一段', () => {
    const f = buildSessionFlow(many(10), { from: 2, size: 3 })
    expect(f.from).toBe(2)
    expect(f.turns).toBe(3)
    // 窗口内的提问是第 3/4/5 轮（0 起 2/3/4）
    const asks = f.nodes.filter((n) => n.kind === 'ask').map((n) => n.detail)
    expect(asks).toEqual(['第 2 问', '第 3 问', '第 4 问'])
  })

  it('from 越界会被夹到最大值；from=0 时没有「更早」节点', () => {
    const f = buildSessionFlow(many(10), { from: 99, size: 4 })
    expect(f.from).toBe(6)
    expect(f.turns).toBe(4)
    const g = buildSessionFlow(many(10), { from: 0, size: 4 })
    expect(g.from).toBe(0)
    expect(g.nodes.some((n) => n.id === 'more-earlier')).toBe(false)
  })

  it('轮数少于一屏时全部显示，不加「更早」节点', () => {
    const f = buildSessionFlow(many(2), { size: 8 })
    expect(f.turns).toBe(2)
    expect(f.from).toBe(0)
    expect(f.nodes.filter((n) => n.kind === 'ask')).toHaveLength(2)
  })
})
