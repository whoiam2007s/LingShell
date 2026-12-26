// @vitest-environment jsdom
// 停止（finalizing）期间取消：仍要让主进程取消会话，且延迟返回的识别结果不能再写回输入框。
import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent, waitFor } from '@testing-library/react'
import type { SpeechStartResult, SpeechStatus } from '@lingshell/shared'
import { useVoiceSession, type VoiceSpeechApi } from './useVoiceSession.js'

const recorderMock = vi.hoisted(() => ({
  impl: null as null | ((cb: unknown) => Promise<{ stop: () => void; spectrum: () => null }>),
}))
vi.mock('./recorder.js', () => ({
  startVoiceRecorder: (cb: unknown) => recorderMock.impl!(cb),
}))

const READY: SpeechStatus = { runtimeAvailable: true, localReady: true, init: { phase: 'done' }, engine: { state: 'stopped' } }

function Harness({ speech, resetKey, onFinal }: { speech: VoiceSpeechApi; resetKey?: string; onFinal?: (t: string) => void }) {
  const v = useVoiceSession({
    speech,
    loadPrefs: async () => ({ polish: false }),
    getContext: () => '',
    onFinal: (t) => onFinal?.(t),
    resetKey,
  })
  return (
    <div>
      <button type="button" data-start disabled={!v.ready} onClick={v.start}>start</button>
      <button type="button" data-stop onClick={v.stop}>stop</button>
      <button type="button" data-cancel onClick={v.cancel}>cancel</button>
      <span data-phase>{v.phase}</span>
    </div>
  )
}

function makeSpeech(overrides: Partial<VoiceSpeechApi> = {}): VoiceSpeechApi {
  return {
    status: async () => READY,
    stopEngine: async () => READY,
    startSession: async (): Promise<SpeechStartResult> => ({ sessionId: 's1' }),
    audio: async () => ({ text: '' }),
    endSession: async () => ({ text: '识别文本' }),
    cancelSession: async () => {},
    polish: async (_id, text) => ({ text, polished: false }),
    cancelPolish: async () => {},
    ...overrides,
  }
}

describe('useVoiceSession 停止后取消 / 切换会话', () => {
  it('finalizing 期间点取消会取消主进程会话，endSession 迟到返回也不再 onFinal', async () => {
    recorderMock.impl = async () => ({ stop: vi.fn(), spectrum: () => null })
    let resolveEnd!: (v: { text: string }) => void
    const endSession = vi.fn(() => new Promise<{ text: string }>((resolve) => { resolveEnd = resolve }))
    const cancelSession = vi.fn(async () => {})
    const onFinal = vi.fn()
    const speech = makeSpeech({ endSession, cancelSession })
    const { container } = render(<Harness speech={speech} onFinal={onFinal} />)
    const q = (s: string) => container.querySelector(s) as HTMLElement
    await waitFor(() => expect((q('[data-start]') as HTMLButtonElement).disabled).toBe(false))

    fireEvent.click(q('[data-start]'))
    await waitFor(() => expect(q('[data-phase]').textContent).toBe('recording'))
    fireEvent.click(q('[data-stop]'))
    await waitFor(() => expect(endSession).toHaveBeenCalledTimes(1))
    expect(q('[data-phase]').textContent).toBe('finalizing')

    fireEvent.click(q('[data-cancel]'))
    expect(q('[data-phase]').textContent).toBe('idle')
    expect(cancelSession).toHaveBeenCalledWith('s1')

    resolveEnd({ text: '迟到的识别文本' })
    await new Promise((r) => setTimeout(r, 0))
    expect(onFinal).not.toHaveBeenCalled()
    expect(q('[data-phase]').textContent).toBe('idle')
  })

  it('切换会话（resetKey 变化）会取消录音并通知主进程', async () => {
    recorderMock.impl = async () => ({ stop: vi.fn(), spectrum: () => null })
    const cancelSession = vi.fn(async () => {})
    const onFinal = vi.fn()
    const speech = makeSpeech({ cancelSession, endSession: async () => ({ text: '不应写入' }) })
    const { container, rerender } = render(<Harness speech={speech} resetKey="sess-a" onFinal={onFinal} />)
    const q = (s: string) => container.querySelector(s) as HTMLElement
    await waitFor(() => expect((q('[data-start]') as HTMLButtonElement).disabled).toBe(false))

    fireEvent.click(q('[data-start]'))
    await waitFor(() => expect(q('[data-phase]').textContent).toBe('recording'))

    rerender(<Harness speech={speech} resetKey="sess-b" onFinal={onFinal} />)
    await waitFor(() => expect(q('[data-phase]').textContent).toBe('idle'))
    expect(cancelSession).toHaveBeenCalledWith('s1')
    expect(onFinal).not.toHaveBeenCalled()
  })
})
