import { Mic } from 'lucide-react'
import { tr } from '@lingshell/shared'

/** 输入框发送按钮前的音频输入按钮（本地模型就绪才渲染） */
export function VoiceMicButton({ active, disabled, onClick }: { active: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      data-voice-btn
      onClick={onClick}
      disabled={disabled}
      title={active ? tr('语音输入进行中') : tr('语音输入：点一下开始说话，停顿后自动结束并整理文字')}
      aria-label={tr('语音输入')}
      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-30 ${
        active
          ? 'bg-[var(--color-accent)] text-[var(--color-bg-base)]'
          : 'bg-[var(--color-accent-bg)] text-[var(--color-accent)] hover:bg-[color:color-mix(in_srgb,var(--color-accent)_24%,transparent)]'
      }`}
    >
      <Mic className="h-4 w-4" />
    </button>
  )
}
