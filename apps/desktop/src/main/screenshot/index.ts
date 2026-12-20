// 系统截图：捕获所有显示器 → 每个显示器一个无边框覆盖层 → 覆盖层选区域/标注 → 确认后按设置保存/复制/加入对话。
// 快捷键由设置里的 app.screenshot / app.screenshotWindow / app.screenshotFullscreen 决定；
// 窗口矩形吸附用 koffi 直接调 user32 枚举（毫秒级，不启 PowerShell）；支持延迟倒计时、贴图置顶、已有图片/剪贴板图片标注、全部显示器拼接。
import { BrowserWindow, ClipboardItem, app, clipboard, desktopCapturer, globalShortcut, ipcMain, nativeImage, screen } from 'electron'
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveKeybindings, tr, type AppEvent, type AppSettings, type ScreenshotOverlayInit, type ScreenshotPrefs, type ScreenshotRect, type ScreenshotStartOptions, type ScreenshotWindowRect } from '@lingshell/shared'
import { log } from '../core/index.js'
import { currentTheme } from '../app/index.js'
import { disposeOcr, listOcrLanguages, recognizeImage, warmOcr, type OcrResult } from '../ocr/index.js'

export interface ScreenshotDeps {
  win: BrowserWindow
  send(ev: AppEvent): void
  rootDir: string
  getSettings(): AppSettings
}

interface ShotWindowState {
  win: BrowserWindow
  displayId: number
  bounds?: { x: number; y: number; width: number; height: number }
  cursorDisplay: boolean
  ready: boolean
  sent: boolean
  drawn: boolean
  init: ScreenshotOverlayInit | null
  showTimer: NodeJS.Timeout | null
  /** true = 全屏覆盖层可隐藏后复用（预热），false = 图片标注窗口用完即销毁 */
  reusable: boolean
}

interface ShotSession {
  wins: BrowserWindow[]
  states: Map<number, ShotWindowState>
  hiddenMain: boolean
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const rectsOverlap = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
  a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y

const clipToDisplay = (r: ScreenshotWindowRect, w: number, h: number): ScreenshotWindowRect | null => {
  const x1 = Math.max(0, r.x), y1 = Math.max(0, r.y)
  const x2 = Math.min(w, r.x + r.width), y2 = Math.min(h, r.y + r.height)
  if (x2 - x1 < 8 || y2 - y1 < 8) return null
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1, ...(r.title ? { title: r.title } : {}) }
}

type Fn = (...a: unknown[]) => unknown
interface KoffiLib {
  load(lib: string): { func(sig: string): Fn }
  proto(sig: string): unknown
}

const EXCLUDED_CLASSES = new Set(['Progman', 'WorkerW', 'Shell_TrayWnd', 'Windows.UI.Core.CoreWindow'])
type WinApi = {
  list: () => ScreenshotWindowRect[]
  foreground: () => ScreenshotWindowRect | null
  disableTransitions: (hwnd: Buffer) => void
}
let winApi: WinApi | null | undefined

/**
 * Windows：枚举可见、未最小化、有标题、未被 DWM 隐藏的顶层窗口矩形（DIP 坐标）+ 当前前台窗口矩形。
 * 用 koffi 直调 user32，和 globalHotkey 一样从 dsh 会话持久化的依赖位置加载，不另加依赖。
 */
function createWinApi(): WinApi | null {
  if (process.platform !== 'win32') return null
  const koffi = createRequire(import.meta.resolve('@deepseek-ai/dsh-session-persistence-jsonl'))('koffi') as KoffiLib
  const u = koffi.load('user32.dll'), dwm = koffi.load('dwmapi.dll')
  koffi.proto('bool __stdcall EnumWindowsProc(intptr_t hWnd, intptr_t lParam)')
  const enumWindows = u.func('bool __stdcall EnumWindows(EnumWindowsProc *cb, intptr_t lParam)') as unknown as (cb: (hwnd: unknown, lParam: unknown) => boolean, lParam: number) => boolean
  const getForeground = u.func('intptr_t __stdcall GetForegroundWindow()') as () => unknown
  const isVisible = u.func('bool __stdcall IsWindowVisible(intptr_t hWnd)') as (h: unknown) => boolean
  const isIconic = u.func('bool __stdcall IsIconic(intptr_t hWnd)') as (h: unknown) => boolean
  const getText = u.func('int __stdcall GetWindowTextW(intptr_t hWnd, void *buf, int max)') as (h: unknown, buf: Buffer, max: number) => number
  const getClass = u.func('int __stdcall GetClassNameW(intptr_t hWnd, void *buf, int max)') as (h: unknown, buf: Buffer, max: number) => number
  const getRect = u.func('bool __stdcall GetWindowRect(intptr_t hWnd, void *rect)') as (h: unknown, buf: Buffer) => boolean
  const dwmAttr = dwm.func('int __stdcall DwmGetWindowAttribute(intptr_t hwnd, uint32_t attr, void *val, uint32_t size)') as (h: unknown, attr: number, buf: Buffer, size: number) => number
  const setDwmAttr = dwm.func('int __stdcall DwmSetWindowAttribute(intptr_t hwnd, uint32_t attr, void *val, uint32_t size)') as (h: unknown, attr: number, buf: Buffer, size: number) => number
  const titleBuf = Buffer.alloc(512 * 2), classBuf = Buffer.alloc(128 * 2), rectBuf = Buffer.alloc(16), cloakBuf = Buffer.alloc(4)

  const rectOf = (hwnd: unknown): ScreenshotWindowRect | null => {
    try {
      // DWMWA_EXTENDED_FRAME_BOUNDS = 9：可见边框，不含 Win10/11 窗口四周不可见的拖拽边
      let ok = dwmAttr(hwnd, 9, rectBuf, 16) === 0
      if (!ok) ok = getRect(hwnd, rectBuf)
      if (!ok) return null
      const x = rectBuf.readInt32LE(0), y = rectBuf.readInt32LE(4)
      const w = rectBuf.readInt32LE(8) - x, h = rectBuf.readInt32LE(12) - y
      if (w < 40 || h < 40) return null
      // 主进程是 DPI 感知的，Win32 返回物理像素；转成 DIP 才能和 display.bounds 对齐
      const p1 = screen.screenToDipPoint({ x, y })
      const p2 = screen.screenToDipPoint({ x: x + w, y: y + h })
      return { x: p1.x, y: p1.y, width: p2.x - p1.x, height: p2.y - p1.y }
    } catch { return null }
  }

  const list = () => {
    const out: ScreenshotWindowRect[] = []
    const cb = (hwnd: unknown): boolean => {
      try {
        if (!isVisible(hwnd) || isIconic(hwnd)) return true
        // DWMWA_CLOAKED = 14
        if (dwmAttr(hwnd, 14, cloakBuf, 4) === 0 && cloakBuf.readInt32LE(0) !== 0) return true
        const cLen = Number(getClass(hwnd, classBuf, 128)) || 0
        if (EXCLUDED_CLASSES.has(classBuf.toString('utf16le', 0, cLen * 2))) return true
        const tLen = Number(getText(hwnd, titleBuf, 512)) || 0
        if (tLen <= 0) return true
        const title = titleBuf.toString('utf16le', 0, tLen * 2).replace(/[\t\r\n]+/g, ' ').trim().slice(0, 120)
        if (!title) return true
        const r = rectOf(hwnd)
        if (r) out.push({ ...r, title })
      } catch { /* 单个窗口属性读失败不影响其它窗口 */ }
      return true
    }
    enumWindows(cb, 0)
    return out
  }
  const foreground = () => {
    try {
      const h = getForeground()
      if (!h) return null
      return rectOf(h)
    } catch { return null }
  }
  // DWMWA_TRANSITIONS_FORCEDISABLED = 3：禁止窗口显示/隐藏/最小化时的 DWM 缩放淡入动画
  const disableTransitions = (hwnd: Buffer) => {
    try {
      const h = hwnd.length >= 8 ? Number(hwnd.readBigUInt64LE(0)) : hwnd.readUInt32LE(0)
      const val = Buffer.alloc(4)
      val.writeInt32LE(1, 0)
      setDwmAttr(h, 3, val, 4)
    } catch { /* ignore */ }
  }
  return { list, foreground, disableTransitions }
}

