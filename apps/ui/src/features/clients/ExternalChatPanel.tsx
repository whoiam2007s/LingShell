// 外部客户端会话面板：实时读取会话时间线，复用灵壳 Composer 的能力（附件 / @ 引用 / Skill / 模板 / 手册 / !命令）
// 发送只经 external.send（不带模型 / 权限），模型与执行模式切换走直接控制入口，交互请求用卡片处理
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle, ArrowDown, Bot, Loader2, RefreshCw, X,
} from 'lucide-react'
import {
  EXEC_MODES,
  bangCommand, capInput, planCompose, pasteLine, shellBlockText,
  hostRefText, sessionRefText, terminalRefText,
  tr,
  type ExecMode,
  type ExternalControlState,
  type ExternalInteractionResponse,
  type ExternalPlatformId,
  type ExternalPlatformInfo,
  type ExternalPermissionMapping,
  type ExternalSendAttachment,
  type ExternalSendRequest,
  type ExternalSessionDetail,
  type ExternalTermBlock,
  type TurnAttachment,
} from '@lingshell/shared'
import { client } from '../../client/index.js'
import { getActiveTerminal } from '../../lib/activeTerminal.js'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.js'
import { PasteConfirmDialog } from '../../components/PasteConfirm.js'
import {
  Composer, InputActionsMenu, MessageItem, ModeChip, TemplatePicker, WorkDirPicker,
  composeSkillPrompt, errMsg, useAtMenu, useAttachments,
  type AtPick, type ModeChipOption, type SelectedSkill,
} from '../chat/index.js'
import { RunbookPicker } from '../runbooks/index.js'
import type { SettingsTab } from '../settings/index.js'
import { ExternalEffortMenu } from './ExternalEffortMenu.js'
import { ExternalInteractionCard } from './ExternalInteractionCard.js'
import { ExternalModelMenu } from './ExternalModelMenu.js'
import { ExternalTimeline } from './ExternalTimeline.js'
import { ExternalUsageMenu } from './ExternalUsageMenu.js'
import { mergeExternalRunMeta, useExternalRuns, type ExternalRunView } from './runStore.js'

const ACTIVE_STATUSES = new Set(['starting', 'running', 'waiting_interaction'])

function newDraftId(): string {
  return `draft_${Math.random().toString(36).slice(2, 10)}`
}

function baseName(p?: string): string {
  if (!p) return ''
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p
}

function toExternalAttachment(a: TurnAttachment): ExternalSendAttachment {
  if (a.kind === 'context') return { kind: 'context', ctx: a.ctx, name: a.name, text: a.text }
  if (a.kind === 'image') return { kind: 'image', name: a.name, mediaType: a.mediaType, data: a.data }
  return { kind: a.kind, path: a.path }
}

function ModeChipMeta(permissions: ExternalPermissionMapping[], info: ExternalPlatformInfo | undefined, disabledAll: boolean): Partial<Record<ExecMode, ModeChipOption>> {
  const labels: Record<ExecMode, string> = {
    preview: tr('预演'),
    confirm: tr('逐条确认'),
    auto: tr('确认一次'),
    trust: tr('信任'),
  }
  const out: Partial<Record<ExecMode, ModeChipOption>> = {}
  for (const mode of EXEC_MODES) {
    const p = permissions.find((x) => x.mode === mode)
    if (!p) {
      out[mode] = { label: labels[mode], tip: tr('当前 CLI 不支持直接切换该执行模式'), disabled: true }
      continue
    }
    const supported = p.supported && !!info?.capabilities.setPermissionMode
    let tip = p.supported
      ? tr('映射到 CLI 权限模式：{cli}', { cli: p.cliMode })
      : tr('当前 CLI 不支持该模式：{reason}', { reason: p.reason ?? tr('版本不支持') })
    if (p.needsRiskAck) tip += `\n${tr('切换到该模式前需要确认风险')}`
    out[mode] = { label: labels[mode], tip, disabled: !supported || disabledAll }
  }
  return out
}

