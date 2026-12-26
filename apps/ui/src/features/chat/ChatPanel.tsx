import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Square, Loader2, KeyRound, AlertTriangle, Sparkles, Plus, Terminal, Bug, Server, ChevronUp, Clock, X, ArrowDown, Bot, Info, FlaskConical, CornerDownRight, ShieldCheck, Zap, ShieldAlert, MoreHorizontal, History, Check, Settings2 } from 'lucide-react'
import { useConversation, type ContextState, type ConvItem, type SessionPhase, type OutgoingAttachments, type TurnStats } from './useConversation.js'
import { SessionFlowDrawer } from './SessionFlowDrawer.js'
import { groupTurns, windowStart, type Turn } from './groupTurns.js'
import { onOpenPathPreview } from '../../lib/chatBus.js'
import { MessageItem, MsgActionsContext, MarkdownBody, ChatWorkDirContext, type MsgActions } from './items/MessageItem.js'
import { ToolSessionContext } from '../auth/index.js'
import { ReasoningItem } from './items/ReasoningItem.js'
import { ToolItem } from './items/ToolItem.js'
import { SubagentBadge } from './SubagentBadge.js'
import { TodoItem } from './items/TodoItem.js'
import { AuthRequestItem } from './items/AuthRequestItem.js'
import { PlanRequestItem } from './items/PlanRequestItem.js'
import { MemoryItem } from './items/MemoryItem.js'
import { TurnSummaryBar } from './items/TurnSummaryBar.js'
import { ProposalItem } from './items/ProposalItem.js'
import { isProposalCard } from './groupTurns.js'
import { TurnSteps } from './items/TurnSteps.js'
import { TurnElapsed, FirstAnswer } from './items/TurnTime.js'
import type { TurnTimes, SessionMeta, SubagentView, ForkTurnPreview } from '@lingshell/shared'
import { tr, tk , type ThinkingLevel , type ExecMode, capInput, type AgentView } from '@lingshell/shared'
import { SessionSwitcher, type SessionSwitcherProps } from './SessionTabs.js'
import { TABS_KEY, openTab, restoreTabs } from './sessionTabsModel.js'
import { prefillAsk } from './askPrefill.js'
import { cueOf, playCue } from '../../lib/sound.js'
import { onQuoteToChat } from '../../lib/quoteToChat.js'
import { onSendToChat, takeChatSends } from '../../lib/sendToChat.js'
import { onPalette, paletteCtx } from '../../lib/paletteBus.js'
import { conversationToMarkdown, buildSessionReport, fmtCost, USAGE_PRICES_EVENT, type UsageTotals, type UsageCurrency } from '@lingshell/shared'
import { client } from '../../client/index.js'
import { TemplatePicker } from './TemplatePicker.js'
import { RunbookPicker } from '../runbooks/index.js'
import { InputActionsMenu } from './InputActionsMenu.js'
import { BranchSwitcher } from './BranchSwitcher.js'
import { ModelChip } from './ModelPicker.js'
import type { ModelMenuProps } from './ModelMenu.js'
import { Composer } from './Composer.js'
import { PlanStepBar } from './PlanStepBar.js'
import { WorkDirPicker } from './WorkDirPicker.js'
import { UsageStrip } from './UsageStrip.js'
import { compactErrorText } from './compactError.js'
import { useModelProfiles, profileOf, displayNameOf } from '../../lib/modelProfiles.js'
import { logger } from '../../lib/logger.js'
import { AttachmentChips } from './AttachmentChips.js'
import { useAttachments } from './useAttachments.js'
import { withTermBlocks } from '../../lib/termBlock.js'
import { useToolFocus, ToolFocusContext, flashEl } from './toolFocus.js'
import { ChatRuler } from './ChatRuler.js'
import { focusToolCard } from '../terminals/index.js'
import type { MsgAttachment } from '@lingshell/shared'
import { Checkbox } from '../../components/ui/Checkbox.js'
import { useTurnChanges, TurnChangesBar } from './TurnChanges.js'
import { useTurnHostChanges, TurnHostChangesBar } from './TurnHostChanges.js'
import { buildPostmortemPrompt, isPostmortemRequest, redactSecrets } from '@lingshell/shared'
import { PostmortemSaveBar } from './PostmortemSave.js'
import { AskRequestItem } from './items/AskRequestItem.js'
import { useAtMenu, type AtPick } from './AtMenu.js'
import { ChatFind } from './ChatFind.js'
import { onChatJump, peekChatJump, clearChatJump, onChatContext, onSessionAction, takePendingSessionAction, clearPendingSessionAction } from '../../lib/chatBus.js'
import { bangCommand, shellBlockText, terminalRefText, hostRefText, sessionRefText, planCompose, pasteLine, type ComposePlan } from '@lingshell/shared'
import { getActiveTerminal } from '../../lib/activeTerminal.js'
import { isAction } from '../../lib/keybindings.js'
import { PasteConfirmDialog } from '../../components/PasteConfirm.js'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.js'
import { errMsg } from './attachments.js'
import { usePreview, PreviewPlanCard, previewPlanOfTurn } from './PreviewMode.js'
import { openUsage } from '../usage/index.js'
import { composeSkillPrompt, displaySkillPrompt, type SelectedSkill } from './skillPrompt.js'

const log = logger.scope('chat')

