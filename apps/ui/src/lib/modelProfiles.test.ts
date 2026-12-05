import { describe, it, expect } from 'vitest'
import type { ModelProfile } from '@lingshell/shared'
import { groupByService, serviceKeyOf, serviceNameOf, displayNameOf } from './modelProfiles.js'

const p = (x: Partial<ModelProfile> & { id: string; model: string }): ModelProfile => ({
  name: x.id, provider: 'deepseek', baseUrl: 'https://api.deepseek.com', ...x,
})

describe('模型配置按服务分组', () => {
  it('同一 serviceId 的多个模型归到一组，组名取服务名', () => {
    const list = [
      p({ id: 'mp_1', model: 'deepseek-v4-pro', serviceId: 'sv_1', service: 'DeepSeek 官方' }),
      p({ id: 'mp_2', model: 'deepseek-flash', serviceId: 'sv_1', service: 'DeepSeek 官方' }),
      p({ id: 'mp_3', model: 'qwen-max', serviceId: 'sv_2', service: '通义' }),
    ]
    const g = groupByService(list)
    expect(g.map((x) => x.name)).toEqual(['DeepSeek 官方', '通义'])
    expect(g[0].profiles.map((x) => x.model)).toEqual(['deepseek-v4-pro', 'deepseek-flash'])
    expect(g[1].profiles).toHaveLength(1)
  })
  it('老数据没有 serviceId：每条配置各自成一组（不退化成一个大组）', () => {
    const list = [p({ id: 'mp_a', model: 'deepseek-v4-pro', name: 'DeepSeek-Flash' }), p({ id: 'mp_b', model: 'deepseek-flash', name: 'DeepSeek-Flash' })]
    const g = groupByService(list)
    expect(g).toHaveLength(2)
    expect(g.map((x) => serviceKeyOf(x.profiles[0]))).toEqual(['mp_a', 'mp_b'])
  })
  it('服务名缺省用配置名；对话区显示「服务名 · 模型 id」', () => {
    const x = p({ id: 'mp_1', model: 'deepseek-v4-pro', name: 'DeepSeek 官方' })
    expect(serviceNameOf(x)).toBe('DeepSeek 官方')
    expect(displayNameOf(x)).toBe('DeepSeek 官方 · deepseek-v4-pro')
  })
  it('老数据没有 service：从名称里剥掉叠上去的「 · 模型」后缀', () => {
    const x = p({ id: 'mp_1', model: 'deepseek-flash', name: 'DeepSeek-Flash · deepseek-flash · deepseek-flash' })
    expect(serviceNameOf(x)).toBe('DeepSeek-Flash')
  })
})
