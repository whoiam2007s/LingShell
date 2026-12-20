import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectProgressStore } from './ProjectProgressStore.js'

let dir: string
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

describe('ProjectProgressStore', () => {
  it('按项目隔离、扁平文件、索引短摘要、按分支索引与清空', () => {
    dir = mkdtempSync(join(tmpdir(), 'progress-'))
    const store = new ProjectProgressStore(dir)
    const longSummary = `修复完成：${'x'.repeat(200)}`
    store.append('prj_a', { sessionId: 's1', sessionTitle: '修 bug', branch: 'feat/x', workDir: 'D:\\w', prompt: '第一问', summary: longSummary, at: '2026-12-19T10:00:00Z' })
    store.append('prj_a', { sessionId: 's2', sessionTitle: '写文档', branch: 'main', summary: '第二轮总结 B', at: '2026-12-19T11:00:00Z' })
    store.append('prj_b', { sessionId: 's3', sessionTitle: '别的项目', branch: 'main', summary: '别的项目总结', at: '2026-12-19T12:00:00Z' })

    expect(store.recent('prj_a', 10).map((p) => p.sessionId)).toEqual(['s2', 's1'])
    expect(store.recent('prj_a', 10)[1]?.file).toBe('s1.md')

    const pdir = store.dirOf('prj_a')
    expect(readdirSync(pdir).sort()).toEqual(['BY_BRANCH.md', 'INDEX.md', 'entries.json', 's1.md', 's2.md'])
    const index = readFileSync(join(pdir, 'INDEX.md'), 'utf8')
    expect(index).toContain('s1.md')
    expect(index).toContain('feat/x')
    expect(index).not.toContain('x'.repeat(100))   // 索引只放截短摘要
    expect(readFileSync(join(pdir, 's1.md'), 'utf8')).toContain('x'.repeat(200))   // 详情保留完整摘要
    const branches = readFileSync(join(pdir, 'BY_BRANCH.md'), 'utf8')
    expect(branches).toContain('feat/x')
    expect(branches).toContain('main')
    expect(store.promptText('prj_a')).toContain('INDEX.md')
    expect(store.promptText('prj_b')).not.toContain('修 bug')

    store.clear('prj_a')
    expect(store.recent('prj_a', 10)).toEqual([])
    expect(store.recent('prj_b', 10)).toHaveLength(1)
  })
})
