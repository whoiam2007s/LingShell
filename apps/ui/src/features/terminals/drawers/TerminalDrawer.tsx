import type { ReactNode } from 'react'
import { SidePanel } from '../../../components/SidePanel.js'

// 终端侧边面板：默认内联占布局（贴右侧活动栏，终端自动让位），也可以退回浮层。
// 宽度可拖，双击恢复默认，按抽屉记宽度；定位与形态交给 SidePanel。
// 默认宽度和其它面板统一 450px（原来数据库 / Kubernetes 是 680、资源管理器详细信息列是 560，已取消）。
export function TerminalDrawer({ open, onClose, widthClass, widthKey, inline, children }: {
  open: boolean
  onClose: () => void
  /** 需要特殊宽度时才传；不传就是统一默认 450 */
  widthClass?: string
  /** 宽度记忆的 key；不传则按方向 + 默认宽度归类记忆 */
  widthKey?: string
  /** 占布局一列（不浮层、不遮罩） */
  inline?: boolean
  children: ReactNode
}) {
  return (
    <SidePanel open={open} onClose={onClose} side="right" widthClass={widthClass ?? 'w-[450px]'} widthKey={widthKey} inline={inline}>
      {children}
    </SidePanel>
  )
}
