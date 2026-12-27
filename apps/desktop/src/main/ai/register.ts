// AI 领域：授权卡 / 计划卡、dsh 控制器、会话与对话、记忆库、安全规则、用量、MCP、模板（从 ipc.ts 原样搬来，顺序不变）
import { ipcMain, app, shell, dialog, clipboard, nativeImage, ClipboardItem } from 'electron'
import { join, posix, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import type { ApprovalRequest, PlanRequest, DshController, LocalAgents, LocalSkills } from '@lingshell/dsh-controller'
import { TemplateStore, newProfileId } from '@lingshell/config'
import { type AppEvent, type ApprovalAnswer, type UsageRange, type UsagePrices, type TemplateInput, type McpServerInput, type ModelProfile, providerMeta,
  tr, decodeText, encodeText, type NlCommandRequest, buildNlCommandPrompt, sanitizeNlCommand, summarizeUsage, sessionUsage,
  applyRuleVerdict, evaluateCommandRules, dangerCheck, mergeSystemPatch, INPUT_MAX, tooLong } from '@lingshell/shared'
import { randomUUID } from 'node:crypto'
import { log, type MainContext } from '../core/index.js'
import { type FileAccess, localAccess, sftpAccess, writeEnsureDir, writeWithBackup, MAX_FILE_BYTES, EXT_EDIT_MAX_BYTES } from '../files/index.js'
import { unattendedDecide, neededForExec, isReadOnlyCommand, hostRunner, runOnHosts, type registerHostCheck } from '../ops/index.js'
import { recordingPath, createSideExec, runSh } from '../terminal/index.js'
import { createTurnNotifier } from './turnNotify.js'
import { confirmTimeoutAnswer } from './approvalTimeout.js'
import { initUsage, recordUsage } from './usage.js'
import { registerModelProfiles } from './modelProfilesIpc.js'
import { registerSkills } from './skillsIpc.js'
import { registerAgents } from './agentsIpc.js'
import { registerImport } from './importIpc.js'
import { parseAttachments, registerAttachments, parseFileNameW, IMAGE_FILTER } from './attachIpc.js'
import { registerChatFork } from './chatForkIpc.js'
import { sha256, registerTurnUndo } from './turnUndo.js'
import { registerRollback } from './rollbackIpc.js'
import { registerMemory } from './memoryIpc.js'
import { registerSafety } from './safetyIpc.js'
import { registerAiLink } from './aiLinkIpc.js'
import { createAskBroker, registerChatPlus } from './chatPlusIpc.js'

type Deps = { hostCheck: () => ReturnType<typeof registerHostCheck> }

/**
 * 找随应用打包的内置 skill 目录。
 * 打包后固定在 resources/builtin-skills；开发时要往上找几层（electron-vite 的 app.getAppPath() / cwd
 * 在不同启动方式下不一致），全部解析成绝对路径 —— 相对路径的 existsSync 依赖 cwd，换个时机就找不到。
 */
function findBuiltinSkills(): string | undefined {
  if (app.isPackaged) return resolve(process.resourcesPath, 'builtin-skills')
  const seeds = [app.getAppPath(), process.cwd(), resolve(app.getAppPath(), '..'), resolve(app.getAppPath(), '../..')]
  for (const s of seeds) {
    for (const rel of ['resources/builtin-skills', 'builtin-skills', '../../resources/builtin-skills', '../../../resources/builtin-skills']) {
      const p = resolve(s, rel)
      if (existsSync(p)) return p
    }
  }
  return undefined
}

export function registerAiIpc(ctx: MainContext, deps: Deps) {
  const { paths, sessionStore, win, unattended, send, setClearCards, terminals, hostStore, hostOf, termHostKey, wireNewTerminal, auditRaw, liveTerminal,
    hiddenTerms, termEncoding, mcpStore, auth, sys, settings, redactForAi, fleetDeps, auditStore, fleetOpen, aiSecrets, vault, transfer,
    fileAccessOf, appLock, notifyIfUnfocused, DshController, McpManager, AUTO_COMPACT_CAP, userWatching, notify, wireOf, unifiedDiff } = ctx
  const { hostCheck } = deps
  // 还没处理的授权 / 计划卡（渲染页重载后要重新发给界面，否则 AI 一直等、界面却看不到卡片）
  const pendingCards = new Map<string, { sid: string; ev: AppEvent }>()
  const usageStore = initUsage(paths.config)
  const sessionTitle = (id: string) => sessionStore.list().find((m) => m.id === id)?.title ?? id

  // 授权请求 IPC 桥：引擎需弹卡 → IPC → UI；UI 决策 → auth:decide → 回 resolve
  const pending = new Map<string, (ans: ApprovalAnswer) => void>()
  // dsh 的授权请求本身不限时（只随 turn 取消而结束）；原来的 50s 是给 CodeWhale 60s 上限留余量，已无此约束
  const APPROVAL_TIMEOUT_MS = 5 * 60_000
  const confirmTimeoutAction = (): 'deny' | 'allow' => (sys().confirmTimeoutAction === 'allow' ? 'allow' : 'deny')

  const requestApproval = (req0: ApprovalRequest): Promise<ApprovalAnswer> => {
    // 兜底：巡检会话的决策只有 allow/deny，不该走到授权卡；万一走到也立即拒绝，绝不挂起
    if (unattended.has(req0.sessionId)) return Promise.resolve({ decision: 'deny', note: '无人值守巡检：不允许需要人工授权的操作' })   // i18n-ignore 拒绝说明给模型看
    const req = safety.decorate(req0)   // 需要提权的命令：卡上可选「N 分钟内允许提权」（见 safetyIpc.ts）
    const approvalId = randomUUID()
    const timeoutAction = confirmTimeoutAction()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(approvalId); pendingCards.delete(approvalId)
        const timeout = confirmTimeoutAnswer(timeoutAction)
        send({ type: 'auth:resolved', approvalId, result: timeout.result })
        resolve(timeout.answer)
      }, APPROVAL_TIMEOUT_MS)
      pending.set(approvalId, (ans) => { clearTimeout(timer); safety.onAnswer(req, ans); resolve(ans) })
      const ev = { type: 'auth:request' as const, approvalId, deadlineMs: APPROVAL_TIMEOUT_MS, timeoutAction, ...req }
      pendingCards.set(approvalId, { sid: req.sessionId, ev })
      send(ev)
      if (sys().notifyDesktop !== false) notifyIfUnfocused(win, tr('「{title}」等待你授权', { title: sessionTitle(req.sessionId) }), req.command ?? (req.needed === 'read' ? tr('读取终端') : tr('写入终端')), () => send({ type: 'inspection:openSession', sessionId: req.sessionId }))
    })
  }

  // 授权卡应答（桌面端 auth:decide 与手机端共用）。fromMobile = 该会话 id：dsh 在应答后同一轮微任务里同步写授权记录，
  // 这期间该会话的 allow:* / deny:user* 记录标「手机授权」（setImmediate 时清掉）
  let mobileDecided: string | undefined
  const decideApproval = (approvalId: string, ans: ApprovalAnswer, fromMobile?: string): boolean => {
    const r = pending.get(approvalId); if (!r) return false   // 已超时/已决，幂等
    pending.delete(approvalId); pendingCards.delete(approvalId)
    if (fromMobile) { mobileDecided = fromMobile; setImmediate(() => { mobileDecided = undefined }) }
    r(ans)
    send({ type: 'auth:resolved', approvalId, result: ans.decision })  // 通知 UI 关闭卡片（之前漏发，卡片不关）
    return true
  }

  // 计划审批卡：与授权卡共用 pending / auth:decide / auth:resolved，只是事件形状不同
  const requestPlan = (req: PlanRequest): Promise<ApprovalAnswer> => {
    // 巡检会话无人审批，计划卡同样不能挂起（巡检本就只读，不需要计划）
    if (unattended.has(req.sessionId)) return Promise.resolve({ decision: 'deny', note: '无人值守巡检：只做只读检查，不执行计划' })   // i18n-ignore 拒绝说明给模型看
    const approvalId = randomUUID()
    const timeoutAction = confirmTimeoutAction()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(approvalId); pendingCards.delete(approvalId)
        const timeout = confirmTimeoutAnswer(timeoutAction)
        send({ type: 'auth:resolved', approvalId, result: timeout.result })
        resolve(timeout.answer)
      }, APPROVAL_TIMEOUT_MS)
      pending.set(approvalId, (ans) => { clearTimeout(timer); resolve(ans) })
      const ev = { type: 'plan:request' as const, approvalId, deadlineMs: APPROVAL_TIMEOUT_MS, timeoutAction, ...req }
      pendingCards.set(approvalId, { sid: req.sessionId, ev })
      send(ev)
      if (sys().notifyDesktop !== false) notifyIfUnfocused(win, tr('「{title}」等待你审批计划', { title: sessionTitle(req.sessionId) }), tr('{title}（{n} 步）', { title: req.title, n: req.steps.length }), () => send({ type: 'inspection:openSession', sessionId: req.sessionId }))
    })
  }

  // 回合结束 / 删会话：挂着没人处理的卡片作废（界面那边由 turn 结束事件把卡片标成「未处理」）
  const clearCardsOnTurnEnd = (sid: string) => {
    for (const [approvalId, c] of [...pendingCards]) {
      if (c.sid !== sid) continue
      pendingCards.delete(approvalId)
      const r = pending.get(approvalId)
      if (r) { pending.delete(approvalId); r({ decision: 'deny', note: '本轮已结束' }) }   // i18n-ignore 拒绝说明给模型看
    }
  }
  setClearCards(clearCardsOnTurnEnd)
  const controllerRef: { current?: DshController } = {}
  // 开终端：AI 的 create_terminal 工具与定时巡检共用。巡检会话开的终端放后台（不进 UI，跑完关掉）
  const openTerminal = async (sessionId: string, target: string) => {
    let info: import('@lingshell/shared').TerminalInfo
    if (target === 'local') {
      const cwd = controllerRef.current?.getWorkDir(sessionId)
      info = terminals.createLocal(cwd ? { cwd } : undefined)
    } else {
      const connectOpts = hostStore.resolveConnectOpts(target)
      const host = hostOf(target)
      // 巡检无人值守：未知主机指纹不弹确认，直接失败（host_key_unknown）
      const noHostKeyPrompt = unattended.has(sessionId) || undefined
      info = { ...await terminals.createSsh({ ...connectOpts, title: host?.label, noHostKeyPrompt }), env: host?.env }   // env：生产徽标
    }
    termHostKey.set(info.id, target)
    if (!unattended.has(sessionId)) return wireNewTerminal(info)
    hiddenTerms.set(info.id, sessionId)
    return { terminalId: info.id, title: info.title }
  }
  // 还原时原终端可能已关：本地直接用 fs；远程找同主机任一仍打开的终端
  const fileAccessOfHost = async (hostKey: string): Promise<FileAccess> => {
    if (hostKey === 'local') return localAccess(paths.root)
    const tid = liveTerminal(hostKey, { running: true, includeHidden: true })
    if (!tid) throw new Error(tr('该主机当前没有已连接的终端，请先打开它的 SSH 终端再还原'))
    return sftpAccess(await terminals.sftp(tid), termEncoding(tid))
  }
  const mcp = new McpManager({
    log: (level, message, data) => log(level, 'main', 'mcp', message, data),
    onStatus: (servers) => send({ type: 'mcp:status', servers }),
  })
  const applyMcp = () => mcp.apply(mcpStore.resolve()).catch((e) => log('error', 'main', 'mcp', `apply failed: ${String(e)}`))
  void applyMcp()

  // 巡检会话：无人值守只读白名单（不弹卡）；其余照常，生产主机信任档至少 confirm、危险命令无视开关一律确认。
  // AI 工具网关与「一键回滚」共用（回滚不绕过规则 / 信任档）
  const decideCmd = (sid: string, hostKey: string, needed: 'read' | 'write', command?: string) => {
    const targets = unattended.get(sid)
    if (targets) return unattendedDecide(targets, hostKey, needed, command)
    const prod = hostOf(hostKey)?.env === 'prod'
    const base = () => auth.decide(sid, hostKey, neededForExec(needed, command, prod), command, sys().confirmDangerous, prod)
    if (!command) return base()
    // 命令放行 / 询问 / 禁止规则先判（见 shared/ai/commandRules.ts）：没有定论再走信任档
    return applyRuleVerdict(evaluateCommandRules(sys().commandRules, command, { hostKey, group: hostOf(hostKey)?.group }), base,
      { prod, readonly: auth.getTrust(sid) === 'readonly', dangerous: dangerCheck(command) === 'dangerous' })
  }
  // 主机记忆库（见 memoryIpc.ts）+ 跨主机提问的执行通道（见 fleetExec.ts，连接选择同批量执行）
  const memory = registerMemory({
    handle: (ch, fn) => ipcMain.handle(ch, fn), dir: paths.config, hosts: () => hostStore.list(), localNotes: () => sys().localNotes,
    projects: () => ctx.projectStore.list().map((p) => ({ id: p.id, name: p.name })),
    // 梳理要调一次模型：复用 dsh 的一次性补全通道
    complete: (s, u, sig, src) => controllerRef.current!.complete(s, u, sig, src),
    // 后台攒到建议了：告诉界面（记忆库入口上显示「有 N 条整理建议」），不弹窗、不打断
    onPending: (plan) => send({ type: 'memory:consolidatePending', at: new Date().toISOString(), plan }),
  })
  // 安全与流程（见 safetyIpc.ts）：分层规则 / AI 复核 / 预演模式 / sudo 限时提权
  const safety = registerSafety({
    handle: (ch, fn) => ipcMain.handle(ch, fn), dir: paths.config, hosts: () => hostStore.list(), sys, auth, isReadOnly: isReadOnlyCommand,
    memoryTitles: (k) => memory.titles(k), profileName: (id) => settings.resolveProfile(id).name,
    complete: (s, u, sig, src, pid) => controllerRef.current!.complete(s, u, sig, src, pid),
    preview: { get: (sid) => !!controllerRef.current?.isPreview(sid), set: (sid, on) => controllerRef.current?.setPreview(sid, on), approve: (sid, steps) => controllerRef.current?.approvePlan(sid, steps) ?? 0 },
    execMode: { get: (sid) => controllerRef.current?.execModeOf(sid) ?? 'confirm', set: (sid, mode) => controllerRef.current?.setExecMode(sid, mode) },
    unattended: (sid) => unattended.has(sid), send, redact: (t) => redactForAi(t), log: (lv, m, d) => log(lv, 'main', 'safety', m, d),
  })
  // 无人值守会话（巡检）里 AI 调 run_on_hosts：临时连接遇到未知指纹直接失败，不在半夜弹确认框
  const fleetOpenUnattended = hostRunner(fleetDeps, true)

  // AI 提问卡（ask_user，见 chatPlusIpc.ts）：发卡等回答，超时 / 停止 = 未回答
  const askBroker = createAskBroker({ send, notify: (t, b, sid) => { if (sys().notifyDesktop !== false) notifyIfUnfocused(win, t, b, sid ? () => send({ type: 'inspection:openSession', sessionId: sid }) : undefined) }, sessionTitle, unattended: (sid) => unattended.has(sid) })
  // Skill 库在下面 registerSkills 里创建（它要接进已建好的 controller），这里先给个持有者：
  // controller 的 configEntities 闭包要用它，调用发生在用户交互之后，那时早已填上
  const skillsRef: { current?: LocalSkills } = {}
  // Agent 库同理由 registerAgents 创建；cfg.agentDef 闭包读它（调用发生在用户交互之后）
  const agentsRef: { current?: LocalAgents } = {}
  // dsh 是进程内库：没有 MCP 协议层、没有 bridge 端口、没有会话进程池。
  // 终端能力直接注册成 dsh 工具，授权走 tools/pre-execute 三态网关。
  const controller = new DshController({
    baseDir: paths.sessions,
    terminals,
    resolveHostKey: (tid) => termHostKey.get(tid) ?? 'local',
    decide: (sid, hk, needed, cmd) => safety.leaseDecide(sid, hk, cmd, decideCmd(sid, hk, needed, cmd)),   // 叠上限时提权
    layeredRules: safety.layeredRules,
    reviewCommand: (r) => safety.review(r),
    isReadOnly: isReadOnlyCommand,   // 非只读的 exec 要求带回滚方案（生产缺失直接拒，见 terminalTools.rollbackDeny）
    grant: (sid, hostKey, level) => auth.grant(sid, hostKey, level),
    audit: (rec) => {
      // 运行日志不记命令原文（可能带口令，如 mysql -pxxx），只记结论；命令原文只在执行记录里
      // 落「执行记录」：主机标识和终端名在记录时取（终端之后可能已关）
      auditRaw({
        ...rec,
        // MCP 调用没有终端：hostKey 记 mcp:<服务名>，终端名位置显示工具名
        // run_on_hosts 不经终端：工具层直接给了主机 id 与名字
        hostKey: rec.hostKey ?? (rec.mcpServer ? `mcp:${rec.mcpServer}` : termHostKey.get(rec.terminalId) ?? 'local'),
        terminalTitle: rec.terminalTitle ?? rec.mcpTool ?? terminals.list().find((t) => t.id === rec.terminalId)?.title,
        ...(mobileDecided === rec.sessionId && /^(allow:|deny:user)/.test(rec.decision) ? { via: 'mobile' as const } : {}),
      }, { logLabel: 'cmd' })
    },
    requestApproval,
    requestPlan,
    requestAsk: (r, s) => askBroker.request(r, s),
    execTimeoutMs: () => sys().execTimeoutSec * 1000,
    skillsRoot: join(paths.root, 'skills'),
    // Agent（角色）定义：按 id 现读（项目内目录随会话工作目录变化）；库在下面 registerAgents 里创建
    agentDef: (id, workDir) => agentsRef.current?.read(id, workDir) ?? Promise.resolve(undefined),
    agentList: (workDir) => agentsRef.current?.list(workDir) ?? Promise.resolve([]),
    contextLimitTokens: () => AUTO_COMPACT_CAP,   // 实际阈值 = min(600K, 模型上下文窗口 × 60%)，见 dsh-controller compaction.ts
    contextResetSteps: () => sys().contextResetSteps,
    subagentTimeoutSec: () => sys().subagentTimeoutSec,
    subagentMaxConcurrent: () => sys().subagentMaxConcurrent,
    probeWaitingInput: (tail: string, sid?: string): Promise<boolean> => controller.probeWaitingInput(tail, sid),
    decideInput: (prompt: string, context?: string, sid?: string): Promise<string | undefined> => controller.decideInput(prompt, context, sid),
    // 子代理没有用户在旁边：「等输入」一律按 auto 自己答（答不了由 noHandoff 退回中止，不会把终端干等着）
    interactivePolicy: (sid?: string): 'abort' | 'auto' | 'handoff' => (sid && controller.isSubagent(sid) ? 'auto' : sys().interactivePolicy),
    isSubagentSession: (sid: string): boolean => controller.isSubagent(sid),
    createLocalTerminal: (sessionId) => openTerminal(sessionId, 'local'),
    createSshTerminal: (sessionId, hostId) => openTerminal(sessionId, hostId),
    // 分级 + 该主机的记忆卡标题（全文在用到该主机后经系统提示「主机记忆库」段注入）
    hostMeta: (tid) => {
      const hostKey = termHostKey.get(tid) ?? 'local'
      const titles = memory.titles(hostKey)
      return { ...(hostKey === 'local' ? {} : { env: hostOf(hostKey)?.env }), ...(titles.length ? { memory: titles } : {}) }
    },
    // AI 终端清单里带上各终端最近知道的 cwd（不触发 pwd 探测），问目录时不用为此跑命令、弹授权
    terminalCwd: (tid) => terminals.cachedCwd(tid),
    // AI 读 / 写应用设置（白名单见 shared/ai/appSettings.ts）。写入走 SettingsStore.save 落盘：
    // 字号 / 主题这类立即生效，超时、上下文阈值等要下次读取才用到新值
    appSettings: () => settings.get() as unknown as Record<string, unknown>,
    saveAppSettings: (patch) => {
      const cur = settings.get()
      if (!cur.system) return { applied: [] }
      const { next, applied } = mergeSystemPatch(cur.system, patch)
      if (applied.length) {
        settings.save({ ...cur, system: next })
        // 界面侧的外观（终端字号 / 配色 / 字体）来自渲染层的内存单例，不广播的话只有重启才生效
        send({ type: 'app:settingsChanged', patch })
      }
      return { applied }
    },
    /**
     * 四类可配置实体（Skill / 数据库连接 / 模型配置 / MCP）：AI 能列、能新建与修改，删除不在工具里。
     * 校验在 shared/ai/entityConfig.ts 做完，这里只管落盘；密钥一律不经过 AI：
     *  - 数据库连接：密码只接受密钥保险箱里的名称（secretNames 校验）
     *  - 模型配置：apiKey 完全不碰，新建的配置要用户自己去填
     *  - MCP：env / headers 的敏感值已被换成中文占位，存的就是占位文本
     */
    configEntities: {
      list: (kind) => {
        switch (kind) {
          case 'skill': return (skillsRef.current?.list() ?? Promise.resolve([])) as unknown as Record<string, unknown>[]
          case 'db_connection': return (ctx.dbConns?.list() ?? []) as unknown as Record<string, unknown>[]
          case 'model_profile': return (settings.get().modelProfiles ?? []) as unknown as Record<string, unknown>[]
          case 'mcp_server': return mcpStore.list() as unknown as Record<string, unknown>[]
        }
      },
      secretNames: () => { try { return vault.values().map((s) => s.name) } catch { return [] } },
      saveSkill: async (input) => {
        const lib = skillsRef.current
        if (!lib) throw new Error(tr('Skill 库还没准备好，稍后再试'))
        const before = await lib.list()
        const created = !before.some((s) => s.name === input.name)
        await lib.save({ name: input.name, description: input.description, body: input.body }, created ? undefined : input.name)
        if (input.enabled !== undefined || input.modelInvocable !== undefined) {
          await lib.setFlags(input.name, { enabled: input.enabled, modelInvocable: input.modelInvocable })
        }
        return { name: input.name, created }
      },
      saveDbConn: (conn) => {
        if (!ctx.dbConns) throw new Error(tr('数据库模块还没准备好，稍后再试'))
        const r = ctx.dbConns.upsert(conn)
        return { id: r.conn.id, name: r.conn.name, created: r.created }
      },
      saveModelProfile: (draft) => {
        const cur = settings.get()
        const list = cur.modelProfiles ?? []
        const prev = draft.id ? list.find((p) => p.id === draft.id) : undefined
        const id = draft.id ?? newProfileId()
        const next: ModelProfile = {
          id,
          name: draft.name,
          provider: draft.provider as ModelProfile['provider'],
          model: draft.model,
          baseUrl: draft.baseUrl ?? prev?.baseUrl ?? providerMeta(draft.provider).defaultBaseUrl,
          ...(draft.contextWindow !== undefined ? { contextWindow: draft.contextWindow } : prev?.contextWindow ? { contextWindow: prev.contextWindow } : {}),
          ...(draft.thinking ? { thinking: draft.thinking } : prev?.thinking ? { thinking: prev.thinking } : {}),
          ...(draft.protocol ? { protocol: draft.protocol as ModelProfile['protocol'] } : prev?.protocol ? { protocol: prev.protocol } : {}),
          ...(draft.multimodal !== undefined ? { multimodal: draft.multimodal } : prev?.multimodal !== undefined ? { multimodal: prev.multimodal } : {}),
        }
        settings.save({ ...cur, modelProfiles: prev ? list.map((p) => (p.id === id ? next : p)) : [...list, next] })
        // 新建的配置没有 Key（apiKey 不经 AI），hasApiKey 一定是 false
        return { id, name: next.name, created: !prev, needsApiKey: !prev?.hasApiKey }
      },
      saveMcpServer: (draft) => {
        const before = mcpStore.list()
        const created = !draft.id || !before.some((s) => s.id === draft.id)
        const saved = mcpStore.save({
          ...(draft.id ? { id: draft.id } : {}),
          name: draft.name,
          transport: draft.transport,
          ...(draft.enabled !== undefined ? { enabled: draft.enabled } : {}),
          ...(draft.command ? { command: draft.command } : {}),
          ...(draft.args?.length ? { args: draft.args } : {}),
          ...(draft.cwd ? { cwd: draft.cwd } : {}),
          ...(draft.url ? { url: draft.url } : {}),
          ...(draft.env ? { env: draft.env } : {}),
          ...(draft.headers ? { headers: draft.headers } : {}),
        } as McpServerInput)
        void applyMcp()   // 立即重连，用户在设置页能看到状态
        return { id: saved.id, name: saved.name, created }
      },
    },
    proposeMemory: (sessionId, req) => {
      // scope=project：AI 拿不到项目 id，这里按当前会话所属项目补上（会话不在项目里 → target 为空，buildProposal 会拒绝）
      const target = req.scope === 'project' && !req.target
        ? ctx.sessionStore.list().find((m) => m.id === sessionId)?.projectId ?? ''
        : req.target
      const p = memory.propose(req.scope === 'project' ? { ...req, target } : req)
      send({ type: 'memory:proposal', proposalId: randomUUID(), sessionId, ...p })
      return { targetLabel: p.targetLabel }
    },
    hostMemory: (keys, window, projectId) => {
      const project = projectId ? ctx.projectStore.get(projectId) : undefined
      const mem = memory.context(keys, window, project)
      if (!project) return mem
      // 项目进展：只注入 INDEX.md（短索引 + 详情目录提示），详情由模型按需 read_file
      const progress = ctx.projectProgress.promptText(project.id)
      return [mem, progress].filter(Boolean).join('\n\n')
    },
    // 跨主机提问：只给名称 / id / 分组 / 环境；只读判定同巡检白名单
    fleetHosts: () => hostStore.list().map((h) => ({ id: h.id, label: h.label, ...(h.group ? { group: h.group } : {}), ...(h.env ? { env: h.env } : {}) })),
    runOnHosts: (hosts, command, ms, signal, sid) => runOnHosts(hosts, sid && unattended.has(sid) ? fleetOpenUnattended : fleetOpen, command, ms, signal),
    customRules: () => sys().customRules,
    aiSecrets,
    secretVault: vault,
    mcp,
    trustOf: (sid) => auth.getTrust(sid),
    // 四档执行模式是唯一信任控制入口：控制器的读写都落在注册表（持久化到 auth.json）
    execModeOf: (sid) => auth.getExecMode(sid),
    setExecMode: (sid, mode) => auth.setExecMode(sid, mode),
    isUnattended: (sid) => unattended.has(sid),
    recordUsage,
    uploadFile: async (localPath, terminalId, targetDir) => {
      const hostKey = termHostKey.get(terminalId)
      if (!hostKey || hostKey === 'local') throw new Error('upload_requires_ssh_terminal: terminal_id 必须是 SSH 终端')   // i18n-ignore 工具报错给模型看
      const opts = hostStore.resolveConnectOpts(hostKey)
      const encrypt = sys().uploadEncrypt
      await transfer.upload(opts, localPath, targetDir, encrypt, hostKey)
      return { host: `${opts.username}@${opts.host}`, encrypted: encrypt }
    },
    readFile: async (terminalId, p) => {
      const fa = await fileAccessOf(terminalId)
      const buf = await fa.read(await fa.resolve(p))
      return buf && decodeText(buf, fa.encoding)
    },
    writeFile: async (terminalId, p, content) => {
      const fa = await fileAccessOf(terminalId)
      const data = Buffer.from(encodeText(content, fa.encoding))
      const target = await fa.resolve(p)
      // 父目录不存在就自动建（本地 mkdir -p / SSH 逐级 mkdir）：以前直接写会 ENOENT，
      // AI 只好再跑一条 mkdir，用户被迫多点一次授权卡
      return { ...await writeEnsureDir(fa, target, data), hash: sha256(data) }   // hash：按回合撤销时判断是否已被后续改动覆盖
    },
    // 落到 ~/Downloads/lingshell/：不混进会话工作目录（常是代码仓库），位置固定好找；重名加时间前缀不覆盖
    downloadFile: async (terminalId, remotePath) => {
      const hostKey = termHostKey.get(terminalId)
      if (!hostKey || hostKey === 'local') throw new Error('download_requires_ssh_terminal: terminal_id 必须是 SSH 终端')   // i18n-ignore 工具报错给模型看
      const opts = hostStore.resolveConnectOpts(hostKey)   // 与 transfer:download 同：仅已保存主机
      const dir = join(app.getPath('downloads'), 'LingShell')
      await mkdir(dir, { recursive: true })
      const name = posix.basename(remotePath)
      const localName = existsSync(join(dir, name)) ? `${Date.now()}_${name}` : name
      return { localPath: await transfer.download(opts, remotePath, dir, localName) }
    },
    // 一套模型配置（缺省 / 已删 = 默认配置），明文 key 只在主进程内
    resolveSettings: (profileId) => {
      const p = settings.resolveProfile(profileId)
      return { profileId: p.id, provider: p.provider, model: p.model, baseUrl: p.baseUrl, apiKey: p.apiKey, contextWindow: p.contextWindow, compactRatio: p.compactRatio, thinking: p.thinking, protocol: p.protocol, multimodal: p.multimodal }
    },
    listTerminals: () => terminals.list().map((t) => ({ id: t.id, title: t.title, type: t.type, os: t.os })),
    beforeChange: (sid, tids, cmd) => hostCheck().beforeChange(sid, tids, cmd),   // 变更保险（见 hostCheck.ts）
    sideExec: createSideExec(terminals),   // AI 后台任务走旁路通道，包装命令不进用户终端（见 bgJobExec.ts）
    sessionStore: {
      upsert: (m) => sessionStore.upsert(m),
      remove: (id) => sessionStore.remove(id),
      list: () => sessionStore.list(),
      touch: (id, at) => sessionStore.touch(id, at),
    },
    log: (level, message, data) => log(level, 'main', 'dsh', message, data),
  })
  controllerRef.current = controller

  controller.onEvent(send)
  // 项目进展摘要：每轮成功结束后，把「用户问题 + 助手最终答复」压成一条摘要写入项目进展文件
  // （INDEX.md 注入上下文；<会话id>.md 与 BY_BRANCH.md 供模型按需 read_file）。
  const lastAssistantText = new Map<string, string>()
  const lastUserPrompts = new Map<string, string[]>()
  // 分支不带缓存：以回合结束时工作目录实际所在分支为准（用户可能在本轮里切分支）
  const gitBranchOf = async (dir?: string): Promise<string | undefined> => {
    if (!dir) return undefined
    const r = await runSh('git rev-parse --abbrev-ref HEAD', { cwd: dir, timeoutMs: 2000 }).catch(() => undefined)
    const branch = r && r.code === 0 ? r.output.trim().split('\n')[0] : undefined
    return branch || undefined
  }
  controller.onEvent((ev) => {
    if (ev.type === 'agent:turnStarted') {
      lastAssistantText.delete(ev.sessionId); lastUserPrompts.delete(ev.sessionId)
      return
    }
    if (ev.type === 'agent:turnFailed') {
      lastAssistantText.delete(ev.sessionId); lastUserPrompts.delete(ev.sessionId)
      return
    }
    if (ev.type === 'agent:itemUpdated') {
      if (ev.kind === 'user_message' && ev.status === 'completed' && ev.text?.trim()) {
        const list = lastUserPrompts.get(ev.sessionId) ?? []
        list.push(ev.text.trim()); lastUserPrompts.set(ev.sessionId, list)
      } else if (ev.kind === 'agent_message' && ev.status === 'completed' && ev.text?.trim()) {
        lastAssistantText.set(ev.sessionId, ev.text)
      }
      return
    }
    if (ev.type !== 'agent:turnCompleted') return
    const text = lastAssistantText.get(ev.sessionId)
    const prompts = lastUserPrompts.get(ev.sessionId) ?? []
    lastAssistantText.delete(ev.sessionId); lastUserPrompts.delete(ev.sessionId)
    if (!text?.trim()) return
    const meta = sessionStore.list().find((m) => m.id === ev.sessionId)
    if (!meta?.projectId) return
    const projectId = meta.projectId
    // 在 turnCompleted 之后查分支 = 本轮结束时的分支（中途切分支也只记最终分支）
    void gitBranchOf(meta.workDir).then((branch) => {
      try {
        ctx.projectProgress.append(projectId, {
          sessionId: meta.id,
          sessionTitle: meta.title,
          ...(branch ? { branch } : {}),
          ...(meta.workDir ? { workDir: meta.workDir } : {}),
          ...(prompts.length ? { prompt: prompts.join('\n') } : {}),
          summary: text.trim(),
        })
      } catch (e) { log('warn', 'main', 'project', `progress append failed: ${String(e)}`) }
    })
  })
  // AI 回合完成 / 出错时提醒（见 turnNotify.ts）：窗口在前台不打扰；点通知回到窗口并切到那个会话（已是当前会话就不切）
  controller.onEvent(createTurnNotifier({
    enabled: () => sys().aiDoneNotify !== false && sys().notifyDesktop !== false,
    unattended: (sid) => unattended.has(sid),   // 巡检结果另有通知（只在异常时弹）
    title: sessionTitle,
    notify: (title, body, sid) => {
      if (userWatching(win) && !appLock.locked) return
      // 点击总是发 openSession：UI 要借它收起仪表盘 / 帮助 / 命令面板；同会话时 selectSession 会去重
      notify(win, title, body, () => send({ type: 'inspection:openSession', sessionId: sid }))
    },
  }))
  // 渲染页开始（重新）加载：活会话在下次界面 reconnect 时重放历史。首次加载时没有活会话，无副作用
  win.webContents.on('did-start-loading', () => controller.markRendererReloaded())

  // agent handlers
  // 项目内新建会话：没显式给工作目录时用项目主目录。项目只提供默认值，会话之后仍可自由改目录。
  ipcMain.handle('agent:createSession', (_e, opts) => {
    type CreateOpts = NonNullable<Parameters<typeof controller.createSession>[0]>
    const o = (opts ?? {}) as CreateOpts
    const project = o.projectId ? ctx.projectStore.get(o.projectId) : undefined
    const merged: CreateOpts = { ...o, ...(project && !o.workDir ? { workDir: project.rootDir } : {}) }
    if (!project) delete merged.projectId
    return controller.createSession(merged)
  })
  // 子代理列表（会话标题栏下拉）：某个会话派过哪些子代理、各自状态
  ipcMain.handle('subagent:list', (_e, sessionId: string) => controller.subagentsOf(String(sessionId ?? '')))
  // 手动停止子代理：给 subagentId 就只停那一条，不传 = 停本会话所有子代理（不碰父会话 / 后台命令）
  ipcMain.handle('subagent:cancel', (_e, sessionId: string, subagentId?: string) =>
    controller.cancelSubagents(String(sessionId ?? ''), typeof subagentId === 'string' && subagentId ? subagentId : undefined))
  // 会话绑定的 Agent（角色）：选择 / 解绑 / 查询
  ipcMain.handle('agent:sessionAgent', (_e, sessionId: string) => controller.sessionAgent(String(sessionId ?? '')))
  ipcMain.handle('agent:setSessionAgent', (_e, sessionId: string, id?: string) =>
    controller.setSessionAgent(String(sessionId ?? ''), typeof id === 'string' && id ? id : undefined))
  // 后台任务（start_background 起的）：状态条 / 任务面板按会话拉还在跑的；取消=真的停掉进程
  ipcMain.handle('bg:list', (_e, sessionId: string) => controller.bgTasksOf(String(sessionId ?? '')))
  ipcMain.handle('bg:cancel', (_e, sessionId: string, jobId?: string) => controller.cancelBgOfSession(String(sessionId ?? ''), jobId ? String(jobId) : undefined))
  ipcMain.handle('agent:listSessions', () => controller.listSessions())
  // 兜底：输入框已限长（INPUT_MAX），这里防绕过界面直接把几 MB 文本塞进模型请求
  const guardPrompt = (p: string): string => {
    if (tooLong(p)) throw new Error(tr('消息太长（{n} 字，上限 {max} 字）：请拆成几条发', { n: p.length, max: INPUT_MAX }))
    return p
  }
  ipcMain.handle('agent:sendTurn', (_e, sessionId: string, prompt: string) => controller.sendTurn(sessionId, guardPrompt(String(prompt ?? ''))))
  ipcMain.handle('agent:interruptTurn', (_e, sessionId: string) => controller.interruptTurn(sessionId))
  // 回合进行中追问（见 DshController.steer）；附件同 attach:send 校验
  ipcMain.handle('agent:steer', (_e, sessionId: string, prompt: unknown, atts: unknown) => controller.steer(String(sessionId), typeof prompt === 'string' ? prompt : '', parseAttachments(atts ?? [])))
  ipcMain.handle('agent:unsteer', (_e, sessionId: string, messageId: unknown) => controller.unsteer(String(sessionId), String(messageId)))
  // Phase 4 多会话持久化
  ipcMain.handle('agent:listPersisted', () => sessionStore.list())
  ipcMain.handle('agent:reconnectSession', async (_e, id: string) => {
    const meta = sessionStore.list().find((m) => m.id === id)
    if (!meta) throw new Error('session_not_found')
    const info = await controller.reconnectSession(meta)
    // 渲染页重载 / 切到正在跑的会话：回放故意不发 turn 事件，这里按主进程里的真实状态补一个，
    // 否则界面不知道这一轮还在跑（不显示停止按钮，发消息也走错分支）
    const turnId = controller.activeTurn(id)
    if (turnId) send({ type: 'agent:turnStarted', sessionId: id, turnId })
    const stepLimit = controller.stepLimitOf(id)
    if (stepLimit) send({ type: 'agent:stepLimit', sessionId: id, ...stepLimit })
    // 重载前还没处理的授权 / 计划卡重新发给界面（卡片只在内存里，重载后丢了就没人能批准）
    for (const c of pendingCards.values()) if (c.sid === id) send(c.ev)
    return info
  })
  ipcMain.handle('agent:deleteSession', async (_e, id: string) => { await controller.deleteSession(id); auth.revokeSession(id); clearCardsOnTurnEnd(id) })
  ipcMain.handle('agent:renameSession', (_e, id: string, title: string) => controller.renameSession(id, title))
  ipcMain.handle('agent:setSessionArchived', (_e, id: string, archived: boolean) => controller.setSessionArchived(id, !!archived))
  ipcMain.handle('agent:autoTitle', (_e, id: string, text: string) => controller.autoTitle(String(id ?? ''), String(text ?? '')))
  // 会话拖拽排序：orderedIds 是这一组（项目 / 未归类）从上到下的完整顺序，写回 sortOrder（0 起）
  ipcMain.handle('agent:reorderSessions', (_e, _projectId: string | null, orderedIds: string[]) => {
    const ids = Array.isArray(orderedIds) ? orderedIds.map(String) : []
    sessionStore.reorder(ids)
  })
  ipcMain.handle('agent:setWorkDir', (_e, sessionId: string, workDir: string) => controller.setWorkDir(sessionId, workDir))
  ipcMain.handle('agent:resetContext', (_e, sessionId: string, seed?: string) => controller.resetContext(sessionId, seed))
  // 接续：用摘要开新会话（源会话保留在列表里，工作目录 / 模型配置照搬）
  ipcMain.handle('agent:continueSession', (_e, srcId: string, opts?: { title?: string }) => controller.continueSession(srcId, opts))
  // 手动压缩上下文：聊天头部用量百分比点击 → dsh CompactionEngine.compactNow
  ipcMain.handle('agent:compact', (_e, sessionId: string) => controller.compactNow(sessionId))
  // 设置里改过模型配置（上下文窗口 / 压缩阈值）：让所有空闲会话重算并重推用量，界面百分比立刻跟着变
  ipcMain.handle('agent:refreshUsage', () => controller.refreshUsageAll())
  ipcMain.handle('agent:search', (_e, query: string) => controller.searchSessions(query))
  // 终端里自然语言写命令：一次性补全，30s 超时；只收描述 + 系统 / 目录 / 生产标记（不带终端内容）。报错原样抛，界面 nlErrorText 翻译
  ipcMain.handle('agent:suggestCommand', async (_e, req: NlCommandRequest) => {
    const description = String(req?.description ?? '').trim().slice(0, 500)
    if (!description) throw new Error(tr('无法转换成命令：描述为空'))
    const os = (['linux', 'macos', 'windows'] as const).find((x) => x === req?.os) ?? 'unknown'
    const p = buildNlCommandPrompt({ description, os, cwd: typeof req?.cwd === 'string' ? req.cwd.slice(0, 500) : undefined, prod: req?.prod === true })
    const r = sanitizeNlCommand(await controller.complete(p.system, p.user, AbortSignal.timeout(30_000), 'nl-command'))
    if ('error' in r) throw new Error(r.error)
    return r.command
  })
  // AI 与终端联动：预测下一条命令 / 录像 AI 摘要（见 aiLinkIpc.ts）
  registerAiLink({ handle: (ch, fn) => ipcMain.handle(ch, fn), complete: (s, u, sig, src) => controller.complete(s, u, sig, src),
    redact: (t) => redactForAi(t), castPath: (id) => recordingPath(paths.recordings, id) })

  // auth handlers
  ipcMain.handle('auth:decide', (_e, approvalId: string, ans: ApprovalAnswer) => { decideApproval(approvalId, ans) })
  // 授权按 hostKey（'local' / hostId / 'host:port'）记录；前端 AuthDrawer 直接传 hostKey，这里透传给 auth。
  ipcMain.handle('auth:listForSession', (_e, sid: string) => auth.listForSession(sid).map((r) => ({ hostKey: r.terminalId, level: r.level })))
  ipcMain.handle('auth:grant', (_e, sid: string, hostKey: string, level: 'read' | 'write') => auth.grant(sid, hostKey, level))
  ipcMain.handle('auth:revoke', (_e, sid: string, hostKey: string) => auth.revoke(sid, hostKey))
  // 旧的三档「会话信任档」IPC 已下线：信任档由四档执行模式派生（safety:execMode / safety:setExecMode）
  ipcMain.handle('audit:listForSession', (_e, sid: string) => auditStore.listForSession(sid))
  ipcMain.handle('audit:listRecent', () => auditStore.listRecent())
  // 用量统计：聚合在主进程做，渲染层只拿汇总
  // 回填底栏：该会话最近一次请求的性能快照（tok/s / 缓存率 / thinking），重启或切会话后还能看到
  ipcMain.handle('usage:lastRequest', (_e, sid: string) => {
    const id = String(sid ?? '')
    if (!id) return null
    const rec = usageStore.list().filter((r) => r.sessionId === id).pop()
    if (!rec) return null
    return {
      outputTokens: rec.output, inputTokens: rec.input, cacheReadTokens: rec.cacheRead,
      ...(rec.ms ? { ms: rec.ms } : {}),
      ...(rec.thinking ? { thinkingTokens: rec.thinking } : {}),
      ...(!rec.thinking && rec.thinkChars ? { thinkingChars: rec.thinkChars } : {}),
    }
  })
  ipcMain.handle('usage:summary', (_e, range: UsageRange) => summarizeUsage(usageStore.list(), settings.getUsagePrices(), range))
  ipcMain.handle('usage:session', (_e, sid: string) => ({ ...sessionUsage(usageStore.list(), settings.getUsagePrices(), sid), currency: settings.getUsagePrices().currency }))
  ipcMain.handle('usage:getPrices', () => settings.getUsagePrices())
  ipcMain.handle('usage:savePrices', (_e, p: UsagePrices) => settings.saveUsagePrices(p))
  // 还原 AI 改过的文件：路径只从审计记录里取。覆盖前照样备份当前内容，并记一条 restored（它也能再还原，即撤销还原）
  ipcMain.handle('audit:restore', async (_e, sid: string, at: string) => {
    const rec = auditStore.find(sid, at)
    if (!rec?.filePath || !rec.backupPath) throw new Error(tr('该记录没有可还原的备份'))
    const fa = await fileAccessOfHost(rec.hostKey)
    const max = rec.decision === 'file_edit_external' ? EXT_EDIT_MAX_BYTES : MAX_FILE_BYTES   // 外部编辑可能是大文件，按其上限还原
    const original = await fa.read(rec.backupPath, max)
    if (original === undefined) throw new Error(tr('备份文件已不存在：{path}', { path: rec.backupPath }))
    const r = await writeWithBackup(fa, rec.filePath, original, new Date(), max)
    auditRaw({
      sessionId: sid, terminalId: rec.terminalId, terminalTitle: rec.terminalTitle, hostKey: rec.hostKey,
      command: `还原 ${rec.filePath} ← ${rec.backupPath}`, decision: 'restored', filePath: rec.filePath, backupPath: r.backupPath,   // i18n-ignore 执行记录原文
    }, { logLabel: 'restore', logCommand: true })
  })
  registerModelProfiles({   // 多模型配置：测试连接 + 会话级切换模型（见 modelProfilesIpc.ts）
    handle: (ch, fn) => ipcMain.handle(ch, fn),
    stored: (id) => { const p = settings.get().modelProfiles?.find((x) => x.id === id); return p && { provider: p.provider, apiKey: settings.getProfileKey(id) } },
    setSessionModel: (sid, pid) => controller.setSessionModel(sid, pid),
    sessionModel: (sid) => controller.sessionModel(sid),
    setSessionThinking: (sid, level) => controller.setSessionThinking(sid, level),
    sessionThinking: (sid) => controller.sessionThinking(sid),
  })
  // 设置 → Skills（见 skillsIpc.ts）：<数据目录>/skills，接到 dsh 的 ctx.skills
  skillsRef.current = registerSkills({ handle: (ch, fn) => ipcMain.handle(ch, fn), root: join(paths.root, 'skills'), attach: (lib) => controller.attachSkills(lib), openPath: (p) => shell.openPath(p), log: (lv, m, d) => log(lv, 'main', 'skills', m, d),
    builtinDir: findBuiltinSkills(),
    pickPath: async (kind) => (await dialog.showOpenDialog(win, kind === 'folder' ? { title: tr('选择 Skill 文件夹（含 SKILL.md）'), properties: ['openDirectory'] } : { title: tr('选择 Skill 包'), properties: ['openFile'], filters: [{ name: tr('Skill 包'), extensions: ['zip', 'skill'] }] })).filePaths[0] })

  // 设置 → Agents（见 agentsIpc.ts）：<数据目录>/agents，接进控制器的 cfg.agentDef
  agentsRef.current = registerAgents({
    handle: (ch, fn) => ipcMain.handle(ch, fn), root: join(paths.root, 'agents'),
    attach: () => { /* 库对象由返回值持有 */ }, openPath: (p) => shell.openPath(p),
    log: (lv, m, d) => log(lv, 'main', 'agents', m, d),
  })
  // 内置角色（dev / ops）：首次启动生成，升级时只覆盖用户没改过的
  void agentsRef.current.ensureBuiltins().catch((e) => log('warn', 'main', 'agents', `内置角色初始化失败：${String(e)}`))   // i18n-ignore 日志

  // 第三方导入：Claude Code / Codex / Cursor 的 agents / skills / MCP（只读对方目录，写我们自己的库）
  registerImport({
    handle: (ch, fn) => ipcMain.handle(ch, fn),
    agents: () => agentsRef.current!,
    skills: () => skillsRef.current!,
    saveMcp: (input) => { mcpStore.save(input); void applyMcp() },
    openPath: (p) => shell.openPath(p),
    log: (lv, m, d) => log(lv, 'main', 'import', m, d),
  })

  // AI 对话附件：选择文件 / 目录 / 图片、带附件发送、历史回放取图、打开附件（见 attachIpc.ts）
  registerAttachments({ handle: (ch, fn) => ipcMain.handle(ch, fn), send: (sid, p, a) => controller.sendTurn(sid, p, a), readImage: (id) => controller.readImage(id), openPath: (p) => shell.openPath(p),
    copyImage: async (dataUrl) => {
      const img = nativeImage.createFromDataURL(dataUrl)
      if (img.isEmpty()) throw new Error(tr('无法读取图片'))
      const png = img.toPNG()
      // Electron 45 起剪贴板是异步 ClipboardItem API（没有 writeImage）
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })])
    },
    saveImage: async (dataUrl, name) => {
      const m = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([\s\S]*)$/.exec(dataUrl)
      if (!m) throw new Error(tr('非法的图片数据'))
      const ext = m[1] === 'jpeg' ? 'jpg' : m[1]
      const base = (name || tr('图片')).replace(/[\\/:*?"<>|]/g, '_').trim() || tr('图片')
      const defaultName = /\.[a-z0-9]+$/i.test(base) ? base : `${base}.${ext}`
      const r = await dialog.showSaveDialog(win, { defaultPath: defaultName, filters: [{ name: tr('图片'), extensions: [ext] }] })
      if (r.canceled || !r.filePath) return undefined
      await writeFile(r.filePath, Buffer.from(m[2], 'base64'))
      return r.filePath
    },
    clipboardFiles: async () => {
      if (process.platform !== 'win32') return []
      // Electron 45 起剪贴板改成异步 API、readBuffer 已移除：资源管理器复制文件在 Windows 上是
      // 原始格式 FileNameW，经 osclipboard 自定义 MIME 读回字节再交给 parseFileNameW
      try {
        const items = await clipboard.read()
        for (const it of items) {
          const t = it.types.find((x) => x.toLowerCase().includes('filenamew'))
          if (!t) continue
          const blob = await it.getType(t) as Blob
          return parseFileNameW(Buffer.from(await blob.arrayBuffer()))
        }
      } catch (e) {
        log('warn', 'main', 'attachments', `读取剪贴板文件失败：${String(e)}`)   // i18n-ignore 日志
      }
      return []
    },
    pick: async (k) => (await dialog.showOpenDialog(win, k === 'dirs' ? { title: tr('选择目录'), properties: ['openDirectory', 'multiSelections'] } : k === 'images' ? { title: tr('选择图片'), properties: ['openFile', 'multiSelections'], filters: [IMAGE_FILTER] } : { title: tr('选择文件'), properties: ['openFile', 'multiSelections'] })).filePaths })
  // 对话：编辑重发 / 从这里分叉 / 重新生成（见 chatForkIpc.ts）
  registerChatFork({ handle: (ch, fn) => ipcMain.handle(ch, fn), fork: (sid, mid, mode, opts) => controller.forkSession(sid, mid, mode, opts) })

  // 左侧对话增强（见 chatPlusIpc.ts）：提问卡回答、@ 历史会话摘要、跨会话检索、输入框 `!命令`
  registerChatPlus({ handle: (ch, fn) => ipcMain.handle(ch, fn), ask: askBroker, digest: (sid) => controller.sessionDigest(sid), docs: () => controller.searchDocsAll(),
    auditEntries: () => auditStore.listRecent(5000), sessionIds: () => new Set(sessionStore.list().map((m) => m.id)),
    terminal: (id) => terminals.list().find((t) => t.id === id && !hiddenTerms.has(t.id) && t.status !== 'disconnected'),
    exec: (tid, cmd) => terminals.execCapture(tid, cmd, undefined, sys().execTimeoutSec * 1000, wireOf(vault, tid, cmd)),
    redact: (s) => redactForAi(s, true),
    audit: (e) => { auditRaw({ ...e, hostKey: termHostKey.get(e.terminalId) ?? 'local' }) } })
  // 回合末改动汇总 / 按回合撤销（见 turnUndo.ts）：从执行记录聚合，按会话当前 dsh 日志的轮次对上对话里的回合
  registerTurnUndo({ handle: (ch, fn) => ipcMain.handle(ch, fn), entries: (sid) => auditStore.listForSession(sid, 5000),
    dshIdOf: (sid) => sessionStore.list().find((m) => m.id === sid)?.dshId ?? sid, access: fileAccessOfHost, diff: unifiedDiff,
    audit: (e) => { auditRaw(e) } })

  // 一键回滚（见 rollbackIpc.ts）：经同主机的可见终端执行，过同一套规则 / 信任档 / 危险命令判定
  registerRollback({ handle: (ch, fn) => ipcMain.handle(ch, fn), find: (sid, at) => auditStore.find(sid, at), entries: (sid) => auditStore.listForSession(sid, 5000),
    terminals: () => terminals.list().filter((t) => !hiddenTerms.has(t.id) && t.status === 'running').map((t) => ({ id: t.id, title: t.title, hostKey: termHostKey.get(t.id) ?? 'local' })),
    decide: (sid, hk, cmd) => decideCmd(sid, hk, 'write', cmd), isProd: (hk) => hostOf(hk)?.env === 'prod', dangerous: (c) => dangerCheck(c) === 'dangerous',
    // 回滚命令里的密钥占位符同 AI 执行：发进终端前展开（范围不符抛错），结果里的明文换回占位符
    exec: async (tid, cmd) => { const r = await terminals.execCapture(tid, cmd, undefined, sys().execTimeoutSec * 1000, wireOf(vault, tid, cmd)); return { ...r, output: vault.maskText(r.output) } },
    audit: (e) => { auditRaw(e) } })

  // ── 常用任务模板 ──────────────────────────────────────
  const templateStore = new TemplateStore(paths.config)
  ipcMain.handle('templates:list', () => templateStore.list())
  ipcMain.handle('templates:save', (_e, input: TemplateInput) => templateStore.save(input))
  ipcMain.handle('templates:delete', (_e, id: string) => templateStore.delete(id))

  // ── MCP 服务：配置变更后整体 apply（没变的连接不动，只改免确认也不重连）──
  ipcMain.handle('mcp:list', () => mcpStore.list())
  ipcMain.handle('mcp:status', () => mcp.status())
  ipcMain.handle('mcp:save', (_e, input: McpServerInput) => { const r = mcpStore.save(input); void applyMcp(); return r })
  ipcMain.handle('mcp:delete', (_e, id: string) => { mcpStore.delete(id); void applyMcp() })
  ipcMain.handle('mcp:setAutoApprove', (_e, id: string, tools: string[]) => { mcpStore.setAutoApprove(id, tools); void applyMcp() })
  ipcMain.handle('mcp:test', async (_e, input: McpServerInput) => {
    try { return { ok: true, tools: await mcp.test(mcpStore.merge(input)) } }
    catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) } }
  })
  return { controller, openTerminal, mcp, decideApproval, skills: skillsRef.current }
}
