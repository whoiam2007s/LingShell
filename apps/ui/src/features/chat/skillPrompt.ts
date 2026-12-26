// i18n-ignore-file 发给模型的消息头 / 项目内 Skill 正文标记（固定中文，供模型识别；界面展示时再解析掉）
// 一条消息可以选多个 Skill：
//   - 全局 Skill 把 `/name` 放进首行（空白分隔），由 dsh-tool-skill 在 pre-step 时逐个注入完整指令；
//   - 项目内 / 第三方只读 Skill 没有注册进全局库，正文直接附在消息末尾；
//   - 首行之后用一句自然语言明确告诉模型用户指定了哪些 Skill，要求优先读取并遵循。
export interface SelectedSkill {
  name: string
  /** 项目内 / 第三方只读 Skill 的正文（全局 Skill 没有这个字段，靠 /name 注入） */
  body?: string
}

export const SKILL_NAMES_PREFIX = '用户指定使用的 Skill：'
export const SKILL_PRIORITY_LINE = '请优先读取并严格遵循上述 Skill 的完整指令，再处理下面的内容。'
export const PROJECT_SKILL_MARKER = '以下是项目内 Skill「'

const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function composeSkillPrompt(text: string, skills: readonly SelectedSkill[]): string {
  if (!skills.length) return text
  const globalNames = skills.filter((s) => !s.body).map((s) => s.name)
  const allNames = skills.map((s) => s.name)
  const lines: string[] = []
  if (globalNames.length) lines.push(globalNames.map((n) => `/${n}`).join(' '))
  lines.push(`${SKILL_NAMES_PREFIX}${allNames.join('、')}`)
  lines.push(SKILL_PRIORITY_LINE)
  let out = `${lines.join('\n')}\n${text}`
  for (const s of skills) {
    if (s.body) out += `\n\n${PROJECT_SKILL_MARKER}${s.name}」的完整指令：\n\n${s.body}`
  }
  return out
}

const stripProjectBodies = (text: string): string => {
  // 没选 Skill 的普通消息：只把旧版本可能附带的项目内 Skill 正文藏掉
  const p = text.indexOf(`\n\n${PROJECT_SKILL_MARKER}`)
  return p >= 0 ? text.slice(0, p) : text
}

const parseSkillNames = (line: string): string[] =>
  line.slice(SKILL_NAMES_PREFIX.length).split('、').map((s) => s.trim()).filter(Boolean)

/** 把界面发送时拼进去的 Skill 头和项目内 Skill 正文解析掉，得到消息气泡要展示的 chips + 正文 */
export function splitSkillPrompt(text: string): { skills: string[]; text: string } {
  const lines = text.split('\n')
  const first = lines[0] ?? ''
  if (first.startsWith('/')) {
    const parts = first.split(' ').filter(Boolean)
    if (parts.length && parts.every((p) => p.startsWith('/') && SKILL_NAME_RE.test(p.slice(1)))) {
      const tokens = parts.map((p) => p.slice(1))
      const second = lines[1] ?? ''
      // 只有带有完整指令优先级声明时才当成 Skill 头：避免普通用户文本 `/tmp` 被误认成 Skill
      if (second === SKILL_PRIORITY_LINE) {
        return { skills: tokens, text: stripProjectBodies(lines.slice(2).join('\n')) }
      }
      if (second.startsWith(SKILL_NAMES_PREFIX) && (lines[2] ?? '') === SKILL_PRIORITY_LINE) {
        const listed = parseSkillNames(second)
        return { skills: listed.length ? listed : tokens, text: stripProjectBodies(lines.slice(3).join('\n')) }
      }
      return { skills: [], text: stripProjectBodies(text) }
    }
  }
  const namesLine = lines[0] ?? ''
  if (namesLine.startsWith(SKILL_NAMES_PREFIX) && (lines[1] ?? '') === SKILL_PRIORITY_LINE) {
    const listed = parseSkillNames(namesLine)
    if (listed.length) {
      return { skills: listed, text: stripProjectBodies(lines.slice(2).join('\n')) }
    }
  }
  return { skills: [], text: stripProjectBodies(text) }
}

/** 会话标题用：正文优先，只有 Skill 没有正文时用 Skill 名，最后用调用方兜底 */
export function skillPromptTitle(text: string, fallback = ''): string {
  const p = splitSkillPrompt(text)
  return p.text.trim() || p.skills.join('、') || fallback
}

/** 排队 / 追问列表展示用：把 Skill 头压缩成 /name，不暴露项目内 Skill 正文 */
export function displaySkillPrompt(text: string): string {
  const p = splitSkillPrompt(text)
  if (!p.skills.length) return p.text
  const tokens = p.skills.map((n) => `/${n}`).join(' ')
  return p.text ? `${tokens} ${p.text}` : tokens
}
