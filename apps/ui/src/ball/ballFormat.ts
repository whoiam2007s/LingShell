// 悬浮球状态卡的纯函数（便于单测）
import type { VoiceFinalAction } from '../features/voice/index.js'

export const QUICK_INPUT_MAX = 8000

/** 把语音结果插入悬浮球单行输入框（换行压成空格，保留原草稿，超长截断） */
export function insertQuickText(base: string, text: string, start: number, end: number, max = QUICK_INPUT_MAX): { value: string; caret: number } {
  const inserted = text.replace(/\r?\n+/g, ' ').trim()
  const s = Math.max(0, Math.min(start, base.length))
  const e = Math.max(s, Math.min(end, base.length))
  const value = (base.slice(0, s) + inserted + base.slice(e)).slice(0, max)
  return { value, caret: Math.min(value.length, s + inserted.length) }
}

/** 悬浮球语音结果：`submit` 非空表示句尾「发送」口令，要立即发出的内容 */
export function applyQuickVoice(base: string, text: string, action: VoiceFinalAction, start: number, end: number): { value: string; caret: number; submit: string | null } {
  if (action === 'send' && !text) {
    return { value: base, caret: Math.min(base.length, Math.max(0, start)), submit: base.trim() || null }
  }
  const r = insertQuickText(base, action === 'newline' ? `${text}\n` : text, start, end)
  return { ...r, submit: action === 'send' ? (r.value.trim() || null) : null }
}

/** 运行时长：0:07 / 12:34 / 1:02:03 */
export function formatElapsed(startedAt: number, now: number): string {
  if (!Number.isFinite(startedAt) || startedAt <= 0) return ''
  const sec = Math.max(0, Math.floor((now - startedAt) / 1000))
  const s = sec % 60
  const m = Math.floor(sec / 60) % 60
  const h = Math.floor(sec / 3600)
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

/** CPU / 内存比例的颜色档：>90 红、>75 黄（同终端底部状态标签） */
export function levelTone(pct: number | undefined): 'warn' | 'danger' | undefined {
  if (pct === undefined || !Number.isFinite(pct)) return undefined
  return pct > 90 ? 'danger' : pct > 75 ? 'warn' : undefined
}
