import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdCompressSync } from 'node:zlib'
import { claudeAdapter } from './adapters/claude.js'
import { codexAdapter } from './adapters/codex.js'
import { ExternalSessionIndex } from './sessionIndex.js'

const fixtureRoot = (p: string) => fileURLToPath(new URL(`../fixtures/${p}`, import.meta.url))
const writeCodexJsonl = (records: Record<string, unknown>[]): string =>
  records.map((r) => JSON.stringify(r)).join('\n') + '\n'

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

  it('Codex 分页续写 rollout：按 history_base 拼接前缀、合并重复记录并保留原名', async () => {
    const dataDir = join(tmp, 'codex')
    const sessionsDir = join(dataDir, 'sessions', '2026', '12', '30')
    mkdirSync(sessionsDir, { recursive: true })
    const baseFile = join(sessionsDir, '2026-12-30T01-00-00-thread_link.jsonl')
    const contFile = join(sessionsDir, 'thread_link_2026-12-30T02-00-00.jsonl')
    const baseRecords = [
      {
        timestamp: '2026-01-05T03:00:00.000Z', ordinal: 0, type: 'session_meta',
        payload: { id: 'thread_link', cwd: '/fixture/codex-proj', history_mode: 'paginated' },
      },
      {
        timestamp: '2026-01-05T03:00:01.000Z', ordinal: 1, type: 'response_item',
        payload: { id: 'msg_1', type: 'message', role: 'user', content: [{ type: 'input_text', text: '第一条' }] },
      },
      {
        timestamp: '2026-01-05T03:00:02.000Z', ordinal: 2, type: 'response_item',
        payload: { id: 'msg_2', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '旧回答' }] },
      },
      {
        timestamp: '2026-01-05T03:00:03.000Z', ordinal: 3, type: 'response_item',
        payload: { id: 'msg_3', type: 'message', role: 'user', content: [{ type: 'input_text', text: '被回退的问题' }] },
      },
      {
        timestamp: '2026-01-05T03:00:04.000Z', ordinal: 4, type: 'response_item',
        payload: { id: 'msg_4', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '被回退的回答' }] },
      },
    ]
    const baseLines = baseRecords.map((x) => JSON.stringify(x))
    const baseText = baseLines.join('\n') + '\n'
    writeFileSync(baseFile, baseText)
    const prefixBytes = Buffer.byteLength(baseLines.slice(0, 3).join('\n') + '\n', 'utf8')
    const contRecords = [
      {
        timestamp: '2026-01-05T04:00:00.000Z', ordinal: 3, type: 'session_meta',
        payload: {
          id: 'thread_link', cwd: '/fixture/codex-proj', history_mode: 'paginated',
          history_base: { thread_id: 'thread_link', end_ordinal_exclusive: 3, end_byte_offset: prefixBytes },
        },
      },
      {
        timestamp: '2026-01-05T04:00:01.000Z', ordinal: 4, type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: { type: 'UserMessage', id: 'u_new', content: [{ type: 'text', text: '重新提问' }] },
        },
      },
      {
        timestamp: '2026-01-05T04:00:02.000Z', ordinal: 5, type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: { type: 'AgentMessage', id: 'a_new', content: [{ type: 'Text', text: '新回答' }] },
        },
      },
    ]
    writeFileSync(contFile, contRecords.map((x) => JSON.stringify(x)).join('\n') + '\n')
    const old = new Date('2026-01-05T03:00:00.000Z')
    const recent = new Date('2026-01-05T04:00:00.000Z')
    utimesSync(baseFile, old, old)
    utimesSync(contFile, recent, recent)

    const idx = new ExternalSessionIndex({
      platform: 'codex', adapter: codexAdapter, dataDir, cacheFile: join(tmp, 'cache', 'codex-link.json'),
    })
    try {
      const list = await idx.list()
      expect(list).toHaveLength(1)
      expect(list[0]).toMatchObject({ id: 'thread_link', title: '第一条', cwd: '/fixture/codex-proj' })
      const detail = await idx.getDetail('thread_link')
      expect(detail.title).toBe('第一条')
      expect(detail.items.map((x) => `${x.kind}:${x.text ?? ''}`)).toEqual([
        'user:第一条',
        'assistant:旧回答',
        'user:重新提问',
        'assistant:新回答',
      ])
      expect(detail.items.some((x) => (x.text ?? '').includes('被回退'))).toBe(false)
      expect(await idx.sourcePaths('thread_link')).toEqual([baseFile, contFile])
    } finally {
      idx.dispose()
    }
  })

  it('Codex 正式文件名回退续写 + zst 续页：按引用选叶子，不靠 mtime，按解码字节截断父页', async () => {
    const dataDir = join(tmp, 'codex')
    const sessionsDir = join(dataDir, 'sessions', '2026', '3', '1')
    mkdirSync(sessionsDir, { recursive: true })
    const thread = 'aaaaaaaa-1111-2222-3333-444444444444'
    const rollout2 = 'bbbbbbbb-5555-6666-7777-888888888888'
    const baseFile = join(sessionsDir, `rollout-2026-03-01T01-00-00-${thread}.jsonl`)
    const contFile = join(sessionsDir, `rollout-2026-03-01T02-00-00-${thread}_${rollout2}.jsonl.zst`)
    const baseRecords = [
      {
        timestamp: '2026-03-01T01:00:00.000Z', ordinal: 0, type: 'session_meta',
        payload: { id: thread, cwd: '/fixture/revert', model: 'gpt-5', history_mode: 'paginated' },
      },
      {
        timestamp: '2026-03-01T01:00:01.000Z', ordinal: 1, type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: '第一问' }] } },
      },
      {
        timestamp: '2026-03-01T01:00:02.000Z', ordinal: 2, type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'a1', content: [{ type: 'Text', text: '第一答' }] } },
      },
      {
        timestamp: '2026-03-01T01:00:03.000Z', ordinal: 3, type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'u_old', content: [{ type: 'text', text: '被回退的问题' }] } },
      },
      {
        timestamp: '2026-03-01T01:00:04.000Z', ordinal: 4, type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'a_old', content: [{ type: 'Text', text: '被回退的回答' }] } },
      },
    ]
    const baseLines = baseRecords.map((r) => JSON.stringify(r))
    writeFileSync(baseFile, baseLines.join('\n') + '\n')
    const prefixBytes = Buffer.byteLength(baseLines.slice(0, 3).join('\n') + '\n', 'utf8')
    const contText = writeCodexJsonl([
      {
        timestamp: '2026-03-01T02:00:00.000Z', ordinal: 3, type: 'session_meta',
        payload: {
          id: thread, cwd: '/fixture/revert', model: 'gpt-5', history_mode: 'paginated',
          history_base: { thread_id: thread, end_ordinal_exclusive: 3, end_byte_offset: prefixBytes },
        },
      },
      {
        timestamp: '2026-03-01T02:00:01.000Z', ordinal: 4, type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'u2', content: [{ type: 'text', text: '续写问题' }] } },
      },
      {
        timestamp: '2026-03-01T02:00:02.000Z', ordinal: 5, type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'a2', content: [{ type: 'Text', text: '续写回答' }] } },
      },
    ])
    writeFileSync(contFile, zstdCompressSync(Buffer.from(contText, 'utf8')))
    // 父页 mtime 更新（压缩时会保留/刷新时间），叶子仍应由 history_base 引用关系确定
    const parentTime = new Date('2026-03-02T00:00:00.000Z')
    const contTime = new Date('2026-03-01T02:00:00.000Z')
    utimesSync(baseFile, parentTime, parentTime)
    utimesSync(contFile, contTime, contTime)

    const idx = new ExternalSessionIndex({
      platform: 'codex', adapter: codexAdapter, dataDir, cacheFile: join(tmp, 'cache', 'codex-revert.json'),
    })
    try {
      const list = await idx.list()
      expect(list).toHaveLength(1)
      expect(list[0]).toMatchObject({ id: thread, title: '第一问', cwd: '/fixture/revert', model: 'gpt-5' })
      const detail = await idx.getDetail(thread)
      expect(detail.title).toBe('第一问')
      expect(detail.items.map((x) => `${x.kind}:${x.text ?? ''}`)).toEqual([
        'user:第一问',
        'assistant:第一答',
        'user:续写问题',
        'assistant:续写回答',
      ])
      expect(detail.items.some((x) => (x.text ?? '').includes('被回退'))).toBe(false)
      expect((await idx.sourcePaths(thread)).sort()).toEqual([baseFile, contFile].sort())
    } finally {
      idx.dispose()
    }
  })

  it('Codex 跨线程 fork：通过 allFiles 找到父 rollout 前缀并拼接子线程续写', async () => {
    const dataDir = join(tmp, 'codex')
    const sessionsDir = join(dataDir, 'sessions', '2026', '3', '2')
    mkdirSync(sessionsDir, { recursive: true })
    const parentId = 'cccccccc-1111-2222-3333-444444444444'
    const childId = 'dddddddd-5555-6666-7777-888888888888'
    const parentFile = join(sessionsDir, `rollout-2026-03-02T01-00-00-${parentId}.jsonl`)
    const childFile = join(sessionsDir, `rollout-2026-03-02T02-00-00-${childId}.jsonl`)
    const parentRecords = [
      {
        timestamp: '2026-03-02T01:00:00.000Z', ordinal: 0, type: 'session_meta',
        payload: { id: parentId, cwd: '/fixture/fork', history_mode: 'paginated' },
      },
      {
        timestamp: '2026-03-02T01:00:01.000Z', ordinal: 1, type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'u_p', content: [{ type: 'text', text: '父问题' }] } },
      },
      {
        timestamp: '2026-03-02T01:00:02.000Z', ordinal: 2, type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'a_p', content: [{ type: 'Text', text: '父回答' }] } },
      },
    ]
    const parentText = writeCodexJsonl(parentRecords)
    writeFileSync(parentFile, parentText)
    const parentBytes = Buffer.byteLength(parentText, 'utf8')
    writeFileSync(childFile, writeCodexJsonl([
      {
        timestamp: '2026-03-02T02:00:00.000Z', ordinal: 3, type: 'session_meta',
        payload: {
          id: childId, cwd: '/fixture/fork', history_mode: 'paginated', forked_from_id: parentId,
          history_base: { thread_id: parentId, end_ordinal_exclusive: 3, end_byte_offset: parentBytes },
        },
      },
      {
        timestamp: '2026-03-02T02:00:01.000Z', ordinal: 4, type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'u_c', content: [{ type: 'text', text: '子问题' }] } },
      },
      {
        timestamp: '2026-03-02T02:00:02.000Z', ordinal: 5, type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'a_c', content: [{ type: 'Text', text: '子回答' }] } },
      },
    ]))

    const idx = new ExternalSessionIndex({
      platform: 'codex', adapter: codexAdapter, dataDir, cacheFile: join(tmp, 'cache', 'codex-fork.json'),
    })
    try {
      const list = await idx.list()
      expect(list.map((s) => s.id).sort()).toEqual([parentId, childId].sort())
      const child = await idx.getDetail(childId)
      expect(child.items.map((x) => `${x.kind}:${x.text ?? ''}`)).toEqual([
        'user:父问题',
        'assistant:父回答',
        'user:子问题',
        'assistant:子回答',
      ])
      const parent = await idx.getDetail(parentId)
      expect(parent.items.map((x) => `${x.kind}:${x.text ?? ''}`)).toEqual([
        'user:父问题',
        'assistant:父回答',
      ])
    } finally {
      idx.dispose()
    }
  })

  it('Codex attached fork：父段被隐藏，并从子段 turn_aborted 之后开始展示', async () => {
    const dataDir = join(tmp, 'codex')
    const sessionsDir = join(dataDir, 'sessions', '2026', '3', '3')
    mkdirSync(sessionsDir, { recursive: true })
    const parentId = 'eeeeeeee-1111-2222-3333-444444444444'
    const childId = 'ffffffff-5555-6666-7777-888888888888'
    const parentFile = join(sessionsDir, `rollout-2026-03-03T01-00-00-${parentId}.jsonl`)
    const childFile = join(sessionsDir, `rollout-2026-03-03T02-00-00-${childId}.jsonl`)
    const parentText = writeCodexJsonl([
      {
        timestamp: '2026-03-03T01:00:00.000Z', ordinal: 0, type: 'session_meta',
        payload: { id: parentId, cwd: '/fixture/attached', history_mode: 'paginated' },
      },
      {
        timestamp: '2026-03-03T01:00:01.000Z', ordinal: 1, type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'u_p', content: [{ type: 'text', text: '父问题' }] } },
      },
      {
        timestamp: '2026-03-03T01:00:02.000Z', ordinal: 2, type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'a_p', content: [{ type: 'Text', text: '父回答' }] } },
      },
    ])
    writeFileSync(parentFile, parentText)
    const parentBytes = Buffer.byteLength(parentText, 'utf8')
    writeFileSync(childFile, writeCodexJsonl([
      {
        timestamp: '2026-03-03T02:00:00.000Z', ordinal: 3, type: 'session_meta',
        payload: {
          id: childId, cwd: '/fixture/attached', history_mode: 'paginated', forked_from_id: parentId,
          attached_thread: true, forked_from_ordinal_exclusive: 3,
          history_base: { thread_id: parentId, end_ordinal_exclusive: 3, end_byte_offset: parentBytes },
        },
      },
      {
        timestamp: '2026-03-03T02:00:01.000Z', ordinal: 4, type: 'event_msg',
        payload: { type: 'turn_aborted' },
      },
      {
        timestamp: '2026-03-03T02:00:02.000Z', ordinal: 5, type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'u_att', content: [{ type: 'text', text: '附体新问' }] } },
      },
      {
        timestamp: '2026-03-03T02:00:03.000Z', ordinal: 6, type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'a_att', content: [{ type: 'Text', text: '附体新答' }] } },
      },
    ]))

    const idx = new ExternalSessionIndex({
      platform: 'codex', adapter: codexAdapter, dataDir, cacheFile: join(tmp, 'cache', 'codex-attached.json'),
    })
    try {
      const list = await idx.list()
      expect(list.find((s) => s.id === childId)).toMatchObject({ title: '附体新问' })
      const child = await idx.getDetail(childId)
      expect(child.items.map((x) => `${x.kind}:${x.text ?? ''}`)).toEqual([
        'user:附体新问',
        'assistant:附体新答',
      ])
      expect(child.items.some((x) => (x.text ?? '').includes('父问题'))).toBe(false)
    } finally {
      idx.dispose()
    }
  })

  it('Codex 子代理 rollout 被隐藏出顶层列表，但父线程仍可解析', async () => {
    const dataDir = join(tmp, 'codex')
    const sessionsDir = join(dataDir, 'sessions', '2026', '3', '4')
    mkdirSync(sessionsDir, { recursive: true })
    const rootId = 'aaaaaaaa-1111-2222-3333-444444444444'
    const childId = 'bbbbbbbb-5555-6666-7777-888888888888'
    const rootFile = join(sessionsDir, `rollout-2026-03-04T01-00-00-${rootId}.jsonl`)
    const childFile = join(sessionsDir, `rollout-2026-03-04T01-00-05-${childId}.jsonl`)
    writeFileSync(rootFile, writeCodexJsonl([
      {
        timestamp: '2026-03-04T01:00:00.000Z', ordinal: 0, type: 'session_meta',
        payload: { id: rootId, cwd: '/fixture/sungrow', history_mode: 'paginated' },
      },
      {
        timestamp: '2026-03-04T01:00:01.000Z', ordinal: 1, type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'u_root', content: [{ type: 'text', text: '根会话问题' }] } },
      },
      {
        timestamp: '2026-03-04T01:00:02.000Z', ordinal: 2, type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'a_root', content: [{ type: 'Text', text: '根会话回答' }] } },
      },
    ]))
    writeFileSync(childFile, writeCodexJsonl([
      {
        timestamp: '2026-03-04T01:00:05.000Z', ordinal: 0, type: 'session_meta',
        payload: {
          id: childId, cwd: '/fixture/sungrow', history_mode: 'paginated',
          source: {
            subagent: {
              thread_spawn: {
                parent_thread_id: rootId, depth: 1,
                agent_path: '/root/toolchain', agent_role: 'worker',
              },
            },
          },
          thread_source: 'subagent',
          subagent_history_start_ordinal: 3,
        },
      },
      {
        timestamp: '2026-03-04T01:00:06.000Z', ordinal: 1, type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '根会话问题' }] },
      },
      {
        timestamp: '2026-03-04T01:00:07.000Z', ordinal: 2, type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: {
            type: 'SubAgentActivity', id: 'inherit_act', kind: 'completed',
            agentThreadId: 't_old', agentPath: '/root/old-worker',
          },
        },
      },
      {
        timestamp: '2026-03-04T01:00:08.000Z', ordinal: 3, type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'a_child', content: [{ type: 'Text', text: '子代理回答' }] } },
      },
    ]))

    const idx = new ExternalSessionIndex({
      platform: 'codex', adapter: codexAdapter, dataDir, cacheFile: join(tmp, 'cache', 'codex-subagent.json'),
    })
    try {
      const list = await idx.list()
      expect(list.map((s) => s.id)).toEqual([rootId])
      expect(list[0]).toMatchObject({ title: '根会话问题' })
      expect(list[0].isSubagent).toBeUndefined()
      const child = await idx.resolve(childId)
      expect(child).toMatchObject({ isSubagent: true, parentId: rootId, agentPath: '/root/toolchain' })
      const detail = await idx.getDetail(childId)
      expect(detail.items.map((x) => `${x.kind}:${x.text ?? ''}`)).toEqual(['assistant:子代理回答'])
    } finally {
      idx.dispose()
    }
  })

  it('Claude 子代理 JSONL 不参与索引，不会覆盖父会话内容', async () => {
    const dataDir = join(tmp, 'claude')
    const projDir = join(dataDir, 'projects', '-fixture-proj')
    const subDir = join(projDir, 'sess_parent', 'subagents')
    mkdirSync(subDir, { recursive: true })
    const parentFile = join(projDir, 'sess_parent.jsonl')
    const subFile = join(subDir, 'agent-a1.jsonl')
    const old = new Date('2026-03-05T01:00:00.000Z')
    const recent = new Date('2026-03-05T02:00:00.000Z')
    writeFileSync(parentFile, [
      {
        type: 'user', sessionId: 'sess_parent', cwd: '/fixture/proj',
        uuid: 'u1', timestamp: old.toISOString(),
        message: { role: 'user', content: '父会话问题' },
      },
      {
        type: 'assistant', sessionId: 'sess_parent', cwd: '/fixture/proj',
        uuid: 'a1', timestamp: old.toISOString(),
        message: { role: 'assistant', content: [{ type: 'text', text: '父会话回答' }] },
      },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n')
    writeFileSync(subFile, [
      {
        type: 'user', isSidechain: true, agentId: 'a1',
        sessionId: 'sess_parent', cwd: '/fixture/proj',
        uuid: 'su1', timestamp: recent.toISOString(),
        message: { role: 'user', content: '子代理内部内容' },
      },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n')
    utimesSync(parentFile, old, old)
    utimesSync(subFile, recent, recent)

    const idx = new ExternalSessionIndex({
      platform: 'claude', adapter: claudeAdapter, dataDir,
      cacheFile: join(tmp, 'cache', 'claude-subagent.json'),
    })
    try {
      const list = await idx.list()
      expect(list.map((s) => s.id)).toEqual(['sess_parent'])
      expect(list[0]).toMatchObject({ title: '父会话问题' })
      expect(await idx.sourcePaths('sess_parent')).toEqual([parentFile])
      const detail = await idx.getDetail('sess_parent')
      expect(detail.items.some((x) => x.text === '父会话问题')).toBe(true)
      expect(detail.items.some((x) => x.text === '父会话回答')).toBe(true)
      expect(detail.items.some((x) => x.text === '子代理内部内容')).toBe(false)
    } finally {
      idx.dispose()
    }
  })
})
