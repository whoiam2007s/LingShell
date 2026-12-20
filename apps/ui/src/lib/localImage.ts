// 对话 Markdown 里的本地图片：把图片地址解析成本机路径，再经主进程读成 data URL。
// 支持 Windows / POSIX 绝对路径、file:// URL、相对会话工作目录的路径；远程 http(s) / data / blob 交给 <img> 直接显示。
import { defaultUrlTransform } from 'react-markdown'
import { previewMime } from '@lingshell/shared'
import { client } from '../client/index.js'

const decode = (s: string): string => { try { return decodeURIComponent(s) } catch { return s } }

function fileUrlToPath(src: string): string | null {
  try {
    const u = new URL(src)
    if (u.protocol !== 'file:') return null
    let p = decodeURIComponent(u.pathname || '')
    if (!p) return null
    if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1)   // file:///C:/x → C:/x
    if (u.host && u.host !== 'localhost') p = `//${u.host}${p}`
    return p
  } catch { return null }
}

function joinRelative(baseDir: string, rel: string): string {
  const win = /^[A-Za-z]:[\\/]/.test(baseDir) || baseDir.startsWith('\\\\')
  const sep = win ? '\\' : '/'
  const base = baseDir.replace(/[\\/]+$/, '')
  const relParts = rel.replace(/\\/g, '/').split('/')
  if (win) {
    const parts = base.split(/[\\/]+/).filter(Boolean)
    for (const p of relParts) {
      if (!p || p === '.') continue
      if (p === '..') { if (parts.length > 1) parts.pop(); continue }
      parts.push(p)
    }
    return parts.join(sep)
  }
  const abs = base.startsWith('/')
  const parts = base.split('/').filter(Boolean)
  for (const p of relParts) {
    if (!p || p === '.') continue
    if (p === '..') { if (parts.length) parts.pop(); continue }
    parts.push(p)
  }
  return (abs ? '/' : '') + parts.join('/')
}

/**
 * Markdown 图片地址 → 本机路径；远程 / data / blob / 空值 / 无法解析的相对路径返回 null。
 * 相对路径按会话工作目录（baseDir）拼出绝对路径。
 */
export function resolveLocalImagePath(src: string | undefined, baseDir?: string): string | null {
  let raw = (src ?? '').trim()
  if (!raw) return null
  if (/^(?:https?:|data:|blob:)/i.test(raw)) return null
  if (/^file:/i.test(raw)) return fileUrlToPath(raw)
  raw = raw.split(/[?#]/)[0] ?? ''
  raw = decode(raw).trim()
  if (!raw) return null
  if (raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\')) return raw.replace(/\\/g, '/')
  if (/^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('\\\\') || raw.startsWith('/')) return raw
  if (!baseDir) return null
  return joinRelative(baseDir, raw)
}

/** img src 的 urlTransform：放行本地路径 / file: / data:image / blob:；其它协议照 react-markdown 默认规则拦截 */
export function localImageUrlTransform(url: string, key: string): string {
  if (key === 'src') {
    const v = url.trim()
    if (/^(?:https?:|data:image\/|blob:|file:)/i.test(v)) return v
    // micromark 会把 Windows 路径里的反斜杠编码成 %5C（C:%5CUsers%5C...），按解码后的形状判断
    const decoded = decode(v)
    if (/^file:/i.test(decoded)) return decoded
    if (/^[A-Za-z]:[\\/]/.test(decoded) || decoded.startsWith('\\\\')) return v
    if (!/^[a-z][a-z0-9+.-]*:/i.test(v)) return v
    return ''
  }
  return defaultUrlTransform(url)
}

const cache = new Map<string, Promise<string | null>>()

async function readLocalImage(path: string): Promise<string | null> {
  if (path === '~' || path.startsWith('~/')) {
    const d = await client.preview.read('local', path)
    return d.kind === 'image' && d.base64 ? `data:${previewMime(d.name)};base64,${d.base64}` : null
  }
  return client.attachments.imageFile(path)
}

/** 读本地图片并缓存（同一路径只读一次；失败不缓存，文件稍后出现时能重试） */
export function loadLocalImageSrc(path: string): Promise<string | null> {
  let p = cache.get(path)
  if (!p) {
    p = readLocalImage(path).catch(() => null)
    void p.then((v) => { if (!v) cache.delete(path) })
    cache.set(path, p)
  }
  return p
}
