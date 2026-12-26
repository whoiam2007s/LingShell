// 语音输入音频处理纯函数：任意采样率重采样到 16k 单声道、转 PCM16、计算 RMS。
// 与 DOM 无关，便于单测；实际采集在 recorder.ts。

export const TARGET_SAMPLE_RATE = 16000
/** 每个音频包 100ms（16k） */
export const CHUNK_SAMPLES = 1600

export function concatFloat32(a: Float32Array, b: Float32Array): Float32Array {
  if (!a.length) return b
  if (!b.length) return a
  const out = new Float32Array(a.length + b.length)
  out.set(a, 0)
  out.set(b, a.length)
  return out
}

/**
 * 重采样器：把 inputRate 的 Float32 单声道数据盒式平均降到 16k。
 * 跨次调用保留未消费的余数，避免 44.1k 这类非整数倍率产生节拍噪声。
 * 输入采样率恰好 16k 时直接透传（不复制）。
 */
export function createResampler(inputRate: number): (input: Float32Array) => Float32Array {
  const ratio = inputRate / TARGET_SAMPLE_RATE
  let pending: Float32Array = new Float32Array(0)
  return (input: Float32Array): Float32Array => {
    if (!input.length) return new Float32Array(0)
    if (ratio === 1) return pending.length ? concatFloat32(pending, input) : input
    const data = pending.length ? concatFloat32(pending, input) : input
    const outLen = Math.floor(data.length / ratio)
    if (outLen <= 0) {
      pending = data
      return new Float32Array(0)
    }
    const consumed = Math.floor(outLen * ratio)
    const out = new Float32Array(outLen)
    for (let i = 0; i < outLen; i++) {
      const start = Math.floor(i * ratio)
      const end = Math.max(start + 1, Math.min(data.length, Math.floor((i + 1) * ratio)))
      let sum = 0
      for (let j = start; j < end; j++) sum += data[j]
      out[i] = sum / (end - start)
    }
    pending = data.slice(consumed)
    return out
  }
}

/** 浮点 [-1,1] → PCM16，超界钳制 */
export function floatToPcm16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff)
  }
  return out
}

/** 均方根音量（0–1 左右），用于静音检测和动效电平 */
export function rms(samples: Float32Array): number {
  if (!samples.length) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}
