// @vitest-environment jsdom
// 覆盖层绘制：录音但没有有效频率数据时也要画合成律动，不能是空白。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
vi.mock('../../lib/appearance.js', () => ({ useLook: () => ({ look: { uiEffects: true } }) }))

import { render, act } from '@testing-library/react'
import { VoiceOverlay } from './VoiceOverlay.js'

describe('VoiceOverlay 频谱绘制', () => {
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
        return (...args: unknown[]) => {
          calls[key] = (calls[key] ?? 0) + 1
          return args.length ? undefined : undefined
        }
      },
      set() { return true },
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 600, bottom: 120, width: 600, height: 120, toJSON: () => ({}),
    } as DOMRect)
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { raf = cb; rafCalls += 1; return rafCalls })
    vi.stubGlobal('cancelAnimationFrame', () => {})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('录音中频谱全 0 时仍按合成律动绘制圆环与横向声波翼', async () => {
    const zeros = () => new Uint8Array(512)
    render(
      <div style={{ position: 'relative', width: 600, height: 120 }}>
        <VoiceOverlay phase="recording" transcript="你好" elapsedMs={1000} level={0} spectrum={zeros}
          error="" onCancel={() => {}} onRetry={() => {}} onStop={() => {}} />
      </div>,
    )
    expect(raf).toBeTypeOf('function')
    expect(rafCalls).toBe(1)
    await act(async () => { raf?.(16) })
    // 圆环尖刺 + 左右翼的频谱柱、包络线、填充都有描边/路径；不是只画了背景
    expect(calls.stroke ?? 0).toBeGreaterThan(100)
    expect(calls.lineTo ?? 0).toBeGreaterThan(100)
    expect(calls.quadraticCurveTo ?? 0).toBeGreaterThan(100)
    // 圆环基础圈、虚线内轨、点状射线、亮弧与粒子
    expect(calls.setLineDash ?? 0).toBeGreaterThan(0)
    expect(calls.arc ?? 0).toBeGreaterThan(20)
    // 关键：每画完一帧必须继续调度下一帧，否则 ResizeObserver 清空一次后画面就永远空白了
    expect(rafCalls).toBe(2)
  })
})
