// 麦克风采集：getUserMedia 单声道 → AudioContext 采样 → 重采样 16k → 每 100ms 输出 PCM16 + RMS；
// 同时把同一路信号接进 AnalyserNode，供覆盖层按帧读取实时频谱。不录音落盘、不写日志；
// stop() 立即停掉所有音轨并释放 AudioContext。
import { tr } from '@lingshell/shared'
import { CHUNK_SAMPLES, concatFloat32, createResampler, floatToPcm16, rms } from './audio.js'

export interface VoiceRecorderCallbacks {
  onChunk: (pcm: Int16Array, level: number) => void
  onError: (message: string) => void
}

export interface VoiceRecorder {
  stop: () => void
  /** 实时字节频谱（0–255）；已停止返回 null。数组每次复用，调用方不要长期持有。 */
  spectrum: () => Uint8Array | null
}

export async function startVoiceRecorder(cb: VoiceRecorderCallbacks): Promise<VoiceRecorder> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error(tr('当前环境不支持麦克风'))
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  })
  const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioCtx) {
    stream.getTracks().forEach((t) => t.stop())
    throw new Error(tr('当前环境不支持麦克风'))
  }
  let audioCtx: AudioContext | null = null
  let source: MediaStreamAudioSourceNode | null = null
  let processor: ScriptProcessorNode | null = null
  let analyser: AnalyserNode | null = null
  let mute: GainNode | null = null
  const stopTracks = () => stream.getTracks().forEach((t) => { try { t.stop() } catch { /* ignore */ } })
  try {
    audioCtx = new AudioCtx()
    source = audioCtx.createMediaStreamSource(stream)
    processor = audioCtx.createScriptProcessor(2048, 1, 1)
    analyser = audioCtx.createAnalyser()
    analyser.fftSize = 1024
    analyser.smoothingTimeConstant = 0.72
    analyser.minDecibels = -85
    analyser.maxDecibels = -15
    const freqBuf = new Uint8Array(analyser.frequencyBinCount)
    mute = audioCtx.createGain()
    mute.gain.value = 0 // 不把麦克风声音放出来，避免啸叫；ScriptProcessor 必须接到 destination 才会触发回调
    const resampler = createResampler(audioCtx.sampleRate)
    let pending: Float32Array = new Float32Array(0)
    let stopped = false

    const cleanup = () => {
      if (stopped) return
      stopped = true
      if (processor) processor.onaudioprocess = null
      try { processor?.disconnect() } catch { /* ignore */ }
      try { analyser?.disconnect() } catch { /* ignore */ }
      try { source?.disconnect() } catch { /* ignore */ }
      try { mute?.disconnect() } catch { /* ignore */ }
      stopTracks()
      if (audioCtx) void audioCtx.close().catch(() => {})
    }

    const proc = processor
    const an = analyser
    const src = source
    const gain = mute
    const ctx = audioCtx
    proc.onaudioprocess = (ev) => {
      if (stopped) return
      try {
        const input = ev.inputBuffer.getChannelData(0)
        const resampled = resampler(new Float32Array(input))
        if (!resampled.length) return
        pending = concatFloat32(pending, resampled)
        while (pending.length >= CHUNK_SAMPLES) {
          const chunk = pending.slice(0, CHUNK_SAMPLES)
          pending = pending.slice(CHUNK_SAMPLES)
          cb.onChunk(floatToPcm16(chunk), rms(chunk))
        }
      } catch (e) {
        cleanup()
        cb.onError(String((e as Error)?.message ?? e) || tr('麦克风采集失败'))
      }
    }
    src.connect(an)
    an.connect(proc)
    proc.connect(gain)
    gain.connect(ctx.destination)
    try { await ctx.resume() } catch { /* ignore */ }

    return {
      stop: cleanup,
      spectrum: () => {
        if (stopped) return null
        an.getByteFrequencyData(freqBuf)
        return freqBuf
      },
    }
  } catch (e) {
    // 初始化中途失败（AudioContext 创建 / 节点创建 / connect 抛错）：必须停掉音轨并关闭上下文，否则麦克风一直占着
    stopTracks()
    try { processor?.disconnect() } catch { /* ignore */ }
    try { analyser?.disconnect() } catch { /* ignore */ }
    try { source?.disconnect() } catch { /* ignore */ }
    try { mute?.disconnect() } catch { /* ignore */ }
    if (audioCtx) void audioCtx.close().catch(() => {})
    throw e
  }
}
