// 语音频谱映射：把 AnalyserNode 的线性 FFT 字节频谱重采样成对数间隔的柱值（0..1）。
// 语音能量集中在中低频，对数分桶让低频细节更清楚、高频不至于挤成一条线。

/** 频谱柱数量：约 800px 宽时每根柱间隔 ~13px，小琴箱也足够清晰 */
export const SPECTRUM_BAR_COUNT = 56

/** 覆盖约 45% 的 FFT 频段（44.1k/48k 采样下约 4–10 kHz 以下，足够展示语音） */
const MAX_BIN_FRACTION = 0.42

export function mapSpectrum(freq: Uint8Array, out: Float32Array): Float32Array {
  const n = out.length
  if (!n) return out
  if (!freq.length) {
    out.fill(0)
    return out
  }
  const low = Math.min(1, freq.length - 1)
  const high = Math.max(low, Math.min(freq.length - 1, Math.floor(freq.length * MAX_BIN_FRACTION)))
  const ratio = high / low
  for (let i = 0; i < n; i++) {
    const a = Math.floor(low * Math.pow(ratio, i / n))
    const b = Math.min(freq.length, Math.max(a + 1, Math.floor(low * Math.pow(ratio, (i + 1) / n))))
    let peak = 0
    for (let bin = a; bin < b; bin++) {
      if (freq[bin] > peak) peak = freq[bin]
    }
    out[i] = peak / 255
  }
  return out
}
