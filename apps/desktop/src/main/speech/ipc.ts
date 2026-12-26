// 语音输入 IPC 注册（通道与 packages/shared/src/protocol/client/speech.ts 一致）。
import { ipcMain } from 'electron'
import type { DshController } from '@lingshell/dsh-controller'
import type { MainContext } from '../core/index.js'
import { SpeechService, type SpeechServiceOptions } from './service.js'

export function registerSpeechIpc(ctx: MainContext, controller: DshController, opts?: SpeechServiceOptions) {
  const speech = new SpeechService(ctx, controller, opts)
  ipcMain.handle('speech:status', () => speech.status())
  ipcMain.handle('speech:initLocal', () => speech.initLocal())
  ipcMain.handle('speech:cancelInit', () => speech.cancelInit())
  ipcMain.handle('speech:stopEngine', () => speech.stopEngine())
  ipcMain.handle('speech:startSession', () => speech.startSession())
  ipcMain.handle('speech:audio', (_e, sessionId: string, pcm: Int16Array) => speech.audio(sessionId, pcm))
  ipcMain.handle('speech:endSession', (_e, sessionId: string) => speech.endSession(sessionId))
  ipcMain.handle('speech:cancelSession', (_e, sessionId: string) => speech.cancelSession(sessionId))
  ipcMain.handle('speech:polish', (_e, id: string, text: string, context?: string) => speech.polish(id, text, context))
  ipcMain.handle('speech:cancelPolish', (_e, id: string) => speech.cancelPolish(id))
  return { speech }
}
