import type { ApprovalAnswer } from '@lingshell/shared'

export type ConfirmTimeoutAction = 'deny' | 'allow'

/** 授权 / 计划卡 5 分钟未处理：按设置返回给引擎的答案和通知界面的事件结果 */
export function confirmTimeoutAnswer(action: ConfirmTimeoutAction): { result: 'timeout' | 'timeout-allow'; answer: ApprovalAnswer } {
  return action === 'allow'
    ? { result: 'timeout-allow', answer: { decision: 'allow' } }
    : { result: 'timeout', answer: { decision: 'deny' } }
}
