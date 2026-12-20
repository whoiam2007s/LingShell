import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProjectMeta, SessionMeta } from '@lingshell/shared'
import { registerProject, type ProjectIpcDeps } from './register.js'

let dir: string
afterEach(() => { if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true }) })

type Handler = (e: unknown, ...a: unknown[]) => unknown

function setup(seed: { projects?: ProjectMeta[]; sessions?: SessionMeta[] } = {}) {
  const handlers = new Map<string, Handler>()
  const projects = [...(seed.projects ?? [])]
  const sessions = [...(seed.sessions ?? [])]
  const deps: ProjectIpcDeps = {
    handle: (ch, fn) => { handlers.set(ch, fn) },
    store: {
      list: () => projects,
      get: (id) => projects.find((p) => p.id === id),
      upsert: (m) => { const i = projects.findIndex((p) => p.id === m.id); if (i >= 0) projects[i] = m; else projects.push(m) },
      remove: (id) => { const i = projects.findIndex((p) => p.id === id); if (i >= 0) projects.splice(i, 1) },
      touch: (id, at) => { const p = projects.find((x) => x.id === id); if (p) p.lastActiveAt = at },
    },
    progress: { recent: () => [], clear: () => {} },
    sessions: { list: () => sessions, upsert: (m) => { const i = sessions.findIndex((s) => s.id === m.id); if (i >= 0) sessions[i] = m } },
    now: () => new Date('2026-12-13T00:00:00.000Z'),
  }
  const api = registerProject(deps)
  return { call: (ch: string, ...a: unknown[]) => handlers.get(ch)!(null, ...a), projects, sessions, api }
}

const session = (id: string, projectId?: string): SessionMeta =>
  ({ id, title: id, threadId: `t_${id}`, createdAt: '0', lastActiveAt: '0', workDir: `D:\\work\\${id}`, ...(projectId ? { projectId } : {}) })

describe('registerProject', () => {
  it('create：名称与主目录必填，主目录必须存在', () => {
    dir = mkdtempSync(join(tmpdir(), 'prj-ipc-'))
    const { call } = setup()
    expect(() => call('project:create', { name: '', rootDir: dir })).toThrow()
    expect(() => call('project:create', { name: 'x', rootDir: join(dir, 'nope') })).toThrow()
    const p = call('project:create', { name: ' 灵壳 ', rootDir: dir }) as ProjectMeta
    expect(p.name).toBe('灵壳')
    expect(p.id).toMatch(/^prj_/)
    expect(p.extraDirs).toEqual([])
  })

  it('create：关联目录去重、排除主目录、相对路径忽略、不存在的仍登记', () => {
    dir = mkdtempSync(join(tmpdir(), 'prj-ipc-'))
    const other = join(dir, 'docs'); mkdirSync(other)
    const { call } = setup()
    const p = call('project:create', { name: 'x', rootDir: dir, extraDirs: [other, other, dir, 'relative/path', join(dir, 'gone')] }) as ProjectMeta
    expect(p.extraDirs).toEqual([other, join(dir, 'gone')])
  })

  it('list：带会话数', () => {
    dir = mkdtempSync(join(tmpdir(), 'prj-ipc-'))
    const { call, projects } = setup({
      projects: [{ id: 'prj_a', name: 'A', rootDir: dir, createdAt: '0', lastActiveAt: '0' }],
      sessions: [session('s1', 'prj_a'), session('s2', 'prj_a'), session('s3')],
    })
    const list = call('project:list') as { id: string; sessionCount: number }[]
    expect(list).toHaveLength(1)
    expect(list[0].sessionCount).toBe(2)
    expect(projects).toHaveLength(1)
  })

  it('remove：会话只清归属、不删会话，工作目录不变', () => {
    dir = mkdtempSync(join(tmpdir(), 'prj-ipc-'))
    const { call, sessions, projects } = setup({
      projects: [{ id: 'prj_a', name: 'A', rootDir: dir, createdAt: '0', lastActiveAt: '0' }],
      sessions: [{ ...session('s1', 'prj_a'), sortOrder: 1 }, { ...session('s2', 'prj_a'), sortOrder: 2 }],
    })
    call('project:remove', 'prj_a')
    expect(projects).toHaveLength(0)
    expect(sessions).toHaveLength(2)
    expect(sessions.every((s) => s.projectId === undefined)).toBe(true)
    expect(sessions.every((s) => s.sortOrder === undefined)).toBe(true)
    expect(sessions[0].workDir).toBe('D:\\work\\s1')
  })

  it('setSessionProject：只改归属，不动 workDir；项目不存在报错', () => {
    dir = mkdtempSync(join(tmpdir(), 'prj-ipc-'))
    const { call, sessions } = setup({
      projects: [{ id: 'prj_a', name: 'A', rootDir: dir, createdAt: '0', lastActiveAt: '0' }],
      sessions: [session('s1')],
    })
    call('project:setSessionProject', 's1', 'prj_a')
    expect(sessions[0].projectId).toBe('prj_a')
    expect(sessions[0].workDir).toBe('D:\\work\\s1')
    expect(() => call('project:setSessionProject', 's1', 'prj_nope')).toThrow()
    call('project:setSessionProject', 's1', null)
    expect(sessions[0].projectId).toBeUndefined()
  })
})
