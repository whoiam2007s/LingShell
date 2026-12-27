// i18n-ignore-file 外部客户端提示词拼装（固定中文格式，与灵壳消息的附件块保持一致）
// 顺序：用户原话 → Skill 指令 → 上下文块 → 终端块 → 本地路径块
import { withContextBlocks, withPathsBlock, type ContextAttachment } from './attachments.js'

export interface ExternalPromptSkill {
  name: string
  body?: string
}

export interface ExternalPromptTermBlock {
  terminalTitle: string
  command?: string
  exitCode?: number
  cwd?: string
  output: string
}

export interface ExternalPromptPath {
  kind: 'file' | 'dir'
  path: string
}

export interface ExternalPromptInput {
  text: string
  skills?: ExternalPromptSkill[]
  contexts?: ContextAttachment[]
  termBlocks?: ExternalPromptTermBlock[]
  paths?: ExternalPromptPath[]
  /** 传给 withPathsBlock 判断是否加 Git Bash 写法；默认当前环境 */
  platform?: string
}

const SKILL_PREFIX = '用户指定使用的 Skill：'
const SKILL_PRIORITY = '请优先读取并严格遵循上述 Skill 的完整指令，再处理下面的内容。'
const SKILL_BODY_HEAD = (name: string): string => `以下是 Skill「${name}」的完整指令：`

function withSkills(text: string, skills: ExternalPromptSkill[]): string {
  if (!skills.length) return text
  const lines = [
    `${SKILL_PREFIX}${skills.map((s) => s.name).join('、')}`,
    SKILL_PRIORITY,
  ]
  let out = `${text.trim() ? `${text.trimEnd()}\n\n` : ''}${lines.join('\n')}`
  for (const s of skills) {
    if (s.body?.trim()) out += `\n\n${SKILL_BODY_HEAD(s.name)}\n\n${s.body.trim()}`
  }
  return out
}

function termBlockText(b: ExternalPromptTermBlock): string {
  const fence = '```'
  const meta = [
    b.exitCode !== undefined ? `退出码 ${b.exitCode}` : '',
    b.cwd ? `目录 ${b.cwd}` : '',
  ].filter(Boolean).join('，')
  const head = b.command !== undefined
    ? `[终端块] 终端「${b.terminalTitle}」里的命令${meta ? `（${meta}）` : ''}：`
    : `[终端块] 终端「${b.terminalTitle}」的输出片段：`
  const body = b.command !== undefined
    ? `$ ${b.command || '（未取到命令行）'}\n${b.output || '（无输出）'}`
    : b.output
  return `${head}\n${fence}\n${body}\n${fence}`
}

function withTermBlocks(text: string, blocks: ExternalPromptTermBlock[]): string {
  if (!blocks.length) return text
  return [text.trim() ? text.trimEnd() : '', ...blocks.map(termBlockText)]
    .filter(Boolean)
    .join('\n\n')
}

export function buildExternalPromptText(input: ExternalPromptInput): string {
  let out = input.text ?? ''
  if (input.skills?.length) out = withSkills(out, input.skills)
  if (input.contexts?.length) out = withContextBlocks(out, input.contexts)
  if (input.termBlocks?.length) out = withTermBlocks(out, input.termBlocks)
  if (input.paths?.length) out = withPathsBlock(out, input.paths, input.platform ?? '')
  return out
}

/** 把发送附件分成上下文与文件/目录路径；图片由调用方先落盘再作为路径传入 */
export function splitExternalAttachments(attachments: Array<
  | { kind: 'file' | 'dir'; path: string }
  | { kind: 'image'; name: string; mediaType: string; data: string }
  | ContextAttachment
> | undefined): {
  contexts: ContextAttachment[]
  paths: ExternalPromptPath[]
  images: Array<{ name: string; mediaType: string; data: string }>
} {
  const contexts: ContextAttachment[] = []
  const paths: ExternalPromptPath[] = []
  const images: Array<{ name: string; mediaType: string; data: string }> = []
  for (const a of attachments ?? []) {
    if (a.kind === 'context') contexts.push(a)
    else if (a.kind === 'file' || a.kind === 'dir') paths.push({ kind: a.kind, path: a.path })
    else if (a.kind === 'image') images.push({ name: a.name, mediaType: a.mediaType, data: a.data })
  }
  return { contexts, paths, images }
}
