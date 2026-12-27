import { describe, expect, it } from 'vitest'
import { buildExternalPromptText, splitExternalAttachments } from './externalPrompt.js'

const ctx = {
  kind: 'context' as const,
  ctx: 'terminal' as const,
  name: '本地 1',
  text: 'hello',
}

describe('buildExternalPromptText', () => {
  it('无附件时只返回原话', () => {
    expect(buildExternalPromptText({ text: '你好' })).toBe('你好')
  })

  it('顺序为原话 → Skill → 上下文 → 终端块 → 路径块', () => {
    const out = buildExternalPromptText({
      text: '看看这个',
      skills: [{ name: 'ops-check', body: '先检查磁盘' }],
      contexts: [ctx],
      termBlocks: [{ terminalTitle: '本地 1', command: 'df -h', exitCode: 0, output: '/dev/sda 50%' }],
      paths: [{ kind: 'file', path: '/tmp/a.txt' }],
      platform: 'linux',
    })
    const order = [
      '看看这个',
      '用户指定使用的 Skill：ops-check',
      '先检查磁盘',
      '<context type="terminal" name="本地 1">',
      '[终端块] 终端「本地 1」里的命令（退出码 0）：',
      '[附带的本地路径]',
      '- 文件：/tmp/a.txt',
    ].map((x) => out.indexOf(x))
    expect(order.every((n) => n >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('没有正文的 Skill 只列名字与优先级说明', () => {
    const out = buildExternalPromptText({ text: 'hi', skills: [{ name: 'a' }] })
    expect(out).toContain('用户指定使用的 Skill：a')
    expect(out).toContain('请优先读取并严格遵循上述 Skill 的完整指令')
    expect(out).not.toContain('以下是 Skill「a」的完整指令')
  })
})

describe('splitExternalAttachments', () => {
  it('拆分 context / 路径 / 图片', () => {
    const r = splitExternalAttachments([
      ctx,
      { kind: 'dir', path: '/tmp' },
      { kind: 'image', name: 'a.png', mediaType: 'image/png', data: 'xx' },
    ])
    expect(r.contexts).toHaveLength(1)
    expect(r.paths).toEqual([{ kind: 'dir', path: '/tmp' }])
    expect(r.images).toEqual([{ name: 'a.png', mediaType: 'image/png', data: 'xx' }])
  })
})
