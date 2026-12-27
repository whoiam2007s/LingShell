import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { claudeAdapter } from './claude.js'
import { codexAdapter } from './codex.js'
import type { OutputParseState } from './types.js'

const fixture = (p: string) => fileURLToPath(new URL(`../../fixtures/${p}`, import.meta.url))

describe('Claude Code 适配器', () => {
  it('有界读头部生成摘要（跳过消息正文）', async () => {
    const s = await claudeAdapter.readSummary(fixture('claude/projects/-fixture-proj/sess_claude.jsonl'), 'fallback-id', 123, 100)
    expect(s.id).toBe('sess_claude')
    expect(s.title).toBe('排查磁盘占用')
    expect(s.cwd).toBe('/fixture/proj')
    expect(s.model).toBe('claude-sonnet-4')
    expect(s.preview).toContain('帮我看看磁盘占用')
    expect(s.createdAt).toBe(Date.parse('2026-01-02T03:04:05.000Z'))
  })

  it('流式解析详情并容忍坏行、汇总 usage', async () => {
    const d = await claudeAdapter.parseDetail(fixture('claude/projects/-fixture-proj/sess_claude.jsonl'))
    expect(d.id).toBe('sess_claude')
    expect(d.cwd).toBe('/fixture/proj')
    expect(d.model).toBe('claude-sonnet-4')
    expect(d.warnings).toBe(1)
    expect(d.items.map((x) => x.kind)).toEqual([
      'summary', 'user', 'thinking', 'assistant', 'tool_call', 'tool_result', 'assistant',
    ])
    expect(d.items.find((x) => x.kind === 'tool_call')).toMatchObject({ name: 'Bash', input: { command: 'du -sh *' } })
    expect(d.items.find((x) => x.kind === 'tool_result')?.output).toBe('12M dist')
    expect(d.usage).toEqual({ inputTokens: 200, outputTokens: 50, cacheReadTokens: 5 })
  })

  it('解析 stream-json 输出与灵壳结构化事件', () => {
    const state: OutputParseState = { textSeen: false }
    const init = claudeAdapter.parseOutputLine(
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess_stream', cwd: '/tmp/x', model: 'claude-x' }),
      state,
    )
    expect(init).toEqual([{ type: 'meta', sessionId: 'sess_stream', cwd: '/tmp/x', model: 'claude-x' }])
    const delta = claudeAdapter.parseOutputLine(
      JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '你好' } } }),
      state,
    )
    expect(delta).toEqual([{ type: 'delta', kind: 'assistant', itemId: 'claude:1', text: '你好' }])
    const item = claudeAdapter.parseOutputLine(
      JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls' } }] } }),
      state,
    )
    expect(item[0]).toMatchObject({ type: 'item', item: { kind: 'tool_call', name: 'Bash', id: 'tu1' } })
    const err = claudeAdapter.parseOutputLine(
      JSON.stringify({ type: 'result', is_error: true, result: 'rate limited', session_id: 'sess_stream' }),
      state,
    )
    expect(state.errorSeen).toBe(true)
    expect(state.errorMessage).toBe('rate limited')
    expect(err.some((e) => e.type === 'meta')).toBe(true)

    const ctrlState: OutputParseState = { textSeen: false }
    const ctrl = claudeAdapter.parseOutputLine(
      JSON.stringify({ type: 'lingshell.interaction', interaction: { id: 'i1', kind: 'permission', title: '确认', tool: 'bash', risk: 'high' } }),
      ctrlState,
    )
    expect(ctrl[0]).toMatchObject({ type: 'interaction', interaction: { id: 'i1', kind: 'permission', risk: 'high' } })
    const qNoOptions = claudeAdapter.parseOutputLine(
      JSON.stringify({ type: 'lingshell.interaction', interaction: { id: 'q1', kind: 'question', title: '需要回答' } }),
      ctrlState,
    )
    expect(qNoOptions[0]).toMatchObject({ type: 'interaction', interaction: { allowFreeText: true } })
    const ctrlMeta = claudeAdapter.parseOutputLine(JSON.stringify({ type: 'lingshell.meta', sessionId: 'sess_meta' }), ctrlState)
    expect(ctrlMeta).toEqual([{ type: 'meta', sessionId: 'sess_meta' }])
    expect(ctrlState.sessionId).toBe('sess_meta')
  })

  it('stream_event 跨消息使用消息 id 区分内容块', () => {
    const state: OutputParseState = { textSeen: false }
    claudeAdapter.parseOutputLine(JSON.stringify({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_a' } } }), state)
    const a = claudeAdapter.parseOutputLine(
      JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'A' } } }),
      state,
    )
    claudeAdapter.parseOutputLine(JSON.stringify({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_b' } } }), state)
    const b = claudeAdapter.parseOutputLine(
      JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'B' } } }),
      state,
    )
    expect(a).toEqual([{ type: 'delta', kind: 'assistant', itemId: 'claude:msg_a:0', text: 'A' }])
    expect(b).toEqual([{ type: 'delta', kind: 'assistant', itemId: 'claude:msg_b:0', text: 'B' }])
  })

  it('能力探测 / 模型列表 / 控制参数 / 运行参数', () => {
    expect(claudeAdapter.probeArgs()).toEqual(['capabilities', '--json'])
    expect(claudeAdapter.parseProbe(JSON.stringify({ capabilities: { interactions: true, modelsList: true, setModel: true, setPermissionMode: true } })))
      .toEqual({ interactions: true, modelsList: true, setModel: true, setPermissionMode: true, resume: true })
    expect(claudeAdapter.parseModels(JSON.stringify({ models: [{ id: 'a', label: 'A', isDefault: true }, { id: 'b' }] })))
      .toEqual([{ id: 'a', label: 'A', isDefault: true }, { id: 'b', label: 'b' }])
    expect(claudeAdapter.controlArgs('model', 'a')).toEqual(['config', 'set', 'model', 'a'])
    expect(claudeAdapter.controlArgs('permission', 'plan')).toEqual(['config', 'set', 'permissionMode', 'plan'])
    expect(claudeAdapter.buildRunArgs({ prompt: 'hi', cwd: '/tmp' })).toEqual(['-p', 'hi', '--output-format', 'stream-json', '--verbose'])
    expect(claudeAdapter.buildRunArgs({ prompt: 'hi', sessionId: 's1', cwd: '/tmp' }))
      .toEqual(['--resume', 's1', '-p', 'hi', '--output-format', 'stream-json', '--verbose'])
    expect(claudeAdapter.permissions().find((p) => p.mode === 'trust')).toMatchObject({ cliMode: 'bypassPermissions', needsRiskAck: true })
  })
})

