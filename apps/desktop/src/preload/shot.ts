import { contextBridge, ipcRenderer } from 'electron'
import type { ScreenshotOverlayInit } from '@lingshell/shared'

// 截图覆盖层窗口的 preload：只暴露初始化数据、确认 / 取消 / 首帧已画好 / 偏好 / 贴图 / OCR / 插入文字
const CHANNELS = new Set(['shot:ready', 'shot:drawn', 'shot:confirm', 'shot:pin', 'shot:cancel', 'shot:prefs', 'shot:ocr', 'shot:ocr-languages', 'shot:copy-text', 'shot:insert-text'])

interface OcrReply { ok: boolean; text: string; error?: string }

contextBridge.exposeInMainWorld('shotAPI', {
  onInit: (h: (init: ScreenshotOverlayInit) => void) => {
    const f = (_e: unknown, v: ScreenshotOverlayInit) => h(v)
    ipcRenderer.on('shot:init', f)
    return () => ipcRenderer.removeListener('shot:init', f)
  },
  onReset: (h: () => void) => {
    const f = () => h()
    ipcRenderer.on('shot:reset', f)
    return () => ipcRenderer.removeListener('shot:reset', f)
  },
  send: (channel: string, ...args: unknown[]) => {
    if (CHANNELS.has(channel)) ipcRenderer.send(channel, ...args)
  },
  ocr: (dataUrl: string, lang?: string) => new Promise<OcrReply>((resolve) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const listener = (_e: unknown, msg: { id?: string; result?: OcrReply }) => {
      if (!msg || msg.id !== id || !msg.result) return
      ipcRenderer.removeListener('shot:ocr-result', listener)
      resolve(msg.result)
    }
    ipcRenderer.on('shot:ocr-result', listener)
    ipcRenderer.send('shot:ocr', { id, dataUrl, ...(lang ? { lang } : {}) })
  }),
  ocrLanguages: () => new Promise<string[]>((resolve) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const listener = (_e: unknown, msg: { id?: string; langs?: unknown }) => {
      if (!msg || msg.id !== id) return
      ipcRenderer.removeListener('shot:ocr-languages-result', listener)
      resolve(Array.isArray(msg.langs) ? msg.langs.filter((x): x is string => typeof x === 'string') : [])
    }
    ipcRenderer.on('shot:ocr-languages-result', listener)
    ipcRenderer.send('shot:ocr-languages', { id })
    setTimeout(() => {
      ipcRenderer.removeListener('shot:ocr-languages-result', listener)
      resolve([])
    }, 8000)
  }),
  copyText: (text: string) => {
    ipcRenderer.send('shot:copy-text', text)
  },
  insertText: (text: string, mode?: 'insert' | 'attach') => {
    ipcRenderer.send('shot:insert-text', text, mode)
  },
})
