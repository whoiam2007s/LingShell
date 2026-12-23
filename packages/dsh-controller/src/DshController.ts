/* eslint-disable @typescript-eslint/no-explicit-any */
// DeepSeek Harness 版控制器（apps/desktop/src/main/ipc.ts 装配）。
//
// 与旧 CodeWhale 版最大的结构差别：dsh 是**进程内库**，不是外部二进制。
// 于是下面这些整类问题直接不存在，全部删除：
//   SessionProcess（spawn/健康检查）、binary.ts（定位二进制）、portSeq（端口分配）、
//   maxLiveSessions LRU 进程池、idle 看门狗 + 僵尸进程硬重启、mcp.json/config.toml 落盘。
// 一个 Cordis Context 装 N 个 agent，会话切换就是切 agent，没有进程可起可杀。
// 内存里最多留 MAX_LIVE_SESSIONS 个 agent（LRU 释放空闲的，再用时从磁盘日志恢复）。
import { randomUUID, randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve, dirname, sep } from 'node:path'
import { readFile, rm, mkdir, writeFile, appendFile } from 'node:fs/promises'
import { DEFAULT_EXEC_MODE } from '@lingshell/shared'
import type { SessionInfo, AgentEvent, SessionMeta, ApprovalAnswer, ApprovalTarget, McpCallView, TrustLevel, ModelProtocol, ThinkingLevel, ExecMode } from '@lingshell/shared'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import { BG_MAX_MISS, BgTaskRegistry, NoticeLimiter, noticeOverflowText, noticeText, shouldNotify, agentNoticeText, type BgEnded } from './bgWatch.js'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import SessionStore, { buildForkSeed } from '@deepseek-ai/dsh-session'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime, { createUserMessage, assertUsableApiKey } from '@deepseek-ai/dsh-llm'
import { getOrCreateAnonymousUserId } from '@deepseek-ai/dsh-anonymous-user-id'
import ApprovalService from '@deepseek-ai/dsh-user-approval'
// 0.2.1 起不再 default 导出类，模块命名空间本身就是插件（name/Config/apply）
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { StaticWorkingDirectory } from './workingDirectory.js'
import { imageToolDef } from './imageTool.js'
import * as deepseek from '@deepseek-ai/dsh-llm-deepseek'
import * as piAi from '@deepseek-ai/dsh-llm-pi-ai'
import { contextWindowOf, providerMeta, IMAGE_MAX_PER_MESSAGE, IMAGE_MAX_TOTAL_BYTES, base64Bytes, thinkingWireOfModel, tr } from '@lingshell/shared'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import ToolResultPruner from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as ToolSkill from '@deepseek-ai/dsh-tool-skill'
import type { LocalSkills } from './skills.js'
import * as LlmRetry from '@deepseek-ai/dsh-llm-retry'
import { createRelay, createStreamAdapter, contextTokensOf, requestUsageOf, searchableTexts, isNormalEnd, turnIdOf, type DshEvent } from './relay.js'
import {
  terminalToolDefs, decideFor, commitGrant, neededForCall, describeCall, approvalView, targetTerminalsOf, planWrite, explainOf, EXPLAIN_GUIDANCE, rollbackDeny, hostsTouchedBy, fleetTargetsOf, alwaysAskTool,
  buildBgStatusCommand, parseBgStatusOutput, buildStopBackgroundCommand,
  type TerminalToolDeps, type UserOverride, type AgentJobView,
} from './terminalTools.js'
import { unifiedDiff } from './diff.js'
import {
  SUBAGENT_BRIEF, SUBAGENT_MAX_CONCURRENT, checkSubagentTask, clampTimeoutSec, composeSubagentTask,
  parseSubagentSummary, subagentTitleOf, subagentToolDeny, type SubagentPermission, type SubagentRecord, type SubagentResult,
} from './subagent.js'
import { loadSubagentLog, saveSubagentLog, liveLogDir, SUBAGENT_LOG_MAX } from './subagentStore.js'
import { quarantineFlatSessionArtifacts } from './sessionStoreRepair.js'
import { PlanBook, planDecision, planToolDef, sanitizeSteps, PLAN_GUIDANCE, type PlanRequest } from './plan.js'
import { installPromptSection, installTerminalsSection, installWorkDirSection, installMemorySection, installFleetSection, installLanguageSection, installTodayContext, installAgentSection, installAgentCatalogSection, installPlanSection } from './prompt.js'
import { agentToolDeny, buildAgentSection, type AgentDef } from './agents.js'
import { useAgentToolDef, agentCatalogText } from './useAgent.js'
import { PlanProgressStore, type PlanAction } from './planProgress.js'
import { compactionConfig, effectiveLimit, clampCompactRatio, DEEPSEEK_WINDOW, type CompactTarget } from './compaction.js'
import { routeOf, keyEnvOf, usesPiAi, withRoute, deepseekBaseOf, friendlyError, RETRY_POLICY, NO_KEY_PLACEHOLDER, type PiRoute } from './providers.js'
import { mcpDecision, mcpArgsView, stripExplain, MCP_GUIDANCE, type McpManager, type McpToolRef } from './mcp.js'
import { withRedaction, placeholderError, REDACT_GUIDANCE } from './redaction.js'
import { secretError } from './secretVault.js'
import { repairLegacyLog, failureSummary } from './legacyRepair.js'
import { TurnTimesStore } from './turnTimes.js'
import { LocalImageStore, readStoredImage } from './attachments.js'
import * as imagePrune from './imagePrune.js'
import { withPathsBlock, withContextBlocks, type TurnAttachment, type ContextAttachment, type AskRequest, type AskAnswer, type ChatSearchDoc } from '@lingshell/shared'
import { askUserToolDef, ASK_GUIDANCE } from './askUser.js'
import { searchDocs, sessionDigest } from './chatIndex.js'
import { deepseekModels } from './providers.js'
import { forkPoint, forkTitle, seedHasEarlierRefs, forkPreview } from './fork.js'
import { SESSION_TITLE_SYSTEM_PROMPT, cleanSessionTitle, fallbackSessionTitle } from './sessionTitle.js'
import { installRulesSection, previewBlocks, previewBlocksMcp, recentContext, PREVIEW_DENY, PREVIEW_GUIDANCE } from './safety.js'
import { ToolGrants, modeFacts, relaxByMode, grantKeyOf, modeLabelOf, type ExistingGate } from './execGate.js'
import { MAX_AUTO_RETRIES, RetryBudget, isRetryableFormatError, retryPrompt } from './turnRetry.js'
import type { AiReviewResult, AiReviewAction, PlanStep } from '@lingshell/shared'

/** AI 复核请求（弹授权卡前，见 DshControllerConfig.reviewCommand） */
export interface ReviewRequest {
  sessionId: string; tool: string; hostKeys: string[]
  command: string; diff?: string; explain?: string; rollback?: string
  reason: string; risk: 'safe' | 'dangerous'
  context: string           // 会话最近上下文摘要
}
// 会复核的工具：exec 类命令与写文件（读类、上传下载、MCP 不复核）
const REVIEW_TOOLS = new Set(['exec_in_terminal', 'exec_on_terminals', 'start_background', 'write_file'])

/** 派子代理的入参（同步 / 后台两个入口共用） */
export interface SubagentReq {
  task: string
  /** 给人看的一句话标题（界面下拉里只显示它）；缺省取 task 首句 */
  title?: string
  timeoutSec?: number
  contextHint?: string
  tools?: string[]
  permission: SubagentPermission
  parentSessionId: string
}

/** 后台子代理立即返回的信息 */
export interface SubagentJobInfo { jobId: string; title: string; sessionId: string }

// 分叉出的新 dsh 会话的种子：源日志前缀（到 boundary 含）+ dsh 的继承标记
interface ForkSeed { seed: unknown[]; inherited: number; parent: string }

export type LogFn = (level: 'debug' | 'info' | 'warn' | 'error', message: string, data?: unknown) => void

export interface ApprovalRequest {
  sessionId: string; terminalId: string
  needed: 'read' | 'write'
  reason: 'first_access' | 'elevation' | 'mode_confirm' | 'dangerous_command'
  risk: 'safe' | 'dangerous'
  tool: string
  command?: string
  diff?: string     // write_file：原文 → 新内容的 unified diff，授权卡上代替命令展示
  explain?: string  // 模型给的命令说明（exec 类），卡片上显示在命令上方
  targets?: ApprovalTarget[]   // exec_on_terminals：一张卡列出全部目标主机
  mcp?: McpCallView            // MCP 工具调用：服务 / 工具 / 参数 JSON
  rule?: string                // 命中的命令规则描述（卡片上注明「按规则：…」）
  rollback?: string            // exec_in_terminal：AI 给的回滚命令（卡片上与执行命令并排）
  rollbackNote?: string        // 回滚说明
  rollbackMissing?: boolean    // 变更命令却没给回滚方案（非生产照常执行，卡片标黄提醒）
  review?: AiReviewResult      // AI 复核结果（卡片上显示「AI 复核：风险 · 理由」）
}

export interface DshControllerConfig extends TerminalToolDeps {
  baseDir: string                       // 会话数据根目录（jsonl 持久化落在其下）
  // 取一套模型配置（profileId 缺省 / 找不到 = 默认配置；返回的 profileId 是实际用的那套）。
  // 建/重连会话、每回合开始、一次性调用时现读，改了配置下一回合即生效（key/baseUrl 见 applySettings）
  // contextWindow：用户覆盖的上下文窗口（0/缺省 = 按 provider/模型自动）
  // protocol：接口协议（缺省按 protocolOf：DeepSeek = anthropic，其它 = openai）；切协议 = 换路由，下一回合生效
  // multimodal：这套配置开了「支持图片」（附图片的消息只在开了时才发；路由按它声明模型的输入模态）
  resolveSettings(profileId?: string): { profileId?: string; provider: string; model: string; apiKey: string; baseUrl: string; contextWindow?: number; compactRatio?: number; protocol?: ModelProtocol; multimodal?: boolean; thinking?: ThinkingLevel }
  requestApproval(req: ApprovalRequest): Promise<ApprovalAnswer>
  // 计划审批卡（propose_plan）；缺省则该工具报不可用
  requestPlan?(req: PlanRequest): Promise<ApprovalAnswer>
  // AI 提问卡（ask_user）：等用户回答，null = 没回答（超时 / 跳过 / signal 中止）；缺省则该工具报不可用
  requestAsk?(req: AskRequest, signal?: AbortSignal): Promise<AskAnswer | null>
  sessionStore?: {
    upsert(m: SessionMeta): void
    remove(id: string): void
    list(): SessionMeta[]
    touch(id: string, at: string): void
  }
  listTerminals?(): { id: string; title: string; type: string; os?: string }[]
  contextLimitTokens?(): number
  contextResetSteps?(): number
  // 子代理默认超时（秒）：派子代理没显式给 timeout_sec 时用它（设置页「子代理默认超时」，默认 600）
  subagentTimeoutSec?(): number
  // 子代理最大并发：同时最多几个在跑（设置页「子代理最大并发」，默认 3）
  subagentMaxConcurrent?(): number
  // 全局自定义规则（系统设置），每次模型请求现读注入系统提示词
  customRules?(): string
  // 主机记忆库：这些主机（hostKey）相关的记忆卡注入文本（已截断），没有返回 ''。每次模型请求现求值
  hostMemory?(hostKeys: string[], window?: number, projectId?: string): string
  /** 项目活动流：写文件 / 执行命令完成时回调（主进程按会话所属项目落盘；没项目就忽略） */
  projectActivity?(sessionId: string, input: { tool: string; args: Record<string, unknown>; ok: boolean }): void
  // MCP：连接管理器（boot 时把已连上的服务工具注册进来）；授权要看会话信任档与是否无人值守巡检
  mcp?: McpManager
  trustOf?(sessionId: string): TrustLevel
  // 四档执行模式（0.1.6 起唯一的信任控制入口）：注入后由注册表持有并持久化；
  // 没注入时退回控制器内存（单测 / 无注册表的宿主）
  execModeOf?(sessionId: string): ExecMode
  setExecMode?(sessionId: string, mode: ExecMode): void
  isUnattended?(sessionId: string): boolean
  // 每次模型请求的用量（实时事件才报，重连回放不报）→ 用量统计
  recordUsage?(u: { sessionId: string; provider: string; model: string; input: number; cacheRead: number; output: number; unattended?: boolean; source?: string; ms?: number; thinking?: number; thinkChars?: number }): void
  log?: LogFn
  // 分层规则（分组 → 主机 → 工作目录）：本会话用到过的主机 + 会话工作目录 → 注入文本（已截断），没有返回 ''。每次模型请求现求值
  layeredRules?(hostKeys: string[], workDir?: string): string
  // Agent（角色）定义：按 id 取（项目内目录随会话工作目录变化）；找不到返回 undefined
  agentDef?(id: string, workDir?: string): Promise<AgentDef | undefined>
  // 某工作目录可见的角色（全局 + 项目内）：模型自主切换（use_agent）与「可切换的角色」清单用
  agentList?(workDir?: string): Promise<AgentDef[]>
  // 计划进度落盘目录（缺省 <baseDir>/../plans，即 <数据目录>/sessions/plans）
  planDir?: string
  // AI 复核：弹授权卡前调（主进程判断是否在范围内、调复核模型、按设置给出处理方式）；undefined = 不复核
  reviewCommand?(req: ReviewRequest): Promise<{ review: AiReviewResult; action: AiReviewAction } | undefined>
}

type Settings = ReturnType<DshControllerConfig['resolveSettings']>

interface Live {
  info: SessionInfo
  dshId: string           // 当前对应的 dsh 会话 id（首次返回时间侧车按它存）
  window: number         // 本会话模型的上下文窗口（进度条的分母：用量 / 窗口）
  compactRatio: number   // 自动压缩阈值占窗口的比例（默认 0.6，按模型配置）
  provider: string        // 本会话当前生效的 provider / 模型（用量统计按它记）
  model: string
  profileId?: string      // 会话选的模型配置（缺省 = 默认配置）；回合进行中改了从下一个请求起生效
  applied?: string        // 当前生效的配置 id（= resolveSettings 实际用的那套）
  thinking?: ThinkingLevel   // 会话级思考深度覆盖（缺省 = 跟随模型配置）
  route: { provider: string; model: string }   // 当前生效的 dsh 路由，agent/request 每步按它改写
  needsApply?: boolean    // 回合中切了模型 / 思考深度，还没套到 live.route（下一个请求前现套）
  handle: { agent: any; dispose(): Promise<void> }
  relay: (ev: DshEvent) => void
  ctxTokens: number
  steps: number           // 本会话（含重连回放的历史）执行过的模型步数
  compactions: number     // 已完成的自动压缩次数
  lastSummary?: string    // 最近一次压缩的摘要（建议开新会话时当交接总结）
  suggested?: boolean     // 已弹过「建议开新会话」，同一会话不再重复打扰
  stepLimitNotified?: boolean   // 已通知过步数硬上限（同一会话只通知一次）
  lastUsed: number        // 最近使用时间（LRU 释放用）
  turning: boolean        // 有一轮正在跑
  compacting?: boolean    // 正在（自动）压缩：手动压缩要避开，否则引擎会判 busy / surface changed
  manualCompacting?: boolean  // 手动压缩进行中：界面已经点了压缩，不再弹「正在自动压缩」提示条
  turn?: unknown          // 正在跑的 dsh 轮次（turn/start 记、turn/end 清）：执行记录据此标 turnId（按回合撤销）
  reqFirstAt?: number     // 本次模型请求首个输出增量的到达时间（未用；保留给 TTFT）
  reqStartAt?: number     // 本次模型请求开始时间（step/start）—— 速率的分母
  thinkChars?: number     // 本次请求的思考过程字符数（provider 不给 reasoning token 时用这个兜底）
  agentId?: string        // 会话绑定的 Agent（角色）id
  agentPrompt?: string    // Agent 正文拼好的系统提示段（空 = 不注入）
  agentTools?: string[]   // Agent 的工具白名单（只收窄，不能扩权）
}

// 内存里最多保留的会话数；超出时释放最久没用且空闲（不在跑、无待授权）的。被释放的会话再用时自动从磁盘日志恢复。
export const MAX_LIVE_SESSIONS = 5

// 单会话模型步数硬上限：超过后禁止在旧会话继续发送/重新生成，必须拆分新对话
export const SESSION_STEP_LIMIT = 5000
const stepLimitError = () => new Error(tr('本会话已超过 {limit} 步上限，请拆分新对话后继续', { limit: SESSION_STEP_LIMIT }))

export class DshController {
  private ctx?: Context
  private booting?: Promise<Context>
  // DeepSeek 路由 → 地址（适配器的 options 每次请求现读它，改地址不用重新注册）
  private dsRoutes = new Map<string, { baseURL: string; model: string; multimodal: boolean }>()
  private get attachmentRoot(): string { return join(this.cfg.baseDir, 'attachments') }
  private piAiFiber?: { update(config: any): unknown }
  private piRoutes: Record<string, PiRoute> = {}
  private compactionFiber?: { update(config: any): unknown }
  private compactKey = ''
  private compactTargets: CompactTarget[] = []
  private keyEnvs = new Set<string>()
  private sessions = new Map<string, Live>()
  private starting = new Map<string, Promise<SessionInfo>>()
  private listeners = new Set<(ev: AgentEvent) => void>()
  private times: TurnTimesStore
  private planProgress: PlanProgressStore
  /** 工作目录 → 可见角色（「可切换的角色」清单：同步读缓存，异步刷新） */
  private agentCatalogByDir = new Map<string, AgentDef[]>()

  constructor(private cfg: DshControllerConfig) {
    this.times = new TurnTimesStore(cfg.baseDir ? join(cfg.baseDir, 'chat-times') : undefined)
    this.planProgress = new PlanProgressStore(
      cfg.planDir ?? (cfg.baseDir ? join(cfg.baseDir, '..', 'plans') : ''),
      (sessionId, p) => this.emit({ type: 'agent:planProgress', sessionId, progress: p }),
      (lv, m, d) => cfg.log?.(lv, m, d),
    )
    // 执行记录统一补上所属 dsh 会话与轮次（回合末改动汇总 / 按回合撤销据此聚合，见 shared/ai/turnChanges.ts）
    this.cfg = { ...cfg, audit: (rec) => cfg.audit({ ...rec, ...this.turnTag(rec.sessionId) }) }
  }
  private turnTag(sessionId: string): { dshId?: string; turnId?: string } {
    const live = this.sessions.get(sessionId)
    return live?.turn === undefined ? {} : { dshId: live.dshId, turnId: `turn_${live.turn}` }
  }
  /** 会话当前正在跑的轮（没在跑返回 undefined）：变更保险按轮记快照 */
  turnOf(sessionId: string): { dshId: string; turnId: string } | undefined {
    const t = this.turnTag(sessionId)
    return t.dshId && t.turnId ? { dshId: t.dshId, turnId: t.turnId } : undefined
  }

  onEvent(h: (ev: AgentEvent) => void): () => void { this.listeners.add(h); return () => this.listeners.delete(h) }
  private emit(ev: AgentEvent) { this.listeners.forEach((h) => h(ev)) }