// 受控对话面板：会话生命周期（创建/重连/选择/phase）由 App 管，这里只按 activeSessionId 渲染对话流。
export function ChatPanel({ activeSessionId, sessions, sessionPhase, sessionTitle, seedDigest, forkPreview, seedDigestFrom, workDir, onPickWorkDir, onRename, onNew, onOpenHistory, onOpenSettings, onRetry, onBack, onFirstUserMessage, onManageTemplates, onManageRunbooks, onManageModels, onManageSkills, onOpenAgentsSettings, onContinueSession, onOpenSession }: {
  onBack?: () => void          // 错误态「返回上一个会话」（没有可回的会话时不传）
  onOpenSession?: (id: string) => Promise<void>   // 切到某会话（分叉出的新会话：刷新列表并打开）
  sessions?: SessionMeta[]     // 会话列表（标题下拉里取当前项目 / 未归类最近会话）
  activeSessionId: string
  sessionPhase: SessionPhase
  sessionTitle?: string
  seedDigest?: string          // 分叉 / 接续带过来的摘要（第一次发言时随消息发给模型）
  forkPreview?: NonNullable<SessionMeta['forkPreview']>   // 分叉带过来的最近几轮：只读气泡展示
  seedDigestFrom?: SessionMeta['digestFrom']              // 摘要来源：分叉 / 接续（卡片文案）
  workDir?: string
  onPickWorkDir?: () => void
  onRename?: (title: string) => void
  onNew?: () => void
  onOpenHistory?: () => void
  onOpenSettings?: () => void
  onRetry: () => void
  onFirstUserMessage?: (sid: string, text: string) => void
  onManageTemplates?: () => void
  onManageRunbooks?: () => void
  onManageModels?: () => void
  onManageSkills?: () => void
  onOpenAgentsSettings?: () => void
  onContinueSession?: (title: string) => Promise<{ id: string; digest: string } | undefined>   // 接续：用摘要开新会话（旧会话原样保留）
}) {
  const { items, queued, steering, withdrawSteer, withdrawQueued, busy, context, usage, stats, turnTimes, planProgress, send, regenerate, fail, interrupt, dismissContextPrompt, compactContext, takeResetSuggestion, stepLimit } = useConversation(activeSessionId, onFirstUserMessage)
  const models = useSessionModel(activeSessionId, busy, onManageModels, () => setThinkLevel(undefined))
  const turnChanges = useTurnChanges(activeSessionId, busy)   // 回合末「本轮改了 N 个文件」
  const hostChanges = useTurnHostChanges(activeSessionId)     // 回合末「本轮主机变化」
  // 标题下拉只列同归属（同一项目 / 同为未归类）的会话：其它项目的会话不在会话名下拉里混着出现
  const activeProjectKey = sessions?.find((s) => s.id === activeSessionId)?.projectId ?? null
  const scopedSessions = sessions?.filter((s) => (s.projectId ?? null) === activeProjectKey)
  const preview = usePreview(activeSessionId)                 // 预演模式（只说不做）
  const [input, setInput] = useState('')
  // 输入框草稿按会话分开：切会话不把上一条没发出去的文字（和 Skill）带过去
  const draftRef = useRef<Map<string, string>>(new Map())
  const sidRef = useRef(activeSessionId); sidRef.current = activeSessionId
  const prevSidRef = useRef(activeSessionId)
  const scrollRef = useRef<HTMLDivElement>(null)
  const taRef = useRef<HTMLTextAreaElement>(null)
  // 会话流程图弹窗（标题栏「⋯」→ 会话流程图）
  const [flowOpen, setFlowOpen] = useState(false)
  // 对话里点文件路径 → 在终端区打开文件 tab（不再弹窗）
  const [peekNote, setPeekNote] = useState('')
  const peekTimer = useRef<number | undefined>(undefined)
  const flashPeek = (msg: string) => { setPeekNote(msg); window.clearTimeout(peekTimer.current); peekTimer.current = window.setTimeout(() => setPeekNote(''), 2600) }
  useEffect(() => () => window.clearTimeout(peekTimer.current), [])   // 卸载后别再往里 setState
  useEffect(() => onOpenPathPreview((p) => {
    // 相对路径按会话工作目录解析：主进程按应用自己的 cwd 找，会报「文件不存在」
    const abs = !/^([a-zA-Z]:[\\/]|[\\/]|~)/.test(p) && workDir
      ? `${workDir.replace(/[\\/]+$/, '')}/${p.replace(/^\.\//, '')}`
      : p
    // 只支持本地文件：会话可以同时对多台主机干活，文本里的路径没有主机归属，
    // 远端路径（/etc/nginx/nginx.conf 这类）在这里点不开，提示里说明白别让人以为坏了。
    // 不存在也别弹窗：消息里的示例路径、还没创建的文件很常见，弹个错误框很吵。
    // 可编辑的文本 / 代码 / 配置直接进编辑模式；图片 / Markdown / CSV / PDF 先预览。
    const preview = /\.(md|markdown|csv|tsv|pdf|png|jpe?g|gif|webp|bmp|svg)$/i.test(abs)
    const open = () => { window.dispatchEvent(new CustomEvent('lingshell:open-file', { detail: { scope: 'local', path: abs, edit: !preview } })) }
    void client.fs.stats('local', [abs]).then((s) => {
      if (s.files > 0) open()
      else if (s.dirs > 0) flashPeek(tr('这是目录，用资源管理器打开：{p}', { p: abs }))
      else flashPeek(tr('本地没有这个文件（远端主机上的文件请在终端里查看）：{p}', { p: abs }))
    }).catch(open)
  }), [workDir])
  // 流程图里展开子代理用：打开时拉一次这个会话派过的子代理（与导出会话同源）
  const [flowSubs, setFlowSubs] = useState<SubagentView[]>([])
  useEffect(() => {
    if (!flowOpen || !activeSessionId) return
    void client.subagent.list(activeSessionId).then(setFlowSubs).catch(() => setFlowSubs([]))
  }, [flowOpen, activeSessionId])

  // ── 输入框高度：**默认一行，不记忆**。只在需要时把框上沿往上拖临时拉高，
  // 双击那道边回到一行；下次启动还是默认一行。
  const [inputH, setInputH] = useState<number | null>(null)
  const dragH = useRef<{ y: number; h: number } | null>(null)
  const onResizeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const box = e.currentTarget.parentElement?.querySelector<HTMLElement>('[data-compose-box]')
    dragH.current = { y: e.clientY, h: inputH ?? box?.getBoundingClientRect().height ?? 60 }
    // 拖动期间禁止选中文字 / 恢复光标：否则鼠标划出那条细边就会开始选文字，手感发涩
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'row-resize'
  }
  // 拖动监听挂在 window 上（不用 pointer capture）：鼠标划出细边、窗口缩放都继续跟手
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = dragH.current
      if (!d) return
      const max = Math.round(window.innerHeight * 0.7)
      setInputH(Math.max(44, Math.min(max, Math.round(d.h - (e.clientY - d.y)))))   // 往上拖变高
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

  // ── 会话标签栏：多任务在几个会话间来回切 ────────────────────────────────
  // tabs 只存 id（持久化到 localStorage），当前会话永远在里面；关闭标签不删会话。
  const [tabs, setTabs] = useState<string[]>([])
  const sessionIds = (sessions ?? []).map((s) => s.id)
  // 会话列表到齐 / 变化后恢复一次（过滤已删除的会话）
  useEffect(() => {
    if (!sessionIds.length) return
    let raw: unknown = []
    try { raw = JSON.parse(localStorage.getItem(TABS_KEY) ?? '[]') } catch { raw = [] }
    setTabs((cur) => {
      const base = cur.length ? cur : restoreTabs(raw, sessionIds, activeSessionId)
      return openTab(base, activeSessionId, activeSessionId)
    })
  }, [sessionIds.join('|'), activeSessionId])
  useEffect(() => {
    if (!tabs.length) return
    try { localStorage.setItem(TABS_KEY, JSON.stringify(tabs)) } catch { /* 存不进去不影响使用 */ }
  }, [tabs])
  // 切会话：把新会话加进标签栏，并恢复它上次的滚动位置
  const scrollMem = useRef<Map<string, number>>(new Map())
  useEffect(() => {
    setTabs((cur) => openTab(cur, activeSessionId, activeSessionId))
    const el = scrollRef.current
    if (el) el.scrollTop = scrollMem.current.get(activeSessionId) ?? el.scrollTop
  }, [activeSessionId])
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onScroll = () => { if (sidRef.current) scrollMem.current.set(sidRef.current, el.scrollTop) }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [])
  // ── 提示音：完成一种、等你处理一种（开关在设置里，见 lib/sound.ts）──────
  const prevBusy = useRef(busy)
  useEffect(() => {
    const was = prevBusy.current
    prevBusy.current = busy
    if (!was || busy) return
    // 这一轮里最后一条要是「失败」，就不算正常完成，不响
    const last = items[items.length - 1]
    const failed = !!last && last.status === 'failed'
    const cue = cueOf({ turnEnded: !failed })
    if (cue) void playCue(cue)
  }, [busy])
  // 新冒出来的授权卡 / 计划审批 / 提问卡：响「等你处理」；处理完的从集合里移除
  const awaiting = useMemo(
    () => items.filter((it) => (it.kind === 'auth_request' || it.kind === 'plan_request' || it.kind === 'ask_request') && it.status === 'in_progress').map((it) => it.itemId),
    [items],
  )
  const seenAwait = useRef<Set<string>>(new Set())
  useEffect(() => {
    const now = new Set(awaiting)
    let fresh = false
    for (const id of now) if (!seenAwait.current.has(id)) { fresh = true; break }
    for (const id of [...seenAwait.current]) if (!now.has(id)) seenAwait.current.delete(id)
    for (const id of now) seenAwait.current.add(id)
    if (fresh) void playCue('wait')
  }, [awaiting.join('|')])

  // ── 只渲染尾部窗口 ────────────────────────────────────
  // 历史重放会一次灌进几千条 item（旧会话实测 60 万条事件），全量渲染 markdown 直接卡死。
  // 窗口 = max(最新一轮, 最近 PAGE 条)，向上滚动追加一页，直到见底。
  const PAGE = 50
  const [visible, setVisible] = useState(PAGE)
  const keepHeightRef = useRef(0)
  // 用户是否贴着底部（由 scroll 事件维护）。只有贴底时窗口起点才随新内容前移；
  // 往上翻着看时冻结起点——否则顶部条目被裁掉会把内容往上顶，且起点落在轮中间时轮的 key 变化会重挂载（丢展开态）。
  const pinnedRef = useRef(true)
  const [atBottom, setAtBottom] = useState(true)   // 同 pinnedRef，供「回到底部」按钮渲染
  const startRef = useRef<{ sid: string; visible: number; idx: number } | null>(null)
  useEffect(() => { setVisible(PAGE) }, [activeSessionId])
  // 切会话：强制回到底部（不沿用上个会话的滚动位置）
  useLayoutEffect(() => {
    pinnedRef.current = true; setAtBottom(true)
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [activeSessionId])

  // items 只追加/原地替换，下标稳定 → 冻结时直接复用上次的起点下标
  const prevStart = startRef.current
  const startIdx = prevStart && prevStart.sid === activeSessionId && prevStart.visible === visible && prevStart.idx <= items.length && !pinnedRef.current
    ? prevStart.idx
    : windowStart(items, visible)
  startRef.current = { sid: activeSessionId, visible, idx: startIdx }
  const shown = useMemo(() => (startIdx === 0 ? items : items.slice(startIdx)), [items, startIdx])
  // 分组结果是下游整棵回合树的输入：每次渲染现算会逐帧新建对象，TurnBlock 无论如何都会重渲
  const turns = useMemo(() => groupTurns(shown), [shown])
  const hasMore = startIdx > 0

  // 终端紫色标记 → 滚到工具卡片（见 toolFocus.ts）
  const toolFocus = useToolFocus({
    items, sessionId: activeSessionId, startIdx, openSession: onOpenSession, scrollEl: () => scrollRef.current,
    showFrom: (n) => setVisible((v) => Math.max(v, n)), unpin: () => { pinnedRef.current = false; setAtBottom(false) },
  })
  // 「加载更早」按「提问」算而不是按条目数：一次至少多露出 EARLIER_TURNS 次提问。
  // 否则碰上大段模型输出 / 工具卡片，点一下只是把窗口往前挪几十条模型消息，页面上看着没变化。
  const EARLIER_TURNS = 2
  const loadMore = () => {
    const el = scrollRef.current
    keepHeightRef.current = el?.scrollHeight ?? 0
    setVisible((v) => {
      const from = windowStart(items, v)
      let idx = from - 1
      let need = EARLIER_TURNS
      while (idx >= 0 && need > 0) {
        if (items[idx].kind === 'user_message') need--
        idx--
      }
      const start = Math.max(0, idx + 1)          // 含最后数到的那次提问
      return Math.max(v + 1, items.length - start)   // 至少往前挪一条，免得原地踏步
    })
  }
  // 滚到顶再继续往上滚：自动加载更早的一页（不用点按钮）。scrollTop=0 时滚轮不再产生 scroll 事件，所以同时听 wheel。
  const hasMoreRef = useRef(hasMore); hasMoreRef.current = hasMore
  const loadMoreRef = useRef(loadMore); loadMoreRef.current = loadMore
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    let last = 0
    const maybeLoad = (deltaY?: number) => {
      if (!hasMoreRef.current || el.scrollTop > 2) return
      if (deltaY !== undefined && deltaY >= 0) return
      const now = Date.now()
      if (now - last < 300) return   // 一次滚轮会产生一串事件，别一口气全加载
      last = now
      loadMoreRef.current()
    }
    const onWheel = (e: WheelEvent) => { if (e.deltaY < 0) maybeLoad(e.deltaY) }
    const onScroll = () => maybeLoad()
    el.addEventListener('wheel', onWheel, { passive: true })
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => { el.removeEventListener('wheel', onWheel); el.removeEventListener('scroll', onScroll) }
  }, [])
  // 追加历史后把视口钉在原来那条消息上，否则内容长高会把用户"顶"走
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !keepHeightRef.current) return
    el.scrollTop = el.scrollHeight - keepHeightRef.current
    keepHeightRef.current = 0
  }, [visible])

  // 自动滚到底：瞬时滚动。流式时 items 每个 chunk 都变，smooth 会排队一串动画，长列表下卡顿。
  // 仅在用户本来就贴着底部时才跟随——否则往上翻历史会被新 delta 一直拽回来。
  // 贴底与否看内容变化前的 pinnedRef，而不是变化后再量距离（一次长出 >120px 会误判成"已离开底部"）。
  useEffect(() => {
    const el = scrollRef.current
    if (!el || keepHeightRef.current || !pinnedRef.current) return
    el.scrollTo({ top: el.scrollHeight })
  }, [items, queued.length, steering.length, busy])
  // 内容渲染后才长高（markdown/代码块/diff 异步排版、历史批量灌入）时 items 不再变，上面的 effect 不会再触发，
  // 首次打开/切会话会停在半截。贴底时监听内容高度变化，长高就再钉到底。
  const contentRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = scrollRef.current, content = contentRef.current
    if (!el || !content) return
    const ro = new ResizeObserver(() => { if (pinnedRef.current && !keepHeightRef.current) el.scrollTop = el.scrollHeight })
    ro.observe(content)
    return () => ro.disconnect()
  }, [])
  // 取消跟随只认用户操作（滚轮 / 拖滚动条 / 触摸 / PageUp·↑·Home）。不能靠 scroll 事件本身判断：
  // 历史重放时布局自己也会挪 scrollTop——事件晚一帧到时又灌进一批内容（离底几千 px）、窗口裁掉顶部条目、
  // 浏览器滚动锚定补偿——都曾被误判成「用户往上翻了」，首次打开 / 解锁 / 切会话停在半截。
  // 跟随中出现的非用户滚动一律钉回底部；用户滚回离底 120px 内恢复跟随。
  const userScrollUntil = useRef(0)
  const pointerDown = useRef(false)
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const mark = () => { userScrollUntil.current = Date.now() + 600 }
    // 用户一上滚就立即脱离跟随。以前要等离底超过 120px 才算，滚一格（约 100px）还在阈值内，
    // 下一帧又被钉回底部 → 表现为「滚上去又自动回来」。
    const unpin = () => { pinnedRef.current = false; setAtBottom(false) }
    const onWheel = (e: WheelEvent) => {
      mark()   // 两个方向都算用户操作：向下滚回底部时要能恢复跟随
      if (e.deltaY < 0) unpin()
    }
    const onDown = () => { pointerDown.current = true }
    const onUp = () => { if (pointerDown.current) { pointerDown.current = false; mark() } }
    const onKey = (e: KeyboardEvent) => {
      const up = ['PageUp', 'ArrowUp', 'Home']
      if (![...up, 'PageDown', 'ArrowDown', 'End'].includes(e.key)) return
      const a = document.activeElement
      if (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || a?.closest('.xterm')) return
      mark()
      if (up.includes(e.key)) unpin()
    }
    el.addEventListener('wheel', onWheel, { passive: true })
    el.addEventListener('pointerdown', onDown)
    el.addEventListener('touchmove', mark, { passive: true })
    window.addEventListener('pointerup', onUp)
    window.addEventListener('keydown', onKey)
    return () => {
      el.removeEventListener('wheel', onWheel); el.removeEventListener('pointerdown', onDown); el.removeEventListener('touchmove', mark)
      window.removeEventListener('pointerup', onUp); window.removeEventListener('keydown', onKey)
    }
  }, [])
  const trail = useRef<string[]>([])   // 最近几次贴底判断（诊断用，见下方切会话后的自检）
  const lastDist = useRef(1e9)         // 上一次的离底距离：用来判断用户是不是正在往下滚
  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const dist = Math.round(el.scrollHeight - el.scrollTop - el.clientHeight)
    const prevDist = lastDist.current
    lastDist.current = dist
    const user = pointerDown.current || Date.now() < userScrollUntil.current
    // 距离在变小 = 用户正往下滚（流式内容变长时距离变大，不会被误判）。
    // 只有往下滚才允许「离底 120px 内恢复跟随」：以前只按距离判断，上滚一格（约 100px、仍在阈值内）
    // 会被立刻重新钉住，新内容一来又拽回底部——就是「滚一下又被拉回去」。
    const goingDown = dist < prevDist - 2
    if (dist <= 120) { if (user && goingDown) pinnedRef.current = true }
    else if (user) pinnedRef.current = false
    else if (pinnedRef.current && !keepHeightRef.current) el.scrollTop = el.scrollHeight   // 布局造成的偏移：钉回底部
    trail.current = [...trail.current.slice(-7), `d=${dist} h=${el.scrollHeight} u=${user ? 1 : 0} p=${pinnedRef.current ? 1 : 0}`]
    setAtBottom(pinnedRef.current)
  }
  // 自检：切会话 / 启动 3s 后，没有用户操作却不在底部 → 记一条日志（定位「停在半截」用），并兜底钉到底
  useEffect(() => {
    trail.current = []
    const t = setTimeout(() => {
      const el = scrollRef.current
      if (!el || Date.now() < userScrollUntil.current || pointerDown.current) return
      const dist = Math.round(el.scrollHeight - el.scrollTop - el.clientHeight)
      if (dist <= 120) return
      log.warn('chat not at bottom after load', { dist, h: el.scrollHeight, pinned: pinnedRef.current, keep: keepHeightRef.current, trail: trail.current })
      if (!pinnedRef.current) return   // 用户（或误判）已取消跟随：只记录不强拉
      el.scrollTop = el.scrollHeight
    }, 3000)
    return () => clearTimeout(t)
  }, [activeSessionId])
  const toBottom = () => {
    const el = scrollRef.current
    if (!el) return
    pinnedRef.current = true; setAtBottom(true)
    el.scrollTop = el.scrollHeight
  }

  // textarea 高度：不再跟着内容自动长（改成手拖外框，见上面的 data-chat-resize + inputH）。
  // 拖高后文字区用 CSS 的 self-stretch 填满外框，内部滚动；没拖过就是正常一行高。

  // 导出当前会话：仅对话 / 完整报告（+执行记录、文件改动、授权记录），可选 HTML；文件名去掉 Windows 不允许的字符
  const exportSession = async (mode: ExportMode, redact: boolean) => {
    const title = titleOf(sessionTitle)
    const name = title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)
    // 子代理的执行轨迹一起导出：否则文件里只剩一行 spawn_subagent，中间十几步全丢
    const subagents = activeSessionId ? await client.subagent.list(activeSessionId).catch(() => []) : []
    if (mode === 'chat') { void client.system.saveTextFile(`${name}.md`, conversationToMarkdown(title, items, { redact, subagents })); return }
    const [audit, hosts] = await Promise.all([
      client.audit.listForSession(activeSessionId).catch(() => []),
      client.hosts.list().catch(() => []),
    ])
    const md = buildSessionReport({ title, items, audit, hosts, redact, subagents })
    if (mode === 'report') { void client.system.saveTextFile(`${name}-${tr('报告')}.md`, md); return }
    const { markdownToHtml } = await import('./reportHtml.js')
    void client.system.saveTextFile(`${name}-${tr('报告')}.html`, markdownToHtml(tr('会话报告：{title}', { title }), md))
  }

  // 故障复盘报告：向本会话发一条「生成复盘」指令（附执行记录时间线 / 文件改动 / 主机变化），AI 回复后在回复下方「保存为文件」
  const postmortemOff = !items.length ? tr('会话还是空的') : busy ? tr('本会话还在进行中，等这一轮结束再生成') : undefined
  const postmortem = async () => {
    if (postmortemOff || !activeSessionId) return
    const sid = activeSessionId
    const [audit, turns, hostReports, hosts, settings] = await Promise.all([
      client.audit.listForSession(sid).catch(() => []),
      client.turnChanges.list(sid).catch(() => []),
      client.hostChanges.list(sid).catch(() => []),
      client.hosts.list().catch(() => []),
      client.settings.get().catch(() => undefined),
    ])
    send(buildPostmortemPrompt({ title: sessionTitle || '会话', audit, turnChanges: turns, hostReports, hosts, redact: settings?.system?.aiRedact === false ? undefined : redactSecrets }))   // i18n-ignore 发给模型的提示词
  }
  const postmortemRef = useRef(postmortem); postmortemRef.current = postmortem
  paletteCtx.postmortemOff = postmortemOff
  useEffect(() => onPalette((c) => { if (c.type === 'postmortem') void postmortemRef.current() }), [])
  // 项目列表的会话操作菜单 → 导出 / 打开流程图（切到目标会话、历史到齐后执行）
  const exportRef = useRef(exportSession); exportRef.current = exportSession
  useEffect(() => {
    const run = (a: { sessionId: string; action: 'export-chat' | 'export-report' | 'export-html' | 'flow' }) => {
      if (a.sessionId !== activeSessionId || !items.length) return false
      if (a.action === 'flow') setFlowOpen(true)
      else void exportRef.current(a.action === 'export-chat' ? 'chat' : a.action === 'export-html' ? 'html' : 'report', true)
      clearPendingSessionAction()
      return true
    }
    const off = onSessionAction((a) => { run(a) })
    // 目标不是当前会话时，菜单点击后先切会话；这里在切过去 / 历史回放完成后补执行
    if (items.length) {
      const queued = takePendingSessionAction(activeSessionId)
      if (queued) run(queued)
    }
    return off
  }, [activeSessionId, items.length])

  // 终端里选中文本点「问 AI」→ 追加到输入框（不直接发，留给用户补一句问题），光标放到末尾
  useEffect(() => onQuoteToChat((q) => {
    setInput((prev) => (prev.trim() ? prev.trimEnd() + '\n\n' : '') + q)
    requestAnimationFrame(() => {
      const ta = taRef.current
      if (!ta) return
      ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); ta.scrollTop = ta.scrollHeight
    })
  }), [])

  const canChat = sessionPhase.phase === 'ready' && !!activeSessionId
  // 终端「让 AI 排查」：直接作为用户消息发出（会话没就绪时排着，就绪后再发），焦点给输入框；被拒就放进输入框
  const sendRef = useRef(send); sendRef.current = send
  useEffect(() => {
    if (!canChat) return
    const drain = () => {
      const texts = takeChatSends()
      if (!texts.length) return
      for (const t of texts) if (!sendRef.current(t)) setInput((prev) => (prev.trim() ? prev.trimEnd() + '\n\n' : '') + t)
      requestAnimationFrame(() => taRef.current?.focus())
    }
    drain()
    return onSendToChat(drain)
  }, [canChat, activeSessionId])
  // 命令面板选了模板 / 手册：交给输入框旁的 picker 打开（参数、目标终端照旧在 picker 里填）
  paletteCtx.chatReady = canChat
  const [tplPreset, setTplPreset] = useState<{ id: string; n: number }>()
  const [rbPreset, setRbPreset] = useState<{ id: string; n: number }>()
  useEffect(() => onPalette((c) => {
    if (c.type === 'template') setTplPreset((p) => ({ id: c.id, n: (p?.n ?? 0) + 1 }))
    else if (c.type === 'runbook') setRbPreset((p) => ({ id: c.id, n: (p?.n ?? 0) + 1 }))
  }), [])
  // 只有真的收下了才清空输入框——被拒时留着内容，不让用户白打一遍
  // 选了 Skill（可多选）：全局 Skill 靠消息首行 `/名字` 让 dsh-tool-skill 逐个注入完整指令；
  // 项目内 / 第三方只读 Skill 的正文随消息附带（见 skillPrompt.ts）
  const [selectedSkills, setSelectedSkills] = useState<SelectedSkill[]>([])
  // 追问 / 排队消息撤回时要原样还原输入框内容与所选 Skill（项目内 Skill 正文不在气泡里展示）
  const sentDraftRef = useRef(new Map<string, { text: string; skills: SelectedSkill[] }>())
  const pickSkill = (name: string, body?: string) => {
    setSelectedSkills((prev) => {
      const i = prev.findIndex((s) => s.name === name)
      const next = body !== undefined ? { name, body } : { name }
      if (i < 0) return [...prev, next]
      if (body === undefined) return prev
      const copy = [...prev]
      copy[i] = next
      return copy
    })
    requestAnimationFrame(() => taRef.current?.focus())
  }
  const removeSkill = (name: string) => setSelectedSkills((prev) => prev.filter((s) => s.name !== name))
  const mergeSelectedSkills = (extra: SelectedSkill[]) => {
    if (!extra.length) return
    setSelectedSkills((cur) => {
      const have = new Set(cur.map((s) => s.name))
      const add = extra.filter((s) => !have.has(s.name))
      return add.length ? [...cur, ...add] : cur
    })
  }
  const takeSentDraft = (raw: string): { text: string; skills: SelectedSkill[] } => {
    const d = sentDraftRef.current.get(raw)
    if (!d) return { text: raw, skills: [] }
    sentDraftRef.current.delete(raw)
    return d
  }
  // 输入框里打 `/` 唤起 Skill 列表的逻辑已移到 Composer.tsx（只认「/ + 还没空格」）
  // 后台任务（start_background 起的）：有回合在跑、或还有任务没结束时才轮询；两边都空就完全停（不空转）
  // 注意：这里**只用于显示**，绝不参与「能不能输入」的判断 —— 输入框始终可用（追问机制）
  // 分叉进行中（正在用模型总结历史）：期间禁用所有消息操作，并在输入框上方显示进度
  const [forking, setForking] = useState<{ startedAt: number; sid: string } | null>(null)
  const [bgTasks, setBgTasks] = useState<{ jobId: string; command: string; startedAt: number; terminalId: string }[]>([])
  // 还在跑的子代理数（与后台任务一起算「还有任务没结束」：会话空闲时状态条也要显示）
  const [runningSubs, setRunningSubs] = useState(0)
  const bgPolling = busy || bgTasks.length > 0 || runningSubs > 0
  useEffect(() => {
    if (!activeSessionId) return
    let alive = true
    // 内容没变就保持同一个数组引用：否则每一轮都会触发一次整块对话重渲染，流式输出时会明显卡顿
    const same = (a: { jobId: string }[], b: { jobId: string }[]) =>
      a.length === b.length && a.every((x, i) => x.jobId === b[i].jobId)
    const tick = () => {
      void client.bg.list(activeSessionId).then((l) => { if (alive) setBgTasks((cur) => (same(cur, l) ? cur : l)) }).catch(() => { /* 会话已关：下一轮再试 */ })
      // 子代理也在跑时同样算「还有任务没结束」：之前只统计 background，子代理跑着界面上没有任何提示
      void client.subagent.list(activeSessionId).then((l) => {
        if (alive) setRunningSubs(l.filter((x) => x.status === 'running' && !x.cancelled).length)
      }).catch(() => { /* 会话已关：下一轮再试 */ })
    }
    tick()
    // **常驻轮询**（忙 2.5 秒 / 闲 5 秒）：以前只在「忙或已有任务」时轮询，短回合里起完任务
    // 立刻就结束的话，最后一次轮询可能还没看到它，busy 一变 false 就停了 —— 状态行永远不出现。
    // 只是读主进程内存表，配合上面的 same() 不会引起重渲染，没必要为这点开销牺牲正确性。
    const t = setInterval(tick, bgPolling ? 2500 : 5000)
    return () => { alive = false; clearInterval(t) }
  }, [activeSessionId, bgPolling])
  // 切会话：保存上一个会话的草稿，恢复当前会话的草稿；Skill 属于具体一条消息，不跨会话
  useEffect(() => {
    const prev = prevSidRef.current
    if (prev === activeSessionId) return
    draftRef.current.set(prev, input)
    setInput(draftRef.current.get(activeSessionId) ?? '')
    setSelectedSkills([])
    prevSidRef.current = activeSessionId
  }, [activeSessionId])
  // 附件（文件 / 目录 / 图片）：tag 栏、粘贴 / 拖入、「+」菜单的选择框都在 useAttachments 里
  // 会话级思考深度（只影响本会话；空 = 跟随模型配置里的默认值）
  const [thinkLevel, setThinkLevel] = useState<ThinkingLevel | undefined>(undefined)
  useEffect(() => {
    setThinkLevel(undefined)
    if (!activeSessionId) return
    let alive = true
    client.modelProfiles.sessionThinking(activeSessionId).then((r) => { if (alive) setThinkLevel(r.level) }, () => {})
    return () => { alive = false }
  }, [activeSessionId])
  const pickThinking = (lv?: ThinkingLevel) => {
    if (!activeSessionId) return
    setThinkLevel(lv)
    client.modelProfiles.setSessionThinking(activeSessionId, lv).catch(() => {})
  }
  // 会话级执行模式（四档）
  const [execMode, setExecMode] = useState<ExecMode>('confirm')
  useEffect(() => {
    if (!activeSessionId) return
    let alive = true
    client.safety.execMode(activeSessionId).then((m) => { if (alive) setExecMode(m) }, () => {})
    return () => { alive = false }
  }, [activeSessionId])
  const pickExecMode = (m: ExecMode) => {
    if (!activeSessionId) return
    setExecMode(m)
    client.safety.setExecMode(activeSessionId, m).catch(() => {})
  }
  // ── 会话绑定的 Agent（角色）：正文进系统提示；空 = 不绑定 ──
  const [agentId, setAgentId] = useState<string | undefined>(undefined)
  const [agentList, setAgentList] = useState<AgentView[]>([])
  useEffect(() => {
    setAgentId(undefined)
    if (!activeSessionId) return
    let alive = true
    client.agents.sessionAgent(activeSessionId).then((r) => { if (alive) setAgentId(r.agentId) }, () => {})
    return () => { alive = false }
  }, [activeSessionId])
  const loadAgents = () => { client.agents.list(workDir).then(setAgentList).catch(() => setAgentList([])) }
  useEffect(() => { loadAgents() }, [workDir])
  // 用量详情：复用「用量统计」弹窗（App 里常驻，事件驱动打开）
  const openUsagePanel = () => openUsage('session')
  // 该会话最近一次请求的快照（从 usage.jsonl 回填）：实时事件还没到时底栏也能显示 tok/s / 缓存率
  const [lastStats, setLastStats] = useState<TurnStats | null>(null)
  useEffect(() => {
    setLastStats(null)
    if (!activeSessionId) return
    let alive = true
    client.usage.lastRequest(activeSessionId).then((r) => { if (alive) setLastStats(r ? { ...r, ms: r.ms ?? 0 } : null) }, () => {})
    return () => { alive = false }
  }, [activeSessionId])
  const pickAgent = (id?: string) => {
    if (!activeSessionId) return
    setAgentId(id)
    client.agents.setSessionAgent(activeSessionId, id).catch(() => {})
  }
  const att = useAttachments(!!models.current?.multimodal, activeSessionId)
  // 消息操作：编辑后重发 / 从这里分叉 → 主进程从切点分叉出新会话并切过去；重新生成 → 本会话原地重跑最后一轮。
  // includeTurn：从 AI 回复分叉时带上这一轮（否则刚刚那一轮会被整个切掉）。
  // 分叉不再搬整段历史：新会话带「摘要 + 最近几轮」的 digest，附在该会话第一条消息上。
  // 回调经 ref 取最新闭包，context 值只随 busy / 会话变化，不带动所有消息重渲染
  // 分叉：把当前对话（含切点所在的那一轮）完整带到新会话。**不再回填输入框** —— 用户点分叉是
  // 要「换个地方继续聊」，不是「重新发这条」。「编辑后重发」已移除（语义与分叉混淆，见规划文档 F3）。
  const forkRef = useRef<(msgId: string, includeTurn?: boolean) => void>(() => {})
  forkRef.current = (msgId, includeTurn) => {
    const sid = activeSessionId
    if (forking) return   // 分叉进行中：所有分叉入口都点不动（见下面 msgActions）
    setForking({ startedAt: Date.now(), sid })
    client.agent.forkSession(sid, msgId, 'fork', { includeTurn }).then(async (r) => {
      await onOpenSession?.(r.session.id)
      const dg = (r.digest ?? '').trim()
      if (dg) pendingDigest.current.set(r.session.id, dg)   // 只带摘要的兜底路径：用户接着输入时附上
    }, (e) => fail(sid, tr('分叉失败：{msg}', { msg: String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })))
      .finally(() => setForking(null))
  }
  const regenRef = useRef(regenerate)
  regenRef.current = regenerate
  const msgActions = useMemo<MsgActions>(() => ({
    // 分叉进行中把 busy 一起置真：所有消息操作（分叉 / 重新生成 / 复制）临时禁用，
    // 避免用户连点几次分叉出好几个会话；超限会话同时禁用分叉 / 重新生成，只允许走强制拆分
    busy: busy || forking?.sid === activeSessionId || !!stepLimit,
    // includeTurn 必须透传：之前写成 (id) => forkRef.current(id)，把 AI 回复按钮传的 true 吞掉了，
    // 结果「从最后一条回复分叉」也切在这一轮之前，最后一轮整个丢失（TS 不会报：少接可选参数是合法的）
    onFork: (id, includeTurn) => forkRef.current(id, includeTurn),
    onRegenerate: (id) => regenRef.current(id),
  }), [busy, forking, activeSessionId, stepLimit])

  // queue：本轮在跑时排到本轮结束后再发（Alt+Enter），默认是在下一步前插入
  // 发送前要问「要不要用摘要开新会话」时，先把待发的状态存这里，用户选完再真正发出
  const [resetAsk, setResetAsk] = useState<{ sid: string; steps: number; compactions: number; summary: string; forced?: boolean; limit?: number } | null>(null)
  // 切换会话时收起上一会话的弹窗；超限会话就绪且空闲后自动弹一次强制拆分对话框（关闭后由横幅继续触发）
  const forcedShownRef = useRef('')
  useEffect(() => { setResetAsk(null); forcedShownRef.current = '' }, [activeSessionId])
  const forcedKey = stepLimit ? `${activeSessionId}:${stepLimit.steps}:${stepLimit.limit}` : ''
  useEffect(() => {
    if (!canChat || busy || !stepLimit) return
    if (forcedShownRef.current === forcedKey) return
    forcedShownRef.current = forcedKey
    setResetAsk({
      sid: activeSessionId, steps: stepLimit.steps, compactions: 0, summary: stepLimit.summary,
      forced: true, limit: stepLimit.limit,
    })
  }, [canChat, busy, activeSessionId, stepLimit, forcedKey])
  // 接续：新会话建好、界面切过去（canChat）之后，再把「摘要上下文 + 用户这条消息」发出去。
  // 旧会话全程不动，它的历史原样留在会话列表里。
  const pendingContinue = useRef<{ sid: string; text: string; atts?: OutgoingAttachments; skills?: SelectedSkill[] } | null>(null)
  // 分叉出来的会话：把「分叉前的上下文」（摘要 + 最近几轮）挂到该会话的第一条消息上
  const pendingDigest = useRef(new Map<string, string>())
  useEffect(() => {
    if (!canChat) return
    const p = pendingContinue.current
    if (!p || p.sid !== activeSessionId) return
    pendingContinue.current = null
    const ok = sendRef.current(composeSkillPrompt(p.text, p.skills ?? []), p.atts)
    // 没发出去（会话刚就绪又出错等）：退回输入框，别把用户这条消息丢了
    if (!ok) { setInput(p.text); setSelectedSkills(p.skills ?? []) }
  }, [canChat, activeSessionId])
  // 真正发送（原 submit 的主体）；text 用于语音口令等已算出但 state 还没渲染的草稿
  const doSend = (opts?: { queue?: boolean; text?: string }) => {
    // 分叉出来的会话：第一条消息带上「分叉前的上下文」（addContext 走 ref 镜像，紧接着 outgoing() 能读到）
    const dg = pendingDigest.current.get(activeSessionId)
    if (dg) { att.addContext('session', tr('分叉前的上下文'), dg); pendingDigest.current.delete(activeSessionId) }
    const out = att.outgoing()
    if (out === null) return   // 有图片但当前模型不支持：已提示，保留输入
    const draftText = opts?.text ?? input
    const text = withTermBlocks(draftText, att.blocks())   // 终端块拼成文本接在后面
    const payload = composeSkillPrompt(text, selectedSkills)
    const sendOpts = opts?.queue === undefined ? undefined : { queue: opts.queue }
    if (send(payload, out, sendOpts)) {
      if (selectedSkills.length) sentDraftRef.current.set(payload, { text: draftText, skills: selectedSkills })
      setInput(''); draftRef.current.delete(activeSessionId); setSelectedSkills([]); att.clear()
    }
  }
  const askForcedSplit = () => {
    if (!stepLimit) return
    setResetAsk({
      sid: activeSessionId, steps: stepLimit.steps, compactions: 0, summary: stepLimit.summary,
      forced: true, limit: stepLimit.limit,
    })
  }
  const submit = (opts?: { queue?: boolean; text?: string }) => {
    const draftText = opts?.text ?? input
    const cmd = bangCommand(draftText)
    if (cmd !== null) { void runBang(cmd); return }   // `!命令`：不发给 AI，在当前终端执行
    if (!draftText.trim() && !selectedSkills.length && !att.items.length) return
    if (att.outgoing() === null) return   // 有图片但当前模型不支持：已提示，保留输入
    // 超过步数上限（SESSION_STEP_LIMIT）：旧会话不能再继续，必须拆分新对话
    if (stepLimit) { askForcedSplit(); return }
    // 发送前才问：主进程是在压缩完成时记下的建议，那时会话正在跑、弹了也开不了
    const ask = takeResetSuggestion()
    if (ask) { setResetAsk({ ...ask, sid: activeSessionId }); return }
    doSend(opts)
  }
  // 语音句尾口令「发送」：用传入的完整草稿走统一发送校验；`!` 命令不自动执行终端
  const submitVoice = (text: string) => {
    if (!canChat) return
    if (bangCommand(text) !== null) {
      att.setHint(tr('这条消息以 ! 开头，已插入输入框，请确认后手动发送'))
      return
    }
    submit({ text })
  }

  // ── `!命令` 直通终端（参考 Gemini CLI / Claude Code 的 ! 模式）──────────
  // 走撰写栏同一套确认（危险命令 / 隐藏字符 / 多行发到生产），这里对生产终端单行也确认；执行完结果变成「终端块」标签，接着写问题再发给 AI
  const bang = bangCommand(input)
  // 上下文快到压缩阈值时提醒一次（阈值在「设置 → AI」，0 = 关闭）；点 × 只关掉当前会话的提示
  const [compactHintOff, setCompactHintOff] = useState('')
  const [warnAt, setWarnAt] = useState(90)
  useEffect(() => {
    const load = () => { client.settings.get().then((s) => setWarnAt(s.system?.contextWarnAt ?? 90), () => {}) }
    load()
    window.addEventListener('focus', load)   // 改完设置切回窗口就生效，不用重启
    return () => window.removeEventListener('focus', load)
  }, [])
  // 触发：占「压缩阈值」的百分比（阈值 60% + 提醒 90% → 窗口用到 54% 时提醒）
  const compactPct = usage?.compactAt ? Math.round((usage.inputTokens / usage.compactAt) * 100) : 0
  // 显示：占「整个上下文窗口」的百分比（用户看到的是 54%，不是 90） + 到多少会真正压缩
  const winTok = usage?.window ?? usage?.limit ?? 0
  const usedPct = winTok && usage ? Math.round((usage.inputTokens / winTok) * 100) : compactPct
  const compactAtPct = winTok && usage?.compactAt ? Math.round((usage.compactAt / winTok) * 100) : 100
  const showCompactHint = !!activeSessionId && !busy && warnAt > 0 && compactPct >= warnAt && compactPct < 100 && compactHintOff !== activeSessionId
  const [shellBusy, setShellBusy] = useState('')
  const [shellAsk, setShellAsk] = useState<{ plan: ComposePlan; tid: string; cmd: string } | null>(null)
  const execBang = async (tid: string, title: string, cmd: string) => {
    setShellBusy(title)
    const sid0 = activeSessionId
    try {
      const r = await client.chatPlus.runShell(tid, cmd, sid0)
      if (sidRef.current !== sid0) return   // 执行期间切了会话：结果别塞进新会话的输入框
      att.addContext('shell', `${cmd.replace(/\s+/g, ' ').slice(0, 48)}${tr('（退出码 {code}）', { code: r.exitCode })}`, shellBlockText({ terminal: r.terminal, command: cmd, exitCode: r.exitCode, output: r.output, truncated: r.truncated }))
      setInput((cur) => (bangCommand(cur) === cmd ? '' : cur))
      requestAnimationFrame(() => taRef.current?.focus())
    } catch (e) { att.setHint(tr('执行失败：{msg}', { msg: errMsg(e) })) } finally { setShellBusy('') }
  }
  const runBang = async (cmd: string) => {
    if (!cmd) { att.setHint(tr('在 ! 后面写要在终端执行的命令，如 !ls -la')); return }
    if (shellBusy) return
    const active = getActiveTerminal()
    const terms = await client.terminal.list().catch(() => [])
    const t = terms.find((x) => x.id === active?.id) ?? (terms.length === 1 ? terms[0] : undefined)
    if (!t) { att.setHint(tr('没有活动终端：先在右侧打开一个终端（或点一下要用的那个）')); return }
    const plan = planCompose(cmd, 'active', t.id, terms, null)
    if (!plan.sends.length) { att.setHint(tr('终端「{title}」已断开或正忙（AI 执行中），稍后再试', { title: t.title })); return }
    if (plan.confirm || plan.prod.length) { setShellAsk({ plan, tid: t.id, cmd }); return }
    void execBang(t.id, t.title, cmd)
  }

  // ── @ 引用 ───────────────────────────────────────────
  const [caret, setCaret] = useState(0)
  const onAtPick = async (p: AtPick, r: { start: number; end: number }) => {
    setInput((cur) => cur.slice(0, r.start) + cur.slice(r.end))
    setCaret(r.start)
    requestAnimationFrame(() => { const ta = taRef.current; if (ta) { ta.focus(); ta.setSelectionRange(r.start, r.start) } })
    if (p.type === 'agent') { pickAgent(p.a.id); return }
    if (p.type === 'terminal') att.addContext('terminal', p.t.title, terminalRefText(p.t.title, p.t.id))
    else if (p.type === 'host') att.addContext('host', p.h.label, hostRefText(p.h.label, p.h.id, p.h.group))
    else if (p.type === 'file') att.pickFiles()
    else {
      const sid0 = activeSessionId
      try {
        const digest = await client.chatPlus.digest(p.s.id)
        if (sidRef.current !== sid0) return   // 读取期间切了会话：片段别附到新会话
        att.addContext('session', titleOf(p.s.title), sessionRefText(p.s.title || '会话', p.when, digest))   // i18n-ignore 引用文本发给模型，标题保持原值
      } catch (e) { if (sidRef.current === sid0) att.setHint(tr('读取会话「{title}」失败：{msg}', { title: tr(p.s.title), msg: errMsg(e) })) }
    }
  }
  const atMenu = useAtMenu(input, caret, activeSessionId, (p, r) => { void onAtPick(p, r) }, agentList)
  // 按 @ 时才需要 Agent 列表（省一次启动期的扫描）
  useEffect(() => { if (atMenu.kind === 'agent') loadAgents() }, [atMenu.kind])

  // 跨会话搜索「问 AI」：检索片段作为上下文标签附上（send = 直接发出）
  const autoSend = useRef(false)
  // 上一次由面板「问 AI」自动预填的那句问题：用户没改过的话，下次点别的面板就换成新问题
  const autoAsk = useRef('')
  useEffect(() => onChatContext((p) => {
    for (const c of p.chips) att.addContext(c.ctx, c.name, c.text)
    // 预填的问题只是「初稿」：输入框空着、或末尾还停在上一次自动预填的那句（没动过）就换成这次的；
    // 用户已经自己写了字 → 换行补在下面（不冲掉用户写的内容，但问题一定带进去）。规则见 askPrefill.ts
    const q = p.text
    if (q !== undefined) {
      setInput((prev) => {
        const next = prefillAsk(prev, q, autoAsk.current)
        if (next !== prev) autoAsk.current = q
        return next
      })
    }
    if (p.send) autoSend.current = true
    // 光标放到末尾：用户一眼能看到预填的问题，直接接着改
    else requestAnimationFrame(() => {
      const ta = taRef.current
      if (!ta) return
      ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); ta.scrollTop = ta.scrollHeight
    })
  }), [])
  useEffect(() => { if (autoSend.current && canChat && att.items.length) { autoSend.current = false; submit() } })

  // ── 对话导航（Ctrl+↑ / Ctrl+↓ 在「我的提问」间跳）与会话内搜索（Ctrl+F）──────
  const rootRef = useRef<HTMLDivElement>(null)
  const [findOpen, setFindOpen] = useState(false)
  useEffect(() => { setFindOpen(false) }, [activeSessionId])
  const flash = (el: HTMLElement) => { el.removeAttribute('data-chat-flash'); void el.offsetWidth; el.setAttribute('data-chat-flash', ''); setTimeout(() => el.removeAttribute('data-chat-flash'), 1900) }
  const scrollToEl = (el: HTMLElement) => {
    const box = scrollRef.current
    if (!box) return
    pinnedRef.current = false; setAtBottom(false); userScrollUntil.current = Date.now() + 800   // 程序滚动也算用户意图：别被「贴底」拽回去
    box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 8
    flash(el)
  }
  const navMsg = (d: 1 | -1) => {
    const box = scrollRef.current
    if (!box) return
    const top = box.getBoundingClientRect().top
    const msgs = [...box.querySelectorAll<HTMLElement>('[data-item-kind="user_message"]')]
    const off = (m: HTMLElement) => m.getBoundingClientRect().top - top
    const target = d < 0 ? [...msgs].reverse().find((m) => off(m) < -4) : msgs.find((m) => off(m) > 12)
    if (target) { scrollToEl(target); return }
    if (d < 0 && hasMore) loadMore()        // 已到窗口顶：加载更早的一页，再按一次继续
    else if (d > 0) toBottom()
  }
  const navRef = useRef(navMsg); navRef.current = navMsg
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || document.querySelector('.fixed.inset-0')) return
      const t = e.target
      if (!(t === document.body || (t instanceof Node && rootRef.current?.contains(t)))) return
      if (isAction(e, 'chat.find')) {
        e.preventDefault()
        setFindOpen(true)
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('[data-chat-find] input')?.select())
      } else if (isAction(e, 'chat.prevMsg') || isAction(e, 'chat.nextMsg')) {
        e.preventDefault()
        navRef.current(isAction(e, 'chat.prevMsg') ? -1 : 1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // 搜索词命中了窗口外更早的消息：把窗口扩到最早的那条
  const onFindQuery = (q: string) => {
    const x = q.trim().toLowerCase()
    if (!x) return
    const i = items.findIndex((it) => (it.kind === 'user_message' || it.kind === 'agent_message') && it.text.toLowerCase().includes(x))
    if (i >= 0 && i < startIdx) setVisible(items.length - i + 5)
  }

  // 输入区底栏左侧：「+」菜单 + 模板 / 手册 picker（后两个是 0 宽空壳，经 preset 打开）
  const menusNode = (
    <div className="flex shrink-0">
      <InputActionsMenu workDir={workDir} canChat={canChat}
        onTemplate={(id) => setTplPreset((p) => ({ id, n: (p?.n ?? 0) + 1 }))} onRunbook={(id) => setRbPreset((p) => ({ id, n: (p?.n ?? 0) + 1 }))}
        onManageTemplates={onManageTemplates} onManageRunbooks={onManageRunbooks}
        skills={{ onPick: (n, body) => pickSkill(n, body), onManage: onManageSkills }}
        attach={{ multimodal: !!models.current?.multimodal, onFiles: att.pickFiles, onDirs: att.pickDirs, onScreenshot: (delayMs = 0) => { void client.screenshot.start(delayMs > 0 ? { delaySec: Math.max(1, Math.round(delayMs / 1000)) } : undefined).catch(() => {}) } }} />
      <TemplatePicker hideTrigger disabled={!canChat} onManage={onManageTemplates} preset={tplPreset}
        onPick={(t) => { setInput(capInput(t).value); requestAnimationFrame(() => taRef.current?.focus()) }} />
      <RunbookPicker hideTrigger disabled={!canChat} onManage={onManageRunbooks} onRun={(p) => { if (!send(p)) setInput(p) }} preset={rbPreset} />
    </div>
  )
  // 上下文快到压缩阈值：提醒一次，可立即压缩或关掉本会话的提示（随输入区渲染）
  const compactHintNode = showCompactHint ? (
    <div data-compact-hint className="mx-3 mb-1 flex items-center gap-2 rounded-md border border-[color:color-mix(in_srgb,var(--color-warn)_40%,transparent)] bg-[color:color-mix(in_srgb,var(--color-warn)_10%,transparent)] px-2 py-1 text-[11.5px]">
      <span className="min-w-0 flex-1 text-[var(--color-text-secondary)]">{tr('上下文已用 {used}%，到 {at}% 会自动压缩。', { used: usedPct, at: compactAtPct })}</span>
      <button onClick={() => { setCompactHintOff(activeSessionId); void compactContext().catch(() => {}) }} disabled={busy}
        className="shrink-0 rounded bg-[var(--color-accent)] px-2 py-0.5 text-[11px] text-[var(--color-bg-base)] disabled:opacity-40">{tr('立即压缩')}</button>
      <button onClick={() => setCompactHintOff(activeSessionId)} title={tr('本会话不再提示')}
        className="shrink-0 text-[var(--color-text-muted)] transition-colors hover:text-[var(--color-text-primary)]"><X className="h-3 w-3" /></button>
    </div>
  ) : null

  // 对话区标尺（ChatRuler）：已渲染的「我的提问」
  const userMsgs = useMemo(() => items.slice(startIdx).filter((it) => it.kind === 'user_message').map((it) => ({ itemId: it.itemId, text: displaySkillPrompt(it.text) })), [items, startIdx])

  // ── 跨会话搜索结果点击：切到会话后等历史回放到了，滚到命中的那条（在折叠的执行过程里就滚到本轮提问）──
  const [jumpTick, setJumpTick] = useState(0)
  useEffect(() => onChatJump(() => setJumpTick((n) => n + 1)), [])
  useEffect(() => {
    const j = peekChatJump(activeSessionId)
    if (!j || !items.length) return
    if (!j.itemId) { clearChatJump(); return }
    const idx = items.findIndex((it) => it.itemId === j.itemId || it.msgId === j.itemId)
    if (idx < 0) return   // 还没回放到，等下次 items 变化（请求 10 秒后作废）
    if (idx < startIdx) { setVisible(items.length - idx + 5); return }
    clearChatJump()
    // 命中的是命令（工具卡片，在折叠的「执行过程」里）：交给 toolFocus，展开执行过程、滚到卡片并闪一下（同终端紫色标记）
    if (items[idx].kind === 'tool_call') { focusToolCard({ sessionId: activeSessionId, callId: items[idx].itemId }); return }
    let u = idx
    while (u > 0 && items[u].kind !== 'user_message') u--
    const sel = (id: string) => scrollRef.current?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(id)}"]`)
    // 等本次渲染落地再滚（不用 rAF：窗口被遮挡时 rAF 会暂停）
    setTimeout(() => { const el = sel(items[idx].itemId) ?? sel(items[u].itemId); if (el) { scrollToEl(el); flashEl(el) } }, 30)
  }, [items, activeSessionId, jumpTick, startIdx])

  return (
    // tabIndex=-1：点对话区能拿到焦点，Ctrl+F / Ctrl+↑↓ 据此判断「焦点在对话区」
    <div ref={rootRef} tabIndex={-1} data-chat-root className="relative flex h-full flex-col bg-[var(--color-bg-panel)] outline-none">
      {/* 初始化覆盖层 */}
      {sessionPhase.phase !== 'ready' && <Overlay phase={sessionPhase} onOpenSettings={onOpenSettings} onRetry={onRetry} onNew={onNew} onBack={onBack} onOpenHistory={onOpenHistory} />}

      {/* 会话 header */}
      <SessionHeader hasSession={!!activeSessionId} sessionId={activeSessionId} busy={busy} onExport={items.length ? exportSession : undefined}
        onFlow={activeSessionId && items.length ? () => setFlowOpen(true) : undefined}
        postmortem={{ off: postmortemOff ?? (canChat ? undefined : tr('AI 会话未就绪')), run: () => void postmortem() }} title={sessionTitle ?? ''} workDir={workDir} onRename={onRename} onNew={onNew}
        switcher={scopedSessions?.length ? {
          sessions: scopedSessions,
          activeId: activeSessionId,
          activeBusy: busy,
          activeAttention: sessionPhase.phase === 'error' ? 'failed' as const : undefined,
          onSwitch: (id: string) => { void onOpenSession?.(id) },
          onNew,
          onOpenHistory,
        } : undefined} />

      {/* 会话流程图：标题栏「⋯」里点开，按轮次展示 提问+chips → 工具/文字 → 产物 */}
      {flowOpen && activeSessionId && (
        <SessionFlowDrawer
          items={items.map((it) => ({
            id: it.itemId, turnId: it.turnId, kind: it.kind, status: it.status, text: it.text,
            tool: it.tool ? { name: it.tool.name, input: it.tool.input, output: it.tool.output } : undefined,
            at: it.at, callAt: it.callAt,
            // 用户消息带的附件 / 引用 → 流程图里的 chip 节点（文件、图片、终端、其它上下文）
            chips: it.attachments?.map((a) => ({
              kind: a.kind === 'file' || a.kind === 'dir' ? 'file' as const
                : a.kind === 'image' ? 'image' as const
                  : a.ctx === 'terminal' ? 'terminal' as const
                    : a.ctx === 'host' ? 'terminal' as const
                      : 'other' as const,
              label: a.name,
              ref: a.path ?? a.imageId ?? undefined,
            })),
          }))}
          title={sessionTitle} subagents={flowSubs} onClose={() => setFlowOpen(false)} />
      )}

      {/* 点对话里的文件路径 → 在终端区打开文件 tab（可编辑的进编辑模式，图片/md/csv/pdf 先预览） */}

      {peekNote && (
        <div className="pointer-events-none fixed left-1/2 top-14 z-[70] -translate-x-1/2 rounded-md border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] px-3 py-1.5 text-[12px] text-[var(--color-text-secondary)] shadow-lg">
          {peekNote}
        </div>
      )}

      {/* 时间线：按轮分组，中间步骤收进【执行过程】容器，用户消息+最终回复留容器外 */}
      <div className="relative flex min-h-0 flex-1 flex-col">
      {findOpen && <ChatFind root={contentRef} tick={`${items.length}:${startIdx}:${items.at(-1)?.text.length ?? 0}`} onQuery={onFindQuery}
        onClose={() => { setFindOpen(false); rootRef.current?.focus() }} />}
      <ChatRuler scrollRef={scrollRef} contentRef={contentRef} msgs={userMsgs} onGo={scrollToEl} />
      <div ref={scrollRef} data-onboarding="chat-messages" onScroll={onScroll} className="flex-1 overflow-y-auto py-2">
       {/* 空会话时撑满高度，欢迎页才能上下居中 */}
       <div ref={contentRef} className={items.length === 0 ? 'h-full' : undefined}>
        <ChatWorkDirContext.Provider value={workDir}>
        {seedDigest && <SeedHistoryCard digest={seedDigest} from={seedDigestFrom} />}
        {!!forkPreview?.length && <ForkHistoryPreview turns={forkPreview} />}
        {items.length === 0 && sessionPhase.phase === 'ready' && !seedDigest && !forkPreview?.length && (
          <EmptyState onPick={(text) => setInput(text)} />
        )}
        {hasMore && (
          <div className="flex justify-center py-2">
            <button onClick={loadMore}
              className="flex items-center gap-1 rounded-md border border-[var(--color-border-subtle)] px-2.5 py-1 text-[11px] text-[var(--color-text-muted)] transition-colors hover:border-[color:color-mix(in_srgb,var(--color-accent)_50%,transparent)] hover:text-[var(--color-text-secondary)]">
              <ChevronUp className="h-3 w-3" />{tr('加载更早的消息（还有 {n} 次提问）', { n: items.slice(0, startIdx).filter((x) => x.kind === 'user_message').length })}
            </button>
          </div>
        )}
        <MsgActionsContext.Provider value={msgActions}><ToolSessionContext.Provider value={activeSessionId || null}><ToolFocusContext.Provider value={toolFocus}>
        {(() => {
          return turns.map((turn, i) => {
            // 中途追问把同一轮分成了几组：本轮的耗时 / 改动条等只挂在最后一组
            if (turn.turnId && turns[i + 1]?.turnId === turn.turnId) return <TurnBlock key={turn.key} turn={turn} active={false} last={false} />
            const fc = turn.turnId && !(busy && i === turns.length - 1) ? turnChanges.changes.get(turn.turnId) : undefined
            const hc = turn.turnId && !(busy && i === turns.length - 1) ? hostChanges.get(turn.turnId) : undefined
            // 「生成复盘」那一轮结束后：最后一条 AI 回复下方「保存为文件」
            const pm = isPostmortemRequest(turn.userMsg?.text) && !(busy && i === turns.length - 1) ? turn.final.filter((x) => x.kind === 'agent_message' && x.text.trim()).at(-1)?.text : undefined
            // 预演模式：最后一轮回复末尾的「方案步骤」（可勾选执行）
            const pv = i === turns.length - 1 && !busy ? previewPlanOfTurn(turn, preview.on) : undefined
            // 记忆卡提议会被提到 final 前面，模型写在工具调用前的总结被折进【执行过程】。
            // final 里没有文字、但有记忆卡时，把那条总结补到回合末（纯 UI 复现，不请求模型）
            const hasFinalText = turn.final.some((x) => x.kind === 'agent_message' && x.text.trim())
            const sum = !hasFinalText && turn.final.some((x) => x.kind === 'host_note')
              ? turn.steps.filter((x) => x.kind === 'agent_message' && x.text.trim()).at(-1)?.text
              : undefined
            // 追问开头的这一组：本轮的「开始回答」时间早于追问，不显示（只留结束时间）
            const tt = turn.turnId ? turnTimes?.get(turn.turnId) : undefined
            return <TurnBlock key={turn.key} turn={turn} active={busy && i === turns.length - 1} last={i === turns.length - 1} times={turn.userMsg?.steered && tt ? { endedAt: tt.endedAt } : tt}
              end={(fc || hc || pm || pv || sum) && <>{pm && <PostmortemSaveBar text={pm} title={titleOf(sessionTitle)} />}{fc && <TurnChangesBar sessionId={activeSessionId} data={fc} onChanged={turnChanges.refresh} />}{hc && <TurnHostChangesBar data={hc} />}{pv && <PreviewPlanCard key={turn.key} sessionId={activeSessionId} plan={pv} busy={busy} onSend={send} />}{sum && <TurnSummaryBar text={sum} />}</>} />
          })
        })()}
        </ToolFocusContext.Provider></ToolSessionContext.Provider></MsgActionsContext.Provider>
        {busy && <WorkingIndicator bg={bgTasks.length + runningSubs} />}
        {forking?.sid === activeSessionId && <ForkProgress startedAt={forking.startedAt} />}
        {!busy && bgTasks.length + runningSubs > 0 && <RunningTasksIndicator n={bgTasks.length + runningSubs} onStop={() => {
          // 先清显示，再让主进程停（登记同步清掉、杀进程 / 取消在后台跑，不会卡）
          setBgTasks([])
          setRunningSubs(0)
          void client.subagent.cancel(activeSessionId).catch(() => {})
          void client.bg.cancel(activeSessionId).catch(() => {})
        }} />}
        {/* 待发送：本轮进行中补发的消息，不进时间线（否则本轮后续步骤会被归到它名下），真正发出时才入 items */}
        {steering.length > 0 && <SteeringMessages items={steering} authWaiting={busy && items.some((x) => (x.kind === 'auth_request' || x.kind === 'plan_request' || x.kind === 'ask_request') && x.status === 'in_progress')}
          onWithdraw={(k) => void withdrawSteer(k).then((r) => {
            if (!r) return
            const d = takeSentDraft(r.text)
            setInput((v) => (v.trim() ? `${v}
${d.text}` : d.text))
            mergeSelectedSkills(d.skills)
            taRef.current?.focus()
          })} />}
        {queued.length > 0 && <QueuedMessages texts={queued} onWithdraw={(i) => {
          const item = withdrawQueued(i)
          if (!item) return
          const d = takeSentDraft(item.text)
          setInput((cur) => (cur.trim() ? `${cur.trimEnd()}\n\n${d.text}` : d.text))
          mergeSelectedSkills(d.skills)
        }} />}
        </ChatWorkDirContext.Provider>
       </div>
      </div>
      {/* 离开底部时显示「回到底部」。加载 / 出错遮罩也要盖住它（同一个 z-10 时按钮在 DOM 更靠后会压上去） */}
      {!atBottom && sessionPhase.phase === 'ready' && (
        <button onClick={toBottom} title={tr('回到底部')}
          className="absolute bottom-3 right-4 z-10 flex h-8 w-8 items-center justify-center rounded-full border border-[var(--color-border-default)] bg-[var(--color-bg-raised)] text-[var(--color-text-secondary)] shadow-lg transition-colors hover:border-[color:color-mix(in_srgb,var(--color-accent)_60%,transparent)] hover:text-[var(--color-accent)]">
          <ArrowDown className="h-4 w-4" />
        </button>
      )}
      </div>

      {/* 上下文超线：横幅常驻（收起弹窗后仍在），弹窗问是否重置 */}
      {context && <ContextBanner state={context} onDismiss={dismissContextPrompt} />}
      {/* 该开新会话的提示改到「发送前」问：主进程在压缩完成时记下，用户真要发消息时才弹（见 submit / resetAsk） */}
      {resetAsk && resetAsk.sid === activeSessionId && (
        <ContextResetDialog busy={busy} steps={resetAsk.steps} compactions={resetAsk.compactions}
          forced={resetAsk.forced} limit={resetAsk.limit}
          onCancel={() => {
            const forced = !!resetAsk.forced
            setResetAsk(null)
            if (!forced) doSend()
          }}
          onReset={() => {
            setResetAsk(null)
            // 旧对话原样留在会话列表里；新会话带过去的是「模型写的详细摘要 + 最近几轮原文」，
            // 记在新会话 meta 上，由主进程在你第一条消息时挂上（这里不用自己拼，免得带两遍）。
            const from = titleOf(sessionTitle)
            const out = att.outgoing()
            if (out === null) return   // 有图片但当前模型不支持：已提示，保留输入
            const text = withTermBlocks(input, att.blocks())
            const skillsN = selectedSkills
            void onContinueSession?.(tr('{title}（接续）', { title: from })).then((r) => {
              if (!r) return   // 建失败：旧会话和历史都没动，这条消息还在输入框里
              pendingContinue.current = { sid: r.id, text, skills: skillsN, atts: out }
              setInput(''); draftRef.current.delete(activeSessionId); setSelectedSkills([]); att.clear()
            })
          }} />
      )}

      {stepLimit && canChat && (
        <div data-step-limit-banner className="flex items-center gap-2 border-t border-[color:color-mix(in_srgb,var(--color-danger)_35%,transparent)] bg-[color:color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-3 py-1.5 text-[11.5px] text-[var(--color-text-secondary)]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--color-danger)]" />
          <span className="min-w-0 flex-1">{tr('本会话已执行 {steps} 步，超过 {limit} 步上限。请拆分新对话后继续（旧会话历史会保留）。', { steps: stepLimit.steps, limit: stepLimit.limit })}</span>
          <button data-step-limit-split onClick={askForcedSplit} disabled={busy}
            title={busy ? tr('本会话还在执行，结束后才能拆分新对话') : undefined}
            className="shrink-0 rounded-md bg-[var(--color-accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-bg-base)] transition-colors hover:bg-[var(--color-accent-dim)] disabled:pointer-events-none disabled:opacity-40">
            {tr('拆分新对话')}
          </button>
        </div>
      )}

      {/* 输入区：草稿框 + 底部工具栏（+ 菜单 / 模型 / 性能指标 / 执行模式 / 发送）；计划进度条在输入区顶部（边框线下方） */}
      <Composer
        // 只显示进行中的计划：完成后（status=done）不再挂在输入框上方，切换回来也不会再冒出来
        topSlot={planProgress?.status === 'active' ? <PlanStepBar progress={planProgress} /> : null}
        sessionKey={activeSessionId}
        input={input} onInput={setInput} taRef={taRef} onCaret={setCaret}
        canChat={canChat} busy={busy} bang={bang} skills={selectedSkills}
        onPickSkill={(name) => pickSkill(name)}
        onRemoveSkill={removeSkill}
        att={att} atMenu={atMenu} preview={preview} noImage={!models.current?.multimodal}
        compactHint={compactHintNode} shellBusy={shellBusy || undefined} inputH={inputH ?? undefined}
        onResizeDown={onResizeDown} resetInputH={resetInputH}
        submit={submit} onVoiceSubmit={submitVoice} interrupt={interrupt}
        showSend={!busy || !!input.trim() || selectedSkills.length > 0 || att.items.length > 0}
        menus={<>{menusNode}<WorkDirPicker workDir={workDir} disabled={!activeSessionId} onPick={() => onPickWorkDir?.()} /><AgentPicker list={agentList} current={agentId} disabled={!canChat} onPick={(id) => pickAgent(id)} onManage={onOpenAgentsSettings} /></>}
        model={canChat && models.current
          ? <ModelChip profile={models.current} pending={models.pending} profiles={models.profiles} defaultId={models.defaultId}
            thinking={thinkLevel} note={models.note} onPick={models.onPick} onPickThinking={pickThinking} onManage={models.onManage}
            onViewUsage={() => openUsagePanel()} />
          : null}
        usage={activeSessionId ? <UsageChip sessionId={activeSessionId} usage={usage} stats={stats ?? lastStats ?? undefined} busy={busy} onCompact={compactContext} /> : null}
        mode={activeSessionId ? <ModeChip mode={execMode} onPick={pickExecMode} onTogglePreview={() => preview.set(!preview.on)} /> : null}
      />
      {/* `!命令` 的确认：与撰写栏 / 终端粘贴同一个确认框（危险行标红、隐藏字符显示占位） */}
      <PasteConfirmDialog open={!!shellAsk} title={shellAsk?.plan.hidden ? tr('命令含隐藏字符') : shellAsk?.plan.prod.length ? tr('在生产终端执行') : tr('dialog|危险命令确认')} confirmText={tr('确认执行')}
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

/** 底栏的 Agent（角色）下拉：与 @ 菜单同一份数据、同一个切换动作；顺序在模型之前 */
function AgentPicker({ list, current, disabled, onPick, onManage }: {
  list: AgentView[]
  current?: string
  disabled?: boolean
  onPick: (id: string) => void
  onManage?: () => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [open])
  const items = list.filter((a) => !a.error && a.enabled)
  const cur = items.find((a) => a.id === current)
  const display = (name: string) => (name === 'dev' ? tr('开发') : name === 'ops' ? tr('运维') : name)
  const label = cur ? display(cur.name) : tr('开发')
  return (
    <div ref={ref} className="relative shrink-0">
      <button disabled={disabled} onClick={() => setOpen((o) => !o)} title={tr('切换 Agent（角色）')} data-agent-picker
        className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[11.5px] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-bg-hover)] disabled:opacity-40">
        <Bot className="h-3 w-3 text-[var(--color-accent)]" />
        <span className="max-w-[92px] truncate">{label}</span>
        <ChevronUp className={`h-3 w-3 text-[var(--color-text-muted)] transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="absolute bottom-full left-0 z-40 mb-1 w-[260px] rounded-lg border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] p-1.5 shadow-2xl">
          {items.length === 0
            ? <div className="px-2.5 py-2 text-[12px] text-[var(--color-text-muted)]">{tr('没有可用的 Agent')}</div>
            : items.map((a) => (
              <button key={a.id} onClick={() => { onPick(a.id); setOpen(false) }} title={a.description}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--color-bg-hover)]">
                <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--color-text-primary)]">{display(a.name)}</span>
                {a.builtin ? <span className="shrink-0 rounded bg-[var(--color-bg-hover)] px-1 py-0.5 text-[10px] text-[var(--color-text-muted)]">{tr('内置')}</span> : null}
                {a.id === current && <Check className="h-3 w-3 shrink-0 text-[var(--color-accent)]" />}
              </button>
            ))}
          {onManage && (
            <button onClick={() => { setOpen(false); onManage() }} data-agent-manage
              className="mt-1 flex w-full items-center gap-1.5 border-t border-[var(--color-border-subtle)] px-2.5 pb-1 pt-2 text-[11.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-accent)]">
              <Settings2 className="h-3.5 w-3.5" />{tr('管理 Agents…')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// 上下文提示条（不阻塞对话）：正在自动压缩 / 压缩失败
function ContextBanner({ state, onDismiss }: { state: ContextState; onDismiss: () => void }) {
  if (state.stage === 'suggest') return null   // 建议开新会话走弹窗
  return (
    <div className="flex items-center gap-2 border-t border-[color:color-mix(in_srgb,var(--color-warn)_30%,transparent)] bg-[color:color-mix(in_srgb,var(--color-warn)_10%,transparent)] px-3 py-1.5 text-[11.5px] text-[var(--color-text-secondary)]">
      {state.stage === 'compacting' ? (
        <>
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin-slow text-[var(--color-warn)]" />
          <span>{state.manual ? tr('正在压缩上下文…') : tr('上下文超过阈值，正在自动压缩较早的对话…（任务会继续）')}</span>
        </>
      ) : (
        <>
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--color-warn)]" />
          <span className="min-w-0 flex-1 truncate" title={compactErrorText(state.error)}>{tr('上下文压缩失败（会话照常继续）：{error}', { error: compactErrorText(state.error) })}</span>
          <button onClick={onDismiss} title={tr('关闭')} className="shrink-0 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"><X className="h-3.5 w-3.5" /></button>
        </>
      )}
    </div>
  )
}

// 建议开新会话：会话已跑了很多步且压缩过——检查点越叠越多，细节会逐步丢失。
// 新会话由主进程带着「最近一次压缩的摘要 + 最近保留的原文」建出来（同「从这里分叉」的种子机制），
// 旧对话原样留在历史记录里，用户这条消息直接在新会话里发出。
function ContextResetDialog({ steps, compactions, busy, forced, limit = 5000, onReset, onCancel }: {
  steps: number
  compactions: number
  busy: boolean
  forced?: boolean
  limit?: number
  onReset: () => void
  onCancel: () => void
}) {
  return createPortal((
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 backdrop-blur-sm animate-fade-in">
      <div className="flex w-[520px] flex-col rounded-lg border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-2 flex items-center gap-2 text-[14px] font-semibold text-[var(--color-text-primary)]">
          <AlertTriangle className={`h-4 w-4 ${forced ? 'text-[var(--color-danger)]' : 'text-[var(--color-warn)]'}`} />
          {forced
            ? tr('本会话已执行 {steps} 步，超过 {limit} 步上限，必须拆分新对话', { steps, limit })
            : tr('会话已执行 {steps} 步、自动压缩 {n} 次，要开个新会话吗？', { steps, n: compactions })}
        </div>
        <p className="mb-3 text-[12.5px] leading-relaxed text-[var(--color-text-secondary)]">
          {forced
            ? tr('旧会话历史过长会影响性能。当前对话会原样保留在历史记录里，新会话会带上摘要和最近几轮对话，你输入的内容会直接在新会话里发出。')
            : tr('当前任务没有中断，可以继续。但压缩次数多了，较早的细节会逐步丢失。开新会话接着做：当前对话会原样保留在历史记录里（随时能点回去看），新会话会带上最近一次压缩的摘要和最近保留的对话，你这条消息直接在新会话里发出。')}
        </p>
        <div className="flex items-center justify-end gap-2">
          {busy && <span className="mr-auto text-[11.5px] text-[var(--color-warn)]">{forced ? tr('本会话还在执行，结束后才能拆分新对话') : tr('本会话还在执行，结束后才能开新会话')}</span>}
          <button onClick={onCancel} className="rounded-md border border-[var(--color-border-default)] px-4 py-1.5 text-[12.5px] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-bg-hover)]">{forced ? tr('仅查看会话') : tr('继续当前会话')}</button>
          <button disabled={busy} onClick={onReset} className="rounded-md bg-[var(--color-accent)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--color-bg-base)] transition-colors hover:bg-[var(--color-accent-dim)] disabled:pointer-events-none disabled:opacity-40">{forced ? tr('拆分新对话') : tr('开新会话接着做')}</button>
        </div>
      </div>
    </div>
  ), document.body)
}

// 一轮：用户消息 → 【执行过程】容器（中间步骤）→ 最终 AI 回复。
// steps 为空时不渲染容器（如纯问答无工具调用），避免空壳。
// AI 部分整体一个机器人头像放在最前（执行过程之前；没有执行过程就在正文前），回合内各块不再各带头像，
// 都排在头像右侧同一内容列里，看起来是一条连续的回复。
// 时间：回合头部「开始回答 HH:mm:ss」（有执行过程时放在它的标题行右侧，否则在正文上方一行）；执行过程后面是整轮耗时
// last：最后一轮——它最后一条 AI 回复上出「重新生成」（按本轮用户消息重跑）；end：回合末附加内容（改动汇总条）
function TurnBlock({ turn, active, last, times, end }: { turn: Turn; active: boolean; last: boolean; times?: TurnTimes; end?: React.ReactNode }) {
  const regenFrom = last ? turn.userMsg?.msgId : undefined
  const hasAi = turn.steps.length > 0 || turn.final.length > 0
  const focus = useContext(ToolFocusContext)   // 要定位的工具卡在本轮的执行过程里 → 展开
  const openTick = focus && turn.steps.some((s) => s.itemId === focus.callId) ? focus.n : 0
  if (turn.notice) return <SystemNotice text={turn.notice.text} />
  const first = <FirstAnswer times={times} askedAt={turn.userMsg?.at} />
  return (
    <>
      {turn.userMsg?.steered && <div data-steered className="flex justify-end px-3 pr-[46px] pt-1 text-[10.5px] text-[var(--color-text-muted)]">{tr('本轮中途追问')}</div>}
      {turn.userMsg && (turn.userMsg.text || !turn.userMsg.attachments?.length) && <TimelineItem item={turn.userMsg} />}
      {turn.userMsg?.attachments?.length ? <UserAttachments items={turn.userMsg.attachments} /> : null}
      {hasAi && (
        <div data-ai-turn className="flex pl-3">
          {/* 对齐首块顶部：执行过程按钮 4px，正文气泡 8px */}
          <div data-ai-avatar className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[color:color-mix(in_srgb,var(--color-accent)_30%,transparent)] text-[var(--color-accent)] ${turn.steps.length ? 'mt-1' : 'mt-2'}`}>
            <Bot className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0 flex-1">
            {turn.steps.length > 0 ? (
              <TurnSteps active={active} openTick={openTick} count={turn.steps.length} duration={<TurnElapsed times={times} active={active} />} extra={first}>
                {turn.steps.map((item) => <TimelineItem key={item.itemId} item={item} active={active} />)}
              </TurnSteps>
            ) : times?.firstAt && <div className="px-5 pt-1.5 leading-none">{first}</div>}
            {turn.final.map((item, i) => <TimelineItem key={item.itemId} item={item} regenFrom={i === turn.final.length - 1 ? regenFrom : undefined} turnUserMsgId={turn.userMsg?.msgId} />)}
            {end}
          </div>
        </div>
      )}
    </>
  )
}

