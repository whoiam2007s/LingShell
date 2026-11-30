import { HOST_NOTICE_AGENT, HOST_NOTICE_BG, tr } from '@lingshell/shared'

/** 宿主注入的完成通知（以 user message 形式进对话）：拆成折叠行要用的几段，界面默认收起 */
export interface HostNotice {
  type: 'agent' | 'bg'
  /** 折叠行标题：子代理标题 / 后台任务概述 */
  title: string
  /** 折叠行附注：用时 + 状态 */
  meta: string
  /** 展开后的正文（已去掉首行、jobId 与发给模型的指导语） */
  body: string
}

/** 发给模型的收尾提示（「用 check_background 查 job_id」之类）对用户没意义，展开时不显示 */
const MODEL_HINT = /check_background|job_id|jobId/

/**
 * 解析两类宿主通知，解析不出来返回 null（普通用户消息照常当气泡）。
 * 文案格式见 bgWatch.ts 的 agentNoticeText / noticeText，改文案要同步这里。
 */
export function parseHostNotice(text: string): HostNotice | null {
  // 前缀与生成端共用 shared 常量；前缀之后的格式由两端测试各自锁住（改文案时至少一边会红）
  if (text.startsWith(HOST_NOTICE_AGENT)) {
    const m = text.slice(HOST_NOTICE_AGENT.length).match(/^ 「([\s\S]*?)」（用时 (\d+) 秒，状态：([^，]+)，jobId [^）]+）\r?\n?([\s\S]*)$/)
    if (!m) return null
    const body = m[4].split(/\r?\n/).filter((l) => !MODEL_HINT.test(l)).join('\n').trim()
    return {
      type: 'agent',
      title: m[1].trim(),
      meta: tr('用时 {n} 秒 · {state}', { n: m[2], state: m[3].trim() }),
      body,
    }
  }
  if (text.startsWith(HOST_NOTICE_BG)) {
    const m = text.slice(HOST_NOTICE_BG.length).match(/^ ([^\n]*)\n?([\s\S]*)$/)
    if (!m) return null
    const body = m[2].split(/\r?\n/)
      .filter((l) => l.trim() && !MODEL_HINT.test(l))
      .map((l) => l.replace(/^- \S+（(.+)）：(.+)$/, '- $1：$2'))   // i18n-ignore 格式串（不是界面文案）：去掉任务行开头的 jobId
      .join('\n')
      .trim()
    return { type: 'bg', title: m[1].trim(), meta: '', body }
  }
  return null
}
