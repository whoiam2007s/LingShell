import { useSyncExternalStore } from 'react'
import { Boxes, CalendarClock, HardDrive, Network, ShieldCheck } from 'lucide-react'
import { diskSupported, k8sSupported, portsSupported, tk, tr, type TerminalInfo } from '@lingshell/shared'
import { ActBtn } from '../../components/ActivityBar.js'
// 每个终端探测一次 kubectl 的结果（K8s 抽屉探测 / 重新检测后写）；这里订阅着读，抽屉里改完按钮提示会跟着刷新
import { kubectlFound, noteKubectl, subscribeKubectl } from '../../lib/kubectlSeen.js'

// 右侧活动栏里的低频运维视图；ok = 当前终端能不能用（本地终端：磁盘占用 / Kubernetes / 数据库）
export type OpsView = 'disk' | 'cron' | 'firewall' | 'topology' | 'k8s' | 'database'
export const OPS_VIEWS: { id: OpsView; label: string; desc: string; icon: typeof CalendarClock; ok: (t: TerminalInfo) => boolean }[] = [
  { id: 'disk', label: tk('磁盘占用'), desc: tk('逐层看谁占了空间、大文件、已删除仍被占用（只读）'), icon: HardDrive, ok: (t) => diskSupported(t.type, t.os) },
  { id: 'cron', label: tk('定时任务'), desc: tk('crontab 与 systemd timer，翻成人话，可用 AI 新建'), icon: CalendarClock, ok: (t) => portsSupported(t.type, t.os) },
  { id: 'firewall', label: tk('防火墙'), desc: tk('firewalld / ufw / nftables / iptables 规则可读化（只读）'), icon: ShieldCheck, ok: (t) => portsSupported(t.type, t.os) },
  { id: 'topology', label: tk('服务拓扑'), desc: tk('进程 / 容器之间谁连谁（按 ss 与 docker 网络推导）'), icon: Network, ok: (t) => portsSupported(t.type, t.os) },
  { id: 'k8s', label: 'Kubernetes', desc: tk('Pod / Deployment / Service / 事件，日志、进入容器、转发、滚动重启、集群体检'), icon: Boxes, ok: (t) => k8sSupported(t.type, t.os) },
]
export const isOpsView = (v: unknown): v is OpsView => OPS_VIEWS.some((x) => x.id === v)
/** 当前终端能用的视图（一个都没有就不显示按钮） */
export const opsViewsFor = (t?: TerminalInfo) => (t ? OPS_VIEWS.filter((v) => v.ok(t)) : [])

export { noteKubectl }

// 右侧活动栏的运维视图：能用的直接各占一个图标按钮，不再收进「更多」小菜单；
// 原来菜单里的说明文字挪到按钮 title 上（鼠标悬停可看）。kubectl 是否可用只在 K8s 抽屉探测过之后才知道，
// 所以「未检测到 kubectl」可能晚一拍出现，属于提示性信息，不主动去主机上跑探测命令。
export function HostOpsButtons({ term, active, onPick }: { term?: TerminalInfo; active?: OpsView | null; onPick: (v: OpsView) => void }) {
  // 用 useSyncExternalStore 订阅：K8s 抽屉点「重新检测」写结果后，按钮提示立刻更新（直接读 Map 不会重渲染）。
  // 必须放在早退之前，别破坏 Hook 顺序。
  const kubectl = useSyncExternalStore(subscribeKubectl, () => (term ? kubectlFound(term.id) : undefined))
  const list = opsViewsFor(term)
  if (!list.length) return null
  const noKubectl = kubectl === false
  return (
    <>
      {list.map((v) => (
        <ActBtn key={v.id} active={active === v.id} onClick={() => onPick(v.id)}
          title={v.id === 'k8s' && noKubectl ? `Kubernetes · ${tr('未检测到 kubectl')}` : `${tr(v.label)} · ${tr(v.desc)}`}>
          <v.icon className="h-4 w-4" />
        </ActBtn>
      ))}
    </>
  )
}
