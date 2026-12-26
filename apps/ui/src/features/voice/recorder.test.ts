// @vitest-environment jsdom
// 录音器初始化失败时不能漏掉麦克风音轨 / AudioContext。
import { describe, it, expect, vi, afterEach } from 'vitest'
import { startVoiceRecorder } from './recorder.js'

describe('startVoiceRecorder 初始化失败清理', () => {
  const origAudio = window.AudioContext
  const origDevices = navigator.mediaDevices
  afterEach(() => {
    window.AudioContext = origAudio
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: origDevices })
    vi.restoreAllMocks()
  })

  function setup(Ctx: new () => unknown, getUserMedia: ReturnType<typeof vi.fn>) {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
    window.AudioContext = Ctx as unknown as typeof AudioContext
  }

  it('AudioContext 节点创建抛错时停止音轨并关闭上下文', async () => {
    const track = { stop: vi.fn() }
    const stream = { getTracks: () => [track] }
    const close = vi.fn(async () => {})
    const sourceDisconnect = vi.fn()
    class FakeCtx {
      sampleRate = 48000
      destination = {}
      close = close
      createMediaStreamSource() { return { connect: vi.fn(), disconnect: sourceDisconnect } }
      createScriptProcessor() { throw new Error('processor failed') }
    }
    const getUserMedia = vi.fn(async () => stream)
    setup(FakeCtx, getUserMedia)
    await expect(startVoiceRecorder({ onChunk: vi.fn(), onError: vi.fn() })).rejects.toThrow('processor failed')
    expect(track.stop).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    expect(sourceDisconnect).toHaveBeenCalledTimes(1)
  })

  it('节点 connect 抛错时也释放资源', async () => {
    const track = { stop: vi.fn() }
    const stream = { getTracks: () => [track] }
    const close = vi.fn(async () => {})
    const disconnect = vi.fn()
    class FakeCtx {
      sampleRate = 48000
      destination = {}
      close = close
      createMediaStreamSource() {
        return { connect: () => { throw new Error('connect failed') }, disconnect }
      }
      createScriptProcessor() { return { connect: vi.fn(), disconnect } }
      createAnalyser() { return { disconnect } }
      createGain() { return { gain: { value: 0 }, connect: vi.fn(), disconnect } }
    }
    setup(FakeCtx, vi.fn(async () => stream))
    await expect(startVoiceRecorder({ onChunk: vi.fn(), onError: vi.fn() })).rejects.toThrow('connect failed')
    expect(track.stop).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    expect(disconnect).toHaveBeenCalled()
  })
})
