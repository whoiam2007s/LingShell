import { describe, it, expect } from 'vitest'
import { ACTIVITY_TARGET_MAX, buildActivityDigest, toActivity } from './project.js'
import type { ProjectActivity } from '../protocol/types.js'

const act = (over: Partial<ProjectActivity> = {}): ProjectActivity =>
  ({ at: '2026-12-13T00:00:00Z', sessionId: 's1', kind: 'exec', target: 'pnpm test', ok: true, ...over })

describe('toActivity', () => {
  it('写文件 / 执行命令各记一条', () => {
    expect(toActivity({ tool: 'write_file', args: { path: 'D:\\a.ts' }, ok: true, sessionId: 's1' }))
      .toMatchObject({ kind: 'write', target: 'D:\\a.ts', ok: true, sessionId: 's1' })
    expect(toActivity({ tool: 'exec_in_terminal', args: { command: 'pnpm test' }, ok: false, sessionId: 's1' }))
      .toMatchObject({ kind: 'exec', target: 'pnpm test', ok: false })
  })
  it('读文件 / 搜索 / 其他工具不记', () => {
    expect(toActivity({ tool: 'read_file', args: { path: 'D:\\a.ts' }, ok: true })).toBeUndefined()
    expect(toActivity({ tool: 'search_project_history', args: { q: 'x' }, ok: true })).toBeUndefined()
  })
  it('缺目标不记；超长命令截断', () => {
    expect(toActivity({ tool: 'exec_in_terminal', args: {}, ok: true })).toBeUndefined()
    const long = toActivity({ tool: 'exec_in_terminal', args: { command: 'x'.repeat(500) }, ok: true })
    expect(long?.target).toHaveLength(ACTIVITY_TARGET_MAX)
  })
  it('写文件接受 file_path 别名', () => {
    expect(toActivity({ tool: 'write_file', args: { file_path: '/tmp/a' }, ok: true })?.target).toBe('/tmp/a')
  })
})

describe('buildActivityDigest', () => {
  it('空列表返回空串', () => {
    expect(buildActivityDigest([])).toBe('')
  })
  it('列出谁改了什么 / 执行了什么，失败带标记', () => {
    const out = buildActivityDigest([
      act({ sessionTitle: '修构建', kind: 'write', target: 'src/a.ts' }),
      act({ sessionId: 's2', target: 'pnpm test', ok: false }),
    ])
    expect(out).toContain('项目最近进展')
    expect(out).toContain('「修构建」改了 src/a.ts')
    expect(out).toContain('执行了 pnpm test（失败）')
  })
  it('超长时省略并给条数', () => {
    const many = Array.from({ length: 60 }, (_, i) => act({ target: `cmd-${i}-${'x'.repeat(40)}` }))
    const out = buildActivityDigest(many, 300)
    expect(out).toContain('未展开')
    expect(out.length).toBeLessThan(600)
  })
})
