// 语音采集 / 识别 / 整理的状态机（与具体输入框解耦，主窗口输入框与悬浮球快速输入共用）：
// 懒启动本地引擎 → 录 16k PCM → 实时部分文本 + 静音自动停/手动停 → 结束识别 →
// 可选一次性 LLM 整理（把当前输入框内容作为上下文）→ 交给调用方处理。
// 末尾独立口令（发送 / 换行 / 取消 / 重来）在整理前解析，调用方按动作插入或发送。
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  tr, type SpeechAudioResult, type SpeechEndResult, type SpeechPolishResult, type SpeechStartResult, type SpeechStatus,
} from '@lingshell/shared'
import { startVoiceRecorder, type VoiceRecorder } from './recorder.js'
import { parseVoiceCommand, type VoiceFinalAction } from './voiceCommand.js'

export type { VoiceFinalAction } from './voiceCommand.js'

export type VoicePhase = 'idle' | 'starting' | 'recording' | 'finalizing' | 'polishing' | 'error'

const MAX_RECORD_MS = 120_000
const NO_SPEECH_TIMEOUT_MS = 8_000

export function errorText(e: unknown): string {
  const name = (e as { name?: string })?.name
  if (name === 'NotAllowedError' || name === 'SecurityError') return tr('麦克风权限被拒绝，请在系统设置中允许本应用使用麦克风')
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return tr('没有找到可用的麦克风')
  if (name === 'NotReadableError' || name === 'TrackStartError') return tr('麦克风被其它程序占用或无法打开')
  const msg = String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
  return msg || tr('语音输入失败')
}

export interface VoiceSpeechApi {
  status(): Promise<SpeechStatus>
  stopEngine(): Promise<SpeechStatus>
  startSession(): Promise<SpeechStartResult>
  audio(sessionId: string, pcm: Int16Array): Promise<SpeechAudioResult>
  endSession(sessionId: string): Promise<SpeechEndResult>
  cancelSession(sessionId: string): Promise<void>
  polish(id: string, text: string, context?: string): Promise<SpeechPolishResult>
  cancelPolish(id: string): Promise<void>
}

export interface VoicePrefs {
  silenceStopSec?: number
  polish?: boolean
}

export interface VoiceSessionOptions {
  speech: VoiceSpeechApi
  /** 读取语音偏好（静音秒数 / 是否整理）；失败时按默认值 */
  loadPrefs: () => Promise<VoicePrefs>
  /** 当前输入框已有内容，作为整理上下文（读取最新值） */
  getContext: () => string
  /** 开始录音前同步调用：记录光标位置、让输入框失焦等（可选） */
  onBegin?: () => void
  /** 识别完成：最终正文与动作（send / newline / insert 由调用方处理；cancel / restart 不会回调） */
  onFinal: (text: string, action: VoiceFinalAction) => void
  /** 是否允许开始（默认 true，如主窗口要求 canChat） */
  canStart?: boolean
  /** 本地模型状态变化订阅（可选）；返回取消订阅函数 */
  subscribeStatus?: (handler: (status: SpeechStatus) => void) => () => void
  /** 变化时重新拉取一次状态（如悬浮球每次打开快速输入面板） */
  readyKey?: unknown
  /** 变化时取消进行中的语音（如主窗口切换会话），避免识别结果写进另一个会话 */
  resetKey?: unknown
}

export interface VoiceSessionController {
  ready: boolean
  phase: VoicePhase
  overlayOpen: boolean
  transcript: string
  elapsedMs: number
  level: number
  error: string
  /** 实时频谱（0–255 字节）；未采集时为 null */
  spectrum: () => Uint8Array | null
  start: () => void
  stop: () => void
  cancel: () => void
  retry: () => void
}

