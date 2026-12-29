import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FolderTree, ShieldCheck, GitBranch, Database, Table2, Code2, ClipboardCheck } from 'lucide-react'
import { ActivityBar, ActBtn, ActSep } from './components/ActivityBar.js'
import { ChatPanel, errToPhase, logSessionFailure, needsApiKeySetup } from './features/chat/index.js'
import { SessionDrawer } from './features/sessions/index.js'
import { AuthDrawer } from './features/auth/index.js'
import { ExplorerDrawer } from './features/explorer/index.js'
import { getLastDir, validLastDir } from './features/explorer/index.js'
import { UploadDialog } from './features/explorer/index.js'
import { DirSyncDialog } from './features/explorer/index.js'
import { UsageModal } from './features/usage/index.js'
import { openUsage } from './features/usage/index.js'
import { ConfirmDialog } from './features/common/index.js'
import { TransferToast } from './features/transfer/index.js'
import { TerminalView } from './features/terminals/index.js'
import { HostKeyDialogs } from './features/terminals/index.js'
import { SshUrlHandler } from './features/terminals/index.js'
import { SettingsModal, type SettingsTab, type SettingsFocus } from './features/settings/index.js'
import { TitleBar } from './features/shell/index.js'
import { CommandPalette, isPaletteKey } from './features/shell/index.js'
import { HelpModal, isHelpKey } from './features/help/index.js'
import type { HelpTarget } from './features/help/index.js'
import { HostPanel, type HostPanelTab } from './features/hosts/index.js'
import { SessionProvider, useSession } from './lib/sessionContext.js'
import { useResizable } from './lib/useResizable.js'
import { isAction, loadKeybindings } from './lib/keybindings.js'
import { closePalette, paletteCtx, paletteSend } from './lib/paletteBus.js'
import { onSendToChat, onSendToNewChat, takeNewChatSend, sendToChat } from './lib/sendToChat.js'
import { attachPathsToChat } from './lib/localPaths.js'
import { quoteToChat } from './lib/quoteToChat.js'
import { pushChatContext } from './lib/chatBus.js'
import type { SessionPhase } from './features/chat/index.js'
import { tr, type ExternalPlatformInfo, type ProjectPatch, type ProjectView, type SessionMeta, type TerminalInfo } from '@lingshell/shared'
import { client } from './client/index.js'
import { noteSessionEvent } from './lib/sessionStates.js'
import { loadTermPrefs } from './lib/termPrefs.js'
import { loadTermPanelOpen, saveTermPanelOpen } from './lib/termPanelPrefs.js'
import { logger } from './lib/logger.js'
import { BookMarked } from 'lucide-react'
import { MemoryModal } from './features/memory/index.js'
import { openMemory } from './features/memory/index.js'
import { DashboardModal } from './features/dashboard/index.js'
import { closeDashboard, openDashboard } from './features/dashboard/index.js'
import { RunbookViewModal } from './features/runbooks/index.js'
import { ComplianceBatchModal } from './features/hostcheck/index.js'
import { DeployReviewModal, openDeployReview } from './features/deployReview/index.js'
import { GitDrawer } from './features/git/index.js'
import { DatabaseDrawer } from './features/database/index.js'
import { pickAndOpenTable } from './features/table/index.js'
import { onLeftDrawer } from './lib/leftDrawerBus.js'
import { getActiveTerminal } from './lib/activeTerminal.js'
import { RUNBOOK_VIEW_EVENT } from './features/runbooks/index.js'
import { COMPLIANCE_BATCH_EVENT } from './features/hostcheck/index.js'
import { TrayBridge } from './features/shell/index.js'
import { OnboardingGuide, ONBOARDING_VERSION, guideDrawerClose, guideDrawerStep, type GuideDrawer } from './features/onboarding/index.js'
import { ProjectList, ProjectDialog, ProjectOverview } from './features/projects/index.js'
import {
  SessionSourceTabs, ExternalSessionList, ExternalChatPanel, NATIVE_SOURCE, EXTERNAL_PLATFORMS_EVENT,
} from './features/clients/index.js'
import { FolderKanban } from 'lucide-react'

const MIN_PANE = 500          // 会话面板/终端各自最小宽度
const DEFAULT_CHAT_WIDTH = 560 // 会话面板默认宽度（未持久化时）

const log = logger.scope('app')

export function App() {
  return (
    <SessionProvider>
      <AppShell />
    </SessionProvider>
  )
}

