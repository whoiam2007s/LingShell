// AppClient 的语音输入（本地流式 STT）：协议类型见 ../types.ts，渲染层实现见
// apps/ui/src/client/transports/ipc/speech.ts，主进程注册见 apps/desktop/src/main/speech/
import type { SpeechStatus, SpeechStartResult, SpeechAudioResult, SpeechEndResult, SpeechPolishResult } from '../types.js'

export interface SpeechApi {
  speech: {
    status(): Promise<SpeechStatus>
    initLocal(): Promise<SpeechStatus>
    cancelInit(): Promise<SpeechStatus>
    stopEngine(): Promise<SpeechStatus>
    startSession(): Promise<SpeechStartResult>
    audio(sessionId: string, pcm: Int16Array): Promise<SpeechAudioResult>
    endSession(sessionId: string): Promise<SpeechEndResult>
    cancelSession(sessionId: string): Promise<void>
    polish(id: string, text: string, context?: string): Promise<SpeechPolishResult>
    cancelPolish(id: string): Promise<void>
  }
}
