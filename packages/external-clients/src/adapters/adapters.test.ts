import { describe, it, expect } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { claudeAdapter } from './claude.js'
import { codexAdapter } from './codex.js'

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

  it('权限映射包含四档且越权档位需要风险确认', () => {
    expect(claudeAdapter.permissions()).toHaveLength(4)
    expect(claudeAdapter.permissions().find((p) => p.mode === 'trust')).toMatchObject({
      cliMode: 'bypassPermissions',
      needsRiskAck: true,
    })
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

  it('权限映射同时带沙箱与审批策略，越权档位需要风险确认', () => {
    expect(codexAdapter.permissions()).toHaveLength(4)
    expect(codexAdapter.permissions().find((p) => p.mode === 'auto')).toMatchObject({
      sandbox: 'workspace-write',
      approvalPolicy: 'on-request',
    })
    expect(codexAdapter.permissions().find((p) => p.mode === 'trust')).toMatchObject({
      sandbox: 'danger-full-access',
      approvalPolicy: 'never',
      needsRiskAck: true,
    })
  })
})
