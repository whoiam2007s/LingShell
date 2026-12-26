// @vitest-environment jsdom
// 主窗口输入框语音口令接线：发送时把插入后的完整草稿交给 onSubmit；换行只插入；空正文发送不改选区。
import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent, waitFor } from '@testing-library/react'
import { useRef, useState } from 'react'
import type { SpeechStartResult, SpeechStatus } from '@lingshell/shared'
import type { VoiceSpeechApi } from './useVoiceSession.js'

const hoisted = vi.hoisted(() => ({
  speech: null as unknown as VoiceSpeechApi,
  system: {} as Record<string, unknown>,
}))
const speech = () => hoisted.speech

vi.mock('../../client/index.js', () => ({
  client: {
    speech: {
      status: () => speech().status(),
      stopEngine: () => speech().stopEngine(),
      startSession: () => speech().startSession(),
      audio: (...args: Parameters<VoiceSpeechApi['audio']>) => speech().audio(...args),
      endSession: (...args: Parameters<VoiceSpeechApi['endSession']>) => speech().endSession(...args),
      cancelSession: (...args: Parameters<VoiceSpeechApi['cancelSession']>) => speech().cancelSession(...args),
      polish: (...args: Parameters<VoiceSpeechApi['polish']>) => speech().polish(...args),
      cancelPolish: (...args: Parameters<VoiceSpeechApi['cancelPolish']>) => speech().cancelPolish(...args),
    },
    settings: { get: async () => ({ system: hoisted.system }) },
    on: () => () => {},
  },
}))

const recorderMock = vi.hoisted(() => ({
  impl: null as null | ((cb: unknown) => Promise<{ stop: () => void; spectrum: () => null }>),
}))
vi.mock('./recorder.js', () => ({
  startVoiceRecorder: (cb: unknown) => recorderMock.impl!(cb),
}))

import { useVoiceInput } from './useVoiceInput.js'

const READY: SpeechStatus = { runtimeAvailable: true, localReady: true, init: { phase: 'done' }, engine: { state: 'stopped' } }

function Harness({ initial = '', onSubmit }: {
  initial?: string
  onSubmit?: (text: string) => void
}) {
  const [input, setInput] = useState(initial)
  const [, setCaret] = useState(0)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const v = useVoiceInput({
    input,
    onInput: setInput,
    taRef,
    onCaret: setCaret,
    canChat: true,
    onSubmit,
  })
  return (
    <div>
      <button type="button" data-start disabled={!v.ready} onClick={v.start}>start</button>
      <button type="button" data-stop onClick={v.stop}>stop</button>
      <span data-phase>{v.phase}</span>
      <textarea ref={taRef} data-input value={input} onChange={(e) => setInput(e.target.value)} />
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

describe('useVoiceInput 语音口令', () => {
  it('句尾说发送：把插入后的完整草稿交给 onSubmit', async () => {
    recorderMock.impl = async () => ({ stop: vi.fn(), spectrum: () => null })
    hoisted.system = { voicePolish: false }
    hoisted.speech = makeSpeech({ endSession: async () => ({ text: '帮我看一下 nginx，发送。' }) })
    const onSubmit = vi.fn()
    const { container } = render(<Harness onSubmit={onSubmit} />)
    await runVoice(container)
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('帮我看一下 nginx'))
    expect((container.querySelector('[data-input]') as HTMLTextAreaElement).value).toBe('帮我看一下 nginx')
  })

  it('已有草稿时发送口令会把旧草稿一起发出', async () => {
    recorderMock.impl = async () => ({ stop: vi.fn(), spectrum: () => null })
    hoisted.system = { voicePolish: false }
    hoisted.speech = makeSpeech({ endSession: async () => ({ text: '补充一句，发送' }) })
    const onSubmit = vi.fn()
    const { container } = render(<Harness initial="旧内容" onSubmit={onSubmit} />)
    await waitFor(() => expect((container.querySelector('[data-start]') as HTMLButtonElement).disabled).toBe(false))
    const ta = container.querySelector('[data-input]') as HTMLTextAreaElement
    ta.setSelectionRange(ta.value.length, ta.value.length)
    fireEvent.click(container.querySelector('[data-start]')!)
    await waitFor(() => expect(container.querySelector('[data-phase]')?.textContent).toBe('recording'))
    fireEvent.click(container.querySelector('[data-stop]')!)
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('旧内容补充一句'))
  })

  it('只说发送且无正文：发送已有草稿且不删除选区文本', async () => {
    recorderMock.impl = async () => ({ stop: vi.fn(), spectrum: () => null })
    hoisted.system = { voicePolish: false }
    hoisted.speech = makeSpeech({ endSession: async () => ({ text: '发送' }) })
    const onSubmit = vi.fn()
    const { container } = render(<Harness initial="旧草稿" onSubmit={onSubmit} />)
    await waitFor(() => expect((container.querySelector('[data-start]') as HTMLButtonElement).disabled).toBe(false))
    const ta = container.querySelector('[data-input]') as HTMLTextAreaElement
    ta.setSelectionRange(1, 3)
    fireEvent.click(container.querySelector('[data-start]')!)
    await waitFor(() => expect(container.querySelector('[data-phase]')?.textContent).toBe('recording'))
    fireEvent.click(container.querySelector('[data-stop]')!)
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('旧草稿'))
    expect((container.querySelector('[data-input]') as HTMLTextAreaElement).value).toBe('旧草稿')
  })

  it('换行口令只追加换行，不发送', async () => {
    recorderMock.impl = async () => ({ stop: vi.fn(), spectrum: () => null })
    hoisted.system = { voicePolish: false }
    hoisted.speech = makeSpeech({ endSession: async () => ({ text: '第一段，换行' }) })
    const onSubmit = vi.fn()
    const { container } = render(<Harness onSubmit={onSubmit} />)
    await runVoice(container)
    await waitFor(() => expect((container.querySelector('[data-input]') as HTMLTextAreaElement).value).toBe('第一段\n'))
    expect(onSubmit).not.toHaveBeenCalled()
  })
})
