import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectStore } from './ProjectStore.js'

let dir: string
afterEach(() => { if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true }) })
const proj = (id: string, t = '0', extra: Record<string, unknown> = {}) =>
  ({ id, name: id, rootDir: `D:\\work\\${id}`, createdAt: t, lastActiveAt: t, ...extra })

describe('ProjectStore', () => {
  it('upsert + list 倒序(lastActiveAt)', () => {
    dir = mkdtempSync(join(tmpdir(), 'prj-'))
    const s = new ProjectStore(dir)
    s.upsert(proj('a', '2026-01-01'))
    s.upsert(proj('b', '2026-01-02'))
    expect(s.list().map((m) => m.id)).toEqual(['b', 'a'])
  })
  it('置顶排在最前', () => {
    dir = mkdtempSync(join(tmpdir(), 'prj-'))
    const s = new ProjectStore(dir)
    s.upsert(proj('new', '2026-01-03'))
    s.upsert(proj('pin', '2026-01-01', { pinned: true }))
    expect(s.list().map((m) => m.id)).toEqual(['pin', 'new'])
  })
  it('upsert 同 id 更新；get 取单个', () => {
    dir = mkdtempSync(join(tmpdir(), 'prj-'))
    const s = new ProjectStore(dir)
    s.upsert(proj('a'))
    s.upsert({ ...proj('a'), name: '改名' })
    expect(s.list()).toHaveLength(1)
    expect(s.get('a')?.name).toBe('改名')
  })
  it('extraDirs 往返 + 缺省按空数组', () => {
    dir = mkdtempSync(join(tmpdir(), 'prj-'))
    const s = new ProjectStore(dir)
    s.upsert(proj('a', '0', { extraDirs: ['D:\\docs', 'D:\\shared'] }))
    expect(s.list()[0].extraDirs).toEqual(['D:\\docs', 'D:\\shared'])
    s.upsert(proj('b'))
    expect(s.list().find((p) => p.id === 'b')?.extraDirs).toEqual([])
  })
  it('remove', () => {
    dir = mkdtempSync(join(tmpdir(), 'prj-'))
    const s = new ProjectStore(dir)
    s.upsert(proj('a')); s.remove('a')
    expect(s.list()).toHaveLength(0)
  })
  it('touch 更新 lastActiveAt 影响排序', () => {
    dir = mkdtempSync(join(tmpdir(), 'prj-'))
    const s = new ProjectStore(dir)
    s.upsert(proj('a', '2026-01-01')); s.upsert(proj('b', '2026-01-02'))
    s.touch('a', '2026-01-03')
    expect(s.list().map((m) => m.id)).toEqual(['a', 'b'])
  })
  it('损坏/不存在返回空', () => {
    dir = mkdtempSync(join(tmpdir(), 'prj-'))
    const s = new ProjectStore(join(dir, 'nope'))
    expect(s.list()).toEqual([])
  })
  it('坏记录（缺 id / 缺 rootDir / null）不影响其余项目', () => {
    dir = mkdtempSync(join(tmpdir(), 'prj-'))
    writeFileSync(join(dir, 'projects.json'), JSON.stringify([
      null,
      { name: '没 id', rootDir: 'D:\\x' },
      { id: 'noRoot', name: '没目录' },
      proj('ok', '2026-01-02'),
    ]))
    const s = new ProjectStore(dir)
    expect(s.list().map((m) => m.id)).toEqual(['ok'])
  })
})
