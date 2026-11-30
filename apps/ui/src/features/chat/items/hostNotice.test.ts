import { describe, expect, it } from 'vitest'
import { parseHostNotice } from './hostNotice.js'

describe('parseHostNotice', () => {
  it('子代理通知：拆出标题与用时，正文去掉 jobId 和给模型的提示', () => {
    const n = parseHostNotice(
      '[后台子代理结束] 「查合肥天气（Open-Meteo）」（用时 105 秒，状态：完成，jobId c8c1e395fefd2fbc）\n\n已完成为查：13.7 °C。\n\n结论已在上方；需要细节用 check_background 查 job_id。',
    )
    expect(n?.type).toBe('agent')
    expect(n?.title).toBe('查合肥天气（Open-Meteo）')
    expect(n?.meta).toContain('105')
    expect(n?.body).toContain('13.7 °C')
    expect(n?.body).not.toContain('c8c1e395fefd2fbc')
    expect(n?.body).not.toContain('check_background')
  })

  it('后台任务通知：标题是概述，任务行去掉 jobId', () => {
    const n = parseHostNotice('[后台任务完成] 1 个任务已结束，全部成功。\n- abcd12（npm run build）：退出码 0\n先看结果再下结论；需要细节用 check_background 查日志尾巴。')
    expect(n?.type).toBe('bg')
    expect(n?.title).toBe('1 个任务已结束，全部成功。')
    expect(n?.body).toBe('- npm run build：退出码 0')
  })

  it('普通用户消息返回 null', () => {
    expect(parseHostNotice('帮我看看磁盘')).toBeNull()
  })
})
