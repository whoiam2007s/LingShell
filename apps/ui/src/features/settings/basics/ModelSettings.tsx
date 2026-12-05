import { useCallback, useEffect, useRef, useState } from 'react'
import { Cpu, Pencil, Trash2, Plus, Loader2, CheckCircle2, XCircle, AlertTriangle } from 'lucide-react'
import {
  PROVIDERS, providerMeta, contextWindowOf, protocolOf, protocolPathOf, endpointBaseOf, multimodalDefault,
  thinkingLevelsOfModel, thinkingSupportedModel, thinkingWireOfModel, THINKING_LEVELS, tr, dateLocale,
  type ModelProfile, type ModelProtocol, type ModelTestResult, type ProviderId, type ThinkingLevel,
} from '@lingshell/shared'
import { NumberInput } from '../../../components/ui/NumberInput.js'
import { Switch } from '../../../components/ui/Switch.js'
import { Checkbox } from '../../../components/ui/Checkbox.js'
import { client } from '../../../client/index.js'
import { logger } from '../../../lib/logger.js'
import { ConfirmDialog } from '../../common/index.js'
import { Sel } from '../../../components/ui/form.js'
import { BTN2, INPUT, Page, Row, Section, BTN1, ICON_BTN, ICON_DEL, LIST, ITEM, Toolbar, BackLink, errText } from '../ui.js'
import { notifyModelProfilesChanged, groupByService, serviceKeyOf, type ServiceGroup } from '../../../lib/modelProfiles.js'
import { PasswordInput } from '../../../components/ui/PasswordInput.js'
import { DELAY_QUICK, DELAY_TEXT, profileError } from '../autoSave.js'
import { useAutoSave } from '../useAutoSave.js'

