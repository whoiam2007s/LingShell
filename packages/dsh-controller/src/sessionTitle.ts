// 会话标题生成：新会话首条消息、分叉、接续（拆分新对话）都让模型起一个简短明确的标题。
// 只在模型失败 / 返回空时回退到调用方给的兜底标题。

export const SESSION_TITLE_SYSTEM_PROMPT = '你是会话标题生成器。根据给出的用户需求或对话总结，生成一个简短、明确的会话标题：'   // i18n-ignore 发给模型的提示词（会话标题）
  + '概括核心任务或问题，不要照抄原句；中文不超过 12 字、英文不超过 6 个词；'   // i18n-ignore 发给模型的提示词（会话标题）
  + '不要出现“会话”“标题”等字样，不要引号、书名号、句末标点或解释。只输出标题本身。'   // i18n-ignore 发给模型的提示词（会话标题）

/** 清理模型返回的标题：取首个非空行、去掉前缀 / 引号 / 句末标点，过长截断；空则用兜底 */
export function cleanSessionTitle(raw: string, fallback: string): string {
  const line = raw.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? ''
  const title = line
    .replace(/^(?:会话)?标题\s*[:：]\s*/i, '')
    .replace(/^["'“”‘’「」『』《》【】#\s]+/, '')
    .replace(/["'“”‘’「」『』《》【】\s]+$/, '')
    .replace(/[。.!！?？；;，,]+$/, '')
    .trim()
  if (!title) return fallback
  return title.length > 30 ? title.slice(0, 30) : title
}

/** 首条消息的兜底标题（模型不可用时沿用原逻辑：压成一行取前 20 字） */
export function fallbackSessionTitle(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 20) || '新会话'   // i18n-ignore 默认标题
}
