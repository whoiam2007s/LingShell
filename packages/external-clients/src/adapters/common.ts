// 适配器公共解析：内容块、标题截断、时间戳
export const asRecord = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined

export const asString = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

export const toMs = (v: unknown): number | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string') {
    const n = Date.parse(v)
    if (Number.isFinite(n)) return n
  }
  return undefined
}

export function clipTitle(s: string, max = 80): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

export function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const b of content) {
      const r = asRecord(b)
      if (!r) continue
      if (typeof r.text === 'string') parts.push(r.text)
      else if (typeof r.content === 'string') parts.push(r.content)
      else if (typeof r.thinking === 'string') parts.push(r.thinking)
    }
    return parts.join('\n')
  }
  const r = asRecord(content)
  if (r && typeof r.text === 'string') return r.text
  return ''
}

export function stringifyToolResult(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((b) => {
        const r = asRecord(b)
        if (r && typeof r.text === 'string') return r.text
        if (r && typeof r.content === 'string') return r.content
        return ''
      })
      .filter(Boolean)
      .join('\n')
  }
  if (content === undefined || content === null) return ''
  try {
    return JSON.stringify(content)
  } catch {
    return String(content)
  }
}

/** 尝试解析 JSON 行；失败返回 undefined */
export function parseJson(line: string): unknown {
  const t = line.trim()
  if (!t || (t[0] !== '{' && t[0] !== '[')) return undefined
  try {
    return JSON.parse(t)
  } catch {
    return undefined
  }
}