// 用户消息气泡下方的附件（右对齐到气泡下沿，点击可查看；打不开时在下面给一行原因）
function UserAttachments({ items }: { items: MsgAttachment[] }) {
  const [err, setErr] = useState('')
  return (
    <div data-user-attachments className="flex flex-col items-end px-3 pb-1 pr-[46px]">
      <AttachmentChips items={items} onError={setErr} className="justify-end" />
      {err && <div className="mt-1 text-[11px] text-[var(--color-warn)]">{err}</div>}
    </div>
  )
}

// 按 item.kind 路由到对应卡片。外包一层带 id / 类型的 div：Ctrl+↑↓ 找「我的提问」、跨会话搜索跳到命中那条都按它定位
const TimelineItem = memo(function TimelineItem(props: { item: ConvItem; active?: boolean; regenFrom?: string; turnUserMsgId?: string }) {
  return <div data-item-id={props.item.itemId} data-item-kind={props.item.kind} {...(props.item.msgId ? { 'data-msg-id': props.item.msgId } : {})}><TimelineItemBody {...props} /></div>
})
function TimelineItemBody({ item, active = false, regenFrom, turnUserMsgId }: { item: ConvItem; active?: boolean; regenFrom?: string; turnUserMsgId?: string }) {
  const streaming = item.status === 'in_progress'
  switch (item.kind) {
    case 'user_message':
    case 'agent_message':
      return <MessageItem item={item} streaming={streaming && item.kind === 'agent_message'} regenFrom={regenFrom} turnUserMsgId={turnUserMsgId} />
    case 'agent_reasoning':
      return <ReasoningItem item={item} streaming={streaming} live={active} />
    case 'tool_call':
      return isProposalCard(item) ? <ProposalItem item={item} /> : <ToolItem item={item} live={active} />
    case 'todo':
      return <TodoItem item={item} />
    case 'auth_request':
      return <AuthRequestItem item={item} />
    case 'plan_request':
      return <PlanRequestItem item={item} />
    case 'host_note':
      return <MemoryItem item={item} />
    case 'ask_request':
      return <AskRequestItem item={item} />
    default:
      return <MessageItem item={item} streaming={false} />
  }
}