const log = logger.scope('settings')
const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`
const PROTOCOL_TAG: Record<ModelProtocol, string> = { anthropic: 'Anthropic', openai: 'OpenAI', 'openai-responses': 'Responses' }
const protocolTip = () => tr('三种协议发往不同端点、鉴权也不同：Anthropic Messages → 「地址/v1/messages」（x-api-key），OpenAI 兼容 → 「地址/chat/completions」（Bearer），OpenAI Responses → 「地址/responses」（Bearer）。')
  + tr('各家端点支持情况不一样、也会变，所以三种都放开由你选；选错了点「测试连接」，它会告诉你该改用哪种。')
  + tr('API 地址填 DeepSeek 官方地址时会按协议自动修正（Anthropic → https://api.deepseek.com/anthropic，OpenAI → https://api.deepseek.com），自定义地址原样使用。')
  + tr('几种协议之间随时可以切：用这套配置的会话从下一回合起按新协议请求，历史对话保留。')

// 一个服务：名称 + 端点 + Key + 协议，下面挂测试连接拉下来的多个模型。
// 存储上仍是「一个模型一套 ModelProfile」（会话选的是具体模型），同一服务的几条用 serviceId 归组、公共设置保持一致。
interface ServiceForm {
  key: string                 // serviceId（新建时生成）
  repId?: string              // 服务里第一条配置的 id（测试连接沿用已存的 Key）
  isNew: boolean
  name: string
  provider: ProviderId
  baseUrl: string
  protocol: ModelProtocol
  contextWindow: number
  compactRatio: number
  thinking?: ThinkingLevel
  multimodal: boolean
  apiKey: string
  hasApiKey: boolean
  savedProvider?: string
  models: string[]            // 已选中的模型（会出现在对话区菜单里）
  available: string[] | null  // 测试连接拉到的全部模型（null = 还没测过）
}

const formOfGroup = (g: ServiceGroup): ServiceForm => {
  const first = g.profiles[0]
  return {
    key: g.key, repId: first.id, isNew: false, name: g.name,
    provider: first.provider, baseUrl: first.baseUrl,
    protocol: protocolOf(first.provider, first.protocol),
    contextWindow: first.contextWindow ?? 0, compactRatio: first.compactRatio ?? 60,
    thinking: first.thinking, multimodal: !!first.multimodal,
    apiKey: '', hasApiKey: !!first.hasApiKey, savedProvider: first.provider,
    models: g.profiles.map((p) => p.model),
    available: g.profiles.map((p) => p.model),
  }
}

// 服务表单 → 这个服务下的 Profile 列表（按 model 匹配旧 id，编辑不换 id）
const buildProfiles = (f: ServiceForm, prev: ModelProfile[]): ModelProfile[] => {
  const name = f.name.trim() || f.models[0] || f.provider
  return f.models.map((m) => {
    const old = prev.find((p) => p.model === m)
    return {
      id: old?.id ?? newId('mp'),
      name: `${name} · ${m}`,
      serviceId: f.key,
      service: name,
      provider: f.provider,
      model: m,
      baseUrl: f.baseUrl.trim() || providerMeta(f.provider).defaultBaseUrl,
      contextWindow: f.contextWindow,
      compactRatio: f.compactRatio,
      ...(f.thinking ? { thinking: f.thinking } : {}),
      multimodal: f.multimodal,
      protocol: f.protocol,
      // 同一服务共享 Key：填了就整组写（加密后每条各存一份）；留空则各自保留已存的
      ...(f.apiKey ? { apiKey: f.apiKey } : {}),
    } satisfies ModelProfile
  })
}

// 设置 → 模型设置：按「服务」管理（一个服务 = 端点 + Key + 协议，下挂多个模型）。
// 默认配置用于新会话和一次性调用（自然语言写命令、命令解释等）；会话里点对话区顶部的模型名切换。
// Key 每个服务单独加密存，只进不出（渲染层只拿 hasApiKey）。
export function ModelSettings({ onSaved }: { onSaved?: () => void }) {
  const [list, setList] = useState<ModelProfile[] | null>(null)
  const [defaultId, setDefaultId] = useState<string>()
  const [form, setForm] = useState<ServiceForm | null>(null)
  const [delTarget, setDelTarget] = useState<ServiceGroup | null>(null)
  const [err, setErr] = useState('')
  const [saved, setSaved] = useState(false)

  const refresh = useCallback(() => client.settings.get().then((s) => { setList(s.modelProfiles ?? []); setDefaultId(s.defaultProfileId) }), [])
  useEffect(() => { void refresh() }, [refresh])

  // 整表保存（key 留空的由主进程按 id 保留）。notify=false：只改了名称 / 地址这类，不让外层重试启动会话（自动保存很频繁）
  const persist = async (profiles: ModelProfile[], def?: string, notify = true) => {
    const d = profiles.find((x) => x.id === def) ?? profiles[0]
    await client.settings.save({ provider: d.provider, model: d.model, baseUrl: d.baseUrl, modelProfiles: profiles, defaultProfileId: d.id })
    log.info('model profiles saved', { count: profiles.length, services: groupByService(profiles).length, default: d.id })
    await refresh()
    notifyModelProfilesChanged()
    if (notify) onSaved?.()
  }
  // 编辑已有服务：改了自动保存。以主进程最新的整表为准只替换这个服务的几条（免得用本页旧列表覆盖别处的改动）；
  // Key 只在离开输入框后才随保存发出（见 useAutoSave 的 typingSecret），存完清空输入框改显示「已配置」
  const autoSave = async (f: ServiceForm) => {
    const s = await client.settings.get()
    const all = s.modelProfiles ?? []
    const built = buildProfiles(f, all.filter((p) => serviceKeyOf(p) === f.key))
    const next = [...all.filter((p) => serviceKeyOf(p) !== f.key), ...built]
    // 默认模型在列表页单独选；这里保持原默认（指向的模型被删时 persist 会回退到第一个）
    await persist(next, s.defaultProfileId, !!f.apiKey || f.savedProvider !== f.provider)
    setForm((c) => c && c.key === f.key ? { ...c, savedProvider: f.provider, apiKey: f.apiKey === c.apiKey ? '' : c.apiKey, hasApiKey: f.apiKey ? true : c.hasApiKey } : c)
  }

  const createService = () => {
    const p = PROVIDERS[0]
    setForm({
      key: newId('sv'), isNew: true, name: '', provider: p.id, baseUrl: p.defaultBaseUrl,
      protocol: protocolOf(p.id), contextWindow: 0, compactRatio: 60,
      multimodal: multimodalDefault(p.id, p.models[0].id), apiKey: '', hasApiKey: false,
      models: [], available: null,
    }); setErr('')
  }
  const editService = (g: ServiceGroup) => { setForm(formOfGroup(g)); setErr('') }
  const saveNew = async () => {
    if (!form || !list) return
    if (!form.models.length) { setErr(tr('先添加至少一个模型')); return }
    const built = buildProfiles(form, [])
    try {
      await persist([...list, ...built], defaultId ?? built[0].id)
      setForm(null); setErr(''); setSaved(true); setTimeout(() => setSaved(false), 2000)
    } catch (e) { setErr(errText(e)) }
  }
  const doDelete = () => {
    if (list && delTarget) {
      const rest = list.filter((p) => serviceKeyOf(p) !== delTarget.key)
      persist(rest, rest.some((p) => p.id === defaultId) ? defaultId : rest[0]?.id).catch((e) => setErr(errText(e)))
    }
    setDelTarget(null)
  }
  const setDefault = (id: string) => {
    if (list) persist(list, id).catch((e) => setErr(errText(e)))
  }

  if (form) return <ServiceFormView form={form} setForm={setForm} onCreate={() => void saveNew()} onAutoSave={autoSave} onBack={() => { setForm(null); setErr('') }} err={err} />
  if (!list) return <div className="text-[13px] text-[var(--color-text-muted)]">{tr('加载中…')}</div>
  const groups = groupByService(list)
  return (
    <Page>
      <Toolbar hint={tr('{n} 个服务 · {m} 个模型', { n: groups.length, m: list.length })}
        tip={tr('按服务管理：一个服务 = 一个 API 地址 + 一份 Key + 一种接口协议，下面挂着这个服务提供的所有模型。点模型标题右边的「获取可用列表」把模型拉下来，勾选要用的即可。默认模型从所有服务的模型里选一个，用于新会话和一次性调用；已有会话可点对话区顶部的模型名单独切换，切换只影响该会话。')}>
        <button onClick={createService} className={BTN1}><Plus className="h-3.5 w-3.5" />{tr('新建服务')}</button>
      </Toolbar>
      <Section title={tr('新会话的默认模型')} tip={tr('可以从所有服务的模型里选一个；没有设过时默认取第一个服务的第一个模型。')}>
        <Row label={tr('默认模型')} hint={tr('新会话、自然语言写命令、命令解释这类一次性调用都用它')}>
          <div className="w-64"><Sel value={defaultId ?? list[0]?.id ?? ''} onChange={setDefault}>
            {groups.map((g) => (
              <optgroup key={g.key} label={g.name}>
                {g.profiles.map((p) => <option key={p.id} value={p.id}>{`${g.name} · ${p.model}`}</option>)}
              </optgroup>
            ))}
          </Sel></div>
        </Row>
      </Section>
      <div className={LIST}>
        {groups.map((g) => {
          const x = g.profiles[0]
          const meta = providerMeta(x.provider)
          const isDef = g.profiles.some((p) => p.id === defaultId)
          const noKey = meta.needsApiKey && !x.hasApiKey
          return (
            <div key={g.key} className={`${ITEM} cursor-pointer hover:bg-[var(--color-bg-hover)]`} onClick={() => editService(g)}>
              <Cpu className={`h-3.5 w-3.5 shrink-0 ${isDef ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'}`} />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-center gap-1.5">
                  <span className="truncate font-medium text-[var(--color-text-primary)]">{tr(g.name)}</span>
                  {isDef && <span className="shrink-0 rounded bg-[color:color-mix(in_srgb,var(--color-accent)_15%,transparent)] px-1.5 text-[10.5px] text-[var(--color-accent)]">{tr('默认')}</span>}
                  <span title={tr('接口协议')} className="shrink-0 rounded border border-[var(--color-border-default)] px-1.5 text-[10.5px] text-[var(--color-text-muted)]">{PROTOCOL_TAG[protocolOf(x.provider, x.protocol)]}</span>
                  {x.multimodal && <span data-tag-image title={tr('支持图片（多模态）：对话里可以附图片')} className="shrink-0 rounded border border-[color:color-mix(in_srgb,var(--color-accent)_40%,transparent)] px-1.5 text-[10.5px] text-[var(--color-accent)]">{tr('图片')}</span>}
                </span>
                <span className="truncate text-[11px] text-[var(--color-text-muted)]">{tr(meta.label)} · {tr('{n} 个模型', { n: g.profiles.length })} · {x.baseUrl}</span>
              </div>
              <span className={`shrink-0 text-[11px] ${!noKey ? 'text-[var(--color-text-muted)]' : 'text-[var(--color-warn)]'}`}>
                {x.hasApiKey ? tr('Key 已配置') : meta.needsApiKey ? tr('未配置 Key') : tr('无需 Key')}
              </span>
              <span className="flex shrink-0 items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                <button onClick={() => editService(g)} title={tr('编辑服务')} className={ICON_BTN}><Pencil className="h-3 w-3" /></button>
                <button onClick={() => setDelTarget(g)} disabled={groups.length <= 1} title={groups.length <= 1 ? tr('至少保留一个服务') : tr('删除服务')} className={ICON_DEL}><Trash2 className="h-3 w-3" /></button>
              </span>
            </div>
          )
        })}
      </div>
      {(err || saved) && <div className={`text-[12px] ${err ? 'text-[var(--color-danger)]' : 'text-[var(--color-success)]'}`}>{err || tr('已保存')}</div>}
      <ConfirmDialog open={!!delTarget} title={tr('删除服务')} message={tr('确定删除「{name}」？它下面的 {n} 个模型会一起删除；正在用它们的会话会改用默认模型。', { name: delTarget?.name ?? '', n: delTarget?.profiles.length ?? 0 })} onConfirm={doDelete} onCancel={() => setDelTarget(null)} />
    </Page>
  )
}