  // ── 引导：整个应用一个 Context，懒启动 ─────────────────
  private boot(): Promise<Context> {
    if (this.ctx) return Promise.resolve(this.ctx)
    return this.booting ??= (async () => {
      const ctx = new Context()
      // Cordis 的注入是**静默等待**：缺依赖既不报错也不启动，服务就是 undefined。
      // ToolRuntime.inject=['systemPrompt']；AgentLoop.inject=['agents','sessions','llm','tools','systemPrompt']。
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(SessionStore)
      // 0.2 起 AgentLoop / TokenMeter / LlmRetry 都依赖会话投影服务（sessionProjections）
      await ctx.plugin(SessionProjections)
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(ApprovalService)
      await ctx.plugin(ToolRuntime, { mode: 'native' })
      const sessionsRoot = join(this.cfg.baseDir, 'dsh-sessions')
      // dsh 的 JSONL 存档只认 <root>/<项目目录>/<会话id>/；根目录下任意一个目录里直接躺着 *.jsonl 都会被
      // 判成「不支持的扁平布局」并抛错，而这个异常会顺着列表 / 恢复 / 新建一起去 —— 表现为「所有历史会话
      // 和新建会话都不能用」。0.1.20 的子代理 live.jsonl 就踩过（现已改到会话存档之外）。老机器上留下的
      // 坏目录不会自己消失，所以开机先把它们挪进隔离区（一个字节不删），再启动持久化。
      try {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-')
        const moved = await quarantineFlatSessionArtifacts(sessionsRoot, join(this.cfg.baseDir, 'repaired', 'session-artifacts', stamp))
        if (moved.length) this.cfg.log?.('warn', 'flat session artifacts quarantined', { root: sessionsRoot, moved })
      } catch (e) {
        this.cfg.log?.('warn', 'flat session artifact repair failed', { err: String(e).slice(0, 300) })
      }
      await ctx.plugin(JsonlPersistence as any, { root: sessionsRoot })
      // 图片附件存档（ctx.attachments）：用户消息里的图片块只存引用，适配器发请求时经它读字节（见 attachments.ts）
      await ctx.plugin(LocalImageStore as any, { root: this.attachmentRoot })
      // 历史图片裁剪：每次发送前只保留最近几条消息的原图（见 imagePrune.ts）。
      // 与官方 image-offload 插件的区别：不响应超预算自动卸载，超限只提示不删图。
      await ctx.plugin(imagePrune as any)
      // provider 适配器不是 default 导出——模块命名空间本身就是插件（导出 name/apply/inject）。
      // DeepSeek 不挂插件（它只能注册唯一路由），用到哪套配置由 applySettings 按配置注册适配器实例。
      // OpenAI 兼容端点（千问/Kimi/Ollama/自定义）：先空路由「休眠」挂载，用到哪套配置再由 applySettings 加路由
      this.piAiFiber = await ctx.plugin(piAi as any, { providers: {} })
      // 自动压缩：上下文超阈值时在步边界把较早历史摘要成检查点，任务不中断（模型侧真溢出也会自动压缩重试）。
      // pruner 先于压缩引擎加载：超大工具结果先剪掉，剪完够用就不用调模型写摘要
      await ctx.plugin(TokenMeter)
      await ctx.plugin(ToolResultPruner)
      const cc = compactionConfig(this.cfg.contextLimitTokens?.() ?? 0)
      this.compactKey = JSON.stringify(cc)
      this.compactionFiber = await ctx.plugin(BasicCompactionEngine, cc as any)
      await ctx.plugin(AgentLoop, { agents: [] })
      // Skills：ctx.skills 注册表 + 给模型的 skill 工具 / 会话技能目录 / 用户 `/名字` 显式调用注入（dsh-tool-skill）。
      // 技能来源是我们自己的本地库（见 skills.ts，attachSkills 时注册 provider）
      await ctx.plugin(SkillRegistry)
      // 0.2.1 起 ToolSkill 注入 workingDirectory，缺了会静默不启动（见 workingDirectory.ts）
      await ctx.plugin(StaticWorkingDirectory as any)
      await ctx.plugin(ToolSkill as any)
      this.registerSkillProvider(ctx)
      // 模型请求瞬时失败（限流 / 5xx / 超时 / 断流）在步边界自动重试（默认 5 次指数退避）；0.2 起 pi-ai 不再自带重试
      await ctx.plugin(LlmRetry as any)

      const deps: TerminalToolDeps & { isPreview(sid: string): boolean } = {
        ...this.cfg,
        sessionIdOf: (agentId) => this.dshToOurs.get(agentId) ?? agentId,
        takeUserOverride: (callId) => { const o = this.overrides.get(callId); this.overrides.delete(callId); return o },
        isPreview: (sid: string) => this.preview.has(sid),   // 预演模式：propose_plan 不弹审批，只出「方案步骤」
        // 子代理：主代理派单一任务出去（工具里已校验 task / 超时，这里只管编排）
        spawnSubagent: (req) => this.spawnSubagentBg(req),
        // 后台任务观察者：起好 / 被查过都通知一声（见 bgWatch.ts）
        onBgStarted: (i) => this.onBgStarted(i),
        onBgChecked: (i) => this.onBgChecked(i),
        // 后台子代理：check_background 先在内存表里查（没有终端）
        checkAgentJob: (jobId) => this.agentJobView(jobId),
        // 计划进度：模型每完成一步调一次
        updatePlanProgress: (sid, action, step, note) => this.updatePlanProgress(sid, action, step, note),
      }
      this.toolDeps = deps   // 观察者 / 取消任务要用同一套旁路通道
      // 发给 AI 前脱敏：终端工具在 terminalToolDefs 里已包好；plan / MCP 在这里包（见 redaction.ts）
      const secrets = () => this.cfg.aiSecrets?.()
      const vault = this.cfg.secretVault
      const mask = vault ? (s: string) => vault.mask(s) : undefined   // 密钥保险箱明文回写（不受脱敏开关影响）
      // 项目活动流：写文件 / 执行命令（成功或失败）记一条，新会话启动时据此知道「项目最近进展」
      const withActivity = (def: ReturnType<typeof terminalToolDefs>[number]) => {
        const run = def.execute
        if (!run || !this.cfg.projectActivity) return def
        const wrapped = {
          ...def,
          execute: async (args: unknown, ctx: { agentId?: string }) => {
            let ok = true
            try { return await run(args, ctx) }
            catch (e) { ok = false; throw e }
            finally {
              try {
                const sid = deps.sessionIdOf?.(ctx?.agentId ?? '') ?? ''
                this.cfg.projectActivity?.(sid, { tool: def.name, args: (args ?? {}) as Record<string, unknown>, ok })
              } catch { /* 活动记录失败不影响工具本身 */ }
            }
          },
        }
        return wrapped as typeof def
      }
      for (const def of terminalToolDefs(deps)) ctx.tools.register(defineTool(withActivity(def) as any))
      // 看图工具（read_image）：把 1–8 张图片交给当前会话的多模态模型识别。
      // 「支不支持图片」在执行期按会话当前配置再判一次 —— 回合中切了模型也不会误用。
      ctx.tools.register(defineTool(withRedaction(imageToolDef({
        sessionIdOf: (agentId) => deps.sessionIdOf?.(agentId) ?? '',
        supportsImages: (sid) => !!this.cfg.resolveSettings(this.sessions.get(sid)?.profileId).multimodal,
        readLocalFile: async (p) => new Uint8Array(await readFile(p)),
        readImageId: async (id) => {
          const url = await readStoredImage(this.attachmentRoot, id)
          const m = url ? /^data:([^;]+);base64,(.*)$/s.exec(url) : null
          return m ? { bytes: new Uint8Array(Buffer.from(m[2], 'base64')), mediaType: m[1] } : undefined
        },
        ...(deps.downloadFile ? { downloadFile: deps.downloadFile } : {}),
        chatWithImages: (sid, q, imgs) => this.chatWithImages(sid, q, imgs),
        cwdOf: (tid) => (tid ? this.cfg.terminalCwd?.(tid) : undefined),
        audit: (e) => this.cfg.audit?.(e),
      }) as any, secrets, undefined, mask) as any))
      ctx.tools.register(defineTool(withRedaction(planToolDef({
        ...deps,
        onApproved: (sid: string, title: string, steps: PlanStep[]) => {
          void this.planProgress.init(sid, title, steps.map((s) => ({ command: s.command, ...(s.purpose ? { purpose: s.purpose } : {}) })))
            .catch((e) => this.cfg.log?.('warn', 'plan progress init failed', { sessionId: sid, err: String(e).slice(0, 200) }))
        },
      }, this.plans), secrets, undefined, mask) as any))
      // 模型自主切换角色（use_agent）与上报计划进度（update_plan_progress）
      ctx.tools.register(defineTool(useAgentToolDef({
        sessionIdOf: (id) => deps.sessionIdOf?.(id) ?? id,
        listAgents: (sid) => this.agentCatalogByDir.get(this.getWorkDir(sid) ?? '') ?? [],
        setAgent: (sid, id) => this.setSessionAgent(sid, id),
      }) as any))
      ;(ctx as any).systemPrompt.section({ name: 'lingshell:plan', order: 150, text: PLAN_GUIDANCE })
      ;(ctx as any).systemPrompt.section({ name: 'lingshell:explain', order: 151, text: EXPLAIN_GUIDANCE })
      // 提问卡：需要用户在几个明确方案里拍板时用（见 askUser.ts）
      ctx.tools.register(defineTool(askUserToolDef({ requestAsk: this.cfg.requestAsk && ((r, s) => this.cfg.requestAsk!(r, s)), sessionIdOf: deps.sessionIdOf }) as any))
      ;(ctx as any).systemPrompt.section({ name: 'lingshell:ask', order: 155, text: ASK_GUIDANCE })
      // MCP 外部工具：已连上的立即注册，之后连上/重连/配置变更由管理器增删
      if (this.cfg.mcp) {
        ;(ctx as any).systemPrompt.section({ name: 'lingshell:mcp', order: 152, text: MCP_GUIDANCE })
        this.cfg.mcp.bind((def) => ctx.tools.register(withRedaction(def, secrets, undefined, mask)), (exec, ref, args, run) => this.mcpAround(exec, ref, args, run))
      }
      // 脱敏开着才告诉模型占位符的含义（每次请求现求值）
      ;(ctx as any).systemPrompt.section({ name: 'lingshell:redact', order: 153, text: () => (secrets() ? REDACT_GUIDANCE : '') })
      // 密钥保险箱：可用密钥的名称 / 说明 / 范围（没有值）。文本里有 {{secret:…}}，不能让 dsh 当模板插值
      if (vault) (ctx as any).systemPrompt.section({ name: 'lingshell:secrets', order: 154, interpolate: false, text: () => vault.prompt() })
      // 全局段：主机备注用法 + 用户自定义规则（每次组装现读，改设置不用重启会话）
      // 当前日期走运行时上下文（不是系统提示正文）：改了正文会让后面整段历史缓存失效
      installTodayContext(ctx)
      installPromptSection(ctx, () => this.cfg.customRules?.() ?? '')
      // 界面语言提示：英文界面才出现（中文界面为空段，提示词不变）
      installLanguageSection(ctx)
      installTerminalsSection(ctx, () => this.cfg.terminals.list().map((t) => {
        const cwd = this.cfg.terminalCwd?.(t.id)
        return { ...t, env: this.cfg.hostMeta?.(t.id)?.env, ...(cwd ? { cwd } : {}) }
      }))
      installWorkDirSection(ctx, (agentId) => this.getWorkDir(this.dshToOurs.get(agentId) ?? agentId))
      // 会话绑定的 Agent 正文（没绑定 = 空段，dsh 会丢掉）
      installAgentSection(ctx, (agentId) => this.sessions.get(this.dshToOurs.get(agentId) ?? agentId)?.agentPrompt ?? '')
      // 可切换的角色清单（order 895）与当前计划进度（order 999）：都在系统提示末尾，切角色 / 报进度只动尾部
      installAgentCatalogSection(ctx, (agentId) => this.agentCatalogTextFor(this.dshToOurs.get(agentId) ?? agentId))
      installPlanSection(ctx, (agentId) => this.planProgress.textFor(this.dshToOurs.get(agentId) ?? agentId))
      // 记忆库（按会话：本会话用到过的主机 + 所属项目）+ 跨主机提问的用法与主机清单
      // 项目卡与会话的工作目录无关：只要会话属于项目就注入（项目里的会话共享记忆）
      installMemorySection(ctx, (agentId) => {
        const sid = this.dshToOurs.get(agentId) ?? agentId
        const keys = this.touched.get(sid)
        const projectId = this.cfg.sessionStore?.list().find((m) => m.id === sid)?.projectId
        // 全局卡 / 本地卡总是注入，所以即使没用到主机、不在项目里也要问一次
        // 带上窗口：注入上限按模型窗口算（大窗口多给，小窗口少给）
        return this.cfg.hostMemory?.([...(keys ?? [])], this.sessions.get(sid)?.window, projectId) ?? ''
      })
      installFleetSection(ctx, () => this.cfg.fleetHosts?.() ?? [])
      // 分层规则（分组 / 主机按本会话用到过的主机，工作目录按会话绑定的目录）+ 预演模式的做法（只在开着时出现）
      installRulesSection(ctx, (agentId) => {
        const sid = this.dshToOurs.get(agentId) ?? agentId
        return this.cfg.layeredRules?.([...(this.touched.get(sid) ?? [])], this.getWorkDir(sid)) ?? ''
      })
      ;(ctx as any).systemPrompt.section({ name: 'lingshell:preview', order: 155, text: (c: any) => {
        const id = String(c?.agent?.id ?? '')
        return this.preview.has(this.dshToOurs.get(id) ?? id) ? PREVIEW_GUIDANCE : ''
      } })
      // 子代理专用说明：只在子会话里出现（「你只做这一件事、不能交互、总结按五块写」见 subagent.ts）
      ;(ctx as any).systemPrompt.section({ name: 'lingshell:subagent', order: 156, text: (c: any) => {
        const id = String(c?.agent?.id ?? '')
        return this.subagents.has(this.dshToOurs.get(id) ?? id) ? SUBAGENT_BRIEF : ''
      } })
      this.installAuthGate(ctx)
      this.ctx = ctx
      this.cfg.log?.('info', 'dsh runtime booted (in-process)')
      return ctx
    })().catch((e) => { this.booting = undefined; throw e })
  }

  // ── Skills：本地库接到 ctx.skills（boot 前后调用都行）；库里有改动 → 失效通知，下一步就用新目录，无需重启 ──
  private skills?: LocalSkills
  private skillInvalidate?: () => void
  attachSkills(s: LocalSkills): void {
    this.skills = s
    s.onChange(() => this.skillInvalidate?.())
    if (this.ctx) this.registerSkillProvider(this.ctx)
  }
  private registerSkillProvider(ctx: Context): void {
    if (!this.skills || this.skillInvalidate) return
    const p = this.skills.provider()
    ;(ctx as any).skills.registerProvider((control: { invalidate(): void }) => { this.skillInvalidate = () => control.invalidate(); return p })
  }

  // 每套配置的 key 进自己的环境变量（路由只引用自己那个，不会串到别的端点）
  private setKey(s: Settings): void {
    if (providerMeta(s.provider).needsApiKey && !s.apiKey) throw new Error('api_key_not_configured')
    const env = keyEnvOf(s.profileId)
    process.env[env] = s.apiKey || NO_KEY_PLACEHOLDER
    this.keyEnvs.add(env)
  }

  // 一套配置的 key / baseUrl / 模型 / 窗口在每次用到它（建会话、每回合开始、一次性调用）时现读并落到引擎：
  // key —— 适配器每次请求都现读 process.env，更新 env 即可；
  // pi-ai 路由表 —— 插件按 config 缓存，只能用新 config 重启这个插件（不动 Context 和其他会话）；只增不删模型；
  // DeepSeek —— 每套配置一个适配器实例，地址经 options 现读。
  // 返回该模型的上下文窗口。
  private async applySettings(s: Settings): Promise<number> {
    this.setKey(s)
    const route = routeOf(s.provider, s.profileId, s.protocol)
    const window = contextWindowOf(s.provider, s.model, s.contextWindow)
    const pi = usesPiAi(s.provider, s.protocol)
    if (pi) {
      const next = withRoute(this.piRoutes, s)
      if (JSON.stringify(next) !== JSON.stringify(this.piRoutes)) {
        await this.updateFiber(this.piAiFiber, { providers: next })
        this.piRoutes = next
        this.cfg.log?.('info', 'pi-ai routes updated', { route, model: s.model, baseURL: next[route].baseURL, api: next[route].api })
      }
    } else this.deepseekRoute(route, s)
    // 压缩：每个用过的路由+模型一条按其窗口换算的策略；阈值或目标变了就用新 config 重启压缩插件
    const adapterWindow = pi ? window : DEEPSEEK_WINDOW
    // 已有的原位更新（不挪到末尾）：一次性调用（如 AI 复核用另一套配置）与会话交替用两套配置时，顺序不变就不必反复重启压缩插件
    const target = { provider: route, model: s.model, contextWindow: window, adapterWindow, compactRatio: s.compactRatio }
    const at = this.compactTargets.findIndex((t) => t.provider === route && t.model === s.model)
    this.compactTargets = at < 0 ? [...this.compactTargets, target] : this.compactTargets.map((t, i) => (i === at ? target : t))
    const cc = compactionConfig(this.cfg.contextLimitTokens?.() ?? 0, this.compactTargets)
    const key = JSON.stringify(cc)
    if (key !== this.compactKey) {
      await this.updateFiber(this.compactionFiber, cc)
      this.compactKey = key
      this.cfg.log?.('info', 'compaction restarted with new config', { targets: this.compactTargets.length })
    }
    return window
  }

  // Cordis 4.0.4 的 fiber.update 只是排队重启、不返回 promise：要等 await() 落定，否则紧接着的请求会撞上
  // 「no adapter registered」（重启期间路由已撤）
  private async updateFiber(fiber: { update(config: any): unknown; await?(): Promise<unknown> } | undefined, config: unknown): Promise<void> {
    if (!fiber) return
    await fiber.update(config)
    await fiber.await?.()
  }

  // DeepSeek 配置：首次用到时注册一个官方适配器实例到它自己的路由；之后只改地址（options 每次请求现读，在途请求不受影响）。
  // key 经 apiKeyEnv 指向本配置的环境变量（setKey 写入）
  private userId?: string
  private deepseekRoute(route: string, s: Settings): void {
    const baseURL = deepseekBaseOf(s)
    // 思考档位也要跟着变：适配器支持 thinking: enabled/disabled + reasoningEffort: off/low/high/max
    // （以前这里只传地址和模型，档位根本没进请求，所以「低」档照样开思维链）
    const cur = this.dsRoutes.get(route)
    if (cur) { Object.assign(cur, { baseURL, model: s.model, multimodal: !!s.multimodal, thinking: s.thinking }); return }
    const holder = { baseURL, model: s.model, multimodal: !!s.multimodal, thinking: s.thinking }
    let cache: { key: string; opts: unknown } | undefined
    // 四档 → 适配器参数（对齐 DeepSeek 官方：thinking 默认打开，effort 支持 low/high/max）：
    //   关        → thinking:'disabled'（官方 Anthropic 格式里写作 reasoning.effort:'none'）
    //   低/中/高  → thinking:'enabled' + effort low/high/max（都开着思考，只是强度不同）
    // 线上值从 shared 的 THINKING_WIRE 取，不在这里写第二份；没设过档位 = 一个都不传，沿用适配器默认。
    const thinkOpts = (lv?: ThinkingLevel) => {
      if (lv === undefined) return {}
      const wire = thinkingWireOfModel('deepseek', holder.model, lv)
      if (wire === undefined) return {}
      if (wire === null) return { thinking: 'disabled' as const }
      return { thinking: 'enabled' as const, reasoningEffort: wire as 'low' | 'high' | 'max' }
    }
    // 模型目录按「支持图片」改写本配置所用模型的输入模态（见 providers.deepseekModels）
    const options = () => {
      const key = JSON.stringify(holder)
      if (cache?.key !== key) {
        // retryPolicy：与 pi-ai 路由同一份（网络 / 服务 / 限流 / 超时 5 次退避重试，见 providers.RETRY_POLICY）
        const opts = deepseek.resolveAdapterOptions({ baseURL: holder.baseURL, retryPolicy: { ...RETRY_POLICY, backoff: { ...RETRY_POLICY.backoff } } } as any, undefined as any) as any
        cache = { key, opts: { ...opts, ...thinkOpts(holder.thinking), models: deepseekModels(opts.models, holder.model, holder.multimodal) } }
      }
      return cache.opts
    }
    // 0.2 起官方适配器走 Anthropic Messages 协议（{base}/v1/messages），认证改为 resolveAuth 返回请求头（API key 用 x-api-key）
    const env = keyEnvOf(s.profileId)
    const adapter = new deepseek.DeepSeekAdapter({
      options,
      resolveAuth: async () => ({ headers: { 'x-api-key': assertUsableApiKey(process.env[env] ?? '', 'llm-deepseek', env) } }),
      resolveUserId: () => (this.userId ??= getOrCreateAnonymousUserId()),
      resolveAttachments: () => (this.ctx as any)?.get?.('attachments'),
      // 以下三个 0.2 起必填（官方 registerDeepSeekProvider 里的默认实现）：不挂 API 扩展插件 → 无扩展字段
      prepareExtensions: () => Promise.resolve({ fields: {}, accept: () => Promise.resolve() }),
      onExtensionsOmitted: (e: any) => this.cfg.log?.('warn', 'deepseek request extensions omitted', { fields: e?.fields }),
      onReplayDegrade: (e: any) => this.cfg.log?.('warn', 'deepseek replay degraded', { model: e?.model, reason: String(e?.reason).slice(0, 200) }),
    } as any)
    ;(this.ctx as any).llm.registerAdapter([route], adapter)
    this.dsRoutes.set(route, holder)
    this.cfg.log?.('info', 'deepseek route registered', { route, baseURL })
  }

  // 弹授权卡前的统一入口。子代理的授权在 approval/request 里按 pendingAsk.subagentId 短路
  // （派发时已定权限，范围内自动同意），不会走到这里。
  private async askFor(req: ApprovalRequest): Promise<ApprovalAnswer> {
    return this.cfg.requestApproval(req)
  }

