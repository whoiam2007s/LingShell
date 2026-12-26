import { contextBridge, ipcRenderer } from 'electron'
import type {
  BallView, SpeechAudioResult, SpeechEndResult, SpeechPolishResult, SpeechStartResult, SpeechStatus,
} from '@lingshell/shared'

// 悬浮球窗口的 preload：只暴露它要的几个通道（状态推送 + 拖动 / 悬停 / 点击 / 右键 / 去处理 / 快速输入），
// 不给通用 invoke；语音输入只开放 speech 相关方法，设置只读取语音偏好两个字段。
const CHANNELS = new Set([
  'ball:ready', 'ball:enter', 'ball:leave', 'ball:expand', 'ball:layoutReady',
  'ball:dragStart', 'ball:drag', 'ball:dragEnd', 'ball:click', 'ball:menu', 'ball:openSession',
  'ball:quickToggle', 'ball:toggleMain', 'ball:showMain', 'ball:quickClose', 'ball:quickSubmit',
  'ball:watchdogPause', 'ball:openTransfers', 'ball:hideBall',
])

contextBridge.exposeInMainWorld('ballAPI', {
  onState: (h: (v: BallView) => void) => {
    const f = (_e: unknown, v: BallView) => h(v)
    ipcRenderer.on('ball:state', f)
    return () => ipcRenderer.removeListener('ball:state', f)
  },
  send: (channel: string, ...args: unknown[]) => { if (CHANNELS.has(channel)) ipcRenderer.send(channel, ...args) },
  speech: {
    status: () => ipcRenderer.invoke('speech:status') as Promise<SpeechStatus>,
    stopEngine: () => ipcRenderer.invoke('speech:stopEngine') as Promise<SpeechStatus>,
    startSession: () => ipcRenderer.invoke('speech:startSession') as Promise<SpeechStartResult>,
    audio: (sessionId: string, pcm: Int16Array) =>
      ipcRenderer.invoke('speech:audio', sessionId, pcm) as Promise<SpeechAudioResult>,
    endSession: (sessionId: string) => ipcRenderer.invoke('speech:endSession', sessionId) as Promise<SpeechEndResult>,
    cancelSession: (sessionId: string) => ipcRenderer.invoke('speech:cancelSession', sessionId) as Promise<void>,
    polish: (id: string, text: string, context?: string) =>
      ipcRenderer.invoke('speech:polish', id, text, context) as Promise<SpeechPolishResult>,
    cancelPolish: (id: string) => ipcRenderer.invoke('speech:cancelPolish', id) as Promise<void>,
    // 只把语音偏好两个字段交给渲染层，不暴露完整设置
    prefs: async () => {
      const s = await ipcRenderer.invoke('settings:get') as {
        system?: { voiceSilenceStopSec?: number; voicePolish?: boolean }
      } | null
      return { silenceStopSec: s?.system?.voiceSilenceStopSec, polish: s?.system?.voicePolish }
    },
  },
})