function ServiceFormView({ form, setForm, onCreate, onAutoSave, onBack, err }: {
  form: ServiceForm; setForm: (f: ServiceForm) => void; onCreate: () => void; onAutoSave: (f: ServiceForm) => Promise<void>; onBack: () => void; err: string
}) {
  const [test, setTest] = useState<ModelTestResult | 'running' | null>(null)
  const meta = providerMeta(form.provider)
  const cur = useRef(form)   // 最新值（同步更新，flush 时不依赖渲染）
  cur.current = form
  // 新建服务点「创建」才存；已有服务改了自动保存（返回列表 / 关弹窗时立即保存）
  const auto = useAutoSave({
    validate: () => form.models.length ? profileError({ model: form.models[0], provider: form.provider, savedProvider: form.savedProvider, hasApiKey: form.hasApiKey, apiKey: form.apiKey }, providerMeta(form.provider).needsApiKey) : tr('先添加至少一个模型'),
    save: () => onAutoSave(cur.current),
  })
  // keepTest：只改「勾选哪些模型」时保留测试结果（拉到的列表还在，不用重测）
  const set = (patch: Partial<ServiceForm>, delay = DELAY_TEXT, keepTest = false) => {
    cur.current = { ...cur.current, ...patch }
    setForm(cur.current); if (!keepTest) setTest(null)
    if (!cur.current.isNew) auto.schedule(delay)
  }
  const keptKey = form.provider === form.savedProvider && form.hasApiKey
  const autoWindow = contextWindowOf(form.provider, form.models[0] ?? meta.models[0].id)
  const protocol = protocolOf(form.provider, form.protocol)
  // 切换提供商：重置协议 / 地址 / 模型列表（模型列表要重新测试拉取）
  const pickProvider = (v: string) => {
    const np = providerMeta(v)
    set({ provider: np.id, baseUrl: np.defaultBaseUrl, protocol: protocolOf(np.id), contextWindow: 0, compactRatio: 60, multimodal: multimodalDefault(np.id, np.models[0].id), models: [], available: null }, DELAY_QUICK)
  }
  // 获取可用列表 = 只读模型列表（不测对话、不耗 token）：GET {地址}/models，404 再试 /v1/models
  const runTest = async () => {
    setTest('running')
    const f = cur.current
    try {
      const r = await client.modelProfiles.list({
        ...(f.repId ? { id: f.repId } : {}), provider: f.provider, baseUrl: f.baseUrl, protocol: f.protocol,
        ...(f.apiKey ? { apiKey: f.apiKey } : {}),
      })
      setTest(r)
      if (r.ok && r.models?.length) {
        const merged = [...new Set([...f.models, ...r.models])]
        set({ available: merged, models: merged })
        setTest(r)
      } else if (r.ok) {
        set({ available: f.available ?? f.models })
        setTest({ ...r, warning: r.warning ?? tr('连接正常，但这个端点没有提供模型列表') })
      }
    } catch (e) { setTest({ ok: false, error: errText(e) }) }
  }
  const allChecked = (form.available ?? []).length > 0 && (form.available ?? []).every((m) => form.models.includes(m))
  return (
    <Page onBlur={auto.onBlur}>
      <BackLink onClick={onBack} actions={form.isNew ? <>{err && <span className="max-w-[240px] truncate text-[11px] text-[var(--color-text-muted)]" title={err}>{err}</span>}<button onClick={onCreate} disabled={!form.models.length || !form.name.trim()} className={BTN1}>{tr('创建')}</button></> : undefined}>{tr('返回服务列表')}</BackLink>
      <Section title={form.isNew ? tr('新建服务') : tr('编辑服务「{name}」', { name: form.name || meta.label })}
        tip={form.isNew ? tr('先填服务信息，点「测试连接」把模型拉下来，勾选要用的模型后点「创建」。') : tr('改了自动保存（API Key 在离开输入框时才保存），同一服务下的模型共用这些设置；正在进行的回合不受影响。')}>
        <Row label={tr('服务名称')} hint={tr('对话区的模型菜单按服务分组显示')}>
          <input value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder={tr('如：DeepSeek 官方')} className={`${INPUT} w-60`} />
        </Row>
        <Row label={tr('提供商')}>
          <div className="w-60"><Sel value={form.provider} onChange={pickProvider}>{PROVIDERS.map((p) => <option key={p.id} value={p.id}>{tr(p.label)}</option>)}</Sel></div>
        </Row>
        <Row label={tr('接口协议')} hint={tr('三种协议都放开：按你的端点实际支持的选，不确定就点「测试连接」')} tip={protocolTip()}>
          <div className="w-60"><Sel value={protocol} onChange={(v) => set({ protocol: v as ModelProtocol }, DELAY_QUICK)}>
            <option value="anthropic">{tr('Anthropic Messages')}</option>
            <option value="openai">{tr('OpenAI 兼容')}</option>
            <option value="openai-responses">{tr('OpenAI Responses')}</option>
          </Sel></div>
        </Row>
        <Row label={tr('API 地址')} hint={tr('实际请求 {url}', { url: `${endpointBaseOf({ provider: form.provider, baseUrl: form.baseUrl })}${protocolPathOf(protocol)}` })}>
          <input value={form.baseUrl} onChange={(e) => set({ baseUrl: e.target.value })} spellCheck={false} placeholder={meta.defaultBaseUrl} className={`${INPUT} w-72`} />
        </Row>
        <Row label="API Key" hint={form.apiKey ? (form.isNew ? undefined : tr('离开输入框后自动保存'))
          : keptKey ? tr('已配置，留空则不修改')
            : form.savedProvider && form.savedProvider !== form.provider && form.hasApiKey ? tr('换了提供商，需重新填写 Key')
              : meta.needsApiKey ? undefined : tr('本地服务可不填')}
          tip={tr('每个服务的 Key 单独保存在本机数据目录：系统密钥链可用时加密存储、不以明文落盘；系统密钥链不可用时（部分 Linux）退化为明文，仅本机用户可读。界面读不回明文。换了提供商的配置不会沿用原来的 Key（避免把 A 家的 Key 发给 B 家）。')}>
          <PasswordInput value={form.apiKey} onChange={(e) => set({ apiKey: e.target.value })} className={`${INPUT} w-72`}
            placeholder={keptKey ? tr('••••••••（输入以替换）') : meta.needsApiKey ? tr('输入 API Key') : tr('可不填')} />
        </Row>
        <Row label={tr('思考深度')}
          hint={form.models[0] && thinkingSupportedModel(form.provider, form.models[0])
            ? (thinkingWireOfModel(form.provider, form.models[0], form.thinking ?? 'off') === null
                ? tr('不发思考参数（关闭思考）')
                : tr('实际发送：{wire}', { wire: thinkingWireOfModel(form.provider, form.models[0], form.thinking ?? 'off') ?? '' }))
            : tr('该厂商不支持')}
          tip={tr('控制模型思考多少：关 = 让模型完全不思考（最快最省）；低 = 少想一点，高 = 想得更久但更慢更贵。所有模型都提供这四档；参数按各厂商官方定义发送（未登记的厂商用 OpenAI 的 reasoningEffort 词汇），端点不支持时可能忽略该参数。同一个服务下的模型共用这一档。')}>
          <div className="flex items-center gap-1">
            {THINKING_LEVELS.map((lv) => (
              <button key={lv} data-thinking={lv} disabled={!form.models[0] || !thinkingLevelsOfModel(form.provider, form.models[0]).includes(lv)}
                title={form.models[0] && thinkingLevelsOfModel(form.provider, form.models[0]).includes(lv) ? undefined : tr('这个模型没有这一档')}
                onClick={() => set({ thinking: lv }, DELAY_QUICK)}
                className={`h-7 rounded border px-2.5 text-[12px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${(form.thinking ?? 'off') === lv ? 'border-[color:color-mix(in_srgb,var(--color-accent)_60%,transparent)] bg-[color:color-mix(in_srgb,var(--color-accent)_12%,transparent)] text-[var(--color-accent)]' : 'border-[var(--color-border-default)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'}`}>
                {lv === 'off' ? tr('关') : lv === 'low' ? tr('低') : lv === 'medium' ? tr('中') : tr('高')}
              </button>
            ))}
          </div>
        </Row>
        <Row label={tr('支持图片')} hint={tr('多模态：对话里可以附图片')}
          tip={tr('开了才能在对话里附图片（输入框「+」→「图片…」、Ctrl+V 粘贴截图、拖入图片），图片作为多模态内容随消息发给模型。按模型名给默认值：已知支持视觉的（如 gpt-4o、qwen-vl、glm-4v、llava、DeepSeek V4.1 Flash）默认开，其它默认关。同一个服务下的模型共用这一项。')}>
          <Switch checked={!!form.multimodal} onCheckedChange={(v) => set({ multimodal: v }, DELAY_QUICK)} aria-label={tr('支持图片')} />
        </Row>
        <Row label={tr('上下文窗口')} hint={tr('{window} · 自动压缩阈值 {threshold}', {
          window: form.contextWindow ? 'tokens' : tr('tokens，0 = 自动（{n}）', { n: autoWindow.toLocaleString(dateLocale()) }),
          threshold: Math.min(600_000, Math.floor((form.contextWindow || autoWindow) * ((form.compactRatio ?? 60) / 100))).toLocaleString(dateLocale()),
        })}
          tip={tr('填 0 = 按模型自动。对话上下文超过「自动压缩阈值」时，自动把较早的对话压缩成摘要、任务不中断。同一个服务下的模型共用这一项。')}>
          <NumberInput className="w-36" value={form.contextWindow ?? 0} min={0} max={2_000_000} step={1024} onChange={(n) => set({ contextWindow: n })} />
        </Row>
        <Row label={tr('压缩阈值')} hint={tr('{n}%（占上下文窗口）', { n: form.compactRatio ?? 60 })}
          tip={tr('上下文用到窗口的这个百分比时自动压缩，默认 60%。小窗口模型可以调低（更早压缩、更省钱但更早丢细节）；想尽量保留原文可以调高到 80~90%。范围 20%~95%。')}>
          <NumberInput className="w-24" value={form.compactRatio ?? 60} min={20} max={95} step={5} onChange={(n) => set({ compactRatio: n })} />
        </Row>
        <Row wide label={tr('模型')}
          hint={tr('点右上角「获取可用列表」把服务下的模型拉下来，勾选要用的（对话区按服务分组显示）')}
          tip={tr('获取可用列表会读这个服务的模型列表（不耗 token），勾选的模型才会出现在对话区的模型菜单里。端点不提供模型列表时（部分 Anthropic 兼容网关）拉不到，只能换用能列模型的端点。')}
          actions={<>
            {test !== 'running' && test?.protocolMismatch && (
              <button onClick={() => { set({ protocol: 'openai' }, DELAY_QUICK); void runTest() }} className={BTN2}>{tr('改用 OpenAI 兼容并重试')}</button>
            )}
            <button onClick={() => void runTest()} disabled={test === 'running'} className={BTN2}>
              {test === 'running' ? <><Loader2 className="h-3 w-3 animate-spin" />{tr('获取中…')}</> : form.available === null ? tr('获取可用列表') : tr('重新获取列表')}
            </button>
          </>}>
          <div className="flex flex-col gap-2">
            <div className="flex min-h-6 flex-wrap items-center gap-2 text-[11px] text-[var(--color-text-muted)]">
              <span>{tr('已选 {n} 个', { n: form.models.length })}</span>
              {form.available && form.available.length > 0 && (
                <button onClick={() => set({ models: allChecked ? [] : [...form.available!] }, DELAY_QUICK, true)}
                  className="text-[var(--color-accent)] hover:underline">{allChecked ? tr('全不选') : tr('全选')}</button>
              )}
              {test !== 'running' && <TestResult r={test} />}
            </div>
            {form.available === null
              ? <div className="rounded border border-dashed border-[var(--color-border-default)] px-2.5 py-3 text-[11px] text-[var(--color-text-muted)]">{tr('点右上角「获取可用列表」获取这个服务的模型列表。')}</div>
              : form.available.length === 0
                ? <div className="rounded border border-dashed border-[var(--color-border-default)] px-2.5 py-3 text-[11px] text-[var(--color-text-muted)]">{tr('这个端点没有提供模型列表。')}</div>
                : <div data-model-list className="grid max-h-64 grid-cols-2 gap-x-3 gap-y-0.5 overflow-y-auto rounded border border-[var(--color-border-subtle)] p-1.5">
                  {form.available.map((m) => {
                    const on = form.models.includes(m)
                    return (
                      <div key={m} title={m} className="flex items-center gap-2 rounded px-1.5 py-1 text-[12px] hover:bg-[var(--color-bg-hover)]">
                        <Checkbox checked={on} onCheckedChange={(v) => set({ models: v ? [...new Set([...form.models, m])] : form.models.filter((x) => x !== m) }, DELAY_QUICK, true)} aria-label={m} />
                        <span className="min-w-0 flex-1 truncate text-[var(--color-text-primary)]">{m}</span>
                      </div>
                    )
                  })}
                </div>}
          </div>
        </Row>
      </Section>
    </Page>
  )
}

function TestResult({ r }: { r: ModelTestResult | 'running' | null }) {
  if (!r) return null
  if (r === 'running') return <span className="flex items-center gap-1 text-[11.5px] text-[var(--color-text-muted)]"><Loader2 className="h-3.5 w-3.5 animate-spin" />{tr('测试中…')}</span>
  const [Icon, color, text] = !r.ok ? [XCircle, 'var(--color-danger)', (r.error ? tr(r.error) : tr('失败'))]
    : r.warning ? [AlertTriangle, 'var(--color-warn)', tr(r.warning)]
      : [CheckCircle2, 'var(--color-success)', r.ms !== undefined ? tr('连接正常（{ms} ms）{models}', { ms: r.ms, models: r.models?.length ? tr('，拉到 {n} 个模型', { n: r.models.length }) : '' }) : tr('连接正常')]
  return <span className="flex max-w-[320px] items-center gap-1 text-[11.5px]" style={{ color }} title={text}><Icon className="h-3.5 w-3.5 shrink-0" /><span className="line-clamp-2">{text}</span></span>
}
