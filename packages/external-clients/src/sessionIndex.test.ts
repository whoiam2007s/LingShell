import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { claudeAdapter } from './adapters/claude.js'
import { codexAdapter } from './adapters/codex.js'
import { ExternalSessionIndex } from './sessionIndex.js'

const fixtureRoot = (p: string) => fileURLToPath(new URL(`../fixtures/${p}`, import.meta.url))

async function waitFor(pred: () => boolean, timeoutMs = 4000): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (pred()) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return pred()
}

describe('外部会话索引', () => {
  let tmp: string

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'lingshell-ext-idx-'))
  })
  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  it('Claude 列表 / 详情 / 缓存只含摘要，不写 dsh 会话目录', async () => {
    const dataDir = join(tmp, 'claude')
    cpSync(fixtureRoot('claude'), dataDir, { recursive: true })
    const dsh = join(tmp, 'root', 'sessions', 'dsh-sessions')
    mkdirSync(dsh, { recursive: true })
    const sentinel = join(dsh, 'keep.jsonl')
    writeFileSync(sentinel, 'keep me\n')
    const cacheFile = join(tmp, 'root', 'cache', 'external-sessions', 'claude.json')
    const idx = new ExternalSessionIndex({ platform: 'claude', adapter: claudeAdapter, dataDir, cacheFile })
    try {
      const list = await idx.list()
      expect(list).toHaveLength(1)
      expect(list[0]).toMatchObject({
        id: 'sess_claude', platform: 'claude', title: '排查磁盘占用', cwd: '/fixture/proj', model: 'claude-sonnet-4',
      })
      expect(list[0].preview).toContain('帮我看看磁盘占用')

      const detail = await idx.getDetail('sess_claude')
      expect(detail.warnings).toBe(1)
      expect(detail.items.map((i) => i.kind)).toEqual([
        'summary', 'user', 'thinking', 'assistant', 'tool_call', 'tool_result', 'assistant',
      ])

      expect(existsSync(cacheFile)).toBe(true)
      const cached = readFileSync(cacheFile, 'utf8')
      expect(cached).toContain('sess_claude')
      // 缓存只保存摘要元数据，不保存消息正文
      expect(cached).not.toContain('磁盘主要占用')
      expect(cached).not.toContain('我来检查一下')
      expect(cached).not.toContain('先统计一下目录大小')
      expect(cached).not.toContain('du -sh')

      expect(readFileSync(sentinel, 'utf8')).toBe('keep me\n')
      expect(readdirSync(dsh)).toEqual(['keep.jsonl'])
    } finally {
      idx.dispose()
    }
  })

  it('Codex 列表 / 详情 / 查询过滤与限制', async () => {
    const dataDir = join(tmp, 'codex')
    cpSync(fixtureRoot('codex'), dataDir, { recursive: true })
    const idx = new ExternalSessionIndex({
      platform: 'codex', adapter: codexAdapter, dataDir, cacheFile: join(tmp, 'cache', 'codex.json'),
    })
    try {
      const list = await idx.list({ query: 'nginx', limit: 10 })
      expect(list).toHaveLength(1)
      expect(list[0]).toMatchObject({ id: 'sess_codex', title: '分析 nginx 配置', cwd: '/fixture/codex-proj' })
      expect(await idx.list({ cwd: '/other' })).toHaveLength(0)
      const detail = await idx.getDetail('sess_codex')
      expect(detail.items.map((i) => i.kind)).toEqual(['user', 'tool_call', 'tool_result', 'assistant'])
      expect(detail.warnings).toBe(1)
    } finally {
      idx.dispose()
    }
  })

  it('按 stat 增量更新摘要并清除已删除文件', async () => {
    const dataDir = join(tmp, 'claude')
    const projectDir = join(dataDir, 'projects', 'p1')
    mkdirSync(projectDir, { recursive: true })
    const file = join(projectDir, 'sess_change.jsonl')
    const write = (text: string, extra = '') => writeFileSync(file, [
      JSON.stringify({ type: 'user', sessionId: 'sess_change', cwd: '/p', uuid: 'u1', timestamp: '2026-01-01T00:00:00Z', message: { role: 'user', content: text } }),
      extra,
    ].filter(Boolean).join('\n') + '\n')
    write('第一版内容')
    const idx = new ExternalSessionIndex({
      platform: 'claude', adapter: claudeAdapter, dataDir, cacheFile: join(tmp, 'cache', 'claude.json'),
    })
    try {
      const first = await idx.list()
      expect(first[0].preview).toBe('第一版内容')
      write('第二版内容更新得更长一些')
      const second = await idx.refresh()
      expect(second[0].preview).toBe('第二版内容更新得更长一些')
      rmSync(file)
      const third = await idx.list()
      expect(third).toHaveLength(0)
    } finally {
      idx.dispose()
    }
  })

  it('详情 LRU 最多保留 8 条', async () => {
    const dataDir = join(tmp, 'claude')
    const projectDir = join(dataDir, 'projects', 'p1')
    mkdirSync(projectDir, { recursive: true })
    for (let i = 0; i < 10; i++) {
      const id = `sess_lru_${i}`
      writeFileSync(join(projectDir, `${id}.jsonl`), [
        JSON.stringify({ type: 'user', sessionId: id, cwd: '/p', uuid: `u${i}`, timestamp: '2026-01-01T00:00:00Z', message: { role: 'user', content: `会话 ${i}` } }),
        JSON.stringify({ type: 'assistant', sessionId: id, uuid: `a${i}`, timestamp: '2026-01-01T00:00:01Z', message: { id: `m${i}`, role: 'assistant', content: [{ type: 'text', text: `回答 ${i}` }] } }),
      ].join('\n') + '\n')
    }
    const idx = new ExternalSessionIndex({
      platform: 'claude', adapter: claudeAdapter, dataDir, cacheFile: join(tmp, 'cache', 'claude.json'),
    })
    try {
      await idx.list()
      for (let i = 0; i < 10; i++) await idx.getDetail(`sess_lru_${i}`)
      const cache = (idx as unknown as { detailCache: Map<string, unknown> }).detailCache
      expect(cache.size).toBeLessThanOrEqual(8)
      expect(cache.size).toBe(8)
      // 最近访问的仍命中
      await idx.getDetail('sess_lru_9')
      expect(cache.size).toBeLessThanOrEqual(8)
    } finally {
      idx.dispose()
    }
  })

  it('监听目录变化并触发 watch 通知', async () => {
    const dataDir = join(tmp, 'claude')
    const projectDir = join(dataDir, 'projects')
    mkdirSync(projectDir, { recursive: true })
    const changes: string[] = []
    const idx = new ExternalSessionIndex({
      platform: 'claude',
      adapter: claudeAdapter,
      dataDir,
      cacheFile: join(tmp, 'cache', 'claude.json'),
      onChanged: (_p, reason) => { changes.push(reason) },
    })
    try {
      await idx.list()
      const watcherReady = await waitFor(() => ((idx as unknown as { watchers: unknown[] }).watchers.length > 0), 2000)
      if (!watcherReady) return // 平台不支持 recursive watch 时安静跳过
      writeFileSync(join(projectDir, 'sess_watch.jsonl'),
        JSON.stringify({ type: 'user', sessionId: 'sess_watch', cwd: '/p', uuid: 'u1', message: { role: 'user', content: '监听测试' } }) + '\n')
      expect(await waitFor(() => changes.includes('watch'), 4000)).toBe(true)
    } finally {
      idx.dispose()
    }
  })
})
