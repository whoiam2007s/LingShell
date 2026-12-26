// @vitest-environment jsdom
// 悬浮球快速输入：语音句尾「发送」口令直接走 ball:quickSubmit，不需再按回车。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act, fireEvent, waitFor } from '@testing-library/react'
import type { BallView, SpeechStartResult, SpeechStatus } from '@lingshell/shared'

vi.mock('../lib/appearance.js', () => ({ useLook: () => ({ look: { uiEffects: false } }) }))

const recorderMock = vi.hoisted(() => ({
  impl: null as null | ((cb: unknown) => Promise<{ stop: () => void; spectrum: () => null }>),
}))
vi.mock('../features/voice/recorder.js', () => ({
  startVoiceRecorder: (cb: unknown) => recorderMock.impl!(cb),
}))

import { Ball } from './Ball.js'

const READY: SpeechStatus = { runtimeAvailable: true, localReady: true, init: { phase: 'done' }, engine: { state: 'stopped' } }

const VIEW: BallView = {
  locked: false, look: 'idle', badge: 0, sessionCount: 0, theme: 'dark', kind: 'dark', size: 52, quickOpen: true,
  sessions: [], approvals: [], watchdog: { paused: false, firing: 0 }, transfers: { active: 0 },
  expanded: true, side: 'right', valign: 'top',
}

describe('Ball 语音口令发送', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    delete (window as unknown as { ballAPI?: unknown }).ballAPI
  })

  it('快速输入里说「检查磁盘，发送」直接提交，不打开主窗口', async () => {
    recorderMock.impl = async () => ({ stop: vi.fn(), spectrum: () => null })
    let push: ((v: BallView) => void) | null = null
    const send = vi.fn()
    ;(window as unknown as { ballAPI: unknown }).ballAPI = {
      onState: (h: (v: BallView) => void) => { push = h; return () => {} },
      send,
      speech: {
        status: async () => READY,
        stopEngine: async () => READY,
        startSession: async (): Promise<SpeechStartResult> => ({ sessionId: 's1' }),
        audio: async () => ({ text: '' }),
        endSession: async () => ({ text: '检查磁盘，发送' }),
        cancelSession: async () => {},
        polish: async (_id: string, text: string) => ({ text, polished: false }),
        cancelPolish: async () => {},
        prefs: async () => ({ silenceStopSec: 3, polish: false }),
      },
    }
    render(<Ball />)
    act(() => push?.(VIEW))

    await waitFor(() => expect(document.querySelector('[data-voice-btn]')).toBeTruthy())
    fireEvent.click(document.querySelector('[data-voice-btn]')!)
    await waitFor(() => expect(document.querySelector('[data-voice-knob]')?.getAttribute('title')).toBe('点击停止并整理'))
    fireEvent.click(document.querySelector('[data-voice-knob]')!)

    await waitFor(() => expect(send).toHaveBeenCalledWith('ball:quickSubmit', 'ask', '检查磁盘'))
  })
})