  // ── 授权网关：AuthRegistry 的三态直接落在 tools/pre-execute 上 ──
  // ask 的应答走 approval/request（弹我们自己的授权卡）。注意两条实测约束：
  //  1) ask 只在执行带 agent 时才真的问，agent-less 一律退化成 deny；
  //  2) ask 必须在打开的 turn 内发起，turn 外调会报 "outside an open turn"。
  // 我们的调用天然都在 turn 内、由 agent 发起，两条都满足。
  private installAuthGate(ctx: Context): void {
    ctx.on('tools/pre-execute' as any, (async (exec: any, next: any) => {
      const agentId = String(exec?.agent?.id ?? '')
      if (!agentId) return next()
      const sessionId = this.dshToOurs.get(agentId) ?? agentId
      // 子代理：不能跟用户交互、不能再派子代理、不能删除；只读子代理连写工具都不给。
      // 放在最前面——先于预演 / 计划 / 信任档，子代理的任何越权都不进模型重试循环之外的分支
      const sub = this.subagents.get(sessionId)
      // 工具执行完就发完成事件：dsh 按模型顺序提交 tool/result（commitReady），前面一个慢工具没结束，
      // 后面已跑完的结果全部压着不发，卡只能等整组提交。状态得在执行结束这一刻自己发，才不被拖住。
      // 失败原样抛出，超时 / 中断信号照旧往上走。
      const finishTool = async () => {
        const live = this.sessions.get(sessionId)
        const turnId = turnIdOf(live?.turn)
        const callId = String(exec.callId)
        try {
          const r = await next()
          if (!sub && callId) this.emit({ type: 'agent:itemUpdated', sessionId, turnId, itemId: callId, kind: 'tool_call', status: 'completed', at: Date.now() })
          return r
        } catch (e) {
          if (!sub && callId) this.emit({ type: 'agent:itemUpdated', sessionId, turnId, itemId: callId, kind: 'tool_call', status: 'failed', tool: { toolId: callId, name: '' }, error: e instanceof Error ? e.message : String(e), at: Date.now() })
          throw e
        }
      }
      if (sub) {
        const why = subagentToolDeny(String(exec.name), sub.permission, sub.allowed, exec.arguments, this.cfg.isReadOnly)
        if (why) {
          const tids = targetTerminalsOf(exec.name, exec.arguments)
          for (const tid of tids.length ? tids : ['']) this.cfg.audit({ sessionId, terminalId: tid, command: describeCall(exec.name, exec.arguments), decision: `deny:subagent` })
          return { kind: 'deny', reason: why }
        }
      }
      // 授权主体：子代理不另立授权，一切以父会话为准（用户定的口径：主会话授权过写就自动继承）
      // 会话绑定的 Agent：工具白名单只收窄（子代理已先判过；Agent 的 tools 不能比子代理更宽）
      const liveAgent = this.sessions.get(sessionId)
      if (!sub && liveAgent?.agentTools?.length) {
        const why = agentToolDeny(String(exec.name), liveAgent.agentTools)
        if (why) {
          const tids = targetTerminalsOf(exec.name, exec.arguments)
          for (const tid of tids.length ? tids : ['']) this.cfg.audit({ sessionId, terminalId: tid, command: describeCall(exec.name, exec.arguments), decision: 'deny:agent' })
          return { kind: 'deny', reason: why }
        }
      }
      const subject = sub ? sub.parent : sessionId
      this.touch(sessionId, exec.name, exec.arguments)
      const mcp = this.cfg.mcp?.lookup(String(exec.name))
      // 预演模式：写类工具一律拦（原因进模型，让它改成列计划），只读照常。最先判，计划 / 规则放行都不突破
      if (this.execModeOf(subject) === 'preview' && (mcp ? previewBlocksMcp(mcp.autoApproved) : previewBlocks(String(exec.name), exec.arguments, this.cfg.isReadOnly))) {
        if (mcp) this.mcpAudit(sessionId, mcp, exec.arguments, 'deny:preview_mode')
        else {
          const tids = targetTerminalsOf(exec.name, exec.arguments)
          for (const tid of tids.length ? tids : ['']) this.cfg.audit({ sessionId, terminalId: tid, command: describeCall(exec.name, exec.arguments), decision: 'deny:preview_mode' })
        }
        return { kind: 'deny', reason: tr(PREVIEW_DENY) }
      }
      if (mcp) {
        const d = mcpDecision({ autoApproved: mcp.autoApproved, trust: this.cfg.trustOf?.(sessionId), unattended: this.cfg.isUnattended?.(sessionId) })
        if (d.kind === 'allow') return finishTool()
        if (d.kind === 'deny') { this.mcpAudit(sessionId, mcp, exec.arguments, `deny:${d.reason}`); return d }
        this.pendingAsk.set(String(exec.callId), { sessionId: subject, name: exec.name, args: exec.arguments, reason: d.reason, ...(sub ? { subagentId: sessionId } : {}) })
        return { kind: 'ask', reason: d.reason }
      }
      // 入参带脱敏占位符：不弹卡，放行到工具体直接报错（原因进模型）；记成 fail，执行前用户关了脱敏也照样拒。
      // 只管要授权的工具（它们的工具体先取 override）；propose_* 无需授权，由 withRedaction 拦
      const refused = !String(exec.name).startsWith('propose_') && this.cfg.aiSecrets?.()
        ? placeholderError(String(exec.name), exec.arguments) : undefined
      if (refused) { this.overrides.set(String(exec.callId), { sessionId, fail: refused }); return finishTool() }
      // 密钥保险箱：引用了不存在 / 不在范围内的密钥 → 不弹卡，同上放行到工具体报错（原因进模型），记一条拒绝；计划内也拒
      const se = secretError(this.cfg.secretVault, String(exec.name), exec.arguments)
      if (se) {
        const tids = targetTerminalsOf(exec.name, exec.arguments)
        for (const tid of tids.length ? tids : ['']) this.cfg.audit({ sessionId, terminalId: tid, command: describeCall(exec.name, exec.arguments), decision: `deny:${se.slice(0, 200)}` })
        this.overrides.set(String(exec.callId), { sessionId, fail: se })
        return finishTool()
      }
      // 生产主机上缺回滚方案的变更命令：计划内也拒（原因进模型让它补，见 rollbackDeny）
      const rb = rollbackDeny(this.cfg, exec.name, exec.arguments)
      if (rb) return rb
      // 已批准计划内的步骤免卡（只读信任档、命令规则「禁止」照样拒，见 planDecision）
      if (planDecision(this.cfg, this.plans, sessionId, exec.name, exec.arguments)) return finishTool()
      const d = decideFor(this.cfg, subject, exec.name, exec.arguments)
      // 四档执行模式：auto / trust 档在既有结论之上放宽（只放宽、不收紧）。
      // confirm 与 preview 在这里恒为 false，各自走原路径 —— 默认档行为与升级前完全一致
      if (this.relaxedByMode(subject, String(exec.name), exec.arguments, d)) {
        this.overrides.set(String(exec.callId), { sessionId, rule: this.modeRuleOf(sessionId) })   // 执行记录注明是哪个档放行的
        return finishTool()
      }
      // 目录外的写：授权记录只到「主机 + 级别」（不带路径），auto / trust 档不能让它替路径判定放行。
      // confirm 本来就每条写都问、preview 已在上面拒掉，这条只补 auto / trust 批过写入后的缺口。
      if (d.kind === 'allow' && this.needsAskOutside(subject, String(exec.name), exec.arguments)) {
        this.pendingAsk.set(String(exec.callId), { sessionId: subject, name: exec.name, args: exec.arguments, reason: 'elevation' })
        return { kind: 'ask', reason: 'elevation' }
      }
      if (d.kind === 'allow') {
        // 执行记录的来源标注：命令规则优先；auto / trust 档放行的写操作补一句「执行模式：…」。
        // 以前只在「模式放宽」那条路径写，走已有授权直接放行时不写 —— 同一个档放行的记录长得不一样。
        const mode = this.execModeOf(sessionId)
        const modeNote = (mode === 'auto' || mode === 'trust') && this.modeFactsOf(sessionId, String(exec.name), exec.arguments).kind === 'write'
          ? this.modeRuleOf(sessionId) : undefined
        const rule = d.rule ?? modeNote
        if (rule) this.overrides.set(String(exec.callId), { sessionId, rule })   // 执行记录里注明按哪条规则 / 哪个档放行
        return finishTool()
      }
      if (d.kind === 'deny') return d
      // 记住这次 ask 的上下文，approval/request 里拿不到入参
      this.pendingAsk.set(String(exec.callId), { sessionId: subject, name: exec.name, args: exec.arguments, reason: d.reason, rule: d.rule, ...(sub ? { subagentId: sessionId } : {}) })
      return { kind: 'ask', reason: d.reason }
    }) as any)

    ctx.on('approval/request' as any, (async (req: any) => {
      const key = String(req.callId ?? '')
      const pend = this.pendingAsk.get(key)
      this.pendingAsk.delete(key)
      if (!pend) return 'unavailable'
      // 子代理：派发时已定权限（网关的 subagentToolDeny 先判过），范围内的授权一律自动同意；
      // 不弹卡、也不写父会话的授权记录（免得子代理的自动执行污染主会话）
      if (pend.subagentId) return 'allowed-once'
      const mcp = this.cfg.mcp?.lookup(pend.name)
      if (mcp) return this.askMcp(key, pend.sessionId, mcp, pend.args)
      const terminalId = (pend.args as any)?.terminal_id ?? 'local'
      const original = (pend.args as any)?.command as string | undefined
      // write_file：读原文算 diff 给用户看；读/算失败（old_text 没命中等）不必打扰用户，放行到工具体直接抛错
      let diff: string | undefined
      let base: string | null | undefined
      if (pend.name === 'write_file') {
        try {
          const plan = await planWrite(this.cfg, pend.args)
          base = plan.old ?? null
          diff = unifiedDiff(plan.old ?? '', plan.next, String((pend.args as any).path)) || tr('（内容无变化）')
        } catch (e) {
          this.overrides.set(key, { sessionId: pend.sessionId, fail: e instanceof Error ? e.message : String(e) })
          return 'allowed-once'
        }
      }
      const view = approvalView(this.cfg, pend.name, pend.args)   // terminalId(hostKey) / command / explain / targets
      const risk = pend.reason === 'dangerous_command' ? 'dangerous' as const : 'safe' as const
      // AI 复核：命中范围的先让第二个模型审一遍（主进程判范围 / 限时 15 秒）；拦截 → 不弹卡直接拒（理由进模型），自动放行 → 同用户点了允许
      const rv = REVIEW_TOOLS.has(pend.name) && view.command ? await this.cfg.reviewCommand?.({
        sessionId: pend.sessionId, tool: pend.name, hostKeys: view.targets?.map((t) => t.hostKey) ?? [view.terminalId],
        command: view.command, diff, explain: view.explain, rollback: 'rollback' in view ? view.rollback : undefined,
        reason: pend.reason ?? 'first_access', risk, context: this.contextOf(pend.sessionId),
      }).catch((e) => { this.cfg.log?.('warn', 'ai review failed', { err: String(e).slice(0, 200) }); return undefined }) : undefined
      const review = rv?.review
      // 这次调用的授权记录 / 执行记录都带上复核结果
      const withReview = review ? { ...this.cfg, audit: (r: Parameters<TerminalToolDeps['audit']>[0]) => this.cfg.audit({ ...r, review }) } : this.cfg
      if (rv?.action === 'deny') {
        const tids = targetTerminalsOf(pend.name, pend.args)
        for (const tid of tids.length ? tids : [terminalId]) withReview.audit({ sessionId: pend.sessionId, terminalId: tid, command: describeCall(pend.name, pend.args), decision: `deny:ai_review:${rv.review.reason}`.slice(0, 300) })
        this.overrides.set(key, { sessionId: pend.sessionId, fail: tr('ai_review_blocked: AI 复核判定拦截，未执行。理由：{reason}。不要换个写法绕过；先向用户说明风险，或改用更安全的做法。', { reason: rv.review.reason }) })
        return 'allowed-once'
      }
      if (rv?.action === 'allow') {
        if (base !== undefined) this.overrides.set(key, { sessionId: pend.sessionId, base })
        this.overrides.set(key, { ...this.overrides.get(key), sessionId: pend.sessionId, review, ...(pend.rule ? { rule: pend.rule } : {}) })
        this.rememberToolGrant(pend.sessionId, pend.name, pend.args)   // auto 档：复核放行也算「确认过一次」
        commitGrant(withReview, pend.sessionId, pend.name, pend.args, pend.reason, pend.rule ? `${pend.rule} · ${tr('AI 复核通过')}` : tr('AI 复核通过'))
        return 'allowed-once'
      }
      const ans = await this.askFor({
        sessionId: pend.sessionId,
        needed: neededForCall(this.cfg, pend.name, pend.args),
        reason: (pend.reason as any) ?? 'first_access',
        risk,
        tool: pend.name,
        ...view,
        diff,
        ...(pend.rule ? { rule: pend.rule } : {}),
        ...(review ? { review } : {}),
      })
      const note = ans.note?.trim()
      if (ans.decision === 'deny') {
        // 多主机工具逐台落审计
        const tids = targetTerminalsOf(pend.name, pend.args)
        const decision = note ? `deny:user:${note}` : 'deny:user'
        if (pend.name === 'run_on_hosts') {
          for (const h of fleetTargetsOf(this.cfg, pend.args)) this.cfg.audit({ sessionId: pend.sessionId, terminalId: '', hostKey: h.id, terminalTitle: h.label, command: describeCall(pend.name, pend.args), decision })
        } else for (const tid of tids.length ? tids : [terminalId]) {
          withReview.audit({ sessionId: pend.sessionId, terminalId: tid, command: describeCall(pend.name, pend.args), decision })
        }
        if (!note) return 'rejected'
        // 带原因的拒绝：放行到工具体再抛错，原因才能进模型（不落授权记录）
        this.overrides.set(key, { sessionId: pend.sessionId, deny: note })
        return 'allowed-once'
      }
      const edited = pend.name === 'exec_in_terminal' && ans.command?.trim() && ans.command.trim() !== original?.trim()
        ? ans.command.trim() : undefined
      if (edited) this.overrides.set(key, { sessionId: pend.sessionId, command: edited })
      if (base !== undefined) this.overrides.set(key, { sessionId: pend.sessionId, base })
      if (pend.rule) this.overrides.set(key, { ...this.overrides.get(key), sessionId: pend.sessionId, rule: pend.rule })
      if (review) this.overrides.set(key, { ...this.overrides.get(key), sessionId: pend.sessionId, review })
      this.rememberToolGrant(pend.sessionId, pend.name, edited ? { ...(pend.args as any), command: edited } : pend.args)   // auto 档：批准一次即记「工具 + 范围」
      commitGrant(withReview, pend.sessionId, pend.name, edited ? { ...(pend.args as any), command: edited } : pend.args, pend.reason, pend.rule)
      return 'allowed-once'
    }) as any)
  }
  private pendingAsk = new Map<string, { sessionId: string; name: string; args: unknown; reason?: string; rule?: string; subagentId?: string }>()

  // 会话用到过的主机（hostKey）：AI 打开 / 使用了该主机的终端、或 run_on_hosts 访问了它。记忆库段据此注入（只在内存，重启后再用到再记）
  private touched = new Map<string, Set<string>>()
  private touch(sessionId: string, name: string, args: unknown): void {
    const keys = hostsTouchedBy(this.cfg, String(name), args)
    if (!keys.length) return
    const s = this.touched.get(sessionId) ?? new Set<string>()
    for (const k of keys) s.add(k)
    this.touched.set(sessionId, s)
  }

  // ── 预演模式（只说不做）：会话级，只在内存（重启后回到正常模式）──
  private preview = new Set<string>()   // 老接口：预演开关（execMode 的 preview 子集）
  private modes = new Map<string, ExecMode>()   // 会话级四档执行模式（缺省 confirm）
  setPreview(sessionId: string, on: boolean): void { if (on) this.preview.add(sessionId); else this.preview.delete(sessionId) }
  isPreview(sessionId: string): boolean { return this.execModeOf(sessionId) === 'preview' }

  /**
   * 会话级执行模式（四档）。0.1.6 起是唯一的信任控制入口：
   * 优先读注入的注册表（持久化，重启后还在），没注入时退回控制器内存。
   * preview 模式与老的 preview 布尔开关互通：设成 preview 等价于老的开预演，其它模式等价于关。
   */
  execModeOf(sessionId: string): ExecMode {
    const ext = this.cfg.execModeOf?.(sessionId)
    if (ext) return ext
    return this.modes.get(sessionId) ?? (this.preview.has(sessionId) ? 'preview' : DEFAULT_EXEC_MODE)
  }

  /** 设会话模式：写回注册表（持久化）+ 内存兜底；同时同步老的 preview 集合，避免两条路径给出不同答案 */
  setExecMode(sessionId: string, mode: ExecMode): void {
    this.cfg.setExecMode?.(sessionId, mode)
    if (mode === 'preview') this.preview.add(sessionId)
    else this.preview.delete(sessionId)
    if (mode === DEFAULT_EXEC_MODE) this.modes.delete(sessionId)
    else this.modes.set(sessionId, mode)
    this.toolGrants.clear(sessionId)   // 换档即忘掉 auto 的「工具 + 范围」记忆，别把旧档的宽松带过去
  }

  // ── 四档执行模式的网关层（规则在 execGate.ts，这里只收集事实 / 落记忆）──
  private toolGrants = new ToolGrants()   // auto 档的「工具 + 范围」授权记忆（只在内存，重启即失效）

  /** 这次调用的事实：工作目录、只读判定、已记住的授权都现取 */
  private modeFactsOf(sessionId: string, name: string, args: unknown) {
    return modeFacts({
      name, args,
      isReadOnly: this.cfg.isReadOnly,
      workDir: this.getWorkDir(sessionId),
      granted: (key) => this.toolGrants.has(sessionId, key),
    })
  }

  /** 目标里有生产主机（生产主机上写操作逐条确认，任何执行模式都不放宽） */
  private onProdHost(name: string, args: unknown): boolean {
    if (name === 'run_on_hosts') return fleetTargetsOf(this.cfg, args).some((h) => h.env === 'prod')
    return targetTerminalsOf(name, args).some((tid) => this.cfg.hostMeta?.(tid)?.env === 'prod')
  }

  /** 模式层是否放行这次调用：只放宽，既有授权链说拒 / 必问时不放 */
  private relaxedByMode(sessionId: string, name: string, args: unknown, d: ReturnType<typeof decideFor>): boolean {
    const mode = this.execModeOf(sessionId)
    if (mode !== 'auto' && mode !== 'trust') return false   // confirm / preview 走各自原路径，行为不变
    const existing: ExistingGate = d.kind === 'ask' ? { kind: 'ask', ...(d.rule ? { rule: d.rule } : {}) } : { kind: d.kind }
    return relaxByMode(mode, existing, this.modeFactsOf(sessionId, name, args), alwaysAskTool(name) || this.onProdHost(name, args))
  }

  /**
   * 目录外的写：授权记录只到「主机 + 级别」（不带路径），不能让它替路径判定放行。
   * 没批过这个目录 → 问；批过（auto / trust 档的记忆）→ 放。confirm 本来就每条写都问、preview 已在上游拒掉。
   */
  private needsAskOutside(sessionId: string, name: string, args: unknown): boolean {
    const mode = this.execModeOf(sessionId)
    if (mode !== 'auto' && mode !== 'trust') return false
    const f = this.modeFactsOf(sessionId, name, args)
    return f.kind === 'write' && f.outsideWorkDir === true && f.granted !== true
  }

  /** 执行记录里注明这次是哪个执行模式放行的 */
  private modeRuleOf(sessionId: string): string {
    return tr('执行模式：{m}', { m: modeLabelOf(this.execModeOf(sessionId)) })
  }

  /** auto / trust 档：用户（含 AI 复核自动放行）批准后记「工具 + 范围」，同范围下次不再问 */
  private rememberToolGrant(sessionId: string, name: string, args: unknown): void {
    const mode = this.execModeOf(sessionId)
    if (mode !== 'auto' && mode !== 'trust') return
    const key = grantKeyOf(name, this.modeFactsOf(sessionId, name, args))
    if (key) this.toolGrants.remember(sessionId, key)
  }
  /** 「执行选中步骤」：关掉预演，把勾选的步骤记为已批准计划（下一轮里逐字一致的命令免逐条授权，同 propose_plan 批准） */
  approvePlan(sessionId: string, steps: PlanStep[]): number {
    this.setExecMode(sessionId, 'confirm')   // 预演在四档里也是一种模式，必须一起退出来，否则后续写还是被拦
    const ok = sanitizeSteps(steps)
    if (ok.length) this.plans.approve(sessionId, ok.map((s) => ({ hostKey: this.cfg.resolveHostKey(s.terminal_id), command: s.command, path: s.path })))
    return ok.length
  }
  /** 会话最近上下文摘要（AI 复核的提示里用） */
  private contextOf(sessionId: string): string {
    const session = (this.sessions.get(sessionId)?.handle.agent as any)?.session
    const events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : []
    return Array.isArray(events) ? recentContext(events as DshEvent[]) : ''
  }

  // ── MCP：授权卡 / 工具体外包一层 / 审计 ──
  private async askMcp(callId: string, sessionId: string, ref: McpToolRef, args: unknown): Promise<string> {
    const explain = explainOf(args)
    const ans = await this.askFor({
      sessionId, terminalId: `mcp:${ref.server}`, needed: 'write', reason: 'first_access', risk: 'safe',
      tool: ref.publicName, command: `${ref.server} · ${ref.tool}`, ...(explain ? { explain } : {}),
      mcp: { server: ref.server, tool: ref.tool, args: mcpArgsView(args) },
    })
    if (ans.decision === 'allow') return 'allowed-once'   // 一次性：MCP 不落授权记录，下次照样问
    const note = ans.note?.trim()
    this.mcpAudit(sessionId, ref, args, note ? `deny:user:${note}` : 'deny:user')
    if (!note) return 'rejected'
    this.overrides.set(callId, { sessionId, deny: note })   // 带原因：放行到工具体再抛错，原因才进得了模型
    return 'allowed-once'
  }

  private async mcpAround(exec: any, ref: McpToolRef, args: unknown, run: () => Promise<string>): Promise<string> {
    const agentId = String(exec?.agent?.id ?? '')
    const sessionId = this.dshToOurs.get(agentId) ?? agentId
    const key = String(exec?.callId ?? '')
    const o = this.overrides.get(key)
    this.overrides.delete(key)
    if (o?.deny !== undefined) throw new Error(tr('用户拒绝执行。原因：{reason}', { reason: o.deny }))
    try {
      const out = await run()
      this.mcpAudit(sessionId, ref, args, 'mcp_call', 0)
      return out
    } catch (e) {
      this.mcpAudit(sessionId, ref, args, 'mcp_call', 1)
      throw e
    }
  }

  private mcpAudit(sessionId: string, ref: McpToolRef, args: unknown, decision: string, exitCode?: number): void {
    const a = JSON.stringify(stripExplain(args))
    this.cfg.audit({
      sessionId, terminalId: '', decision, exitCode, mcpServer: ref.server, mcpTool: ref.tool,
      command: `${ref.tool} ${a.length > 300 ? `${a.slice(0, 300)}…` : a}`,
    })
  }
  // callId → 用户在授权卡上的改动，工具体执行时取走（见 terminalTools.userOverride）
  private overrides = new Map<string, UserOverride & { sessionId: string }>()
  // 已批准的计划（本轮有效，turn/end 时清）
  private plans = new PlanBook()
  // 自动重试预算：模型吐坏 JSON 时自动补一轮，每个会话连着最多 MAX_AUTO_RETRIES 次（见 turnRetry.ts）
  private retryBudget = new RetryBudget()

  // dsh 会话 id → 我方会话 id（上下文重置后两者不再相同）
  private dshToOurs = new Map<string, string>()

  // 子代理：这些会话是主代理派出来的，工具受限、不弹授权卡、不写进会话列表
  // ── 后台任务观察者（见 bgWatch.ts）────────────────────────────
  // 模型起完后台任务就能结束回合：这里每 5 秒问一次远端状态，跑完把结果推进会话。
  // 只在该会话真有待跟踪任务时转，没有任务时定时器直接停（不空转、不耗 SSH 连接）。
  private bg = new BgTaskRegistry()
  private bgLimiter = new NoticeLimiter()
  private bgTimer: ReturnType<typeof setInterval> | null = null
  private bgTicking = false
  private toolDeps?: TerminalToolDeps

  /** 某会话还在跑的后台任务（状态条 / 任务面板用）；后台子代理有自己的列表，这里不重复 */
  bgTasksOf(sessionId: string): { jobId: string; command: string; startedAt: number; terminalId: string }[] {
    return this.bg.of(sessionId).filter((t) => t.kind !== 'agent').map((t) => ({ jobId: t.jobId, command: t.command, startedAt: t.startedAt, terminalId: t.terminalId }))
  }
  bgRunningCount(sessionId: string): number { return this.bg.of(sessionId).filter((t) => t.kind !== 'agent').length }

  /** 会话当前回合号（判「这个回合是不是在等它」）；没在跑 / 取不到就是 undefined */
  private turnOfSession(sessionId: string): number | undefined {
    const t = (this.sessions.get(sessionId) as { turn?: unknown } | undefined)?.turn
    return typeof t === 'number' ? t : undefined
  }

  private onBgStarted(info: { jobId: string; sessionId: string; terminalId: string; command: string }): void {
    const turn = this.turnOfSession(info.sessionId)
    this.bg.add({ ...info, startedAt: Date.now(), ...(turn === undefined ? {} : { startedTurn: turn }) })
    if (!this.bgTimer) {
      this.bgTimer = setInterval(() => { void this.bgTick() }, 5_000)
      this.bgTimer.unref?.()
    }
  }

  private onBgChecked(info: { jobId: string; sessionId: string }): void {
    this.bg.markChecked(info.jobId, Date.now(), this.turnOfSession(info.sessionId))
  }

