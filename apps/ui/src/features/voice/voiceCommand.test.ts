import { describe, it, expect } from 'vitest'
import { parseVoiceCommand } from './voiceCommand.js'

describe('parseVoiceCommand', () => {
  it('识别句尾发送口令并剥离正文与标点', () => {
    expect(parseVoiceCommand('帮我看一下 nginx，发送。')).toEqual({ text: '帮我看一下 nginx', action: 'send' })
    expect(parseVoiceCommand('帮我看一下 nginx，发送消息')).toEqual({ text: '帮我看一下 nginx', action: 'send' })
    expect(parseVoiceCommand('检查一下磁盘 就这样发送！')).toEqual({ text: '检查一下磁盘', action: 'send' })
    expect(parseVoiceCommand('重启服务，直接发送')).toEqual({ text: '重启服务', action: 'send' })
    expect(parseVoiceCommand('查一下日志，发送吧')).toEqual({ text: '查一下日志', action: 'send' })
    expect(parseVoiceCommand('  帮我统计一下  ')).toEqual({ text: '帮我统计一下', action: 'insert' })
  })

  it('整句就是口令时正文为空', () => {
    expect(parseVoiceCommand('发送')).toEqual({ text: '', action: 'send' })
    expect(parseVoiceCommand('发送。')).toEqual({ text: '', action: 'send' })
    expect(parseVoiceCommand('换行')).toEqual({ text: '', action: 'newline' })
    expect(parseVoiceCommand('取消')).toEqual({ text: '', action: 'cancel' })
    expect(parseVoiceCommand('不要了')).toEqual({ text: '', action: 'cancel' })
    expect(parseVoiceCommand('重来！')).toEqual({ text: '', action: 'restart' })
  })

  it('换行口令只剥离口令，不自动变成发送', () => {
    expect(parseVoiceCommand('第一段，换行')).toEqual({ text: '第一段', action: 'newline' })
    expect(parseVoiceCommand('第一段换行')).toEqual({ text: '第一段换行', action: 'insert' })
  })

  it('正文中间或紧贴口令时不误触发', () => {
    expect(parseVoiceCommand('帮我写一个发送邮件的脚本')).toEqual({ text: '帮我写一个发送邮件的脚本', action: 'insert' })
    expect(parseVoiceCommand('这个按钮点击后会发送')).toEqual({ text: '这个按钮点击后会发送', action: 'insert' })
    expect(parseVoiceCommand('请取消这个定时任务')).toEqual({ text: '请取消这个定时任务', action: 'insert' })
    expect(parseVoiceCommand('帮我重来一下部署脚本')).toEqual({ text: '帮我重来一下部署脚本', action: 'insert' })
    expect(parseVoiceCommand('发送消息了吗')).toEqual({ text: '发送消息了吗', action: 'insert' })
  })

  it('保留正文原有标点与空文本', () => {
    expect(parseVoiceCommand('为什么磁盘满了？')).toEqual({ text: '为什么磁盘满了？', action: 'insert' })
    expect(parseVoiceCommand('   ')).toEqual({ text: '', action: 'insert' })
  })
})
