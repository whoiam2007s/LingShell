import { contextBridge, ipcRenderer } from 'electron'

// 贴图置顶窗口的 preload：接收图片并支持关闭
type PinInit = { dataUrl: string; ratio?: number }
const listeners = new Set<(v: PinInit) => void>()
let lastInit: PinInit | null = null
ipcRenderer.on('pin:init', (_e, v: PinInit) => {
  lastInit = v
  for (const h of listeners) h(v)
})
contextBridge.exposeInMainWorld('pinAPI', {
  onInit: (h: (v: PinInit) => void) => {
    listeners.add(h)
    if (lastInit) h(lastInit)
    return () => { listeners.delete(h) }
  },
  close: () => {
    ipcRenderer.send('pin:close')
  },
})
