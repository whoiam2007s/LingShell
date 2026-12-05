import type { ReactNode } from 'react'
import { SidePanel } from '../../components/SidePanel.js'

// 会话侧边面板：默认内联占布局（贴左侧活动栏，对话自动让位），也可以退回浮层。
// 宽度可拖，双击恢复默认，按抽屉记宽度；定位与形态交给 SidePanel。
export function SessionDrawer({ open, onClose, widthClass = 'w-[450px]', widthKey, inline, className, children }: {
  open: boolean
  onClose: () => void
  widthClass?: string
  /** 宽度记忆的 key（不同抽屉各自记） */
  widthKey?: string
  /** 占布局一列（不浮层、不遮罩） */
  inline?: boolean
  /** 内联时额外拼到容器上的类（比如 flex order） */
  className?: string
  children: ReactNode
}) {
  return (
    <SidePanel open={open} onClose={onClose} side="left" widthClass={widthClass} widthKey={widthKey} inline={inline} className={className}>
      {children}
    </SidePanel>
  )
}