// 会话标题显示：默认标题（新会话）存的是中文原文，显示时翻译；空标题显示「会话」
const titleOf = (t?: string) => (t ? tr(t) : tr('会话'))

// 空会话欢迎区：图标 + 欢迎语 + 能力提示卡片（点击填入输入框引导上手）。
// 面向「开发 + 运维」：两边各放两条，别让示例全是运维。
const SUGGESTIONS = [
  { icon: Terminal, title: tk('执行终端命令'), prompt: tk('在本地终端执行 `git status`，告诉我当前仓库状态') },
  { icon: FlaskConical, title: tk('补写测试'), prompt: tk('帮我给最近改动的模块补一组单元测试，覆盖边界情况') },
  { icon: Bug, title: tk('排查问题'), prompt: tk('帮我看看这个项目最近的报错日志，定位是什么原因') },
  { icon: Server, title: tk('操作远程主机'), prompt: tk('连上我的 SSH 主机，检查磁盘使用情况和运行中的服务') },
]

// 分叉 / 接续带过来的上下文：新会话一打开就能看到「上一会话摘要 + 最近几轮原文」，
// 不用重新输入，也不会看着像空会话。它是只读文本：不触发模型，用户发下一条消息时
// 作为上下文附件一起发出去（见 doSend 里的 pendingDigest）。
function SeedHistoryCard({ digest, from }: { digest: string; from?: 'fork' | 'continue' }) {
  const [open, setOpen] = useState(false)   // 默认收起：只占一行 chip，点开才看摘要原文
  const label = from === 'continue'
    ? tr('上一会话摘要（接续时带过来的上下文）')
    : tr('上一会话摘要（分叉时带过来的上下文）')
  return (
    <div data-seed-history className="mx-3 mb-2 rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-bg-raised)]">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left">
        <Info className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]" />
        <span className="flex-1 text-[12px] text-[var(--color-text-secondary)]">{label}</span>
        <span className="shrink-0 text-[11px] text-[var(--color-text-muted)]">{open ? tr('收起') : tr('展开')}</span>
        <ChevronUp className={`h-3 w-3 shrink-0 text-[var(--color-text-muted)] transition-transform ${open ? '' : 'rotate-180'}`} />
      </button>
      {open && (
        <div className="max-h-56 overflow-auto whitespace-pre-wrap border-t border-[var(--color-border-subtle)] px-3 py-2 text-[12px] leading-relaxed text-[var(--color-text-secondary)]">{digest}</div>
      )}
    </div>
  )
}

