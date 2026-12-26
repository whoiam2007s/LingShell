// 麦克风权限：只允许本应用自己的页面（dev 前端地址 / 打包后的 ui 目录）申请 audio，
// 拒绝视频、外部来源和跨源 iframe（主窗口与悬浮球快速输入都在本应用页面的主 frame 里录音）。
import { isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { session } from 'electron'

export function trustedAppUrl(raw: string | undefined | null, devOrigin: string | null, uiRoot: string): boolean {
  if (!raw) return false
  try {
    const u = new URL(raw)
    if (devOrigin && devOrigin !== 'null' && u.origin === devOrigin) return true
    if (u.protocol !== 'file:' || !uiRoot) return false
    const root = resolve(uiRoot)
    const p = resolve(fileURLToPath(u))
    const rel = relative(root, p)
    return !!rel && !rel.startsWith('..') && !isAbsolute(rel)
  } catch {
    return false
  }
}

export function installSpeechPermissions(
  devUrl = process.env.LINGSHELL_RENDERER_URL || process.env.ELECTRON_RENDERER_URL,
  uiRoot = process.resourcesPath ? join(process.resourcesPath, 'ui') : '',
): void {
  let devOrigin: string | null = null
  if (devUrl) {
    try { devOrigin = new URL(devUrl).origin } catch { devOrigin = null }
  }
  const ses = session.defaultSession
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const pageUrl = wc?.getURL?.() || ''
    const d = details as {
      requestingUrl?: string
      isMainFrame?: boolean
      mediaTypes?: string[]
      mediaType?: string
    } | undefined
    const requestingUrl = d?.requestingUrl || pageUrl
    // 页面本身和发起请求的 frame 都必须可信：不能靠可信的顶层页放行外部 iframe
    if (!trustedAppUrl(pageUrl, devOrigin, uiRoot) || !trustedAppUrl(requestingUrl, devOrigin, uiRoot)) {
      callback(false)
      return
    }
    if (permission === 'media') {
      if (d?.isMainFrame !== true) { callback(false); return }
      const types = d?.mediaTypes ?? (d?.mediaType ? [d.mediaType] : [])
      // 只放行纯音频（麦克风）
      callback(types.includes('audio') && !types.includes('video'))
      return
    }
    callback(true)
  })
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    const pageUrl = wc?.getURL?.() || ''
    const d = details as { requestingUrl?: string; mediaType?: string; isMainFrame?: boolean } | undefined
    const requestingUrl = d?.requestingUrl || pageUrl || (requestingOrigin !== 'null' ? requestingOrigin : '')
    if (!trustedAppUrl(pageUrl, devOrigin, uiRoot) || !trustedAppUrl(requestingUrl, devOrigin, uiRoot)) {
      return false
    }
    if (permission === 'media') {
      return d?.mediaType === 'audio' && d?.isMainFrame !== false
    }
    return true
  })
}
