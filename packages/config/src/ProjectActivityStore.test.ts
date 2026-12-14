import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync, writeFileSync, mkdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectActivityStore } from './ProjectActivityStore.js'
import type { ProjectActivity } from '@lingshell/shared'

let dir: string
afterEach(() => { if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true }) })
const act = (i: number): ProjectActivity => ({ at: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z`, sessionId: `s${i}`, kind: 'write', target: `D:\\work\\f${i}.ts`, ok: true })
const fileOf = (d: string, id: string) => join(d, 'projects', id, 'activity.jsonl')

describe('ProjectActivityStore', () => {
  it('append 后 recent 新的在前', () => {
    dir = mkdtempSync(join(tmpdir(), 'act-'))
    const s = new ProjectActivityStore(dir)
    s.append('prj_a', act(1))
    s.append('prj_a', act(2))
    expect(s.recent('prj_a').map((e) => e.target)).toEqual(['D:\\work\\f2.ts', 'D:\\work\\f1.ts'])
    expect(s.recent('prj_a', 1)).toHaveLength(1)
  })
  it('不同项目互不影响；不存在的项目返回空', () => {
    dir = mkdtempSync(join(tmpdir(), 'act-'))
    const s = new ProjectActivityStore(dir)
    s.append('prj_a', act(1))
    expect(s.recent('prj_b')).toEqual([])
  })
  it('坏行 / 半截行跳过，不抛错', () => {
    dir = mkdtempSync(join(tmpdir(), 'act-'))
    mkdirSync(join(dir, 'projects', 'prj_a'), { recursive: true })
    writeFileSync(fileOf(dir, 'prj_a'), `${JSON.stringify(act(1))}\n{半截\nnull\n${JSON.stringify(act(2))}\n`)
    const s = new ProjectActivityStore(dir)
    expect(s.recent('prj_a').map((e) => e.target)).toEqual(['D:\\work\\f2.ts', 'D:\\work\\f1.ts'])
  })
  it('clear 清空', () => {
    dir = mkdtempSync(join(tmpdir(), 'act-'))
    const s = new ProjectActivityStore(dir)
    s.append('prj_a', act(1))
    s.clear('prj_a')
    expect(s.recent('prj_a')).toEqual([])
  })
  it('同一个项目 id 里带路径字符也不会写出目录', () => {
    dir = mkdtempSync(join(tmpdir(), 'act-'))
    const s = new ProjectActivityStore(dir)
    s.append('../evil', act(1))
    expect(existsSync(join(dir, 'projects', '___evil', 'activity.jsonl'))).toBe(true)
    expect(existsSync(join(dir, 'evil'))).toBe(false)
  })
  it('超过大小上限时滚成最近若干条（文件不超 2MB）', () => {
    dir = mkdtempSync(join(tmpdir(), 'act-'))
    const s = new ProjectActivityStore(dir)
    const big = 'x'.repeat(4000)
    for (let i = 0; i < 600; i++) s.append('prj_a', { ...act(0), target: `${i}:${big}` })
    expect(statSync(fileOf(dir, 'prj_a')).size).toBeLessThanOrEqual(2 * 1024 * 1024)
    const list = s.recent('prj_a', 600)
    expect(list.length).toBeLessThan(600)          // 滚过：旧记录被淘汰
    expect(list.length).toBeGreaterThan(400)
    expect(list[0].target.startsWith('599:')).toBe(true)   // 最新的留下
  })
})