  private stopBgTimer(): void {
    if (!this.bgTimer) return
    clearInterval(this.bgTimer)
    this.bgTimer = null
  }

  /** 跑一次状态查询：按终端分组，一个终端只连一次（5 个任务也是 1 次） */
  private async bgTick(): Promise<void> {
    if (this.bgTicking) return
    if (this.bg.size === 0) { this.stopBgTimer(); return }
    this.bgTicking = true
    try {
      const ended: BgEnded[] = []
      const now = Date.now()
      // 子代理任务没有终端：不参与远端查询；结束超过 10 分钟的从表里清掉（check_background 回查窗口）
      for (const t of this.bg.all()) {
        if (t.kind === 'agent' && t.endedAt && now - t.endedAt > 10 * 60_000) this.bg.remove(t.jobId)
      }
      await Promise.all([...this.bg.byTerminal()].filter(([terminalId]) => !!terminalId).map(async ([terminalId, tasks]) => {
        const st = await this.bgQuery(terminalId, tasks.map((t) => t.jobId))
        if (!st) {
          // 整台终端查不到（关了 / 连不上）：累计失败，攒够了就放弃跟踪，别让定时器永远转下去
          for (const t of tasks) if (this.bg.miss(t.jobId) >= BG_MAX_MISS) this.bg.remove(t.jobId)
          return
        }
        for (const t of tasks) {
          const r = st.get(t.jobId)
          if (!r) {
            // 这个 job 查不到（job 文件被清了之类）：同样按失败累计，不无限等
            if (this.bg.miss(t.jobId) >= BG_MAX_MISS) this.bg.remove(t.jobId)
            continue
          }
          this.bg.seen(t.jobId)
          if (r.status === 'running') continue
          this.bg.remove(t.jobId)
          if (!shouldNotify(t, now)) continue          // 模型刚自己查过：不再重复推
          ended.push({ task: t, end: r.status === 'finished' ? 'finished' : r.status === 'cancelled' ? 'cancelled' : 'unknown', ...(r.exitCode === undefined ? {} : { exitCode: r.exitCode }) })
        }
      }))
      if (ended.length) this.deliverBgNotices(ended)
    } catch (e) {
      this.cfg.log?.('debug', 'bg watch tick failed', { err: String(e).slice(0, 200) })
    } finally {
      this.bgTicking = false
      if (this.bg.size === 0) this.stopBgTimer()
    }
  }

  private async bgQuery(terminalId: string, jobIds: string[]): Promise<Map<string, { status: 'running' | 'finished' | 'cancelled' | 'unknown'; exitCode?: number }> | undefined> {
    const deps = this.toolDeps
    if (!deps) return undefined
    const cmd = buildBgStatusCommand(jobIds)
    const timeoutMs = 20_000
    try {
      const r = deps.sideExec
        ? await deps.sideExec(terminalId, cmd, { timeoutMs })
        : await deps.terminals.execCapture(terminalId, cmd, undefined, timeoutMs, { silent: true })
      return r ? parseBgStatusOutput(r.output) : undefined
    } catch {
      return undefined   // 终端没了 / 连接断了：这一轮跳过，下一轮再试
    }
  }

  private deliverBgNotices(ended: BgEnded[]): void {
    const bySession = new Map<string, BgEnded[]>()
    for (const e of ended) {
      const list = bySession.get(e.task.sessionId)
      if (list) list.push(e)
      else bySession.set(e.task.sessionId, [e])
    }
    for (const [sessionId, list] of bySession) {
      const overflow = this.bgLimiter.hit(sessionId, Date.now())
      this.pushNotice(sessionId, overflow ? noticeOverflowText(list.length) : noticeText(list), list)
    }
  }

  /**
   * 把任务结果推进会话。三种情况分开（见规划文档 P1-c）：
   *  - 这个回合在等它（任务本回合起的 / 本回合刚查过）→ 插到下一步，不打断当前工作
   *  - 本回合在跑但在忙别的（用户在问别的事）→ 排到这一轮结束后，别打断回答
   *  - 会话空闲 → 唤醒，开新一轮接着说
   */
  private pushNotice(sessionId: string, text: string, ended: BgEnded[]): void {
    const live = this.sessions.get(sessionId)
    const agent = live?.handle?.agent as { status?: string; steer?(m: unknown): void; followup?(m: unknown): void } | undefined
    if (!agent) return
    const turn = live?.turn
    const waiting = ended.some((e) =>
      (e.task.startedTurn !== undefined && e.task.startedTurn === turn)
      || (e.task.checkedTurn !== undefined && e.task.checkedTurn === turn))
    const msg = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
    try {
      if (agent.status === 'running' && waiting) agent.steer?.(msg)
      else agent.followup?.(msg)
    } catch (e) {
      this.cfg.log?.('warn', 'bg notice push failed', { sessionId, err: String(e).slice(0, 200) })
    }
  }

  /** 「可切换的角色」清单（同步读缓存；sessionId 用来标「← 当前」） */
  private agentCatalogTextFor(sessionId: string): string {
    const list = this.agentCatalogByDir.get(this.getWorkDir(sessionId) ?? '') ?? []
    if (!list.length) return ''
    const live = this.sessions.get(sessionId)
    return agentCatalogText(list, live?.agentId || 'dev')
  }

  /** 发消息前刷新角色清单（LocalAgents 读盘是异步的，系统提示段只能同步读缓存） */
  private async refreshAgentCatalog(sessionId: string): Promise<void> {
    if (!this.cfg.agentList) return
    const wd = this.getWorkDir(sessionId) ?? ''
    try {
      this.agentCatalogByDir.set(wd, await this.cfg.agentList(this.getWorkDir(sessionId)))
    } catch (e) {
      this.cfg.log?.('debug', 'agent catalog refresh failed', { sessionId, err: String(e).slice(0, 200) })
    }
  }

  /** check_background 查后台子代理：从后台表 + 子代理记录拼状态快照 */
  private agentJobView(jobId: string): AgentJobView | undefined {
    const t = this.bg.get(jobId)
    if (!t || t.kind !== 'agent') return undefined
    const rec = [...this.subagentLog.values()].flat().find((r) => r.subagentId === t.subagentId)
    const done = t.result
    return {
      jobId, kind: 'agent',
      title: rec?.title ?? t.command.replace(/^子代理：/, ''),
      status: done?.status ?? rec?.status ?? 'running',
      runningSec: Math.max(0, Math.round(((t.endedAt ?? Date.now()) - t.startedAt) / 1000)),
      permission: rec?.permission ?? 'read',
      ...(rec?.step ? (rec.step.kind === 'tool' ? { lastTool: rec.step.label } : { lastLine: rec.step.label }) : {}),
      steps: rec?.steps?.length ?? 0,
      ...(done?.summary ? { summary: done.summary } : rec?.summary ? { summary: rec.summary } : {}),
      ...(done?.error ? { error: done.error } : {}),
    }
  }

  /** 后台子代理结束：更新后台表（保留 10 分钟供 check_background 回查）并把结论送回主会话 */
  private finishAgentJob(jobId: string, parentSessionId: string, title: string, r: SubagentResult): void {
    const t = this.bg.get(jobId)
    const status = r.status === 'done' || r.status === 'blocked' ? r.status : 'failed'
    if (t) {
      t.endedAt = Date.now()
      t.result = { status, summary: r.summary, ...(r.error ? { error: r.error } : {}) }
    }
    // 用户主动停的：不叫醒模型
    if (r.error === 'cancelled') return
    const task = t ?? { jobId, sessionId: parentSessionId, terminalId: '', kind: 'agent' as const, command: title, startedAt: Date.now() - r.elapsedMs }
    this.pushNotice(parentSessionId, agentNoticeText({ jobId, title, status, summary: r.summary, elapsedMs: r.elapsedMs }), [{ task, end: 'finished' }])
  }

  private async updatePlanProgress(sessionId: string, action: PlanAction, step?: number, note?: string): Promise<unknown> {
    const p = await this.planProgress.update(sessionId, action, step, note)
    return {
      ok: true, status: p.status, title: p.title,
      steps: p.steps.map((s) => ({ index: s.index, status: s.status, ...(s.failed ? { failed: true } : {}) })),
    }
  }

  /**
   * 用户点停止 / 关会话：把它名下的后台任务真的停掉（先 TERM 后 KILL），并且不叫醒模型。
   * 同步清登记、把杀进程扔到后台 —— 停命令本身要等 TERM→KILL（最多几秒），
   * 在这里 await 的话用户点「停止」要等好几秒回合才真的停（0.1.20 自评审发现）。
   */
  cancelBgOfSession(sessionId: string, jobId?: string): void {
    // 子代理任务不是进程：由 interruptTurn 结束它的会话，不在这里发 TERM/KILL
    const tasks = (jobId ? this.bg.of(sessionId).filter((t) => t.jobId === jobId) : this.bg.of(sessionId)).filter((t) => t.kind !== 'agent')
    if (!tasks.length) return
    const deps = this.toolDeps
    for (const t of tasks) this.bg.remove(t.jobId)
    this.bgLimiter.reset(sessionId)
    if (this.bg.size === 0) this.stopBgTimer()
    if (!deps) return
    for (const t of tasks) {
      const cmd = buildStopBackgroundCommand(t.jobId)
      const run = deps.sideExec
        ? deps.sideExec(t.terminalId, cmd, { timeoutMs: 15_000 })
        : deps.terminals.execCapture(t.terminalId, cmd, undefined, 15_000, { silent: true })
      // 终端可能已经没了：记录照样清掉，失败也就算了
      void Promise.resolve(run).catch(() => {})
    }
  }

  private subagents = new Map<string, { permission: SubagentPermission; parent: string; task: string; allowed?: string[] }>()
  /** 并发派子代理时的占位序号（见 spawnSubagent：检查与写入之间不能有 await，否则超卖） */
  private subagentSeq = 0
  // 每个主会话派过哪些子代理（界面标题栏下拉用）；落盘到 <baseDir>/subagents/<sessionId>.json，
  // 重启后 subagentsOf 会惰性读回来（之前只存内存，重启就空了）
  private subagentLog = new Map<string, SubagentRecord[]>()
  /** 已经尝试从磁盘加载过的会话（避免每次查询都读文件） */
  private subagentLoaded = new Set<string>()
  /** 被主会话「停止」连带取消的子代理：结束时不报「执行失败」，而是写「已随主会话一起停止」 */
  private subagentStopNote = new Map<string, string>()

  /**
   * 用户手动停止子代理：只停这一条（不传 subagentId = 停该父会话下所有子代理）。
   * 不碰父会话本身、也不碰后台命令任务 —— 和 interruptTurn（停整轮）区分开。
   * 状态由子代理自己的 turn 收尾写回（cancelled: true，主代理会收到「已手动停止」的通知）。
   */
  cancelSubagents(parentSessionId: string, subagentId?: string): number {
    const list = [...this.subagents].filter(([sid, s]) =>
      !sid.startsWith('pending:') && s.parent === parentSessionId && (!subagentId || sid === subagentId))
    for (const [sid] of list) {
      this.subagentStopNote.set(sid, tr('已手动停止'))
      const child = this.sessions.get(sid)
      if (child) { try { child.handle.agent.cancel({ kind: 'user' }) } catch { /* 没活跃 turn 时是 no-op */ } }
      this.dropPendingAsks(sid)
    }
    return list.length
  }

  /** 某会话派过的子代理（新的在前）：运行中的也在里面；第一次查询时从磁盘补历史记录 */
  subagentsOf(sessionId: string): SubagentRecord[] {
    if (!this.subagentLoaded.has(sessionId)) {
      // 同步返回内存里的（通常是空的），同时后台读盘，读完推一条事件让界面再取一次
      this.subagentLoaded.add(sessionId)
      void loadSubagentLog(this.cfg.baseDir, sessionId).then((old) => {
        if (!old.length) return
        const cur = this.subagentLog.get(sessionId) ?? []
        const known = new Set(cur.map((r) => r.subagentId))
        const merged = [...old.filter((r) => !known.has(r.subagentId)), ...cur]
        this.subagentLog.set(sessionId, merged.slice(-SUBAGENT_LOG_MAX))
        // 不用发事件：界面（SubagentBadge）本来每 3 秒轮询 subagent:list，下次就看到了
      }).catch(() => { /* 读不出来就当没有历史 */ })
    }
    return [...(this.subagentLog.get(sessionId) ?? [])].reverse()
  }

  /** 把某个主会话的子代理记录异步写盘（失败静默：下次状态变化还会写） */
  private subagentPersistTimer = new Map<string, ReturnType<typeof setTimeout>>()
  private persistSubagentLog(sessionId: string): void {
    // 步骤更新（400ms 一次）也会走进来：合并成 500ms 写一次，别一直写盘
    const old = this.subagentPersistTimer.get(sessionId)
    if (old) clearTimeout(old)
    this.subagentPersistTimer.set(sessionId, setTimeout(() => {
      this.subagentPersistTimer.delete(sessionId)
      void saveSubagentLog(this.cfg.baseDir, sessionId, this.subagentLog.get(sessionId) ?? [])
    }, 500))
  }

  // ── 会话 ────────────────────────────────────────────
  // 随机 id，删除后不复用：复用会撞上 dsh 磁盘上的旧日志（拒绝新建），还会继承旧会话的授权。
  // hidden：子代理会话——不写进会话列表（UI 上只从主会话的下拉里进去看）
  async createSession(opts?: { title?: string; workDir?: string; hidden?: boolean; modelProfileId?: string; thinking?: ThinkingLevel; agentId?: string; projectId?: string }): Promise<SessionInfo> {
    const id = `sess_${randomUUID().slice(0, 8)}`
    const createdAt = new Date().toISOString()
    const workDir = opts?.workDir ?? homedir()
    // 钉住哪套模型：默认取当前默认配置；「跟着某个会话走」的（子代理）由调用方把父会话的传进来
    // —— 以前一律用默认，会话切到别的模型后子代理还是用默认那套，与用户预期不符
    const modelProfileId = opts?.modelProfileId ?? this.cfg.resolveSettings().profileId
    const meta: SessionMeta = { id, title: opts?.title ?? id, threadId: id, createdAt, lastActiveAt: createdAt, workDir, ...(modelProfileId ? { modelProfileId } : {}), ...(opts?.thinking ? { thinking: opts.thinking } : {}), ...(opts?.agentId ? { agentId: opts.agentId } : {}), ...(opts?.projectId ? { projectId: opts.projectId } : {}) }
    const info = await this.spawn(id, meta)
    if (!opts?.hidden) this.cfg.sessionStore?.upsert({ ...meta, title: info.title })
    return info
  }

  /**
   * 派一个子代理：建隐藏会话 → 发任务 → 等它结束 → 把结构化总结交回主代理。
   * 后台版（spawnSubagentBg）只建好会话就返回 jobId，跑完由后台表叫醒主会话。
   *
   * 授权在调用方（spawn_subagent 工具）已经一次性判定过——这里不再弹卡；
   * 子代理运行中越权（只读子代理想写、想删除、想跟用户对话、想再派子代理）由授权网关直接拒。
   */
  async spawnSubagent(req: SubagentReq): Promise<SubagentResult> {
    return (await this.spawnSubagentRun(req, false)) as SubagentResult
  }

  /** 后台派子代理：建好会话立即返回 jobId；跑完把结论作为新消息送回主会话 */
  async spawnSubagentBg(req: SubagentReq): Promise<SubagentJobInfo> {
    return (await this.spawnSubagentRun(req, true)) as SubagentJobInfo
  }

  private async spawnSubagentRun(req: SubagentReq, bg: boolean): Promise<SubagentResult | SubagentJobInfo> {
    const t = checkSubagentTask(req.task)
    if (!t.ok) throw new Error(t.error)
    const maxConcurrent = this.cfg.subagentMaxConcurrent?.() ?? SUBAGENT_MAX_CONCURRENT
    if (this.subagents.size >= maxConcurrent) {
      throw new Error(tr('同时最多 {n} 个子代理在跑，等一个结束再派', { n: maxConcurrent }))
    }
    const t0 = Date.now()
    // 先同步占位再 await：检查与写入之间不能有 await，否则并发派 3 个时都能通过检查 → 超卖到第 4 个
    const slot = `pending:${++this.subagentSeq}`
    this.subagents.set(slot, { permission: req.permission, parent: req.parentSessionId, task: t.value, ...(req.tools?.length ? { allowed: req.tools } : {}) })
    // 子代理继承父会话的模型配置（工作目录 / 执行模式早就继承了，模型这套以前漏了）
    const parentMeta = this.cfg.sessionStore?.list().find((m) => m.id === req.parentSessionId)
    const inheritProfile = (this.sessions.get(req.parentSessionId) as { profileId?: string } | undefined)?.profileId ?? parentMeta?.modelProfileId
    let info: SessionInfo
    try {
      info = await this.createSession({
        title: tr('子任务：{t}', { t: t.value.slice(0, 20) }), hidden: true,
        ...(inheritProfile ? { modelProfileId: inheritProfile } : {}),
        ...(parentMeta?.thinking ? { thinking: parentMeta.thinking } : {}),
        // 父会话绑了 Agent（角色）时子代理也绑同一套：正文进它的系统提示、工具按同一白名单收窄
        ...(parentMeta?.agentId ? { agentId: parentMeta.agentId } : {}),
      })
    } catch (e) {
      this.subagents.delete(slot)   // 建不起来就把并发位退回去，别把它漏在那
      throw e
    }
    const sid = info.id
    this.subagents.delete(slot)
    this.subagents.set(sid, { permission: req.permission, parent: req.parentSessionId, task: t.value, ...(req.tools?.length ? { allowed: req.tools } : {}) })
    // 子会话继承父会话的执行模式：预演模式下子代理自然只有读权限（网关最前面就拦写），
    // 信任档下也不会比主代理更严——否则子代理会卡在自己那份 confirm 档上
    this.setExecMode(sid, this.execModeOf(req.parentSessionId))
    // 记一笔给界面看（运行中）；结束时更新同一条
    const rec: SubagentRecord = { subagentId: sid, title: subagentTitleOf(t.value, req.title), task: t.value, permission: req.permission, status: 'running', startedAt: new Date(t0).toISOString() }
    // 落一条日志：并行派多个子代理时，事后能对上「谁什么时候真正开始跑」（排查界面只显示一个的情况）
    this.cfg.log?.('info', 'subagent started', { parent: req.parentSessionId, subagent: sid, permission: req.permission, at: rec.startedAt })
    const log = this.subagentLog.get(req.parentSessionId) ?? []
    this.subagentLog.set(req.parentSessionId, [...log, rec])
    this.persistSubagentLog(req.parentSessionId)
    const settle = (patch: Partial<SubagentRecord>) => {
      const at = (this.subagentLog.get(req.parentSessionId) ?? []).findIndex((r) => r.subagentId === sid)
      if (at < 0) return
      const next = [...this.subagentLog.get(req.parentSessionId)!]
      next[at] = { ...next[at], ...patch }
      this.subagentLog.set(req.parentSessionId, next)
      this.persistSubagentLog(req.parentSessionId)
    }

    // 从收集总结开始是「真正跑」的部分：同步派直接 await；后台派只建到这里的会话（毫秒级）就返回 jobId
    const run = async (): Promise<SubagentResult> => {
    // 收集最后一条完整的助手消息当总结；轮次结束 / 失败即收
    // 同时把「最近一步」写进记录（节流 400ms）：下拉里能看见子代理在干什么，而不是只有一个「运行中」
    let text = ''
    let turnError: string | undefined
    let stepAt = 0
    const bumpStep = (kind: 'tool' | 'text', label: string) => {
      const now = Date.now()
      if (now - stepAt < 400) return
      stepAt = now
      const one = { kind, label: label.replace(/\s+/g, ' ').trim().slice(0, 120), at: new Date(now).toISOString() }
      // 最近一步给下拉用；同时记进轨迹（最多 50 条），展开子代理时能看到它都做了什么。
      // 文字是 SSE 一段段推来的：并进上一条「✎」里，别让轨迹被几十条文本碎片塞满
      // （用户反馈：每条文本都成了独立的一条记录）。
      const cur = (this.subagentLog.get(req.parentSessionId) ?? []).find((r) => r.subagentId === sid)
      const prev = cur?.steps ?? []
      const last = prev[prev.length - 1]
      const merged = kind === 'text' && last?.kind === 'text'
        ? [...prev.slice(0, -1), { ...last, label: one.label, at: one.at }]
        : [...prev, one]
      settle({ step: one, steps: merged.slice(-50), stepsTotal: (cur?.stepsTotal ?? 0) + 1 })
    }
    // 子代理的**明文**执行记录：dsh 的会话日志是自定义 zstd 分块（主代理读不了、也不适合边跑边读），
    // 这里同步落一份 live.jsonl（一行一个事件，不压缩不加密）。子代理跑很久 / 超时了，
    // 主会话可以据此知道它做到哪一步，接着做，不至于白跑。
    // 目录固定在会话存档之外（见 liveLogDir）：这个时刻子会话还没落盘，拿不到它的会话目录，
    // 绝不回退到 dsh-sessions/<id>（那是 dsh 拒绝的扁平布局，写一次会把整个会话存储打死）。
    const liveDir = liveLogDir(this.cfg.baseDir, sid)
    const livePath = join(liveDir, 'live.jsonl')
    try { await mkdir(liveDir, { recursive: true }) } catch { /* 建不出来就让后面的写失败，不影响执行 */ }
    let liveBuf: string[] = []
    let liveTimer: ReturnType<typeof setTimeout> | undefined
    const flushLive = () => {
      if (!liveBuf.length) return
      const chunk = `${liveBuf.join('\n')}\n`
      liveBuf = []
      void appendFile(livePath, chunk, 'utf8').catch(() => { /* 落盘失败不影响子代理本身 */ })
    }
    const pushLive = (row: Record<string, unknown>) => {
      liveBuf.push(JSON.stringify({ at: new Date().toISOString(), ...row }))
      if (!liveTimer) liveTimer = setTimeout(() => { liveTimer = undefined; flushLive() }, 500)
    }
    pushLive({ type: 'task', task: t.value, permission: req.permission })
    // 同一工具 relay 可能发多次 itemStarted（生成参数 / 名字晚到 / tool/call）：轨迹和明文记录都按 toolId 只记一次
    const seenTools = new Set<string>()
    const finished = new Promise<void>((resolve) => {
      const off = this.onEvent((ev) => {
        if (ev.sessionId !== sid) return
        if (ev.type === 'agent:itemStarted' && ev.tool?.name) {
          const toolId = ev.tool.toolId
          if (!toolId || !seenTools.has(toolId)) {
            if (toolId) seenTools.add(toolId)
            bumpStep('tool', tr('调用 {tool}', { tool: ev.tool.name }))
            // 明文记录：工具调用一行、助手输出一行（超时后主会话靠它定位做到哪一步）
            pushLive({ type: 'tool', name: ev.tool.name })
          }
        }
        if (ev.type === 'agent:itemUpdated' && ev.kind === 'agent_message' && ev.status === 'completed' && ev.text?.trim()) {
          pushLive({ type: 'text', text: ev.text.slice(0, 4000) })
        }
        if ((ev.type === 'agent:itemDelta' || ev.type === 'agent:itemUpdated') && ev.text?.trim()) {
          const tail = ev.text.trim().slice(-80)
          if (tail) bumpStep('text', tail)
        }
        if (ev.type === 'agent:itemUpdated' && ev.kind === 'agent_message' && ev.status === 'completed' && ev.text?.trim()) text = ev.text
        if (ev.type === 'agent:turnCompleted') { off(); resolve() }
        if (ev.type === 'agent:turnFailed') { turnError = ev.error || tr('子代理的这一轮失败了'); off(); resolve() }
      })
    })

    // 没显式给超时就用设置里的「子代理默认超时」（默认 600 秒），派一个就跑很久会白占并发位
    const timeoutMs = clampTimeoutSec(req.timeoutSec, this.cfg.subagentTimeoutSec?.()) * 1000
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      void this.interruptTurn(sid).catch(() => { /* 没有活跃轮次时是 no-op */ })
    }, timeoutMs)

