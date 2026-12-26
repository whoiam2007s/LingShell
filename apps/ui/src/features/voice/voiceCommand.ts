// 语音结尾口令：只认句尾独立出现的口令（整句就是口令，或口令前有空白 / 标点），
// 避免正文里的「发送」「取消」等字样被误当成指令。
export type VoiceFinalAction = 'insert' | 'send' | 'newline' | 'cancel' | 'restart'

export interface VoiceCommandResult {
  text: string
  action: VoiceFinalAction
}

const TRAILING_PUNCT = /[\s,，。.!！?？、;；:：]+$/u
const SEPARATOR = /[\s,，。.!！?？、;；:：]$/u

// 长口令必须排在短口令前面（「发送消息」先于「发送」）
// i18n-ignore 以下为语音识别匹配词，不是界面文案
const COMMANDS: readonly { phrase: string; action: VoiceFinalAction }[] = [
  { phrase: '就这样发送', action: 'send' }, // i18n-ignore
  { phrase: '发送消息', action: 'send' }, // i18n-ignore
  { phrase: '直接发送', action: 'send' }, // i18n-ignore
  { phrase: '发送吧', action: 'send' }, // i18n-ignore
  { phrase: '发送', action: 'send' }, // i18n-ignore
  { phrase: '换行', action: 'newline' }, // i18n-ignore
  { phrase: '不要了', action: 'cancel' }, // i18n-ignore
  { phrase: '取消', action: 'cancel' }, // i18n-ignore
  { phrase: '重来', action: 'restart' }, // i18n-ignore
]

export function parseVoiceCommand(raw: string): VoiceCommandResult {
  const original = raw.trim()
  if (!original) return { text: '', action: 'insert' }
  const trimmed = original.replace(TRAILING_PUNCT, '')
  for (const { phrase, action } of COMMANDS) {
    if (trimmed === phrase) return { text: '', action }
    if (!trimmed.endsWith(phrase)) continue
    const before = trimmed.slice(0, -phrase.length)
    if (!SEPARATOR.test(before)) continue
    return { text: before.replace(TRAILING_PUNCT, '').trim(), action }
  }
  return { text: original, action: 'insert' }
}