export function useVoiceSession(options: VoiceSessionOptions): VoiceSessionController {
  const [ready, setReady] = useState(false)
  const [phase, setPhase] = useState<VoicePhase>('idle')
  const [transcript, setTranscript] = useState('')
  const [elapsedMs, setElapsedMs] = useState(0)
  const [level, setLevel] = useState(0)
  const [error, setError] = useState('')

  const speechRef = useRef(options.speech)
  speechRef.current = options.speech
  const loadPrefsRef = useRef(options.loadPrefs)
  loadPrefsRef.current = options.loadPrefs
  const getContextRef = useRef(options.getContext)
  getContextRef.current = options.getContext
  const onBeginRef = useRef(options.onBegin)
  onBeginRef.current = options.onBegin
  const onFinalRef = useRef(options.onFinal)
  onFinalRef.current = options.onFinal
  const canStartRef = useRef(options.canStart !== false)
  canStartRef.current = options.canStart !== false
  const subscribeRef = useRef(options.subscribeStatus)
  subscribeRef.current = options.subscribeStatus
  const readyKey = options.readyKey
  const resetKey = options.resetKey
  const resetKeyRef = useRef(resetKey)

  const readyRef = useRef(ready)
  readyRef.current = ready
  const phaseRef = useRef<VoicePhase>('idle')
  const runRef = useRef(0)
  const sessionRef = useRef<string | null>(null)
  /** 正在等主进程返回 sessionId 的那次启动（run 编号）；取消时要让主进程停掉引擎启动 */
  const pendingStartRef = useRef<number | null>(null)
  const stopChainRef = useRef<Promise<unknown>>(Promise.resolve())
  const recorderRef = useRef<VoiceRecorder | null>(null)
  const sendChainRef = useRef<Promise<void>>(Promise.resolve())
  const partialRef = useRef('')
  const polishIdRef = useRef<string | null>(null)
  const startRef = useRef<() => void>(() => {})
  const silenceStopSecRef = useRef(3)
  const polishEnabledRef = useRef(true)

  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const startTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const maxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const noiseFloorRef = useRef(0.008)
  const speechStartedRef = useRef(false)
  const speechConsecRef = useRef(0)
  const lastVoiceAtRef = useRef(0)
  const levelRef = useRef(0)

  const setPhaseBoth = useCallback((p: VoicePhase) => {
    phaseRef.current = p
    setPhase(p)
  }, [])

  const resetToIdle = useCallback(() => {
    setPhaseBoth('idle')
    setTranscript('')
    setError('')
    setElapsedMs(0)
    levelRef.current = 0
    setLevel(0)
  }, [setPhaseBoth])

  const stopRecorder = useCallback(() => {
    const r = recorderRef.current
    recorderRef.current = null
    if (r) r.stop()
  }, [])

  const clearTimers = useCallback(() => {
    if (elapsedTimerRef.current) { clearInterval(elapsedTimerRef.current); elapsedTimerRef.current = null }
    if (startTimeoutRef.current) { clearTimeout(startTimeoutRef.current); startTimeoutRef.current = null }
    if (maxTimerRef.current) { clearTimeout(maxTimerRef.current); maxTimerRef.current = null }
  }, [])

  // 启动阶段（首次加载本地模型可能较久）用户关掉语音时，主进程还没返回 sessionId，
  // 没法 cancelSession，只能让主进程停掉引擎启动；否则下次点击会报「已有语音输入正在进行」。
  const abortPendingStart = useCallback(() => {
    if (pendingStartRef.current === null) return
    pendingStartRef.current = null
    const stop = speechRef.current.stopEngine
    if (typeof stop === 'function') {
      stopChainRef.current = Promise.resolve(stop()).catch(() => {})
    }
  }, [])

  const failInternal = useCallback((msg: string, run: number) => {
    if (run !== runRef.current) return
    stopRecorder()
    clearTimers()
    const sid = sessionRef.current
    sessionRef.current = null
    if (sid) void speechRef.current.cancelSession(sid).catch(() => {})
    levelRef.current = 0
    setLevel(0)
    setError(msg)
    setPhaseBoth('error')
  }, [clearTimers, setPhaseBoth, stopRecorder])

  const stopInternal = useCallback((run: number) => {
    if (phaseRef.current !== 'recording') return
    setPhaseBoth('finalizing')
    const sid = sessionRef.current
    // 等分片发完 / endSession 返回期间保留 sessionId：此时用户点取消仍能通知主进程取消会话
    stopRecorder()
    clearTimers()
    levelRef.current = 0
    setLevel(0)
    if (!sid) { sessionRef.current = null; setPhaseBoth('idle'); return }
    void (async () => {
      let raw = partialRef.current.trim()
      try {
        await sendChainRef.current.catch(() => {})
        if (run !== runRef.current) return
        const res = await speechRef.current.endSession(sid)
        if (run !== runRef.current) return
        raw = (res.text || raw || '').trim()
      } catch (e) {
        if (run !== runRef.current) return
        if (!raw) { failInternal(errorText(e), run); return }
      } finally {
        if (sessionRef.current === sid) sessionRef.current = null
      }
      if (!raw) { failInternal(tr('没有识别到语音，请重试'), run); return }
      const parsed = parseVoiceCommand(raw)
      if (parsed.action === 'cancel') { resetToIdle(); return }
      if (parsed.action === 'restart') {
        resetToIdle()
        startRef.current()
        return
      }
      if (parsed.action === 'send' && !parsed.text && !getContextRef.current().trim()) {
        resetToIdle()
        return
      }
      let finalText = parsed.text
      if (polishEnabledRef.current && finalText) {
        setPhaseBoth('polishing')
        const pid = `vpolish-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        polishIdRef.current = pid
        try {
          const pr = await speechRef.current.polish(pid, finalText, getContextRef.current())
          if (run !== runRef.current) return
          if (pr.text.trim()) finalText = pr.text.trim()
        } catch {
          // 整理失败 / 超时用识别原文
        }
        if (polishIdRef.current === pid) polishIdRef.current = null
        if (run !== runRef.current) return
      }
      const action: VoiceFinalAction = parsed.action === 'send' ? 'send'
        : parsed.action === 'newline' ? 'newline' : 'insert'
      onFinalRef.current(finalText, action)
      resetToIdle()
    })()
  }, [clearTimers, failInternal, resetToIdle, setPhaseBoth, stopRecorder])

  const handleAudioLevel = useCallback((rmsVal: number, run: number) => {
    const ph = phaseRef.current
    if (run !== runRef.current || (ph !== 'recording' && ph !== 'starting')) return
    const now = Date.now()
    const noise = noiseFloorRef.current
    const threshold = Math.max(0.015, Math.min(0.035, noise * 1.5 + 0.008))
    if (!speechStartedRef.current) {
      if (rmsVal < threshold) noiseFloorRef.current = noise * 0.9 + rmsVal * 0.1
      if (rmsVal > threshold) {
        speechConsecRef.current += 1
        if (speechConsecRef.current >= 2) {
          speechStartedRef.current = true
          lastVoiceAtRef.current = now
          if (startTimeoutRef.current) { clearTimeout(startTimeoutRef.current); startTimeoutRef.current = null }
        }
      } else {
        speechConsecRef.current = 0
      }
    } else if (rmsVal > threshold) {
      lastVoiceAtRef.current = now
    } else if (now - lastVoiceAtRef.current >= silenceStopSecRef.current * 1000) {
      stopInternal(run)
      return
    }
    const target = Math.min(1, rmsVal * 7)
    levelRef.current = levelRef.current * 0.65 + target * 0.35
    setLevel(levelRef.current)
  }, [stopInternal])

  const start = useCallback(() => {
    if (!readyRef.current || !canStartRef.current) return
    if (phaseRef.current !== 'idle' && phaseRef.current !== 'error') return
    const run = ++runRef.current
    onBeginRef.current?.()
    partialRef.current = ''
    noiseFloorRef.current = 0.008
    speechStartedRef.current = false
    speechConsecRef.current = 0
    levelRef.current = 0
    setLevel(0)
    setTranscript('')
    setError('')
    setElapsedMs(0)
    setPhaseBoth('starting')

    void (async () => {
      let sessionId: string | null = null
      let recorder: VoiceRecorder | null = null
      try {
        const prefs = await loadPrefsRef.current().catch(() => ({} as VoicePrefs))
        silenceStopSecRef.current = Math.max(1, Math.min(10, Math.round(prefs.silenceStopSec ?? 3)))
        polishEnabledRef.current = prefs.polish !== false
        if (run !== runRef.current) return
        // 上一次取消触发的 stopEngine 还没返回时先等一下，避免旧的引擎启动状态把新启动顶掉
        await stopChainRef.current.catch(() => {})
        if (run !== runRef.current) return
        pendingStartRef.current = run
        let res: SpeechStartResult
        try {
          res = await speechRef.current.startSession()
        } finally {
          if (pendingStartRef.current === run) pendingStartRef.current = null
        }
        sessionId = res.sessionId
        sessionRef.current = sessionId
        if (run !== runRef.current) {
          sessionRef.current = null
          void speechRef.current.cancelSession(sessionId).catch(() => {})
          return
        }
        recorder = await startVoiceRecorder({
          onChunk: (pcm, rmsVal) => {
            if (run !== runRef.current) return
            const sid = sessionId
            if (!sid) return
            sendChainRef.current = sendChainRef.current.then(async () => {
              if (run !== runRef.current) return
              const ph = phaseRef.current
              if (ph !== 'recording' && ph !== 'starting') return
              const r = await speechRef.current.audio(sid, pcm)
              if (run === runRef.current && r.text && r.text !== partialRef.current) {
                partialRef.current = r.text
                setTranscript(r.text)
              }
            }).catch(() => {})
            handleAudioLevel(rmsVal, run)
          },
          onError: (msg) => { failInternal(msg, run) },
        })
        if (run !== runRef.current) {
          recorder.stop()
          return
        }
        recorderRef.current = recorder
        setPhaseBoth('recording')
        const startedAt = Date.now()
        elapsedTimerRef.current = setInterval(() => {
          if (run === runRef.current) setElapsedMs(Date.now() - startedAt)
        }, 200)
        startTimeoutRef.current = setTimeout(() => {
          if (run === runRef.current && phaseRef.current === 'recording' && !speechStartedRef.current) {
            failInternal(tr('没有检测到语音，请重试'), run)
          }
        }, NO_SPEECH_TIMEOUT_MS)
        maxTimerRef.current = setTimeout(() => {
          if (run === runRef.current && phaseRef.current === 'recording') stopInternal(run)
        }, MAX_RECORD_MS)
      } catch (e) {
        if (run !== runRef.current) return
        if (recorder) recorder.stop()
        const sid = sessionRef.current ?? sessionId
        sessionRef.current = null
        if (sid) void speechRef.current.cancelSession(sid).catch(() => {})
        failInternal(errorText(e), run)
      }
    })()
  }, [failInternal, handleAudioLevel, setPhaseBoth, stopInternal])
  startRef.current = start

  const stop = useCallback(() => {
    if (phaseRef.current === 'recording') stopInternal(runRef.current)
  }, [stopInternal])

  const cancel = useCallback(() => {
    if (phaseRef.current === 'idle') return
    ++runRef.current
    stopRecorder()
    clearTimers()
    abortPendingStart()
    const sid = sessionRef.current
    sessionRef.current = null
    if (sid) void speechRef.current.cancelSession(sid).catch(() => {})
    const pid = polishIdRef.current
    polishIdRef.current = null
    if (pid) void speechRef.current.cancelPolish(pid).catch(() => {})
    resetToIdle()
  }, [abortPendingStart, clearTimers, resetToIdle, stopRecorder])

  // 切换会话 / 输入目标变化：立即取消进行中的语音，防止识别结果插入到新目标
  useEffect(() => {
    if (resetKeyRef.current === resetKey) return
    resetKeyRef.current = resetKey
    cancel()
  }, [resetKey, cancel])

  const retry = useCallback(() => {
    if (phaseRef.current === 'error') start()
  }, [start])

  const spectrum = useCallback(() => recorderRef.current?.spectrum() ?? null, [])

  // 状态订阅：本地模型准备好才显示麦克风按钮
  useEffect(() => {
    let alive = true
    speechRef.current.status().then((s) => { if (alive) setReady(s.localReady) }).catch(() => {})
    const off = subscribeRef.current?.((s) => setReady(s.localReady))
    return () => { alive = false; off?.() }
  }, [])

  // 需要时（如悬浮球每次打开快速输入面板）重新拉取状态
  useEffect(() => {
    if (readyKey === undefined) return
    let alive = true
    speechRef.current.status().then((s) => { if (alive) setReady(s.localReady) }).catch(() => {})
    return () => { alive = false }
  }, [readyKey])

  // Esc 取消（输入框失焦后键盘事件落到窗口）
  useEffect(() => {
    if (phase === 'idle') return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        cancel()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [phase, cancel])

  // 卸载：中止采集、结束会话、取消整理，不把结果写进别的输入框
  useEffect(() => () => {
    ++runRef.current
    stopRecorder()
    clearTimers()
    abortPendingStart()
    const sid = sessionRef.current
    sessionRef.current = null
    if (sid) void speechRef.current.cancelSession(sid).catch(() => {})
    const pid = polishIdRef.current
    polishIdRef.current = null
    if (pid) void speechRef.current.cancelPolish(pid).catch(() => {})
  }, [abortPendingStart, clearTimers, stopRecorder])

  return {
    ready,
    phase,
    overlayOpen: phase !== 'idle',
    transcript,
    elapsedMs,
    level,
    error,
    spectrum,
    start,
    stop,
    cancel,
    retry,
  }
}