export function ExternalChatPanel({
  platform, info, active, sessionId, newChatSeq, defaultCwd,
  onSessionCreated, onPlatformsChanged, onOpenSettings,
}: {
  platform: ExternalPlatformId
  info?: ExternalPlatformInfo
  active: boolean
  sessionId: string | null
  newChatSeq: number
  defaultCwd?: string
  onSessionCreated: (sessionId: string) => void
  onPlatformsChanged: () => void
  onOpenSettings: (tab?: SettingsTab) => void
}) {
  const [detail, setDetail] = useState<ExternalSessionDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [detailFetchedAt, setDetailFetchedAt] = useState(0)
  const detailSeq = useRef(0)

  const [draftId, setDraftId] = useState(newDraftId)
  const [draftCwd, setDraftCwd] = useState<string | undefined>(defaultCwd)
  const [input, setInput] = useState('')
  const [caret, setCaret] = useState(0)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const [selectedSkills, setSelectedSkills] = useState<SelectedSkill[]>([])
  const [tplPreset, setTplPreset] = useState<{ id: string; n: number }>()
  const [rbPreset, setRbPreset] = useState<{ id: string; n: number }>()
  const [panelError, setPanelError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const [inputH, setInputH] = useState<number | null>(null)
  const dragH = useRef<{ y: number; h: number } | null>(null)
  const onResizeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const box = e.currentTarget.parentElement?.querySelector<HTMLElement>('[data-compose-box]')
    dragH.current = { y: e.clientY, h: inputH ?? box?.getBoundingClientRect().height ?? 60 }
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'row-resize'
  }
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = dragH.current
      if (!d) return
      const max = Math.round(window.innerHeight * 0.7)
      setInputH(Math.max(44, Math.min(max, Math.round(d.h - (e.clientY - d.y)))))
    }
    const up = () => {
      if (!dragH.current) return
      dragH.current = null
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
  }, [])
  const resetInputH = () => setInputH(null)

  const loadDetail = useCallback(async () => {
    if (!sessionId) {
      setDetail(null); setDetailError(''); setDetailLoading(false); setDetailFetchedAt(0)
      return
    }
    const seq = ++detailSeq.current
    setDetailLoading(true); setDetailError('')
    try {
      const d = await client.external.getSession(platform, sessionId)
      if (seq !== detailSeq.current) return
      setDetail(d); setDetailFetchedAt(Date.now())
    } catch (e) {
      if (seq !== detailSeq.current) return
      setDetailError(errMsg(e))
    } finally {
      if (seq === detailSeq.current) setDetailLoading(false)
    }
  }, [platform, sessionId])

  useEffect(() => {
    setDetail(null)
    void loadDetail()
  }, [loadDetail])

  // 切到新对话：换一个新的 draftId，清空输入框 / Skill / 附件 / 工作目录默认值
  const attBridge = useRef<{ clear: () => void } | null>(null)
  const infoRef = useRef(info); infoRef.current = info
  useEffect(() => {
    setDraftId(newDraftId())
    setDraftCwd(defaultCwd)
    setInput('')
    setCaret(0)
    setSelectedSkills([])
    setTplPreset(undefined)
    setRbPreset(undefined)
    setPanelError('')
    setControl(infoRef.current?.control ?? {})
    setPendingModel(undefined)
    setPendingEffort(undefined)
    setControlBusy('')
    attBridge.current?.clear()
  }, [newChatSeq, platform])

  // 输入文本和已选 Skill 按会话保存 / 恢复，切换外部会话时不串到另一个会话
  const liveDraftRef = useRef({ input, skills: selectedSkills })
  liveDraftRef.current = { input, skills: selectedSkills }
  const draftStoreRef = useRef(new Map<string, { input: string; skills: SelectedSkill[] }>())
  const viewKey = `${platform}:${sessionId ? `s:${sessionId}` : `d:${draftId}`}`
  const prevViewKeyRef = useRef(viewKey)
  useEffect(() => {
    const prev = prevViewKeyRef.current
    if (prev === viewKey) return
    draftStoreRef.current.set(prev, liveDraftRef.current)
    prevViewKeyRef.current = viewKey
    const saved = draftStoreRef.current.get(viewKey)
    setInput(saved?.input ?? '')
    setSelectedSkills(saved?.skills ?? [])
    setCaret(0)
    setTplPreset(undefined)
    setRbPreset(undefined)
  }, [viewKey])

  const sessionKey = sessionId ? `${platform}:s:${sessionId}` : `${platform}:${draftId}`
  const sessionKeyRef = useRef(sessionKey); sessionKeyRef.current = sessionKey
  const targetKey = sessionId ? `s:${sessionId}` : `d:${draftId}`
  const att = useAttachments(true, sessionKey, active)
  attBridge.current = { clear: att.clear }

  const effectiveCwd = sessionId ? detail?.cwd : draftCwd
  const runs = useExternalRuns(platform)

  const matchesTarget = useCallback((r: ExternalRunView) => (
    r.targetKey === targetKey || (!!sessionId && r.sessionId === sessionId)
  ), [targetKey, sessionId])

  const activeRun = useMemo(
    () => runs.find((r) => matchesTarget(r) && ACTIVE_STATUSES.has(r.status)),
    [runs, matchesTarget],
  )

  const viewRun = useMemo(() => {
    const matches = runs.filter(matchesTarget)
    const act = matches.find((r) => ACTIVE_STATUSES.has(r.status))
    if (act) return act
    const latest = matches[0]
    if (!latest) return undefined
    if (!latest.endedAt) return latest
    if (!sessionId) return latest
    if (!detail || !detail.items.length) return latest
    if (detail.updatedAt < latest.startedAt) return latest
    if (detailFetchedAt < latest.endedAt + 350) return latest
    return undefined
  }, [runs, matchesTarget, sessionId, detail, detailFetchedAt])

  // 新对话运行完成后：绑定到 CLI 返回的新会话，并刷新会话列表
  const notifiedRuns = useRef(new Set<string>())
  useEffect(() => {
    if (sessionId || !viewRun) return
    if (viewRun.status !== 'completed' || !viewRun.sessionId) return
    if (notifiedRuns.current.has(viewRun.runId)) return
    notifiedRuns.current.add(viewRun.runId)
    onSessionCreated(viewRun.sessionId)
    void client.external.refresh(platform).then(() => onPlatformsChanged()).catch(() => onPlatformsChanged())
  }, [sessionId, viewRun, onSessionCreated, onPlatformsChanged, platform])

  // 运行结束后稍等文件落盘再重新读取会话详情
  const endedRunId = viewRun?.endedAt ? viewRun.runId : ''
  const endedRunAt = viewRun?.endedAt ?? 0
  useEffect(() => {
    if (!sessionId || !endedRunAt) return
    const t = setTimeout(() => { void loadDetail() }, 500)
    return () => clearTimeout(t)
  }, [endedRunId, endedRunAt, sessionId, loadDetail])

  // 失败的新对话：把用户原文放回输入框（仅当输入框空着）
  const restoredFailed = useRef(new Set<string>())
  useEffect(() => {
    if (sessionId || !viewRun || viewRun.status !== 'failed' || !viewRun.userText) return
    if (restoredFailed.current.has(viewRun.runId)) return
    restoredFailed.current.add(viewRun.runId)
    setInput((cur) => (cur.trim() ? cur : viewRun.userText || ''))
    if (viewRun.userSkills?.length) setSelectedSkills((cur) => (cur.length ? cur : viewRun.userSkills || []))
  }, [sessionId, viewRun])

  // 会话文件变化 / 切回页签时刷新当前详情
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = client.on((ev) => {
      if (ev.type !== 'external:sessionsChanged' || ev.platform !== platform) return
      if (!active || !sessionId) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { void loadDetail() }, 350)
    })
    return () => { off(); if (timer) clearTimeout(timer) }
  }, [platform, active, sessionId, loadDetail])

  const wasActiveRef = useRef(active)
  useEffect(() => {
    const was = wasActiveRef.current
    wasActiveRef.current = active
    if (active && !was && sessionId) void loadDetail()
  }, [active, sessionId, loadDetail])

  // 控制状态（模型 / 执行模式 / 思考等级）
  const [control, setControl] = useState<ExternalControlState>(() => info?.control ?? {})
  const [controlBusy, setControlBusy] = useState<'model' | 'mode' | 'effort' | ''>('')
  const [pendingModel, setPendingModel] = useState<string>()
  const [pendingEffort, setPendingEffort] = useState<string>()
  const [riskMode, setRiskMode] = useState<ExecMode | null>(null)

  const prevSessionRef = useRef<string | null>(sessionId)
  useEffect(() => {
    const prev = prevSessionRef.current
    prevSessionRef.current = sessionId
    // 草稿刚创建成会话：保留草稿上已切换的模型 / 执行模式 / 思考等级显示
    if (prev === null && sessionId) return
    setControl(info?.control ?? {})
    setPendingModel(undefined)
    setPendingEffort(undefined)
    setControlBusy('')
  }, [platform, sessionId])

  useEffect(() => {
    if (info) setControl((prev) => (Object.keys(prev).length ? prev : info.control))
  }, [info])

  useEffect(() => {
    const off = client.on((ev) => {
      if (ev.type !== 'external:controlStateChanged' || ev.platform !== platform) return
      const evSid = ev.sessionId ?? undefined
      const evDid = ev.draftId ?? undefined
      const matchSession = !!sessionId && evSid === sessionId
      const matchDraft = !sessionId && !!evDid && evDid === draftId
      if (matchSession || matchDraft) setControl(ev.state)
    })
    return off
  }, [platform, sessionId, draftId])

  const pickWorkDir = async () => {
    try {
      const p = await client.system.pickDirectory(effectiveCwd)
      if (p) setDraftCwd(p)
    } catch { /* 取消选择 */ }
  }

  const pickSkill = (name: string, body?: string) => {
    setSelectedSkills((prev) => {
      const i = prev.findIndex((s) => s.name === name)
      const next = body !== undefined ? { name, body } : { name }
      if (i < 0) return [...prev, next]
      if (body === undefined) return prev
      const copy = prev.slice()
      copy[i] = next
      return copy
    })
    requestAnimationFrame(() => taRef.current?.focus())
  }
  const removeSkill = (name: string) => setSelectedSkills((prev) => prev.filter((s) => s.name !== name))

  const onAtPick = async (p: AtPick, r: { start: number; end: number }) => {
    setInput((cur) => cur.slice(0, r.start) + cur.slice(r.end))
    setCaret(r.start)
    requestAnimationFrame(() => { const ta = taRef.current; if (ta) { ta.focus(); ta.setSelectionRange(r.start, r.start) } })
    if (p.type === 'agent') return
    if (p.type === 'terminal') att.addContext('terminal', p.t.title, terminalRefText(p.t.title, p.t.id))
    else if (p.type === 'host') att.addContext('host', p.h.label, hostRefText(p.h.label, p.h.id, p.h.group))
    else if (p.type === 'file') att.pickFiles()
    else {
      const key0 = sessionKey
      const sTitle = p.s.title || tr('未命名会话')
      try {
        const digest = await client.chatPlus.digest(p.s.id)
        if (sessionKeyRef.current !== key0) return
        att.addContext('session', sTitle, sessionRefText(sTitle, p.when, digest))
      } catch (e) {
        if (sessionKeyRef.current === key0) att.setHint(tr('读取会话「{title}」失败：{msg}', { title: tr(p.s.title), msg: errMsg(e) }))
      }
    }
  }
  const atMenu = useAtMenu(input, caret, sessionKey, (p, r) => { void onAtPick(p, r) }, [])

  // `!命令` 直通终端（结果变成终端块上下文，随下一条消息发给外部 CLI）
  const bang = bangCommand(input)
  const [shellBusy, setShellBusy] = useState('')
  const [shellAsk, setShellAsk] = useState<{ plan: ReturnType<typeof planCompose>; tid: string; cmd: string } | null>(null)
  const execBang = async (tid: string, title: string, cmd: string) => {
    setShellBusy(title)
    const key0 = sessionKey
    try {
      const r = await client.chatPlus.runShell(tid, cmd, sessionKey)
      if (sessionKeyRef.current !== key0) return
      att.addContext('shell', `${cmd.replace(/\s+/g, ' ').slice(0, 48)}${tr('（退出码 {code}）', { code: r.exitCode })}`,
        shellBlockText({ terminal: r.terminal, command: cmd, exitCode: r.exitCode, output: r.output, truncated: r.truncated }))
      setInput((cur) => (bangCommand(cur) === cmd ? '' : cur))
      requestAnimationFrame(() => taRef.current?.focus())
    } catch (e) {
      att.setHint(tr('执行失败：{msg}', { msg: errMsg(e) }))
    } finally {
      setShellBusy('')
    }
  }
  const runBang = async (cmd: string) => {
    if (!cmd) { att.setHint(tr('在 ! 后面写要在终端执行的命令，如 !ls -la')); return }
    if (shellBusy) return
    const activeTerm = getActiveTerminal()
    const terms = await client.terminal.list().catch(() => [])
    const t = terms.find((x) => x.id === activeTerm?.id) ?? (terms.length === 1 ? terms[0] : undefined)
    if (!t) { att.setHint(tr('没有活动终端：先在右侧打开一个终端（或点一下要用的那个）')); return }
    const plan = planCompose(cmd, 'active', t.id, terms, null)
    if (!plan.sends.length) { att.setHint(tr('终端「{title}」已断开或正忙（AI 执行中），稍后再试', { title: t.title })); return }
    if (plan.confirm || plan.prod.length) { setShellAsk({ plan, tid: t.id, cmd }); return }
    void execBang(t.id, t.title, cmd)
  }

  const refreshDetail = () => {
    void loadDetail()
    void client.external.refresh(platform).then(() => onPlatformsChanged()).catch(() => {})
  }

  const refreshModels = async () => {
    try {
      await client.external.refreshModels(platform)
      onPlatformsChanged()
    } catch (e) {
      setPanelError(tr('刷新模型列表失败：{msg}', { msg: errMsg(e) }))
    }
  }

  const targetPayload = () => ({
    platform,
    ...(sessionId ? { sessionId } : { draftId }),
    ...(effectiveCwd ? { cwd: effectiveCwd } : {}),
  })

  const pickModel = async (id: string) => {
    if (!info || controlBusy || activeRun) return
    const prev = control
    setPendingModel(id); setControlBusy('model'); setPanelError('')
    try {
      const r = await client.external.setModel({ ...targetPayload(), model: id })
      if (!r.ok) throw new Error(r.error || tr('切换模型失败'))
      setControl(r.state)
    } catch (e) {
      setControl(prev)
      setPanelError(tr('切换模型失败：{msg}', { msg: errMsg(e) }))
    } finally {
      setPendingModel(undefined); setControlBusy('')
    }
  }

  const pickEffort = async (effort: string) => {
    if (!info || controlBusy || activeRun) return
    const prev = control
    setPendingEffort(effort); setControlBusy('effort'); setPanelError('')
    try {
      const r = await client.external.setReasoningEffort({ ...targetPayload(), effort })
      if (!r.ok) throw new Error(r.error || tr('切换思考等级失败'))
      setControl(r.state)
    } catch (e) {
      setControl(prev)
      setPanelError(tr('切换思考等级失败：{msg}', { msg: errMsg(e) }))
    } finally {
      setPendingEffort(undefined); setControlBusy('')
    }
  }

  const applyMode = async (mode: ExecMode, riskAck: boolean) => {
    if (!info || controlBusy || activeRun) return
    const prev = control
    setControlBusy('mode'); setPanelError('')
    try {
      const r = await client.external.setPermissionMode({
        ...targetPayload(), mode, ...(riskAck ? { riskAck: true } : {}),
      })
      if (!r.ok) throw new Error(r.error || tr('切换执行模式失败'))
      setControl(r.state)
    } catch (e) {
      setControl(prev)
      setPanelError(tr('切换执行模式失败：{msg}', { msg: errMsg(e) }))
    } finally {
      setControlBusy('')
    }
  }

  const pickMode = (mode: ExecMode) => {
    if (!info || controlBusy || activeRun) return
    const mapping = info.permissions.find((p) => p.mode === mode)
    if (!mapping || !mapping.supported || !info.capabilities.setPermissionMode) return
    if (mapping.needsRiskAck) { setRiskMode(mode); return }
    void applyMode(mode, false)
  }

  const pendingInteraction = activeRun?.interactions.find((x) => !x.resolved)

  const submit = async () => {
    if (!info?.cli.found || !info.capabilities.send) return
    if (pendingInteraction) { att.setHint(tr('请先处理上面的确认 / 提问卡片，或点击停止放弃当前请求')); return }
    if (activeRun || submitting) { att.setHint(tr('当前会话有正在运行的请求，请等待完成或先停止')); return }
    if (sessionId && !detail) return

    if (bang !== null) { await runBang(bang); return }

    const outgoing = att.outgoing()
    if (outgoing === null) return
    const text = input.trim()
    const blocks: ExternalTermBlock[] = att.blocks().map((b) => ({
      terminalTitle: b.terminalTitle,
      output: b.output,
      ...(b.command !== undefined ? { command: b.command } : {}),
      ...(b.exitCode !== undefined ? { exitCode: b.exitCode } : {}),
      ...(b.cwd ? { cwd: b.cwd } : {}),
    }))
    const attachments: ExternalSendAttachment[] = (outgoing?.send ?? []).map(toExternalAttachment)
    if (!text && !attachments.length && !blocks.length && !selectedSkills.length) return

    const req: ExternalSendRequest = {
      platform,
      ...(sessionId ? { sessionId } : { draftId }),
      ...(effectiveCwd ? { cwd: effectiveCwd } : {}),
      text,
      ...(selectedSkills.length ? { skills: selectedSkills.map((s) => ({ name: s.name, ...(s.body ? { body: s.body } : {}) })) } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(blocks.length ? { termBlocks: blocks } : {}),
    }
    setSubmitting(true); att.setHint(''); setPanelError('')
    try {
      const result = await client.external.send(req)
      mergeExternalRunMeta(result.runId, {
        platform,
        targetKey,
        sessionId: sessionId ?? undefined,
        draftId: sessionId ? undefined : draftId,
        cwd: effectiveCwd,
        userText: text || (selectedSkills.length ? selectedSkills.map((s) => `/${s.name}`).join(' ') : ''),
        userSkills: selectedSkills,
        attachmentCount: attachments.length + blocks.length,
      })
      setInput('')
      setCaret(0)
      setSelectedSkills([])
      att.clear()
      requestAnimationFrame(() => taRef.current?.focus())
    } catch (e) {
      att.setHint(tr('发送失败：{msg}', { msg: errMsg(e) }))
    } finally {
      setSubmitting(false)
    }
  }

  const interrupt = () => {
    if (activeRun) void client.external.cancel(activeRun.runId).catch((e) => att.setHint(tr('停止失败：{msg}', { msg: errMsg(e) })))
  }

  const respondInteraction = async (response: ExternalInteractionResponse) => {
    const run = activeRun ?? viewRun
    if (!run) throw new Error(tr('该请求已经结束'))
    await client.external.respondInteraction(run.runId, response)
  }

  // 自动滚到底：用户往上翻时不抢滚动
  const scrollRef = useRef<HTMLDivElement>(null)
  const pinnedRef = useRef(true)
  const [atBottom, setAtBottom] = useState(true)
  const scrollSignal = `${detail?.items.length ?? 0}:${viewRun?.items.length ?? 0}:${viewRun?.items.reduce((n, i) => n + (i.text?.length ?? 0) + (i.output?.length ?? 0), 0) ?? 0}:${viewRun?.interactions.length ?? 0}:${detailError}`
  useEffect(() => {
    if (!pinnedRef.current) return
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [scrollSignal])
  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    pinnedRef.current = near
    setAtBottom(near)
  }
  const toBottom = () => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
    pinnedRef.current = true
    setAtBottom(true)
  }

  const canSendByInfo = !!info?.cli.found && !!info?.capabilities.send
  const canChat = canSendByInfo && (!sessionId || !!detail)
  const busy = submitting || !!activeRun
  const showSend = !busy || !!input.trim() || selectedSkills.length > 0 || att.items.length > 0
  const noPreview = useMemo(() => ({ on: false, set: () => {} }), [])
  const modeMeta = useMemo(() => ModeChipMeta(info?.permissions ?? [], info, !!activeRun || controlBusy === 'mode'), [info, activeRun, controlBusy])
  const currentMode = control.permissionMode ?? 'confirm'
  const models = info?.models ?? []
  const showModel = !!info && info.modelsAvailable && models.length > 0
  const defaultModel = models.find((m) => m.isDefault) ?? models[0]
  const curModel = control.model ?? defaultModel?.id
  const curModelOption = models.find((m) => m.id === curModel) ?? defaultModel
  const effortOptions = curModelOption?.reasoningEfforts ?? []
  const showEffort = !!info?.capabilities.setReasoningEffort && effortOptions.length > 0
  const curEffort = control.reasoningEffort ?? curModelOption?.defaultReasoningEffort
  const modelDisabledReason = info && !info.capabilities.setModel
    ? tr('当前 CLI 协议不支持直接切换模型')
    : activeRun ? tr('运行中不能切换模型')
      : controlBusy === 'model' || controlBusy === 'effort' ? tr('正在切换…') : undefined
  const effortDisabledReason = info && !info.capabilities.setReasoningEffort
    ? tr('当前 CLI 协议不支持直接切换思考等级')
    : activeRun ? tr('运行中不能切换思考等级')
      : controlBusy === 'effort' || controlBusy === 'model' ? tr('正在切换…') : undefined

  const menus = (
    <div className="flex shrink-0">
      <InputActionsMenu workDir={effectiveCwd} canChat={canChat}
        onTemplate={(id) => setTplPreset((p) => ({ id, n: (p?.n ?? 0) + 1 }))}
        onRunbook={(id) => setRbPreset((p) => ({ id, n: (p?.n ?? 0) + 1 }))}
        onManageTemplates={() => onOpenSettings('templates')}
        onManageRunbooks={() => onOpenSettings('runbooks')}
        skills={{ onPick: (n, body) => pickSkill(n, body), onManage: () => onOpenSettings('skills') }}
        attach={{
          multimodal: true,
          onFiles: att.pickFiles,
          onDirs: att.pickDirs,
          onScreenshot: (delayMs = 0) => {
            void client.screenshot.start(delayMs > 0 ? { delaySec: Math.max(1, Math.round(delayMs / 1000)) } : undefined).catch(() => {})
          },
        }} />
      <TemplatePicker hideTrigger disabled={!canChat} preset={tplPreset} onManage={() => onOpenSettings('templates')}
        onPick={(t) => { setInput(capInput(t).value); requestAnimationFrame(() => taRef.current?.focus()) }} />
      <RunbookPicker hideTrigger disabled={!canChat} preset={rbPreset} onManage={() => onOpenSettings('runbooks')}
        onRun={(p) => { setInput(capInput(p).value); requestAnimationFrame(() => taRef.current?.focus()) }} />
      <WorkDirPicker workDir={effectiveCwd} disabled={!!sessionId || !!activeRun || !canSendByInfo} onPick={() => { void pickWorkDir() }} />
    </div>
  )

  const runBlock = viewRun ? (
    <div data-external-run={viewRun.runId} className="space-y-1">
      {viewRun.userText !== undefined && (() => {
        const base = viewRun.userText || (viewRun.attachmentCount ? tr('（仅发送了附件）') : '')
        const display = viewRun.userSkills?.length ? composeSkillPrompt(base, viewRun.userSkills) : base
        const conv: Parameters<typeof MessageItem>[0]['item'] = {
          itemId: `run-user:${viewRun.runId}`,
          kind: 'user_message',
          status: 'completed',
          text: display,
        }
        return (
          <div data-timeline-kind="user">
            <MessageItem item={conv} streaming={false} />
            {!!viewRun.attachmentCount && (
              <div className="px-3 text-right text-[10.5px] text-[var(--color-text-muted)]">{tr('{n} 个附件', { n: viewRun.attachmentCount })}</div>
            )}
          </div>
        )
      })()}
      {viewRun.items.length > 0 && (
        <ExternalTimeline items={viewRun.items} cwd={viewRun.cwd ?? effectiveCwd}
          live={ACTIVE_STATUSES.has(viewRun.status)} />
      )}
      {viewRun.interactions.map((it) => (
        <ExternalInteractionCard key={it.id} interaction={it} onRespond={respondInteraction} unsupported={!info?.capabilities.interactions} />
      ))}
      {viewRun.status === 'failed' && (
        <div data-external-run-error className="flex items-start gap-2 rounded-md border border-[color:color-mix(in_srgb,var(--color-danger)_45%,transparent)] bg-[color:color-mix(in_srgb,var(--color-danger)_8%,transparent)] px-3 py-2 text-[12px] leading-relaxed text-[var(--color-danger)]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{tr('运行失败：{msg}', { msg: viewRun.error || tr('未知错误') })}</span>
        </div>
      )}
      {viewRun.status === 'cancelled' && (
        <div className="text-[11.5px] text-[var(--color-text-muted)]">{tr('已停止本次运行')}</div>
      )}
    </div>
  ) : null

  const hasVisibleContent = !!viewRun || (!!detail && detail.items.length > 0) || !!detailError

  if (!info) {
    return (
      <div data-external-chat className="flex h-full flex-col items-center justify-center gap-2 text-[12px] text-[var(--color-text-muted)]">
        <Loader2 className="h-4 w-4 animate-spin" />{tr('正在检测外部客户端…')}
      </div>
    )
  }

  const title = detail?.title || (sessionId ? tr('外部会话') : tr('新对话'))

  return (
    <div data-external-chat={platform} className="flex h-full flex-col bg-[var(--color-bg-base)]">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-panel)] px-4">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[var(--color-accent-bg)] text-[var(--color-accent)]">
          <Bot className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span data-external-title className="truncate text-[13px] font-semibold text-[var(--color-text-primary)]">{title}</span>
            <span className="shrink-0 rounded bg-[var(--color-bg-raised)] px-1.5 py-0.5 text-[10px] text-[var(--color-text-secondary)]">{info.label}</span>
            {!!detail?.warnings && <span title={tr('{n} 行数据无法解析，已跳过', { n: detail.warnings })} className="shrink-0 text-[10px] text-[var(--color-warn)]">{tr('{n} 行异常', { n: detail.warnings })}</span>}
            {detail?.large && <span title={tr('会话文件超过 50MB，已按需流式读取')} className="shrink-0 rounded bg-[var(--color-bg-raised)] px-1.5 py-0.5 text-[10px] text-[var(--color-text-muted)]">{tr('大文件')}</span>}
          </div>
          <div className="truncate text-[10.5px] text-[var(--color-text-muted)]" title={effectiveCwd}>
            {baseName(effectiveCwd) || tr('未选择工作目录')}{effectiveCwd ? ` · ${effectiveCwd}` : ''}
            {detail?.model ? ` · ${detail.model}` : ''}
          </div>
        </div>
        {detail && (
          <button onClick={refreshDetail} disabled={detailLoading} title={tr('刷新会话内容')} data-external-refresh-detail
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-accent)] disabled:opacity-40">
            <RefreshCw className={`h-3.5 w-3.5 ${detailLoading ? 'animate-spin' : ''}`} />
          </button>
        )}
      </div>

      {!info.cli.found && (
        <div data-external-cli-warning className="flex shrink-0 items-center gap-2 border-b border-[var(--color-border-subtle)] bg-[color:color-mix(in_srgb,var(--color-warn)_8%,transparent)] px-4 py-2 text-[11.5px] text-[var(--color-text-secondary)]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--color-warn)]" />
          <span className="min-w-0 flex-1">{tr('未检测到 {label} CLI：{reason}', { label: info.label, reason: info.cli.error || info.cli.path || tr('未安装或不在 PATH 中') })}</span>
          <button onClick={() => onOpenSettings('clients')} className="shrink-0 text-[var(--color-accent)] hover:underline">{tr('去设置')}</button>
        </div>
      )}
      {info.cli.found && !info.capabilities.send && (
        <div data-external-send-warning className="flex shrink-0 items-center gap-2 border-b border-[var(--color-border-subtle)] bg-[color:color-mix(in_srgb,var(--color-warn)_8%,transparent)] px-4 py-2 text-[11.5px] text-[var(--color-text-secondary)]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--color-warn)]" />
          <span className="min-w-0 flex-1">{tr('{label} CLI 协议握手失败：{reason}', { label: info.label, reason: info.modelsError || tr('请检查 CLI 版本或路径') })}</span>
          <button onClick={() => onOpenSettings('clients')} className="shrink-0 text-[var(--color-accent)] hover:underline">{tr('去设置')}</button>
        </div>
      )}

      <div ref={scrollRef} onScroll={onScroll} data-external-flow className="relative min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {detailError && (
          <div className="mx-auto my-4 max-w-[600px] rounded-md border border-[color:color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color:color-mix(in_srgb,var(--color-danger)_8%,transparent)] px-3 py-2 text-[12px] text-[var(--color-danger)]">
            {tr('读取会话失败：{msg}', { msg: detailError })}
            <button onClick={() => void loadDetail()} className="ml-2 text-[var(--color-accent)] hover:underline">{tr('重试')}</button>
          </div>
        )}
        {detailLoading && !detail && !viewRun && (
          <div className="flex items-center justify-center gap-2 py-10 text-[12px] text-[var(--color-text-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />{tr('正在读取会话…')}
          </div>
        )}
        <div className="mx-auto w-full max-w-[860px] space-y-3">
          {sessionId && detail && detail.items.length > 0 && (
            <ExternalTimeline items={detail.items} cwd={detail.cwd ?? effectiveCwd} />
          )}
          {runBlock}
          {!detailLoading && !hasVisibleContent && (
            <div className="mx-auto mt-10 max-w-[520px] rounded-lg border border-dashed border-[var(--color-border-subtle)] px-5 py-6 text-center">
              <Bot className="mx-auto mb-2 h-5 w-5 text-[var(--color-text-muted)]" />
              <div className="text-[13px] font-medium text-[var(--color-text-primary)]">
                {info.cli.found ? tr('和 {label} 开始新对话', { label: info.label }) : tr('浏览 {label} 会话', { label: info.label })}
              </div>
              <div className="mt-1.5 text-[11.5px] leading-relaxed text-[var(--color-text-muted)]">
                {info.cli.found
                  ? tr('直接读取 {label} 的本地会话，不会导入或改写源文件；发送时通过原生协议交给本机常驻 CLI，并复用灵壳的附件、@ 引用、Skill、模板/手册和 !命令。', { label: info.label })
                  : tr('可从左侧列表选择已有会话查看详情；检测到 CLI 后即可在这里继续对话。')}
              </div>
            </div>
          )}
        </div>
        {!atBottom && (
          <button onClick={toBottom} title={tr('回到底部')} data-external-to-bottom
            className="sticky bottom-2 ml-auto flex h-7 w-7 items-center justify-center rounded-full border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] text-[var(--color-text-secondary)] shadow-lg hover:text-[var(--color-accent)]">
            <ArrowDown className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {panelError && (
        <div data-external-panel-error className="flex shrink-0 items-center gap-2 border-t border-[color:color-mix(in_srgb,var(--color-danger)_35%,transparent)] bg-[color:color-mix(in_srgb,var(--color-danger)_8%,transparent)] px-4 py-1.5 text-[11.5px] text-[var(--color-danger)]">
          <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{panelError}</span>
          <button onClick={() => setPanelError('')} title={tr('关闭')}><X className="h-3 w-3" /></button>
        </div>
      )}


      {info.cli.found && info.capabilities.send ? (
        <Composer
          topSlot={null}
          sessionKey={sessionKey}
          input={input} onInput={setInput} taRef={taRef} onCaret={setCaret}
          canChat={canChat} busy={busy} bang={bang} skills={selectedSkills}
          onPickSkill={(name) => pickSkill(name)}
          onRemoveSkill={removeSkill}
          att={att} atMenu={atMenu} preview={noPreview} noImage={false}
          shellBusy={shellBusy || undefined} inputH={inputH ?? undefined}
          onResizeDown={onResizeDown} resetInputH={resetInputH}
          submit={() => { void submit() }} interrupt={interrupt}
          showSend={showSend}
          menus={menus}
          model={showModel ? (
            <>
              <ExternalModelMenu models={models} current={curModel} pending={pendingModel}
                disabledReason={modelDisabledReason} onPick={(id) => { void pickModel(id) }} onRefresh={() => { void refreshModels() }} />
              {showEffort && (
                <ExternalEffortMenu efforts={effortOptions} current={curEffort} pending={pendingEffort}
                  disabledReason={effortDisabledReason} onPick={(id) => { void pickEffort(id) }} />
              )}
            </>
          ) : null}
          usage={<ExternalUsageMenu platform={platform} sessionId={sessionId ?? undefined} draftId={draftId}
            cwd={effectiveCwd} detailUsage={detail?.usage} />}
          mode={<ModeChip mode={currentMode} meta={modeMeta} onPick={pickMode} />}
        />
      ) : null}

      <ConfirmDialog open={!!riskMode} title={tr('切换到高风险执行模式？')}
        message={(() => {
          if (!riskMode) return ''
          const m = info.permissions.find((p) => p.mode === riskMode)
          const label = riskMode === 'trust' ? tr('信任') : riskMode === 'auto' ? tr('确认一次') : riskMode === 'preview' ? tr('预演') : tr('逐条确认')
          return tr('切换到「{mode}」会通过 {label} 原生协议把权限模式设为 {cli}，可能放宽写文件或命令执行限制。确认继续吗？', {
            mode: label, label: info.label, cli: m?.cliMode ?? '',
          })
        })()}
        confirmText={tr('仍要切换')}
        onCancel={() => setRiskMode(null)}
        onConfirm={() => { const m = riskMode; setRiskMode(null); if (m) void applyMode(m, true) }} />

      <PasteConfirmDialog open={!!shellAsk}
        title={shellAsk?.plan.hidden ? tr('命令含隐藏字符') : shellAsk?.plan.prod.length ? tr('在生产终端执行') : tr('dialog|危险命令确认')}
        confirmText={tr('确认执行')}
        message={tr('将在终端「{title}」执行{prod}{danger}{hidden}：', {
          title: shellAsk?.plan.sends[0]?.title ?? '',
          prod: shellAsk?.plan.prod.length ? tr('（生产终端）') : '',
          danger: shellAsk?.plan.dangerous.length ? tr('，其中 {n} 行是危险命令（红色）', { n: shellAsk.plan.dangerous.length }) : '',
          hidden: shellAsk?.plan.hidden ? tr('，含隐藏 / 控制字符（以 ⟨…⟩ 标出）') : '',
        })}
        lines={shellAsk?.plan.lines.map(pasteLine) ?? []}
        onCancel={() => { setShellAsk(null); taRef.current?.focus() }}
        onConfirm={() => { const a = shellAsk; setShellAsk(null); if (a) void execBang(a.tid, a.plan.sends[0]?.title ?? '', a.cmd) }} />
    </div>
  )
}