describe('Codex 适配器', () => {
  const file = fixture('codex/sessions/2026/01/02/rollout-sess_codex.jsonl')

  it('读取摘要与详情并跳过坏行', async () => {
    const s = await codexAdapter.readSummary(file, 'fallback', 100, 90)
    expect(s.id).toBe('sess_codex')
    expect(s.title).toBe('分析 nginx 配置')
    expect(s.cwd).toBe('/fixture/codex-proj')
    expect(s.model).toBe('o4-mini')

    const d = await codexAdapter.parseDetail(file)
    expect(d.id).toBe('sess_codex')
    expect(d.cwd).toBe('/fixture/codex-proj')
    expect(d.model).toBe('o4-mini')
    expect(d.warnings).toBe(1)
    expect(d.items.map((x) => x.kind)).toEqual(['user', 'tool_call', 'tool_result', 'assistant'])
    expect(d.items.find((x) => x.kind === 'tool_call')).toMatchObject({ name: 'shell', input: { command: ['cat', 'nginx.conf'] } })
    expect(d.items.find((x) => x.kind === 'tool_result')?.output).toBe('server { listen 80; }')
    expect(d.items.find((x) => x.kind === 'assistant')?.text).toContain('server 块')
  })

  it('解析 exec --json 事件与运行参数', () => {
    const state: OutputParseState = { textSeen: false }
    expect(codexAdapter.parseOutputLine(JSON.stringify({ type: 'thread.started', thread_id: 't1', cwd: '/tmp', model: 'o4-mini' }), state))
      .toEqual([{ type: 'meta', sessionId: 't1', cwd: '/tmp', model: 'o4-mini' }])
    expect(codexAdapter.parseOutputLine(JSON.stringify({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: '完成' } }), state))
      .toEqual([{ type: 'item', item: { id: 'i1', kind: 'assistant', text: '完成' } }])
    expect(codexAdapter.parseOutputLine(JSON.stringify({ type: 'item.delta', delta: '流式' }), state))
      .toEqual([{ type: 'delta', kind: 'assistant', itemId: 'codex', text: '流式' }])
    expect(codexAdapter.parseOutputLine(JSON.stringify({ type: 'turn.failed', error: { message: 'boom' } }), state))
      .toEqual([{ type: 'item', item: expect.objectContaining({ kind: 'system', text: 'boom' }) }])
    expect(state.errorSeen).toBe(true)

    expect(codexAdapter.buildRunArgs({ prompt: 'hi', cwd: '/tmp' })).toEqual(['exec', '--json', 'hi'])
    expect(codexAdapter.buildRunArgs({ prompt: 'hi', sessionId: 'c1', cwd: '/tmp' })).toEqual(['exec', 'resume', 'c1', '--json', 'hi'])
    expect(codexAdapter.permissions().find((p) => p.mode === 'trust')).toMatchObject({ cliMode: 'danger-full-access', needsRiskAck: true })
  })
})
