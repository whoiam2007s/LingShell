import { describe, it, expect } from 'vitest'
import { createResampler, floatToPcm16, rms, concatFloat32 } from './audio.js'

describe('语音输入音频处理', () => {
  it('48k → 16k 用 3 点平均，跨块保持相位', () => {
    const r = createResampler(48000)
    const a = new Float32Array([0, 1, 2, 3, 4, 5])
    expect(Array.from(r(a))).toEqual([1, 4])
    const b = new Float32Array([6, 7, 8])
    // 3 的倍数关系：每 3 个输入样本出 1 个输出
    expect(Array.from(r(b))).toEqual([7])
    expect(Array.from(r(new Float32Array([9, 10, 11])))).toEqual([10])
  })

  it('44.1k 非整数倍率：短输入攒够再出，长度约等于输入 / 2.75625', () => {
    const r = createResampler(44100)
    const small = r(new Float32Array([0.5, 0.5]))
    expect(small.length).toBe(0)
    const out = r(new Float32Array(4410))
    expect(out.length).toBe(1600)
    expect(Array.from(r(new Float32Array(3))).length).toBe(1)
  })

  it('16k 透传且保留余数', () => {
    const r = createResampler(16000)
    const a = new Float32Array([1, 2])
    expect(r(a)).toBe(a)
  })

  it('floatToPcm16 钳制并四舍五入', () => {
    const pcm = floatToPcm16(new Float32Array([0, 1, -1, 2, -2, 0.5]))
    expect(Array.from(pcm)).toEqual([0, 32767, -32768, 32767, -32768, Math.round(0.5 * 0x7fff)])
  })

  it('rms 与 concat', () => {
    expect(rms(new Float32Array([1, -1, 1, -1]))).toBeCloseTo(1)
    expect(rms(new Float32Array(0))).toBe(0)
    expect(Array.from(concatFloat32(new Float32Array([1]), new Float32Array([2, 3])))).toEqual([1, 2, 3])
  })
})
