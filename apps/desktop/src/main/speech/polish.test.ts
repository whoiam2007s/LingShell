import { describe, it, expect } from 'vitest'
import type { DshController } from '@lingshell/dsh-controller'
import { VoicePolisher, buildPolishInput, cleanPolished } from './polish.js'

describe('语音文本二次整理', () => {
  it('cleanPolished 去掉首尾空白与整段代码块', () => {
    expect(cleanPolished('  你好，世界。  ')).toBe('你好，世界。')
    expect(cleanPolished('```text\n帮我看看 nginx 日志。\n```')).toBe('帮我看看 nginx 日志。')
  })

  it('调用一次性 complete 成功返回整理文本', async () => {
    const calls: unknown[][] = []
    const fake = {
      complete: async (...args: unknown[]) => { calls.push(args); return '  请帮我查看 nginx 错误日志。 ' },
    } as unknown as DshController
    const p = new VoicePolisher(fake)
    const res = await p.polish('id1', '  帮我看看nginx错误日志 ')
    expect(res).toEqual({ text: '请帮我查看 nginx 错误日志。', polished: true })
    expect(calls).toHaveLength(1)
    // source 标记为 voice-polish（用于用量统计区分）
    expect(calls[0]).toContain('voice-polish')
    // 提示词要求真正校对（含应用术语与常见同音误识别），不能原样照抄
    const systemPrompt = String(calls[0][0])
    expect(systemPrompt).toContain('终端')
    expect(systemPrompt).toContain('问 AI')
    expect(systemPrompt).toContain('不要原样照抄')
    expect(systemPrompt).toContain('同音')
  })

  it('把当前输入框内容作为上下文传给模型，并指示只输出语音整理结果', async () => {
    const calls: unknown[][] = []
    const fake = {
      complete: async (...args: unknown[]) => { calls.push(args); return '顺便看下错误日志' },
    } as unknown as DshController
    const p = new VoicePolisher(fake)
    const res = await p.polish('id-ctx', ' 顺便看下错误日志 ', '帮我检查 nginx，')
    expect(res).toEqual({ text: '顺便看下错误日志', polished: true })
    const userPrompt = String(calls[0][1])
    expect(userPrompt).toContain('帮我检查 nginx，')
    expect(userPrompt).toContain('顺便看下错误日志')
    expect(String(calls[0][0])).toContain('上下文')
  })

  it('没有输入框上下文时原文直传，buildPolishInput 截断过长上下文', () => {
    expect(buildPolishInput('原文')).toBe('原文')
    expect(buildPolishInput('原文', '   ')).toBe('原文')
    const long = 'a'.repeat(6000) + '尾部词'
    const built = buildPolishInput('原文', long)
    expect(built).toContain('尾部词')
    expect(built.length).toBeLessThan(6000)
  })

  it('模型失败 / 超时时回退原文', async () => {
    const failing = { complete: async () => { throw new Error('boom') } } as unknown as DshController
    const p1 = new VoicePolisher(failing)
    expect(await p1.polish('id2', '原文')).toEqual({ text: '原文', polished: false, error: 'boom' })

    const slow = {
      complete: (_sys: string, _user: string, signal: AbortSignal) => new Promise((_res, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      }),
    } as unknown as DshController
    const p2 = new VoicePolisher(slow, 20)
    const r = await p2.polish('id3', '原文')
    expect(r.text).toBe('原文')
    expect(r.polished).toBe(false)
    expect(r.error).toBeTruthy()
  })

  it('空文本不调用模型；cancel 会中止进行中的任务', async () => {
    let called = 0
    let aborted = false
    const ctrl = {
      complete: (_s: string, _u: string, signal: AbortSignal) => {
        called++
        return new Promise<string>((_res, reject) => {
          signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')) })
        })
      },
    } as unknown as DshController
    const p = new VoicePolisher(ctrl)
    expect(await p.polish('e', '   ')).toEqual({ text: '', polished: false })
    expect(called).toBe(0)
    const task = p.polish('id4', '说话内容')
    p.cancel('id4')
    const r = await task
    expect(aborted).toBe(true)
    expect(r.text).toBe('说话内容')
  })
})