// 会话生命周期 + 三栏布局。放 SessionProvider 内以便用 useSession 同步活动会话给授权弹窗。
function AppShell() {
  const { setSessionId: setCtxSession } = useSession()
  const [showSettings, setShowSettings] = useState(false)
  const [onboarding, setOnboarding] = useState(false)   // 新手引导：首次启动或引导版本更新时自动弹一次；帮助里可重开
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('model')   // 打开设置时的初始页（模板/巡检入口直达）
  const [settingsFocus, setSettingsFocus] = useState<SettingsFocus>()   // 命令面板搜到的设置项：打开后定位到它
  const [sshNewHostSeq, setSshNewHostSeq] = useState(0)   // 主机面板「+」：设置打开到主机页后直接进新建表单
  const openSettingsAt = (tab: SettingsTab, focus?: Omit<SettingsFocus, 'n'>) => { setSettingsTab(tab); setSettingsFocus(focus && { ...focus, n: Date.now() }); setShowSettings(true) }
  // 会话来源页签：灵壳（默认）或 Claude Code / Codex 等外部客户端；选择记在本地
  const [platforms, setPlatforms] = useState<ExternalPlatformInfo[]>([])
  const loadPlatforms = useCallback(async () => {
    try { setPlatforms(await client.external.platforms()) } catch { /* 保留上次结果 */ }
  }, [])
  useEffect(() => { void loadPlatforms() }, [loadPlatforms])
  useEffect(() => {
    const onEv = () => { void loadPlatforms() }
    window.addEventListener(EXTERNAL_PLATFORMS_EVENT, onEv)
    return () => window.removeEventListener(EXTERNAL_PLATFORMS_EVENT, onEv)
  }, [loadPlatforms])
  const [source, setSourceState] = useState<string>(() => {
    try { return localStorage.getItem('sessions.source') || NATIVE_SOURCE } catch { return NATIVE_SOURCE }
  })
  const setSource = useCallback((s: string) => {
    setSourceState(s)
    try { localStorage.setItem('sessions.source', s) } catch { /* 忽略持久化失败 */ }
  }, [])
  // 外部面板第一次选中后才挂载，之后保持挂载以保留输入框 / 运行状态
  const [mountedExternal, setMountedExternal] = useState<Record<string, boolean>>({})
  useEffect(() => {
    if (source !== NATIVE_SOURCE) setMountedExternal((m) => (m[source] ? m : { ...m, [source]: true }))
  }, [source])
  const [externalSelected, setExternalSelected] = useState<Record<string, string | null>>({})
  const [externalNewSeq, setExternalNewSeq] = useState<Record<string, number>>({})
  const [externalNewCwd, setExternalNewCwd] = useState<Record<string, string | undefined>>({})
  const [sessions, setSessions] = useState<SessionMeta[]>([])
  // 项目：会话归组 + 共享记忆（项目只是管理单元，会话各自的工作目录独立）。
  // activeProjectId 只决定「新建会话默认落在哪个项目」，会话切换时跟着当前会话走。
  const [projects, setProjects] = useState<ProjectView[]>([])
  const [activeProjectId, setActiveProjectId] = useState('')
  // 事件订阅只挂一次：通知点击 / 托盘动作里要用最新的会话列表和当前会话
  const sessionsRef = useRef(sessions); sessionsRef.current = sessions
  const activeRef = useRef('');
  const [activeId, setActiveIdState] = useState('')
  const [phase, setPhase] = useState<SessionPhase>({ phase: 'starting' })
  const [drawer, setDrawer] = useState<'auth' | 'explorer' | 'git' | 'database' | 'projects' | null>(null)
  // 抽屉收起时保留挂载（搜索 / 滚动 / 选中都不丢）；第一次打开才挂载，避免一上来就发一堆请求。
  // 上下文变了（切会话）时各抽屉的 key 变化 → 重建，按新目录重置。
  const [drawerSeen, setDrawerSeen] = useState<Record<string, boolean>>({})
  useEffect(() => {
    if (drawer && !drawerSeen[drawer]) setDrawerSeen((m) => ({ ...m, [drawer]: true }))
  }, [drawer, drawerSeen])
  // 引导步骤「项目」会先展开项目面板：记住进该项目步骤前的抽屉，离开 / 关闭引导时还原（迁移见 guideDrawer.ts）
  const guideDrawerRef = useRef<GuideDrawer | undefined>(undefined)
  const drawerRef = useRef<GuideDrawer>(drawer)
  drawerRef.current = drawer
  const onOnboardingStep = useCallback((step: { id: string }) => {
    const r = guideDrawerStep(drawerRef.current, guideDrawerRef.current, step.id)
    guideDrawerRef.current = r.saved
    drawerRef.current = r.drawer
    setDrawer(r.drawer)
  }, [])
  const closeOnboarding = useCallback(() => {
    const r = guideDrawerClose(drawerRef.current, guideDrawerRef.current)
    guideDrawerRef.current = r.saved
    drawerRef.current = r.drawer
    setDrawer(r.drawer)
    setOnboarding(false)
  }, [])
  // 左边活动栏的 Git 抽屉：进去时带哪个终端 + 起始目录（本地终端默认用对话工作目录）
  const [leftGit, setLeftGit] = useState<{ term?: TerminalInfo; dir?: string }>({})
  const [dbHostKey, setDbHostKey] = useState('local')   // 数据库抽屉按 hostKey 分连接：随当前终端走，没有就本地
  const [delTargets, setDelTargets] = useState<{ id: string; title: string }[] | null>(null)
  // 项目弹窗：{} = 新建；{ project } = 编辑。删除项目走 ConfirmDialog（会话变未归类，不删会话）
  const [projectDialog, setProjectDialog] = useState<{ project?: ProjectView } | null>(null)
  const [delProject, setDelProject] = useState<ProjectView | null>(null)
  const [projectOpen, setProjectOpen] = useState<ProjectView | null>(null)
  const [historyQuery, setHistoryQuery] = useState<string>()   // 命令面板「搜索项目和对话」带进项目抽屉的词
  useEffect(() => { if (drawer !== 'projects') setHistoryQuery(undefined) }, [drawer])
  // 左右面板各自独立（都内联占一列，同时开着互不影响）：只有在面板里点关闭、或再点一次活动栏同一个图标才收起
  const [uploadPaths, setUploadPaths] = useState<string[] | null>(null)   // 会话侧资源管理器（本地 FS）要上传的项，同终端本地侧逻辑

  const setActiveId = (id: string) => { setActiveIdState(id); setCtxSession(id) }
  activeRef.current = activeId
  const activeTitle = sessions.find((s) => s.id === activeId)?.title ?? ''
  const activeWorkDir = sessions.find((s) => s.id === activeId)?.workDir
  // 分叉 / 接续带过来的上下文（上一会话摘要 + 最近几轮）：新会话里显示成只读历史块，不让它看着像空会话
  const activeSeed = sessions.find((s) => s.id === activeId)?.contextDigest
  // 分叉带过来的「最近几轮」：只在界面按只读气泡显示（模型看到的是上面那份摘要）
  const activeForkPreview = sessions.find((s) => s.id === activeId)?.forkPreview
  // 这份摘要是分叉来的还是接续来的（顶部卡片文案不同）
  const activeDigestFrom = sessions.find((s) => s.id === activeId)?.digestFrom
  // 资源管理器：这个对话上次停在的目录，没有就用工作目录（切对话时重新取；不随抽屉开关变化，
  // 否则抽屉一开一关 rootPath 就从 undefined 变具体值，隐藏挂载的实例不会跟着重置）
  const explorerRoot = useMemo(() => validLastDir(getLastDir(`session:${activeId}`), false) ?? activeWorkDir, [activeId, activeWorkDir])

  // 左边活动栏的 Git / 数据库：跟「这个项目 / 这台机器」有关，但不依赖终端区停在哪。
  const pickTerm = async (): Promise<TerminalInfo | undefined> => {
    const id = getActiveTerminal()?.id
    const terms = await client.terminal.list().catch(() => [])
    return terms.find((t) => t.id === id) ?? terms.find((t) => t.type === 'local')
  }
  // Git 的目标：会话绑了工作目录就固定看本地这个项目（当前活动终端是 SSH 也不跑偏）；
  // 没绑目录时才退回当前终端 / 首个本地终端的 cwd
  const gitTarget = async (): Promise<{ term?: TerminalInfo; dir?: string }> => {
    const id = getActiveTerminal()?.id
    const terms = await client.terminal.list().catch(() => [] as TerminalInfo[])
    const active = terms.find((t) => t.id === id)
    const local = active?.type === 'local' ? active : terms.find((t) => t.type === 'local')
    if (activeWorkDir && local) return { term: local, dir: activeWorkDir }
    return { term: active ?? terms.find((t) => t.type === 'local'), dir: active?.type === 'local' ? activeWorkDir : undefined }
  }
  const openGit = async () => {
    if (drawer === 'git') { setDrawer(null); return }
    setLeftGit(await gitTarget())
    setDrawer('git')
  }
  const openDb = async () => {
    if (drawer === 'database') { setDrawer(null); return }
    const term = await pickTerm()
    setDbHostKey(term?.type === 'ssh' ? (term.hostId ?? term.id) : 'local')
    setDrawer('database')
  }
  // Git 抽屉开着切会话：面板要跟着换到新会话的工作目录（leftGit 是打开时取的一次快照）
  useEffect(() => {
    if (drawer !== 'git') return
    // 连续切会话时旧请求可能晚回来，别让它把新会话的目录盖回去
    let alive = true
    void gitTarget().then((t) => { if (alive) setLeftGit(t) })
    return () => { alive = false }
    // gitTarget 每次渲染都是新函数，这里只按 drawer + 会话取一次，不放进依赖
  }, [drawer, activeId, activeWorkDir])
  // 命令面板（Ctrl+K）里的「Git 助手 / 数据库快查」也走这里，保证入口行为一致
  useEffect(() => onLeftDrawer((k) => { void (k === 'git' ? openGit() : openDb()) }), [drawer, activeWorkDir])

  // 会话面板 ↔ 终端 可拖拽分割。宽度从持久化恢复（chatWidth），拖动松手后回存。
  const bodyRef = useRef<HTMLDivElement>(null)
  const [initialChatWidth, setInitialChatWidth] = useState(DEFAULT_CHAT_WIDTH)
  const { width: chatWidth, onMouseDown: onSplitDrag } = useResizable({
    initial: initialChatWidth,
    min: MIN_PANE,
    containerRef: bodyRef,
    onCommit: (w) => client.layout.save({ chatWidth: w }).catch(() => {}),
  })

  // 右侧终端面板显示 / 隐藏：只隐藏界面，TerminalView 保持挂载，终端标签、抽屉、xterm 缓冲和后台会话不丢
  const [termPanelOpen, setTermPanelOpen] = useState(loadTermPanelOpen)
  const termPanelOpenRef = useRef(termPanelOpen)
  termPanelOpenRef.current = termPanelOpen
  const setTermPanel = useCallback((open: boolean) => {
    termPanelOpenRef.current = open
    setTermPanelOpen(open)
    saveTermPanelOpen(open)
  }, [])
  const openTerminalPanel = useCallback(() => { if (!termPanelOpenRef.current) setTermPanel(true) }, [setTermPanel])
  const closeTerminalPanel = useCallback(() => {
    if (!termPanelOpenRef.current) return
    setTermPanel(false)
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('[data-chat-input]')?.focus())
  }, [setTermPanel])
  const toggleTerminalPanel = useCallback(() => {
    if (termPanelOpenRef.current) closeTerminalPanel()
    else setTermPanel(true)
  }, [closeTerminalPanel, setTermPanel])
  const prevTermPanelOpen = useRef(termPanelOpen)
  useEffect(() => {
    const wasOpen = prevTermPanelOpen.current
    prevTermPanelOpen.current = termPanelOpen
    if (!termPanelOpen || wasOpen) return
    const timer = setTimeout(() => getActiveTerminal()?.focus(), 60)
    return () => clearTimeout(timer)
  }, [termPanelOpen])

  const refreshSessions = async () => {
    const list = await client.agent.listPersisted().catch(() => [] as SessionMeta[])
    setSessions(list)
    return list
  }

  const refreshProjects = async () => {
    const list = await client.project.list().catch(() => [] as ProjectView[])
    setProjects(list)
    return list
  }

  // 当前会话属于哪个项目 → 项目切换器跟着走（用户手动选了空项目时不覆盖）
  useEffect(() => {
    const pid = sessions.find((s) => s.id === activeId)?.projectId
    if (pid) setActiveProjectId(pid)
  }, [activeId, sessions])

  // 重连历史会话（懒加载：只重连选中的）。切换会话不收起面板（面板就在对话旁边，收起来反而丢上下文）。
  // 快速连点 A→B：A 的重连晚到时不能覆盖 B 的 phase/layout → 只认最后一次请求
  const selectSeq = useRef(0)
  // 最近一个成功打开的会话：重连失败时「返回上一个会话」回到它
  const lastReady = useRef('')
  const selectSession = async (id: string) => {
    const seq = ++selectSeq.current
    setSource(NATIVE_SOURCE)
    setActiveId(id)
    setPhase({ phase: 'starting' })
    try {
      await client.agent.reconnectSession(id)
      if (seq !== selectSeq.current) return
      setPhase({ phase: 'ready' })
      lastReady.current = id
      client.layout.save({ activeSessionId: id }).catch(() => {})
    } catch (e) {
      log.error('reconnect failed', { id, e: String(e) })
      if (seq === selectSeq.current) setPhase(errToPhase(e))
    }
  }

  // 选工作目录 → setWorkDir（后端重启会话应用）。重启期间前端设 starting 显 loading。
  const pickWorkDir = async () => {
    if (!activeId) return
    const sid = activeId, seq = selectSeq.current   // 选目录期间切了会话 → 别改新会话的 phase
    const dir = await client.system.pickDirectory().catch(() => undefined)
    if (!dir) return
    setPhase({ phase: 'starting' })
    try {
      await client.agent.setWorkDir(sid, dir)
      await refreshSessions()
      if (seq !== selectSeq.current) return
      setPhase({ phase: 'ready' })
    } catch (e) { log.error('setWorkDir failed', { e: String(e) }); if (seq === selectSeq.current) setPhase(errToPhase(e)) }
  }

  const newSession = async (title = '新会话' /* i18n-ignore 存盘的默认标题，下面按它判断是否自动命名；显示处 tr() */, projectId?: string | null): Promise<string | undefined> => {
    const seq = ++selectSeq.current   // 作废在途的 selectSession，免得它晚到后覆盖新会话的 phase
    setSource(NATIVE_SOURCE)
    // 新会话继承当前会话的项目（未归类会话 = 不带项目）；显式传的项目优先（null = 强制未归类）
    const from = activeId
    const fromMeta = from ? sessionsRef.current.find((s) => s.id === from) : undefined
    const pid = projectId === null ? undefined : projectId ?? (from && fromMeta ? fromMeta.projectId : activeProjectId)
    setPhase({ phase: 'starting' })
    try {
      // 新会话继承当前会话的：工作目录 / 模型 / 思考等级 / Agent / 执行模式（用户切好的设置不该每次重设）
      const [model, agent, think, mode] = from ? await Promise.all([
        client.modelProfiles.sessionModel(from).catch(() => null),
        client.agents.sessionAgent(from).catch(() => null),
        client.modelProfiles.sessionThinking(from).catch(() => null),
        client.safety.execMode(from).catch(() => null),
      ]) : [null, null, null, null]
      const s = await client.agent.createSession({
        title,
        // 在项目里新建：默认用项目主目录（主进程按 projectId 取）；没有项目时才继承当前会话的工作目录
        ...(pid ? { projectId: pid } : fromMeta?.workDir ? { workDir: fromMeta.workDir } : {}),
        ...(model?.profileId ? { modelProfileId: model.profileId } : {}),
        ...(think?.level ? { thinking: think.level } : {}),
        ...(agent?.agentId ? { agentId: agent.agentId } : {}),
      })
      if (mode) client.safety.setExecMode(s.id, mode).catch(() => {})
      setActiveProjectId(pid ?? '')
      await refreshSessions()
      // 期间用户已经在会话列表里选了别的会话：新会话照建，但不要把它抢成当前会话（以前会抢，还盖掉对方的 phase）
      if (seq !== selectSeq.current) return s.id
      setActiveId(s.id)
      setPhase({ phase: 'ready' })
      lastReady.current = s.id
      client.layout.save({ activeSessionId: s.id }).catch(() => {})
      return s.id
    } catch (e) { logSessionFailure(log, e); if (seq === selectSeq.current) setPhase(errToPhase(e)) }
  }

  // 接续：用旧会话的摘要开一个新会话（旧会话原样留在会话列表里，工作目录 / 模型配置照搬）
  const continueSession = async (fromId: string, title: string): Promise<{ id: string; digest: string } | undefined> => {
    const seq = ++selectSeq.current
    setSource(NATIVE_SOURCE)
    // 主进程要先让模型把上一会话总结成摘要（最长 5 分钟），这段时间给个准确提示，
    // 别让人以为是在「读取对话历史」。
    setPhase({ phase: 'starting', note: tr('正在用模型总结上一会话，可能要等一会儿…') })
    try {
      // 摘要 + 最近几轮记在新会话 meta 上，由主进程在你第一条消息时挂上（界面不再自己拼）
      const r = await client.agent.continueSession(fromId, { title })
      const s = r.session
      await refreshSessions()
      if (seq !== selectSeq.current) return { id: s.id, digest: r.digest }
      setActiveId(s.id)
      setPhase({ phase: 'ready' })
      lastReady.current = s.id
      client.layout.save({ activeSessionId: s.id }).catch(() => {})
      return { id: s.id, digest: r.digest }
    } catch (e) { logSessionFailure(log, e); if (seq === selectSeq.current) setPhase(errToPhase(e)) }
  }

  // 删除会话（二次确认后调用）。确认由 ConfirmDialog 触发，delTargets 携带待删会话（单删 / 批量删共用）。
  const confirmDelete = async () => {
    const list = delTargets
    setDelTargets(null)
    if (!list?.length) return
    for (const t of list) {
      // 确认框开着时外部事件（通知 / 巡检）可能切了会话：当前会话在列表里本来就不给删，这里再确认一次
      if (t.id === activeId) continue
      await client.agent.deleteSession(t.id).catch(() => {})
    }
    await refreshSessions()
  }

  // 归档 / 取消归档会话：只改标记，不动对话数据、项目进展与项目记忆
  const archiveSessions = async (ids: string[], archived: boolean) => {
    if (!ids.length) return
    await Promise.all(ids.map((id) => client.agent.setSessionArchived(id, archived).catch(() => {})))
    await refreshProjects()
    await refreshSessions()
  }

  // 删除项目：会话变「未归类」，会话本身与历史不删（确认框里写明）
  const confirmDeleteProject = async () => {
    const p = delProject
    setDelProject(null)
    if (!p) return
    await client.project.remove(p.id).catch(() => {})
    if (activeProjectId === p.id) setActiveProjectId('')
    await refreshProjects()
    await refreshSessions()
  }

  // 会话换项目：只改归属，**工作目录不动**（会话各自的工作目录是它自己的）
  const moveSession = async (sessionId: string, projectId: string | null) => {
    await client.project.setSessionProject(sessionId, projectId).catch(() => {})
    await refreshProjects()
    await refreshSessions()
  }

  // 项目属性（置顶 / 归档等）：只改项目自身，不动其下会话与工作目录
  const updateProject = async (p: ProjectView, patch: ProjectPatch) => {
    await client.project.update(p.id, patch).catch(() => {})
    await refreshProjects()
  }

  // 会话拖拽：先在本地按拖完的结果同步重排（松手立刻生效），再落盘；跨组时先改归属（工作目录不变）
  const dropSession = async (sessionId: string, targetProjectId: string | null, orderedIds: string[]) => {
    const cur = sessionsRef.current.find((s) => s.id === sessionId)
    const known = new Set(projects.map((p) => p.id))
    const curPid = cur?.projectId && known.has(cur.projectId) ? cur.projectId : null
    const cross = curPid !== targetProjectId
    setSessions((prev) => {
      const rank = new Map(orderedIds.map((id, i) => [id, i]))
      const next = prev.map((s) => {
        let m = s
        if (cross && s.id === sessionId) {
          m = { ...m }
          if (targetProjectId) m.projectId = targetProjectId; else delete m.projectId
          delete m.sortOrder
        }
        const r = rank.get(m.id)
        return r !== undefined ? { ...m, sortOrder: r } : m
      })
      return next.sort((a, b) => {
        const ao = typeof a.sortOrder === 'number', bo = typeof b.sortOrder === 'number'
        if (ao && bo) return a.sortOrder! - b.sortOrder!
        if (ao !== bo) return ao ? 1 : -1
        return (b.lastActiveAt ?? '').localeCompare(a.lastActiveAt ?? '')
      })
    })
    if (cross) {
      await client.project.setSessionProject(sessionId, targetProjectId).catch((e) => log.warn('setSessionProject failed', { sessionId, e: String(e) }))
    }
    await client.agent.reorderSessions(targetProjectId, orderedIds).catch((e) => log.warn('reorderSessions failed', { sessionId, e: String(e) }))
    if (cross) await refreshProjects()
    await refreshSessions()
  }

  const renameSession = async (id: string, title: string) => {
    await client.agent.renameSession(id, title).catch(() => {})
    refreshSessions()
  }

  // 首条消息自动命名会话：仅当标题仍是默认「新会话」时，根据需求让模型生成简短明确的标题
  const onFirstUserMessage = async (sid: string, text: string) => {
    const cur = sessionsRef.current.find((s) => s.id === sid)
    // 列表里还没有（如刚分叉出的会话，回调闭包里的列表是旧的）也不改：只给标题仍是「新会话」的命名
    if (!cur || cur.title !== '新会话') return   // i18n-ignore 默认标题判断
    try {
      await client.agent.autoTitle(sid, text)
      await refreshSessions()
    } catch (e) {
      log.warn('autoTitle failed', { sessionId: sid, e: String(e) })
    }
  }

  // 新手引导：没看过或看过的是旧版引导（新装 / 大版本升级）就自动弹一次；完成或跳过都会写当前版本标记
  useEffect(() => {
    client.settings.get().then((s) => { if (s?.system?.onboardingDoneVersion !== ONBOARDING_VERSION) setOnboarding(true) }).catch(() => {})
  }, [])

  // 启动恢复：拉持久化列表 → 选 layout.activeSessionId（或第一个）重连 → 无历史则新建
  const bootstrapped = useRef(false)
  useEffect(() => {
    if (bootstrapped.current) return   // StrictMode 双跑守卫：启动恢复只做一次，否则会重复建会话/重连进程
    bootstrapped.current = true
    ;(async () => {
      try {
        const list = await refreshSessions()
        void refreshProjects()   // 项目列表只用于左栏分组 / 切换器，不阻塞启动恢复
        const layout = await client.layout.get().catch(() => ({ terminals: [] as never[] }))
        const cw = (layout as { chatWidth?: number }).chatWidth
        if (cw && cw >= MIN_PANE) setInitialChatWidth(cw)
        const wanted = (layout as { activeSessionId?: string }).activeSessionId
        const target = wanted && list.find((s) => s.id === wanted) ? wanted : list[0]?.id
        if (target) await selectSession(target)
        else {
          // 没配 Key 是正常的首次启动状态：界面显示配置引导，不去建会话（否则只会在日志里留一条失败）
          const s = await client.settings.get().catch(() => undefined)
          if (s && needsApiKeySetup(s)) setPhase({ phase: 'no-key' })
          else await newSession()
        }
      } catch (e) { setPhase(errToPhase(e)) }
    })()
  }, [])

  // 命令面板：捕获阶段监听，赶在 xterm 之前；Ctrl+K 在终端里不拦（见 isPaletteKey）
  // 锁定中不响应且收起面板：应用层被 LockGate 藏起时快捷键仍会到这里，打开的面板看不见、拉数据的 IPC 被拒，解锁后会冒出一个空面板
  // 使用帮助同理：F1（焦点在终端时放给终端程序，见 isHelpKey）
  const [palette, setPalette] = useState(false)
  const [help, setHelp] = useState<boolean | HelpTarget>(false)   // HelpTarget = 从命令面板的帮助结果打开并定位
  // 主机面板（标题栏「主机」按钮 / Ctrl+Shift+H）：浮层盖在会话面板左上，不改三栏布局
  const [hostPanel, setHostPanel] = useState<{ tab: HostPanelTab; save?: boolean } | null>(null)
  // 锁定应用快捷键：捕获阶段拦（终端有焦点也生效、不漏给 shell）；未启用应用锁时放行给终端。
  // 是否启用缓存在这里：启动、锁状态变化、关设置弹窗（应用锁在设置里开关）时刷新
  const lockOn = useRef(false)
  const refreshLockOn = () => { client.lock.status().then((s) => { lockOn.current = s.enabled }).catch(() => {}) }
  useEffect(() => { if (!showSettings) refreshLockOn() }, [showSettings])
  useEffect(() => {
    let locked = false
    loadKeybindings()
    const offLock = client.on((ev) => { if (ev.type === 'app:lock') { locked = ev.locked; refreshLockOn(); if (locked) { setPalette(false); setHelp(false); setHostPanel(null) } } })
    // 已经有任意弹层时不要再往上叠（否则新弹层在下面、焦点被抢走，看不见的输入框会吃掉按键）
    const anyOverlay = () => !!document.querySelector('.fixed.inset-0')
    const onKey = (e: KeyboardEvent) => {
      if (locked) return
      if (lockOn.current && isAction(e, 'app.lock')) {
        e.preventDefault(); e.stopPropagation()
        if (!e.repeat) client.lock.lock().catch(() => {})
        return
      }
      if (isAction(e, 'app.screenshot')) {
        e.preventDefault(); e.stopPropagation()
        if (!e.repeat) void client.screenshot.start().catch(() => {})
        return
      }
      if (isAction(e, 'app.screenshotWindow')) {
        e.preventDefault(); e.stopPropagation()
        if (!e.repeat) void client.screenshot.start({ mode: 'window' }).catch(() => {})
        return
      }
      if (isAction(e, 'app.screenshotFullscreen')) {
        e.preventDefault(); e.stopPropagation()
        if (!e.repeat) void client.screenshot.start({ mode: 'fullscreen' }).catch(() => {})
        return
      }
      if (isHelpKey(e)) {
        e.preventDefault()
        if (!e.repeat) { if (document.querySelector(`[aria-label="${tr('使用帮助')}"]`)) setHelp(false); else if (!anyOverlay()) setHelp(true) }
        return
      }
      if (isAction(e, 'settings')) {
        e.preventDefault(); e.stopPropagation()
        if (!e.repeat) { if (document.querySelector('[data-settings-scroll]')) setShowSettings(false); else if (!anyOverlay()) setShowSettings(true) }
        return
      }
      if (isAction(e, 'focus.chat')) {
        e.preventDefault(); e.stopPropagation()
        if (!anyOverlay()) document.querySelector<HTMLTextAreaElement>('[data-chat-input]')?.focus()
        return
      }
      if (isAction(e, 'terminalPanel')) {
        e.preventDefault(); e.stopPropagation()
        if (!e.repeat && !anyOverlay()) toggleTerminalPanel()
        return
      }
      if (!termPanelOpenRef.current && isAction(e, 'focus.terminal')) {
        e.preventDefault(); e.stopPropagation()
        if (!e.repeat && !anyOverlay()) openTerminalPanel()
        return
      }
      if (!termPanelOpenRef.current && isAction(e, 'tab.new')) {
        e.preventDefault(); e.stopPropagation()
        if (!e.repeat && !anyOverlay()) { openTerminalPanel(); paletteSend({ type: 'newLocal' }) }
        return
      }
      if (isAction(e, 'hostPanel')) {
        e.preventDefault(); e.stopPropagation()
        if (!e.repeat) {
          if (document.querySelector(`[role=dialog][aria-label="${tr('主机面板')}"]`)) setHostPanel(null)
          else if (!anyOverlay()) setHostPanel({ tab: 'hosts' })
        }
        return
      }
      if (!isPaletteKey(e)) return
      e.preventDefault(); e.stopPropagation()
      if (e.repeat) return
      if (document.querySelector(`[aria-label="${tr('命令面板')}"]`)) closePalette()   // 面板自己关：焦点还给原处
      else if (!anyOverlay()) setPalette(true)
    }
    window.addEventListener('keydown', onKey, true)
    return () => { offLock(); window.removeEventListener('keydown', onKey, true) }
  }, [])
  // 面板里选了东西：先收起设置弹窗（否则会挡住要去的地方），抽屉直接打开而非切换
  // 面板里选了东西：先收起会挡住的弹层（设置 / 帮助 / 仪表盘），抽屉直接打开而非切换
  const fromPalette = <A extends unknown[]>(f: (...a: A) => void) => (...a: A) => { setShowSettings(false); setHelp(false); closeDashboard(); f(...a) }

  // 定时巡检：新建了巡检会话 → 刷新会话列表；点了巡检通知 → 打开那个会话
  // 新一轮开始：「最近活动」变了（发送时主进程 touch），刷新列表让会话时间跟上
  // 会话运行状态（历史列表的状态点）：所有事件都过一遍状态机，跨会话也能反映
  // 后台生成的会话标题更新（分叉 / 拆分）→ 刷新列表让标题跟上
  useEffect(() => client.on((ev) => {
    noteSessionEvent(ev as { type?: string; sessionId?: string })
    if (ev.type === 'agent:sessionTitle') void refreshSessions()
  }), [])
  // 系统截图确认后：主进程已把 PNG 写到本地，交给当前会话输入框走现有图片附件流程
  useEffect(() => client.on((ev) => {
    if (ev.type === 'screenshot:captured') attachPathsToChat([ev.path])
    else if (ev.type === 'screenshot:text') {
      if (ev.mode === 'attach') pushChatContext({ chips: [{ ctx: 'ocr', name: tr('截图文字'), text: ev.text }] })
      else quoteToChat(ev.text)
    }
  }), [])
  // 设置在渲染层之外被改过（AI 的 set_app_setting、导入配置等）：重拉设置并热更新终端外观，
  // 否则字号 / 配色要重启才生效
  useEffect(() => client.on((ev) => {
    if (ev.type !== 'app:settingsChanged') return
    loadTermPrefs()
    // 模型配置可能被改了（上下文窗口 / 压缩阈值）：让主进程按新配置重算用量并重推，顶部百分比当场更新
    void client.agent.refreshUsage().catch(() => {})
  }), [])
  useEffect(() => client.on((ev) => {
    if (ev.type === 'inspection:run' || ev.type === 'agent:turnStarted') void refreshSessions()
    else if (ev.type === 'inspection:openSession') {
      // 通知 / 托盘点击：先收起挡在前面的弹窗，再切会话
      setShowSettings(false); setHelp(false); setPalette(false); closeDashboard()
      // 会话可能已经被删（Action Center 里的旧通知 / 托盘缓存）：先刷新一次列表再重试，仍然没有就放弃
      if (!sessionsRef.current.some((s) => s.id === ev.sessionId)) {
        void refreshSessions().then((list) => { if (list.some((s) => s.id === ev.sessionId)) void selectSession(ev.sessionId) })
        return
      }
      if (ev.sessionId !== activeRef.current) void selectSession(ev.sessionId)
    }
  }), [])

  // 终端「让 AI 排查」要直接发到对话：没有会话（且不在启动 / 新建中）就新建一个，消息排着等它就绪（见 sendToChat.ts）
  const liveRef = useRef({ activeId, phase }); liveRef.current = { activeId, phase }
  useEffect(() => onSendToChat(() => {
    const { activeId: a, phase: p } = liveRef.current
    if (!a && p.phase !== 'starting') void newSession()
  }), [])
  // 手册视图 / 批量合规检查从设置里打开：先收起设置（它盖在上面）
  useEffect(() => {
    const f = () => setShowSettings(false)
    window.addEventListener(RUNBOOK_VIEW_EVENT, f); window.addEventListener(COMPLIANCE_BATCH_EVENT, f)
    return () => { window.removeEventListener(RUNBOOK_VIEW_EVENT, f); window.removeEventListener(COMPLIANCE_BATCH_EVENT, f) }
  }, [])
  // 告警「用 AI 排查」：新建会话（标题 = 排查：主机 告警），新会话就绪后再转入发送队列（早了会被旧会话收走）。
  // 按会话 id 分别排队：连着点几个告警、几个新会话同时在建时，先建好的那条不能被后一条顶掉
  const newChatQueue = useRef(new Map<string, string>())
  const [newChatTick, setNewChatTick] = useState(0)
  useEffect(() => onSendToNewChat(() => {
    const next = takeNewChatSend()
    if (!next) return
    setShowSettings(false)
    void newSession(next.title).then((sid) => { if (sid) { newChatQueue.current.set(sid, next.text); setNewChatTick((n) => n + 1) } })
  }), [])
  useEffect(() => {
    if (!activeId || phase.phase !== 'ready') return
    const text = newChatQueue.current.get(activeId)
    if (text === undefined) return
    newChatQueue.current.delete(activeId)
    setTimeout(() => sendToChat(text), 0)
  }, [activeId, phase, newChatTick])

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[var(--color-bg-base)] text-[var(--color-text-primary)] animate-fade-in">
      <TitleBar onOpenSettings={() => setShowSettings(true)} onOpenPalette={() => setPalette(true)} onOpenHelp={() => setHelp(true)} onOpenUsage={() => openUsage()}
        hostsOpen={!!hostPanel} onToggleHosts={() => setHostPanel((p) => (p ? null : { tab: 'hosts' }))} onOpenDashboard={() => { setHostPanel(null); openDashboard() }}
        terminalOpen={termPanelOpen} onToggleTerminal={toggleTerminalPanel} />
      <div ref={bodyRef} className="relative flex min-h-0 flex-1 overflow-hidden">
        {hostPanel && <HostPanel key={`${hostPanel.tab}:${hostPanel.save ?? ''}`} initialTab={hostPanel.tab} saveWorkspace={hostPanel.save}
          onClose={() => setHostPanel(null)} onEditHosts={() => openSettingsAt('ssh')}
          onNewHost={() => { setSettingsTab('ssh'); setSettingsFocus(undefined); setSshNewHostSeq(Date.now()); setShowSettings(true) }} />}
        {/* 会话面板（对话 + header 都在 ChatPanel 内）。宽度可拖拽（含左侧活动栏），侧边面板内联在活动栏与对话之间，与对话并排 */}
        <div className={`flex h-full overflow-hidden ${termPanelOpen ? 'shrink-0' : 'min-w-0 flex-1'}`} style={termPanelOpen ? { width: chatWidth } : undefined}>
        <ActivityBar side="left">
          {/* 左侧活动栏分三组：① 文件与项目 ② 历史与记录 ③ 数据与工具；资源管理器 / 授权依赖当前会话，无会话时隐藏 */}
          {/* ① 文件与项目：项目分组（会话归组 + 共享记忆）；资源管理器跟着当前会话的工作目录走 */}
          <ActBtn title={tr('项目：把会话归到一起共享记忆')} active={drawer === 'projects'} onboarding="projects-btn" onClick={() => setDrawer((d) => (d === 'projects' ? null : 'projects'))}><FolderKanban className="h-4 w-4" /></ActBtn>
          {activeId && <ActBtn title={tr('资源管理器（会话工作目录）')} active={drawer === 'explorer'} onClick={() => setDrawer((d) => (d === 'explorer' ? null : 'explorer'))}><FolderTree className="h-4 w-4" /></ActBtn>}
          <ActBtn title={tr('Git：这个对话的工作目录（改动 / 分支 / 历史 / 储藏 / 同步）')} active={drawer === 'git'} onClick={() => void openGit()}><GitBranch className="h-4 w-4" /></ActBtn>
          {/* ② 记录与记忆：过程留痕（权限与执行记录 / 长期记忆） */}
          <ActSep />
          {activeId && <ActBtn title={tr('会话授权 / 执行记录')} active={drawer === 'auth'} onClick={() => setDrawer((d) => (d === 'auth' ? null : 'auth'))}><ShieldCheck className="h-4 w-4" /></ActBtn>}
          <ActBtn title={tr('记忆库（主机 / 分组 / 项目 / 全局记忆卡）')} onClick={() => openMemory()}><BookMarked className="h-4 w-4" /></ActBtn>
          {/* ③ 数据与工具：跟「这个项目 / 这台机器」有关，但不依赖终端区停在哪 */}
          <ActSep />
          <ActBtn title={tr('数据库：MySQL / PostgreSQL / Redis / MongoDB 查询、表结构、慢查询')} active={drawer === 'database'} onClick={() => void openDb()}><Database className="h-4 w-4" /></ActBtn>
          <ActBtn title={tr('表格查看：选一个文件（CSV / TSV / JSON）按表格看')} onClick={() => void pickAndOpenTable().catch((e) => log.warn('table pick failed', e))}><Table2 className="h-4 w-4" /></ActBtn>
          <ActBtn title={tr('接口调试：从本机或某台主机发 HTTP 请求')} onClick={() => paletteSend({ type: 'apiDebug' })}><Code2 className="h-4 w-4" /></ActBtn>
          <ActBtn title={tr('部署评审：解读部署文档、找风险、目标主机预检、出评审报告')} onClick={() => openDeployReview()}><ClipboardCheck className="h-4 w-4" /></ActBtn>
        </ActivityBar>
        <div data-onboarding="chat-panel" className="relative order-2 h-full min-w-0 flex-1 overflow-hidden">
          <div className={source === NATIVE_SOURCE ? 'h-full' : 'hidden'}>
            <ChatPanel
              activeSessionId={activeId}
              sessions={sessions}
              sessionPhase={phase}
              sessionTitle={activeTitle}
              seedDigest={activeSeed}
              forkPreview={activeForkPreview}
              seedDigestFrom={activeDigestFrom}
              workDir={activeWorkDir}
              composerActive={source === NATIVE_SOURCE}
              onPickWorkDir={pickWorkDir}
              onRename={(t) => renameSession(activeId, t)}
              onNew={() => { void newSession() }}
              onContinueSession={(title) => (activeId ? continueSession(activeId, title) : newSession(title).then((id) => (id ? { id, digest: '' } : undefined)))}
              onOpenHistory={() => setDrawer('projects')}
              onOpenSettings={() => setShowSettings(true)}
              onManageTemplates={() => openSettingsAt('templates')}
              onManageRunbooks={() => openSettingsAt('runbooks')}
              onManageModels={() => openSettingsAt('model')}
              onManageSkills={() => openSettingsAt('skills')}
              onOpenAgentsSettings={() => openSettingsAt('agents')}
              onRetry={() => (activeId ? selectSession(activeId) : newSession())}
              onBack={lastReady.current && lastReady.current !== activeId && sessions.some((s) => s.id === lastReady.current) ? () => selectSession(lastReady.current) : undefined}
              onFirstUserMessage={onFirstUserMessage}
              onOpenSession={async (id) => { await refreshSessions(); await selectSession(id) }}
            />
          </div>
          {platforms.filter((p) => mountedExternal[p.id] || source === p.id).map((p) => (
            <div key={p.id} className={source === p.id ? 'h-full' : 'hidden'}>
              <ExternalChatPanel
                platform={p.id}
                info={p}
                active={source === p.id}
                sessionId={externalSelected[p.id] ?? null}
                newChatSeq={externalNewSeq[p.id] ?? 0}
                defaultCwd={externalNewCwd[p.id] ?? activeWorkDir}
                onSessionCreated={(sid) => setExternalSelected((m) => ({ ...m, [p.id]: sid }))}
                onPlatformsChanged={() => { void loadPlatforms() }}
                onOpenSettings={(tab) => openSettingsAt(tab ?? 'clients')}
              />
            </div>
          ))}
        </div>
        {/* 侧边面板：内联占一列、贴左活动栏（order 让它排在对话前），不覆盖对话；收起时保留挂载。宽度统一 450（SessionDrawer 默认值） */}
        <SessionDrawer inline className="order-1" open={drawer !== null} onClose={() => setDrawer(null)}>
            {(drawer === 'projects' || drawerSeen.projects) && (
              <div className={drawer === 'projects' ? 'absolute inset-0' : 'absolute inset-0 invisible pointer-events-none'}>
                <div className="flex h-full flex-col">
                  <SessionSourceTabs platforms={platforms} source={source} onChange={setSource}
                    onOpenSettings={() => openSettingsAt('clients')} />
                  <div className="relative min-h-0 flex-1">
                    <div className={source === NATIVE_SOURCE ? 'absolute inset-0' : 'absolute inset-0 invisible pointer-events-none'}>
                      <ProjectList
                        projects={projects}
                        sessions={sessions}
                        activeId={activeId}
                        activeProjectId={activeProjectId}
                        initialQuery={historyQuery}
                        onSelect={(id) => void selectSession(id)}
                        onSelectProject={(id) => { setActiveProjectId(id); setProjectOpen(projects.find((p) => p.id === id) ?? null) }}
                        onNewSession={(pid) => { setActiveProjectId(pid); void newSession(undefined, pid) }}
                        onNewUngrouped={() => { setActiveProjectId(''); void newSession(undefined, null) }}
                        onNewProject={() => setProjectDialog({})}
                        onEdit={(p) => setProjectDialog({ project: p })}
                        onUpdate={(p, patch) => void updateProject(p, patch)}
                        onDelete={(p) => setDelProject(p)}
                        onMoveSession={(sid, pid) => void moveSession(sid, pid)}
                        onDropSession={(sid, pid, ids) => void dropSession(sid, pid, ids)}
                        onRename={(id, title) => void renameSession(id, title)}
                        onArchiveSessions={(ids, archived) => void archiveSessions(ids, archived)}
                        onDeleteSessions={(items) => { const kept = items.filter((t) => t.id !== activeId); if (kept.length) setDelTargets(kept) }}
                      />
                    </div>
                    {source !== NATIVE_SOURCE && (() => {
                      const p = platforms.find((x) => x.id === source)
                      if (!p) return null
                      return (
                        <div className="absolute inset-0" data-external-list-panel={p.id}>
                          <ExternalSessionList
                            platform={p.id}
                            info={p}
                            activeId={externalSelected[p.id] ?? null}
                            onOpenSession={(s) => {
                              setExternalNewCwd((m) => { if (!(p.id in m)) return m; const n = { ...m }; delete n[p.id]; return n })
                              setExternalSelected((m) => ({ ...m, [p.id]: s.id }))
                            }}
                            onNewChat={(cwd) => {
                              setExternalNewCwd((m) => ({ ...m, [p.id]: cwd }))
                              setExternalSelected((m) => ({ ...m, [p.id]: null }))
                              setExternalNewSeq((m) => ({ ...m, [p.id]: (m[p.id] ?? 0) + 1 }))
                            }}
                            onOpenSettings={() => openSettingsAt('clients')}
                          />
                        </div>
                      )
                    })()}
                  </div>
                </div>
              </div>
            )}
            {/* 收起时保留挂载：同一会话再打开，搜索 / 滚动 / 选中都还在；按目录重建（切会话但目录没变时不刷新） */}
            {(drawer === 'auth' || drawerSeen.auth) && (
              <div className={drawer === 'auth' ? 'absolute inset-0' : 'absolute inset-0 invisible pointer-events-none'}>
                <AuthDrawer key={activeId} onClose={() => setDrawer(null)} />
              </div>
            )}
            {(drawer === 'git' || drawerSeen.git) && (
              <div className={drawer === 'git' ? 'absolute inset-0' : 'absolute inset-0 invisible pointer-events-none'}>
                {/* initialDir 优先用当前会话的工作目录（同步值，切会话立刻生效）；leftGit.dir 是异步算的，只作兜底。
                    key 用目录而不是会话 id：切到另一个同目录的会话不重挂载，也就不会重新扫 Git。 */}
                <GitDrawer key={activeWorkDir || leftGit.dir || 'git'} term={leftGit.term} initialDir={activeWorkDir || leftGit.dir} onClose={() => setDrawer(null)} />
              </div>
            )}
            {(drawer === 'database' || drawerSeen.database) && (
              <div className={drawer === 'database' ? 'absolute inset-0' : 'absolute inset-0 invisible pointer-events-none'}>
                <DatabaseDrawer key={dbHostKey} hostKey={dbHostKey} onClose={() => setDrawer(null)} />
              </div>
            )}
            {(drawer === 'explorer' || drawerSeen.explorer) && (
              <div className={drawer === 'explorer' ? 'absolute inset-0' : 'absolute inset-0 invisible pointer-events-none'}>
                {/* 同上：key 跟根目录走，切到同目录会话不重挂载、不重新列目录 */}
                <ExplorerDrawer key={`explorer:${explorerRoot ?? ''}`} scope="local" rootPath={explorerRoot} memKey={`session:${activeId}`} onUpload={setUploadPaths}
                  onOpenFile={(scope, path, edit) => { window.dispatchEvent(new CustomEvent('lingshell:open-file', { detail: { scope, path, edit } })) }}
                  onClose={() => setDrawer(null)} />
              </div>
            )}
        </SessionDrawer>
        </div>
        {/* 可拖拽分割线：调整会话面板 ↔ 终端 宽度（终端面板收起时不显示） */}
        {termPanelOpen && (
          <div onMouseDown={onSplitDrag} title={tr('拖动调整宽度')}
            className="group relative w-px shrink-0 cursor-col-resize bg-[var(--color-border-subtle)] hover:bg-[var(--color-accent)]">
            <div className="absolute inset-y-0 -left-1 -right-1" />
          </div>
        )}
        {/* 终端：收起时只隐藏不移除，保持 TerminalView 挂载，终端会话 / xterm / 抽屉状态不丢 */}
        <div className={`min-w-0 overflow-hidden ${termPanelOpen ? 'flex-1' : 'hidden'}`}>
          <TerminalView panelOpen={termPanelOpen} onClosePanel={closeTerminalPanel} onOpenPanel={openTerminalPanel} />
        </div>
        {showSettings && (
          <SettingsModal
            initialTab={settingsTab}
            focus={settingsFocus}
            sshNewHost={sshNewHostSeq}
            onClose={() => { setShowSettings(false); setSettingsTab('model'); setSettingsFocus(undefined); setSshNewHostSeq(0) }}
            onOpenSession={(sid) => { setShowSettings(false); setSettingsTab('model'); void selectSession(sid) }}
            // 关于页的「使用帮助」：帮助弹窗在设置之后渲染，会盖在设置上面；Esc 关掉帮助后仍回到设置
            onOpenHelp={() => setHelp(true)}
            // 只有此前没有可用会话（缺 key / 启动出错）时才重试；正常会话里改设置不新建、不切换
            onSaved={() => { if (phase.phase === 'no-key' || phase.phase === 'error') { if (activeId) selectSession(activeId); else newSession() } }}
          />
        )}
        {/* 放在设置之后：两者都开时帮助盖在上面；「去设置」先收起帮助 */}
        {help && <HelpModal target={help === true ? undefined : help} onClose={() => setHelp(false)} onOpenSettings={(tab) => { setHelp(false); openSettingsAt(tab) }} onOpenOnboarding={() => { setHelp(false); setOnboarding(true) }}
          // 正文链接：关掉帮助（和设置弹窗），再直达对应功能。终端区动作走命令面板同一通道
          onAction={(a) => {
            setHelp(false)
            if (a.kind === 'settings') { openSettingsAt(a.tab); return }
            setShowSettings(false)
            if (a.kind === 'drawer') setDrawer(a.drawer)
            else if (a.kind === 'openPalette') setPalette(true)
            else if (a.kind === 'usage') openUsage()
            else if (a.kind === 'explorer') { if (paletteCtx.term) paletteSend({ type: 'termDrawer', drawer: 'explorer' }); else setDrawer('explorer') }
            else paletteSend(a.cmd)
          }} />}
        <ConfirmDialog
          open={!!delTargets?.length}
          title={tr('删除会话')}
          message={delTargets?.length === 1
            ? tr('确定删除会话 {title}？此操作不可恢复，该会话的对话历史将永久删除；项目进展与项目记忆不受影响。', { title: tr(delTargets[0]?.title ?? '') })
            : tr('确定删除这 {n} 个会话？此操作不可恢复，这些会话的对话历史将永久删除；项目进展与项目记忆不受影响。', { n: delTargets?.length ?? 0 })}
          onConfirm={confirmDelete}
          onCancel={() => setDelTargets(null)}
        />
        <ConfirmDialog
          open={!!delProject}
          title={tr('删除项目')}
          message={tr('确定删除项目「{name}」？其下会话会变为「未归类」，会话本身和对话历史不会删除。', { name: delProject?.name ?? '' })}
          onConfirm={() => void confirmDeleteProject()}
          onCancel={() => setDelProject(null)}
        />
        {projectDialog && (
          <ProjectDialog project={projectDialog.project} onClose={() => setProjectDialog(null)}
            onSaved={() => { void refreshProjects(); void refreshSessions() }} />
        )}
        {projectOpen && (
          <ProjectOverview project={projectOpen} sessions={sessions} onClose={() => setProjectOpen(null)}
            onSelectSession={(id) => { setProjectOpen(null); void selectSession(id) }}
            onNewSession={(pid) => { setProjectOpen(null); setActiveProjectId(pid); void newSession(undefined, pid) }} />
        )}
        {uploadPaths && <UploadDialog localPaths={uploadPaths} onClose={() => setUploadPaths(null)} />}
        <TransferToast />
        <HostKeyDialogs />
        <SshUrlHandler />
        <DirSyncDialog />
        {/* 用量统计弹窗：openUsage() 打开；点会话名 → 收起设置并切到该会话 */}
        <UsageModal onOpenSession={(sid) => { setShowSettings(false); void selectSession(sid) }} />
        <MemoryModal />
        <DashboardModal />
        <RunbookViewModal />
        <ComplianceBatchModal />
        <DeployReviewModal />
        <TrayBridge onNewSession={() => { setHelp(false); setPalette(false); closeDashboard(); void newSession() }} onOpenSettings={() => openSettingsAt('general')}
          onCloseOverlays={() => { setShowSettings(false); setHelp(false); setPalette(false); closeDashboard() }} />
        {/* 新手引导：首次启动自动弹；帮助里「重新查看」也会打开同一组件 */}
        {onboarding && <OnboardingGuide onClose={closeOnboarding} onStep={onOnboardingStep} />}
        {palette && (
          <CommandPalette sessions={sessions} activeSessionId={activeId} onClose={() => setPalette(false)}
            onSelectSession={fromPalette((id: string) => { void selectSession(id) })}
            onOpenSettings={fromPalette((tab: SettingsTab, focus?: Omit<SettingsFocus, 'n'>) => setTimeout(() => openSettingsAt(tab, focus), 0))}
            onOpenHelp={(t?: HelpTarget) => { setShowSettings(false); closeDashboard(); setHelp(t ?? true) }}
            onOpenHosts={fromPalette((tab: HostPanelTab, save?: boolean) => setHostPanel({ tab, save }))}
            onToggleTerminal={fromPalette(toggleTerminalPanel)}
            onDrawer={fromPalette(setDrawer)} onNewSession={fromPalette(() => { void newSession() })}
            onSearchHistory={fromPalette((q: string) => { setHistoryQuery(q); setDrawer('projects') })} />
        )}
      </div>
    </div>
  )
}
