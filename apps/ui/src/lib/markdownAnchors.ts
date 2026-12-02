// Markdown 预览里的链接 / 锚点解析（纯函数，便于单测）

/** 标题锚点 id：中文原样保留，空格与标点转 -，和 `[文字](#锚点)` 的写法对齐 */
export const slugOf = (text: string): string =>
  text.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^\w\u4e00-\u9fa5-]/g, '').replace(/^-+|-+$/g, '')

/** 链接类型：页内锚点 / 外链（http、mailto）/ 本地文件或文件夹 */
export function linkKind(href: string): 'anchor' | 'web' | 'local' {
  const h = href.trim()
  if (h.startsWith('#')) return 'anchor'
  if (/^(?:https?:|mailto:)/i.test(h)) return 'web'
  return 'local'
}

/** 锚点目标 id：去掉 # 并解码（`#%E9%83%A8%E7%BD%B2` → 部署） */
export function anchorIdOf(href: string): string {
  const h = href.trim().replace(/^#/, '')
  try { return decodeURIComponent(h) } catch { return h }
}
