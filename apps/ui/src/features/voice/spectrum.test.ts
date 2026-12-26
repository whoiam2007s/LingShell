import { describe, it, expect } from 'vitest'
import { mapSpectrum } from './spectrum.js'

describe('语音频谱映射', () => {
  it('空数据返回全 0，且不改长度', () => {
    const out = new Float32Array(56).fill(1)
    mapSpectrum(new Uint8Array(0), out)
    expect(out.length).toBe(56)
    expect(Array.from(out)).toEqual(new Array(56).fill(0))
  })

  it('满幅频谱映射为 1，长度与输出一致', () => {
    const out = new Float32Array(56)
    mapSpectrum(new Uint8Array(512).fill(255), out)
    expect(out.length).toBe(56)
    expect(Math.min(...out)).toBe(1)
    expect(Math.max(...out)).toBe(1)
  })

  it('低频能量集中在前几根柱，高频柱保持为 0', () => {
    const freq = new Uint8Array(512)
    freq[1] = 255
    const out = mapSpectrum(freq, new Float32Array(56))
    expect(out[0]).toBeGreaterThan(0.9)
    expect(out[out.length - 1]).toBe(0)
    // 只影响低频区域，后面大部分柱应为 0
    expect(Array.from(out).filter((v) => v > 0).length).toBeLessThan(10)
  })

  it('极短频谱（2 个 bin）也不会越界或除零', () => {
    const out = mapSpectrum(new Uint8Array([0, 200]), new Float32Array(8))
    expect(out.length).toBe(8)
    expect(out[0]).toBeCloseTo(200 / 255, 5)
    expect(Number.isFinite(out[7])).toBe(true)
  })
})
