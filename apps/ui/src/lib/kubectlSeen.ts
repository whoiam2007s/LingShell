// 每个终端探测一次 kubectl 的结果：右侧活动栏「Kubernetes」按钮的提示里标「未检测到」，K8s 抽屉重新检测后同步。
// 放在 lib：运维视图（读）和 K8s 抽屉（写）都要用，直接互相 import 会形成循环依赖。
// 带订阅：抽屉里点「重新检测」写完结果后，活动栏按钮的提示要立刻跟着变。
const kubectlSeen = new Map<string, boolean>()
const listeners = new Set<() => void>()

export const noteKubectl = (termId: string, found: boolean) => {
  if (kubectlSeen.get(termId) === found) return
  kubectlSeen.set(termId, found)
  for (const fn of [...listeners]) { try { fn() } catch { /* 单个订阅出错不影响其它 */ } }
}

export const kubectlFound = (termId: string) => kubectlSeen.get(termId)

/** 订阅探测结果变化（给 useSyncExternalStore 用）；返回取消订阅 */
export const subscribeKubectl = (fn: () => void): (() => void) => {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