    try {
      await this.sendTurn(sid, composeSubagentTask(t.value, req.contextHint))
      await finished
    } catch (e) {
      turnError = e instanceof Error ? e.message : String(e)
    } finally {
      clearTimeout(timer)
      this.subagents.delete(sid)
    }

    // 被主会话「停止」连带取消的（见 interruptTurn）：收尾时写「已随主会话一起停止」，不报成执行失败
    const stopNote = this.subagentStopNote.get(sid)
    this.subagentStopNote.delete(sid)

    const elapsedMs = Date.now() - t0
    flushLive()   // 下面要读它：把还没落盘的行先写下去
    // 子会话存档：真实路径在 dsh-sessions/<工作目录>/<id>/ 下（以前只拼 dsh-sessions/<id>，
    // 主代理照着这个路径去找必然找不到）。顺手写一份可读的 transcript.md：
    // 会话日志是 zstd 二进制，模型用 read_file 读不了。
    const logPath = await this.writeSubagentTranscript(sid, t.value)
    if (timedOut) {
      // 超时：把「做到哪一步」一起带回去，别让主会话白等一场再整段重派
      const tail = await this.tailOf(livePath, 30, 1800).then((t) => this.localizeLiveLines(t))
      const head = tr('子代理超时（{n} 秒）已中止：{t}', { n: Math.round(timeoutMs / 1000), t: t.value })
      const summary = tail ? `${head}\n\n${tr('超时前最后执行到（完整记录见 {path}）：', { path: livePath })}\n${tail}` : head
      const r: SubagentResult = { subagentId: sid, status: 'failed', summary, error: 'timeout', elapsedMs, logPath }
      settle({ status: 'failed', elapsedMs, summary })
      return r
    }
    if (turnError) {
      // 用户点了「停止」连带取消：说清楚是被停的，不是子代理自己出错（避免主代理以为要重派）
      const summary = stopNote
        ? tr('{note}（{t}）', { note: stopNote, t: t.value })
        : tr('子代理执行失败：{err}', { err: turnError })
      const r: SubagentResult = { subagentId: sid, status: 'failed', summary, error: turnError, elapsedMs, logPath }
      settle({ status: 'failed', elapsedMs, summary: r.summary, ...(stopNote ? { cancelled: true } : {}) })
      return r
    }
    const parsed = parseSubagentSummary(text)
    // 被主会话停止的（turn 以完成收尾而不是失败）：同样不要当成正常结论
    if (stopNote) {
      const summary = tr('{note}（{t}）', { note: stopNote, t: t.value })
      settle({ status: 'failed', elapsedMs, summary, cancelled: true })
      return { subagentId: sid, status: 'failed', summary, error: 'cancelled', elapsedMs, logPath }
    }
    settle({ status: parsed.status, elapsedMs, summary: parsed.summary, ...(parsed.blocked ? { blocked: parsed.blocked } : {}) })
    return { subagentId: sid, status: parsed.status, summary: parsed.summary, ...(parsed.blocked ? { blocked: parsed.blocked } : {}), elapsedMs, logPath }
    }

    if (!bg) return run()
    const jobId = randomBytes(8).toString('hex')
    this.bg.add({ jobId, kind: 'agent', sessionId: req.parentSessionId, terminalId: '', subagentId: sid, command: rec.title, startedAt: t0 })
    void run()
      .then((r) => this.finishAgentJob(jobId, req.parentSessionId, rec.title, r))
      .catch((e) => this.finishAgentJob(jobId, req.parentSessionId, rec.title, {
        subagentId: sid, status: 'failed', summary: tr('子代理执行失败：{err}', { err: String(e) }), error: String(e), elapsedMs: Date.now() - t0,
      }))
    return { jobId, title: rec.title, sessionId: sid }
  }

  /**
   * 子代理跑完落一份**可读**的执行记录，返回它的路径（给主代理在结果被截断时翻细节）。
   *
   * 为什么不是会话日志本身：`session.v4.jsonl.zstd` 是 dsh 的自定义分块格式（不是裸 zstd），
   * 模型用 read_file 读出来是二进制垃圾；而且真实目录还多一层「工作目录转义」
   * （dsh-sessions/<工作目录>/<id>/）。这时子会话的日志已经落盘，能解析到就写在它旁边；
   * 解析不到就退回 live.jsonl 的目录，绝不自己拼一个 dsh 不认的扁平路径。
   */
  private async writeSubagentTranscript(dshId: string, task: string): Promise<string> {
    const rec = [...this.subagentLog.values()].flat().find((r) => r.subagentId === dshId)
    const out = join((await this.sessionDirOf(dshId)) ?? liveLogDir(this.cfg.baseDir, dshId), 'transcript.md')
    try {
      // 步数里的 at 是 UTC ISO：写给人看的记录要转本地，和面板显示一致
      const fmt = (iso: string) => {
        const d = new Date(iso)
        return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
      }
      const lines: string[] = [
        `# 子代理执行记录`,   // i18n-ignore 写给模型 / 用户看的记录文件
        '',
        `任务：${task}`,   // i18n-ignore
        `状态：${rec?.status ?? 'unknown'}`,   // i18n-ignore
        '',
      ]
      if (rec?.steps?.length) {
        lines.push('## 执行步骤', ...rec.steps.map((s) => `- [${fmt(s.at)}] ${s.kind === 'tool' ? '工具' : '输出'}：${s.label}`), '')   // i18n-ignore
      }
      if (rec?.summary) lines.push('## 结论', rec.summary)   // i18n-ignore
      await mkdir(dirname(out), { recursive: true })
      await writeFile(out, lines.join('\n'), 'utf8')
      return out
    } catch {
      return out
    }
  }

  /**
   * 子会话真实目录（dsh-sessions/<工作目录>/<id>）：只认 findLog 解析出来的位置。
   * 解析不到返回 undefined —— 绝不能退回 `<baseDir>/dsh-sessions/<id>`：那是 dsh 明令拒绝的扁平布局，
   * 写一次就把整个会话存储（列表 / 恢复 / 新建）打死，见 subagentStore.liveLogDir。
   */
  private async sessionDirOf(dshId: string): Promise<string | undefined> {
    try {
      const store = (await this.boot() as any).sessionPersistence
      const found = await store.findLog(dshId)   // 0.2 起返回 { sourcePath, currentPath }，按版本分代
      const log: string | undefined = typeof found === 'string' ? found : (found?.sourcePath ?? found?.currentPath)
      return log ? dirname(resolve(log)) : undefined
    } catch { return undefined }
  }

  /** 读文本文件最后几行（子代理超时后给主会话看进度）；读不到返回空串 */
  private async tailOf(path: string, maxLines: number, maxChars: number): Promise<string> {
    try {
      const text = await readFile(path, 'utf8')
      const out = text.split('\n').filter(Boolean).slice(-maxLines).join('\n')
      return out.length > maxChars ? `…${out.slice(-maxChars)}` : out
    } catch { return '' }
  }

  /** live.jsonl 每行带 UTC 的 at：给模型 / 人看之前转成本地时间（和面板、transcript 一致） */
  private localizeLiveLines(text: string): string {
    return text.split('\n').map((line) => {
      if (!line.trim()) return line
      try {
        const j = JSON.parse(line) as { at?: string; [k: string]: unknown }
        if (typeof j.at === 'string') {
          const d = new Date(j.at)
          if (!Number.isNaN(d.getTime())) j.at = d.toLocaleString()
        }
        return JSON.stringify(j)
      } catch { return line }
    }).join('\n')
  }

  // 起一个 agent。dsh 的 sessionId 默认就是我方 id；上下文重置后换成 meta.dshId
  // （dsh 拒绝在已有日志的 id 上新建，所以重置必须换 id）。
  // fork：带着源会话日志前缀新建（分叉 / 重新生成），建好后同 resume 一样回放给界面
  private async spawn(id: string, meta: SessionMeta, resume = false, fork?: ForkSeed): Promise<SessionInfo> {
    const ctx = await this.boot()
    const s = this.cfg.resolveSettings(meta.modelProfileId)
    const window = await this.applySettings(s)
    let dshId = meta.dshId ?? id
    this.dshToOurs.set(dshId, id)
    // 实时：本轮模型首次返回 / 工具在流里被识别 → 记侧车（dsh 不落盘这些时间，重启回放要用）。dshId 可能在下面恢复时换掉，现取
    const relay = createRelay(id, (ev) => this.emit(ev), {
      onFirst: (turn, at) => { void this.times.record(dshId, turn, at) },
      onToolSeen: (callId, at) => { void this.times.recordTool(dshId, callId, at) },
      onReasoning: (key, start, end) => { void this.times.recordReasoning(dshId, key, start, end) },
    })
    const agentOptions = { provider: routeOf(s.provider, s.profileId, s.protocol), model: s.model }
    // create 与 resume 的入参形状**不一样**：resume 要 resumeSessionId 且不收 meta
    // （cwd 从持久化的会话头恢复）。传错的表现是 jsonl 持久化里
    // encodeSegment(undefined) → "Cannot read properties of undefined (reading 'length')"。
    const createAs = (sid: string) => ctx.agents.create({ sessionId: sid as any, agentOptions, meta: { cwd: meta.workDir || homedir() } } as any)
    const resumeAs = (sid: string) => ctx.agents.resume({ resumeSessionId: sid as any, agentOptions } as any)
    // 种子（继承前缀 + 继承标记）随新会话头一起落盘，之后重启照常 resume
    const forkAs = (sid: string, f: ForkSeed) => ctx.agents.create({
      sessionId: sid as any, agentOptions, seed: f.seed as any, inheritedEventCount: f.inherited as any,
      meta: { cwd: meta.workDir || homedir(), parentSession: f.parent as any, isSeeded: true },
    } as any)
    let handle
    let restored = resume || !!fork   // 是否带着历史（决定要不要回放）
    let notice: { reason: string; path?: string } | undefined
    if (resume) {
      try { handle = await resumeAs(dshId) }
      catch (e) {
        this.cfg.log?.('warn', 'resume failed', { sessionId: id, dshId, err: String(e).slice(0, 300) })
        const r = await this.recoverResume(id, dshId, e, resumeAs, createAs)
        handle = r.handle
        restored = r.restored
        notice = r.notice
        // 换了 dsh 会话：映射 + 写回会话记录（下次直接用新 id，不再重复修复/新建）
        this.dshToOurs.set(r.dshId, id)
        dshId = r.dshId
        const cur = this.cfg.sessionStore?.list().find((m) => m.id === id) ?? meta
        this.cfg.sessionStore?.upsert({ ...cur, dshId: r.dshId })
      }
    } else handle = await (fork ? forkAs(dshId, fork) : createAs(dshId))
    const info: SessionInfo = { id, title: meta.title, createdAt: meta.createdAt }
    // 会话绑定的 Agent：正文进系统提示、tools 收窄工具集（定义从用户级 / 项目内目录现读）
    // 没绑定 = 内置默认角色（dev）：任何时候都恰好有一个角色在生效
    const agentDef = await this.cfg.agentDef?.(meta.agentId ?? 'dev', meta.workDir)
    const live: Live = {
      info, dshId, window, compactRatio: clampCompactRatio(s.compactRatio), provider: s.provider, model: s.model, profileId: meta.modelProfileId, applied: s.profileId, route: agentOptions,
      handle: handle as any, relay, ctxTokens: 0, steps: 0, compactions: 0, lastUsed: Date.now(), turning: false,
      ...(meta.thinking ? { thinking: meta.thinking } : {}),   // 会话级思考深度：从会话记录恢复（重启后还在）
      ...(agentDef ? { agentId: agentDef.id, agentPrompt: buildAgentSection(agentDef), ...(agentDef.tools?.length ? { agentTools: agentDef.tools } : {}) } : {}),
    }
    this.sessions.set(id, live)
    await this.evictIdle(id)

    // 会话级切换模型：每步请求的路由 / 模型按 live.route 改写（AgentOptions 只管首个请求，之后 dsh 沿用持久化的请求头）。
    // 回合进行中切换时 live.needsApply 置位，在下一个请求发出前现套（不打断已发出的请求，也不用等下一次提问）。
    // 推理强度是按路由解析的，换了路由就丢掉沿用的值，让新适配器按自己的默认来
    handle.agent.ctx.on('agent/request' as any, (async (_p: unknown, next: () => Promise<any>) => {
      if (live.needsApply) {
        try { await this.applyProfile(live) }
        catch (e) { this.cfg.log?.('warn', 'apply pending profile failed', { sessionId: id, err: String(e).slice(0, 200) }) }
      }
      const r = await next()
      if (r?.provider === live.route.provider && r?.model === live.route.model) return r
      const { reasoningEffort: _e, ...rest } = r ?? {}
      return { ...rest, provider: live.route.provider, model: live.route.model }
    }) as any)

    // 该 agent 的会话事件 → 我方 AgentEvent，顺带记上下文用量 / 步数 / 压缩
    handle.agent.ctx.on('session/event' as any, ((...a: any[]) => {
      const ev = a.find((x: any) => x && typeof x === 'object' && typeof x.type === 'string') as DshEvent | undefined
      if (!ev) return
      let endedTurn: unknown
      let retryReason: unknown
      if (ev.type === 'turn/start') { live.turning = true; live.turn = ev.data?.turn }
      if (ev.type === 'turn/end') {
        endedTurn = (ev.data as any)?.turn ?? live.turn
        live.turning = false; live.turn = undefined; live.lastUsed = Date.now(); this.plans.clear(id)   // 计划只在本轮有效（纯内存操作，不碰 dsh）
        const reason = (ev.data as any)?.reason ?? {}
        // 用户停止 / 正常结束 → 重试预算清零；错误类留给 relay 发完 turnFailed 再决定要不要自动补一轮
        if (isNormalEnd(reason)) this.retryBudget.reset(id)
        else retryReason = reason
      }
      relay(ev)
      this.track(id, live, ev, true)
      if (retryReason !== undefined) this.scheduleFormatRetry(id, live, endedTurn, retryReason)
    }) as any)

    // 0.2 起流式文本 / 推理增量走 agent/assistant-stream 帧（不进 session/event），翻成旧词汇交给同一个 relay
    const fromFrame = createStreamAdapter()
    handle.agent.ctx.on('agent/assistant-stream' as any, ((p: any) => {
      const ev = fromFrame(p?.frame)
      if (ev) {
        // 思考过程字符数：界面上「思考过程 · N 字」就是从这里来的，provider 的 usage 不一定给 reasoning token
        if (ev.type === 'assistant/chunk') {
          const c = (ev as { data?: { chunk?: { type?: string; text?: string } } }).data?.chunk
          if (c?.type === 'reasoning-delta' && typeof c.text === 'string') live.thinkChars = (live.thinkChars ?? 0) + c.text.length
        }
        relay(ev)
      }
    }) as any)

    // resume 时 dsh 把历史作为**构造种子**载入（Session 文档明确：不会重发到 session/event firehose），
    // 而 relay 只订阅 session/event，于是重启后重连前端收不到任何历史 item。这里把持久化事件日志
    // 手动灌进 relay 让前端重建对话。仿 CodeWhale 版 since_seq=0 重放：item.* 正常 relay 重建内容，
    // turn.* 跳过，避免「上次进程被杀留下的孤儿 turn/start」让前端 busy 永久卡死。
    if (restored) this.replayHistory(id, live, true)
    // 计划进度：**打开会话时不推**（旧计划会在界面上凭空亮起一条进度条）。磁盘上的计划仍会
    // 由 planProgress.textFor 进系统提示，下次 update_plan_progress 推新状态时进度条才出现
    void this.planProgress.load(id)
    // 历史恢复不了：对话区出一条系统提示（不是错误页），会话照常可用
    if (notice) this.emit({ type: 'agent:historyUnrecoverable', sessionId: id, ...notice })
    return info
  }

  // resume 失败后的恢复（dsh 0.2 读不了 0.1.1 的旧日志等）：
  //  1) 旧格式能修的（见 legacyRepair.ts）→ 修复副本写到新 dsh id，resume 它，历史完整回放；原日志不动；
  //  2) 修不了 → 用新 dsh id 开空会话，并告知前端（原记录路径一并给出）。
  // 绝不在原 id 上新建：磁盘上有同 id 日志时 dsh 会拒绝（SessionAlreadyExistsError）。
  // 原 id 根本没有日志（旧 CodeWhale 时代的会话，历史已另行归档）→ 安静地开新的，不提示。
  private async recoverResume(id: string, dshId: string, err: unknown, resumeAs: (sid: string) => Promise<any>, createAs: (sid: string) => Promise<any>):
    Promise<{ handle: any; dshId: string; restored: boolean; notice?: { reason: string; path?: string } }> {
    const store = (this.ctx as any)?.sessionPersistence
    const found = await store?.findLog(dshId).catch(() => undefined)
    const newId = () => `${id}_${randomUUID().slice(0, 8)}`
    if (found) {
      const fixId = newId()
      try {
        const fix = await repairLegacyLog(store, dshId, fixId)
        if (fix) {
          try {
            const handle = await resumeAs(fixId)
            this.cfg.log?.('info', 'legacy session log repaired', { sessionId: id, from: dshId, to: fixId, changes: fix.changes.slice(0, 20), total: fix.changes.length })
            return { handle, dshId: fixId, restored: true }
          } catch (e) {
            this.cfg.log?.('warn', 'repaired log still not resumable', { sessionId: id, err: String(e).slice(0, 300) })
            await rm(dirname(fix.path), { recursive: true, force: true }).catch(() => {})   // 副本是我们写的，删掉；原日志不动
          }
        }
      } catch (e) { this.cfg.log?.('warn', 'legacy repair failed', { sessionId: id, err: String(e).slice(0, 300) }) }
    }
    const fresh = newId()
    const handle = await createAs(fresh)
    this.cfg.log?.('warn', 'history unrecoverable, started an empty session', { sessionId: id, from: dshId, to: fresh })
    const path = typeof found === 'string' ? found : found?.sourcePath
    return { handle, dshId: fresh, restored: false, notice: found ? { reason: failureSummary(err), ...(path ? { path } : {}) } : undefined }
  }

  // 把会话完整事件日志灌给 relay，让前端重建对话。回放模式下 turn.* 只翻成时间（turnTiming），
  // 不发 turnStarted/Completed（孤儿 turn/start 会让前端 busy 卡死）。
  // count=true 时顺带累计用量/步数（resume 冷启动）；渲染页重载后的重放只重建界面，不重复累计。
  private replayHistory(id: string, live: Live, count: boolean): void {
    // 0.2 起 session 不再暴露 events 数组，只有 snapshotEvents()（官方标了 deprecated 但仍是同步读全量的唯一入口）
    const session = (live.handle.agent as any)?.session
    const events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : session?.events
    if (Array.isArray(events)) {
      // 回放用独立的翻译器：实时那个记着本轮已完成的块，会把回放的同一批块当重复跳过
      const firsts = this.times.firstOf(live.dshId)
      const tools = this.times.toolsOf(live.dshId)
      const reasoning = this.times.reasoningOf(live.dshId)
      const relay = createRelay(id, (ev) => this.emit(ev), { replay: true, firstAtOf: (t) => firsts[t], toolAtOf: (c) => tools[c], reasoningAtOf: (k) => reasoning[k] })
      for (const ev of events as DshEvent[]) {
        relay(ev)
        if (count) this.track(id, live, ev, false)   // 回放只累计，不发通知（重连不该弹压缩提示/建议）
      }
    }
    if (live.ctxTokens > 0) this.emitUsage(id, live)
  }

  // 渲染页重载（Ctrl+R / 崩溃恢复 / 开发热重载）后界面的对话全丢了，但会话还活在主进程里：
  // 标记全部活会话，下次界面 reconnect 时重放一遍历史
  private replayPending = new Set<string>()
  markRendererReloaded(): void { for (const id of this.sessions.keys()) this.replayPending.add(id) }

  // ── 上下文：用量 / 步数 / 自动压缩 ────────────────────
  // 压缩本身由 dsh-compaction-basic 在步边界自动做（超阈值 → 较早历史摘要成检查点，任务继续）。
  // 这里只观测：用量给 UI 进度条；压缩开始/结束给 UI 提示；步数多了且压缩过 → 建议开新会话（一次）。
  // live=true 是实时事件，false 是重连回放（只累计不通知）。
  private track(id: string, s: Live, ev: DshEvent, live: boolean): void {
    // 首次输出时间：tok/s 的分母从第一个文本 / 思考增量算起（不含排队和首 token 前的等待）
    if (live && ev.type === 'assistant/chunk') {
      const chunk = (ev as { data?: { chunk?: { type?: string } } }).data?.chunk
      if ((chunk?.type === 'text-delta' || chunk?.type === 'reasoning-delta') && !s.reqFirstAt) s.reqFirstAt = Date.now()
    }
    const tokens = contextTokensOf(ev)
    if (tokens !== undefined) {
      s.ctxTokens = tokens
      if (live) {
        const u = requestUsageOf(ev)
        // 先落用量再发 contextUsage：UI 收到事件去刷「本会话 tokens」时能读到这条
        const st = u ? this.takeTurnStats(s, u) : undefined
        if (u) this.cfg.recordUsage?.({
          sessionId: id, provider: s.provider, model: s.model,
          input: u.input, cacheRead: u.cacheRead, output: u.output,
          ...(st?.ms ? { ms: st.ms } : {}),
          ...(u.thinking ? { thinking: u.thinking } : {}),
          ...(!u.thinking && st?.thinkChars ? { thinkChars: st.thinkChars } : {}),
          ...(this.cfg.isUnattended?.(id) ? { unattended: true } : {}),
        })
        this.emitUsage(id, s)
        if (u && st) this.emitTurnStats(id, u, st)
      }
    }
    if (ev.type === 'step/start') {
      s.steps++; s.reqStartAt = Date.now(); s.reqFirstAt = undefined; s.thinkChars = 0
      if (live) { this.maybeSuggestReset(id, s); this.maybeNotifyStepLimit(id, s) }
    }
    else if (ev.type === 'turn/start') { s.reqStartAt = Date.now(); s.reqFirstAt = undefined }
    else if (ev.type === 'turn/end') { s.reqStartAt = undefined; s.reqFirstAt = undefined }
    else if (ev.type === 'compaction/start' && live) {
      s.compacting = true
      // 手动压缩是用户自己点的，界面已有「正在压缩上下文…」，不再弹「正在自动压缩…」那条提示
      if (!s.manualCompacting) this.emit({ type: 'agent:contextCompacting', sessionId: id })
    }
    else if (ev.type === 'compaction/summary') s.lastSummary = textBlocks(ev.data?.summary) || s.lastSummary
    else if (ev.type === 'compaction/end') {
      s.compacting = false
      const error = ev.data?.error ? String(ev.data.error) : undefined
      if (!error) s.compactions++
      if (!live) return
      if (error) this.cfg.log?.('warn', 'compaction failed', { sessionId: id, error: error.slice(0, 200) })
      this.emit({ type: 'agent:contextCompacted', sessionId: id, ...(error ? { error } : {}) })
      if (!error) this.remeasure(id, s)   // 百分比立刻改小，别让人以为没压下去
      this.maybeSuggestReset(id, s)
    }
  }

  // 压缩刚结束时，界面上的百分比还是**上一次请求**的旧值——真实 usage 要等下一轮请求才回来，
  // 中间这段时间用户会以为「压了没用」。这里直接用 dsh 的 token 计量服务按当前 surface 重算一次，
  // 数字立刻变小；下一轮请求回来后再用真实 usage 覆盖（同一套估算口径，差得不远）。
  // 手动压缩（compactNow）和自动压缩（compaction/end）都走这里。
  private remeasure(id: string, s: Live): void {
    let tokens: number | undefined
    try {
      const meter = (this.ctx as any)?.tokenMeter
      const session = (s.handle.agent as any)?.session
      const m = meter?.measure && session ? meter.measure(session) : undefined
      if (typeof m?.surfaceTokens === 'number' && m.surfaceTokens > 0) tokens = m.surfaceTokens
    } catch { /* 计量失败不影响压缩本身：保持旧数字，等下一次请求刷新 */ }
    if (tokens === undefined || tokens === s.ctxTokens) return
    s.ctxTokens = tokens
    this.emitUsage(id, s)
  }

  private maybeSuggestReset(id: string, s: Live): void {
    const steps = this.cfg.contextResetSteps?.() ?? 100
    if (s.suggested || s.compactions === 0 || steps <= 0 || s.steps < steps) return
    s.suggested = true
    this.emit({ type: 'agent:resetSuggested', sessionId: id, steps: s.steps, compactions: s.compactions, summary: s.lastSummary ?? '' })
  }

  private maybeNotifyStepLimit(id: string, s: Live): void {
    if (s.stepLimitNotified || s.steps <= SESSION_STEP_LIMIT) return
    s.stepLimitNotified = true
    this.emit({ type: 'agent:stepLimit', sessionId: id, steps: s.steps, limit: SESSION_STEP_LIMIT, summary: s.lastSummary ?? '' })
  }

  /** 已超过步数硬上限时返回当前步数/上限/摘要；供重连后同步给界面 */
  stepLimitOf(sessionId: string): { steps: number; limit: number; summary: string } | undefined {
    const live = this.sessions.get(sessionId)
    if (!live || live.steps <= SESSION_STEP_LIMIT) return undefined
    return { steps: live.steps, limit: SESSION_STEP_LIMIT, summary: live.lastSummary ?? '' }
  }

  // dsh 的 usage 按**请求**给，inputTokens+cacheReadTokens 就是这次请求的真实提示词长度。
  // 界面上的百分比用**模型窗口**做分母（用户理解的口径），压缩阈值另给一个字段：
  // 阈值 = min(上限, 窗口 × 比例)，比例按模型配置（默认 60%）
  private emitUsage(sessionId: string, s: Live): void {
    const compactAt = effectiveLimit(this.cfg.contextLimitTokens?.() ?? 0, s.window, s.compactRatio)
    this.emit({ type: 'agent:contextUsage', sessionId, inputTokens: s.ctxTokens, limit: compactAt, window: s.window, compactAt })
  }

  // 本次请求的耗时与思维链：算一次，用量落库与 UI 事件共用（避免两处各算一遍时间）
  private takeTurnStats(s: Live, u: { thinking?: number }): { ms?: number; thinkChars?: number } {
    const start = s.reqStartAt ?? s.reqFirstAt
    const chars = s.thinkChars ?? 0
    s.reqStartAt = undefined
    s.reqFirstAt = undefined
    s.thinkChars = 0
    const ms = start ? Date.now() - start : 0
    return { ...(ms >= 50 ? { ms } : {}), ...(!u.thinking && chars ? { thinkChars: chars } : {}) }
  }

  // 单次模型调用的输出速度：从请求开始（step/start）到本次 usage 到达，算的是整段请求耗时。
  private emitTurnStats(sessionId: string, u: { output: number; input: number; cacheRead: number; thinking?: number }, st: { ms?: number; thinkChars?: number }): void {
    if (!st.ms) return
    this.emit({
      type: 'agent:turnStats', sessionId,
      outputTokens: u.output, inputTokens: u.input, cacheReadTokens: u.cacheRead, ms: st.ms,
      ...(u.thinking ? { thinkingTokens: u.thinking } : {}),
      ...(st.thinkChars ? { thinkingChars: st.thinkChars } : {}),
    })
  }

  /**
   * 设置里改了模型配置（上下文窗口 / 压缩阈值）后调用：把所有**空闲**会话重新套一遍配置并重推用量。
   * 回合进行中的跳过 —— 配置在回合内本来就不生效（见 applyProfile 的调用点），硬换窗口会让压缩判断错乱。
   */
  async refreshUsageAll(): Promise<void> {
    for (const [id, live] of this.sessions) {
      if (live.turning) continue
      try {
        await this.applyProfile(live)
        this.emitUsage(id, live)
      } catch { /* 单会话失败不影响其它 */ }
    }
  }

  // ── turn ────────────────────────────────────────────
  // attachments：文件 / 目录只把路径追加到消息末尾（见 shared/ai/attachments.ts 的路径块）；
  // 图片存进附件存档，作为图片内容块随消息发送——会话所用配置没开「支持图片」时拒绝（不悄悄丢图）
  /**
   * 分叉会话的第一次发言：把「上一会话摘要」拼进这条消息（只拼一次，之后不再占上下文）。
   * 为什么不塞进种子：种子里的 <context> 块在重放/发送时会被丢掉（实测），拼在真正的第一条消息上才可靠。
   */
  private forkDigestAttachment(sessionId: string): ContextAttachment | undefined {
    const meta = this.cfg.sessionStore?.list().find((m) => m.id === sessionId)
    if (!meta || meta.digestSent) return undefined
    // 摘要 + 最近几轮**原文**一起带给模型：只给界面看气泡、模型看不到的话，它还得重新翻一遍
    // （用户实测反馈：分叉后模型又问「你现在是哪个分支、改完了吗」）。
    // 两者都只挂这一次：发完置 digestSent，之后不再重复占上下文。
    const turns = (meta.forkPreview ?? [])
      .map((t) => `${t.role === 'user' ? '你' : 'AI'}：${t.text}`)   // i18n-ignore 发给模型的上下文
      .join('\n\n')
    const text = [meta.contextDigest?.trim() ?? '', turns ? `【上一会话最近几轮原文】\n${turns}` : '']   // i18n-ignore 发给模型的上下文
      .filter(Boolean).join('\n\n')
    if (!text) return undefined
    this.cfg.sessionStore?.upsert({ ...meta, digestSent: true })
    return { kind: 'context', ctx: 'session', name: tr('上一会话摘要'), text }
  }

  async sendTurn(sessionId: string, prompt: string, attachments: TurnAttachment[] = []): Promise<void> {
    this.retryBudget.reset(sessionId)   // 用户自己发了消息：自动重试预算清零
    // 「可切换的角色」清单每轮刷新一次（项目内角色随会话工作目录变化；读盘是异步的，系统提示段只能读缓存）
    await this.refreshAgentCatalog(sessionId)
    // 分叉会话的第一次发言：把「上一会话摘要」作为上下文附件挂在消息上（只挂一次）。
    // 不直接拼进正文：userContent 会重排 <context> 块，拼在正文里会被丢掉（实测）。
    const dg = this.forkDigestAttachment(sessionId)
    this.drive(sessionId, await this.userContent(sessionId, prompt, dg ? [...attachments, dg] : attachments))
  }

  /**
   * 回合进行中追问（steering）：进收件箱的 next-step，当前步骤结束、模型下一次请求前插进对话，本轮接着跑；
   * 空闲时 dsh 会直接开一轮。返回消息 id：被接纳时 user/message 事件的 id 就是它（界面据此把「等待插入」气泡落位），撤回也用它
   */
  async steer(sessionId: string, prompt: string, attachments: TurnAttachment[] = []): Promise<string> {
    this.retryBudget.reset(sessionId)   // 用户插话：同样把自动重试预算清零
    return this.drive(sessionId, await this.userContent(sessionId, prompt, attachments), 'steer')
  }

  /** 撤回还没插入的追问；已经被接纳（或已随停止清掉）返回 false */
  unsteer(sessionId: string, messageId: string): boolean {
    const live = this.sessions.get(sessionId)
    if (!live) return false
    try { return live.handle.agent.inbox.remove(messageId as any) } catch { return false }
  }

  // 用户消息内容块：恢复被释放的会话、回合之间应用所选配置、脱敏、附件（路径块 / 图片存档）
  private async userContent(sessionId: string, prompt: string, attachments: TurnAttachment[]): Promise<unknown[]> {
    // 会话可能已被 LRU 释放（界面还停在它上面）：先从磁盘恢复再发
    if (!this.sessions.has(sessionId)) {
      const meta = this.cfg.sessionStore?.list().find((m) => m.id === sessionId)
      if (meta) await this.reconnectSession(meta)
    }
    // 回合之间：按会话所选配置现读（切过模型 / 改过配置都在这一回合生效）
    const live = this.sessions.get(sessionId)
    if (live && !live.turning) await this.applyProfile(live)
    const images = attachments.filter((a) => a.kind === 'image')
    if (images.length && !this.cfg.resolveSettings(live?.profileId).multimodal) throw new Error(tr('当前模型不支持图片，可在模型设置里开启「支持图片」或切换模型'))
    // 防御：界面上限（8 张 / 合计 20MB）被绕过时（旧版本、脚本直调 IPC）也要挡住，别让超大一坨图进请求
    if (images.length > IMAGE_MAX_PER_MESSAGE)
      throw new Error(tr('每条消息最多 {n} 张图片', { n: IMAGE_MAX_PER_MESSAGE }))
    const imageBytes = images.reduce((n, i) => n + base64Bytes(i.data), 0)
    if (imageBytes > IMAGE_MAX_TOTAL_BYTES)
      throw new Error(tr('图片总量超过 {mb}MB，请删掉几张再发', { mb: Math.round(IMAGE_MAX_TOTAL_BYTES / 1024 / 1024) }))
    const paths = attachments.flatMap((a) => (a.kind === 'file' || a.kind === 'dir' ? [{ kind: a.kind, path: a.path }] : []))
    // 用户贴进来的终端输出里若带密钥保险箱的明文，进模型前同样换回占位符（@ 引用 / 终端块同样）
    const mask = (s: string) => this.cfg.secretVault?.mask(s) ?? s
    const ctxs = attachments.filter((a): a is ContextAttachment => a.kind === 'context').map((c) => ({ ...c, text: mask(c.text) }))
    const text = withPathsBlock(withContextBlocks(mask(prompt), ctxs), paths, process.platform)
    const refs = images.length
      ? await ((await this.boot()) as any).attachments.saveImages(images.map((i) => ({ data: new Uint8Array(Buffer.from(i.data, 'base64')), mediaType: i.mediaType, name: i.name })))
      : []
    return [...(text ? [{ type: 'text', text }] : []), ...refs.map((attachment: unknown) => ({ type: 'image', attachment }))]
  }

  /** 按存档 id 取图片（data URL），界面回放缩略图 / 大图用；找不到返回 null */
  readImage(id: string): Promise<string | null> { return readStoredImage(this.attachmentRoot, id) }

  // 把会话所选配置落到引擎并作为本会话之后请求的路由
  private async applyProfile(live: Live): Promise<void> {
    const base = this.cfg.resolveSettings(live.profileId)
    // 会话级思考深度：会话里选过就用它，否则用模型配置里的默认值
    const s = live.thinking !== undefined ? { ...base, thinking: live.thinking } : base
    live.window = await this.applySettings(s)
    live.compactRatio = clampCompactRatio(s.compactRatio)
    live.route = { provider: routeOf(s.provider, s.profileId, s.protocol), model: s.model }
    live.provider = s.provider
    live.model = s.model
    live.applied = s.profileId
    live.needsApply = false
  }

  /**
   * 会话级切换模型（持久化在会话元数据）。空闲时立即生效；回合进行中先记下（pending=true），
   * 下一个模型请求发出前在 agent/request 中间件里现套 —— 不用等到下一次提问。
   * profileId 为空 = 跟随默认配置。
   */
  async setSessionModel(sessionId: string, profileId?: string): Promise<{ pending: boolean }> {
    const m = this.cfg.sessionStore?.list().find((x) => x.id === sessionId)
    if (!m) throw new Error('session_not_found')
    const s = this.cfg.resolveSettings(profileId)
    if (providerMeta(s.provider).needsApiKey && !s.apiKey) throw new Error(tr('api_key_not_configured: 该模型配置还没填 API Key'))
    const { modelProfileId: _old, ...rest } = m
    this.cfg.sessionStore?.upsert(profileId ? { ...rest, modelProfileId: profileId } : rest)
    const live = this.sessions.get(sessionId)
    if (!live) return { pending: false }
    live.profileId = profileId || undefined
    if (live.turning) { live.needsApply = true; return { pending: true } }
    await this.applyProfile(live)
    return { pending: false }
  }

  /**
   * 会话级思考深度：只影响本会话（不动模型配置）。空闲时立即生效；
   * 回合进行中先记下（pending=true），下一个模型请求前现套。level 空 = 跟随模型配置。
   */
  async setSessionThinking(sessionId: string, level?: ThinkingLevel): Promise<{ pending: boolean }> {
    const meta = this.cfg.sessionStore?.list().find((x) => x.id === sessionId)
    if (!meta) throw new Error('session_not_found')
    // 落库：重启 / 会话被闲置驱逐后再点回来，这一档还在（以前只在内存，重启就回「跟随配置」）
    const { thinking: _old, ...rest } = meta
    this.cfg.sessionStore?.upsert(level ? { ...rest, thinking: level } : rest)
    const live = this.sessions.get(sessionId)
    if (!live) return { pending: false }        // 不在内存：已落库，恢复会话时按库里的值生效
    live.thinking = level
    if (live.turning) { live.needsApply = true; return { pending: true } }
    await this.applyProfile(live)
    return { pending: false }
  }

  /** 当前会话生效的思考深度（未覆盖时 undefined = 跟随配置） */
  sessionThinking(sessionId: string): { level?: ThinkingLevel; pending: boolean } {
    const live = this.sessions.get(sessionId)
    if (!live) return { level: this.cfg.sessionStore?.list().find((x) => x.id === sessionId)?.thinking, pending: false }
    return { level: live.thinking, pending: live.turning }
  }

  /**
   * 会话绑定 Agent（角色）：正文进系统提示、tools 收窄工具集；id 空 = 解绑。
   * 落库在会话元数据上（重启 / 被驱逐后再点回来还在）。系统提示与工具拦截都是每次请求现读，
   * 所以这里**立即生效**；返回 pending 只用于提示"本轮仍在按旧角色跑完"。
   */
  async setSessionAgent(sessionId: string, agentId?: string): Promise<{ pending: boolean }> {
    const meta = this.cfg.sessionStore?.list().find((x) => x.id === sessionId)
    if (!meta) throw new Error('session_not_found')
    // 不传 = 回到内置默认角色（dev），不是「清空绑定」：任何时候都恰好有一个角色在生效
    const want = agentId?.trim() || 'dev'
    const def = await this.cfg.agentDef?.(want, meta.workDir)
    if (!def) throw new Error(tr('找不到这个 Agent（可能已被删除或未启用）：{id}', { id: want }))
    const { agentId: _old, ...rest } = meta
    this.cfg.sessionStore?.upsert({ ...rest, agentId: def.id })
    const live = this.sessions.get(sessionId)
    if (!live) return { pending: false }
    live.agentId = def.id
    live.agentPrompt = buildAgentSection(def)
    live.agentTools = def.tools
    return { pending: live.turning }
  }

  /** 会话当前绑定的 Agent：内存优先，否则读会话记录（没绑定 = 内置默认角色 dev） */
  sessionAgent(sessionId: string): { agentId?: string; pending: boolean } {
    const live = this.sessions.get(sessionId)
    if (live) return { agentId: live.agentId ?? 'dev', pending: live.turning }
    return { agentId: this.cfg.sessionStore?.list().find((x) => x.id === sessionId)?.agentId ?? 'dev', pending: false }
  }

  /** 会话所选配置 + 是否还没生效（回合进行中切换的） */
  sessionModel(sessionId: string): { profileId?: string; pending: boolean } {
    const live = this.sessions.get(sessionId)
    const profileId = live ? live.profileId : this.cfg.sessionStore?.list().find((x) => x.id === sessionId)?.modelProfileId
    const want = this.cfg.resolveSettings(profileId).profileId
    return { profileId, pending: !!live && (live.needsApply === true || live.applied !== want) }
  }

  // 超过上限时释放最久没用的空闲会话（keep = 刚用到的那个，不释放）。
  // 在跑的、有待授权的、无人值守巡检的都不动；全都忙就暂时超限，等下次再收。
  private async evictIdle(keep: string): Promise<void> {
    while (this.sessions.size > MAX_LIVE_SESSIONS) {
      const busy = new Set([...this.pendingAsk.values()].map((v) => v.sessionId))
      let victim: [string, Live] | undefined
      for (const e of this.sessions) {
        const [sid, l] = e
        if (sid === keep || l.turning || busy.has(sid) || this.starting.has(sid) || this.cfg.isUnattended?.(sid)) continue
        if (!victim || l.lastUsed < victim[1].lastUsed) victim = e
      }
      if (!victim) return
      this.cfg.log?.('info', 'evict idle session', { sessionId: victim[0], live: this.sessions.size })
      await this.closeSession(victim[0])
    }
  }

  // followup 排队一轮并唤醒驱动器。**发出即返回，不等这轮跑完** —— 上层（UI 的乐观气泡、
  // 对外 API 的 taskId）都靠 turnStarted/turnCompleted 事件推进，若在这里 await whenIdle，
  // 一次 sendTurn 会把 IPC 调用挂住整轮（实测把对外 API 直接卡死）。
  // UserMessage 必须用 createUserMessage 造（要 id + source），手搓对象会被**静默丢弃**、turn 空转。
  // mode = steer：进 next-step（见 steer()）
  private drive(sessionId: string, content: unknown[], mode: 'followup' | 'steer' = 'followup'): string {
    const live = this.sessions.get(sessionId)
    if (!live) throw new Error('session_not_found')
    if (live.steps > SESSION_STEP_LIMIT) throw stepLimitError()
    live.lastUsed = Date.now()
    // 历史图片裁剪：只保留最近几条消息的原图，更早的在请求投影里换成占位文字
    //（sendTurn 与 steer 都经过这里；失败只记日志，不影响发送）
    try { imagePrune.pruneOldImages((live.handle.agent as any)?.session, imagePrune.IMAGE_KEEP_MESSAGES) }
    catch (e) { this.cfg.log?.('warn', 'image prune failed', { sessionId, err: String(e).slice(0, 200) }) }
    const msg = createUserMessage({ content: content as any, source: { kind: 'user' } }) as any
    if (mode === 'steer') live.handle.agent.steer(msg)
    else live.handle.agent.followup(msg)
    // 消息已经发出去了，更新「最近活跃」失败不能让 sendTurn 报错（否则 UI 显示发送失败，AI 却在跑）
    try { this.cfg.sessionStore?.touch(sessionId, new Date().toISOString()) }
    catch (e) { this.cfg.log?.('warn', 'touch session failed', { sessionId, err: String(e).slice(0, 200) }) }
    return String(msg.id)
  }

  /**
   * 模型把工具参数吐成非法 JSON、整轮因此失败时，自动补一轮让它重出正确的参数。
   *
   * 为什么不在失败当下直接 followup：这是 session/event 回调内部，同步调 followup 会被 dsh 判成
   * reenter 而丢弃（见 AGENTS.md 的 dsh 事件回调已知坑），所以交给 setTimeout 跳出当前调用栈。
   * 只认「参数 JSON 语法」这一类错误（见 turnRetry.isRetryableFormatError），用户停止、工具失败、
   * 鉴权 / 网络 / 限额错误都不在这里处理；连着重试超过预算就把失败原样留给用户。
   * 无人值守巡检（定时任务）同样重试：那里没人能点「重新生成」，一次格式抖动就把整次巡检废掉，
   * 反而更该自动补救 —— 上限仍由 RetryBudget 卡住。
   */
  private scheduleFormatRetry(sessionId: string, live: Live, endedTurn: unknown, reason: unknown): void {
    const raw = String((reason as { error?: { message?: unknown } } | null)?.error?.message ?? (reason as { kind?: unknown } | null)?.kind ?? '')
    if (!isRetryableFormatError(raw)) return
    const attempt = this.retryBudget.take(sessionId)
    if (attempt === undefined) {
      this.cfg.log?.('warn', 'auto retry budget exhausted', { sessionId, err: raw.slice(0, 200) })
      return
    }
    this.emit({ type: 'agent:turnRetrying', sessionId, turnId: turnIdOf(endedTurn), attempt, max: MAX_AUTO_RETRIES, error: friendlyError(raw) })
    this.cfg.log?.('info', 'auto retry on malformed tool arguments', { sessionId, attempt, err: raw.slice(0, 200) })
    setTimeout(() => {
      // 会话可能已被释放 / 关掉，或用户自己又发了消息（turning）：都不再补这一轮
      const cur = this.sessions.get(sessionId)
      if (!cur || cur !== live || cur.turning) return
      try { this.drive(sessionId, [{ type: 'text', text: retryPrompt(attempt, MAX_AUTO_RETRIES) }]) }
      catch (e) { this.cfg.log?.('warn', 'auto retry failed', { sessionId, err: String(e).slice(0, 200) }) }
    }, 0)
  }


  // 进程内直接有 turn 级取消 —— sdk/client 那条 "No mid-turn cancel" 是 stdio 线协议的限制。
  // 在途 exec 由 dsh 经 exec.signal 中止（Terminal.execCapture 收到 abort 发 Ctrl-C）。
  // 不自己发 turnFailed：dsh 取消后会发真实的 turn/end，带正确 turnId，由 relay 转出。
  async interruptTurn(sessionId: string): Promise<void> {
    // 先把这个会话名下的后台任务真的停掉（先 TERM 后 KILL）：用户点了停止，就别让它在后台继续跑。
    // 取消的任务不叫醒模型 —— 它没必要为一条已经被停掉的任务再开一轮。
    // 不 await：登记同步清掉、杀进程在后台跑，用户点停止要立刻见效。
    this.cancelBgOfSession(sessionId)
    // 先连带停掉这个会话派出去的子代理：否则用户点了「停止」，子代理还在后台跑（最多跑满 10 分钟超时）。
    // 子代理是独立隐藏会话，必须逐个 cancel；状态由它自己的 turnFailed 收尾（记成「已随主会话一起停止」）
    for (const [sid, sub] of [...this.subagents]) {
      if (sub.parent !== sessionId) continue
      this.subagentStopNote.set(sid, tr('已随主会话一起停止'))
      const child = this.sessions.get(sid)
      if (child) {
        try { child.handle.agent.cancel({ kind: 'user' }) } catch { /* 没活跃 turn 时是 no-op */ }
      }
      this.dropPendingAsks(sid)
    }
    const live = this.sessions.get(sessionId)
    // cause 是对象（0.2 的 AgentCancelCause）。0.1.1 时代这里传字符串 'user'，被原样写进 turn/end，
    // 0.2 的迁移器读不回来（升级后旧会话打不开的根因，见 legacyRepair.ts）；0.2 下传字符串也不认（kind 缺失）
    if (live) { try { live.handle.agent.cancel({ kind: 'user' }) } catch { /* 无活跃 turn 时是 no-op */ } }
    this.dropPendingAsks(sessionId)
  }

  // ask 之后若 approval/request 没触发（turn 被取消等），条目会一直留着
  private dropPendingAsks(sessionId: string): void {
    for (const [k, v] of this.pendingAsk) if (v.sessionId === sessionId) this.pendingAsk.delete(k)
    for (const [k, v] of this.overrides) if (v.sessionId === sessionId) this.overrides.delete(k)
    this.plans.clear(sessionId)
  }

  // ── 一次性补全（终端里自然语言写命令）───────────────────
  // 不建会话、不带工具、不落日志：直接走 llm.stream，用默认配置（路由 / key / baseUrl 与新会话同一套，见 applySettings）。
  // 不传 temperature / maxTokens：有的端点（推理模型）拒非默认温度，推理模型的思考也算 max_tokens，截短了反而没输出
  // source：用量统计里的来源标签（不属于任何会话的一次性调用，sessionId 记为空）
  // profileId：用哪套模型配置（AI 复核可选更便宜的；缺省 / 已删 = 默认配置）
  async complete(system: string, user: string, signal?: AbortSignal, source = 'one-shot', profileId?: string): Promise<string> {
    const ctx = await this.boot()
    const s = this.cfg.resolveSettings(profileId)
    await this.applySettings(s)
    let text = ''
    const stream = (ctx as any).llm.stream({
      provider: routeOf(s.provider, s.profileId, s.protocol), model: s.model, system, signal,
      messages: [createUserMessage({ content: [{ type: 'text', text: user }], source: { kind: 'user' } })],
    }) as AsyncIterable<{ type: string; text?: string; usage?: { inputTokens?: number; cacheReadTokens?: number; outputTokens?: number }; reason?: { kind: string; failure?: { message: string } } }>
    for await (const c of stream) {
      if (c.type === 'text-delta') text += c.text ?? ''
      else if (c.type === 'usage' && typeof c.usage?.inputTokens === 'number') {
        const u = c.usage
        this.cfg.recordUsage?.({ sessionId: '', source, provider: s.provider, model: s.model, input: u.inputTokens ?? 0, cacheRead: u.cacheReadTokens ?? 0, output: u.outputTokens ?? 0 })
      }
      else if (c.type === 'finish' && (c.reason?.kind === 'error' || c.reason?.kind === 'aborted')) throw new Error(c.reason.failure?.message || c.reason.kind)
    }
    return text
  }

  /** 会话当前用的模型配置 id（没切过就是 undefined = 默认）；会话内的判别调用要跟着它 */
  private profileOfSession(sessionId?: string): string | undefined {
    return sessionId ? (this.sessions.get(sessionId) as { profileId?: string } | undefined)?.profileId : undefined
  }

  /** 这个会话是不是子代理（没有用户可交互：等输入 / 弹卡等人的路都要绕开） */
  isSubagent(sessionId: string): boolean { return this.subagents.has(sessionId) }

  /**
   * 规则没识别出来时，用一次一次性小调用判断「命令是不是停在等输入」。
   * 只回 true/false：失败、超时、看不懂一律 false —— 宁可多等到超时，也不误杀正在跑的命令。
   * 每个命令由调用方保证最多问一次。
   */
  async probeWaitingInput(tail: string, sessionId?: string): Promise<boolean> {
    const text = tail.trim().slice(-600)
    if (!text) return false
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), 5000)
    try {
      const r = await this.complete(
        '你是终端输出判别器。只输出一个 JSON 对象，不要解释。',   // i18n-ignore 模型提示词（判别器）
        '下面是一条命令最后一段输出。判断它是否停在这里等待用户输入（如 y/n、密码、选项、路径、按任意键）。只是普通日志、进度或已经跑完都算 false。\n只回答：{"waiting":true} 或 {"waiting":false}\n\n输出：\n' + '\n' + text,   // i18n-ignore 模型提示词（判别器）
        ac.signal,
        'probe-input',
        this.profileOfSession(sessionId),
      )
      return /"waiting"\s*:\s*true/i.test(r)
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * auto 模式：命令停在等输入时，问模型「这条提示该怎么答」。
   * 返回要写进终端的一行（如 'y'）；返回 undefined = 答不了，交给用户（保留现场）。
   *
   * 规则写死在提示词里，避免模型拿不准时乱答：
   * - 普通确认（y/n、[Y/n]、继续、覆盖同名文件、按任意键）→ 自己答
   * - 需要具体值（路径、版本、名称）→ 能从上面输出里读到的就答，读不到就 null
   * - 删除 / 卸载 / 格式化 / 清空 / 覆盖生产配置这类不可逆的 → 一律 null（交给用户决定）
   * - 密码、令牌、验证码 → null
   */
  async decideInput(prompt: string, context?: string, sessionId?: string): Promise<string | undefined> {
    const p = (prompt || '').trim().slice(-400)
    if (!p) return undefined
    const ctx = (context || '').trim().slice(-1200)
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), 5000)
    try {
      const r = await this.complete(
        '你是终端的操作助手。只输出一个 JSON 对象，不要解释。',   // i18n-ignore 模型提示词（答案决策）
        '一条命令停在等待输入，请判断该怎么回答。规则：1) 普通确认（y/n、[Y/n]、continue、overwrite、press any key）→ 直接给答案，如 "y"。2) 需要具体值（路径、版本号、名称）→ 只从下面给出的输出里能读到的才答，读不到就 null。3) 删除 / 卸载 / 格式化 / 清空 / 覆盖生产配置等不可逆操作 → 必须 null（交给用户决定）。4) 密码、令牌、验证码 → null。只回答两种之一：{"answer":"y"} 或 {"answer":null}\n\n命令最近的输出：\n' + ctx + '\n\n等待输入的提示行：\n' + p,   // i18n-ignore 模型提示词（答案决策）
        ac.signal,
        'decide-input',
        this.profileOfSession(sessionId),
      )
      const m = /"answer"\s*:\s*"((?:[^"\\]|\\.)*)"/i.exec(r)
      if (!m) return undefined
      const ans = m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim()
      // 多半行以内、不含换行才接受（防止模型回一大段说明）
      if (!ans || ans.length > 200 || /[\r\n]/.test(ans)) return undefined
      return ans
    } catch {
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }

  // ── 图片识别子请求（read_image 工具用）──────────────────
  // 与 complete() 同一套 hand-built 调用，但用**会话当前的路由与模型**（会话里切过模型也算），
  // 并且消息里带图片块。图片先进附件库，适配器发请求时按引用读字节（与用户消息里的图片块同一套）。
  // 不进会话历史、不占一轮；用量照常计入统计（source=image-read，会话 id 记本会话）。
  private async chatWithImages(
    sessionId: string,
    question: string,
    images: { name: string; bytes: Uint8Array; mediaType: string }[],
  ): Promise<string> {
    const ctx = await this.boot()
    const live = this.sessions.get(sessionId)
    if (!live) throw new Error(tr('会话还没启动，先发一条消息再试'))
    const route = (live as any).route as { provider: string; model: string } | undefined
    if (!route) throw new Error(tr('会话还没有可用的模型路由，先发一条消息再试'))
    if (!this.cfg.resolveSettings(live.profileId).multimodal) {
      throw new Error(tr('当前模型不支持图片，无法识别：可在模型设置里开启「支持图片」或切换到多模态模型'))
    }
    const refs: unknown[] = await (ctx as any).attachments.saveImages(
      images.map((i) => ({ data: i.bytes, mediaType: i.mediaType, name: i.name })),
    )
    const msg = createUserMessage({
      content: [{ type: 'text', text: question }, ...refs.map((attachment) => ({ type: 'image', attachment }))] as any,
      source: { kind: 'user' },
    })
    let text = ''
    const stream = (ctx as any).llm.stream({
      provider: route.provider, model: route.model, messages: [msg],
    }) as AsyncIterable<{
      type: string; text?: string
      usage?: { inputTokens?: number; cacheReadTokens?: number; outputTokens?: number }
      reason?: { kind: string; failure?: { message: string } }
    }>
    for await (const c of stream) {
      if (c.type === 'text-delta') text += c.text ?? ''
      else if (c.type === 'usage' && typeof c.usage?.inputTokens === 'number') {
        const u = c.usage
        this.cfg.recordUsage?.({
          sessionId, source: 'image-read', provider: live.provider, model: live.model,
          input: u.inputTokens ?? 0, cacheRead: u.cacheReadTokens ?? 0, output: u.outputTokens ?? 0,
        })
      } else if (c.type === 'finish' && (c.reason?.kind === 'error' || c.reason?.kind === 'aborted')) {
        throw new Error(c.reason.failure?.message || c.reason.kind)
      }
    }
    return text
  }

  // ── 历史搜索 ────────────────────────────────────────
  // dsh 日志是私有分帧的 zstd，标准解压读不了，只能经它自己的持久化插件读。
  // 每个日志按 revision（文件 stat 派生）缓存抽好的文本，没变的不重复解压。
  // ponytail: 首次搜索要把所有会话日志各解一遍（大日志几 MB），之后走缓存；会话多到慢了再上倒排索引。
  private searchCache = new Map<string, { rev: string; texts: string[] }>()

  async searchSessions(query: string): Promise<{ sessionId: string; snippet: string }[]> {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const store = (await this.boot() as any).sessionPersistence
    const metas = this.cfg.sessionStore?.list() ?? []
    // 一个我方会话可能对应多个 dsh 日志（上下文重置过：sess_x、sess_x_<rand>…），旧日志也一起搜
    const ourIdOf = (dshId: string) => metas.find((m) => m.id === dshId || m.dshId === dshId || dshId.startsWith(`${m.id}_`))?.id
    const hits = new Map<string, string>()
    for (const h of await store.list()) {
      const dshId = String(h?.header?.id ?? h?.id ?? '')
      const sid = ourIdOf(dshId)
      if (!sid || hits.has(sid)) continue
      try {
        for (const t of await this.textsOf(store, dshId, String(h?.revision ?? ''))) {
          const i = t.toLowerCase().indexOf(q)
          if (i >= 0) { hits.set(sid, snippetAround(t, i, q.length)); break }
        }
      } catch (e) { this.cfg.log?.('warn', 'search: read log failed', { dshId, err: String(e).slice(0, 200) }) }
    }
    return [...hits].map(([sessionId, snippet]) => ({ sessionId, snippet }))
  }

  // 0.2 的持久化服务：list() 带 revision；读日志经只读句柄 open(id,'read').read()（旧版的 loadStored 已移除）
  private async textsOf(store: any, dshId: string, rev: string): Promise<string[]> {
    const hit = this.searchCache.get(dshId)
    if (hit && rev && hit.rev === rev) return hit.texts
    const reader = await store.open(dshId, 'read')
    let events: DshEvent[]
    try { events = ((await reader.read())?.events ?? []) as DshEvent[] } finally { await reader.close() }
    const texts = searchableTexts(events)
    this.searchCache.set(dshId, { rev, texts })
    return texts
  }

  private async eventsOf(store: any, dshId: string): Promise<DshEvent[]> {
    const reader = await store.open(dshId, 'read')
    try { return ((await reader.read())?.events ?? []) as DshEvent[] } finally { await reader.close() }
  }

  // 跨会话检索的全部文本（用户提问 / AI 回复 / 执行过的命令，带条目 id）。同 searchSessions：按日志 revision 缓存，
  // 上下文重置过的会话旧日志也算（条目 id 在当前对话里找不到时界面只打开会话）
  private docsCache = new Map<string, { rev: string; docs: ChatSearchDoc[] }>()
  async searchDocsAll(): Promise<ChatSearchDoc[]> {
    const store = (await this.boot() as any).sessionPersistence
    const metas = this.cfg.sessionStore?.list() ?? []
    const ourIdOf = (dshId: string) => metas.find((m) => m.id === dshId || m.dshId === dshId || dshId.startsWith(`${m.id}_`))?.id
    const out: ChatSearchDoc[] = []
    for (const h of await store.list()) {
      const dshId = String(h?.header?.id ?? h?.id ?? '')
      const sid = ourIdOf(dshId)
      if (!sid) continue
      const rev = String(h?.revision ?? '')
      try {
        let hit = this.docsCache.get(dshId)
        if (!hit || !rev || hit.rev !== rev) { hit = { rev, docs: searchDocs(sid, await this.eventsOf(store, dshId)) }; this.docsCache.set(dshId, hit) }
        out.push(...hit.docs)
      } catch (e) { this.cfg.log?.('warn', 'search docs: read log failed', { dshId, err: String(e).slice(0, 200) }) }
    }
    return out
  }

  /** 会话摘要（@ 引用历史会话）：在内存的取快照，否则读当前 dsh 日志 */
  async sessionDigest(sessionId: string): Promise<string> {
    const meta = this.cfg.sessionStore?.list().find((m) => m.id === sessionId)
    if (!meta) throw new Error('session_not_found')
    const session = (this.sessions.get(sessionId)?.handle.agent as any)?.session
    if (typeof session?.snapshotEvents === 'function') return sessionDigest(session.snapshotEvents())
    const store = (await this.boot() as any).sessionPersistence
    try { return sessionDigest(await this.eventsOf(store, meta.dshId ?? sessionId)) } catch { return '' }
  }

  // ── 生命周期 ────────────────────────────────────────
  listSessions(): SessionInfo[] { return [...this.sessions.values()].map((l) => ({ ...l.info })) }
  // 正在跑的 dsh 轮次（turn_<n>）：渲染页重载后据此恢复忙状态 / 停止按钮。没在跑返回 undefined
  activeTurn(sessionId: string): string | undefined {
    const l = this.sessions.get(sessionId)
    return l?.turning && l.turn !== undefined ? `turn_${String(l.turn)}` : undefined
  }
  getWorkDir(sessionId: string): string | undefined {
    return this.cfg.sessionStore?.list().find((m) => m.id === sessionId)?.workDir
  }

  // 重连历史会话：resume 同一 sessionId，jsonl 持久化把历史投影回来。
  // 并发去重同 CodeWhale 版（StrictMode 双跑 / 快速重复点击）。
  async reconnectSession(meta: SessionMeta): Promise<SessionInfo> {
    const live = this.sessions.get(meta.id)
    if (live) {
      live.lastUsed = Date.now()
      if (this.replayPending.delete(meta.id)) this.replayHistory(meta.id, live, false)
      return { ...live.info }
    }
    const inFlight = this.starting.get(meta.id)
    if (inFlight) return inFlight
    const p = this.spawn(meta.id, meta, true).finally(() => this.starting.delete(meta.id))
    this.starting.set(meta.id, p)
    return p
  }

  async deleteSession(sessionId: string): Promise<void> {
    const meta = this.cfg.sessionStore?.list().find((m) => m.id === sessionId)
    await this.closeSession(sessionId)
    this.preview.delete(sessionId)
    this.toolGrants.clear(sessionId)
    this.retryBudget.clear(sessionId)
    this.cfg.sessionStore?.remove(sessionId)
    // 连同磁盘上的 dsh 日志一起删（含上下文重置前的旧日志 <id>_xxx），否则删掉的会话日志永远留着占空间。
    // 删日志失败不影响删会话（记录已删、界面已看不到）
    try { await this.removeSessionLogs(sessionId, meta?.dshId) }
    catch (e) { this.cfg.log?.('warn', 'remove session logs failed', { sessionId, err: String(e).slice(0, 200) }) }
  }

  private async removeSessionLogs(sessionId: string, dshId?: string): Promise<void> {
    const store = (await this.boot() as any).sessionPersistence
    const root = resolve(this.cfg.baseDir, 'dsh-sessions')
    const ids = new Set([sessionId, ...(dshId ? [dshId] : [])])
    for (const h of await store.list()) { const d = String(h?.header?.id ?? h?.id ?? ''); if (d.startsWith(`${sessionId}_`)) ids.add(d) }
    for (const id of ids) {
      // 0.2 起 findLog 返回 { sourcePath, currentPath }（按格式版本分代的日志文件，同在会话目录下）
      const found = await store.findLog(id)
      const log: string | undefined = typeof found === 'string' ? found : found?.sourcePath
      if (!log) continue
      const dir = dirname(resolve(log))
      if (!dir.startsWith(root + sep)) continue   // 只删 dsh-sessions 下的会话目录，路径不对就不碰
      await rm(dir, { recursive: true, force: true })
    }
    for (const id of ids) await this.times.remove(id)   // 首次返回时间侧车
  }

  renameSession(sessionId: string, title: string): void {
    const live = this.sessions.get(sessionId)
    if (live) live.info.title = title
    const m = this.cfg.sessionStore?.list().find((x) => x.id === sessionId)
    if (m) this.cfg.sessionStore?.upsert({ ...m, title })
  }

  /**
   * 归档 / 取消归档会话：只改会话记录上的标记（项目面板收进 / 移出「已归档会话」分组）。
   * 不删对话日志、不动项目进展与项目记忆；取消归档即可原样回到列表。
   */
  setSessionArchived(sessionId: string, archived: boolean): void {
    const m = this.cfg.sessionStore?.list().find((x) => x.id === sessionId)
    if (!m) throw new Error('session_not_found')
    const next: SessionMeta = { ...m }
    if (archived) next.archived = true; else delete next.archived
    this.cfg.sessionStore?.upsert(next)
  }

  /**
   * 换工作目录。**这是 dsh 相对 CodeWhale 最大的体验差别**：什么都不用重启。
   *
   * CodeWhale 那边工作目录是 thread 的 workspace，创建时定死改不了，换目录 =
   * 作废 thread（丢整段对话历史）+ 杀进程重启。
   *
   * 这里根本没人关心 agent 的 cwd：我方终端的 cwd 是 createLocalTerminal 时从
   * SessionStore 现读的，dsh 自己的 fs/shell 工具我们压根没 mount。所以换目录
   * 就是改一条记录，对话历史、正在跑的 turn、已开的终端全不受影响。
   */
  async setWorkDir(sessionId: string, workDir: string): Promise<void> {
    const m = this.cfg.sessionStore?.list().find((x) => x.id === sessionId)
    if (!m) throw new Error('session_not_found')
    this.cfg.sessionStore?.upsert({ ...m, workDir })
  }

  /**
   * 会话改归属（项目）：只改 projectId，**不动 workDir**——会话的工作目录是它自己的，
   * 项目只是把它归到一起共享记忆。projectId 传 null = 移出项目（变「未归类」）。
   */
  setSessionProject(sessionId: string, projectId: string | null): void {
    const m = this.cfg.sessionStore?.list().find((x) => x.id === sessionId)
    if (!m) throw new Error('session_not_found')
    const next: SessionMeta = { ...m }
    if (projectId) next.projectId = projectId; else delete next.projectId
    // 换组后原项目里的手动排序不再适用，按最近活跃时间落到新组前面
    delete next.sortOrder
    this.cfg.sessionStore?.upsert(next)
  }

  /** 上下文重置：换一个新的 dsh 会话（旧日志留在磁盘上不再引用），可选把交接总结当首条消息发出。 */
  /**
   * 手动压缩上下文（界面点聊天头部的用量百分比）：把较早的历史压成摘要、保留最近原文。
   * 与自动压缩走同一条引擎路径（dsh CompactionEngine.compactNow），只是不必等到阈值。
   * 返回 false = 没有可压缩的历史；会话正在跑回合 / 摘要失败时抛错（dsh 的 ManualCompactionError）。
   */
  async compactNow(sessionId: string): Promise<boolean> {
    const ctx = await this.boot()
    if (!this.sessions.has(sessionId)) throw new Error(tr('会话还没启动，先发一条消息再试'))
    const engine = (ctx as any).compaction
    if (!engine?.compactNow) throw new Error(tr('当前模型配置不支持手动压缩'))
    // 正在跑回合时先等它结束：① dsh 的 compactNow 走 idle admission，回合中调用只会被判 busy；
    // ② 不打断正在进行的工具调用。等结束后再压 —— 最近这一轮的原文属于 recent tail，会逐字保留，
    //    被压掉的是更早的历史（工具输出等），与自动压缩的保留策略一致。
    await this.waitIdle(sessionId)
    const live = this.sessions.get(sessionId)
    if (!live) return false
    // 自动压缩正在进行：引擎这时会判 busy / surface changed（用户看到的就是「有时候报错」）。
    // 等它结束再压，最多等 30 秒，仍没结束就给明确提示。
    if (live.compacting) {
      const deadline = Date.now() + 30_000
      while (live.compacting && Date.now() < deadline) await new Promise((r) => setTimeout(r, 300))
      if (live.compacting) throw new Error(tr('自动压缩正在进行，等它结束再点一次'))
    }
    // 历史本来就很短（刚压缩过 / 才几轮）：引擎会在「摘要不比原文短」时抛英文错误，
    // 这里提前拦下并说清楚原因，免得用户对着看不懂的报错反复点。
    if (live.ctxTokens > 0 && live.ctxTokens < 8_000)
      throw new Error(tr('上下文还很短（约 {n}K tokens），不用压缩', { n: Math.max(1, Math.round(live.ctxTokens / 1000)) }))
    live.manualCompacting = true
    try {
      const out = await engine.compactNow(live.handle.agent as any, new AbortController().signal)
      return !!out
    } catch (e) {
      // 失败原因原样抛给界面（界面负责翻译），同时留一条 warn 日志便于排查
      this.cfg.log?.('warn', 'manual compaction failed', { sessionId, error: String(e).slice(0, 300) })
      throw e
    } finally {
      live.manualCompacting = false
    }
  }

  /** 等这个会话的回合结束（没有会话 / 已空闲立即返回）。轮询 500ms，代价可忽略；超时给明确错误，别让界面一直转 */
  private waitIdle(sessionId: string, timeoutMs = 10 * 60_000): Promise<void> {
    return new Promise((resolve, reject) => {
      const started = Date.now()
      const check = () => {
        const l = this.sessions.get(sessionId)
        if (!l || !l.turning) return resolve()
        if (Date.now() - started > timeoutMs) return reject(new Error(tr('等待本轮结束超时（{n} 分钟），等它跑完再点一次压缩', { n: Math.round(timeoutMs / 60_000) })))
        setTimeout(check, 500)
      }
      check()
    })
  }

  async resetContext(sessionId: string, seed?: string): Promise<void> {
    const old = this.cfg.sessionStore?.list().find((x) => x.id === sessionId)
    if (!old) throw new Error('session_not_found')
    const m = { ...old, dshId: `${sessionId}_${randomUUID().slice(0, 8)}` }
    await this.closeSession(sessionId)
    await this.spawn(sessionId, m)          // 不 resume = 新的空会话
    this.cfg.sessionStore?.upsert(m)
    if (seed?.trim()) await this.sendTurn(sessionId, seed)
  }

  /** 会话标题去重：同名时追加序号，免得列表里两行一模一样分不清（分叉 / 接续专用） */
  private uniqueTitle(base: string): string {
    const taken = new Set((this.cfg.sessionStore?.list() ?? []).map((s) => s.title))
    if (!taken.has(base)) return base
    for (let i = 2; i < 1000; i++) {
      const t = `${base} ${i}`
      if (!taken.has(t)) return t
    }
    return `${base} ${Date.now()}`
  }

  /**
   * 分叉标题：剥掉历史累加的后缀后，按「原标题 · 2 / · 3」编号（同一父会话的第几个分支）。
   * 以前是无限追加「（分叉）」，而且计数接在后缀后面（`X（分叉）5`），下次分叉认不出又加一遍。
   */
  private forkTitleOf(title: string): string {
    const base = forkTitle(title)
    const taken = new Set((this.cfg.sessionStore?.list() ?? []).map((s) => s.title))
    for (let i = 2; i < 1000; i++) {
      const t = `${base} · ${i}`
      if (!taken.has(t)) return t
    }
    return `${base} · ${Date.now()}`
  }

  /**
   * 接续标题：先剥掉历史累加的后缀（（分叉）/（接续）/ · N），再补一个「（接续）」。
   * 以前直接把「原标题（接续）」接上去，多接续几次就滚成「X（分叉）5（分叉）（接续）」。
   */
  private continueTitleOf(title: string): string {
    return this.uniqueTitle(`${forkTitle(title)}${tr('（接续）')}`)
  }

  /** 一次性模型调用生成简短标题；失败 / 返回空回退到兜底标题（15 秒超时） */
  private async generateTitle(source: string, fallback: string, profileId?: string): Promise<string> {
    const text = source.trim().slice(0, 4000)
    if (!text) return fallback
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), 15_000)
    try {
      const raw = await this.complete(SESSION_TITLE_SYSTEM_PROMPT, text, ac.signal, 'session-title', profileId)
      return cleanSessionTitle(raw, fallback)
    } catch (e) {
      this.cfg.log?.('warn', 'session title generation failed, fallback', { err: String(e).slice(0, 200) })
      return fallback
    } finally {
      clearTimeout(timer)
    }
  }

  /** 后台生成标题（不阻塞建会话 / 分叉 / 接续）：拿到后只在标题仍为 baseTitle 时落盘并通知界面 */
  private scheduleTitle(sessionId: string, source: string, baseTitle: string, profileId?: string, dedupe = false): void {
    void this.generateTitle(source, baseTitle, profileId).then((raw) => {
      const title = dedupe ? this.uniqueTitle(raw) : raw
      if (title === baseTitle) return
      const cur = this.cfg.sessionStore?.list().find((m) => m.id === sessionId)
      if (!cur || cur.title !== baseTitle) return
      this.renameSession(sessionId, title)
      this.emit({ type: 'agent:sessionTitle', sessionId, title })
    })
  }

  /** 新会话首条消息：只在标题仍是默认「新会话」时根据需求生成标题（用户已改名 / 删除就不动） */
  async autoTitle(sessionId: string, text: string): Promise<string | undefined> {
    const src = text.trim()
    const meta = this.cfg.sessionStore?.list().find((m) => m.id === sessionId)
    if (!meta || meta.title !== '新会话' || !src) return undefined   // i18n-ignore 默认标题判断
    const title = await this.generateTitle(
      `用户需求：\n${src}`,   // i18n-ignore 发给模型的提示词（标题生成）
      fallbackSessionTitle(src),
      this.profileOfSession(sessionId) ?? meta.modelProfileId,
    )
    const cur = this.cfg.sessionStore?.list().find((m) => m.id === sessionId)
    if (!cur || cur.title !== '新会话') return undefined   // i18n-ignore 默认标题判断
    this.renameSession(sessionId, title)
    return title
  }

  /**
   * 分叉前给旧会话做一份「交接摘要」：用当前会话的模型生成结构化摘要，供新会话接着干活。
   *
   * 输入 = 已有压缩摘要 + 切点之后的**全部**尾部。尾部本来就是「上次压缩之后没被压过的对话」，
   * 天然不超过上下文窗口，所以**不设人为字数上限**；只有窗口未知时才给个保守预算。
   * 输出限 4000 字，结构固定（目标进展 / 关键事实 / 已完成改动 / 未决与下一步 / 用户约束），
   * 并明确要求保留路径、端口、job id、命令与错误原文，避免摘要变成「相关配置已调整」这种废话。
   */
  private async summarizeForFork(o: { events: readonly DshEvent[]; lastSummary?: string; signal: AbortSignal; profileId?: string }): Promise<string | undefined> {
    const window = this.cfg.contextLimitTokens?.() ?? 0
    // 字符预算按窗口算（CJK 大致 1 字≈1 token，留 4 成给系统提示与输出）；窗口未知时按 6 万兜底
    const budget = window > 0 ? Math.max(20_000, Math.round(window * 0.6)) : 60_000
    const tail = recentContext(o.events as DshEvent[], budget)
    const prev = (o.lastSummary ?? '').trim()
    if (!tail && !prev) return undefined
    const truncated = tail.length >= budget
    const sys = '你是对话摘要器。把下面这段运维排障对话压成一份"能直接接着干活"的交接摘要，结构固定：'  // i18n-ignore 发给模型的提示词（分叉摘要）
      + '①目标与当前进展 ②关键事实（主机 / 路径 / 端口 / 版本 / job id / 命令原文 / 错误原文，必须保留具体值，禁止"相关配置文件""已经修好"这类模糊说法）'  // i18n-ignore 发给模型的提示词（分叉摘要）
      + '③已完成的改动（改了哪个文件、提交号、配置项）④未决问题与下一步 ⑤用户明确表达的偏好、约束与禁止项。'  // i18n-ignore 发给模型的提示词（分叉摘要）
      + '只输出摘要本身，不要客套话，不要重复原话。'   // i18n-ignore 发给模型的提示词（分叉摘要）
    const user = [
      prev ? `【更早内容的压缩摘要（已有，可直接引用）】\n${prev}` : '',  // i18n-ignore 发给模型的提示词（分叉摘要）
      tail ? `【之后继续的对话】\n${tail}` : '',  // i18n-ignore 发给模型的提示词（分叉摘要）
      truncated ? '注意：更早的部分已按长度省略，摘要里不要臆测缺失内容。' : '',  // i18n-ignore 发给模型的提示词（分叉摘要）
    ].filter(Boolean).join('\n\n')   // i18n-ignore 发给模型的上下文（分叉摘要）
    const raw = await this.complete(sys, user, o.signal, 'fork-summary', o.profileId)
    const text = raw.trim()
    if (!text) return undefined
    return text.length > 4000 ? `${text.slice(0, 4000)}…` : text
  }

  /**
   * 接续：把源会话的上下文带进一个**新会话**，源会话原样留在列表里（不换 thread、不清历史）。
   *
   * 0.1.6 修（B3）：以前是把源会话的整段事件前缀原样拷过去（buildForkSeed）——压缩过的会话
   * 带的是「摘要 + 压缩后保留的原文」（保留量能到上下文窗口 60%，最多 600K），没压缩过的直接
   * 搬整段历史，新会话一开局就几十万 token。现在和「分叉」同一套：**模型写的详细摘要 + 最近几轮原文**，
   * 由主进程在第一条发言时作为上下文块发一次；结构化历史（工具调用 / 附件引用）不带。
   * 工作目录 / 模型配置 / 思考深度照搬；标题先用「原标题（接续）」兜底，再后台按最新摘要生成（不阻塞建会话）。
   */
  async continueSession(srcId: string, opts?: { title?: string }): Promise<{ session: SessionInfo; digest: string }> {
    const src = this.cfg.sessionStore?.list().find((x) => x.id === srcId)
    if (!src) throw new Error('session_not_found')
    // 源会话可能没在内存里（点开过又闲置被驱逐）：先按存档恢复出事件日志
    if (!this.sessions.has(srcId)) await this.reconnectSession(src)
    const live = this.sessions.get(srcId)
    if (!live) throw new Error('session_not_found')
    if (live.turning) throw new Error(tr('turn_in_progress: 本轮还在进行，等它结束（或先停止）再开新会话'))
    const session = (live.handle.agent as any)?.session
    const events: DshEvent[] = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : []
    // 与分叉同一套：让**当前会话的模型**写一份详细摘要（拿不到就退回本地拼接），
    // 再取最近几轮做只读展示；原文随第一条消息作为上下文带给模型。
    // 不再拷真事件：长会话里压缩检查点 / 图片引用会让 dsh 拒收种子，退回的截断文字又难读又喂不准。
    const ac = new AbortController()
    // 慢模型总结长会话可能要几分钟：给足 5 分钟，超时才退回本地拼接（接续不会失败）
    const timer = setTimeout(() => ac.abort(), 300_000)
    let digest = ''
    try {
      digest = (await this.summarizeForFork({ events, lastSummary: live.lastSummary, signal: ac.signal, profileId: this.profileOfSession(srcId) })) ?? ''
    } catch (e) {
      this.cfg.log?.('warn', 'continue summary failed, fallback to local digest', { sessionId: srcId, err: String(e).slice(0, 300) })
    } finally {
      clearTimeout(timer)
    }
    if (!digest.trim()) digest = continuationDigest(events, live.lastSummary)
    const preview = forkPreview(events, { turns: 3 })
    const id = `sess_${randomUUID().slice(0, 8)}`
    const createdAt = new Date().toISOString()
    const fallbackTitle = this.continueTitleOf(opts?.title ?? src.title)
    const meta: SessionMeta = {
      id, title: fallbackTitle, threadId: id, createdAt, lastActiveAt: createdAt,
      workDir: src.workDir,
      ...(src.modelProfileId ? { modelProfileId: src.modelProfileId } : {}),
      ...(src.thinking ? { thinking: src.thinking } : {}),
      ...(src.agentId ? { agentId: src.agentId } : {}),
      ...(src.projectId ? { projectId: src.projectId } : {}),
      // 摘要 + 最近几轮原文都记在 meta 上：主进程在第一条发言时拼成上下文块发一次（不再拷事件当种子）
      ...(digest.trim() ? { contextDigest: digest, digestSent: false, digestFrom: 'continue' as const } : {}),
      ...(preview.length ? { forkPreview: preview } : {}),
    }
    const info = await this.spawn(id, meta, false)
    // 执行模式 / 授权策略跟着源会话走（meta 里没有这个字段，存在 AuthRegistry 里）
    this.setExecMode(id, this.execModeOf(srcId))
    this.cfg.sessionStore?.upsert({ ...meta, title: info.title })
    if (digest.trim()) this.scheduleTitle(id, `对话总结：\n${digest}`, info.title, this.profileOfSession(srcId), true)   // i18n-ignore 发给模型的提示词（标题生成）
    return { session: info, digest: '' }
  }

  /**
   * 从某条用户消息之前分叉（切点见 fork.ts）。回合进行中不行。
   *  - mode='fork'：新会话先用「原标题 · N」兜底，后台按最新摘要生成标题；工作目录 / 模型配置照搬（授权不继承，同新建会话），原会话不动；
   *    返回新会话与这条消息的原话（界面据此发改后的内容 / 填进输入框）。
   *  - mode='regenerate'：原地重跑——本会话换成分叉出的 dsh 会话（同上下文重置，旧日志留在磁盘、可搜到），
   *    回放切点之前的历史，再把这条消息原样（含附件）重发。
   */
  async forkSession(sessionId: string, messageId: string, mode: 'fork' | 'regenerate', opts?: { includeTurn?: boolean }): Promise<{ session: SessionInfo; text: string; digest?: string }> {
    const src = this.cfg.sessionStore?.list().find((m) => m.id === sessionId)
    if (!src) throw new Error('session_not_found')
    if (!this.sessions.has(sessionId)) await this.reconnectSession(src)
    const live = this.sessions.get(sessionId)
    if (!live) throw new Error('session_not_found')
    // 重新生成时界面已先清空：没动成也要能把历史补回来（界面失败后 reconnect 会重放）
    const bail = (msg: string) => { if (mode === 'regenerate') this.replayPending.add(sessionId); return new Error(msg) }
    if (live.turning) throw bail(tr('turn_in_progress: 本轮还在进行，等它结束（或先停止）再操作'))
    if (mode === 'regenerate' && live.steps > SESSION_STEP_LIMIT) throw bail(stepLimitError().message)
    const session = (live.handle.agent as any)?.session
    const events: DshEvent[] = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : []
    let p: ReturnType<typeof forkPoint>
    try { p = forkPoint(events, messageId, opts) } catch (e) { throw bail(e instanceof Error ? e.message : String(e)) }
    // 只有「重新生成」还用事件种子（原地重跑最后一轮，历史必须逐字一致）；
    // 「从这里分叉」改成带 digest（摘要 + 最近几轮），不再把整段历史搬进新会话。
    const fork: ForkSeed | undefined = mode === 'regenerate' && p.boundary !== undefined
      ? { seed: buildForkSeed(events as any, p.boundary as any), inherited: p.boundary + 1, parent: live.dshId }
      : undefined
    // 重新生成是「原地逐字重放」，没有 digest 兜底可言：种子不自洽就直接给中文原因（别把 dsh 的英文校验抛给用户）
    if (fork && !seedHasEarlierRefs(fork.seed)) {
      this.cfg.log?.('warn', 'regenerate seed rejected by local check', { sessionId, events: fork.seed.length })
      throw bail(tr('这段历史里有过压缩替换，没法原地重新生成；用「从这里分叉」或直接在输入框里重发这条消息'))
    }
    const now = new Date().toISOString()
    if (mode === 'fork') {
      const id = `sess_${randomUUID().slice(0, 8)}`
      const { dshId: _d, ...rest } = src
      const idx = p.boundary === undefined ? -1 : events.findIndex((e) => e.seq === p.boundary)
      const upTo = events.slice(0, idx + 1)
      // 带过去的是「一份详细摘要 + 最近几轮原文」，不再整段复制：
      // 几十轮的长会话整段搬过去，新会话一开局就背着几十万 token，之后每句话都按它计费，
      // 而且建会话那一下要回放全部事件（用户实测要等十几秒）。
      // 摘要用**当前会话的模型**生成，输入 = 已有压缩摘要 + 压缩点之后的全部尾部
      // （尾部天然不超过上下文窗口，所以不设人为字数上限）；超时 / 模型不可用退回本地拼接，分叉永不失败。
      const ac = new AbortController()
      // 慢模型总结长会话可能要几分钟：给足 5 分钟，超时才退回本地拼接（不会卡死分叉）
      const timer = setTimeout(() => ac.abort(), 300_000)
      let digest = ''
      try {
        digest = (await this.summarizeForFork({ events: upTo, lastSummary: live.lastSummary, signal: ac.signal, profileId: this.profileOfSession(sessionId) })) ?? ''
      } catch (e) {
        this.cfg.log?.('warn', 'fork summary failed, fallback to local digest', { sessionId, err: String(e).slice(0, 300) })
      } finally {
        clearTimeout(timer)
      }
      if (!digest.trim()) digest = continuationDigest(upTo, live.lastSummary)
      // 最近几轮只做**界面展示**：不拷真实事件。
      // 拷事件这条路很脆——长会话里有压缩检查点（surfaceOp: replace）和图片引用（image/offload），
      // 切片后引用越界，dsh 直接拒收种子，新会话就成空白（用户实测「还是没有最近的对话」）。
      // 现在模型看到的是 contextDigest（详细摘要），界面看到的是 forkPreview 这几条只读气泡。
      const preview = idx < 0 ? [] : forkPreview(upTo, { turns: 3 })
      const fallbackTitle = this.forkTitleOf(src.title)
      const meta: SessionMeta = {
        ...rest, id, threadId: id, title: fallbackTitle, createdAt: now, lastActiveAt: now,
        // 摘要记在 meta 上：由主进程在**第一次发言时**拼进消息（放种子里不可靠：重放时 <context> 块会丢）
        ...(digest.trim() ? { contextDigest: digest, digestSent: false, digestFrom: 'fork' as const } : {}),
        ...(preview.length ? { forkPreview: preview } : {}),
      }
      const info = await this.spawn(id, meta, false)
      // 执行模式 / 授权策略跟着源会话走（meta 里没有这个字段，存在 AuthRegistry 里）
      this.setExecMode(id, this.execModeOf(sessionId))
      this.cfg.sessionStore?.upsert({ ...meta, title: info.title })
      if (digest.trim()) this.scheduleTitle(id, `对话总结：\n${digest}`, info.title, this.profileOfSession(sessionId), true)   // i18n-ignore 发给模型的提示词（标题生成）
      // digest 记在 meta 上，由 sendTurn 在第一次发言时挂进消息；这里返回空串，免得界面再拼一遍
      return { session: info, text: p.text, digest: '' }
    }
    const meta = { ...src, dshId: `${sessionId}_${randomUUID().slice(0, 8)}` }
    await this.times.copy(live.dshId, meta.dshId, p.turns, p.calls)
    await this.closeSession(sessionId)
    try { await this.spawn(sessionId, meta, false, fork) }
    catch (e) {
      // 新的没起来：回到原来的 dsh 会话，标记待重放（界面清空后 reconnect 补回历史）
      await this.reconnectSession(src).catch(() => {})
      throw bail(e instanceof Error ? e.message : String(e))
    }
    this.cfg.sessionStore?.upsert(meta)
    this.drive(sessionId, JSON.parse(JSON.stringify(p.content)))
    return { session: { ...this.sessions.get(sessionId)!.info }, text: p.text }
  }

  async closeSession(sessionId: string): Promise<void> {
    const live = this.sessions.get(sessionId)
    if (!live) return
    this.sessions.delete(sessionId)
    this.replayPending.delete(sessionId)
    this.planProgress.clear(sessionId)
    this.dropPendingAsks(sessionId)
    try { await live.handle.dispose() } catch (e) { this.cfg.log?.('warn', 'dispose failed', { sessionId, err: String(e) }) }
  }

  async stopAll(): Promise<void> {
    this.stopBgTimer()
    this.planProgress.dispose()
    for (const id of [...this.sessions.keys()]) await this.closeSession(id)
    for (const env of this.keyEnvs) delete process.env[env]
  }
}

