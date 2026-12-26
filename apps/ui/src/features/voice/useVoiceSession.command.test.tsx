// @vitest-environment jsdom
// 语音结尾口令：整理前剥离口令、发送/换行动作透传、取消/重来/空正文发送的边界。
import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent, waitFor } from '@testing-library/react'
import type { SpeechStartResult, SpeechStatus } from '@lingshell/shared'
import { useVoiceSession, type VoiceFinalAction, type VoiceSpeechApi } from './useVoiceSession.js'

const recorderMock = vi.hoisted(() => ({
  impl: null as null | ((cb: unknown) => Promise<{ stop: () => void; spectrum: () => null }>),
}))
vi.mock('./recorder.js', () => ({
  startVoiceRecorder: (cb: unknown) => recorderMock.impl!(cb),
}))

const READY: SpeechStatus = { runtimeAvailable: true, localReady: true, init: { phase: 'done' }, engine: { state: 'stopped' } }

function Harness({ speech, context = '', polish = false, onFinal }: {
  speech: VoiceSpeechApi
  context?: string
  polish?: boolean
  onFinal?: (text: string, action: VoiceFinalAction) => void
}) {
  const v = useVoiceSession({
    speech,
    loadPrefs: async () => ({ polish }),
    getContext: () => context,
    onFinal: (text, action) => onFinal?.(text, action),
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
    endSession: async () => ({ text: '' }),
    cancelSession: async () => {},
    polish: async (_id, text) => ({ text, polished: false }),
    cancelPolish: async () => {},
    ...overrides,
  }
}

async function runVoice(container: HTMLElement) {
  const q = (s: string) => container.querySelector(s) as HTMLElement
  await waitFor(() => expect((q('[data-start]') as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(q('[data-start]'))
  await waitFor(() => expect(q('[data-phase]').textContent).toBe('recording'))
  fireEvent.click(q('[data-stop]'))
}

describe('useVoiceSession 语音口令', () => {
  it('整理前剥离发送口令，整理只接收正文，随后回调 send', async () => {
    recorderMock.impl = async () => ({ stop: vi.fn(), spectrum: () => null })
    const polish = vi.fn(async (_id: string, text: string) => ({ text: `整理:${text}`, polished: true }))
    const speech = makeSpeech({ endSession: async () => ({ text: '整理一下这段，发送' }), polish })
    const onFinal = vi.fn()
    const { container } = render(<Harness speech={speech} polish onFinal={onFinal} />)

    await runVoice(container)
    await waitFor(() => expect(onFinal).toHaveBeenCalledWith('整理:整理一下这段', 'send'))
    expect(polish).toHaveBeenCalledWith(expect.any(String), '整理一下这段', '')
    expect(container.querySelector('[data-phase]')?.textContent).toBe('idle')
  })

  it('换行口令透传 newline；普通正文里的口令字样不触发', async () => {
    recorderMock.impl = async () => ({ stop: vi.fn(), spectrum: () => null })
    const onFinal = vi.fn()
    const { container } = render(
      <Harness speech={makeSpeech({ endSession: async () => ({ text: '第一段，换行' }) })} onFinal={onFinal} />,
    )
    await runVoice(container)
    await waitFor(() => expect(onFinal).toHaveBeenCalledWith('第一段', 'newline'))

    onFinal.mockClear()
    const { container: c2 } = render(
      <Harness speech={makeSpeech({ endSession: async () => ({ text: '帮我写一个发送邮件的脚本' }) })} onFinal={onFinal} />,
    )
    await runVoice(c2)
    await waitFor(() => expect(onFinal).toHaveBeenCalledWith('帮我写一个发送邮件的脚本', 'insert'))
  })

  it('取消口令丢弃文本且不整理、不发送', async () => {
    recorderMock.impl = async () => ({ stop: vi.fn(), spectrum: () => null })
    const polish = vi.fn(async (_id: string, text: string) => ({ text, polished: false }))
    const onFinal = vi.fn()
    const speech = makeSpeech({ endSession: async () => ({ text: '不要了' }), polish })
    const { container } = render(<Harness speech={speech} polish onFinal={onFinal} />)

    await runVoice(container)
    await waitFor(() => expect(container.querySelector('[data-phase]')?.textContent).toBe('idle'))
    expect(onFinal).not.toHaveBeenCalled()
    expect(polish).not.toHaveBeenCalled()
  })

  it('发送口令：无正文无草稿不发送；有草稿时回调 send 空正文', async () => {
    recorderMock.impl = async () => ({ stop: vi.fn(), spectrum: () => null })
    const onFinal = vi.fn()
    const { container } = render(
      <Harness speech={makeSpeech({ endSession: async () => ({ text: '发送' }) })} onFinal={onFinal} />,
    )
    await runVoice(container)
    await waitFor(() => expect(container.querySelector('[data-phase]')?.textContent).toBe('idle'))
    expect(onFinal).not.toHaveBeenCalled()

    const { container: c2 } = render(
      <Harness speech={makeSpeech({ endSession: async () => ({ text: '发送' }) })} context="旧草稿" onFinal={onFinal} />,
    )
    await runVoice(c2)
    await waitFor(() => expect(onFinal).toHaveBeenCalledWith('', 'send'))
  })

  it('重来口令丢弃本次识别并立即重新开始录音', async () => {
    recorderMock.impl = async () => ({ stop: vi.fn(), spectrum: () => null })
    let seq = 0
    const startSession = vi.fn(async (): Promise<SpeechStartResult> => ({ sessionId: `s${++seq}` }))
    const cancelSession = vi.fn(async () => {})
    const onFinal = vi.fn()
    const speech = makeSpeech({ startSession, cancelSession, endSession: async () => ({ text: '重来' }) })
    const { container } = render(<Harness speech={speech} onFinal={onFinal} />)

    await runVoice(container)
    await waitFor(() => expect(startSession).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(container.querySelector('[data-phase]')?.textContent).toBe('recording'))
    expect(onFinal).not.toHaveBeenCalled()

    fireEvent.click(container.querySelector('[data-cancel]')!)
    expect(cancelSession).toHaveBeenCalledWith('s2')
  })
})