function getWinApi(): WinApi | null {
  if (winApi === undefined) {
    try { winApi = createWinApi() } catch (e) {
      log('warn', 'main', 'screenshot', '窗口枚举初始化失败（窗口吸附将不可用）', { error: String(e) })   // i18n-ignore 日志
      winApi = null
    }
  }
  return winApi
}

function disableWindowTransitions(win: BrowserWindow): void {
  try { if (!win.isDestroyed()) getWinApi()?.disableTransitions(win.getNativeWindowHandle()) } catch { /* ignore */ }
}

function enumerateWindows(): ScreenshotWindowRect[] {
  const api = getWinApi()
  if (!api) return []
  try { return api.list() } catch (e) {
    log('warn', 'main', 'screenshot', '枚举窗口失败（窗口吸附将只支持整屏）', { error: String(e) })   // i18n-ignore 日志
    return []
  }
}
function foregroundWindowRect(): ScreenshotWindowRect | null {
  const api = getWinApi()
  if (!api) return null
  try { return api.foreground() } catch { return null }
}

const toAccelerator = (key: string) => key.split('+').map((p) => (p === 'Ctrl' ? 'Control' : p === 'Meta' ? 'Super' : p)).join('+')
const stampOf = () => {
  const d = new Date(), p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

const COMBO_MODES: [string, 'region' | 'window' | 'fullscreen'][] = [
  ['app.screenshot', 'region'],
  ['app.screenshotWindow', 'window'],
  ['app.screenshotFullscreen', 'fullscreen'],
]

export function registerScreenshot(d: ScreenshotDeps): { applyShortcut(): void; dispose(): void; start(opts?: ScreenshotStartOptions): Promise<void> } {
  let session: ShotSession | null = null
  let busy = false
  let appliedAccs: { acc: string; mode: string }[] = []
  let delayTimer: NodeJS.Timeout | null = null
  let countdownWin: BrowserWindow | null = null
  let pendingHiddenMain = false
  let warmTimer: NodeJS.Timeout | null = null
  const pinWindows = new Set<BrowserWindow>()
  /** 所有覆盖层窗口状态（含预热和当前会话） */
  const allStates = new Map<number, ShotWindowState>()
  /** 按显示器缓存的隐藏覆盖层（下次截图直接复用，省掉页面加载） */
  const warmStates = new Map<number, ShotWindowState>()

  const devUrl = () => process.env.LINGSHELL_RENDERER_URL || process.env.ELECTRON_RENDERER_URL
  const shotPage = (): { url: string } | { file: string } => {
    const u = devUrl()
    return u ? { url: `${u.replace(/\/$/, '')}/shot.html` } : { file: join(process.resourcesPath, 'ui', 'shot.html') }
  }
  const preloadPath = (name: string) => join(app.getAppPath(), 'out', 'preload', name)

  interface WarmPin { win: BrowserWindow; loaded: boolean }
  let warmPin: WarmPin | null = null

  /** 贴图窗口内联页面：不依赖 Vite/端口和打包资源，data URL 加载几乎无延迟 */
  const pinHtml = () => {
    const closeTitle = JSON.stringify(tr('关闭')).replace(/</g, '\\u003c')
    return `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden}
.pin-wrap{position:relative;width:100%;height:100%;-webkit-app-region:drag;border-radius:10px;overflow:hidden;box-shadow:0 8px 28px rgba(0,0,0,.35);background:rgba(0,0,0,.01)}
#pin-img{display:block;width:100%;height:100%;object-fit:fill;-webkit-user-drag:none;pointer-events:none}
#pin-close{position:absolute;top:6px;right:6px;width:24px;height:24px;border:0;border-radius:999px;background:rgba(0,0,0,.55);color:#fff;font-size:17px;line-height:22px;cursor:pointer;-webkit-app-region:no-drag;opacity:.78;padding:0}
#pin-close:hover{opacity:1;background:rgba(0,0,0,.85)}
</style></head><body><div id="root"></div><script>
(function(){
  var api=window.pinAPI;
  var root=document.getElementById('root');
  if(!root)return;
  var wrap=document.createElement('div');wrap.className='pin-wrap';
  var img=document.createElement('img');img.id='pin-img';img.alt='';img.draggable=false;
  var btn=document.createElement('button');btn.id='pin-close';btn.title=${closeTitle};btn.textContent='×';
  btn.addEventListener('click',function(e){e.stopPropagation();if(api)api.close()});
  wrap.appendChild(img);wrap.appendChild(btn);root.appendChild(wrap);
  window.addEventListener('keydown',function(e){if(e.key==='Escape'&&api)api.close()});
  if(api)api.onInit(function(v){if(v&&typeof v.dataUrl==='string')img.src=v.dataUrl});
})();
</script></body></html>`
  }

  const makePinEntry = (): WarmPin => {
    const pw = new BrowserWindow({
      x: 0, y: 0, width: 320, height: 240, frame: false, transparent: true, resizable: true, skipTaskbar: true,
      alwaysOnTop: true, hasShadow: false, show: false, focusable: true, backgroundColor: '#00000000', minWidth: 80, minHeight: 60,
      webPreferences: { preload: preloadPath('pin.cjs'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    })
    pw.setAlwaysOnTop(true, 'floating')
    disableWindowTransitions(pw)
    pw.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    const entry: WarmPin = { win: pw, loaded: false }
    pw.webContents.on('dom-ready', () => { entry.loaded = true })
    pw.webContents.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
      if (isMainFrame) log('warn', 'main', 'screenshot', '贴图窗口页面加载失败', { code, desc })   // i18n-ignore 日志
    })
    void pw.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(pinHtml()))
    return entry
  }
  const ensureWarmPin = (): WarmPin => {
    if (warmPin && !warmPin.win.isDestroyed()) return warmPin
    const entry = makePinEntry()
    warmPin = entry
    entry.win.on('closed', () => { if (warmPin === entry) warmPin = null })
    return entry
  }
  const destroyWarmPin = () => {
    const e = warmPin
    warmPin = null
    if (e && !e.win.isDestroyed()) e.win.destroy()
  }

  const restoreHiddenMain = (focus: boolean) => {
    if (d.win.isDestroyed()) return
    if (d.win.isMinimized()) d.win.restore()
    if (focus) { d.win.show(); d.win.focus() } else d.win.showInactive()
  }

  const cancel = () => {
    closeCountdown()
    const s = session
    closeSession()
    if (s?.hiddenMain) restoreHiddenMain(false)
  }
  const closeSession = () => {
    const s = session
    session = null
    busy = false
    if (!s) return
    for (const st of s.states.values()) {
      if (st.showTimer) { clearTimeout(st.showTimer); st.showTimer = null }
      st.sent = false
      st.drawn = false
      st.init = null
      st.cursorDisplay = false
      const keep = st.reusable && warmStates.get(st.displayId) === st && !st.win.isDestroyed()
      if (keep) {
        // 先透明再隐藏，避免个别系统仍对 hide() 播放缩小消失动画
        try { st.win.setOpacity(0); st.win.hide(); st.win.setOpacity(1) } catch { st.win.hide() }
        // 通知渲染层清空上一轮的截图与标注，避免下次复用时残留
        try { if (!st.win.webContents.isDestroyed()) st.win.webContents.send('shot:reset') } catch { /* ignore */ }
      } else {
        allStates.delete(st.win.webContents.id)
        if (!st.win.isDestroyed()) {
          try { st.win.removeAllListeners('closed') } catch { /* ignore */ }
          st.win.destroy()
        }
      }
    }
  }

  const sameBounds = (a?: { x: number; y: number; width: number; height: number }, b?: { x: number; y: number; width: number; height: number }) =>
    !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

  const destroyWarmState = (st: ShotWindowState) => {
    const state = warmStates.get(st.displayId)
    if (state && state.win === st.win) warmStates.delete(st.displayId)
    allStates.delete(st.win.webContents.id)
    if (!st.win.isDestroyed()) {
      try { st.win.removeAllListeners('closed') } catch { /* ignore */ }
      st.win.destroy()
    }
  }

  const createOverlayState = (disp: Electron.Display, reusable: boolean): ShotWindowState => {
    const spec = shotPage()
    const preload = preloadPath('shot.cjs')
    const win = new BrowserWindow({
      x: disp.bounds.x, y: disp.bounds.y, width: disp.bounds.width, height: disp.bounds.height,
      enableLargerThanScreen: true, frame: false, transparent: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      alwaysOnTop: true, skipTaskbar: true, hasShadow: false, show: false, focusable: true,
      backgroundColor: '#000000', title: tr('灵壳截图'),
      webPreferences: { preload, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    })
    // 构造时 Windows 仍会按工作区裁剪高度，立刻按完整显示器区域重设
    win.setBounds(disp.bounds)
    disableWindowTransitions(win)
    const wcId = win.webContents.id
    const st: ShotWindowState = {
      win, displayId: disp.id, bounds: { ...disp.bounds }, cursorDisplay: false,
      ready: false, sent: false, drawn: false, init: null, showTimer: null, reusable,
    }
    allStates.set(wcId, st)
    if (reusable) warmStates.set(disp.id, st)
    win.setAlwaysOnTop(true, 'screen-saver')
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (ev) => ev.preventDefault())
    win.on('closed', () => {
      allStates.delete(wcId)
      if (reusable && warmStates.get(disp.id)?.win === win) warmStates.delete(disp.id)
      if (session?.states.has(wcId)) cancel()
    })
    win.webContents.on('did-fail-load', (_e, _code, _desc, _url, isMainFrame) => {
      if (!isMainFrame) return
      if (session?.states.has(wcId)) cancel()
      else destroyWarmState(st)
    })
    if ('url' in spec) void win.loadURL(spec.url); else void win.loadFile(spec.file)
    return st
  }

  const cleanupWarmStates = () => {
    const displays = screen.getAllDisplays()
    for (const [id, st] of [...warmStates]) {
      const disp = displays.find((x) => x.id === id)
      if (!disp || st.win.isDestroyed() || !sameBounds(st.bounds, disp.bounds)) {
        if (!session?.states.has(st.win.webContents.id)) destroyWarmState(st)
      }
    }
  }

  const acquireOverlayState = (disp: Electron.Display): ShotWindowState => {
    const existing = warmStates.get(disp.id)
    if (existing && !existing.win.isDestroyed() && sameBounds(existing.bounds, disp.bounds)) {
      if (existing.showTimer) { clearTimeout(existing.showTimer); existing.showTimer = null }
      existing.sent = false
      existing.drawn = false
      existing.init = null
      existing.cursorDisplay = false
      existing.win.setAlwaysOnTop(true, 'screen-saver')
      return existing
    }
    if (existing && !existing.win.isDestroyed()) destroyWarmState(existing)
    return createOverlayState(disp, true)
  }

  const prewarmOverlay = () => {
    if (session || d.win.isDestroyed()) return
    cleanupWarmStates()
    const disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    if (!warmStates.has(disp.id)) createOverlayState(disp, true)
  }

  const closeCountdown = () => {
    if (delayTimer) { clearTimeout(delayTimer); delayTimer = null }
    if (countdownWin && !countdownWin.isDestroyed()) { try { countdownWin.destroy() } catch { /* ignore */ } }
    countdownWin = null
  }

  const showCountdown = (sec: number, disp: Electron.Display) => {
    if (countdownWin && !countdownWin.isDestroyed()) countdownWin.destroy()
    const w = 150, h = 84
    const x = Math.round(disp.bounds.x + disp.bounds.width / 2 - w / 2)
    const y = Math.round(disp.bounds.y + 90)
    const win = new BrowserWindow({
      x, y, width: w, height: h, frame: false, transparent: true, resizable: false, movable: false,
      alwaysOnTop: true, skipTaskbar: true, focusable: false, hasShadow: false, show: false, backgroundColor: '#00000000',
    })
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:transparent;overflow:hidden;display:flex;align-items:center;justify-content:center;font-family:"Segoe UI","Microsoft YaHei",sans-serif}div{background:rgba(23,27,36,.94);color:#fff;font-size:30px;font-weight:600;border-radius:16px;padding:8px 24px;border:1px solid rgba(255,255,255,.18);box-shadow:0 8px 24px rgba(0,0,0,.35)}</style></head><body><div id="n">${sec}</div><script>let n=${sec};const el=document.getElementById('n');const t=setInterval(()=>{n--;if(n>0)el.textContent=n},1000);</script></body></html>`
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    win.setAlwaysOnTop(true, 'screen-saver')
    const show = () => { if (!win.isDestroyed()) win.showInactive() }
    win.once('ready-to-show', show)
    setTimeout(show, 120)
    win.on('closed', () => { if (countdownWin === win) countdownWin = null })
    countdownWin = win
  }

  const showOverlay = (st: ShotWindowState) => {
    if (st.drawn || st.win.isDestroyed()) return
    st.drawn = true
    if (st.showTimer) { clearTimeout(st.showTimer); st.showTimer = null }
    // 覆盖层窗口在创建时已按显示器完整 bounds 重设过（Windows 构造时会裁到工作区）；
    // 显示时不再改 bounds，避免窗口刚出现时发生缩放/闪跳。
    if (st.bounds) st.win.setAlwaysOnTop(true, 'screen-saver')
    // 先以透明显示，等新一帧上屏后再显现，避免复用窗口时闪一下上一次的截图
    try { st.win.setOpacity(0) } catch { /* ignore */ }
    if (st.cursorDisplay) { st.win.show(); st.win.focus() }
    else st.win.showInactive()
    // 多显示器下非焦点覆盖层也要压在任务栏之上
    st.win.moveTop()
    setTimeout(() => {
      if (!st.win.isDestroyed()) { try { st.win.setOpacity(1) } catch { /* ignore */ } }
    }, 40)
  }

  const sendInit = (st: ShotWindowState) => {
    if (st.sent || !st.ready || !st.init || st.win.isDestroyed()) return
    st.sent = true
    st.win.webContents.send('shot:init', st.init)
    st.showTimer = setTimeout(() => showOverlay(st), 1200)
  }

  const prefsDir = () => join(d.rootDir, 'config')
  const prefsFile = () => join(prefsDir(), 'screenshot-prefs.json')
  const normalizePrefs = (raw: Record<string, unknown>): ScreenshotPrefs => {
    const p: ScreenshotPrefs = {}
    const str = (v: unknown, max: number) => (typeof v === 'string' && v ? v.slice(0, max) : undefined)
    const num = (v: unknown, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : undefined)
    const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined)
    p.tool = str(raw.tool, 20)
    p.color = str(raw.color, 32)
    p.strokeWidth = num(raw.strokeWidth, 1, 32)
    p.colorFormat = str(raw.colorFormat, 8)
    p.textSize = num(raw.textSize, 8, 200)
    p.textWeight = num(raw.textWeight, 100, 900)
    p.textAlign = str(raw.textAlign, 8)
    p.textBg = bool(raw.textBg)
    p.rectRounded = bool(raw.rectRounded)
    p.lensZoom = num(raw.lensZoom, 1, 10)
    p.lensShape = str(raw.lensShape, 8)
    p.mosaicCell = num(raw.mosaicCell, 4, 64)
    p.blurRadius = num(raw.blurRadius, 2, 64)
    p.numberStart = num(raw.numberStart, 0, 999)
    p.numberStyle = str(raw.numberStyle, 10)
    p.exportFormat = str(raw.exportFormat, 8)
    p.exportQuality = num(raw.exportQuality, 0.3, 1)
    p.exportRounded = bool(raw.exportRounded)
    p.exportShadow = bool(raw.exportShadow)
    p.exportWatermark = typeof raw.exportWatermark === 'string' ? raw.exportWatermark.slice(0, 80) : undefined
    p.toolbarCollapsed = bool(raw.toolbarCollapsed)
    p.ocrLang = typeof raw.ocrLang === 'string' ? raw.ocrLang.slice(0, 20) : undefined
    return p
  }
  const loadPrefs = (): ScreenshotPrefs => {
    try { return normalizePrefs(JSON.parse(readFileSync(prefsFile(), 'utf8')) as Record<string, unknown>) } catch { return {} }
  }
  const savePrefs = (raw: unknown) => {
    try {
      if (!raw || typeof raw !== 'object') return
      const p = normalizePrefs(raw as Record<string, unknown>)
      mkdirSync(prefsDir(), { recursive: true })
      writeFileSync(prefsFile(), JSON.stringify(p))
    } catch (e) {
      log('warn', 'main', 'screenshot', '保存截图偏好失败', { error: String(e) })   // i18n-ignore 日志
    }
  }

  const copyDataUrlToClipboard = (dataUrl: string) => {
    try {
      const img = nativeImage.createFromDataURL(dataUrl)
      if (img.isEmpty()) return
      const png = img.toPNG()
      void clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })]).catch((e) => {
        log('warn', 'main', 'screenshot', '复制截图到剪贴板失败', { error: String(e) })   // i18n-ignore 日志
      })
    } catch (e) {
      log('warn', 'main', 'screenshot', '复制截图到剪贴板失败', { error: String(e) })   // i18n-ignore 日志
    }
  }

  const finish = (dataUrl: string, clipboardDataUrl?: string) => {
    const m = /^data:image\/(png|jpeg|webp);base64,([\s\S]+)$/.exec(dataUrl)
    if (!m) { cancel(); return }
    const sys = d.getSettings().system
    const addToChat = sys?.screenshotAddToChat !== false
    const autoSave = sys?.screenshotAutoSave !== false
    const autoCopy = sys?.screenshotAutoCopy !== false
    const hidden = session?.hiddenMain ?? false
    try {
      let file: string | undefined
      if (addToChat || autoSave) {
        const dir = join(d.rootDir, 'screenshots')
        mkdirSync(dir, { recursive: true })
        const ext = m[1] === 'jpeg' ? 'jpg' : m[1]!
        file = join(dir, `screenshot-${stampOf()}.${ext}`)
        writeFileSync(file, Buffer.from(m[2]!, 'base64'))
      }
      if (autoCopy) copyDataUrlToClipboard(clipboardDataUrl || dataUrl)
      closeSession()
      if (addToChat) restoreHiddenMain(true)
      else if (hidden) restoreHiddenMain(false)
      if (addToChat && file) d.send({ type: 'screenshot:captured', path: file })
    } catch (e) {
      log('error', 'main', 'screenshot', '保存截图失败', { error: String(e) })   // i18n-ignore 日志
      cancel()
    }
  }

  const readClipboardImage = async (): Promise<string | null> => {
    try {
      const items = await clipboard.read()
      for (const it of items) {
        const t = it.types.find((x) => x.toLowerCase().startsWith('image/'))
        if (!t) continue
        const blob = await it.getType(t)
        if (!(blob instanceof Blob)) continue
        const buf = Buffer.from(await blob.arrayBuffer())
        if (!buf.length) continue
        const mime = t.toLowerCase().includes('jpeg') ? 'image/jpeg' : 'image/png'
        return `data:${mime};base64,${buf.toString('base64')}`
      }
    } catch (e) {
      log('warn', 'main', 'screenshot', '读取剪贴板图片失败', { error: String(e) })   // i18n-ignore 日志
    }
    return null
  }

  const createPinWindow = (dataUrl: string, width?: number, height?: number, logicalWidth?: number, logicalHeight?: number) => {
    try {
      // 渲染层已带宽高，直接用来算窗口尺寸，避免主进程再整张解码图片（省掉明显延迟）
      let rawW = width && width > 0 ? width : 0
      let rawH = height && height > 0 ? height : 0
      if (!rawW || !rawH) {
        const img = nativeImage.createFromDataURL(dataUrl)
        if (img.isEmpty()) {
          log('warn', 'main', 'screenshot', '创建贴图窗口失败：图片数据为空')   // i18n-ignore 日志
          return
        }
        const sz = img.getSize()
        rawW = rawW || sz.width || 400
        rawH = rawH || sz.height || 300
      }
      const disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      // 按选区逻辑尺寸 1:1 显示（不默认缩到 70%），超过屏幕宽/高的 1/2 时等比缩小
      const targetW = logicalWidth && logicalWidth > 0 ? logicalWidth : rawW / (disp.scaleFactor || 1)
      const targetH = logicalHeight && logicalHeight > 0 ? logicalHeight : rawH / (disp.scaleFactor || 1)
      const ratio = targetW / targetH
      const scale = Math.min(1, (disp.bounds.width * 0.5) / targetW, (disp.bounds.height * 0.5) / targetH)
      const w = Math.max(80, Math.round(targetW * scale)), h = Math.max(60, Math.round(targetH * scale))
      const x = Math.round(disp.bounds.x + (disp.bounds.width - w) / 2)
      const y = Math.round(disp.bounds.y + (disp.bounds.height - h) / 2)
      // 复用已预热的隐藏贴图窗口：省掉 BrowserWindow 创建和页面加载
      let warm: WarmPin | null = warmPin && !warmPin.win.isDestroyed() ? warmPin : null
      if (warm) {
        warmPin = null
      } else {
        warm = makePinEntry()
      }
      const pw = warm.win
      pw.setBounds({ x, y, width: w, height: h })
      pw.setAlwaysOnTop(true, 'floating')
      disableWindowTransitions(pw)
      if (typeof pw.setAspectRatio === 'function' && ratio > 0) pw.setAspectRatio(ratio)
      pinWindows.add(pw)
      pw.on('closed', () => pinWindows.delete(pw))
      let shown = false
      const showPin = () => {
        if (shown || pw.isDestroyed()) return
        shown = true
        pw.setAlwaysOnTop(true, 'floating')
        pw.showInactive()
        pw.moveTop()
      }
      let sentInit = false
      const sendInit = () => {
        if (sentInit || pw.isDestroyed()) return
        sentInit = true
        pw.webContents.send('pin:init', { dataUrl, ratio })
      }
      const attach = () => { sendInit(); showPin() }
      if (warm.loaded) attach()
      else {
        pw.webContents.once('dom-ready', attach)
        pw.webContents.once('did-finish-load', attach)
      }
      pw.once('ready-to-show', showPin)
      setTimeout(showPin, 250)
      // 首张贴图显示后再补一个隐藏预热窗口，供下一次贴图复用
      setTimeout(() => {
        if (!warmPin && !d.win.isDestroyed()) { try { ensureWarmPin() } catch { /* ignore */ } }
      }, 300)
    } catch (e) {
      log('warn', 'main', 'screenshot', '创建贴图窗口失败', { error: String(e) })   // i18n-ignore 日志
    }
  }

  const openEditSession = (dataUrl: string, hiddenMain: boolean) => {
    try {
      const img = nativeImage.createFromDataURL(dataUrl)
      if (img.isEmpty()) { if (hiddenMain) restoreHiddenMain(false); busy = false; return }
      const sz = img.getSize()
      const disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      const scale = Math.min(1, (disp.bounds.width * 0.9) / Math.max(1, sz.width), (disp.bounds.height * 0.85) / Math.max(1, sz.height))
      const winW = Math.max(240, Math.round(sz.width * scale))
      const winH = Math.max(160, Math.round(sz.height * scale))
      const x = Math.round(disp.bounds.x + (disp.bounds.width - winW) / 2)
      const y = Math.round(disp.bounds.y + (disp.bounds.height - winH) / 2)
      const spec = shotPage()
      const win = new BrowserWindow({
        x, y, width: winW, height: winH,
        frame: false, transparent: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
        alwaysOnTop: true, skipTaskbar: true, hasShadow: false, show: false, focusable: true,
        backgroundColor: '#000000', title: tr('灵壳截图'),
        webPreferences: { preload: preloadPath('shot.cjs'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
      })
      win.setAlwaysOnTop(true, 'screen-saver')
      disableWindowTransitions(win)
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', (ev) => ev.preventDefault())
      const states = new Map<number, ShotWindowState>()
      const current: ShotSession = { wins: [win], states, hiddenMain }
      session = current
      const wcId = win.webContents.id
      const st: ShotWindowState = { win, displayId: -1, cursorDisplay: true, ready: false, sent: false, drawn: false, init: null, showTimer: null, reusable: false }
      states.set(wcId, st)
      allStates.set(wcId, st)
      st.init = {
        displayId: -1,
        image: dataUrl,
        width: winW,
        height: winH,
        windows: [],
        prefs: loadPrefs(),
        presetSel: { x: 0, y: 0, w: winW, h: winH },
        mode: 'edit',
        ...currentTheme(),
      }
      win.on('closed', () => {
        states.delete(wcId)
        allStates.delete(wcId)
        if (session && session.wins === current.wins) cancel()
      })
      win.webContents.on('did-fail-load', (_e, _code, _desc, _url, isMainFrame) => {
        if (isMainFrame && session === current) cancel()
      })
      sendInit(st) // renderer 还没 ready 时会在 shot:ready 后补发
      if ('url' in spec) void win.loadURL(spec.url); else void win.loadFile(spec.file)
    } catch (e) {
      log('warn', 'main', 'screenshot', '打开图片标注失败', { error: String(e) })   // i18n-ignore 日志
      if (hiddenMain) restoreHiddenMain(false)
      busy = false
    }
  }

  // 把所有显示器按虚拟桌面位置拼接成一张图（不同缩放按最大缩放取整），再进入图片标注覆盖层
  const composeAllDisplays = async (): Promise<string | null> => {
    const displays = screen.getAllDisplays()
    if (!displays.length) return null
    const maxW = Math.max(...displays.map((x) => Math.round(x.bounds.width * x.scaleFactor)), 1)
    const maxH = Math.max(...displays.map((x) => Math.round(x.bounds.height * x.scaleFactor)), 1)
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: maxW, height: maxH }, fetchWindowIcons: false })
    const byId = new Map(sources.map((s) => [String(s.display_id), s]))
    const minX = Math.min(...displays.map((x) => x.bounds.x)), minY = Math.min(...displays.map((x) => x.bounds.y))
    const maxX = Math.max(...displays.map((x) => x.bounds.x + x.bounds.width)), maxY = Math.max(...displays.map((x) => x.bounds.y + x.bounds.height))
    const vw = Math.max(1, maxX - minX), vh = Math.max(1, maxY - minY)
    const scale = Math.min(2, Math.max(1, ...displays.map((x) => x.scaleFactor)))
    const cw = Math.max(1, Math.round(vw * scale)), ch = Math.max(1, Math.round(vh * scale))
    const cwin = new BrowserWindow({ show: false, width: 64, height: 64, webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false } })
    try {
      await cwin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent('<!doctype html><html><body></body></html>')}`)
      await cwin.webContents.executeJavaScript('window.__imgs = []; true')
      for (let i = 0; i < displays.length; i++) {
        const disp = displays[i]!
        const src = byId.get(String(disp.id)) ?? sources[i] ?? sources[0]
        if (!src) continue
        const url = src.thumbnail.toDataURL()
        const x = (disp.bounds.x - minX) * scale, y = (disp.bounds.y - minY) * scale
        const w = disp.bounds.width * scale, h = disp.bounds.height * scale
        await cwin.webContents.executeJavaScript(`new Promise((res, rej) => { const im = new Image(); im.onload = () => { window.__imgs.push({ im, x: ${x}, y: ${y}, w: ${w}, h: ${h} }); res(true); }; im.onerror = () => rej(new Error('img load')); im.src = ${JSON.stringify(url)}; })`)
      }
      const dataUrl = await cwin.webContents.executeJavaScript(`(() => { const c = document.createElement('canvas'); c.width = ${cw}; c.height = ${ch}; const g = c.getContext('2d'); for (const it of window.__imgs) g.drawImage(it.im, it.x, it.y, it.w, it.h); return c.toDataURL('image/png'); })()`) as string
      return typeof dataUrl === 'string' && dataUrl.startsWith('data:image/') ? dataUrl : null
    } catch (e) {
      log('warn', 'main', 'screenshot', '拼接全部显示器失败', { error: String(e) })   // i18n-ignore 日志
      return null
    } finally {
      if (!cwin.isDestroyed()) cwin.destroy()
    }
  }

  const startCapture = async (mode: 'region' | 'window' | 'fullscreen' | 'all', hiddenMain: boolean): Promise<void> => {
    let hidden = hiddenMain
    try {
      const sys = d.getSettings().system
      if (!hidden && sys?.screenshotHideMainWindow && !d.win.isDestroyed() && d.win.isVisible() && !d.win.isMinimized()) {
        d.win.hide(); hidden = true
      }
      if (!hidden && mode === 'window' && !d.win.isDestroyed() && d.win.isFocused()) {
        d.win.hide(); hidden = true
      }
      if (hidden) await sleep(80)
      if (mode === 'all') {
        const dataUrl = await composeAllDisplays()
        if (!dataUrl) {
          // 拼接失败（例如拿不到屏幕源）时退回当前显示器全屏选区
          log('warn', 'main', 'screenshot', '全部显示器拼接失败，退回当前显示器全屏截图')   // i18n-ignore 日志
          await startCapture('fullscreen', hidden)
          return
        }
        openEditSession(dataUrl, hidden)
        return
      }
      if (process.platform === 'win32') setTimeout(() => { try { warmOcr() } catch { /* ignore */ } }, 1500)
      const displays = screen.getAllDisplays()
      if (!displays.length) { if (hidden) restoreHiddenMain(false); busy = false; return }
      const cursor = screen.getCursorScreenPoint()
      const cursorDisplay = screen.getDisplayNearestPoint(cursor)
      const allWins = enumerateWindows()
      const prefs = loadPrefs()
      let presetSel: { dispId: number; rect: ScreenshotRect } | null = null
      if (mode === 'fullscreen') {
        presetSel = { dispId: cursorDisplay.id, rect: { x: 0, y: 0, w: cursorDisplay.bounds.width, h: cursorDisplay.bounds.height } }
      } else if (mode === 'window') {
        const fg = foregroundWindowRect()
        if (fg) {
          const center = { x: Math.round(fg.x + fg.width / 2), y: Math.round(fg.y + fg.height / 2) }
          const disp = screen.getDisplayNearestPoint(center)
          const local = clipToDisplay({ ...fg, x: fg.x - disp.bounds.x, y: fg.y - disp.bounds.y }, disp.bounds.width, disp.bounds.height)
          if (local) presetSel = { dispId: disp.id, rect: { x: local.x, y: local.y, w: local.width, h: local.height } }
        }
        if (!presetSel) presetSel = { dispId: cursorDisplay.id, rect: { x: 0, y: 0, w: cursorDisplay.bounds.width, h: cursorDisplay.bounds.height } }
      }
      const wins: BrowserWindow[] = []
      const states = new Map<number, ShotWindowState>()
      const byDisplay = new Map<number, ShotWindowState>()
      const current: ShotSession = { wins, states, hiddenMain: hidden }
      session = current

      cleanupWarmStates()
      displays.forEach((disp) => {
        const st = acquireOverlayState(disp)
        st.cursorDisplay = disp.id === cursorDisplay.id
        wins.push(st.win)
        states.set(st.win.webContents.id, st)
        byDisplay.set(disp.id, st)
      })
      if (!wins.length) { if (hidden) restoreHiddenMain(false); closeSession(); return }

      const maxW = Math.max(...displays.map((x) => Math.round(x.bounds.width * x.scaleFactor)), 1)
      const maxH = Math.max(...displays.map((x) => Math.round(x.bounds.height * x.scaleFactor)), 1)
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: maxW, height: maxH }, fetchWindowIcons: false })
      if (session !== current) return
      const byId = new Map(sources.map((s) => [String(s.display_id), s]))
      let anyInit = false
      displays.forEach((disp, idx) => {
        const st = byDisplay.get(disp.id)
        if (!st) return
        const src = byId.get(String(disp.id)) ?? sources[idx] ?? sources[0]
        if (!src) return
        const localWins: ScreenshotWindowRect[] = []
        for (const r of allWins) {
          if (!rectsOverlap(r, disp.bounds)) continue
          const local = clipToDisplay({ ...r, x: r.x - disp.bounds.x, y: r.y - disp.bounds.y }, disp.bounds.width, disp.bounds.height)
          if (local) localWins.push(local)
        }
        st.init = {
          displayId: disp.id,
          image: src.thumbnail.toDataURL(),
          width: disp.bounds.width,
          height: disp.bounds.height,
          windows: localWins,
          prefs,
          presetSel: presetSel && presetSel.dispId === disp.id ? presetSel.rect : null,
          mode,
          ocrLang: prefs.ocrLang,
          ...currentTheme(),
        }
        anyInit = true
        sendInit(st)
      })
      if (!anyInit) { if (hidden) restoreHiddenMain(false); cancel() }
    } catch (e) {
      log('error', 'main', 'screenshot', '开始截图失败', { error: String(e) })   // i18n-ignore 日志
      if (hidden) restoreHiddenMain(false)
      closeSession()
    }
  }

  const start = async (opts: ScreenshotStartOptions = {}): Promise<void> => {
    if (busy || session || delayTimer) return
    const sys = d.getSettings().system
    let imageData: string | undefined = typeof opts.imageDataUrl === 'string' && opts.imageDataUrl.startsWith('data:image/') ? opts.imageDataUrl : undefined
    if (!imageData && opts.clipboard) imageData = (await readClipboardImage()) ?? undefined
    if (opts.clipboard && !imageData) return
    if (imageData) {
      busy = true
      openEditSession(imageData, false)
      return
    }
    const delaySec = Math.max(0, Math.min(15, Math.round(opts.delaySec ?? 0)))
    if (delaySec > 0) {
      busy = true
      if (sys?.screenshotHideMainWindow && !d.win.isDestroyed() && d.win.isVisible() && !d.win.isMinimized()) {
        d.win.hide(); pendingHiddenMain = true
      }
      const disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      showCountdown(delaySec, disp)
      delayTimer = setTimeout(() => {
        delayTimer = null
        closeCountdown()
        const hidden = pendingHiddenMain
        pendingHiddenMain = false
        void startCapture(opts.mode ?? 'region', hidden)
      }, delaySec * 1000)
      return
    }
    busy = true
    await startCapture(opts.mode ?? 'region', false)
  }

  ipcMain.handle('screenshot:start', async (_e, opts?: ScreenshotStartOptions) => { await start(opts && typeof opts === 'object' ? opts : {}) })
  ipcMain.on('shot:ready', (e) => {
    const st = allStates.get(e.sender.id)
    if (!st) return
    st.ready = true
    if (session?.states.has(e.sender.id)) sendInit(st)
  })
  ipcMain.on('shot:drawn', (e) => {
    const st = allStates.get(e.sender.id)
    if (st && session?.states.has(e.sender.id)) showOverlay(st)
  })
  ipcMain.on('shot:confirm', (e, payload) => {
    if (!session?.states.has(e.sender.id)) return
    const p = (payload as { dataUrl?: unknown; clipboardDataUrl?: unknown } | null) ?? {}
    const dataUrl = p.dataUrl
    if (typeof dataUrl !== 'string' || dataUrl.length > 120_000_000) { cancel(); return }
    const clip = typeof p.clipboardDataUrl === 'string' && p.clipboardDataUrl.length <= 120_000_000 ? p.clipboardDataUrl : undefined
    finish(dataUrl, clip)
  })
  ipcMain.on('shot:pin', (e, payload) => {
    if (!session?.states.has(e.sender.id)) return
    const p = (payload as { dataUrl?: unknown; width?: unknown; height?: unknown; logicalWidth?: unknown; logicalHeight?: unknown } | null) ?? {}
    if (typeof p.dataUrl !== 'string' || p.dataUrl.length > 120_000_000) { cancel(); return }
    const s = session
    const pinData = p.dataUrl
    const pinW = typeof p.width === 'number' ? p.width : undefined
    const pinH = typeof p.height === 'number' ? p.height : undefined
    const pinLW = typeof p.logicalWidth === 'number' ? p.logicalWidth : undefined
    const pinLH = typeof p.logicalHeight === 'number' ? p.logicalHeight : undefined
    closeSession()
    if (s?.hiddenMain) restoreHiddenMain(false)
    createPinWindow(pinData, pinW, pinH, pinLW, pinLH)
  })
  ipcMain.on('shot:cancel', (e) => {
    if (!session?.states.has(e.sender.id)) return
    cancel()
  })
  ipcMain.on('shot:prefs', (e, prefs) => {
    if (!session?.states.has(e.sender.id)) return
    savePrefs(prefs)
  })
  ipcMain.on('shot:ocr-languages', async (e, payload) => {
    if (!session?.states.has(e.sender.id)) return
    const id = (payload as { id?: unknown } | null)?.id
    if (typeof id !== 'string') return
    const langs = await listOcrLanguages()
    if (!e.sender.isDestroyed()) e.sender.send('shot:ocr-languages-result', { id, langs })
  })
  ipcMain.on('shot:ocr', (e, payload) => {
    if (!session?.states.has(e.sender.id)) return
    const { id, dataUrl, lang } = (payload ?? {}) as { id?: unknown; dataUrl?: unknown; lang?: unknown }
    if (typeof id !== 'string') return
    const reply = (result: OcrResult) => {
      if (!e.sender.isDestroyed()) e.sender.send('shot:ocr-result', { id, result })
    }
    if (typeof dataUrl !== 'string' || dataUrl.length > 90_000_000) { reply({ ok: false, text: '', error: 'OCR_FAILED' }); return }
    const m = /^data:image\/png;base64,([\s\S]+)$/.exec(dataUrl)
    if (!m) { reply({ ok: false, text: '', error: 'OCR_FAILED' }); return }
    const file = join(tmpdir(), `lingshell-ocr-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.png`)
    void (async () => {
      try {
        writeFileSync(file, Buffer.from(m[1]!, 'base64'))
        const result = await recognizeImage(file, typeof lang === 'string' && lang ? lang : undefined)
        if (!result.ok) log('warn', 'main', 'screenshot', '文字识别失败', { error: result.error, detail: result.detail })   // i18n-ignore 日志
        reply(result)
      } catch (err) {
        log('warn', 'main', 'screenshot', '文字识别异常', { error: String(err) })   // i18n-ignore 日志
        reply({ ok: false, text: '', error: 'OCR_FAILED' })
      } finally {
        try { unlinkSync(file) } catch { /* ignore */ }
      }
    })()
  })
  ipcMain.on('shot:copy-text', (e, text) => {
    if (!session?.states.has(e.sender.id)) return
    if (typeof text !== 'string') return
    void clipboard.writeText(text.slice(0, 500_000)).catch((err) => {
      log('warn', 'main', 'screenshot', '复制文字到剪贴板失败', { error: String(err) })   // i18n-ignore 日志
    })
  })
  ipcMain.on('shot:insert-text', (e, text, mode) => {
    if (!session?.states.has(e.sender.id)) return
    if (typeof text !== 'string' || !text.trim()) return
    d.send({ type: 'screenshot:text', text, ...(mode === 'attach' ? { mode: 'attach' as const } : {}) })
    closeSession()
    restoreHiddenMain(true)
  })
  ipcMain.on('pin:close', (e) => {
    for (const w of pinWindows) {
      if (w.webContents.id === e.sender.id) { w.close(); break }
    }
  })

  const applyShortcut = () => {
    const overrides = d.getSettings().system?.keybindings
    const resolved = resolveKeybindings(overrides)
    const want: { acc: string; mode: 'region' | 'window' | 'fullscreen' }[] = []
    for (const [id, mode] of COMBO_MODES) {
      const key = resolved[id] ?? null
      const acc = key ? toAccelerator(key) : null
      if (acc && !want.some((x) => x.acc === acc)) want.push({ acc, mode })
    }
    const sig = want.map((x) => `${x.acc}:${x.mode}`).join('|')
    const curSig = appliedAccs.map((x) => `${x.acc}:${x.mode}`).join('|')
    if (sig === curSig) return
    for (const a of appliedAccs) { try { globalShortcut.unregister(a.acc) } catch { /* ignore */ } }
    appliedAccs = []
    for (const w of want) {
      try {
        const ok = globalShortcut.register(w.acc, () => { void start({ mode: w.mode }) })
        if (ok) appliedAccs.push(w)
        else log('warn', 'main', 'screenshot', `截图快捷键注册失败（可能被其它程序占用）：${w.acc}`)   // i18n-ignore 日志
      } catch (e) {
        log('warn', 'main', 'screenshot', `截图快捷键注册异常：${w.acc}`, { error: String(e) })   // i18n-ignore 日志
      }
    }
  }

  const dispose = () => {
    if (warmTimer) { clearTimeout(warmTimer); warmTimer = null }
    closeCountdown()
    closeSession()
    for (const st of [...warmStates.values()]) destroyWarmState(st)
    warmStates.clear()
    disposeOcr()
    for (const a of appliedAccs) { try { globalShortcut.unregister(a.acc) } catch { /* ignore */ } }
    appliedAccs = []
    for (const w of pinWindows) { if (!w.isDestroyed()) w.destroy() }
    pinWindows.clear()
    destroyWarmPin()
  }
  d.win.on('closed', dispose)
  applyShortcut()
  setTimeout(() => { getWinApi() }, 0)
  // 启动后预热一个隐藏覆盖层（主显示器）和一个隐藏贴图窗口，后续直接复用，消除加载延迟
  warmTimer = setTimeout(() => {
    warmTimer = null
    try { prewarmOverlay() } catch { /* ignore */ }
    try { ensureWarmPin() } catch { /* ignore */ }
  }, 600)
  return { applyShortcut, dispose, start }
}
