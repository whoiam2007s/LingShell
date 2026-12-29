// 设置 → 外部客户端：检测 CLI / 配置可执行文件与数据目录 / 查看能力与权限映射 / 刷新模型与清理缓存
// 只读写 LingShell 自己的配置和缓存，不修改客户端源文件；不保存模型 / 权限设置。
import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, FolderOpen, Loader2, RefreshCw, Save, Trash2, XCircle } from 'lucide-react'
import { EXEC_MODES, tr, type ExternalPlatformInfo } from '@lingshell/shared'
import { client } from '../../../client/index.js'
import { emitExternalPlatformsChanged } from '../../clients/index.js'
import { BTN2, HelpTip, INPUT, Page, Row, Section, errText } from '../ui.js'

const capLabels = (): { key: keyof ExternalPlatformInfo['capabilities']; label: string }[] => [
  { key: 'send', label: tr('发送对话') },
  { key: 'resume', label: tr('续接会话') },
  { key: 'setModel', label: tr('直接切模型') },
  { key: 'setPermissionMode', label: tr('直接切权限模式') },
  { key: 'interactions', label: tr('交互卡片') },
  { key: 'modelsList', label: tr('模型列表') },
]

interface Draft { cliPath: string; dataDir: string }

export function ExternalClientsSettings() {
  const [infos, setInfos] = useState<ExternalPlatformInfo[]>([])
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [activeId, setActiveId] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string>('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const applyInfos = (list: ExternalPlatformInfo[], overwrite: string[] = []) => {
    setInfos(list)
    setDrafts((prev) => {
      const next = { ...prev }
      for (const p of list) {
        const force = overwrite.includes(p.id)
        next[p.id] = {
          cliPath: force ? (p.config.cliPath ?? '') : (prev[p.id]?.cliPath ?? p.config.cliPath ?? ''),
          dataDir: force ? (p.config.dataDir ?? '') : (prev[p.id]?.dataDir ?? p.config.dataDir ?? ''),
        }
      }
      return next
    })
  }

  const load = useCallback(async (force: boolean) => {
    setLoading(true); setMsg(null)
    try {
      const list = await client.external.platforms(force)
      applyInfos(list)
    } catch (e) {
      setMsg({ ok: false, text: tr('读取外部客户端信息失败：{msg}', { msg: errText(e) }) })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load(false) }, [load])
  useEffect(() => {
    if (!infos.length) return
    if (!activeId || !infos.some((p) => p.id === activeId)) setActiveId(infos[0].id)
  }, [infos, activeId])

  const updateDraft = (id: string, patch: Partial<Draft>) => {
    setDrafts((prev) => ({ ...prev, [id]: { cliPath: prev[id]?.cliPath ?? '', dataDir: prev[id]?.dataDir ?? '', ...patch } }))
  }

  const savePlatform = async (p: ExternalPlatformInfo) => {
    const d = drafts[p.id] ?? { cliPath: '', dataDir: '' }
    setBusy(`save:${p.id}`); setMsg(null)
    try {
      await client.external.saveConfig({
        platforms: {
          [p.id]: {
            cliPath: d.cliPath.trim() || null,
            dataDir: d.dataDir.trim() || null,
          },
        },
      })
      const list = await client.external.platforms(true)
      applyInfos(list, [p.id])
      emitExternalPlatformsChanged()
      setMsg({ ok: true, text: tr('{label} 配置已保存并重新检测', { label: p.label }) })
    } catch (e) {
      setMsg({ ok: false, text: tr('保存失败：{msg}', { msg: errText(e) }) })
    } finally {
      setBusy('')
    }
  }

  const resetPlatform = async (p: ExternalPlatformInfo) => {
    setBusy(`reset:${p.id}`); setMsg(null)
    try {
      await client.external.saveConfig({ platforms: { [p.id]: { cliPath: null, dataDir: null } } })
      const list = await client.external.platforms(true)
      applyInfos(list, [p.id])
      emitExternalPlatformsChanged()
      setMsg({ ok: true, text: tr('{label} 已恢复默认路径', { label: p.label }) })
    } catch (e) {
      setMsg({ ok: false, text: tr('恢复默认失败：{msg}', { msg: errText(e) }) })
    } finally {
      setBusy('')
    }
  }

  const pickCli = async (p: ExternalPlatformInfo) => {
    try {
      const cur = drafts[p.id]?.cliPath || p.config.cliPath || p.cli.path || ''
      const picked = await client.system.pickFile({ title: tr('选择 {label} CLI 可执行文件', { label: p.label }), defaultPath: cur || undefined })
      if (picked) updateDraft(p.id, { cliPath: picked })
    } catch { /* 取消选择 */ }
  }

  const pickDataDir = async (p: ExternalPlatformInfo) => {
    try {
      const cur = drafts[p.id]?.dataDir || p.config.dataDir || p.dataDir || ''
      const picked = await client.system.pickDirectory(cur || undefined)
      if (picked) updateDraft(p.id, { dataDir: picked })
    } catch { /* 取消选择 */ }
  }

  const refreshModels = async (p: ExternalPlatformInfo) => {
    setBusy(`models:${p.id}`); setMsg(null)
    try {
      const info = await client.external.refreshModels(p.id)
      setInfos((prev) => prev.map((x) => (x.id === p.id ? info : x)))
      emitExternalPlatformsChanged()
      setMsg({ ok: true, text: info.modelsAvailable ? tr('{label} 模型列表已刷新（{n} 个）', { label: p.label, n: info.models.length }) : tr('{label} 未提供模型列表', { label: p.label }) })
    } catch (e) {
      setMsg({ ok: false, text: tr('刷新模型列表失败：{msg}', { msg: errText(e) }) })
    } finally {
      setBusy('')
    }
  }

  const clearCache = async (p: ExternalPlatformInfo) => {
    setBusy(`cache:${p.id}`); setMsg(null)
    try {
      await client.external.clearCache(p.id)
      emitExternalPlatformsChanged()
      setMsg({ ok: true, text: tr('{label} 的索引缓存已清空（未改动客户端源文件）', { label: p.label }) })
    } catch (e) {
      setMsg({ ok: false, text: tr('清空缓存失败：{msg}', { msg: errText(e) }) })
    } finally {
      setBusy('')
    }
  }

  const effectiveId = activeId || infos[0]?.id || ''

  return (
    <Page>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[12px] text-[var(--color-text-secondary)]">
          <span>{tr('实时读取 Claude Code / Codex 等客户端的本地会话与历史，不导入、不改写源文件。')}</span>
          <HelpTip>{tr('模型列表、执行模式切换与交互都在对话内通过 CLI 原生协议完成；配置只保存 CLI 路径 / 数据目录覆盖，以及会话索引缓存，不保存模型、权限或凭据。')}</HelpTip>
        </div>
        <button onClick={() => { void load(true) }} disabled={loading || !!busy} className={BTN2}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />{tr('重新检测全部')}
        </button>
      </div>

      {msg && (
        <div className={`rounded-md border px-3 py-2 text-[12px] ${msg.ok
          ? 'border-[color:color-mix(in_srgb,var(--color-success)_40%,transparent)] bg-[color:color-mix(in_srgb,var(--color-success)_8%,transparent)] text-[var(--color-success)]'
          : 'border-[color:color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color:color-mix(in_srgb,var(--color-danger)_8%,transparent)] text-[var(--color-danger)]'}`}>
          {msg.text}
        </div>
      )}

      {loading && !infos.length && (
        <div className="flex items-center justify-center gap-2 py-8 text-[12px] text-[var(--color-text-muted)]">
          <Loader2 className="h-4 w-4 animate-spin" />{tr('正在检测外部客户端…')}
        </div>
      )}

      {infos.length > 0 && (
        <div role="tablist" data-client-tabs
          className="flex items-center gap-1 overflow-x-auto rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-bg-base)] p-1">
          {infos.map((p) => {
            const on = p.id === effectiveId
            return (
              <button key={p.id} role="tab" aria-selected={on} data-client-tab={p.id}
                onClick={() => setActiveId(p.id)}
                className={`flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px] transition-colors ${on
                  ? 'bg-[var(--color-bg-panel)] font-medium text-[var(--color-text-primary)] shadow-sm'
                  : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'}`}>
                {p.cli.found
                  ? <CheckCircle2 className="h-3.5 w-3.5 text-[var(--color-success)]" />
                  : <XCircle className="h-3.5 w-3.5 text-[var(--color-warn)]" />}
                <span>{p.label}</span>
                {p.cli.found && p.cli.version && <span className="text-[10px] text-[var(--color-text-muted)]">v{p.cli.version.replace(/^v/, '')}</span>}
              </button>
            )
          })}
        </div>
      )}

      {infos.filter((p) => p.id === effectiveId).map((p) => {
        const d = drafts[p.id] ?? { cliPath: '', dataDir: '' }
        const dirty = d.cliPath !== (p.config.cliPath ?? '') || d.dataDir !== (p.config.dataDir ?? '')
        const saving = busy === `save:${p.id}` || busy === `reset:${p.id}`
        return (
          <Section key={p.id} title={p.label} tip={tr('数据目录：{path}', { path: p.dataDir })}
            actions={(
              <span className={`inline-flex items-center gap-1 text-[11px] ${p.cli.found ? 'text-[var(--color-success)]' : 'text-[var(--color-warn)]'}`}>
                {p.cli.found ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
                {p.cli.found ? tr('已检测到 CLI') : tr('未检测到 CLI')}
              </span>
            )}>
            <Row label={tr('CLI 状态')} hint={p.cli.found ? (p.cli.path ?? '') : (p.cli.error || tr('未安装或不在 PATH 中'))}
              tip={tr('自动在 PATH 中查找；也可以手动指定可执行文件路径（留空 = 自动查找）。')}>
              <span className="max-w-[220px] truncate font-mono text-[11.5px] text-[var(--color-text-secondary)]" title={p.cli.path}>
                {p.cli.found ? (p.cli.version ? `v${p.cli.version.replace(/^v/, '')}` : tr('已找到')) : tr('不可用')}
              </span>
            </Row>
            <Row label={tr('CLI 路径')} hint={tr('留空自动查找')} tip={tr('自定义 CLI 可执行文件路径；保存后会重新探测版本与能力。')} wide>
              <div className="flex items-center gap-2">
                <input value={d.cliPath} onChange={(e) => updateDraft(p.id, { cliPath: e.target.value })}
                  placeholder={p.cli.path ?? p.config.cliPath ?? (p.id === 'claude' ? 'claude' : p.id === 'codex' ? 'codex' : p.id)}
                  className={`${INPUT} min-w-0 flex-1 font-mono text-[11.5px]`} />
                <button onClick={() => void pickCli(p)} className={BTN2} title={tr('选择本机文件')}><FolderOpen className="h-3.5 w-3.5" />{tr('选择')}</button>
              </div>
            </Row>
            <Row label={tr('数据目录')} hint={p.dataDirExists ? p.dataDir : tr('目录不存在：{path}', { path: p.dataDir })}
              tip={tr('客户端保存会话历史的目录（例如 ~/.claude 或 ~/.codex）；留空使用默认目录。')} wide>
              <div className="flex items-center gap-2">
                <input value={d.dataDir} onChange={(e) => updateDraft(p.id, { dataDir: e.target.value })}
                  placeholder={p.dataDir}
                  className={`${INPUT} min-w-0 flex-1 font-mono text-[11.5px]`} />
                <button onClick={() => void pickDataDir(p)} className={BTN2} title={tr('选择目录')}><FolderOpen className="h-3.5 w-3.5" />{tr('选择')}</button>
                <button onClick={() => void client.fs.openLocal(p.dataDir).catch((e) => setMsg({ ok: false, text: tr('打开目录失败：{msg}', { msg: errText(e) }) }))}
                  disabled={!p.dataDirExists} className={BTN2} title={tr('在系统文件管理器中打开')}>{tr('打开目录')}</button>
              </div>
            </Row>
            <Row label={tr('保存路径设置')} hint={dirty ? tr('有未保存的路径修改') : tr('与当前生效配置一致')}
              tip={tr('保存到 LingShell 自己的配置（external-clients.json），不会修改客户端自己的配置文件。')}>
              <button onClick={() => void savePlatform(p)} disabled={!dirty || !!busy} className={BTN2}>
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}{tr('保存并检测')}
              </button>
              <button onClick={() => void resetPlatform(p)} disabled={(p.config.cliPath === undefined && p.config.dataDir === undefined) || !!busy} className={BTN2}>
                {tr('恢复默认')}
              </button>
            </Row>
            <Row label={tr('能力检测')} tip={tr('通过 CLI 原生协议握手确认；不支持的项会在界面隐藏或禁用，并给出原因，不会在发送时偷偷回退。')} wide>
              <div className="flex flex-wrap gap-1.5">
                {capLabels().map((c) => {
                  const ok = p.capabilities[c.key]
                  return (
                    <span key={c.key} className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] ${ok
                      ? 'bg-[color:color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]'
                      : 'bg-[var(--color-bg-raised)] text-[var(--color-text-muted)]'}`}>
                      {ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}{c.label}
                    </span>
                  )
                })}
              </div>
            </Row>
            <Row label={tr('执行模式映射')} tip={tr('四档执行模式与客户端原生权限模式的对应关系；不支持的档位会在输入框菜单里禁用并显示原因。')} wide>
              <div className="space-y-1">
                {EXEC_MODES.map((mode) => {
                  const m = p.permissions.find((x) => x.mode === mode)
                  return (
                    <div key={mode} className="flex items-center gap-2 text-[11.5px]">
                      <span className="w-[64px] shrink-0 text-[var(--color-text-secondary)]">{mode === 'preview' ? tr('预演') : mode === 'confirm' ? tr('逐条确认') : mode === 'auto' ? tr('确认一次') : tr('信任')}</span>
                      <span className="w-[120px] shrink-0 truncate font-mono text-[var(--color-text-primary)]">{m?.cliMode ?? '—'}</span>
                      {m?.supported
                        ? <span className="inline-flex items-center gap-1 text-[var(--color-success)]"><CheckCircle2 className="h-3 w-3" />{m.needsRiskAck ? tr('可用，切换前需确认风险') : tr('可用')}</span>
                        : <span className="min-w-0 truncate text-[var(--color-text-muted)]">{m?.reason || tr('不可用')}</span>}
                    </div>
                  )
                })}
              </div>
            </Row>
            <Row label={tr('模型列表')} hint={p.modelsAvailable ? tr('{n} 个模型（只来自 CLI）', { n: p.models.length }) : (p.modelsError || tr('不可用，界面将隐藏模型选择'))}
              tip={tr('模型列表只通过 CLI 查询；不可用时隐藏模型设置，发送时也不会传任何模型参数。')}>
              <button onClick={() => void refreshModels(p)} disabled={!!busy || !p.cli.found} className={BTN2}>
                {busy === `models:${p.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}{tr('刷新模型')}
              </button>
            </Row>
            <Row label={tr('索引缓存')} hint={tr('只存会话摘要缓存；清空不影响客户端文件和会话内容')}
              tip={tr('缓存位于 LingShell 数据目录的 cache/external-sessions 下；不会写入会话存档目录。')}>
              <button onClick={() => void clearCache(p)} disabled={!!busy} className={BTN2}>
                {busy === `cache:${p.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}{tr('清空缓存')}
              </button>
            </Row>
          </Section>
        )
      })}
    </Page>
  )
}
