import { describe, it, expect } from 'vitest'
import { composeSkillPrompt, displaySkillPrompt, skillPromptTitle, splitSkillPrompt } from './skillPrompt.js'

describe('多 Skill 消息拼装与解析', () => {
  it('未选 Skill 时原样返回', () => {
    expect(composeSkillPrompt('帮我看看磁盘', [])).toBe('帮我看看磁盘')
    expect(splitSkillPrompt('帮我看看磁盘')).toEqual({ skills: [], text: '帮我看看磁盘' })
  })

  it('多个全局 Skill：首行 /name 空格分隔（给 dsh-tool-skill 识别），并写明用户指定与优先读取', () => {
    const out = composeSkillPrompt('一起检查磁盘和日志', [{ name: 'disk-check' }, { name: 'log-check' }])
    const lines = out.split('\n')
    expect(lines[0]).toBe('/disk-check /log-check')
    expect(out).toContain('用户指定使用的 Skill：disk-check、log-check')
    expect(out).toContain('请优先读取并严格遵循上述 Skill 的完整指令')
    expect(out.endsWith('一起检查磁盘和日志')).toBe(true)
    expect(splitSkillPrompt(out)).toEqual({ skills: ['disk-check', 'log-check'], text: '一起检查磁盘和日志' })
  })

  it('全局 + 项目内 Skill：项目正文直接附在末尾，气泡解析后不显示正文', () => {
    const out = composeSkillPrompt('看看项目约定', [
      { name: 'disk-check' },
      { name: 'project-rules', body: 'SECRET-BODY-MARK 先读 README' },
    ])
    expect(out).toContain('/disk-check\n')
    expect(out).toContain('以下是项目内 Skill「project-rules」的完整指令：')
    expect(out).toContain('SECRET-BODY-MARK')
    expect(splitSkillPrompt(out)).toEqual({ skills: ['disk-check', 'project-rules'], text: '看看项目约定' })
  })

  it('只有项目内 Skill 时首行不放 /name（避免被当成全局 Skill 注入）', () => {
    const out = composeSkillPrompt('按项目约定来', [{ name: 'project-rules', body: '正文' }])
    expect(out.startsWith('/')).toBe(false)
    expect(out).toContain('用户指定使用的 Skill：project-rules')
    expect(splitSkillPrompt(out)).toEqual({ skills: ['project-rules'], text: '按项目约定来' })
  })

  it('多行正文 / 空正文 / 正文里出现斜杠路径都能还原', () => {
    const body = '第一行\n第二行 /usr/bin 不是 Skill'
    const out = composeSkillPrompt(body, [{ name: 'a' }, { name: 'b' }])
    expect(splitSkillPrompt(out)).toEqual({ skills: ['a', 'b'], text: body })
    const only = composeSkillPrompt('', [{ name: 'a' }])
    expect(splitSkillPrompt(only)).toEqual({ skills: ['a'], text: '' })
  })

  it('普通消息以 /tmp 或 Skill 头字样开头时不当成 Skill 消息', () => {
    expect(splitSkillPrompt('/tmp')).toEqual({ skills: [], text: '/tmp' })
    const fakeHeader = '用户指定使用的 Skill：foo\n这句话是用户自己写的'
    expect(splitSkillPrompt(fakeHeader)).toEqual({ skills: [], text: fakeHeader })
  })

  it('标题优先正文，只有 Skill 时用 Skill 名兜底（不再落成「附件」）', () => {
    expect(skillPromptTitle(composeSkillPrompt('', [{ name: 'disk-check' }]), '附件')).toBe('disk-check')
    expect(skillPromptTitle(composeSkillPrompt('看看磁盘', [{ name: 'disk-check' }]), '附件')).toBe('看看磁盘')
    expect(skillPromptTitle('', '截图.png')).toBe('截图.png')
  })

  it('排队/追问展示压缩成 /name，不暴露项目内正文', () => {
    const out = composeSkillPrompt('查一下', [{ name: 'disk-check' }, { name: 'project-rules', body: 'SECRET-BODY' }])
    expect(displaySkillPrompt(out)).toBe('/disk-check /project-rules 查一下')
    expect(displaySkillPrompt('普通消息')).toBe('普通消息')
  })
})
