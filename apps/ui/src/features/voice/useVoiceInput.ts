// 主窗口对话输入框的语音输入：复用通用语音状态机，把最终文字插入光标处；
// 仅当句尾带发送口令时调用 onSubmit 自动发送，其余情况保持只插入。
import { useRef, type RefObject } from 'react'
import { DEFAULT_SYSTEM_SETTINGS, insertCapped } from '@lingshell/shared'
import { client } from '../../client/index.js'
import { useVoiceSession, type VoiceSessionController } from './useVoiceSession.js'

export type { VoicePhase } from './useVoiceSession.js'

export interface VoiceInputOptions {
  input: string
  onInput: (v: string) => void
  taRef: RefObject<HTMLTextAreaElement | null>
  onCaret: (n: number) => void
  canChat: boolean
  /** 切换会话 / 输入目标时取消进行中的语音，结果不会写进新的输入框 */
  sessionKey?: string
  /** 句尾「发送」口令：传入插入后的完整输入框内容，由调用方走统一发送校验 */
  onSubmit?: (text: string) => void
}

export type VoiceInputController = VoiceSessionController

export function useVoiceInput({ input, onInput, taRef, onCaret, canChat, sessionKey, onSubmit }: VoiceInputOptions): VoiceInputController {
  const inputRef = useRef(input)
  inputRef.current = input
  const onInputRef = useRef(onInput)
  onInputRef.current = onInput
  const onCaretRef = useRef(onCaret)
  onCaretRef.current = onCaret
  const onSubmitRef = useRef(onSubmit)
  onSubmitRef.current = onSubmit
  const selectionRef = useRef({ start: 0, end: 0 })

  return useVoiceSession({
    speech: client.speech,
    loadPrefs: async () => {
      const settings = await client.settings.get().catch(() => null)
      const sys = { ...DEFAULT_SYSTEM_SETTINGS, ...(settings?.system ?? {}) }
      return { silenceStopSec: sys.voiceSilenceStopSec, polish: sys.voicePolish !== false }
    },
    getContext: () => inputRef.current,
    onBegin: () => {
      const el = taRef.current
      const len = inputRef.current.length
      const start = Math.min(el?.selectionStart ?? len, len)
      const end = Math.min(Math.max(start, el?.selectionEnd ?? len), len)
      selectionRef.current = { start, end }
      el?.blur()
    },
    onFinal: (text, action) => {
      // 只说了「发送」且没有正文：不改输入框 / 选区，直接发送已有草稿
      if (action === 'send' && !text) {
        onSubmitRef.current?.(inputRef.current)
        return
      }
      const { start, end } = selectionRef.current
      const inserted = action === 'newline' ? `${text}\n` : text
      const r = insertCapped(inputRef.current, inserted, start, end)
      onInputRef.current(r.value)
      onCaretRef.current(r.caret)
      requestAnimationFrame(() => {
        const el = taRef.current
        if (el) {
          el.focus()
          el.setSelectionRange(r.caret, r.caret)
        }
      })
      if (action === 'send') onSubmitRef.current?.(r.value)
    },
    canStart: canChat,
    resetKey: sessionKey,
    subscribeStatus: (handler) => client.on((ev) => {
      if (ev.type === 'speech:status') handler(ev.status)
    }),
  })
}
