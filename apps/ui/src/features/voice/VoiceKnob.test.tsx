// @vitest-environment jsdom
// 悬浮球语音旋钮：录音时在圆钮内持续绘制环形频谱，不能是空白或只画一帧。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
vi.mock('../../lib/appearance.js', () => ({ useLook: () => ({ look: { uiEffects: true } }) }))

import { render, act, fireEvent } from '@testing-library/react'
import { VoiceKnob } from './VoiceKnob.js'

describe('VoiceKnob 圆钮频谱', () => {
  const calls: Record<string, number> = {}
  let raf: FrameRequestCallback | undefined
  let rafCalls = 0

  beforeEach(() => {
    for (const k of Object.keys(calls)) delete calls[k]
    raf = undefined
    rafCalls = 0
    const grad = { addColorStop: () => {} }
    const ctx = new Proxy({} as Record<string | symbol, unknown>, {
      get(_t, prop) {
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => grad
        const key = String(prop)
        return () => {
          calls[key] = (calls[key] ?? 0) + 1
        }
      },
      set() { return true },
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 28, bottom: 28, width: 28, height: 28, toJSON: () => ({}),
    } as DOMRect)
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { raf = cb; rafCalls += 1; return rafCalls })
    vi.stubGlobal('cancelAnimationFrame', () => {})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('录音中绘制环形尖刺并持续调度下一帧，点击可停止', async () => {
    const onClick = vi.fn()
    const zeros = () => new Uint8Array(512)
    const { getByRole } = render(
      <VoiceKnob phase="recording" level={0.4} spectrum={zeros} onClick={onClick} />,
    )
    expect(raf).toBeTypeOf('function')
    expect(rafCalls).toBe(1)
    await act(async () => { raf?.(16) })
    expect(calls.stroke ?? 0).toBeGreaterThanOrEqual(20)
    expect(calls.quadraticCurveTo ?? 0).toBeGreaterThanOrEqual(16)
    expect(calls.arc ?? 0).toBeGreaterThanOrEqual(2)
    expect(rafCalls).toBe(2)
    fireEvent.click(getByRole('button'))
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})
