import { describe, it, expect } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdCompressSync } from 'node:zlib'
import { claudeAdapter } from './claude.js'
import { codexAdapter } from './codex.js'
import { codexItemToTimeline, codexUserContentText } from '../protocol/codex.js'

const fixture = (p: string) => fileURLToPath(new URL(`../../fixtures/${p}`, import.meta.url))
type GroupFiles = Parameters<NonNullable<typeof codexAdapter.parseGroupDetail>>[0]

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
          timestamp: '2026-01-03T04:05:06.250Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{
              type: 'input_text',
              text: '<subagent_notification>\n{"agent_path":"/root/worker","status":"completed"}\n</subagent_notification>',
            }],
            internal_chat_message_metadata_passthrough: {
              content_item_kinds: ['multi_agent.subagent_notification'],
            },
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
            content: [{
              type: 'input_text',
              text: '# AGENTS.md instructions for /fixture\n<INSTRUCTIONS>内部规则</INSTRUCTIONS>\n## My request for Codex:\n分析 nginx 配置',
            }],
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
    expect(act?.text).toContain('已完成')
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

  it('paginated rollout：从 item_completed 读取标题、对话、推理与命令输出（含超大 session_meta）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-codex-paginated-'))
    try {
      const file = join(dir, 'rollout-thread_paginated.jsonl')
      const lines = [
        {
          timestamp: '2026-01-05T01:00:00.000Z', ordinal: 0, type: 'session_meta',
          payload: {
            id: 'thread_pag', session_id: 'thread_pag', cwd: 'C:/fixture/paginated',
            history_mode: 'paginated', base_instructions: 'x'.repeat(600 * 1024),
          },
        },
        {
          timestamp: '2026-01-05T01:00:01.000Z', ordinal: 1, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: '检查服务状态' }] },
          },
        },
        {
          timestamp: '2026-01-05T01:00:02.000Z', ordinal: 2, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'Reasoning', id: 'r1', summary_text: [], raw_content: ['先看进程'] },
          },
        },
        {
          timestamp: '2026-01-05T01:00:03.000Z', ordinal: 3, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution', id: 'call_cmd_1', command: ['bash', '-lc', 'systemctl status nginx'],
              cwd: '/srv', aggregated_output: 'active (running)', exit_code: 0, status: 'completed',
            },
          },
        },
        {
          timestamp: '2026-01-05T01:00:04.000Z', ordinal: 4, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'AgentMessage', id: 'a1', phase: 'final_answer',
              content: [{ type: 'Text', text: '服务运行正常' }],
            },
          },
        },
      ].map((x) => JSON.stringify(x)).join('\n')
      writeFileSync(file, lines)
      const s = await codexAdapter.readSummary(file, 'fallback-id', 456, 100)
      expect(s.id).toBe('thread_pag')
      expect(s.title).toBe('检查服务状态')
      expect(s.preview).toBe('检查服务状态')
      expect(s.cwd).toBe('C:/fixture/paginated')
      const d = await codexAdapter.parseDetail(file)
      expect(d.title).toBe('检查服务状态')
      expect(d.items.map((x) => x.kind)).toEqual(['user', 'thinking', 'tool_call', 'assistant'])
      const call = d.items.find((x) => x.kind === 'tool_call')
      expect(call).toMatchObject({ name: 'Bash', status: 'completed' })
      expect((call?.input as Record<string, unknown>).command).toBe('bash -lc systemctl status nginx')
      expect(call?.output).toBe('active (running)')
      expect(d.items.find((x) => x.kind === 'thinking')?.text).toBe('先看进程')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('response_item 与 item_completed 镜像去重，并丢弃重复的批量 exec 包装', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-codex-mirror-'))
    try {
      const file = join(dir, 'rollout-sess_mirror.jsonl')
      writeFileSync(file, [
        {
          timestamp: '2026-01-05T02:00:00.000Z', ordinal: 0, type: 'session_meta',
          payload: { id: 'sess_mirror', cwd: '/fixture/codex-proj', history_mode: 'paginated' },
        },
        {
          timestamp: '2026-01-05T02:00:01.000Z', ordinal: 1, type: 'response_item',
          payload: { id: 'msg_u', type: 'message', role: 'user', content: [{ type: 'input_text', text: '整理日志' }] },
        },
        {
          timestamp: '2026-01-05T02:00:01.100Z', ordinal: 2, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: '整理日志' }] },
          },
        },
        {
          timestamp: '2026-01-05T02:00:02.000Z', ordinal: 3, type: 'response_item',
          payload: { id: 'call_1', type: 'function_call', name: 'exec_command', arguments: '{"cmd":"ls"}' },
        },
        {
          timestamp: '2026-01-05T02:00:02.100Z', ordinal: 4, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution', id: 'call_1', command: ['ls'], aggregated_output: 'a.txt',
              exit_code: 0, status: 'completed',
            },
          },
        },
        {
          timestamp: '2026-01-05T02:00:02.200Z', ordinal: 5, type: 'response_item',
          payload: { id: 'out_1', type: 'function_call_output', call_id: 'call_1', output: 'a.txt' },
        },
        {
          timestamp: '2026-01-05T02:00:02.300Z', ordinal: 6, type: 'response_item',
          payload: { id: 'call_exec', type: 'custom_tool_call', call_id: 'call_exec', name: 'exec', input: '{"cmd":"ls"}' },
        },
        {
          timestamp: '2026-01-05T02:00:03.000Z', ordinal: 7, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'AgentMessage', id: 'a1', content: [{ type: 'Text', text: '已整理' }] },
          },
        },
        {
          timestamp: '2026-01-05T02:00:03.100Z', ordinal: 8, type: 'response_item',
          payload: { id: 'msg_a', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已整理' }] },
        },
      ].map((x) => JSON.stringify(x)).join('\n'))
      const d = await codexAdapter.parseDetail(file)
      expect(d.items.map((x) => x.kind)).toEqual(['user', 'tool_call', 'tool_result', 'assistant'])
      expect(d.items.filter((x) => x.kind === 'user')).toHaveLength(1)
      expect(d.items.filter((x) => x.kind === 'assistant')).toHaveLength(1)
      expect(d.items.filter((x) => x.kind === 'tool_call')).toHaveLength(1)
      expect(d.items.find((x) => x.kind === 'tool_call')).toMatchObject({
        name: 'Bash', callId: 'call_1', output: 'a.txt',
      })
      expect(d.items.some((x) => x.callId === 'call_exec' || x.id === 'call_exec')).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Codex 消息与工具完整性', () => {
  const writeJsonl = (path: string, records: (Record<string, unknown> | string)[]): void => {
    writeFileSync(path, `${records.map((r) => typeof r === 'string' ? r : JSON.stringify(r)).join('\n')}\n`)
  }

  it('TurnItem 全变体：富媒体、推理、工具、扩展、审查与投递提示', () => {
    expect(codexUserContentText([
      { type: 'text', text: '看图' },
      { type: 'image', image_url: 'data:image/png;base64,AAAA' },
      { type: 'local_image', path: 'C:/tmp/a.png' },
      { type: 'audio', audio_url: 'data:audio/wav;base64,BBBB' },
      { type: 'local_audio', path: 'C:/tmp/a.wav' },
      { type: 'skill', name: 'deploy' },
      { type: 'mention', name: '@src' },
    ])).toBe('看图\n[图片]\n[图片: C:/tmp/a.png]\n[音频]\n[音频: C:/tmp/a.wav]\n[技能: deploy]\n[提及: @src]')

    expect(codexItemToTimeline({
      id: 'r1', type: 'Reasoning', summary_text: ['摘要'], raw_content: ['细节'],
    }, 'completed')).toMatchObject({ kind: 'thinking', text: '摘要\n细节' })
    expect(codexItemToTimeline({
      id: 'r2', type: 'reasoning', summary: ['S'], content: ['C'],
    }, 'completed')).toMatchObject({ kind: 'thinking', text: 'S\nC' })

    expect(codexItemToTimeline({
      id: 'c1', type: 'commandExecution', command: 'ls', cwd: '/tmp',
      aggregatedOutput: 'out', status: 'inProgress',
    }, 'completed')).toMatchObject({
      kind: 'tool_call', name: 'Bash', status: 'in_progress', input: { command: 'ls', cwd: '/tmp' }, output: 'out',
    })
    expect(codexItemToTimeline({
      id: 'c2', type: 'CommandExecution', command: ['false'], aggregated_output: 'err', exit_code: 1, status: 'failed',
    }, 'completed')).toMatchObject({ kind: 'tool_call', name: 'Bash', status: 'failed', output: 'err' })

    expect(codexItemToTimeline({
      id: 'f1', type: 'FileChange', changes: [{ path: 'a.txt', diff: '+x' }],
      stdout: 'ok', stderr: 'warn', status: 'failed',
    }, 'completed')).toMatchObject({
      kind: 'tool_call', name: 'Edit', status: 'failed', output: 'ok\nwarn',
    })

    expect(codexItemToTimeline({
      id: 'm1', type: 'McpToolCall', server: 'fs', tool: 'read', arguments: { path: 'a' },
      status: 'completed', result: { content: [{ type: 'text', text: 'file data' }] },
    }, 'completed')).toMatchObject({
      kind: 'tool_call', name: 'mcp__fs__read', output: 'file data',
    })
    expect(codexItemToTimeline({
      id: 'm2', type: 'McpToolCall', server: 'fs', tool: 'read', status: 'failed',
      error: { message: 'boom' },
    }, 'completed')).toMatchObject({ kind: 'tool_call', status: 'failed', output: 'boom' })

    expect(codexItemToTimeline({
      id: 'w1', type: 'WebSearch', query: 'q', action: { type: 'search', query: 'q' },
      results: [{ title: 'T', url: 'u' }],
    }, 'completed')).toMatchObject({
      kind: 'tool_call', name: 'WebSearch', input: { query: 'q', action: { type: 'search', query: 'q' } },
    })
    expect(codexItemToTimeline({
      id: 'w1', type: 'WebSearch', query: 'q', action: { type: 'search', query: 'q' },
      results: [{ title: 'T', url: 'u' }],
    }, 'completed')?.output).toContain('T')

    expect(codexItemToTimeline({
      id: 'iv1', type: 'ImageView', path: 'C:/a.png', environment_id: 'env',
    }, 'completed')).toMatchObject({
      kind: 'tool_call', name: 'ViewImage', input: { path: 'C:/a.png', environment_id: 'env' },
    })

    expect(codexItemToTimeline({
      id: 'd1', type: 'DynamicToolCall', namespace: 'ns', tool: 'run', arguments: { a: 1 },
      status: 'completed', content_items: [{ type: 'inputText', text: 'dyn out' }],
    }, 'completed')).toMatchObject({ kind: 'tool_call', name: 'ns__run', output: 'dyn out' })
    expect(codexItemToTimeline({
      id: 'd2', type: 'DynamicToolCall', tool: 'run', status: 'completed', success: false,
      error: 'bad',
    }, 'completed')).toMatchObject({ kind: 'tool_call', status: 'failed', output: 'bad' })

    const collab = codexItemToTimeline({
      id: 's1', type: 'CollabAgentToolCall', tool: 'spawn_agent', status: 'completed',
      senderThreadId: 'root', receiver_thread_ids: ['t1'], prompt: '做任务',
      agents_states: { t1: { status: 'completed', message: '完成' } },
    }, 'completed')
    expect(collab).toMatchObject({
      kind: 'tool_call', name: 'spawn_subagent', status: 'completed',
      input: { title: '做任务', task: '做任务', collab_tool: 'spawn_agent', receiver_thread_ids: ['t1'] },
    })
    expect(JSON.parse(collab?.output ?? '{}')).toMatchObject({ subagentId: 't1', status: 'done', summary: '完成' })
    expect(codexItemToTimeline({
      id: 's2', type: 'CollabAgentToolCall', tool: 'wait', status: 'completed',
      agentsStates: { t1: { status: 'completed', message: '等待完成' } },
    }, 'completed')).toMatchObject({
      kind: 'tool_call', name: 'wait', status: 'completed', output: '等待完成',
      input: { agents_states: { t1: { status: 'completed', message: '等待完成' } } },
    })
    expect(codexItemToTimeline({
      id: 's3', type: 'CollabAgentToolCall', tool: 'send_message', status: 'completed',
      prompt: '继续检查', receiverThreadIds: ['t1'],
    }, 'completed')).toMatchObject({
      kind: 'tool_call', name: 'send_message', input: { prompt: '继续检查', receiver_thread_ids: ['t1'] },
    })
    expect(codexItemToTimeline({
      id: 'sa', type: 'SubAgentActivity', kind: 'completed', agentPath: 'agent-1',
      agentThreadId: 't1', model: 'm', reasoningEffort: 'high',
    }, 'completed')).toMatchObject({ kind: 'subagent', name: 'agent-1', status: 'completed' })

    expect(codexItemToTimeline({
      id: 'e1', type: 'Extension', kind: 'clock.sleep', durationMs: 1500,
    }, 'completed')).toMatchObject({ kind: 'system', text: '等待 1.5 秒' })
    expect(codexItemToTimeline({
      id: 'e2', type: 'Extension', kind: 'web.search', query: 'ext q', results: [],
    }, 'completed')).toMatchObject({ kind: 'tool_call', name: 'WebSearch', input: { query: 'ext q' } })
    const gen = codexItemToTimeline({
      id: 'ig1', type: 'Extension', kind: 'image_gen.generation', status: 'completed',
      revisedPrompt: '画猫', savedPath: 'C:/cat.png', result: 'data:image/png;base64,AAAA',
    }, 'completed')
    expect(gen).toMatchObject({ kind: 'tool_call', name: 'ImageGeneration', input: { prompt: '画猫' } })
    expect(gen?.output).toContain('C:/cat.png')
    expect(gen?.output).toContain('画猫')
    expect(gen?.output).not.toContain('AAAA')
    expect(codexItemToTimeline({
      id: 'ig2', type: 'ImageGeneration', status: 'failed', failure: { message: 'no' },
    }, 'completed')).toMatchObject({ kind: 'tool_call', name: 'ImageGeneration', status: 'failed' })

    expect(codexItemToTimeline({
      id: 'er', type: 'EnteredReviewMode', user_facing_hint: '看下改动',
    }, 'completed')).toMatchObject({ kind: 'system', text: '看下改动' })
    const review = codexItemToTimeline({
      id: 'xr', type: 'ExitedReviewMode',
      review_output: {
        overall_explanation: '总体 OK',
        findings: [{
          title: '空指针', body: '需要判空',
          code_location: { absolute_file_path: 'src/a.ts', line_range: { start: 10, end: 12 } },
        }],
      },
    }, 'completed')
    expect(review?.kind).toBe('assistant')
    expect(review?.text).toContain('总体 OK')
    expect(review?.text).toContain('- 空指针 — src/a.ts:10-12')
    expect(review?.text).toContain('  需要判空')
    expect(codexItemToTimeline({
      id: 'xr2', type: 'ExitedReviewMode', review: '已经审完',
    }, 'completed')).toMatchObject({ kind: 'assistant', text: '已经审完' })

    expect(codexItemToTimeline({
      id: 'hp', type: 'HookPrompt', fragments: [{ text: 'hook 指令', hookRunId: 'r1' }],
    }, 'completed')).toMatchObject({ kind: 'system', text: 'hook 指令' })
    expect(codexItemToTimeline({
      id: 'fco1', type: 'FunctionCallOutput', name: 'delegate', kind: 'delegation',
      output: { content: [{ type: 'input_text', text: '委托内容' }] },
    }, 'completed')).toMatchObject({ kind: 'user', text: '委托内容' })
    expect(codexItemToTimeline({
      id: 'fco2', type: 'FunctionCallOutput', name: 'create_thread', namespace: 'codex_app',
      kind: 'toolResult', output: '旧版委托',
    }, 'completed')).toMatchObject({ kind: 'user', text: '旧版委托' })
    expect(codexItemToTimeline({
      id: 'fco3', type: 'FunctionCallOutput', name: 'Bash', kind: 'toolResult',
      call_id: 'call_9', output: 'out',
    }, 'completed')).toMatchObject({
      kind: 'tool_result', name: 'Bash', callId: 'call_9', output: 'out',
    })
    expect(codexItemToTimeline({ id: 'cc', type: 'ContextCompaction' }, 'completed'))
      .toMatchObject({ kind: 'summary', text: '上下文已压缩' })
    expect(codexItemToTimeline({ id: 'p1', type: 'Plan', text: '- 步骤' }, 'completed'))
      .toMatchObject({ kind: 'assistant', text: '- 步骤' })
    expect(codexItemToTimeline({ id: 'ext', type: 'Extension', kind: 'foo.bar' }, 'completed'))
      .toMatchObject({ kind: 'tool_call', name: 'Extension: foo.bar' })
  })

  it('paginated：完整解析 item_completed，response 镜像不重复、不覆盖权威输出', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-codex-full-'))
    try {
      const file = join(dir, 'rollout-thread_full.jsonl')
      writeJsonl(file, [
        {
          timestamp: '2026-01-06T01:00:00.000Z', ordinal: 0, type: 'session_meta',
          payload: { id: 'thread_full', cwd: '/fixture/full', model: 'gpt-5', history_mode: 'paginated' },
        },
        {
          timestamp: '2026-01-06T01:00:01.000Z', ordinal: 1, type: 'response_item',
          payload: {
            type: 'message', role: 'user',
            content: [
              { type: 'input_text', text: '看图' },
              { type: 'input_image', image_url: 'data:image/png;base64,AAAA' },
              { type: 'input_image', image_url: 'file:///tmp/a.png' },
            ],
          },
        },
        {
          timestamp: '2026-01-06T01:00:01.100Z', ordinal: 2, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'UserMessage', id: 'u1',
              content: [
                { type: 'text', text: '看图' },
                { type: 'image', image_url: 'data:image/png;base64,AAAA' },
                { type: 'local_image', path: 'C:/tmp/a.png' },
              ],
            },
          },
        },
        {
          timestamp: '2026-01-06T01:00:02.000Z', ordinal: 3, type: 'response_item',
          payload: { id: 'r_resp', type: 'reasoning', summary: ['摘要'], content: [{ type: 'reasoning_text', text: '细节' }] },
        },
        {
          timestamp: '2026-01-06T01:00:02.100Z', ordinal: 4, type: 'event_msg',
          payload: { type: 'item_completed', item: { type: 'Reasoning', id: 'r1', summary_text: ['摘要'], raw_content: ['细节'] } },
        },
        {
          timestamp: '2026-01-06T01:00:03.000Z', ordinal: 5, type: 'response_item',
          payload: { type: 'function_call', call_id: 'call_1', name: 'exec_command', arguments: '{"cmd":"ls"}' },
        },
        {
          timestamp: '2026-01-06T01:00:03.100Z', ordinal: 6, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution', id: 'call_1', command: ['ls'], aggregated_output: 'real-out',
              exit_code: 0, status: 'completed',
            },
          },
        },
        {
          timestamp: '2026-01-06T01:00:03.200Z', ordinal: 7, type: 'response_item',
          payload: { type: 'function_call_output', call_id: 'call_1', output: { content: [{ type: 'input_text', text: 'mirror-out' }] } },
        },
        {
          timestamp: '2026-01-06T01:00:04.000Z', ordinal: 8, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'FileChange', id: 'fc1', changes: [{ path: 'a.txt', diff: '+x' }],
              stdout: 'ok', stderr: 'warn', status: 'failed',
            },
          },
        },
        {
          timestamp: '2026-01-06T01:00:05.000Z', ordinal: 9, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'McpToolCall', id: 'm1', server: 'fs', tool: 'read', arguments: {},
              status: 'completed', result: { content: [{ type: 'text', text: 'mcp ok' }] },
            },
          },
        },
        {
          timestamp: '2026-01-06T01:00:06.000Z', ordinal: 10, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'WebSearch', id: 'w1', query: 'nginx docs', action: { type: 'search', query: 'nginx docs' },
              results: [{ title: 'T', url: 'u' }],
            },
          },
        },
        {
          timestamp: '2026-01-06T01:00:07.000Z', ordinal: 11, type: 'event_msg',
          payload: { type: 'item_completed', item: { type: 'ImageView', id: 'iv1', path: 'C:/a.png' } },
        },
        {
          timestamp: '2026-01-06T01:00:08.000Z', ordinal: 12, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'DynamicToolCall', id: 'd1', namespace: 'ns', tool: 'run', arguments: { x: 1 },
              status: 'completed', content_items: [{ type: 'inputText', text: 'dyn ok' }],
            },
          },
        },
        {
          timestamp: '2026-01-06T01:00:09.000Z', ordinal: 13, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CollabAgentToolCall', id: 'sub1', tool: 'spawn_agent', status: 'completed',
              senderThreadId: 'root', receiver_thread_ids: ['t1'], prompt: '检查日志',
              agents_states: { t1: { status: 'completed', message: '子代理完成' } },
            },
          },
        },
        {
          timestamp: '2026-01-06T01:00:10.000Z', ordinal: 14, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'SubAgentActivity', id: 'act1', kind: 'completed', agent_path: 'agent-1', agent_thread_id: 't1', model: 'gpt-5' },
          },
        },
        {
          timestamp: '2026-01-06T01:00:11.000Z', ordinal: 15, type: 'event_msg',
          payload: { type: 'item_completed', item: { type: 'HookPrompt', id: 'hp1', fragments: [{ text: 'hook instructions', hookRunId: 'r1' }] } },
        },
        {
          timestamp: '2026-01-06T01:00:12.000Z', ordinal: 16, type: 'event_msg',
          payload: { type: 'item_completed', item: { type: 'EnteredReviewMode', id: 'er1', user_facing_hint: '请审查' } },
        },
        {
          timestamp: '2026-01-06T01:00:13.000Z', ordinal: 17, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'ExitedReviewMode', id: 'xr1',
              review_output: {
                overall_explanation: '总体 OK',
                findings: [{
                  title: '空指针', body: '需要判空',
                  code_location: { absolute_file_path: 'src/a.ts', line_range: { start: 10, end: 12 } },
                }],
              },
            },
          },
        },
        {
          timestamp: '2026-01-06T01:00:14.000Z', ordinal: 18, type: 'event_msg',
          payload: { type: 'item_completed', item: { type: 'ContextCompaction', id: 'cc1' } },
        },
        {
          timestamp: '2026-01-06T01:00:15.000Z', ordinal: 19, type: 'event_msg',
          payload: { type: 'item_completed', item: { type: 'Extension', kind: 'clock.sleep', id: 'e_sleep', durationMs: 1500 } },
        },
        {
          timestamp: '2026-01-06T01:00:16.000Z', ordinal: 20, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'Extension', kind: 'image_gen.generation', id: 'ig1', status: 'completed',
              revisedPrompt: '画猫', savedPath: 'C:/cat.png', result: 'data:image/png;base64,AAAA',
            },
          },
        },
        {
          timestamp: '2026-01-06T01:00:17.000Z', ordinal: 21, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'ImageGeneration', id: 'ig2', status: 'failed', failure: { message: 'no' } },
          },
        },
        {
          timestamp: '2026-01-06T01:00:18.000Z', ordinal: 22, type: 'event_msg',
          payload: { type: 'item_completed', item: { type: 'Plan', id: 'p1', text: '- do' } },
        },
        {
          timestamp: '2026-01-06T01:00:19.000Z', ordinal: 23, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'FunctionCallOutput', id: 'fco1', name: 'delegate', kind: 'delegation',
              output: { content: [{ type: 'input_text', text: '委托任务' }] },
            },
          },
        },
        {
          timestamp: '2026-01-06T01:00:20.000Z', ordinal: 24, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'FunctionCallOutput', id: 'fco_tool', name: 'Bash', kind: 'toolResult',
              call_id: 'call_2', output: 'direct result',
            },
          },
        },
        {
          timestamp: '2026-01-06T01:00:21.000Z', ordinal: 25, type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>ignore</environment_context>' }] },
        },
        {
          timestamp: '2026-01-06T01:00:22.000Z', ordinal: 26, type: 'response_item',
          payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '最终回答' }] },
        },
        {
          timestamp: '2026-01-06T01:00:22.100Z', ordinal: 27, type: 'event_msg',
          payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'am1', content: [{ type: 'Text', text: '最终回答' }] } },
        },
      ])
      const d = await codexAdapter.parseDetail(file)
      expect(d.id).toBe('thread_full')
      expect(d.cwd).toBe('/fixture/full')
      expect(d.model).toBe('gpt-5')
      expect(d.warnings).toBe(0)
      expect(d.items.filter((x) => x.kind === 'user').map((x) => x.text)).toEqual([
        '看图\n[图片]\n[图片: C:/tmp/a.png]',
        '委托任务',
      ])
      expect(d.items.filter((x) => x.kind === 'thinking').map((x) => x.text)).toEqual(['摘要\n细节'])
      expect(d.items.filter((x) => x.kind === 'assistant').map((x) => x.text)).toEqual([
        '总体 OK\n\nReview comment:\n\n- 空指针 — src/a.ts:10-12\n  需要判空',
        '- do',
        '最终回答',
      ])
      const callNames = d.items.filter((x) => x.kind === 'tool_call').map((x) => x.name)
      expect(callNames).toEqual(expect.arrayContaining([
        'Bash', 'Edit', 'mcp__fs__read', 'WebSearch', 'ViewImage', 'ns__run',
        'spawn_subagent', 'ImageGeneration',
      ]))
      expect(d.items.find((x) => x.kind === 'tool_call' && x.name === 'Bash' && x.callId === 'call_1'))
        .toMatchObject({ status: 'completed', output: 'real-out' })
      expect(d.items.find((x) => x.kind === 'tool_result' && x.callId === 'call_1'))
        .toMatchObject({ name: 'Bash', output: 'real-out' })
      expect(d.items.find((x) => x.kind === 'tool_result' && x.callId === 'call_2'))
        .toMatchObject({ name: 'Bash', output: 'direct result' })
      expect(d.items.find((x) => x.kind === 'tool_call' && x.name === 'Edit'))
        .toMatchObject({ status: 'failed', output: 'ok\nwarn' })
      expect(d.items.find((x) => x.kind === 'tool_call' && x.name === 'mcp__fs__read')).toMatchObject({ output: 'mcp ok' })
      expect(d.items.find((x) => x.kind === 'tool_call' && x.name === 'ns__run')).toMatchObject({ output: 'dyn ok' })
      const spawn = d.items.find((x) => x.kind === 'tool_call' && x.callId === 'sub1')
      expect(JSON.parse(spawn?.output ?? '{}')).toMatchObject({ subagentId: 't1', status: 'done', summary: '子代理完成' })
      expect(d.items.find((x) => x.kind === 'subagent')).toMatchObject({ name: 'agent-1', status: 'completed' })
      expect(d.items.filter((x) => x.kind === 'system').map((x) => x.text)).toEqual(
        expect.arrayContaining(['hook instructions', '请审查', '等待 1.5 秒']),
      )
      expect(d.items.find((x) => x.kind === 'summary')?.text).toBe('上下文已压缩')
      const gen = d.items.find((x) => x.kind === 'tool_call' && x.callId === 'ig1')
      expect(gen?.output).toContain('C:/cat.png')
      expect(gen?.output).not.toContain('AAAA')
      expect(d.items.find((x) => x.kind === 'tool_call' && x.callId === 'ig2')).toMatchObject({ status: 'failed' })
      expect(d.items.some((x) => (x.text ?? '').includes('environment_context'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('legacy：事件、工具、协作、审查、hook 与 response 镜像完整且去重', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-codex-legacy-'))
    try {
      const file = join(dir, 'rollout-sess_legacy.jsonl')
      writeJsonl(file, [
        {
          timestamp: '2026-01-07T01:00:00.000Z', type: 'session_meta',
          payload: { id: 'sess_legacy', cwd: '/fixture/legacy', model: 'gpt-5' },
        },
        {
          timestamp: '2026-01-07T01:00:01.000Z', type: 'response_item',
          payload: {
            type: 'message', role: 'user',
            content: [
              { type: 'input_text', text: '旧版提问' },
              { type: 'input_image', image_url: 'data:image/png;base64,AAAA' },
              { type: 'input_image', image_url: 'file:///tmp/a.png' },
              { type: 'input_audio', audio_url: 'data:audio/wav;base64,BBBB' },
              { type: 'input_audio', audio_url: 'file:///tmp/a.wav' },
            ],
          },
        },
        {
          timestamp: '2026-01-07T01:00:01.100Z', type: 'event_msg',
          payload: {
            type: 'user_message', message: '旧版提问',
            images: [{ data: 'x' }], local_images: [{ path: 'C:/tmp/a.png' }],
            audio: [{ data: 'y' }], local_audio: [{ path: 'C:/tmp/a.wav' }],
          },
        },
        {
          timestamp: '2026-01-07T01:00:02.000Z', type: 'response_item',
          payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '旧回答' }] },
        },
        {
          timestamp: '2026-01-07T01:00:02.100Z', type: 'event_msg',
          payload: { type: 'agent_message', message: '旧回答' },
        },
        {
          timestamp: '2026-01-07T01:00:03.000Z', type: 'response_item',
          payload: { type: 'reasoning', summary: ['先看'], content: [{ type: 'reasoning_text', text: '细节' }] },
        },
        {
          timestamp: '2026-01-07T01:00:03.100Z', type: 'event_msg', payload: { type: 'agent_reasoning', text: '先看' },
        },
        {
          timestamp: '2026-01-07T01:00:03.200Z', type: 'event_msg', payload: { type: 'agent_reasoning_raw_content', text: '细节' },
        },
        {
          timestamp: '2026-01-07T01:00:03.300Z', type: 'event_msg', payload: { type: 'agent_reasoning_section_break' },
        },
        {
          timestamp: '2026-01-07T01:00:03.400Z', type: 'event_msg', payload: { type: 'agent_reasoning', text: '第二轮思考' },
        },
        {
          timestamp: '2026-01-07T01:00:04.000Z', type: 'event_msg',
          payload: { type: 'exec_command_begin', call_id: 'call_e1', command: ['ls', '-la'], cwd: '/srv' },
        },
        {
          timestamp: '2026-01-07T01:00:04.050Z', type: 'response_item',
          payload: { type: 'function_call', call_id: 'call_e1', name: 'shell', arguments: '{"cmd":"ls -la"}' },
        },
        {
          timestamp: '2026-01-07T01:00:04.100Z', type: 'event_msg',
          payload: {
            type: 'exec_command_end', call_id: 'call_e1', command: ['ls', '-la'], cwd: '/srv',
            aggregated_output: 'total 0', exit_code: 0, status: 'completed',
          },
        },
        {
          timestamp: '2026-01-07T01:00:04.150Z', type: 'response_item',
          payload: { type: 'function_call_output', call_id: 'call_e1', output: 'mirror total 0' },
        },
        {
          timestamp: '2026-01-07T01:00:05.000Z', type: 'event_msg',
          payload: { type: 'patch_apply_begin', call_id: 'call_p1', changes: [{ path: 'a.txt', diff: '+x' }] },
        },
        {
          timestamp: '2026-01-07T01:00:05.100Z', type: 'event_msg',
          payload: {
            type: 'patch_apply_end', call_id: 'call_p1', changes: [{ path: 'a.txt', diff: '+x' }],
            success: true, status: 'completed', stdout: 'patched\n', stderr: '',
          },
        },
        {
          timestamp: '2026-01-07T01:00:06.000Z', type: 'event_msg',
          payload: { type: 'mcp_tool_call_begin', call_id: 'call_m1', invocation: { server: 'fs', tool: 'read', arguments: { path: 'x' } } },
        },
        {
          timestamp: '2026-01-07T01:00:06.100Z', type: 'event_msg',
          payload: {
            type: 'mcp_tool_call_end', call_id: 'call_m1',
            invocation: { server: 'fs', tool: 'read', arguments: { path: 'x' } },
            result: { Ok: { content: [{ type: 'text', text: 'mcp legacy' }] } },
          },
        },
        {
          timestamp: '2026-01-07T01:00:06.200Z', type: 'event_msg',
          payload: { type: 'mcp_tool_call_begin', call_id: 'call_m2', invocation: { server: 'fs', tool: 'read', arguments: {} } },
        },
        {
          timestamp: '2026-01-07T01:00:06.300Z', type: 'event_msg',
          payload: { type: 'mcp_tool_call_end', call_id: 'call_m2', invocation: { server: 'fs', tool: 'read', arguments: {} }, result: { Err: 'boom' } },
        },
        {
          timestamp: '2026-01-07T01:00:07.000Z', type: 'event_msg', payload: { type: 'web_search_begin', call_id: 'call_w1' },
        },
        {
          timestamp: '2026-01-07T01:00:07.100Z', type: 'event_msg',
          payload: { type: 'web_search_end', call_id: 'call_w1', query: 'q', action: { type: 'search', query: 'q' }, results: [{ title: 'R' }] },
        },
        {
          timestamp: '2026-01-07T01:00:08.000Z', type: 'event_msg', payload: { type: 'image_generation_begin', call_id: 'call_i1' },
        },
        {
          timestamp: '2026-01-07T01:00:08.100Z', type: 'event_msg',
          payload: {
            type: 'image_generation_end', call_id: 'call_i1', status: 'completed', revised_prompt: '画狗',
            saved_path: 'C:/dog.png', result: 'data:image/png;base64,BBBB',
          },
        },
        {
          timestamp: '2026-01-07T01:00:09.000Z', type: 'event_msg',
          payload: { type: 'view_image_tool_call', call_id: 'call_v1', path: 'C:/v.png', environment_id: 'env1' },
        },
        {
          timestamp: '2026-01-07T01:00:10.000Z', type: 'event_msg',
          payload: { type: 'dynamic_tool_call_request', call_id: 'call_d1', namespace: 'app', tool: 'ping', arguments: {} },
        },
        {
          timestamp: '2026-01-07T01:00:10.100Z', type: 'event_msg',
          payload: {
            type: 'dynamic_tool_call_response', call_id: 'call_d1', namespace: 'app', tool: 'ping',
            arguments: {}, content_items: [{ type: 'inputText', text: 'pong' }], success: true, error: null,
          },
        },
        {
          timestamp: '2026-01-07T01:00:11.000Z', type: 'event_msg',
          payload: {
            type: 'collab_agent_spawn_begin', call_id: 'call_c1', sender_thread_id: 'root',
            prompt: '做任务', model: 'm', reasoning_effort: 'high',
          },
        },
        {
          timestamp: '2026-01-07T01:00:11.100Z', type: 'event_msg',
          payload: {
            type: 'collab_agent_spawn_end', call_id: 'call_c1', sender_thread_id: 'root',
            new_thread_id: 't1', prompt: '做任务', model: 'm', reasoning_effort: 'high', status: 'completed',
          },
        },
        {
          timestamp: '2026-01-07T01:00:11.200Z', type: 'event_msg',
          payload: { type: 'collab_agent_interaction_begin', call_id: 'call_ci', sender_thread_id: 'root', receiver_thread_id: 't1', prompt: '继续' },
        },
        {
          timestamp: '2026-01-07T01:00:11.300Z', type: 'event_msg',
          payload: { type: 'collab_agent_interaction_end', call_id: 'call_ci', sender_thread_id: 'root', receiver_thread_id: 't1', prompt: '继续', status: 'completed' },
        },
        {
          timestamp: '2026-01-07T01:00:11.400Z', type: 'event_msg',
          payload: { type: 'collab_waiting_begin', call_id: 'call_cw', receiver_thread_ids: ['t1'] },
        },
        {
          timestamp: '2026-01-07T01:00:11.500Z', type: 'event_msg',
          payload: { type: 'collab_waiting_end', call_id: 'call_cw', statuses: { t1: 'completed' } },
        },
        {
          timestamp: '2026-01-07T01:00:11.600Z', type: 'event_msg',
          payload: { type: 'collab_close_begin', call_id: 'call_cq', sender_thread_id: 'root', receiver_thread_id: 't1' },
        },
        {
          timestamp: '2026-01-07T01:00:11.700Z', type: 'event_msg',
          payload: { type: 'collab_close_end', call_id: 'call_cq', sender_thread_id: 'root', receiver_thread_id: 't1', status: 'completed' },
        },
        {
          timestamp: '2026-01-07T01:00:11.800Z', type: 'event_msg',
          payload: { type: 'sub_agent_activity', event_id: 'act_l', kind: 'completed', agent_thread_id: 't1', agent_path: 'agent-x', model: 'm' },
        },
        {
          timestamp: '2026-01-07T01:00:12.000Z', type: 'event_msg',
          payload: { type: 'plan_update', explanation: '计划', plan: [{ step: '第一步', status: 'completed' }] },
        },
        {
          timestamp: '2026-01-07T01:00:13.000Z', type: 'event_msg', payload: { type: 'context_compacted' },
        },
        {
          timestamp: '2026-01-07T01:00:14.000Z', type: 'event_msg',
          payload: { type: 'entered_review_mode', user_facing_hint: '请检查' },
        },
        {
          timestamp: '2026-01-07T01:00:14.100Z', type: 'event_msg',
          payload: { type: 'exited_review_mode', review_output: { overall_explanation: '审完', findings: [] } },
        },
        {
          timestamp: '2026-01-07T01:00:15.000Z', type: 'event_msg',
          payload: { type: 'user_message', message: '<hook_prompt hook_run_id="h1">旧版 &amp; 注入</hook_prompt>' },
        },
        {
          timestamp: '2026-01-07T01:00:15.100Z', type: 'event_msg',
          payload: { type: 'user_message', message: '<environment_context>ignore</environment_context>' },
        },
        {
          timestamp: '2026-01-07T01:00:15.200Z', type: 'event_msg',
          payload: { type: 'user_message', message: '', local_images: [{ path: 'C:/only.png' }] },
        },
        {
          timestamp: '2026-01-07T01:00:15.300Z', type: 'event_msg',
          payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'u_item_img', content: [{ type: 'image', image_url: 'data:image/png;base64,ZZ' }] } },
        },
        {
          timestamp: '2026-01-07T01:00:16.000Z', type: 'response_item',
          payload: { type: 'function_call_output', call_id: 'call_x', output: 'x-out' },
        },
        {
          timestamp: '2026-01-07T01:00:16.100Z', type: 'response_item',
          payload: { type: 'function_call', call_id: 'call_x', name: 'shell', arguments: '{}' },
        },
        {
          timestamp: '2026-01-07T01:00:16.200Z', type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<turn_aborted>ignore</turn_aborted>' }] },
        },
        {
          timestamp: '2026-01-07T01:00:17.000Z', type: 'event_msg',
          payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: 10 } } },
        },
      ])

      const d = await codexAdapter.parseDetail(file)
      expect(d.id).toBe('sess_legacy')
      expect(d.cwd).toBe('/fixture/legacy')
      expect(d.model).toBe('gpt-5')
      expect(d.warnings).toBe(0)
      expect(d.usage).toEqual({ inputTokens: 80, outputTokens: 10, cacheReadTokens: 20 })

      const users = d.items.filter((x) => x.kind === 'user').map((x) => x.text)
      expect(users).toEqual([
        '旧版提问\n[图片]\n[图片: C:/tmp/a.png]\n[音频]\n[音频: C:/tmp/a.wav]',
        '[图片: C:/only.png]',
        '[图片]',
      ])
      expect(d.items.filter((x) => x.kind === 'assistant').map((x) => x.text)).toEqual(expect.arrayContaining([
        '旧回答',
        '计划\n- [completed] 第一步',
        '审完',
      ]))
      expect(d.items.filter((x) => x.kind === 'thinking').map((x) => x.text)).toEqual(['先看\n细节', '第二轮思考'])

      const exec = d.items.find((x) => x.kind === 'tool_call' && x.callId === 'call_e1')
      expect(exec).toMatchObject({ name: 'Bash', status: 'completed', output: 'total 0' })
      expect(d.items.find((x) => x.kind === 'tool_result' && x.callId === 'call_e1'))
        .toMatchObject({ name: 'Bash', output: 'total 0' })
      expect(d.items.find((x) => x.kind === 'tool_call' && x.callId === 'call_p1'))
        .toMatchObject({ name: 'Edit', status: 'completed' })
      expect(d.items.find((x) => x.kind === 'tool_call' && x.callId === 'call_p1')?.output).toContain('patched')
      expect(d.items.find((x) => x.kind === 'tool_call' && x.callId === 'call_m1'))
        .toMatchObject({ name: 'mcp__fs__read', output: 'mcp legacy' })
      expect(d.items.find((x) => x.kind === 'tool_call' && x.callId === 'call_m2'))
        .toMatchObject({ name: 'mcp__fs__read', status: 'failed', output: 'boom' })
      expect(d.items.find((x) => x.kind === 'tool_call' && x.callId === 'call_w1')?.output).toContain('R')
      const img = d.items.find((x) => x.kind === 'tool_call' && x.callId === 'call_i1')
      expect(img).toMatchObject({ name: 'ImageGeneration' })
      expect(img?.output).toContain('C:/dog.png')
      expect(img?.output).toContain('画狗')
      expect(img?.output).not.toContain('BBBB')
      expect(d.items.find((x) => x.kind === 'tool_call' && x.callId === 'call_v1'))
        .toMatchObject({ name: 'ViewImage', input: { path: 'C:/v.png', environment_id: 'env1' } })
      expect(d.items.find((x) => x.kind === 'tool_call' && x.callId === 'call_d1'))
        .toMatchObject({ name: 'app__ping', output: 'pong' })

      expect(d.items.find((x) => x.kind === 'tool_call' && x.callId === 'call_c1'))
        .toMatchObject({ name: 'spawn_subagent', status: 'completed' })
      expect(d.items.find((x) => x.kind === 'tool_call' && x.callId === 'call_ci'))
        .toMatchObject({ name: 'send_input', input: { prompt: '继续', receiver_thread_ids: ['t1'] } })
      expect(d.items.find((x) => x.kind === 'tool_call' && x.callId === 'call_cw'))
        .toMatchObject({ name: 'wait', status: 'completed' })
      expect(d.items.find((x) => x.kind === 'tool_call' && x.callId === 'call_cq'))
        .toMatchObject({ name: 'close_agent', status: 'completed' })
      expect(d.items.find((x) => x.kind === 'subagent' && x.name === 'agent-x'))
        .toMatchObject({ status: 'completed', parentId: 'call_c1' })

      expect(d.items.filter((x) => x.kind === 'system').map((x) => x.text)).toEqual(
        expect.arrayContaining(['请检查', '旧版 & 注入']),
      )
      expect(d.items.find((x) => x.kind === 'summary')?.text).toBe('上下文已压缩')

      const idxCall = d.items.findIndex((x) => x.kind === 'tool_call' && x.callId === 'call_x')
      const idxResult = d.items.findIndex((x) => x.kind === 'tool_result' && x.callId === 'call_x')
      expect(idxCall).toBeGreaterThanOrEqual(0)
      expect(idxResult).toBeGreaterThan(idxCall)
      expect(d.items[idxCall]).toMatchObject({ name: 'shell' })
      expect(d.items[idxResult]).toMatchObject({ name: 'shell', output: 'x-out' })
      expect(d.items.some((x) => (x.text ?? '').includes('environment_context'))).toBe(false)
      expect(d.items.some((x) => (x.text ?? '').includes('turn_aborted'))).toBe(false)
      expect(d.items.filter((x) => x.kind === 'user')).toHaveLength(3)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('摘要跳过 hook_prompt，支持投递提示、图片消息与 .jsonl.zst', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-codex-zst-'))
    try {
      const hookFile = join(dir, 'rollout-thread_hook.jsonl')
      writeJsonl(hookFile, [
        {
          timestamp: '2026-01-08T01:00:00.000Z', type: 'session_meta',
          payload: { id: 'thread_hook', cwd: '/fixture/hook' },
        },
        {
          timestamp: '2026-01-08T01:00:01.000Z', type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<hook_prompt hook_run_id="r1">hook 内容</hook_prompt>' }] },
        },
        {
          timestamp: '2026-01-08T01:00:02.000Z', type: 'event_msg',
          payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: '真正的问题' }] } },
        },
      ])
      const hookSummary = await codexAdapter.readSummary(hookFile, 'fallback', 100, 100)
      expect(hookSummary.title).toBe('真正的问题')

      const deliveredFile = join(dir, 'rollout-thread_delivered.jsonl')
      writeJsonl(deliveredFile, [
        {
          timestamp: '2026-01-08T02:00:00.000Z', type: 'session_meta',
          payload: { id: 'thread_delivered', cwd: '/fixture/delivered' },
        },
        {
          timestamp: '2026-01-08T02:00:01.000Z', type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'FunctionCallOutput', id: 'fco1', name: 'delegate', kind: 'delegation',
              output: { content: [{ type: 'input_text', text: '委托任务标题' }] },
            },
          },
        },
      ])
      expect((await codexAdapter.readSummary(deliveredFile, 'fallback', 100, 100)).title).toBe('委托任务标题')

      const imageFile = join(dir, 'rollout-thread_image.jsonl')
      writeJsonl(imageFile, [
        {
          timestamp: '2026-01-08T03:00:00.000Z', type: 'session_meta',
          payload: { id: 'thread_image', cwd: '/fixture/image' },
        },
        {
          timestamp: '2026-01-08T03:00:01.000Z', type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'UserMessage', id: 'u_img', content: [{ type: 'image', image_url: 'data:image/png;base64,AAAA' }] },
          },
        },
      ])
      expect((await codexAdapter.readSummary(imageFile, 'fallback', 100, 100)).title).toBe('[图片]')
      expect((await codexAdapter.parseDetail(imageFile)).items[0]).toMatchObject({ kind: 'user', text: '[图片]' })

      const zstdUuid = '11111111-2222-3333-4444-555555555555'
      const zstFile = join(dir, `rollout-2026-02-01T00-00-00-${zstdUuid}.jsonl.zst`)
      const zstText = [
        {
          timestamp: '2026-02-01T00:00:00.000Z', ordinal: 0, type: 'session_meta',
          payload: { id: zstdUuid, cwd: '/fixture/zst', model: 'gpt-5', history_mode: 'paginated' },
        },
        {
          timestamp: '2026-02-01T00:00:01.000Z', ordinal: 1, type: 'event_msg',
          payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'u_z1', content: [{ type: 'text', text: '压缩会话' }] } },
        },
        {
          timestamp: '2026-02-01T00:00:02.000Z', ordinal: 2, type: 'event_msg',
          payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'a_z1', content: [{ type: 'Text', text: '压缩回答' }] } },
        },
      ].map((r) => JSON.stringify(r)).join('\n') + '\n'
      writeFileSync(zstFile, zstdCompressSync(Buffer.from(zstText, 'utf8')))
      const mtime = new Date('2026-02-01T00:00:03.000Z')
      utimesSync(zstFile, mtime, mtime)
      const summary = await codexAdapter.readSummary(zstFile, 'fallback', mtime.getTime(), 100)
      expect(summary).toMatchObject({ id: zstdUuid, title: '压缩会话', cwd: '/fixture/zst', model: 'gpt-5' })
      const detail = await codexAdapter.parseDetail(zstFile)
      expect(detail).toMatchObject({ id: zstdUuid, title: '压缩会话', cwd: '/fixture/zst', model: 'gpt-5' })
      expect(detail.items.map((x) => `${x.kind}:${x.text ?? ''}`)).toEqual([
        'user:压缩会话', 'assistant:压缩回答',
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('子代理 rollout：按 source 标记子代理并按起始序号过滤继承的父上下文', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-codex-child-'))
    try {
      const childFile = join(dir, 'rollout-2026-03-01T00-00-00-thread_child.jsonl')
      writeFileSync(childFile, [
        {
          timestamp: '2026-03-01T00:00:00.000Z', ordinal: 0, type: 'session_meta',
          payload: {
            id: 'thread_child', session_id: 'thread_child', cwd: '/fixture/sungrow',
            source: {
              subagent: {
                thread_spawn: {
                  parent_thread_id: 'thread_root', depth: 1,
                  agent_path: '/root/toolchain', agent_nickname: 'tool', agent_role: 'worker',
                },
              },
            },
            thread_source: 'subagent',
            subagent_history_start_ordinal: 3,
          },
        },
        {
          timestamp: '2026-03-01T00:00:01.000Z', ordinal: 1, type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '父线程原始需求' }] },
        },
        {
          timestamp: '2026-03-01T00:00:02.000Z', ordinal: 2, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'SubAgentActivity', id: 'old_act', kind: 'completed',
              agentThreadId: 't_sib', agentPath: '/root/sibling',
            },
          },
        },
        {
          timestamp: '2026-03-01T00:00:03.000Z', ordinal: 3, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'UserMessage', id: 'u_own', content: [{ type: 'text', text: '子代理自己的任务' }] },
          },
        },
        {
          timestamp: '2026-03-01T00:00:04.000Z', ordinal: 4, type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'AgentMessage', id: 'a_own', content: [{ type: 'Text', text: '子代理自己的回答' }] },
          },
        },
        {
          timestamp: '2026-03-01T00:00:05.000Z', ordinal: 5, type: 'response_item',
          payload: {
            type: 'agent_message', id: 'amsg_parent', author: '/root', recipient: '/root/toolchain',
            content: [{ type: 'input_text', text: '父线程补充指示' }],
          },
        },
      ].map((r) => JSON.stringify(r)).join('\n') + '\n')

      const sum = await codexAdapter.readSummary(childFile, 'fallback', 456, 100)
      expect(sum).toMatchObject({
        id: 'thread_child', title: '子代理自己的任务', cwd: '/fixture/sungrow',
        isSubagent: true, parentId: 'thread_root', agentPath: '/root/toolchain',
      })
      const detail = await codexAdapter.parseDetail(childFile)
      expect(detail.title).toBe('子代理自己的任务')
      expect(detail.items.map((x) => x.kind)).toEqual(['user', 'assistant', 'user'])
      expect(detail.items.map((x) => x.text)).toEqual([
        '子代理自己的任务', '子代理自己的回答', '父线程补充指示',
      ])
      expect(JSON.stringify(detail.items)).not.toContain('父线程原始需求')
      expect(JSON.stringify(detail.items)).not.toContain('sibling')

      // 没有任何自己消息的子代理：标题回退为去掉 /root/ 的代理路径，不显示未命名会话
      const emptyFile = join(dir, 'rollout-2026-03-01T00-00-01-thread_child_empty.jsonl')
      writeFileSync(emptyFile, [
        {
          timestamp: '2026-03-01T00:00:00.000Z', ordinal: 0, type: 'session_meta',
          payload: {
            id: 'thread_child_empty', cwd: '/fixture/sungrow',
            source: 'subagent',
            agent_path: '/root/toolchain',
            subagent_history_start_ordinal: 2,
          },
        },
        {
          timestamp: '2026-03-01T00:00:01.000Z', ordinal: 1, type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '父线程需求' }] },
        },
      ].map((r) => JSON.stringify(r)).join('\n') + '\n')
      const emptySum = await codexAdapter.readSummary(emptyFile, 'fallback', 456, 100)
      expect(emptySum).toMatchObject({
        id: 'thread_child_empty', title: 'toolchain', isSubagent: true, agentPath: '/root/toolchain',
      })
      expect((await codexAdapter.parseDetail(emptyFile)).items).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('引用了 history_base 的子代理线程不会把父线程前缀并入自己的对话', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-codex-refsub-'))
    try {
      const parentFile = join(dir, 'rollout-2026-03-01T00-00-00-thread_parent.jsonl')
      const childFile = join(dir, 'rollout-2026-03-01T00-00-01-thread_child_ref.jsonl')
      writeFileSync(parentFile, [
        {
          timestamp: '2026-03-01T00:00:00.000Z', type: 'session_meta',
          payload: { id: 'thread_parent', cwd: '/fixture/sungrow', source: 'cli' },
        },
        {
          timestamp: '2026-03-01T00:00:01.000Z', ordinal: 1, type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '父线程隐藏内容' }] },
        },
      ].map((r) => JSON.stringify(r)).join('\n') + '\n')
      writeFileSync(childFile, [
        {
          timestamp: '2026-03-01T00:00:02.000Z', type: 'session_meta',
          payload: {
            id: 'thread_child_ref', cwd: '/fixture/sungrow',
            source: { subagent: { thread_spawn: { parent_thread_id: 'thread_parent', depth: 1, agent_path: '/root/worker' } } },
            history_base: { thread_id: 'thread_parent', end_ordinal_exclusive: 1 },
          },
        },
        {
          timestamp: '2026-03-01T00:00:03.000Z', ordinal: 2, type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '子线程自己的问题' }] },
        },
      ].map((r) => JSON.stringify(r)).join('\n') + '\n')
      const parentSummary = await codexAdapter.readSummary(parentFile, 'thread_parent', 100, 0)
      const childSummary = await codexAdapter.readSummary(childFile, 'thread_child_ref', 200, 0)
      const files = [
        { path: parentFile, size: 0, mtimeMs: 100, summary: parentSummary },
        { path: childFile, size: 0, mtimeMs: 200, summary: childSummary },
      ]
      expect(childSummary).toMatchObject({
        id: 'thread_child_ref', isSubagent: true, parentId: 'thread_parent',
        agentPath: '/root/worker',
      })
      const detail = await codexAdapter.parseDetail(
        childFile,
        files as unknown as Parameters<typeof codexAdapter.parseDetail>[1],
      )
      expect(detail.title).toBe('子线程自己的问题')
      expect(detail.items.map((x) => x.text)).toEqual(['子线程自己的问题'])
      expect(JSON.stringify(detail.items)).not.toContain('父线程隐藏内容')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('V2 多代理：spawn_agent 归一为 spawn_subagent，send_message 与交互事件不重复算子代理', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-codex-v2-agents-'))
    try {
      const file = join(dir, 'rollout-2026-03-02T00-00-00-thread_v2.jsonl')
      writeFileSync(file, [
        {
          timestamp: '2026-03-02T00:00:00.000Z', type: 'session_meta',
          payload: { id: 'thread_v2', cwd: '/fixture/sungrow' },
        },
        {
          timestamp: '2026-03-02T00:00:01.000Z', type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '协调多个子代理' }] },
        },
        {
          timestamp: '2026-03-02T00:00:02.000Z', type: 'response_item',
          payload: {
            type: 'function_call', call_id: 'call_spawn_1', name: 'spawn_agent',
            arguments: JSON.stringify({ message: '检查日志', task_name: 'toolchain', agent_type: 'worker' }),
          },
        },
        {
          timestamp: '2026-03-02T00:00:03.000Z', type: 'response_item',
          payload: {
            type: 'function_call_output', call_id: 'call_spawn_1',
            output: JSON.stringify({ task_name: '/root/toolchain', nickname: '小工' }),
          },
        },
        {
          timestamp: '2026-03-02T00:00:04.000Z', type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'SubAgentActivity', id: 'call_spawn_1', kind: 'started',
              agentThreadId: 't_child', agentPath: '/root/toolchain', model: 'gpt-5',
            },
          },
        },
        {
          timestamp: '2026-03-02T00:00:05.000Z', type: 'response_item',
          payload: {
            type: 'function_call', call_id: 'call_msg_1', name: 'send_message',
            arguments: JSON.stringify({ target: '/root/toolchain', message: '继续查' }),
          },
        },
        {
          timestamp: '2026-03-02T00:00:06.000Z', type: 'response_item',
          payload: { type: 'function_call_output', call_id: 'call_msg_1', output: '' },
        },
        {
          timestamp: '2026-03-02T00:00:07.000Z', type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'SubAgentActivity', id: 'act_interact', kind: 'interacted',
              agentThreadId: 't_child', agentPath: '/root/toolchain',
            },
          },
        },
        {
          timestamp: '2026-03-02T00:00:08.000Z', type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'SubAgentActivity', id: 'act_done', kind: 'completed',
              agentThreadId: 't_child', agentPath: '/root/toolchain', model: 'gpt-5',
            },
          },
        },
        {
          timestamp: '2026-03-02T00:00:09.000Z', type: 'response_item',
          payload: {
            type: 'agent_message', id: 'msg_report', author: '/root/toolchain', recipient: '/root',
            content: [{ type: 'input_text', text: '日志检查完毕' }],
          },
        },
        {
          timestamp: '2026-03-02T00:00:10.000Z', type: 'inter_agent_communication',
          payload: {
            id: 'iac_report_old', author: '/root/toolchain', recipient: '/root',
            content: '旧格式汇报', trigger_turn: false,
          },
        },
      ].map((r) => JSON.stringify(r)).join('\n') + '\n')

      const d = await codexAdapter.parseDetail(file)
      const spawnCalls = d.items.filter((x) => x.kind === 'tool_call' && x.name === 'spawn_subagent')
      expect(spawnCalls).toHaveLength(1)
      expect(spawnCalls[0]).toMatchObject({
        callId: 'call_spawn_1',
        status: 'completed',
        input: { title: 'toolchain', task: '检查日志', task_name: 'toolchain', agent_type: 'worker' },
      })
      const sendCall = d.items.find((x) => x.kind === 'tool_call' && x.callId === 'call_msg_1')
      expect(sendCall).toMatchObject({
        name: 'send_message', input: { target: '/root/toolchain', message: '继续查' },
      })
      expect(d.items.find((x) => x.kind === 'tool_result' && x.callId === 'call_spawn_1'))
        .toMatchObject({ name: 'spawn_subagent' })
      expect(d.items.find((x) => x.kind === 'tool_result' && x.callId === 'call_msg_1'))
        .toMatchObject({ name: 'send_message' })

      const life = d.items.filter((x) => x.kind === 'subagent')
      expect(life).toHaveLength(2)
      expect(life.every((x) => x.parentId === 'call_spawn_1')).toBe(true)
      expect(life.every((x) => x.callId === undefined)).toBe(true)
      expect(life.map((x) => x.name)).toEqual(['toolchain', 'toolchain'])
      expect(life.map((x) => x.status)).toEqual(['in_progress', 'completed'])
      expect(life[1]?.text).toContain('已完成')
      expect(life[1]?.text).not.toContain('completed')

      // 跨代理汇报挂在对应 spawn_subagent 下，不伪装成父线程自己的 assistant 消息
      const reports = d.items.filter((x) =>
        x.kind === 'assistant' && (x.text === '日志检查完毕' || x.text === '旧格式汇报'))
      expect(reports).toHaveLength(2)
      expect(reports.every((x) => x.parentId === 'call_spawn_1')).toBe(true)
      expect(d.items.some((x) =>
        x.kind === 'user' && (x.text === '日志检查完毕' || x.text === '旧格式汇报'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('投递提示的 raw function_call_output 不产生孤立工具输出，工具名回退 name/namespace', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-codex-deliver-'))
    try {
      const file = join(dir, 'rollout-2026-03-07T00-00-00-thread_deliver.jsonl')
      const records = [
        { timestamp: '2026-03-07T00:00:00.000Z', type: 'session_meta', payload: { id: 'thread_deliver', cwd: '/fixture' } },
        {
          timestamp: '2026-03-07T00:00:01.000Z', type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'FunctionCallOutput', id: 'fco_1', name: 'send_message_to_thread',
              namespace: 'codex_app', kind: 'delegation', output: '委派给子代理的提示',
            },
          },
        },
        {
          timestamp: '2026-03-07T00:00:02.000Z', type: 'response_item',
          payload: { type: 'function_call_output', call_id: 'call_deliver', output: '委派给子代理的提示' },
        },
        {
          timestamp: '2026-03-07T00:00:03.000Z', type: 'response_item',
          payload: {
            type: 'function_call_output', call_id: 'call_orphan',
            name: 'read_file', namespace: 'codex_app', output: '文件内容',
          },
        },
      ]
      writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n')
      const d = await codexAdapter.parseDetail(file)
      expect(d.items.filter((x) => x.kind === 'user' && x.text === '委派给子代理的提示')).toHaveLength(1)
      expect(d.items.some((x) => x.kind === 'tool_result' && x.output === '委派给子代理的提示')).toBe(false)
      expect(d.items.find((x) => x.kind === 'tool_result' && x.callId === 'call_orphan'))
        .toMatchObject({ name: 'codex_app__read_file', output: '文件内容' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('AgentMessage 只有 message 字段时摘要与详情仍能显示', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-codex-message-'))
    try {
      const file = join(dir, 'rollout-2026-03-06T03-00-00-thread_msg_field.jsonl')
      const records = [
        { timestamp: '2026-03-06T03:00:00.000Z', type: 'session_meta', payload: { id: 'thread_msg_field' } },
        {
          timestamp: '2026-03-06T03:00:01.000Z', type: 'event_msg',
          payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'am1', message: '旧格式回答' } },
        },
      ]
      writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n')
      const summary = await codexAdapter.readSummary(file, 'thread_msg_field', 100, 0)
      expect(summary.preview).toBe('旧格式回答')
      const d = await codexAdapter.parseDetail(file)
      expect(d.items.find((x) => x.kind === 'assistant' && x.text === '旧格式回答')).toBeTruthy()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('子代理线程自身分页续写仍拼接前几页（不并入父线程对话）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-codex-subcont-'))
    try {
      const rootId = '11111111-1111-5111-8111-111111111111'
      const childId = '22222222-2222-5222-8222-222222222222'
      const contRolloutId = '33333333-3333-5333-8333-333333333333'
      const baseFile = join(dir, `rollout-2026-03-05T01-00-00-${childId}.jsonl`)
      const contFile = join(dir, `rollout-2026-03-05T02-00-00-${childId}_${contRolloutId}.jsonl`)
      const source = { subagent: { thread_spawn: { parent_thread_id: rootId, depth: 1, agent_path: '/root/worker' } } }
      writeFileSync(baseFile, [
        {
          timestamp: '2026-03-05T01:00:00.000Z', type: 'session_meta',
          payload: { id: childId, cwd: '/fixture', source, subagent_history_start_ordinal: 1 },
        },
        {
          timestamp: '2026-03-05T01:00:01.000Z', ordinal: 1, type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '子代理第一页' }] },
        },
      ].map((r) => JSON.stringify(r)).join('\n') + '\n')
      writeFileSync(contFile, [
        {
          timestamp: '2026-03-05T02:00:00.000Z', type: 'session_meta',
          payload: {
            id: childId, cwd: '/fixture', source, subagent_history_start_ordinal: 1,
            history_base: { thread_id: childId, end_ordinal_exclusive: 2 },
          },
        },
        {
          timestamp: '2026-03-05T02:00:01.000Z', ordinal: 3, type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '子代理第二页' }] },
        },
      ].map((r) => JSON.stringify(r)).join('\n') + '\n')
      // 故意让父页 mtime 更新：仍须按 history_base 引用关系选中续页为叶子
      const old = new Date('2026-03-05T01:00:00.000Z')
      const recent = new Date('2026-03-05T02:00:00.000Z')
      utimesSync(baseFile, recent, recent)
      utimesSync(contFile, old, old)
      const baseSummary = await codexAdapter.readSummary(baseFile, childId, recent.getTime(), 0)
      const contSummary = await codexAdapter.readSummary(contFile, childId, old.getTime(), 0)
      const files = [
        { path: baseFile, size: 0, mtimeMs: recent.getTime(), summary: baseSummary },
        { path: contFile, size: 0, mtimeMs: old.getTime(), summary: contSummary },
      ]
      const d = await codexAdapter.parseGroupDetail!(files as unknown as GroupFiles, files as unknown as GroupFiles)
      expect(d.items.filter((x) => x.kind === 'user').map((x) => x.text)).toEqual(['子代理第一页', '子代理第二页'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('attached fork 缺少 forked_from_ordinal_exclusive 时按官方回退规则隐藏父前缀', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-codex-forkcut-'))
    try {
      const parentThreadId = '44444444-4444-5444-8444-444444444444'
      const childId = '55555555-5555-5555-8555-555555555555'
      const parentFile = join(dir, `rollout-2026-03-06T00-00-00-${parentThreadId}_parent_rollout_uuid.jsonl`)
      const childFile = join(dir, `rollout-2026-03-06T01-00-00-${childId}.jsonl`)
      writeFileSync(parentFile, [
        {
          timestamp: '2026-03-06T00:00:00.000Z', ordinal: 0, type: 'session_meta',
          payload: { id: parentThreadId, cwd: '/fixture' },
        },
        {
          timestamp: '2026-03-06T00:00:01.000Z', ordinal: 1, type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '父线程旧内容' }] },
        },
      ].map((r) => JSON.stringify(r)).join('\n') + '\n')
      writeFileSync(childFile, [
        {
          timestamp: '2026-03-06T01:00:00.000Z', ordinal: 0, type: 'session_meta',
          payload: {
            id: childId, cwd: '/fixture', attached_thread: true, forked_from_id: parentThreadId,
            history_base: { thread_id: 'parent_rollout_uuid', end_ordinal_exclusive: 2 },
          },
        },
        {
          timestamp: '2026-03-06T01:00:00.500Z', ordinal: 1, type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '父线程旧内容' }] },
        },
        {
          timestamp: '2026-03-06T01:00:01.000Z', ordinal: 2, type: 'event_msg',
          payload: { type: 'turn_aborted' },
        },
        {
          timestamp: '2026-03-06T01:00:02.000Z', ordinal: 3, type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '子线程自己的问题' }] },
        },
      ].map((r) => JSON.stringify(r)).join('\n') + '\n')
      const old = new Date('2026-03-06T00:00:00.000Z')
      const recent = new Date('2026-03-06T01:00:00.000Z')
      utimesSync(parentFile, old, old)
      utimesSync(childFile, recent, recent)
      const parentSummary = await codexAdapter.readSummary(parentFile, parentThreadId, old.getTime(), 0)
      const childSummary = await codexAdapter.readSummary(childFile, childId, recent.getTime(), 0)
      const files = [
        { path: parentFile, size: 0, mtimeMs: old.getTime(), summary: parentSummary },
        { path: childFile, size: 0, mtimeMs: recent.getTime(), summary: childSummary },
      ]
      const d = await codexAdapter.parseGroupDetail!(files as unknown as GroupFiles, files as unknown as GroupFiles)
      expect(d.items.filter((x) => x.kind === 'user').map((x) => x.text)).toEqual(['子线程自己的问题'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

