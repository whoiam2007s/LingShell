// 模型配置列表的共享读取：设置页保存后广播事件，对话区的「模型」菜单 / 标签跟着刷新
import { useEffect, useState } from 'react'
import type { ModelProfile } from '@lingshell/shared'
import { client } from '../client/index.js'

export const MODEL_PROFILES_EVENT = 'lingshell:model-profiles-changed'
export const notifyModelProfilesChanged = () => window.dispatchEvent(new Event(MODEL_PROFILES_EVENT))

export interface ModelProfilesState { profiles: ModelProfile[]; defaultId?: string }

export function useModelProfiles(): ModelProfilesState {
  const [s, setS] = useState<ModelProfilesState>({ profiles: [] })
  useEffect(() => {
    const load = () => client.settings.get().then((x) => setS({ profiles: x.modelProfiles ?? [], defaultId: x.defaultProfileId })).catch(() => {})
    load()
    window.addEventListener(MODEL_PROFILES_EVENT, load)
    return () => window.removeEventListener(MODEL_PROFILES_EVENT, load)
  }, [])
  return s
}

// 会话所选配置 id → 实际用的那套（缺省 / 已删 = 默认配置）
export const profileOf = (s: ModelProfilesState, id?: string): ModelProfile | undefined =>
  s.profiles.find((p) => p.id === id) ?? s.profiles.find((p) => p.id === s.defaultId) ?? s.profiles[0]

// ── 服务分组 ──
// 同一个服务（同一端点 + 同一 Key + 同一协议）下的多个模型共用一个 serviceId；
// 老数据没有 serviceId，每条配置各自成一个服务（按 id 分组，行为与改造前一致）。
export const serviceKeyOf = (p: ModelProfile): string => p.serviceId || p.id
// 老数据没有 service 字段：从 name 里剥掉末尾的「 · 模型 id」（旧版保存时把模型拼进名称、且 service 没落盘，
// 反复保存会一层层叠加成「A · m · m」）。循环剥，直到不再以「 · 模型」结尾
export const baseNameOf = (p: ModelProfile): string => {
  let s = (p.name ?? '').trim()
  const suf = ` · ${p.model}`
  while (s.endsWith(suf)) s = s.slice(0, -suf.length).trim()
  return s
}
export const serviceNameOf = (p: ModelProfile): string => p.service?.trim() || baseNameOf(p)

export interface ServiceGroup { key: string; name: string; profiles: ModelProfile[] }

/** 按服务分组，保持配置表里首次出现的顺序（对话区菜单 / 设置页列表都用这一份） */
export function groupByService(profiles: ModelProfile[]): ServiceGroup[] {
  const out: ServiceGroup[] = []
  const at = new Map<string, ServiceGroup>()
  for (const p of profiles) {
    const key = serviceKeyOf(p)
    let g = at.get(key)
    if (!g) { g = { key, name: serviceNameOf(p), profiles: [] }; at.set(key, g); out.push(g) }
    g.profiles.push(p)
  }
  return out
}

/** 对话区显示的模型名：服务名 + 模型 id（同一服务下多个模型时能看出属于哪个服务） */
export const displayNameOf = (p: ModelProfile): string => `${serviceNameOf(p)} · ${p.model}`