// 分叉带过来的「最近几轮」：只读气泡（不是真实事件、不触发模型——模型看到的是上面那份摘要）。
// 默认收起成一行，点开才看原文（长对话不该一进来就占满屏）。
function ForkHistoryPreview({ turns }: { turns: ForkTurnPreview[] }) {
  const [open, setOpen] = useState(false)
  return (
    <div data-fork-history className="mx-3 mb-2 rounded-md border border-dashed border-[var(--color-border-subtle)] bg-[var(--color-bg-base)]">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left">
        <History className="h-3.5 w-3.5 shrink-0 text-[var(--color-text-muted)]" />
        <span className="flex-1 text-[12px] text-[var(--color-text-muted)]">{tr('上一会话最近几轮（会随下一条消息一起带给模型，这里只读）')}</span>
        <span className="shrink-0 text-[11px] text-[var(--color-text-muted)]">{open ? tr('收起') : tr('展开')}</span>
        <ChevronUp className={`h-3 w-3 shrink-0 text-[var(--color-text-muted)] transition-transform ${open ? '' : 'rotate-180'}`} />
      </button>
      {open && (
        <div className="max-h-72 space-y-2 overflow-auto border-t border-[var(--color-border-subtle)] px-3 py-2">
          {turns.map((t, i) => (
            <div key={i} className="flex gap-2">
              <span className={`mt-[2px] w-6 shrink-0 text-[11px] ${t.role === 'user' ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'}`}>{t.role === 'user' ? tr('你') : 'AI'}</span>
              {/* 和正常消息一样渲染 Markdown（粗体 / 代码块 / 列表），只是没有消息操作按钮 */}
              <div className="min-w-0 flex-1 text-[12px] leading-relaxed text-[var(--color-text-secondary)]">
                <MarkdownBody text={t.text} streaming={false} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function EmptyState({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center px-6">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[color:color-mix(in_srgb,var(--color-accent)_25%,transparent)] to-[color:color-mix(in_srgb,var(--color-accent)_5%,transparent)] ring-1 ring-[color:color-mix(in_srgb,var(--color-accent)_20%,transparent)]">
        <Sparkles className="h-7 w-7 text-[var(--color-accent)]" />
      </div>
      <div className="mt-4 text-[15px] font-semibold text-[var(--color-text-primary)]">{tr('开始和 AI 对话')}</div>
      <div className="mt-1.5 max-w-[280px] text-center text-[12px] leading-relaxed text-[var(--color-text-muted)]">
        {tr('它能调用工具、规划任务、操作本地和 SSH 终端。试试下面的例子，或直接输入你的问题。')}
      </div>
      <div className="mt-6 grid w-full max-w-[520px] grid-cols-2 gap-2.5">
        {SUGGESTIONS.map((s) => (
          <button key={s.title} onClick={() => onPick(tr(s.prompt))}
            className="group flex flex-col gap-1.5 rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-bg-base)] px-3.5 py-3 text-left transition-colors hover:border-[color:color-mix(in_srgb,var(--color-accent)_50%,transparent)] hover:bg-[var(--color-bg-hover)]">
            <div className="flex items-center gap-2">
              <s.icon className="h-4 w-4 shrink-0 text-[var(--color-accent)]" />
              <span className="text-[12.5px] font-medium text-[var(--color-text-primary)]">{tr(s.title)}</span>
            </div>
            <span className="line-clamp-2 text-[11px] leading-snug text-[var(--color-text-muted)]">{tr(s.prompt).replace(/`/g, '')}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

// 上下文用量：让用户自己判断何时开新会话，而不是干到一半被自动总结打断
// 本会话累计 tokens（用量统计）：每次请求后 contextUsage 变 → 重新取一次；改了单价也重取（花费跟着变）
// 头部用量小标签：「本会话累计 tokens · 上下文进度条 %」合成一个，悬停看明细，点击立即压缩上下文。
// 累计 tokens 每次请求后（contextUsage 变）重取；改了单价也重取（花费跟着变）
function UsageChip({ sessionId, usage, stats, busy, onCompact }: { sessionId: string; usage?: { inputTokens: number; limit: number; window?: number; compactAt?: number }; stats?: TurnStats; busy?: boolean; onCompact?: () => Promise<boolean> }) {
  const [t, setT] = useState<(UsageTotals & { currency: UsageCurrency }) | null>(null)
  const [priceTick, setPriceTick] = useState(0)
  // 点击标签 = 立即压缩上下文（会话空闲时才有意义；忙时 dsh 会报 busy）
  const [compacting, setCompacting] = useState(false)
  const [askCompact, setAskCompact] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string }>()
  const doCompact = () => {
    if (compacting) return
    // 本轮还在跑：控制器会排队等它结束，但界面只剩一个转圈、看不到任何解释 —— 直接让人等完再点
    if (busy) { setNote({ ok: false, text: tr('本轮还在跑，等结束再点一次压缩') }); return }
    setCompacting(true)
    setNote({ ok: true, text: tr('正在压缩上下文…') })
    const run = onCompact ? onCompact() : client.agent.compact(sessionId)
    run.then(
      (did) => {
        setNote({ ok: true, text: did ? tr('已压缩上下文（较早的对话已换成摘要，最近一轮原文保留）') : tr('没有可压缩的历史') })
        setPriceTick((n) => n + 1)   // 刷新用量显示，能看出压了多少
      },
      (e) => setNote({ ok: false, text: compactErrorText(e instanceof Error ? e.message : String(e)) }),
    ).finally(() => setCompacting(false))
  }
  useEffect(() => {
    if (!note || compacting) return   // 压缩进行中的提示常驻，不要 5 秒后消失
    const t = setTimeout(() => setNote(undefined), 5000)
    return () => clearTimeout(t)
  }, [note, compacting])
  const tick = usage?.inputTokens ?? 0
  useEffect(() => {
    const on = () => setPriceTick((n) => n + 1)
    window.addEventListener(USAGE_PRICES_EVENT, on)
    return () => window.removeEventListener(USAGE_PRICES_EVENT, on)
  }, [])
  useEffect(() => {
    setT(null)   // 切会话先清，晚到的上一个会话用量不能显示到这个会话上
    let alive = true
    client.usage.session(sessionId).then((r) => { if (alive) setT(r) }, () => { if (alive) setT(null) })
    return () => { alive = false }
  }, [sessionId, tick, priceTick])
  if (!t?.requests && !usage && !stats) return null
  // 单次调用的口径优先（用户看的是"上一次调用"）：tok/s 与缓存命中都按最近这次请求算；
  // 没有单次快照（刚开的应用 / 旧会话）时，缓存率退回会话累计
  const pct = usage && usage.window && usage.window > 0 ? Math.min(100, Math.round((usage.inputTokens / usage.window) * 100)) : undefined
  const tokPerSec = stats && stats.ms > 0 ? stats.outputTokens / (stats.ms / 1000) : undefined
  const reqTotal = stats ? stats.inputTokens + stats.cacheReadTokens : 0
  const cacheRate = stats && reqTotal > 0 ? stats.cacheReadTokens / reqTotal : undefined
  return (
    <>
      <UsageStrip
        tokPerSec={tokPerSec}
        stats={stats}
        totals={t}
        costText={t ? fmtCost(t.cost, t.currency) : undefined}
        cacheRate={cacheRate}
        ctxTokens={usage?.inputTokens}
        window={usage?.window || undefined}
        compactAt={usage?.compactAt}
        pct={pct}
        compacting={compacting}
        note={note ? (note.ok ? 'ok' : 'fail') : undefined}
        onCompact={() => setAskCompact(true)}
      />
      <ConfirmDialog open={askCompact} title={tr('压缩上下文')}
        message={tr('把较早的对话压成摘要、最近一轮原文保留，压完不能还原。现在就压？')}
        confirmText={tr('压缩')}
        onConfirm={() => { setAskCompact(false); doCompact() }}
        onCancel={() => setAskCompact(false)} />
    </>
  )
}

type SessionModel = ModelMenuProps & { pending: boolean; note?: { ok: boolean; text: string } }
// 当前会话所用模型配置 + 切换。回合进行中切换的标 pending（下一步请求起生效），回合结束（busy 变化）后重取
function useSessionModel(sessionId: string, busy: boolean, onManage?: () => void, onThinkingReset?: () => void): SessionModel {
  const mp = useModelProfiles()
  const [st, setSt] = useState<{ profileId?: string; pending: boolean }>({ pending: false })
  const [note, setNote] = useState<{ ok: boolean; text: string }>()
  const stSid = useRef(sessionId)
  useEffect(() => {
    if (!sessionId) return
    // 切会话先清掉上一个会话的模型 / pending，晚到的响应也不能覆盖新会话
    if (stSid.current !== sessionId) { stSid.current = sessionId; setSt({ pending: false }) }
    let alive = true
    client.modelProfiles.sessionModel(sessionId).then((r) => { if (alive) setSt(r) }, () => { if (alive) setSt({ pending: false }) })
    return () => { alive = false }
  }, [sessionId, busy])
  useEffect(() => { setNote(undefined) }, [sessionId])
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(undefined), 4000); return () => clearTimeout(t) }, [note])
  const onPick = (id: string) => {
    const picked = mp.profiles.find((p) => p.id === id)
    const name = picked ? displayNameOf(picked) : id
    client.modelProfiles.setSessionModel(sessionId, id)
      .then((r) => {
        setSt({ profileId: id, pending: r.pending }); setNote({ ok: true, text: r.pending ? tr('下一步请求起改用「{name}」', { name }) : tr('已切换到「{name}」', { name }) })
        // 换模型：思考等级回到「跟随新模型配置的默认」，不沿用上一个模型的选择
        void client.modelProfiles.setSessionThinking(sessionId, undefined).catch(() => {})
        onThinkingReset?.()
      })
      .catch((e) => { log.warn('switch model failed', { err: String(e) }); setNote({ ok: false, text: String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }) })
  }
  return { profiles: mp.profiles, defaultId: mp.defaultId, current: profileOf(mp, st.profileId), pending: st.pending, note, onPick, onManage }
}

// 四档执行模式选择器：一个按钮 + 展开的四个选项（当前档高亮，hover 有说明）
function ModeChip({ mode, onPick, onTogglePreview }: { mode: ExecMode; onPick: (m: ExecMode) => void; onTogglePreview?: () => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  // 点空白处 / 按 Esc 收起
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown); document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey, true) }
  }, [open])
  const meta: Record<ExecMode, { icon: typeof FlaskConical; label: string; tip: string }> = {
    preview: { icon: FlaskConical, label: tr('预演'), tip: tr('只做只读排查、把要改的列成方案，不执行任何写操作（删除与危险命令也拦）') },
    confirm: { icon: ShieldCheck, label: tr('逐条确认'), tip: tr('每条写操作都要确认；只读命令批过一次就记住。删除与危险命令同样逐条问') },
    auto: { icon: Zap, label: tr('确认一次'), tip: tr('同类操作批过一次就不再问，换主机也复用（写文件只记工作目录内的）；目录外的写、删除与危险命令仍问') },
    trust: { icon: ShieldAlert, label: tr('信任'), tip: tr('工作目录内的写和只读命令直接放行；目录外的写、会改东西的命令、删除仍要确认') },
  }
  const cur = meta[mode]
  const Icon = cur.icon
  return (
    <span ref={ref} className="relative shrink-0">
      <button data-exec-mode onClick={() => setOpen((v) => !v)} title={`${tr('执行模式：{m}', { m: cur.label })}\n${cur.tip}`}
        aria-label={tr('执行模式：{m}', { m: cur.label })} aria-expanded={open}
        className={`flex h-7 items-center gap-1 rounded-md px-1.5 text-[11px] transition-colors ${mode === 'confirm' ? 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]' : 'bg-[var(--color-accent-bg)] font-medium text-[var(--color-accent)]'}`}>
        <Icon className="h-4 w-4" />
      </button>
      {open && (
        <div className="absolute bottom-full right-0 z-50 mb-1 w-[260px] rounded-lg border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] p-1.5 shadow-2xl">
          {(Object.keys(meta) as ExecMode[]).map((m) => {
            const it = meta[m]
            const ItIcon = it.icon
            return (
              <button key={m} data-mode-pick={m} onClick={() => {
                onPick(m); setOpen(false)
                // 老接口同步：进/出预演时把 preview 开关也跟着切，保证两处状态一致
                if (onTogglePreview && ((m === 'preview') !== (mode === 'preview'))) onTogglePreview()
              }}
                className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-[var(--color-bg-hover)]">
                <ItIcon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${m === mode ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-secondary)]'}`} />
                <span className="min-w-0 flex-1">
                  <span className={`block text-[12px] ${m === mode ? 'font-medium text-[var(--color-accent)]' : 'text-[var(--color-text-primary)]'}`}>{it.label}</span>
                  <span className="block text-[11px] leading-[1.5] text-[var(--color-text-muted)]">{it.tip}</span>
                </span>
              </button>
            )
          })}
        </div>
      )}
    </span>
  )
}

function SessionHeader({ hasSession, sessionId, busy, onExport, postmortem, title, workDir, onRename, onNew, switcher, onFlow }: {
  /** 标题即会话切换触发器（点击展开当前项目最近会话） */
  switcher?: Omit<SessionSwitcherProps, 'sessions' | 'title'> & { sessions: SessionMeta[] }
  postmortem?: PostmortemAction
  hasSession: boolean
  sessionId?: string | null
  busy?: boolean   // 本轮是否在跑（子代理徽标据此刷新）
  onExport?: (mode: ExportMode, redact: boolean) => void
  title: string
  workDir?: string   // 当前会话绑定的工作目录（分支下拉用）
  onRename?: (t: string) => void
  onNew?: () => void
  onFlow?: () => void      // 打开会话流程图（标题栏「⋯」菜单里）
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  // 标题栏变窄时藏分支 tag
  const barRef = useRef<HTMLDivElement>(null)
  const [barW, setBarW] = useState(999)
  useEffect(() => {
    const el = barRef.current
    if (!el) return
    setBarW(el.clientWidth)
    const ro = new ResizeObserver(() => setBarW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const showBranchTag = barW >= 480
  const commit = () => { onRename?.(draft.trim() || title); setEditing(false) }
  return (
    <div ref={barRef} data-onboarding="session-header" className="relative z-30 flex h-10 shrink-0 items-center gap-1 border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-panel)] px-2 pl-3">
      {/* 无会话：标题区显示占位，仅保留 新建/历史 入口（其余按钮依赖会话，隐藏） */}
      {!hasSession ? (
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[12px] font-medium text-[var(--color-text-muted)]">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--color-text-muted)]" />{tr('暂无会话')}
        </span>
      ) : editing ? (
        <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === 'Enter') commit(); else if (e.key === 'Escape') setEditing(false) }}
          onBlur={commit}
          className="min-w-0 flex-1 rounded border border-[var(--color-accent)] bg-[var(--color-bg-base)] px-1.5 py-0.5 text-[12px] font-medium text-[var(--color-text-primary)] outline-none" />
      ) : (
        <div className="group flex min-w-0 flex-1 items-center gap-1.5 text-[12px] font-medium text-[var(--color-text-primary)]">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]" />
          {/* 当前分支：点击展开本地分支列表，直接切换 */}
          <BranchSwitcher workDir={workDir} visible={showBranchTag} />
          {/* 会话名本身就是切换触发器；hover 只提示完整名称（目录已在输入框旁展示） */}
          {switcher
            ? <SessionSwitcher {...switcher} title={titleOf(title)} />
            : <span className="max-w-[420px] truncate rounded px-1 py-0.5" title={titleOf(title)}>{titleOf(title)}</span>}
          {/* 编辑 / 导出 / 流程图都收进「⋯」，标题栏不再挂一排图标 */}
          {(onRename || onExport || onFlow) && (
            <MoreMenu
              onRename={onRename ? () => { setDraft(title); setEditing(true) } : undefined}
              onExport={onExport} postmortem={postmortem} onFlow={onFlow} />
          )}
        </div>
      )}
      {/* 这个会话派过子代理时，徽标固定在「+」左边（不参与标题区收缩与截断），弹窗向右对齐 */}
      {sessionId && <SubagentBadge sessionId={sessionId} live={busy} />}
      <HdrBtn title={tr('新建会话')} onClick={onNew}><Plus className="h-4 w-4" /></HdrBtn>
      {/* 历史会话 / 资源管理器 / 授权 已移到左侧活动栏（App） */}
    </div>
  )
}
type ExportMode = 'chat' | 'report' | 'html'
type PostmortemAction = { off?: string; run: () => void }   // off = 禁用原因
// 标题栏「⋯」菜单：重命名 / 导出（三种 + 故障复盘 + 脱敏开关）/ 会话流程图
function MoreMenu({ onRename, onExport, postmortem, onFlow }: {
  onRename?: () => void
  onExport?: (mode: ExportMode, redact: boolean) => void
  postmortem?: PostmortemAction
  onFlow?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [redact, setRedact] = useState(true)
  const item = 'block w-full rounded px-2 py-1 text-left hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-accent)]'
  const group = 'mt-1 border-t border-[var(--color-border-subtle)] px-2 pt-1 text-[10.5px] text-[var(--color-text-muted)]'
  const pick = (m: ExportMode) => { setOpen(false); onExport?.(m, redact) }
  return (
    <span className="relative flex shrink-0">
      <button onClick={() => setOpen((o) => !o)} title={tr('更多')} data-session-more
        className={`flex h-5 w-5 items-center justify-center rounded text-[var(--color-text-muted)] hover:text-[var(--color-accent)] ${open ? 'bg-[var(--color-bg-hover)] text-[var(--color-accent)]' : ''}`}>
        <MoreHorizontal className="h-3.5 w-3.5" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div data-session-more-menu className="absolute left-0 top-5 z-50 w-56 rounded-md border border-[var(--color-border-default)] bg-[var(--color-bg-raised)] p-1 text-[12px] font-normal text-[var(--color-text-secondary)] shadow-lg">
            {onRename && <button className={item} onClick={() => { setOpen(false); onRename() }}>{tr('重命名')}</button>}
            {onExport && (
              <>
                <div className={group}>{tr('导出会话')}</div>
                <button className={item} onClick={() => pick('chat')}>{tr('仅对话（Markdown）')}</button>
                <button className={item} onClick={() => pick('report')} title={tr('概要 + 对话 + 执行记录 + 文件改动 + 授权记录')}>{tr('完整报告（Markdown）')}</button>
                <button className={item} onClick={() => pick('html')}>{tr('完整报告（HTML）')}</button>
                {postmortem && (
                  <button className={`${item} disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-[var(--color-text-secondary)]`} disabled={!!postmortem.off}
                    onClick={() => { setOpen(false); postmortem.run() }}
                    title={postmortem.off ?? tr('由 AI 按复盘模板整理本会话；时间线取自执行记录的真实时间')}>
                    {tr('故障复盘报告（Markdown）')}
                  </button>
                )}
                <label className="mt-1 flex cursor-pointer items-center gap-1.5 border-t border-[var(--color-border-subtle)] px-2 pt-1.5 text-[11px] text-[var(--color-text-muted)]" title={tr('密码、令牌、私钥等机密会被替换掉')}>
                  <Checkbox checked={redact} onCheckedChange={setRedact} />{tr('脱敏敏感信息')}
                </label>
              </>
            )}
            {onFlow && (
              <>
                <div className={group}>{tr('查看')}</div>
                <button className={item} data-session-flow-open onClick={() => { setOpen(false); onFlow() }}>{tr('会话流程图')}</button>
              </>
            )}
          </div>
        </>
      )}
    </span>
  )
}


function HdrBtn({ title, onClick, children }: { title: string; onClick?: () => void; children: React.ReactNode }) {
  return <button title={title} onClick={onClick} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-accent)]">{children}</button>
}

// 等待插入的追问：已交给 AI，当前步骤结束后、下一次请求前送达；送达前可撤回（文字放回输入框）
// ponytail: 撤回只放回文字，附件不回填（追问很少带附件）；要回填再接 att 的恢复
function SteeringMessages({ items, authWaiting, onWithdraw }: { items: { key: string; sent: boolean; text: string }[]; authWaiting: boolean; onWithdraw: (key: string) => void }) {
  return (
    <div data-steering className="mx-3 mt-1 rounded-md border border-dashed border-[color:color-mix(in_srgb,var(--color-accent)_45%,transparent)] px-3 py-1.5">
      <div className="mb-1 flex items-center gap-1 text-[11px] text-[var(--color-text-muted)]">
        <CornerDownRight className="h-3 w-3 text-[var(--color-accent)]" />{tr('等待插入（当前步骤结束后送达，AI 接着这一轮处理）')}
      </div>
      {items.map((t) => {
        const label = displaySkillPrompt(t.text)
        return (
          <div key={t.key} data-steer-item className="flex items-center gap-2">
            <div className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--color-text-secondary)]" title={label}>{label}</div>
            <button data-steer-withdraw onClick={() => onWithdraw(t.key)} title={tr('撤回：不发了，文字放回输入框')} className="shrink-0 rounded px-1.5 text-[11px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]">{tr('撤回')}</button>
          </div>
        )
      })}
      {authWaiting && <div data-steer-auth-hint className="mt-1 text-[11px] text-[var(--color-warn)]">{tr('AI 正在等你处理上面的卡片，追问要等它处理完才送达；要阻止那条命令请直接点「拒绝」。')}</div>}
    </div>
  )
}

function QueuedMessages({ texts, onWithdraw }: { texts: string[]; onWithdraw: (i: number) => void }) {
  return (
    <div className="mx-3 mt-1 rounded-md border border-dashed border-[var(--color-border-default)] px-3 py-1.5">
      <div className="mb-1 flex items-center gap-1 text-[11px] text-[var(--color-text-muted)]">
        <Clock className="h-3 w-3" />{tr('待发送（本轮结束后依次发出，可撤回）')}
      </div>
      {texts.map((t, i) => {
        const label = displaySkillPrompt(t)
        return (
          <div key={i} className="flex items-center gap-2">
            <div className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--color-text-secondary)]" title={label}>{label}</div>
            <button onClick={() => onWithdraw(i)} title={tr('撤回：不发了，文字放回输入框')} className="shrink-0 rounded px-1.5 text-[11px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]">{tr('撤回')}</button>
          </div>
        )
      })}
    </div>
  )
}

function WorkingIndicator({ bg }: { bg: number }) {
  // 有后台任务在跑也算「正在进行」：用户看到的是会话还在做事，但输入框照常可用（纯显示，不锁任何东西）
  const text = bg > 0
    ? tr('AI 工作中… · {n} 个任务在跑', { n: bg })
    : tr('AI 工作中…')
  return (
    <div data-working-indicator className="flex items-center gap-2 px-5 py-1.5 text-[12px] text-[var(--color-text-muted)]">
      <Loader2 className="h-3 w-3 animate-spin-slow text-[var(--color-accent)]" />
      <span className="animate-pulse-dim">{text}</span>
    </div>
  )
}

/** 会话空闲但还有子代理 / 后台任务在跑：继续显示一行（否则用户以为任务已经没了），并给一个明确的停止入口 */
function RunningTasksIndicator({ n, onStop }: { n: number; onStop: () => void }) {
  return (
    <div data-working-indicator className="flex items-center gap-2 px-5 py-1.5 text-[12px] text-[var(--color-text-muted)]">
      <Loader2 className="h-3 w-3 animate-spin-slow text-[var(--color-accent)]" />
      <span>{tr('{n} 个任务在跑（完成会自动继续）', { n })}</span>
      <button data-bg-stop onClick={onStop} title={tr('停止本会话所有运行中的子代理与后台任务')}
        className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--color-danger)] transition-colors hover:bg-[color:color-mix(in_srgb,var(--color-danger)_14%,transparent)]">
        <Square className="h-2.5 w-2.5 fill-current" />{tr('停止')}
      </button>
    </div>
  )
}

/** 分叉进行中：在旧会话的输入框上方显示进度（新会话还不存在，不能切过去转圈） */
function ForkProgress({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const sec = Math.max(0, Math.round((now - startedAt) / 1000))
  const stage = sec < 3 ? tr('读取历史…') : tr('调用模型总结历史…')
  return (
    <div data-fork-progress className="flex items-center gap-2 px-5 py-1.5 text-[12px] text-[var(--color-text-muted)]">
      <Loader2 className="h-3 w-3 animate-spin-slow text-[var(--color-accent)]" />
      <span>{tr('正在分叉：{stage}', { stage })}</span>
      <span className="tabular-nums text-[var(--color-text-muted)]">{sec}s</span>
      <span className="text-[11px] text-[var(--color-text-muted)]">· {tr('期间消息操作已暂时禁用')}</span>
    </div>
  )
}

// 系统提示：居中的一行说明，不挂在 AI 回合下，也不是错误气泡
function SystemNotice({ text }: { text: string }) {
  return (
    <div data-system-notice className="mx-4 my-2 flex items-start gap-2 rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-bg-base)] px-3 py-2 text-[12px] leading-relaxed text-[var(--color-text-secondary)]">
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]" />
      <span className="min-w-0 break-all">{text}</span>
    </div>
  )
}

// 覆盖层从 header 下面开始（top-10 = header 高度）：出错/加载时「新建会话」「历史会话」等入口仍可点，不会把人困住
function Overlay({ phase, onOpenSettings, onRetry, onNew, onBack, onOpenHistory }: { phase: { phase: string; message?: string; note?: string }; onOpenSettings?: () => void; onRetry: () => void; onNew?: () => void; onBack?: () => void; onOpenHistory?: () => void }) {
  const btn = 'rounded-md border border-[var(--color-border-default)] px-3 py-1.5 text-[12px] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-bg-hover)]'
  // 等模型总结上一会话时给个秒数：慢模型可能要一两分钟，不给反馈看着像卡死
  const note = phase.phase === 'starting' ? phase.note : undefined
  const [waited, setWaited] = useState(0)
  useEffect(() => {
    if (!note) return
    setWaited(0)
    const t = setInterval(() => setWaited((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [note])
  return (
    <div className="absolute inset-x-0 bottom-0 top-10 z-30 flex flex-col items-center justify-center bg-[color:color-mix(in_srgb,var(--color-bg-panel)_95%,transparent)] backdrop-blur-sm">
      {phase.phase === 'starting' && (
        <>
          <Loader2 className="h-7 w-7 animate-spin-slow text-[var(--color-accent)]" />
          <div className="mt-3.5 text-[13px] text-[var(--color-text-primary)]">{note ? tr('正在准备新会话…') : tr('正在加载会话…')}</div>
          <div className="mt-1 max-w-[420px] px-6 text-center text-[11px] leading-relaxed text-[var(--color-text-muted)]">
            {note ? <>{note}{waited > 0 ? ` · ${waited}s` : ''}</> : tr('读取对话历史并连接终端工具')}
          </div>
        </>
      )}
      {phase.phase === 'no-key' && (
        <>
          <KeyRound className="h-7 w-7 text-[var(--color-warn)]" />
          <div className="mt-3 text-[13px] text-[var(--color-text-primary)]">{tr('还没配置 API Key')}</div>
          <button onClick={onOpenSettings} className="mt-4 rounded-md border border-transparent bg-[var(--color-accent)] px-4 py-1.5 text-[12px] font-medium text-[var(--color-bg-base)] transition-colors hover:bg-[var(--color-accent-dim)]">{tr('打开设置')}</button>
        </>
      )}
      {phase.phase === 'error' && (
        <>
          <AlertTriangle className="h-7 w-7 text-[var(--color-danger)]" />
          <div className="mt-3 max-w-xs px-4 text-center text-[12px] text-[var(--color-danger)]">{phase.message}</div>
          <div className="mt-4 flex flex-wrap justify-center gap-2 px-4">
            <button onClick={onRetry} className={btn}>{tr('重试')}</button>
            {onNew && <button onClick={onNew} className={btn}>{tr('新建会话')}</button>}
            {onBack && <button onClick={onBack} className={btn}>{tr('返回上一个会话')}</button>}
            {onOpenHistory && <button onClick={onOpenHistory} className={btn}>{tr('全部会话')}</button>}
          </div>
        </>
      )}
    </div>
  )
}
