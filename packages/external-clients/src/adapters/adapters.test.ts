import { describe, it, expect } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { claudeAdapter } from './claude.js'
import { codexAdapter } from './codex.js'
import { codexItemToTimeline } from '../protocol/codex.js'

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

  it('没有摘要 / 用户文本时标题回退为可读文案，不直接用会话 ID', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-claude-title-'))
    try {
      const file = join(dir, 'sess_no_title.jsonl')
      writeFileSync(file, `${JSON.stringify({
        type: 'assistant',
        sessionId: 'sess_no_title',
        timestamp: '2026-01-02T03:04:06.000Z',
        message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: '' }] },
      })}\n`)
      const s = await claudeAdapter.readSummary(file, 'fallback-id', 123, 100)
      expect(s.id).toBe('sess_no_title')
      expect(s.title).toBe('未命名会话')
      expect(s.title).not.toBe('sess_no_title')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('模型记录在 64KB 之后时摘要仍能读到（新版 Claude 会先写大附件和 api-request）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-claude-bighead-'))
    try {
      const file = join(dir, 'sess_bighead.jsonl')
      const bigAttachment = JSON.stringify({
        type: 'attachment',
        sessionId: 'sess_bighead',
        attachment: { content: 'x'.repeat(100 * 1024) },
      })
      writeFileSync(file, [
        JSON.stringify({
          type: 'user',
          sessionId: 'sess_bighead',
          cwd: '/fixture/proj',
          timestamp: '2026-01-02T03:04:05.000Z',
          message: { role: 'user', content: '帮我看看磁盘占用' },
        }),
        bigAttachment,
        JSON.stringify({
          type: 'api-request',
          sessionId: 'sess_bighead',
          params: { model: 'deepseek-v4-pro' },
        }),
      ].join('\n'))
      const s = await claudeAdapter.readSummary(file, 'fallback-id', 123, 100)
      expect(s.title).toBe('帮我看看磁盘占用')
      expect(s.model).toBe('deepseek-v4-pro')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('同一 message.id 的多条 assistant 记录只累计一次 usage', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-claude-usage-dedupe-'))
    try {
      const file = join(dir, 'sess_usage.jsonl')
      const usage = { input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 5 }
      writeFileSync(file, [
        JSON.stringify({
          type: 'assistant',
          sessionId: 'sess_usage',
          uuid: 'a1',
          message: { id: 'msg_same', role: 'assistant', model: 'deepseek-v4-pro', usage, content: [{ type: 'thinking', thinking: '先想一下' }] },
        }),
        JSON.stringify({
          type: 'assistant',
          sessionId: 'sess_usage',
          uuid: 'a2',
          message: { id: 'msg_same', role: 'assistant', model: 'deepseek-v4-pro', usage, content: [{ type: 'text', text: '好的' }] },
        }),
      ].join('\n'))
      const d = await claudeAdapter.parseDetail(file)
      expect(d.usage).toEqual({ inputTokens: 120, outputTokens: 30, cacheReadTokens: 5 })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('流式解析详情并容忍坏行、汇总 usage，工具结果关联工具名而不是调用 ID', async () => {
    const d = await claudeAdapter.parseDetail(fixture('claude/projects/-fixture-proj/sess_claude.jsonl'))
    expect(d.id).toBe('sess_claude')
    expect(d.cwd).toBe('/fixture/proj')
    expect(d.model).toBe('claude-sonnet-4')
    expect(d.warnings).toBe(1)
    expect(d.items.map((x) => x.kind)).toEqual([
      'summary', 'user', 'thinking', 'assistant', 'tool_call', 'tool_result', 'assistant',
    ])
    const call = d.items.find((x) => x.kind === 'tool_call')
    expect(call).toMatchObject({ name: 'Bash', callId: 'toolu_1', input: { command: 'du -sh *' } })
    const result = d.items.find((x) => x.kind === 'tool_result')
    expect(result).toMatchObject({ name: 'Bash', callId: 'toolu_1', output: '12M dist' })
    expect(result?.name).not.toBe('toolu_1')
    expect(d.usage).toEqual({ inputTokens: 200, outputTokens: 50, cacheReadTokens: 5 })
  })

  it('权限模式直接暴露 Claude 原生模式，越权模式需要风险确认', () => {
    expect(claudeAdapter.permissions()).toHaveLength(6)
    expect(claudeAdapter.permissions().map((p) => p.id)).toEqual([
      'default', 'acceptEdits', 'plan', 'bypassPermissions', 'auto', 'dontAsk',
    ])
    expect(claudeAdapter.permissions().find((p) => p.id === 'bypassPermissions')).toMatchObject({
      label: 'bypassPermissions',
      needsRiskAck: true,
    })
  })

  it('历史详情归一并挂载 sibling 子代理对话与结构化结果', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-claude-subagent-'))
    try {
      const file = join(dir, 'sess_sub.jsonl')
      writeFileSync(file, [
        {
          type: 'user', sessionId: 'sess_sub', cwd: '/fixture/proj', timestamp: '2026-01-02T03:04:05.000Z',
          uuid: 'u1', message: { role: 'user', content: '请分一个子代理检查目录' },
        },
        {
          type: 'assistant', sessionId: 'sess_sub', timestamp: '2026-01-02T03:04:06.000Z',
          uuid: 'a1', message: {
            role: 'assistant', model: 'claude-sonnet-4',
            content: [{
              type: 'tool_use', id: 'toolu_agent_1', name: 'Agent',
              input: { description: '检查目录', prompt: '统计目录大小', subagent_type: 'general-purpose' },
            }],
          },
        },
        {
          type: 'user', sessionId: 'sess_sub', timestamp: '2026-01-02T03:04:08.000Z',
          uuid: 'u2',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'toolu_agent_1', content: '子代理原始输出' }],
          },
          toolUseResult: {
            status: 'completed', agentId: 'a1',
            content: [{ type: 'text', text: '[Subagent hand-back] Subagent report follows:\n子代理结果' }],
            totalDurationMs: 1200, totalTokens: 100, totalToolUseCount: 1,
          },
        },
        {
          type: 'assistant', sessionId: 'sess_sub', timestamp: '2026-01-02T03:04:09.000Z',
          uuid: 'a2', message: { role: 'assistant', content: [{ type: 'text', text: '检查完成' }] },
        },
      ].map((x) => JSON.stringify(x)).join('\n'))
      const subDir = join(dir, 'sess_sub', 'subagents')
      mkdirSync(subDir, { recursive: true })
      writeFileSync(join(subDir, 'agent-a1.meta.json'), JSON.stringify({ toolUseId: 'toolu_agent_1', agentType: 'general-purpose' }))
      writeFileSync(join(subDir, 'agent-a1.jsonl'), [
        {
          type: 'user', isSidechain: true, agentId: 'a1', timestamp: '2026-01-02T03:04:06.500Z',
          uuid: 'su1', message: { role: 'user', content: [{ type: 'text', text: '统计目录大小' }] },
        },
        {
          type: 'assistant', isSidechain: true, agentId: 'a1', timestamp: '2026-01-02T03:04:07.000Z',
          uuid: 'sa1', message: {
            role: 'assistant',
            content: [
              { type: 'text', text: '子代理开始检查' },
              { type: 'tool_use', id: 'sub_tool_1', name: 'Bash', input: { command: 'du -sh' } },
            ],
          },
        },
        {
          type: 'user', isSidechain: true, agentId: 'a1', timestamp: '2026-01-02T03:04:07.500Z',
          uuid: 'su2', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'sub_tool_1', content: '12M' }] },
        },
      ].map((x) => JSON.stringify(x)).join('\n'))

      const d = await claudeAdapter.parseDetail(file)
      const call = d.items.find((x) => x.kind === 'tool_call' && x.callId === 'toolu_agent_1')
      expect(call).toMatchObject({
        name: 'spawn_subagent',
        input: { title: '检查目录', task: '统计目录大小', subagent_type: 'general-purpose' },
      })
      const result = d.items.find((x) => x.kind === 'tool_result' && x.callId === 'toolu_agent_1')
      expect(result?.name).toBe('spawn_subagent')
      expect(JSON.parse(result?.output ?? '{}')).toMatchObject({
        subagentId: 'a1', status: 'done', summary: '子代理结果', elapsedMs: 1200, tokens: 100, toolUses: 1,
      })
      const child = d.items.filter((x) => x.parentId === 'toolu_agent_1')
      expect(child.some((x) => x.kind === 'assistant' && x.text === '子代理开始检查')).toBe(true)
      expect(child.find((x) => x.kind === 'tool_call')).toMatchObject({ name: 'Bash', callId: 'sub_tool_1' })
      expect(child.find((x) => x.kind === 'tool_result')).toMatchObject({ name: 'Bash', callId: 'sub_tool_1', output: '12M' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('异步子代理：启动结果保持运行中，task-notification 归并到子代理结果而不作为用户消息', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-claude-async-sub-'))
    try {
      const file = join(dir, 'sess_async.jsonl')
      const spawn = {
        type: 'assistant', sessionId: 'sess_async', timestamp: '2026-01-02T03:04:06.000Z',
        uuid: 'a1', message: {
          role: 'assistant', model: 'claude-sonnet-4',
          content: [{
            type: 'tool_use', id: 'call_async_1', name: 'Agent',
            input: { description: '查询合肥今日天气', prompt: '查天气', subagent_type: 'general-purpose' },
          }],
        },
      }
      const launch = {
        type: 'user', sessionId: 'sess_async', timestamp: '2026-01-02T03:04:07.000Z',
        uuid: 'u2', message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'call_async_1', content: 'Async agent launched' }],
        },
        toolUseResult: {
          isAsync: true, status: 'async_launched', agentId: 'agent_async',
          description: '查询合肥今日天气', prompt: '查天气',
        },
      }
      // 尚未收到完成通知时，工具卡和子代理应为「运行中」
      writeFileSync(file, [spawn, launch].map((x) => JSON.stringify(x)).join('\n'))
      const running = await claudeAdapter.parseDetail(file)
      const runningCall = running.items.find((x) => x.kind === 'tool_call' && x.callId === 'call_async_1')
      expect(runningCall?.status).toBe('in_progress')
      expect(JSON.parse(runningCall?.output ?? '{}')).toMatchObject({ status: 'running', subagentId: 'agent_async' })

      const notification = [
        '<task-notification>',
        '<task-id>agent_async</task-id>',
        '<tool-use-id>call_async_1</tool-use-id>',
        '<status>completed</status>',
        '<summary>Agent "查询合肥今日天气" finished</summary>',
        '<result>## 查询结果\n暂时无法联网获取天气。</result>',
        '<usage><subagent_tokens>200</subagent_tokens><tool_uses>3</tool_uses><duration_ms>2000</duration_ms></usage>',
        '</task-notification>',
      ].join('\n')
      writeFileSync(file, [spawn, launch, {
        type: 'user', sessionId: 'sess_async', timestamp: '2026-01-02T03:04:08.000Z',
        uuid: 'u3', origin: { kind: 'task-notification', producer: 'session-task' },
        message: { role: 'user', content: notification },
      }].map((x) => JSON.stringify(x)).join('\n'))
      const done = await claudeAdapter.parseDetail(file)
      expect(done.items.some((x) => x.kind === 'user' && (x.text ?? '').includes('<task-notification>'))).toBe(false)
      const call = done.items.find((x) => x.kind === 'tool_call' && x.callId === 'call_async_1')
      expect(call?.status).toBe('completed')
      expect(JSON.parse(call?.output ?? '{}')).toMatchObject({
        subagentId: 'agent_async', status: 'done',
        summary: '## 查询结果\n暂时无法联网获取天气。', elapsedMs: 2000, tokens: 200, toolUses: 3,
      })
      const result = done.items.find((x) => x.kind === 'tool_result' && x.callId === 'call_async_1')
      expect(result?.status).toBe('completed')
      expect(JSON.parse(result?.output ?? '{}')).toMatchObject({ status: 'done', elapsedMs: 2000 })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Codex 适配器', () => {
  it('有界读头部生成摘要（兼容 response_item / event_msg）', async () => {
    const s = await codexAdapter.readSummary(
      fixture('codex/sessions/2026/01/02/rollout-sess_codex.jsonl'),
      'fallback-id',
      456,
      100,
    )
    expect(s.id).toBe('sess_codex')
    expect(s.title).toBe('分析 nginx 配置')
    expect(s.cwd).toBe('/fixture/codex-proj')
    expect(s.model).toBe('o4-mini')
  })

  it('跳过环境上下文与开发者提示，摘要和时间线只保留真实对话', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-codex-synthetic-'))
    try {
      const file = join(dir, 'rollout-sess_synthetic.jsonl')
      writeFileSync(file, [
        JSON.stringify({
          timestamp: '2026-01-03T04:05:06.000Z',
          type: 'session_meta',
          payload: { id: 'sess_synthetic', cwd: '/fixture/codex-proj' },
        }),
        JSON.stringify({
          timestamp: '2026-01-03T04:05:06.100Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'developer',
            content: [{ type: 'input_text', text: '<skills_instructions>...</skills_instructions>' }],
          },
        }),
        JSON.stringify({
          timestamp: '2026-01-03T04:05:06.200Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: '<environment_context>\n  <cwd>/fixture/codex-proj</cwd>\n</environment_context>' }],
          },
        }),
        JSON.stringify({
          timestamp: '2026-01-03T04:05:06.300Z',
          type: 'turn_context',
          payload: { model: 'deepseek-v4-pro' },
        }),
        JSON.stringify({
          timestamp: '2026-01-03T04:05:07.000Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: '分析 nginx 配置' }],
          },
        }),
        JSON.stringify({
          timestamp: '2026-01-03T04:05:08.000Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: '配置正常。' }],
          },
        }),
        JSON.stringify({
          timestamp: '2026-01-03T04:05:09.000Z',
          type: 'token_usage_record',
          payload: {
            thread_token_usage: {
              input_tokens: 100,
              cached_input_tokens: 10,
              output_tokens: 10,
            },
          },
        }),
      ].join('\n'))
      const s = await codexAdapter.readSummary(file, 'fallback-id', 456, 100)
      expect(s.title).toBe('分析 nginx 配置')
      expect(s.preview).toBe('分析 nginx 配置')
      expect(s.model).toBe('deepseek-v4-pro')
      const d = await codexAdapter.parseDetail(file)
      expect(d.title).toBe('分析 nginx 配置')
      expect(d.items.map((x) => x.kind)).toEqual(['user', 'assistant'])
      expect(d.items[0].text).toBe('分析 nginx 配置')
      expect(d.usage).toEqual({ inputTokens: 90, outputTokens: 10, cacheReadTokens: 10 })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('流式解析详情，函数调用输出关联工具名而不是调用 ID', async () => {
    const d = await codexAdapter.parseDetail(fixture('codex/sessions/2026/01/02/rollout-sess_codex.jsonl'))
    expect(d.id).toBe('sess_codex')
    expect(d.cwd).toBe('/fixture/codex-proj')
    expect(d.warnings).toBe(1)
    expect(d.items.map((x) => x.kind)).toEqual(['user', 'tool_call', 'tool_result', 'assistant'])
    expect(d.items.find((x) => x.kind === 'tool_call')).toMatchObject({ name: 'shell', callId: 'call_1' })
    const out = d.items.find((x) => x.kind === 'tool_result')
    expect(out).toMatchObject({ name: 'shell', callId: 'call_1' })
    expect(out?.output).toContain('listen 80')
    expect(out?.name).not.toBe('call_1')
  })

  it('权限模式直接暴露 Codex 原生沙箱与审批策略组合，越权组合需要风险确认', () => {
    expect(codexAdapter.permissions()).toHaveLength(9)
    expect(codexAdapter.permissions().find((p) => p.id === 'workspace-write / on-request')).toMatchObject({
      sandbox: 'workspace-write',
      approvalPolicy: 'on-request',
    })
    expect(codexAdapter.permissions().find((p) => p.id === 'danger-full-access / never')).toMatchObject({
      sandbox: 'danger-full-access',
      approvalPolicy: 'never',
      needsRiskAck: true,
    })
  })

  it('协作子代理条目映射为原生 spawn_subagent 与子代理状态卡', async () => {
    const started = codexItemToTimeline({
      id: 'call_sub_1', type: 'collabAgentToolCall', tool: 'spawnAgent', status: 'inProgress',
      prompt: '检查日志\n并汇总错误', senderThreadId: 't0', receiverThreadIds: ['t1'],
      agentsStates: { t1: { status: 'running', message: null } }, model: 'gpt-5', reasoningEffort: 'high',
    }, 'started')
    expect(started).toMatchObject({
      kind: 'tool_call', name: 'spawn_subagent', callId: 'call_sub_1', status: 'in_progress',
      input: { title: '检查日志', task: '检查日志\n并汇总错误', model: 'gpt-5', reasoning_effort: 'high' },
    })
    expect(started?.output).toBeUndefined()

    const done = codexItemToTimeline({
      id: 'call_sub_1', type: 'CollabAgentToolCall', tool: 'spawnAgent', status: 'completed',
      prompt: '检查日志', receiverThreadIds: ['t1'],
      agentsStates: { t1: { status: 'completed', message: '日志正常' } },
    }, 'completed')
    expect(done).toMatchObject({ status: 'completed' })
    expect(JSON.parse(done?.output ?? '{}')).toMatchObject({ subagentId: 't1', status: 'done', summary: '日志正常' })

    const act = codexItemToTimeline({
      id: 'act_1', type: 'SubAgentActivity', kind: 'completed', agentPath: 'agent-1',
      agentThreadId: 't1', model: 'gpt-5', reasoningEffort: 'high',
    }, 'completed')
    expect(act).toMatchObject({ kind: 'subagent', name: 'agent-1', status: 'completed' })
    expect(act?.text).toContain('completed')
    expect(act?.text).toContain('gpt-5')
  })

  it('历史 event_msg 中的子代理条目按原顺序并入时间线', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-codex-subagent-'))
    try {
      const file = join(dir, 'rollout-sub.jsonl')
      writeFileSync(file, [
        {
          timestamp: '2026-01-02T03:04:05.000Z', type: 'session_meta',
          payload: { id: 'sess_sub', cwd: '/fixture/codex-proj' },
        },
        {
          timestamp: '2026-01-02T03:04:06.000Z', type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '分个子代理检查' }] },
        },
        {
          timestamp: '2026-01-02T03:04:07.000Z', type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CollabAgentToolCall', id: 'call_sub_1', tool: 'spawnAgent', status: 'completed',
              prompt: '检查日志', senderThreadId: 't0', receiverThreadIds: ['t1'],
              agentsStates: { t1: { status: 'completed', message: '日志正常' } },
            },
          },
        },
        {
          timestamp: '2026-01-02T03:04:08.000Z', type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'SubAgentActivity', id: 'act_1', kind: 'completed', agentPath: 'agent-1',
              agentThreadId: 't1', model: 'gpt-5', reasoningEffort: 'high',
            },
          },
        },
      ].map((x) => JSON.stringify(x)).join('\n'))
      const d = await codexAdapter.parseDetail(file)
      const call = d.items.find((x) => x.kind === 'tool_call' && x.callId === 'call_sub_1')
      expect(call).toMatchObject({ name: 'spawn_subagent', input: { title: '检查日志' } })
      expect(JSON.parse(call?.output ?? '{}')).toMatchObject({ subagentId: 't1', status: 'done', summary: '日志正常' })
      const act = d.items.find((x) => x.kind === 'subagent')
      expect(act).toMatchObject({ name: 'agent-1', status: 'completed' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