// 命中处前后各取一段，压成一行
function snippetAround(text: string, at: number, len: number, pad = 40): string {
  const from = Math.max(0, at - pad), to = Math.min(text.length, at + len + pad)
  return `${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\s+/g, ' ').trim()}${to < text.length ? '…' : ''}`
}

// compaction/summary 的 summary 是 ContentBlock[]，只取文本块
function textBlocks(blocks: unknown): string {
  if (!Array.isArray(blocks)) return ''
  return blocks.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('\n').trim()
}

/**
 * 接续新会话时带过去的上下文：最近一次压缩摘要 + 最近几轮对话（只带文字）。
 * 不是整段事件前缀 —— 长会话那样会一开局就是几十万 token（见 continueSession 的说明）。
 */
function continuationDigest(events: readonly DshEvent[], summary?: string, max = 6000): string {
  const parts: string[] = []
  const s = (summary ?? '').trim()
  if (s) parts.push(`【上一会话的压缩摘要】\n${s.length > max ? `${s.slice(0, max)}…` : s}`)   // i18n-ignore 发给模型的上下文
  const recent = recentContext(events as DshEvent[], max)
  if (recent) parts.push(`【上一会话最近几轮对话】\n${recent}`)   // i18n-ignore 发给模型的上下文
  return parts.join('\n\n')
}
