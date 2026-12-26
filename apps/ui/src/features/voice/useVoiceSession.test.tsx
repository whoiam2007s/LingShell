// @vitest-environment jsdom
// 启动阶段（等主进程返回 sessionId）取消语音：要让主进程停掉引擎启动，且下次能正常重新开始。
import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent, waitFor } from '@testing-library/react'
import type { SpeechStartResult, SpeechStatus } from '@lingshell/shared'
import { useVoiceSession, type VoiceSpeechApi } from './useVoiceSession.js'

const READY: SpeechStatus = { runtimeAvailable: true, localReady: true, init: { phase: 'done' }, engine: { state: 'stopped' } }

function Harness({ speech }: { speech: VoiceSpeechApi }) {
  const v = useVoiceSession({
    speech,
    loadPrefs: async () => ({}),
    getContext: () => '',
    onFinal: () => {},
  })
  return (
    <div>
      <button type="button" data-start disabled={!v.ready} onClick={v.start}>start</button>
      <button type="button" data-cancel onClick={v.cancel}>cancel</button>
      <span data-phase>{v.phase}</span>
      <span data-error>{v.error}</span>
    </div>
  )
}

describe('useVoiceSession 启动中取消', () => {
  it('取消时调用 stopEngine，旧启动失败后仍可再次开始', async () => {
    const deferreds: { resolve: (v: SpeechStartResult) => void; reject: (e: Error) => void }[] = []
    const startSession = vi.fn(() => new Promise<SpeechStartResult>((resolve, reject) => {
      deferreds.push({ resolve, reject })
    }))
    const stopEngine = vi.fn(async () => READY)
    const speech: VoiceSpeechApi = {
      status: async () => READY,
      stopEngine,
      startSession,
      audio: async () => ({ text: '' }),
      endSession: async () => ({ text: '' }),
      cancelSession: async () => {},
      polish: async (_id, text) => ({ text, polished: false }),
      cancelPolish: async () => {},
    }
    const { container } = render(<Harness speech={speech} />)
    const q = (s: string) => container.querySelector(s)!
    await waitFor(() => expect((q('[data-start]') as HTMLButtonElement).disabled).toBe(false))

    fireEvent.click(q('[data-start]'))
    await waitFor(() => expect(startSession).toHaveBeenCalledTimes(1))
    expect(q('[data-phase]').textContent).toBe('starting')

    // 正在加载模型（startSession 未返回）时关闭语音
    fireEvent.click(q('[data-cancel]'))
    expect(q('[data-phase]').textContent).toBe('idle')
    expect(stopEngine).toHaveBeenCalledTimes(1)

    // 旧启动随后被主进程中止并 reject：不能把界面变成报错状态
    deferreds[0].reject(new Error('语音引擎已停止'))
    await waitFor(() => expect(q('[data-phase]').textContent).toBe('idle'))
    expect(q('[data-error]').textContent).toBe('')

    // 再次点击能重新发起 startSession，而不是卡在「已有语音输入正在进行」
    fireEvent.click(q('[data-start]'))
    await waitFor(() => expect(startSession).toHaveBeenCalledTimes(2))
    expect(q('[data-phase]').textContent).toBe('starting')
    expect(q('[data-error]').textContent).toBe('')
  })
})
