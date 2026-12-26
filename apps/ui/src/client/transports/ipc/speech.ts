// AppClient 的语音输入 IPC 实现（接口见 packages/shared/src/protocol/client/speech.ts，
// 主进程见 apps/desktop/src/main/speech/）
import type {
  SpeechApi,
  SpeechStatus,
  SpeechStartResult,
  SpeechAudioResult,
  SpeechEndResult,
  SpeechPolishResult,
} from '@lingshell/shared'

export function createSpeechIpc(): SpeechApi {
  return {
    speech: {
      status: () => window.electronAPI.invoke('speech:status') as Promise<SpeechStatus>,
      initLocal: () => window.electronAPI.invoke('speech:initLocal') as Promise<SpeechStatus>,
      cancelInit: () => window.electronAPI.invoke('speech:cancelInit') as Promise<SpeechStatus>,
      stopEngine: () => window.electronAPI.invoke('speech:stopEngine') as Promise<SpeechStatus>,
      startSession: () => window.electronAPI.invoke('speech:startSession') as Promise<SpeechStartResult>,
      audio: (sessionId, pcm) => window.electronAPI.invoke('speech:audio', sessionId, pcm) as Promise<SpeechAudioResult>,
      endSession: (sessionId) => window.electronAPI.invoke('speech:endSession', sessionId) as Promise<SpeechEndResult>,
      cancelSession: (sessionId) => window.electronAPI.invoke('speech:cancelSession', sessionId) as Promise<void>,
      polish: (id, text, context) => window.electronAPI.invoke('speech:polish', id, text, context) as Promise<SpeechPolishResult>,
      cancelPolish: (id) => window.electronAPI.invoke('speech:cancelPolish', id) as Promise<void>,
    },
  }
}
