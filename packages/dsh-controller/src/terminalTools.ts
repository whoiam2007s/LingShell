/* eslint-disable @typescript-eslint/no-explicit-any */
// 我方终端能力的 dsh 插件形态：工具注册 + 授权网关。
//
// 与旧 MCP 版（CodeWhale 时期的 mcp-bridge，已删除）的关键差别：**授权不再写在工具体内**。
// dsh 的 tools/pre-execute 是原生的 allow/deny/ask 三态网关，看得到工具名、入参和
// 发起调用的 agent，所以鉴权整体上移到网关，工具体只管干活。少一层协议、少一半代码。
import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, realpathSync } from 'node:fs'
import { extname, join, sep } from 'node:path'
import { isSkillName } from './skillFile.js'
import type { AuthLevel, HostEnv, FleetHost, FleetRow, MemoryScope, AiReviewResult } from '@lingshell/shared'
import { resolveFleetTargets, summarizeFleet, clampInt, FLEET_MAX_HOSTS, FLEET_DEFAULT_TIMEOUT_SEC, FLEET_MAX_TIMEOUT_SEC, FLEET_DECISION, MEMORY_CATEGORIES, normalizeQuickProposal, runbookFromProposal, tr, tk, describeSettings, readSetting, specOf, validateSetting, APP_SETTING_SPECS, AI_CONFIG_KINDS, AI_CONFIG_KIND_LABEL, AI_CONFIG_KIND_HINT, isAiConfigKind, checkSkillInput, checkDbConnInput, checkModelProfileInput, checkMcpServerInput, summarizeEntity, maskedNote, type AiConfigKind, type SkillDraft, type ModelProfileDraft, type McpDraft } from '@lingshell/shared'
import type { DbConn } from '@lingshell/shared'
import { checkSubagentTask, parseToolList } from './subagent.js'
import type { PlanAction } from './planProgress.js'
import { unifiedDiff } from './diff.js'
import { withRedaction, type SecretsFn } from './redaction.js'
import { wireOf, type SecretVault } from './secretVault.js'

/** 后台子代理的状态快照（check_background 返回给模型） */
export interface AgentJobView {
  jobId: string
  kind: 'agent'
  title: string
  status: 'running' | 'done' | 'blocked' | 'failed'
  runningSec: number
  permission: 'read' | 'write'
  /** 最近在调什么工具 / 最近写的一行字（轮询时看它是不是还活着） */
  lastTool?: string
  lastLine?: string
  /** 已经记了多少步（最多 50） */
  steps: number
  summary?: string
  error?: string
}

// 只依赖形状不依赖实现，便于测试注入假对象
export interface TerminalLike {
  // shell / manualOnly：本地 PowerShell / cmd / 探测没通过的 WSL 是「仅手动」终端，往里发命令的工具直接拒绝
  list(): { id: string; title: string; type: string; status: string; locked: boolean; os?: string; shell?: string; manualOnly?: boolean }[]
  readSnapshot(terminalId: string, lines: number): string
  // opts.wire：实际发进 shell 的命令（密钥保险箱占位符已换成明文）；command 是占位符原文（回显 / 命令历史）
  // opts.silent：不回显命令 / 输出、不记命令历史（后台任务没有旁路通道时用，见 sideExec）
  execCapture(terminalId: string, command: string, signal?: AbortSignal, timeoutMs?: number, opts?: { wire?: string; silent?: boolean; handoff?: boolean; onStall?: (tail: string) => Promise<'waiting' | 'continue'>; answerFor?: (tail: string) => Promise<string | undefined> }): Promise<{ output: string; exitCode: number; truncated?: boolean; needsInput?: string; stalled?: boolean; handedOff?: boolean; autoAnswered?: string[] }>
  /** 往终端写一行（send_terminal_input 用）；noHistory = 不进命令输入行缓冲、不记历史 */
  write?(terminalId: string, data: string, opts?: { noHistory?: boolean }): void
}

export interface AuditRecord {
  sessionId: string
  terminalId: string   // 原始终端 id（主机标识由主进程按需解析）
  command?: string
  decision: string; exitCode?: number; truncated?: boolean
  filePath?: string; backupPath?: string   // write_file：改了哪个文件、原文件备份在哪（执行记录据此「还原」）
  mcpServer?: string; mcpTool?: string     // MCP 工具调用（terminalId 为空）
  created?: boolean; afterHash?: string    // write_file：本次是新建 / 写入内容摘要（按回合撤销用）
  rule?: string                            // 按命令规则放行 / 询问的：规则描述
  dshId?: string; turnId?: string          // 所属 dsh 会话与轮次（DshController 统一补，工具体不用管）
  rollback?: string; rollbackNote?: string // exec_in_terminal：AI 给的回滚命令与说明（执行记录据此「一键回滚」）
  callId?: string                          // 工具调用 id：对话里的工具卡片据此找到这条记录
  hostKey?: string; terminalTitle?: string // 不经终端的（run_on_hosts）：直接给主机 id 与名字
  review?: AiReviewResult                  // AI 复核结果（授权 / 执行记录里显示）
}

/** AI 提议记忆卡的请求（工具已把 terminal_id 解析成 hostKey）；主进程补全归属、校验后发卡片给 UI */
export interface MemoryProposalReq {
  cardId?: string; scope?: MemoryScope; target?: string
  title: string; content: string; category?: string
}

// deny=拒绝并附原因；command=改过的命令；fail=授权前就已失败（如 write_file 预览出错），原样抛给模型；
// base=write_file 授权卡展示 diff 时的原文（null=文件不存在），写入前比对，变了就不写；
// rule=按命令规则放行 / 询问（执行记录里注明）
export interface UserOverride { deny?: string; command?: string; fail?: string; base?: string | null; rule?: string; review?: AiReviewResult }

/**
 * 四类实体的存取：主进程实现，AI 只能列 + 存（新建 / 修改），**删除不在工具里**。
 * 校验在 shared/ai/entityConfig.ts 完成，这里拿到的都是已校验过的值。
 */
export interface ConfigEntityIO {
  /** 某一类的现有条目（给模型看的摘要形状，不含密钥 / 明文）；Skill 库是异步读的 */
  list(kind: AiConfigKind): Record<string, unknown>[] | Promise<Record<string, unknown>[]>
  /** 密钥保险箱里的名称：数据库连接的密码只能引用它们（不提供 = 不校验） */
  secretNames?(): string[]
  saveSkill(input: SkillDraft): Promise<{ name: string; created: boolean }>
  saveDbConn(input: DbConn): { id: string; name: string; created: boolean }
  /** needsApiKey：新建的配置还没有 Key，要让用户去设置页填 */
  saveModelProfile(input: ModelProfileDraft): { id: string; name: string; created: boolean; needsApiKey: boolean }
  saveMcpServer(input: McpDraft): { id: string; name: string; created: boolean }
}

export interface TerminalToolDeps {
  terminals: TerminalLike
  // 把 terminalId 解析成授权粒度（'local' | hostId | 'host:port'）
  resolveHostKey(terminalId: string): string
  // 纯决策：不做 IO、不弹窗（AuthRegistry.decide 的形状）
  // rule：命中的命令规则（放行 / 询问 / 禁止），执行记录与授权卡上注明
  decide(sessionId: string, hostKey: string, needed: 'read' | 'write', command?: string): { kind: 'allow'; rule?: string } | { kind: 'deny'; reason: string; rule?: string } | { kind: 'prompt'; reason: string; risk: string; rule?: string }
  // 用户点了「允许」之后落记录（危险命令一次性放行时不调）
  grant(sessionId: string, hostKey: string, level: AuthLevel): void
  audit(rec: AuditRecord): void
  createLocalTerminal?(sessionId: string): Promise<{ terminalId: string; title: string }>
  createSshTerminal?(sessionId: string, hostId: string): Promise<{ terminalId: string; title: string }>
  uploadFile?(localPath: string, terminalId: string, targetDir: string): Promise<{ host: string; encrypted: boolean }>
  // 文件读写走终端所在主机（本地 fs / SSH 的 SFTP），不经交互终端。readFile 不存在返回 undefined
  readFile?(terminalId: string, path: string): Promise<string | undefined>
  // 覆盖前先备份原文件；返回实际写入的路径与备份路径（新建文件无备份）
  writeFile?(terminalId: string, path: string, content: string): Promise<{ path: string; backupPath?: string; hash?: string }>
  downloadFile?(terminalId: string, remotePath: string): Promise<{ localPath: string }>
  execTimeoutMs?(): number
  /** Skill 库根目录（<数据目录>/skills）：run_skill_script 只允许跑它下面的 scripts/ */
  skillsRoot?: string
  // 规则识别不出「命令是不是在等输入」时的兜底判定（用一次小模型调用）；缺省则不判，只等超时
  // 待输入判别 / 答案决策的接钩：带上会话 id，让它们用**这个会话**选的模型（不是默认配置）
  probeWaitingInput?(tail: string, sessionId?: string): Promise<boolean>
  // 判定为等输入后怎么处理：abort（缺省，发 Ctrl-C 退回提示符）/ handoff（保留现场，命令留给用户敲答案）
  interactivePolicy?(sessionId?: string): 'abort' | 'auto' | 'handoff'
  /** 这个会话是不是子代理：子代理旁边没有用户，等输入不能 handoff（没人敲答案，只会干等到超时） */
  isSubagentSession?(sessionId: string): boolean
  /** auto 模式：问模型「这条提示该怎么答」，返回要写入终端的一行；undefined = 交给用户 */
  decideInput?(prompt: string, context?: string, sessionId?: string): Promise<string | undefined>
  // dsh agent id → 我方会话 id（上下文重置后两者不同；缺省视为相同）
  sessionIdOf?(agentId: string): string
  // 取走用户在授权卡上对这次调用的改动：deny=拒绝并附原因，command=改过的命令
  takeUserOverride?(callId: string): UserOverride | undefined
  // 终端所在主机的分级与记忆卡标题（无则空对象），随 list_terminals / create_terminal 输出给模型
  hostMeta?(terminalId: string): { env?: HostEnv; memory?: string[] }
  // 终端最近已知的当前目录（提示符上报 / 上次 pwd 的缓存，不触发探测）：随 list_terminals 和系统提示给模型，省掉只为「在哪个目录」跑 pwd
  terminalCwd?(terminalId: string): string | undefined
  // AI 提议新增 / 更新记忆卡：只发卡片给 UI，不落盘。归属不合法（临时主机、分组不存在、卡片不存在）时抛错
  proposeMemory?(sessionId: string, req: MemoryProposalReq): { targetLabel: string }
  // 跨主机提问：可访问的已保存主机（只有名称 / id / 分组 / 环境）、并行执行、只读判定
  fleetHosts?(): FleetHost[]
  // 应用设置（白名单见 shared/ai/appSettings.ts）：返回 AppSettings 形状的对象（含 system）。
  // 缺省 = 不提供 get_app_setting / set_app_setting 两个工具
  appSettings?(): Record<string, unknown>
  // AI 改设置：patch 是 { 'system.xxx': value } 形状，实现方自己再校验一遍并落盘
  saveAppSettings?(patch: Record<string, unknown>): { applied: string[] }
  /**
   * 四类可配置实体（Skill / 数据库连接 / 模型配置 / MCP 服务）：AI 能列出、能新建与修改，**不能删除**。
   * 缺省 = 不提供 list_config 与四个 save_* 工具。
   * 校验（结构、范围、敏感值）在 shared/ai/entityConfig.ts 里做，这里只负责落盘。
   */
  configEntities?: ConfigEntityIO
  /**
   * 子代理：主代理派一个单一任务出去，独立会话跑完只回传结构化总结（见 subagent.ts）。
   * 已后台化：建好会话立即返回 jobId，跑完由观察者叫醒主会话。
   * 缺省 = 不提供 spawn_subagent 工具。
   */
  spawnSubagent?(req: {
    task: string
    timeoutSec?: number
    contextHint?: string
    tools?: string[]
    /** 给人看的一句话标题（下拉里只显示它）；缺省由 task 首句截 */
    title?: string
    permission: 'read' | 'write'
    parentSessionId: string
  }): Promise<{ jobId: string; title: string; sessionId: string }>
  /** 查后台子代理的状态（check_background 用）；不是子代理 / 查不到返回 undefined */
  checkAgentJob?(jobId: string): AgentJobView | undefined
  /** 计划进度（update_plan_progress 工具用）：返回给模型的进度快照 */
  updatePlanProgress?(sessionId: string, action: PlanAction, step?: number, note?: string): Promise<unknown>
  // sessionId：主进程据此判断是不是无人值守会话（巡检）：无人值守时临时连接遇到未知指纹直接失败，不弹确认框
  runOnHosts?(hosts: FleetHost[], command: string, timeoutMs: number, signal?: AbortSignal, sessionId?: string): Promise<FleetRow[]>
  isReadOnly?(command: string): boolean
  log?(level: 'debug' | 'info' | 'warn' | 'error', message: string, data?: unknown): void
  // 发给 AI 前脱敏：已知机密明文；返回 undefined = 脱敏关闭（见 redaction.ts）
  aiSecrets?: SecretsFn
  // 命令是否确定只读（只读白名单）：非只读的 exec_in_terminal 要求带回滚方案。缺省 = 不检查
  isReadOnly?(command: string): boolean
  // 改动类工具真正执行前调（变更保险：首次改某台主机前拍快照）。command 缺省 = 文件写入 / 上传；实现方自己限时、不抛
  beforeChange?(sessionId: string, terminalIds: string[], command?: string): Promise<void>
  // 密钥保险箱（见 secretVault.ts）：exec 类命令里的 {{secret:名称}} 发进终端前展开、工具结果回写成占位符。缺省 = 不支持
  secretVault?: SecretVault
  // 后台任务（start_background / check_background）的旁路通道：不经用户的交互终端（SSH = 同连接上的独立 exec channel，本地 = 子进程），
  // 终端里不出现包装命令、也不占用终端。cwd=true：先进入该终端的当前目录。
  // 返回 undefined = 这个终端没有旁路（如 WSL）；抛错 = 通道开不出来。两种情况都退回交互终端里静默执行（不回显、不进历史）
  sideExec?(terminalId: string, command: string, o: { timeoutMs: number; signal?: AbortSignal; cwd?: boolean }): Promise<{ output: string; exitCode: number } | undefined>
  /**
   * 后台任务生命周期回调（宿主侧观察者用，见 bgWatch.ts）：
   * start_background 起好之后、check_background 查过之后各通知一次。
   * 观察者据此盯住任务，跑完主动叫醒模型 —— 模型不必再自己 wait + check 循环。
   */
  onBgStarted?(info: { jobId: string; sessionId: string; terminalId: string; command: string }): void
  onBgChecked?(info: { jobId: string; sessionId: string }): void
}

// 工具名 → 需要的权限档；不在表里的（list_terminals / create_terminal）无需授权
const NEEDS: Record<string, 'read' | 'write'> = {
  get_app_setting: 'read',
  set_app_setting: 'write',
  list_config: 'read',
  save_skill: 'write',
  save_db_connection: 'write',
  save_model_profile: 'write',
  save_mcp_server: 'write',
  spawn_subagent: 'write',   // 子代理能跑命令 / 改文件：按写入授权，spawn 时一次性判定
  read_terminal: 'read',
  send_terminal_input: 'write',   // 往终端写一行：能改终端状态，按写入授权
  exec_in_terminal: 'write',
  exec_on_terminals: 'write',  // 多主机：每台目标主机都要过授权（见 decideMulti）
  upload_file: 'write',
  start_background: 'write',   // 与 exec_in_terminal 同档：args.command 照样过危险命令检查
  check_background: 'read',
  read_file: 'read',
  write_file: 'write',
  download_file: 'read',
  run_on_hosts: 'read',        // 只读命令（不是只读直接拒），每台目标主机都要读取授权（见 decideFleet）
  run_skill_script: 'write',   // 跑 skill 自带的脚本：按「skill 名」给授权（授权一次，本会话该 skill 的脚本都放行）
}
/**
 * 自检测试用：工具 → 读 / 写归类（与 NEEDS 同一份数据，不另抄一份）。
 * 漏一项的后果是**静默无授权**（网关拿不到档位就当放行），所以由 tables.test.ts 逐项断言。
 */
export const TOOL_NEEDS: Readonly<Record<string, 'read' | 'write'>> = NEEDS

/**
 * 可以并发执行的工具（白名单，只放「无共享可变状态」的）：
 * 引擎默认把**没声明**的工具当独占，串行跑 —— 所以「派 3 个子代理」实际是 3 倍串行时间。
 * 这里集中声明，别在 26 个定义里一个个加（加漏了是静默失效：不报错，只是不并行）。
 *
 * 独占的必须继续独占：同一终端的写操作（exec_in_terminal / write_file / send_terminal_input）、
 * 以及内部已经并行的多主机工具（再并发会放大成 N×M）。
 */
const CONCURRENT_OK = new Set([
  'spawn_subagent', 'read_file', 'list_terminals', 'read_terminal',
  'get_app_setting', 'list_config', 'start_background', 'check_background',
])

/** 并发安全检查：可并发的工具里，只有「写档子代理」要继续独占（否则会同时弹多张授权卡） */
export const concurrencySafeOf = (name: string) => (args: unknown): boolean =>
  name === 'spawn_subagent' ? (args as { permission?: unknown } | null)?.permission !== 'write' : true
/**
 * 改的是**应用自身配置**、不针对某台主机的工具：授权粒度用伪主机键，不是 local。
 * 用 local 会把「批准改个设置」记成「本地终端写入授权」——auto 档下顺带放宽了本地文件写入。
 */
const APP_TOOLS = new Set(['get_app_setting', 'set_app_setting', 'list_config', 'save_skill', 'save_db_connection', 'save_model_profile', 'save_mcp_server', 'spawn_subagent'])
/** 授权粒度：应用配置 / 派子代理各占一个键，都不会和真实主机的授权混在一起 */
// 给模型看：命令停在等输入时的处理指引（固定文案，不进字典）
// 要点：先给结论；普通确认自己想办法继续（找开关 → 喂输入 → 先读脚本）；危险确认交回用户；要拍板用 ask_user
const needsInputNote = (prompt: string) => `这条命令停在等你输入（提示：${prompt}），已中止并退回提示符。\n先给结论：识别成功、在等什么，不用让用户再手动跑一遍。然后按下面对照自己处理：\n① 普通确认（安装、初始化、覆盖、yes/no、连续输入）——自己把任务做完，别动不动推回用户：\n   a. 先找非交互开关：-y / --yes / --non-interactive / --batch / --force；npm init -y、ssh-keygen -N ""、openssl req -subj、docker login --password-stdin、DEBIAN_FRONTEND=noninteractive、CI=1 这类。\n   b. 没有开关就按提示顺序喂输入：printf 'y\\nn\\n' | cmd（几个问题喂几行，别多喂）；只有"一路全 y"才用 yes | cmd。\n   c. 不确定它会问什么，先去读再决定：grep -n "read " 脚本.sh、查看脚本内容、跑 --help。\n   d. 需要密码 / token 时用密钥保险箱里的密钥名称当占位（写法见系统提示的密钥段），绝不写明文。\n   改命令是为了把任务做完，不算违背用户要求；改写后的命令照常走授权和危险命令检查。\n② 危险确认（删除 / 卸载 / 覆盖已有数据 / 生产环境变更）：绝不自己加 -y、也不要用 yes | 一路放行，交回用户决定或让用户手动执行。\n③ 需要用户拍板（选哪条路径、装哪个版本、要输入具体值）：用 ask_user 弹选项卡问，不要让用户打字回复。\n④ 喂不进去的（全屏 TUI、必须人工判断）或用户只是想验证这个能力：说明情况即可，请用户在该终端里自己跑，不必硬凑。`   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果

export const authKeyOf = (toolName: string): string => (toolName === 'spawn_subagent' ? 'subagent' : 'app')

// 给模型看：handoff 模式下的处理指引（命令没被中止，留在终端里等用户敲）
const handoffNote = (prompt: string) => `这条命令停在等你输入（提示：${prompt}），已按设置「保留现场」处理：**没有中止**，命令就停在终端里，控制权已经交给用户。\n现在：① 不要往这个终端发普通命令（会被当成它的答案）；② 不要重跑这条命令；③ 也不用让用户另跑一遍。\n接下来：先跟用户说明它在等什么；用户给了答案后，用 send_terminal_input 把答案发进这个终端（一次一行），再用 read_terminal 看结果 —— 也可以让用户自己在那里敲。`   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果

// 给模型和用户看：auto 模式中途替用户答过什么（透明化，别让用户不知道 AI 做了什么决定）
// 答案可能是一整段文字，逐条截断，别让 note 长到读不下去
const autoClip = (s: string) => (s.length > 40 ? `${s.slice(0, 40)}…` : s)
const autoNote = (answers?: string[]) => (!answers?.length ? ''
  : `中途替你自动回答了 ${answers.length} 次：${answers.map(autoClip).join(' / ')}（设置 → AI →「命令卡在等输入时」可改成每次问你）`)   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果

/**
 * 失效终端 id 的自动对应：应用重启 / 跨版本升级后终端 id 会变，模型手里的旧 id 对不上。
 * 只有一个终端时自动用它（省一轮往返）；有多个候选就不猜，返回 undefined 让调用方列出候选。
 * 返回的 id 必须用于后续一切判定（hostKey、审计、执行），否则授权会落到错误的主机上。
 */
export function effectiveTerminalId(deps: Pick<TerminalToolDeps, 'terminals'>, want: string): { id: string; stale: boolean } | undefined {
  const all = deps.terminals.list()
  if (all.some((t) => t.id === want)) return { id: want, stale: false }
  return all.length === 1 ? { id: all[0].id, stale: true } : undefined
}
/** 伪主机键（不是真实主机 id，UI 上按语义显示，不当终端处理） */
export const isPseudoHostKey = (k: string | undefined): boolean => k === 'app' || k === 'subagent'
// 已有授权也逐次确认（一次性，不升级）：上传/下载能把文件在本机与主机间搬运（外泄风险）。
// write_file 不在此列：覆盖前自动备份、可一键还原，按信任档走（首次写入/确认档/生产主机仍弹卡看 diff），
// 否则同一文件连改几处就要连点几次。
const ALWAYS_ASK = new Set(['upload_file', 'download_file'])
/** 上传 / 下载每次都要确认（与执行模式无关：它们能把文件在本机与主机之间搬运） */
export const alwaysAskTool = (toolName: string) => ALWAYS_ASK.has(toolName)

// 可被 turn 取消打断的等待（用户点停止不必干等）
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error('aborted'))
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    const onAbort = () => { clearTimeout(t); reject(new Error('aborted')) }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

const DIFF_MAX_LINES = 150
function truncateLines(text: string, max: number): string {
  const lines = text.split('\n')
  return lines.length <= max ? text : `${lines.slice(0, max).join('\n')}\n${tr('… （还有 {n} 行未显示）', { n: lines.length - max })}`
}

export function neededFor(toolName: string): 'read' | 'write' { return NEEDS[toolName] ?? 'write' }

/**
 * 单次调用实际需要的权限档：exec 类工具能跑任意命令，静态表里是 write；
 * 但命令命中只读白名单（pwd / ls / cat / df …，与巡检同一套判定）时按 read 授权，
 * 免得第一次执行 `pwd` 就把整台主机升成写入授权。非只读命令仍是 write。
 * isReadOnly 没注入（部分单测 / 嵌入场景）时保持静态表。
 */
export function neededForCall(deps: Pick<TerminalToolDeps, 'isReadOnly'>, toolName: string, args: unknown): 'read' | 'write' {
  // 派子代理按参数判定：只要只读就不该要"写权限"（与「只读批一次就记」的语义一致）
  if (toolName === 'spawn_subagent') return (args as { permission?: unknown } | null)?.permission === 'write' ? 'write' : 'read'
  const n = NEEDS[toolName] ?? 'write'
  // start_background 会留下一个持续运行的进程，即使命令本身只读也仍按写入授权
  if (n !== 'write' || !deps.isReadOnly || toolName === 'start_background') return n
  const cmd = (args as { command?: unknown } | null)?.command
  return typeof cmd === 'string' && cmd.trim() && deps.isReadOnly(cmd) ? 'read' : 'write'
}

// 往交互 shell 里发哨兵命令的工具：仅手动终端（非 bash）跑不了。read_terminal 与文件工具不经 shell，照常可用
const SHELL_TOOLS = new Set(['exec_in_terminal', 'exec_on_terminals', 'start_background', 'check_background'])
function manualOnlyDeny(deps: Pick<TerminalToolDeps, 'terminals'>, toolName: string, ids: string[]): Decision | undefined {
  if (!SHELL_TOOLS.has(toolName)) return undefined
  const bad = deps.terminals.list().filter((t) => t.manualOnly && ids.includes(t.id))
  if (!bad.length) return undefined
  return {
    kind: 'deny',
    reason: tr('shell_not_supported: 终端 {list}是仅手动终端（PowerShell / cmd 等非 bash shell），AI 不能在里面执行命令。请改用 Git Bash 本地终端（可用 create_terminal 新开）或 SSH 终端；需要 PowerShell 时在 Git Bash 里用 powershell.exe -NoProfile -Command', {
      list: bad.map((t) => tr('{id}（{title}）', { id: t.id, title: t.title })).join(tr('、')),
    }),
  }
}

/** 授权卡/执行记录上给人看的一行：exec 类是命令本身，文件类是动作 + 路径 */
export function describeCall(toolName: string, args: unknown): string | undefined {
  const a = (args ?? {}) as Record<string, unknown>
  if (typeof a.command === 'string') return a.command
  if (toolName === 'upload_file') return tr('上传 {src} → {dir}', { src: String(a.local_path), dir: String(a.target_dir) })
  if (toolName === 'read_file') return tr('读取 {path}', { path: String(a.path) })
  if (toolName === 'write_file') return tr('写入 {path}', { path: String(a.path) })
  if (toolName === 'download_file') return tr('下载 {path}', { path: String(a.path) })
  // 没有命令参数的读工具：授权卡上也要说清楚在干什么，否则卡片是空的
  if (toolName === 'check_background') return tr('查询后台任务 {id}（只读：状态 + 日志末尾）', { id: String(a.job_id) })
  if (toolName === 'read_terminal') return tr('读取终端屏幕内容')
  // 应用级工具：授权卡 / 执行记录上要说清在改什么（以前这里是空的，卡片只有一行"终端"）
  if (toolName === 'spawn_subagent') {
    const task = String(a.task ?? '').split('\n')[0].slice(0, 120)
    const perm = a.permission === 'write' ? tr('读写') : tr('只读')
    return tr('派子代理（{perm}）：{task}', { perm, task })
  }
  if (toolName === 'save_skill') return tr('保存 Skill：{name}', { name: String(a.name) })
  if (toolName === 'save_db_connection') return tr('保存数据库连接：{name}', { name: String(a.name) })
  if (toolName === 'save_model_profile') return tr('保存模型配置：{name}', { name: String(a.name ?? a.model) })
  if (toolName === 'save_mcp_server') return tr('保存 MCP 服务：{name}', { name: String(a.name) })
  if (toolName === 'list_config') return tr('查看 Skill / 数据库连接 / 模型配置 / MCP 服务列表')
  if (toolName === 'get_app_setting') return tr('读取应用设置')
  if (toolName === 'set_app_setting') return tr('修改应用设置：{key}', { key: String(a.key ?? '') })
  // 跑 skill 自带脚本：把具体是哪个脚本写出来，授权卡和执行记录都要看得见
  if (toolName === 'run_skill_script') return tr('运行 Skill 脚本：{skill}/scripts/{script}', { skill: String(a.skill ?? ''), script: String(a.script ?? '') })
  return undefined
}

/** 模型给的命令说明（explain）：授权卡/工具卡上给人看；没填就没有，不拦执行 */
export function explainOf(args: unknown): string | undefined {
  const e = (args as { explain?: unknown } | null)?.explain
  return typeof e === 'string' && e.trim() ? e.trim().slice(0, 200) : undefined
}

// ── 回滚方案：AI 执行变更类命令时一并给出回滚命令（rollback）与说明（rollback_note）──
// 只管 exec_in_terminal（单台、可一键回滚）；只读白名单内的命令不要求
const ROLLBACK_MAX = 4000
export function rollbackOf(args: unknown): { rollback?: string; rollbackNote?: string } {
  const a = (args ?? {}) as { rollback?: unknown; rollback_note?: unknown }
  const r = typeof a.rollback === 'string' ? a.rollback.trim().slice(0, ROLLBACK_MAX) : ''
  const n = typeof a.rollback_note === 'string' ? a.rollback_note.trim().slice(0, 500) : ''
  return { ...(r ? { rollback: r } : {}), ...(n ? { rollbackNote: n } : {}) }
}

/** 非只读的 exec_in_terminal 却既没给 rollback 也没给 rollback_note（deps 没有 isReadOnly 时不检查） */
export function missingRollback(deps: Pick<TerminalToolDeps, 'isReadOnly'>, toolName: string, args: unknown): boolean {
  if (toolName !== 'exec_in_terminal' || !deps.isReadOnly) return false
  const cmd = (args as { command?: unknown } | null)?.command
  if (typeof cmd !== 'string' || !cmd.trim() || deps.isReadOnly(cmd)) return false
  const r = rollbackOf(args)
  return !r.rollback && !r.rollbackNote
}

// 显示处（rollbackDeny）再 tr()：拒绝原因同时显示在工具卡上
export const ROLLBACK_REQUIRED = tk('rollback_required: 这是生产主机上的变更命令，必须同时给出回滚方案才会执行：在 rollback 参数里写能撤销本次改动的命令（可多行；改文件前先备份，回滚用备份还原），在 rollback_note 里说明为什么这样回滚；确实无法回滚的，rollback 留空，在 rollback_note 里写明「不可回滚」及原因；这条命令其实只读的，在 rollback_note 写「只读，无需回滚」。补全后重新调用。')

/** 生产主机上缺回滚方案的变更命令：直接拒（原因进模型让它补），不弹卡 */
export function rollbackDeny(deps: Pick<TerminalToolDeps, 'isReadOnly' | 'hostMeta'>, toolName: string, args: unknown): Decision | undefined {
  if (!missingRollback(deps, toolName, args)) return undefined
  const tid = terminalIdOf(args)
  return tid && deps.hostMeta?.(tid)?.env === 'prod' ? { kind: 'deny', reason: tr(ROLLBACK_REQUIRED) } : undefined
}

/**
 * 授权卡里与工具相关的展示字段：主机、命令、说明；多主机工具再带全部目标（主机列表）。
 * 纯函数，DshController 的 approval/request 直接展开进 ApprovalRequest。
 */
export function approvalView(deps: Pick<TerminalToolDeps, 'resolveHostKey' | 'terminals' | 'isReadOnly' | 'fleetHosts'>, toolName: string, args: unknown) {
  const tids = targetTerminalsOf(toolName, args)
  const titles = new Map(deps.terminals.list().map((t) => [t.id, t.title]))
  const explain = explainOf(args)
  // 应用自身配置 / 派子代理：不针对任何终端，用伪主机键（UI 上不显示"终端"字样）
  if (APP_TOOLS.has(toolName)) {
    const command = describeCall(toolName, args)
    return { terminalId: authKeyOf(toolName), targets: undefined, ...(command ? { command } : {}), ...(explain ? { explain } : {}) }
  }
  if (toolName === 'run_on_hosts') {
    // 不经终端：一张卡列出将访问的全部主机（授权粒度就是主机 id）
    const hosts = fleetTargetsOf(deps, args)
    return {
      terminalId: hosts[0]?.id ?? 'local', command: describeCall(toolName, args), ...(explain ? { explain } : {}),
      targets: hosts.map((h) => ({ terminalId: h.id, hostKey: h.id, label: h.label })),
    }
  }
  if (toolName === 'run_skill_script') {
    // 跑 skill 脚本也不针对终端：授权粒度是 skill 名，卡片上别显示成「本地终端」
    const command = describeCall(toolName, args)
    return {
      terminalId: `skill:${String((args as { skill?: unknown })?.skill ?? '')}`, targets: undefined,
      ...(command ? { command } : {}), ...(explain ? { explain } : {}),
    }
  }
  return {
    terminalId: deps.resolveHostKey(tids[0] ?? 'local'),
    command: describeCall(toolName, args),
    ...(explain ? { explain } : {}),
    ...(toolName === 'exec_in_terminal' ? rollbackOf(args) : {}),
    ...(missingRollback(deps, toolName, args) ? { rollbackMissing: true } : {}),
    ...(toolName === 'exec_on_terminals'
      ? { targets: tids.map((terminalId) => ({ terminalId, hostKey: deps.resolveHostKey(terminalId), label: titles.get(terminalId) ?? terminalId })) }
      : {}),
  }
}

export const EXPLAIN_GUIDANCE = '命令说明：调用 exec_in_terminal / start_background / exec_on_terminals 时务必填 explain——'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
  + '用一句不懂运维的人也能看懂的中文（60 字以内）说明这条命令做什么、有什么风险（如「查看磁盘占用，只读无风险」「重启 nginx，期间网站会断开几秒」）。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
  + '它会显示在用户的授权卡上，帮用户判断是否允许；不要夸大或淡化风险。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果

// ── 文件工具的纯逻辑 ─────────────────────────────────────────
const MAX_READ_LINES = 2000
const MAX_READ_CHARS = 200_000

/** 按 1 起、含两端的行号区间取文本；超上限截断并标 truncated，模型可据 end_line 续读 */
export function sliceLines(text: string, start?: number, end?: number) {
  const lines = text.replace(/\n$/, '').split('\n')
  const total = text === '' ? 0 : lines.length
  const s = Math.max(1, Math.floor(start ?? 1))
  const want = Math.min(total, Math.floor(end ?? total))
  let e = Math.min(want, s + MAX_READ_LINES - 1)
  let content = lines.slice(s - 1, e).join('\n')
  let truncated = e < want
  if (content.length > MAX_READ_CHARS) {
    // 尽量只保留完整的行，end_line 指向最后一行（单行就超长时只能截半行）
    const cut = content.lastIndexOf('\n', MAX_READ_CHARS)
    content = content.slice(0, cut > 0 ? cut : MAX_READ_CHARS)
    e = s + content.split('\n').length - 1
    truncated = true
  }
  return { total_lines: total, start_line: s, end_line: e, content, ...(truncated ? { truncated: true } : {}) }
}

/** write_file 的执行方式：新建 / 整文件重写 / 局部替换（结果里回给模型，让它知道刚才实际做了什么） */
export type EditMode = 'create' | 'overwrite' | 'replace'

/** 空串等同「没给」：模型（尤其 GPT）习惯把 schema 里所有字段都填上，用不到的填 "" */
export const hasText = (v: unknown): v is string => typeof v === 'string' && v !== ''

/** 这次写入会用哪种方式：有 old_text 就是精确替换，否则是整文件覆盖（新建由文件是否存在决定） */
export const editModeOf = (args: { old_text?: unknown }): Exclude<EditMode, 'create'> =>
  hasText(args.old_text) ? 'replace' : 'overwrite'

/**
 * write_file 的新内容：content=整文件；old_text+new_text=精确替换（须唯一命中）。
 * 判据只有一条：**old_text 非空 = 替换，否则 = 整文件覆盖**。
 * 以前是「content 与 old_text/new_text 同时给就报错」，而模型（尤其 GPT）会把用不到的
 * 字段填成 ""，于是每次整文件写入都被误判成冲突、直接失败。
 * 模型给的片段是 \n 换行，文件若是 CRLF 则按 CRLF 再试一次。
 */
export function applyEdit(old: string | undefined, args: { content?: unknown; old_text?: unknown; new_text?: unknown }): string {
  if (hasText(args.old_text)) {
    const from = args.old_text
    if (old === undefined) throw new Error(tr('文件不存在，不能用 old_text/new_text 编辑；新建文件请传 content'))
    // new_text 缺失时退 content（模型有时把替换内容放进 content 里）；两者都空 = 删除这一段
    const to = typeof args.new_text === 'string' ? args.new_text
      : typeof args.content === 'string' ? args.content
        : ''
    const tryWith = (f: string, t: string): string | undefined => {
      const i = old.indexOf(f)
      if (i < 0) return undefined
      if (old.indexOf(f, i + 1) >= 0) throw new Error(tr('old_text 在文件中出现多次，请多带几行上下文使其唯一'))
      return old.slice(0, i) + t + old.slice(i + f.length)
    }
    const crlf = (s: string) => s.replace(/\r?\n/g, '\r\n')
    const r = tryWith(from, to) ?? (old.includes('\r\n') ? tryWith(crlf(from), crlf(to)) : undefined)
    if (r === undefined) throw new Error(tr('old_text 在文件中未找到（须逐字一致，含缩进与换行）；可先 read_file 确认原文'))
    return r
  }
  // 整文件覆盖：必须是显式给出的 content。**不拿 new_text 兜底**——模型漏了 old_text 却给了
  // new_text 时，那多半是想改一段，兜底会把整个文件换成那一小段（静默毁文件）。
  if (typeof args.content === 'string') {
    if (args.content === '' && hasText(args.new_text)) throw new Error(tr('要清空文件请只传 content: ""；想局部替换请提供 old_text'))
    return args.content
  }
  if (hasText(args.new_text)) throw new Error(tr('只有 new_text 没有 old_text：想局部替换请补上 old_text；整文件重写请用 content'))
  throw new Error(tr('write_file 需要 content（整文件新内容）或 old_text + new_text（精确替换）'))
}

const assertText = (t: string, path: string) => {
  if (t.includes('\0')) throw new Error(tr('{path} 是二进制文件，不支持按文本读写', { path }))
}

/** 读原文并算出新内容（授权卡预览与工具体共用，保证两边一致）。old=undefined 表示新建 */
export async function planWrite(deps: TerminalToolDeps, args: any): Promise<{ old?: string; next: string }> {
  if (!deps.readFile || !deps.writeFile) throw new Error(tr('文件读写不可用'))
  if (typeof args?.path !== 'string' || !args.path) throw new Error(tr('write_file 缺少 path'))
  const old = await deps.readFile(args.terminal_id, args.path)
  if (old !== undefined) assertText(old, args.path)
  return { old, next: applyEdit(old, args) }
}

// ── 后台任务：给超过 exec 超时的长任务用 ──────────────────────────────────────────
// 思路：用 execCapture 跑一条"瞬时返回"的包装命令，把真正的任务 nohup 到后台，
// 输出落 <JOB_DIR>/<id>.log，结束时退出码写 <id>.exit，pid 写 <id>.pid；之后按 id 轮询。
// 只用 POSIX sh 语法，Git Bash（Windows）与远端 Linux bash/sh 通用。
export const JOB_DIR = '/tmp/lingshell-jobs'
const JOB_ID_RE = /^[0-9a-f]{16}$/
const PID_MARK = '__LINGSHELL_JOB_PID__='
const STATUS_MARK = '__LINGSHELL_JOB_STATUS__'

/** 单引号转义，同 terminal-core/sentinel.ts：' → '\'' */
const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

export function newJobId(): string { return randomBytes(8).toString('hex') }
/** job_id 会直接拼进 shell 命令，只认 16 位小写 hex，杜绝注入 */
export function isJobId(v: unknown): v is string { return typeof v === 'string' && JOB_ID_RE.test(v) }

/**
 * 启动后台任务的包装命令。用户命令作为位置参数 $1 传给内层 shell 再 eval，
 * 免去二次转义；放在 ( ) 子 shell 里跑，命令里的 exit 也不会跳过退出码落盘。
 * 外层 ( … & ) 子 shell：关掉交互 shell 的作业控制，不打印 [1] pid / Done 噪音，
 * 也不在交互 shell 里留变量。退出码先写 .tmp 再 mv，轮询读不到半截文件。
 */
export function buildStartBackgroundCommand(jobId: string, command: string): string {
  if (!isJobId(jobId)) throw new Error(tr('非法 job_id：{id}', { id: jobId }))
  const base = `${JOB_DIR}/${jobId}`
  // 顺手清掉 7 天前的旧任务文件（.log/.exit/.pid），否则大日志一直堆在远端 /tmp
  return `mkdir -p ${JOB_DIR} && { find ${JOB_DIR} -type f -mtime +7 -delete 2>/dev/null; true; } && ( nohup "$(command -v bash || echo sh)" -c '(eval "$1"); echo $? > "$2.tmp"; mv -f "$2.tmp" "$2"' lingshell-job ${shQuote(command)} ${base}.exit`
    + ` > ${base}.log 2>&1 < /dev/null & echo $! > ${base}.pid; echo "${PID_MARK}$!" )`
}

export function parseStartBackgroundOutput(output: string): number | undefined {
  const m = new RegExp(`${PID_MARK}(\\d+)`).exec(output)
  return m ? Number(m[1]) : undefined
}

/**
 * 查询后台任务状态 + 日志末尾。先看 .exit（已结束），再看 pid 是否存活（运行中），
 * 再看一次 .exit（防进程恰好在两次检查之间结束），都不是则 unknown（id 不存在 / 进程被杀没留退出码）。
 */
// waitSec > 0：先在远端等任务结束（每秒查一次），最多等这么久再报状态——
// 模型自己没法"等一会儿"，不在这里等它就只能连珠炮式轮询（实测 90 秒任务查了三十多次）
export function buildCheckBackgroundCommand(jobId: string, lines = 80, waitSec = 0): string {
  if (!isJobId(jobId)) throw new Error(tr('非法 job_id：{id}', { id: jobId }))
  const b = `${JOB_DIR}/${jobId}`
  const n = Math.max(1, Math.floor(lines))
  const w = Math.max(0, Math.floor(waitSec))
  const wait = w > 0
    ? ` i=0; while [ ! -f ${b}.exit ] && kill -0 "$(cat ${b}.pid 2>/dev/null)" 2>/dev/null && [ $i -lt ${w} ]; do sleep 1; i=$((i+1)); done;`
    : ''
  return `(${wait} if [ -f ${b}.exit ]; then s="finished $(cat ${b}.exit)";`
    + ` elif kill -0 "$(cat ${b}.pid 2>/dev/null)" 2>/dev/null; then s=running;`
    + ` elif [ -f ${b}.exit ]; then s="finished $(cat ${b}.exit)";`
    + ` elif [ -f ${b}.cancelled ]; then s=cancelled;`
    + ` else s=unknown; fi; echo "${STATUS_MARK} $s"; tail -n ${n} ${b}.log 2>/dev/null )`
}

export interface BackgroundStatus { job_id: string; status: 'running' | 'finished' | 'cancelled' | 'unknown'; exit_code?: number; tail: string }

/**
 * 宿主侧观察者用的**批量**状态查询：一次连上就把该终端所有在跑的任务一起问完。
 * 与单条查询的区别：不等（观察者自己按节奏轮询）、一次多 job、不带日志尾巴（没必要）。
 * 输出每行 `__LINGSHELL_JOBS__ <job_id> <status> [exit]`。
 */
export const JOBS_MARK = '__LINGSHELL_JOBS__'
export function buildBgStatusCommand(jobIds: readonly string[]): string {
  const ids = jobIds.filter(isJobId)
  if (!ids.length) return 'true'
  const body = ids.map((j) => {
    const b = `${JOB_DIR}/${j}`
    return `if [ -f ${b}.exit ]; then s="finished $(cat ${b}.exit)";`
      + ` elif kill -0 "$(cat ${b}.pid 2>/dev/null)" 2>/dev/null; then s=running;`
      + ` elif [ -f ${b}.exit ]; then s="finished $(cat ${b}.exit)";`
      + ` else s=unknown; fi; echo "${JOBS_MARK} ${j} $s";`
  }).join(' ')
  return `( ${body} )`
}

/** 解析批量状态查询的输出；没认出来的 job 不出现在结果里（调用方按「本轮没查到」处理） */
export function parseBgStatusOutput(output: string): Map<string, { status: BackgroundStatus['status']; exitCode?: number }> {
  const out = new Map<string, { status: BackgroundStatus['status']; exitCode?: number }>()
  const re = new RegExp(`${JOBS_MARK}\\s+([0-9a-f]{16})\\s+(running|finished|unknown)(?:\\s+(\\d+))?`, 'g')
  for (const m of output.replace(/\r/g, '').matchAll(re)) {
    const status = m[2] as BackgroundStatus['status']
    out.set(m[1], status === 'finished' && m[3] !== undefined
      ? { status, exitCode: Number(m[3]) }
      : { status })
  }
  return out
}

/**
 * 停掉一个后台任务：先 TERM，5 秒内没退再 KILL。
 * 只用 pid 文件里的号，且先确认它还活着（进程早没了就什么也不做 —— pid 可能已被复用）。
 */
/**
 * 停掉一个后台任务：把**整棵进程树**先 TERM、5 秒内没退再 KILL。
 *
 * 为什么不能只 kill 记录的 pid：`nohup bash -c …` 在 MSYS/Windows 上会再套一层，
 * pid 文件里记的是外层包装，真正跑命令的是它的子进程。只杀外层的话，命令会被 init
 * 接管继续跑（手测实录：点停止后 `sleep 300` 还活着，退出码文件也永远不出现）。
 * 所以按 `ps -ef` 的 PPID 关系从叶子往上收 —— MSYS 与 Linux 的前两列都是 PID/PPID，通用。
 * 杀完留一个 .cancelled 标记：否则 check_background 只能报 unknown，模型会以为「根本没跑起来」并想重跑。
 */
export function buildStopBackgroundCommand(jobId: string): string {
  if (!isJobId(jobId)) throw new Error(tr('非法 job_id：{id}', { id: jobId }))
  const b = `${JOB_DIR}/${jobId}`
  // 递归：先收子进程（叶子先死，父进程不会重新拉起），再杀自己。
  // ps -ef 的前三列是 UID PID PPID（MSYS 与 Linux 一致），$3==父 即子进程。
  const tree = 'kt() { for c in $(ps -ef 2>/dev/null | awk -v pp="$2" \'$3==pp {print $2}\'); do kt "$1" "$c"; done; kill "-$1" "$2" 2>/dev/null; }; '
  return `( p=$(cat ${b}.pid 2>/dev/null);`
    + ` if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then`
    + ` ${tree} kt TERM "$p"; i=0; while kill -0 "$p" 2>/dev/null && [ $i -lt 10 ]; do sleep 0.5; i=$((i+1)); done;`
    + ` kt KILL "$p"; : > ${b}.cancelled; echo "${JOBS_MARK} ${jobId} cancelled";`
    + ` else echo "${JOBS_MARK} ${jobId} gone"; fi )`
}

export function parseCheckBackgroundOutput(jobId: string, output: string): BackgroundStatus {
  const text = output.replace(/\r/g, '')
  const m = new RegExp(`${STATUS_MARK} (running|finished|cancelled|unknown)(?: (\\d+))?[^\\n]*\\n?`).exec(text)
  if (!m) return { job_id: jobId, status: 'unknown', tail: text }
  const status = m[1] as BackgroundStatus['status']
  const tail = text.slice(m.index + m[0].length).replace(/\n$/, '')
  return status === 'finished' && m[2] !== undefined
    ? { job_id: jobId, status, exit_code: Number(m[2]), tail }
    : { job_id: jobId, status, tail }
}

/** 从一次工具调用里取出它操作的 terminalId（不同工具字段名一致，但集中一处好改） */
export function terminalIdOf(args: unknown): string | undefined {
  const a = args as { terminal_id?: unknown }
  return typeof a?.terminal_id === 'string' ? a.terminal_id : undefined
}

export const MULTI_MIN = 2
export const MULTI_MAX = 10

/** exec_on_terminals 的目标终端 id（去重）；不是字符串数组返回 undefined */
export function terminalIdsOf(args: unknown): string[] | undefined {
  const ids = (args as { terminal_ids?: unknown } | null)?.terminal_ids
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) return undefined
  return [...new Set(ids as string[])]
}

/** 一次调用涉及的全部终端：多主机工具是 terminal_ids，其余是 terminal_id（审计/授权逐台落） */
export function targetTerminalsOf(toolName: string, args: unknown): string[] {
  if (toolName === 'exec_on_terminals') return terminalIdsOf(args) ?? []
  const t = terminalIdOf(args)
  return t ? [t] : []
}

export type Decision = { kind: 'allow'; rule?: string } | { kind: 'deny'; reason: string } | { kind: 'ask'; reason?: string; rule?: string }
const ruleOf = (rule?: string) => (rule ? { rule } : {})

// 多主机一张卡的原因：取最严重的那台（危险 > 提权 > 首次访问）
const REASON_RANK: Record<string, number> = { first_access: 1, elevation: 2, dangerous_command: 3 }

/**
 * 多主机批量执行：每台目标主机（按 hostKey 去重）都要过 decide。
 * 任一台拒 → 整体拒（拒的那些落审计）；任一台要问 → 合成一张卡问一次；全放行才放行。
 */
function decideMulti(deps: TerminalToolDeps, sessionId: string, args: unknown): Decision {
  const ids = terminalIdsOf(args)
  if (!ids) return { kind: 'deny', reason: tr('exec_on_terminals 缺少 terminal_ids（终端 id 数组）') }
  if (ids.length < MULTI_MIN || ids.length > MULTI_MAX) {
    return { kind: 'deny', reason: tr('exec_on_terminals 需要 {min}–{max} 个不同终端，收到 {n} 个（单台请用 exec_in_terminal）', { min: MULTI_MIN, max: MULTI_MAX, n: ids.length }) }
  }
  const known = new Set(deps.terminals.list().map((t) => t.id))
  const missing = ids.filter((id) => !known.has(id))
  if (missing.length) {
    return { kind: 'deny', reason: tr('terminal_not_found: 终端 {id} 不存在（应用重启后终端 id 会变），请先用 list_terminals 查当前终端', { id: missing.join(', ') }) }
  }
  const manual = manualOnlyDeny(deps, 'exec_on_terminals', ids)
  if (manual) return manual
  const command = typeof (args as any)?.command === 'string' ? (args as any).command : undefined
  const needed = neededForCall(deps, 'exec_on_terminals', args)
  const seen = new Map<string, ReturnType<TerminalToolDeps['decide']>>()
  for (const id of ids) {
    const hk = deps.resolveHostKey(id)
    if (!seen.has(hk)) seen.set(hk, deps.decide(sessionId, hk, needed, command))
  }
  const denied = ids.filter((id) => seen.get(deps.resolveHostKey(id))!.kind === 'deny')
  if (denied.length) {
    const reasons = [...new Set([...seen.values()].flatMap((d) => (d.kind === 'deny' ? [d.reason] : [])))]
    for (const terminalId of denied) {
      deps.audit({ sessionId, terminalId, command, decision: `deny:${reasons.join('; ')}` })
    }
    return { kind: 'deny', reason: tr('permission_denied: 终端 {ids} 无权执行（{reasons}），整批未执行', { ids: denied.join(', '), reasons: reasons.join('; ') }) }
  }
  let reason: string | undefined
  for (const d of seen.values()) {
    if (d.kind === 'prompt' && (REASON_RANK[d.reason] ?? 0) >= (REASON_RANK[reason ?? ''] ?? 0)) reason = d.reason
  }
  const rule = [...seen.values()].find((d) => d.rule)?.rule
  return reason === undefined ? { kind: 'allow', ...ruleOf(rule) } : { kind: 'ask', reason, ...ruleOf(rule) }
}

/**
 * 一次工具调用「用到」了哪些主机（hostKey）：终端类工具 = 终端所在主机（未知终端不算）；
 * create_terminal = 要开的主机；run_on_hosts = 目标主机。记忆库注入据此判断会话涉及哪些主机
 */
export function hostsTouchedBy(deps: Pick<TerminalToolDeps, 'terminals' | 'resolveHostKey' | 'fleetHosts'>, toolName: string, args: unknown): string[] {
  if (toolName === 'run_on_hosts') return fleetTargetsOf(deps, args).map((h) => h.id)
  if (toolName === 'create_terminal') {
    const a = (args ?? {}) as { type?: unknown; hostId?: unknown }
    return a.type === 'ssh' ? (typeof a.hostId === 'string' && a.hostId ? [a.hostId] : []) : ['local']
  }
  const known = new Set(deps.terminals.list().map((t) => t.id))
  const ids = targetTerminalsOf(toolName, args).filter((id) => known.has(id))
  return [...new Set(ids.map((id) => deps.resolveHostKey(id)))]
}

/** run_on_hosts 的目标主机（targets 解析后；认不出的忽略，决策时另行拒绝） */
export function fleetTargetsOf(deps: Pick<TerminalToolDeps, 'fleetHosts'>, args: unknown): FleetHost[] {
  return resolveFleetTargets((args as { targets?: unknown } | null)?.targets, deps.fleetHosts?.() ?? []).hosts
}

const fleetCommandOf = (args: unknown) => String((args as { command?: unknown } | null)?.command ?? '').trim()

/** 只读判定 + 目标解析：不合格返回拒绝原因（决策与工具体共用，工具体再查一次防绕过） */
function fleetCheck(deps: TerminalToolDeps, args: unknown): { hosts: FleetHost[]; command: string } | { error: string } {
  if (!deps.fleetHosts || !deps.runOnHosts || !deps.isReadOnly) return { error: tr('跨主机执行不可用') }
  const command = fleetCommandOf(args)
  if (!command) return { error: tr('run_on_hosts 缺少 command') }
  if (!deps.isReadOnly(command)) {
    return { error: tr('not_readonly: run_on_hosts 只允许只读命令（查看类：cat / ls / grep / df / ps / systemctl status / journalctl …；不能有写重定向、命令替换、sudo、删改类命令），「{command}」不是只读命令，整批未执行。需要改动请对单台主机用 exec_in_terminal（会走授权）', { command }) }
  }
  const all = deps.fleetHosts()
  const { hosts, unknown } = resolveFleetTargets((args as { targets?: unknown } | null)?.targets, all)
  if (unknown.length) {
    const groups = [...new Set(all.flatMap((h) => (h.group ? [h.group] : [])))]
    return { error: tr('host_not_found: 找不到 {names}（targets 填已保存主机的 id、分组名或主机名）。可用分组：{groups}；主机见系统提示「跨主机提问」段', { names: unknown.join(tr('、')), groups: groups.join(tr('、')) || tr('无') }) }
  }
  if (!hosts.length) return { error: tr('run_on_hosts 缺少 targets（主机 id 或分组名列表）') }
  if (hosts.length > FLEET_MAX_HOSTS) return { error: tr('一次最多 {max} 台主机，收到 {n} 台，请缩小范围', { max: FLEET_MAX_HOSTS, n: hosts.length }) }
  return { hosts, command }
}

/**
 * 跨主机提问：只读命令，每台目标主机（主机 id 即授权粒度）都要读取授权 + 命令规则。
 * 任一台拒 → 整批拒；任一台要问 → 合成一张卡（列出全部主机）问一次；全放行才放行。
 */
function decideFleet(deps: TerminalToolDeps, sessionId: string, args: unknown): Decision {
  const c = fleetCheck(deps, args)
  if ('error' in c) return { kind: 'deny', reason: c.error }
  const ds = c.hosts.map((h) => ({ h, d: deps.decide(sessionId, h.id, 'read', c.command) }))
  const denied = ds.filter((x) => x.d.kind === 'deny')
  if (denied.length) {
    const reasons = [...new Set(denied.map((x) => (x.d as { reason: string }).reason))]
    for (const { h } of denied) deps.audit({ sessionId, terminalId: '', hostKey: h.id, terminalTitle: h.label, command: c.command, decision: `deny:${reasons.join('; ')}` })
    return { kind: 'deny', reason: tr('permission_denied: 主机 {hosts} 无权执行（{reasons}），整批未执行', { hosts: denied.map((x) => x.h.label).join(tr('、')), reasons: reasons.join('; ') }) }
  }
  let reason: string | undefined
  for (const { d } of ds) if (d.kind === 'prompt' && (REASON_RANK[d.reason] ?? 0) >= (REASON_RANK[reason ?? ''] ?? 0)) reason = d.reason
  const rule = ds.find((x) => x.d.rule)?.d.rule
  return reason === undefined ? { kind: 'allow', ...ruleOf(rule) } : { kind: 'ask', reason, ...ruleOf(rule) }
}

/**
 * 授权决策：把 AuthRegistry 的三态翻成 dsh 的 PreToolDecision。
 * 纯函数（decide 本身无 IO），单独抽出来是为了脱离 dsh 运行时直接测。
 */
/** 跑 skill 自带脚本：授权粒度是「skill:<名字>」—— 同意一次，本会话该 skill 的所有脚本都不用再问 */
function decideSkillScript(deps: TerminalToolDeps, sessionId: string, args: unknown): Decision {
  const skill = String((args as { skill?: unknown })?.skill ?? '')
  if (!isSkillName(skill)) return { kind: 'deny', reason: tr('skill 名不合法：{name}', { name: skill || 'empty' }) }
  if (!deps.skillsRoot) return { kind: 'deny', reason: tr('当前环境没有接入 Skill 目录') }
  const key = `skill:${skill}`
  const d = deps.decide(sessionId, key, 'write')
  if (d.kind === 'allow') return { kind: 'allow', ...ruleOf(d.rule) }
  if (d.kind === 'deny') {
    deps.audit({ sessionId, terminalId: key, command: `skill ${skill} 的脚本`, decision: `deny:${d.reason}`, ...ruleOf(d.rule) })   // i18n-ignore 执行记录原文
    return { kind: 'deny', reason: `permission_denied: ${d.reason}` }
  }
  return { kind: 'ask', reason: d.reason, ...ruleOf(d.rule) }
}

export function decideFor(deps: TerminalToolDeps, sessionId: string, toolName: string, args: unknown): Decision {
  if (!NEEDS[toolName]) return { kind: 'allow' }               // 无需授权的工具
  if (toolName === 'run_skill_script') return decideSkillScript(deps, sessionId, args)
  if (toolName === 'exec_on_terminals') return decideMulti(deps, sessionId, args)
  if (toolName === 'run_on_hosts') return decideFleet(deps, sessionId, args)
  const needed0 = neededForCall(deps, toolName, args)
  // 应用自身配置 / 派子代理：授权粒度用伪主机键（app / subagent），不落到 local 上
  if (APP_TOOLS.has(toolName)) {
    const authKey = authKeyOf(toolName)
    const view = approvalView(deps, toolName, args)
    const d0 = deps.decide(sessionId, authKey, needed0)
    if (d0.kind === 'allow') return { kind: 'allow', ...ruleOf(d0.rule) }
    if (d0.kind === 'deny') {
      deps.audit({ sessionId, terminalId: authKey, command: view.command, decision: `deny:${d0.reason}`, ...ruleOf(d0.rule) })
      return { kind: 'deny', reason: `permission_denied: ${d0.reason}` }
    }
    return { kind: 'ask', reason: d0.reason, ...ruleOf(d0.rule) }
  }
  const needed = neededForCall(deps, toolName, args)
  const terminalId = terminalIdOf(args)
  if (!terminalId) {
    // 弱模型（GLM 5.3 实测）常漏这个必填参数：直接把当前可选的终端列出来，省它再猜一轮
    const opened = deps.terminals.list().slice(0, 8).map((t) => `${t.id} · ${t.title}`).join('、')   // i18n-ignore 列表分隔符（中文顿号）
    return {
      kind: 'deny',
      reason: tr('{tool} 缺少 terminal_id（必填）。当前打开的终端：{list}。补上后重新调用', {
        tool: toolName,
        list: opened || tr('（当前没有打开的终端，先用 create_terminal 开一个）'),
      }),
    }
  }
  // 终端不存在（常见：应用重启 / 跨版本升级后 id 变了，模型还拿着旧 id）：
  // 只有一个终端时自动对应到它（并告知模型）；多个候选不猜，把候选列出来让模型重选。
  // 关键：后续授权判定必须用真实 id（hostKey 从它算）——用未知 id 会回落 'local'，把 SSH 主机的授权当成本地给出去。
  const eff = effectiveTerminalId(deps, terminalId)
  if (!eff) {
    const opened = deps.terminals.list().slice(0, 8).map((t) => `${t.id} · ${t.title}`).join('、')   // i18n-ignore 列表分隔符（中文顿号）
    return {
      kind: 'deny',
      reason: tr('terminal_not_found: 终端 {id} 不存在（应用重启或升级后 id 会变）。当前打开的终端：{list}。选一个重新调用', {
        id: terminalId,
        list: opened || tr('（当前没有打开的终端，先用 create_terminal 开一个）'),
      }),
    }
  }
  const tid = eff.id
  const manual = manualOnlyDeny(deps, toolName, [tid])
  if (manual) return manual
  const rb = rollbackDeny(deps, toolName, args)
  if (rb) return rb
  const hostKey = deps.resolveHostKey(tid)
  const command = typeof (args as any)?.command === 'string' ? (args as any).command : undefined
  const d = deps.decide(sessionId, hostKey, needed, command)
  // 上传/下载能把文件送出/拉回，写入授权不够，每次都让用户确认（一次性，不升级）
  if (d.kind === 'allow' && ALWAYS_ASK.has(toolName)) return { kind: 'ask', reason: 'dangerous_command' }
  if (d.kind === 'allow') return { kind: 'allow', ...ruleOf(d.rule) }
  if (d.kind === 'deny') {
    deps.audit({ sessionId, terminalId: tid, command: describeCall(toolName, args), decision: `deny:${d.reason}`, ...ruleOf(d.rule) })
    return { kind: 'deny', reason: `permission_denied: ${d.reason}` }
  }
  return { kind: 'ask', reason: d.reason, ...ruleOf(d.rule) }
}

/**
 * 用户在授权卡上点了「允许」之后要做的事：危险命令是一次性放行不升级，其余落记录。
 * 与 MCP 版 McpBridge.guard 的后半段同语义。
 */
export function commitGrant(deps: TerminalToolDeps, sessionId: string, toolName: string, args: unknown, reason?: string, rule?: string): void {
  if (toolName === 'run_skill_script') {
    // 跑 skill 脚本不针对终端：授权键是 skill:<名字>（与 decideSkillScript 查的键一致）。
    // 不在这里落 grant，工具说明里「授权一次，这个 skill 的其它脚本都不用再问」就是空话；
    // 不写 audit，用户批过什么也就查不到了。
    const key = `skill:${String((args as { skill?: unknown })?.skill ?? '')}`
    if (reason !== 'dangerous_command') deps.grant(sessionId, key, 'write')
    deps.audit({ sessionId, terminalId: key, command: describeCall(toolName, args) ?? key, decision: `allow:${reason ?? 'user'}`, ...ruleOf(rule) })
    return
  }
  if (toolName === 'run_on_hosts') {
    // 只给当时确实要问的主机落读取授权（已放行的不动）
    const command = fleetCommandOf(args)
    for (const h of fleetTargetsOf(deps, args)) {
      if (reason !== 'dangerous_command' && deps.decide(sessionId, h.id, 'read', command).kind === 'prompt') deps.grant(sessionId, h.id, 'read')
      deps.audit({ sessionId, terminalId: '', hostKey: h.id, terminalTitle: h.label, command, decision: `allow:${reason ?? 'user'}`, ...ruleOf(rule) })
    }
    return
  }
  if (toolName === 'exec_on_terminals') {
    // 只给当时确实要问的主机落授权（已放行的不动，免得把被降级成只读的主机顺手升成写）；危险命令一次性放行
    const command = typeof (args as any)?.command === 'string' ? (args as any).command : undefined
    const needed = neededForCall(deps, 'exec_on_terminals', args)
    const granted = new Set<string>()
    for (const terminalId of terminalIdsOf(args) ?? []) {
      const hk = deps.resolveHostKey(terminalId)
      if (reason !== 'dangerous_command' && !granted.has(hk) && deps.decide(sessionId, hk, needed, command).kind === 'prompt') {
        granted.add(hk)
        deps.grant(sessionId, hk, needed)
      }
      deps.audit({ sessionId, terminalId, command, decision: `allow:${reason ?? 'user'}`, ...ruleOf(rule) })
    }
    return
  }
  // 应用自身配置 / 派子代理：伪主机键，没有 terminal_id 也要落授权与记录
  if (APP_TOOLS.has(toolName)) {
    const needed = neededForCall(deps, toolName, args)
    const authKey = authKeyOf(toolName)
    if (reason !== 'dangerous_command') deps.grant(sessionId, authKey, needed)
    deps.audit({ sessionId, terminalId: authKey, command: approvalView(deps, toolName, args).command, decision: `allow:${reason ?? 'user'}`, ...ruleOf(rule) })
    return
  }
  const terminalId = terminalIdOf(args)
  if (!NEEDS[toolName] || !terminalId) return
  const needed = neededForCall(deps, toolName, args)
  const hostKey = deps.resolveHostKey(terminalId)
  if (reason !== 'dangerous_command') deps.grant(sessionId, hostKey, needed)
  deps.audit({ sessionId, terminalId, command: describeCall(toolName, args), decision: `allow:${reason ?? 'user'}`, ...ruleOf(rule) })
}

// ── 多主机批量执行的结果整理 ─────────────────────────────
const MULTI_OUTPUT_TAIL = 4000

export interface MultiResult { terminal_id: string; title: string; host: string; exit_code: number; output: string; truncated: boolean; error?: string }

/** 按（退出码, 输出）把主机分组，组按首次出现排序；输出比较前去掉 \r 与首尾空白（各主机行尾习惯不同） */
export function groupSameOutput(rs: { terminal_id: string; exit_code: number; full: string }[]): string[][] {
  const groups = new Map<string, string[]>()
  for (const r of rs) {
    const k = `${r.exit_code}\0${r.full.replace(/\r/g, '').trim()}`
    groups.set(k, [...(groups.get(k) ?? []), r.terminal_id])
  }
  return [...groups.values()]
}

const str = (description: string) => ({ type: 'string' as const, required: true, description })
/**
 * terminal_id 的统一说明。
 * schema 里它本来就是 required，但弱模型（实测 GLM 5.3）经常整条漏传，
 * 所以描述里把「必填 + 长什么样 + 从哪拿」写死，不能只写「终端 id」四个字。
 */
const TID_DESC = '必填。终端 id，形如 term_3f2a；从系统提示的「当前终端」段取，不确定先调 list_terminals'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
const boolStr = (description: string) => ({ type: 'boolean' as const, description })
const textOut = { schema: { type: 'string' as const }, render: (_a: unknown, v: string) => [{ type: 'text' as const, text: v }] }

// 模型传进来的布尔值可能是字符串（"true" / "false"）：认不出就当没传（沿用原值）
const boolArg = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : undefined)

/** "KEY=VALUE" 每行一个 → 对象（模型爱用这种写法填 env / headers；空值也保留，交给占位逻辑） */
function parseKvLines(v: unknown): Record<string, string> | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined
  const out: Record<string, string> = {}
  for (const line of v.split(/\r?\n/)) {
    const s = line.trim()
    if (!s || s.startsWith('#')) continue
    const i = s.indexOf('=')
    const k = (i < 0 ? s : s.slice(0, i)).trim()
    if (!k) continue
    out[k] = i < 0 ? '' : s.slice(i + 1).trim()
  }
  return Object.keys(out).length ? out : undefined
}

/**
 * 工具定义表。工具体**不做鉴权**（网关已经把住），只管干活并把结果 JSON 化。
 * 返回的是 defineTool 的入参，由 install 时喂给 dsh；这样这层不依赖 dsh 运行时，可直接单测。
 */
export function terminalToolDefs(deps: TerminalToolDeps) {
  const sidOf = (exec: any): string => {
    const agentId = String(exec?.agent?.id ?? '')
    return deps.sessionIdOf?.(agentId) ?? agentId
  }
  // 授权卡上"拒绝并说明原因"是放行到这里再拒：dsh 的拒绝文案写死，带不了原因给模型
  const userOverride = (exec: any): UserOverride | undefined => {
    const o = deps.takeUserOverride?.(String(exec?.callId ?? ''))
    if (o?.deny !== undefined) throw new Error(tr('用户拒绝执行。原因：{reason}', { reason: o.deny }))
    if (o?.fail !== undefined) throw new Error(o.fail)
    return o
  }
  const withMeta = <T extends object>(terminalId: string, o: T) => ({ ...o, ...deps.hostMeta?.(terminalId) })
  // 有密钥要展开才带 wire（没有就按原样四个参数调，与密钥保险箱之前一致）
  // 每条命令挂一个「疑似卡在等输入」的兜底判定：规则识别不出时问一次模型（onStall 在 terminal-core 里保证最多一次）
  const probe = deps.probeWaitingInput
  const policy = deps.interactivePolicy
  const decide = deps.decideInput
  const capture = (exec: any, id: string, command: string, signal: AbortSignal | undefined, ms: number | undefined, wire?: { wire: string }) => {
    const sid = sidOf(exec)
    const onStall = probe
      ? async (tail: string) => ((await probe(tail, sid).catch(() => false)) ? 'waiting' as const : 'continue' as const)
      : undefined
    const pol = policy?.(sid) ?? 'abort'
    // 子代理旁边没有用户：等输入一律不交回（交出去没人敲答案，只会干等到超时）
    const noUser = deps.isSubagentSession?.(sid) === true
    // handoff：判定为等输入时不中止，把终端和命令留给用户（设置 → AI 里选）
    const handoff = pol === 'handoff' && !noUser
    // auto：判定为等输入后先问「该怎么答」，普通 y/n 自己答；答不了再保留现场交给用户
    const answerFor = pol === 'auto' && decide
      ? async (tail: string) => decide(tail, tail, sid).catch(() => undefined)
      : undefined
    // 三样都没有时保持原来的四参数调用（调用方/测试都按这个形状断言）
    if (!wire && !onStall && !handoff && !answerFor) return deps.terminals.execCapture(id, command, signal, ms)
    return deps.terminals.execCapture(id, command, signal, ms, {
      ...wire,
      ...(onStall ? { onStall } : {}),
      ...(handoff ? { handoff: true } : {}),
      ...(answerFor ? { answerFor } : {}),
      ...(noUser ? { noHandoff: true } : {}),
    })
  }
  // 后台任务的包装命令（mkdir / nohup / 轮询循环）不进用户终端：优先走旁路通道，没有再在终端里静默跑
  const bgRun = async (id: string, command: string, signal: AbortSignal | undefined, ms: number | undefined, wire?: { wire: string }, cwd = false) => {
    if (deps.sideExec) {
      try {
        const r = await deps.sideExec(id, wire?.wire ?? command, { timeoutMs: ms ?? 50_000, signal, cwd })
        if (r) return r
      } catch (e) {
        if (signal?.aborted) throw e
        deps.log?.('warn', '后台任务旁路通道不可用，改在终端里静默执行', { error: e instanceof Error ? e.message : String(e) })   // i18n-ignore 日志
      }
    }
    return deps.terminals.execCapture(id, command, signal, ms, { ...wire, silent: true })
  }
  const beforeChange = async (exec: any, tids: string[], command?: string) => { await deps.beforeChange?.(sidOf(exec), tids, command).catch(() => {}) }
  const optInt = (description: string) => ({ type: 'integer' as const, description })
  const optStr = (description: string) => ({ type: 'string' as const, description })
  // 不设 required：模型漏填也照常执行，只是授权卡上没有说明
  const explain = optStr('必填：一句通俗中文（≤60 字）说明这条命令做什么、有什么风险，显示在用户的授权卡上')   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
  const defs = [
    {
      name: 'list_terminals',
      description: '列出当前所有终端（id/标题/类型/状态）。该主机在记忆库里有记忆卡会带 memory（卡片标题；用到该主机后全文出现在系统提示「主机记忆库」段），'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '标了分级会带 env（prod=生产，写操作逐条确认），最近知道目录的会带 cwd（提示符上报 / 上次探测的缓存，可能不是最新；要精确再用 pwd）。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + 'manualOnly=true 的是用户的仅手动终端（PowerShell / cmd 等），不能在里面执行命令。无需授权。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {},
      output: textOut,
      async execute() {
        return JSON.stringify(deps.terminals.list().map((t) => {
          const cwd = deps.terminalCwd?.(t.id)
          return { ...withMeta(t.id, t), ...(cwd ? { cwd } : {}) }
        }))
      },
    },
    {
      name: 'read_terminal',
      description: '读取指定终端的当前屏幕快照。需该主机的读取授权。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: { terminal_id: str(TID_DESC) },   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      output: textOut,
      async execute(args: any, exec: any) {
        userOverride(exec)
        const snap = deps.terminals.readSnapshot(args.terminal_id, 200)
        deps.audit({ sessionId: sidOf(exec), terminalId: args.terminal_id, decision: 'read_allowed' })
        return snap
      },
    },
    {
      // 命令停在等输入时（尤其「保留现场」模式下用户答了之后），把答案送进那个终端。
      // 只接受简短答案：长文本、含管道 / 分号 / 重定向的一律拒绝 —— 否则等于绕过 exec_in_terminal 直接执行命令。
      name: 'send_terminal_input',
      description: '往终端发一行输入（回车结束），用来回答命令的提问，例如发 y 表示继续。不会执行新命令；只接受简短答案（≤60 字符、不含换行与 ; | & $ ` < > ( ) { }）。需该主机的写入授权。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        terminal_id: str(TID_DESC),
        text: str('要输入的文本（一行；空字符串表示只按一下回车）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
      output: textOut,
      async execute(args: any, exec: any) {
        userOverride(exec)
        const text = String(args.text ?? '')
        if (text.length > 60 || /[\r\n;|&$`<>(){}]/.test(text)) {
          throw new Error('send_terminal_input 只接受简短答案（≤60 字符，不含换行、; | & $ ` < > ( ) { }）；要执行命令请用 exec_in_terminal')   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        }
        if (!deps.terminals.write) throw new Error('当前终端不支持发送输入')   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        deps.terminals.write(args.terminal_id, `${text}\r`, { noHistory: true })
        deps.audit({ sessionId: sidOf(exec), terminalId: args.terminal_id, decision: 'write_allowed' })
        return `已向终端输入：${text === '' ? '（回车）' : text}`   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
    },
    {
      name: 'run_skill_script',
      description: '运行某个 Skill 自带的脚本（只允许 <skill>/scripts/ 下的文件）。授权按 skill 走：同一会话里授权一次，这个 skill 的其它脚本都不用再问。只能「脚本 + 参数」，不支持管道 / 重定向 / 串联 —— 那些写法用 exec_in_terminal。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        skill: str('Skill 名，与它 SKILL.md 里 frontmatter 的 name 一致'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        script: str('scripts/ 目录下的文件名，如 check.sh（.sh 用 bash、.js/.mjs 用 node、.py 用 python）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        args: { type: 'array' as const, items: { type: 'string' as const }, description: '参数列表：一个元素一个参数，不要把选项和它的值写在一起' },   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        cwd: { type: 'string' as const, description: '工作目录（可选，默认应用当前目录）' },   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        timeout_sec: { type: 'number' as const, description: '超时秒数（可选，默认 60，最大 600）' },   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
      output: textOut,
      async execute(args: any, exec: any) {
        userOverride(exec)
        const skill = String(args.skill ?? '')
        const script = String(args.script ?? '')
        if (!isSkillName(skill)) throw new Error(`skill 名不合法：${skill}`)   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        if (!/^[A-Za-z0-9._-]+$/.test(script) || script.includes('..')) throw new Error(`脚本名不合法：${script}`)   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        if (!deps.skillsRoot) throw new Error('当前环境没有接入 Skill 目录')   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        const dir = join(deps.skillsRoot, skill, 'scripts')
        const full = join(dir, script)
        if (!existsSync(full)) throw new Error(`skill ${skill} 下没有 scripts/${script}`)   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        // 防符号链接穿越：解析后的真实路径必须仍在 scripts/ 里。
        // realpath 对不存在的目录 / 断链会抛 ENOENT，先兜成看得懂的提示，别把裸错误丢给模型
        let realDir: string
        let real: string
        try {
          realDir = realpathSync(dir)
          real = realpathSync(full)
        } catch { throw new Error(`skill ${skill} 下没有可用的 scripts 目录`) }   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        if (!real.startsWith(realDir + sep)) throw new Error('只能运行 scripts/ 目录下的脚本')   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        const ext = extname(script).toLowerCase()
        const interp = ext === '.sh' ? 'bash' : ext === '.js' || ext === '.mjs' ? 'node' : ext === '.py' ? 'python' : undefined
        if (!interp) throw new Error(`不支持的脚本类型：${ext || '（无扩展名）'}（只支持 .sh / .js / .mjs / .py）`)   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        const argv = Array.isArray(args.args) ? (args.args as unknown[]).map((x) => String(x)) : []
        const ms = clampInt(args.timeout_sec, 5, 600, 60) * 1000
        const cwd = typeof args.cwd === 'string' && args.cwd ? args.cwd : undefined
        const run = promisify(execFile)
        // 超长输出截断时要说一声，别让模型以为脚本只输出了这么点
        const cap = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n…已截断（原始 ${s.length} 字符）` : s)   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        const audit = (decision: string) => deps.audit({ sessionId: sidOf(exec), terminalId: `skill:${skill}`, command: `${skill}/scripts/${script}`, decision })
        try {
          const r = await run(interp, [real, ...argv], { cwd, timeout: ms, maxBuffer: 8 * 1024 * 1024 }) as { stdout: string; stderr: string }
          audit('exec_allowed')
          return `skill ${skill} 的 scripts/${script} 跑完了（退出码 0）\n\n${cap(r.stdout, 20_000)}${r.stderr ? `\n\n[stderr]\n${cap(r.stderr, 4_000)}` : ''}`   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        } catch (e) {
          const err = e as { code?: number | string; stdout?: string; stderr?: string; message?: string; killed?: boolean }
          if (err.killed) {   // 超时也留一条记录（之前这条路径什么都不写）
            audit('exec_timeout')
            throw new Error(`skill ${skill} 的 scripts/${script} 超时（${ms / 1000} 秒）`, { cause: e })   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
          }
          audit('exec_failed')
          return `skill ${skill} 的 scripts/${script} 失败（退出码 ${err.code ?? '?'}）\n\n${cap(String(err.stdout ?? ''), 20_000)}${err.stderr ? `\n\n[stderr]\n${cap(String(err.stderr), 4_000)}` : ''}`   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        }
      },
    },
    {
      name: 'exec_in_terminal',
      description: '在指定终端执行一条命令，返回输出与退出码。只读命令需该主机的读取授权，写命令需写入授权；危险命令会二次确认。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '多台终端要执行同一条命令时用 exec_on_terminals（合并成一张授权卡），不要逐台调用 exec_in_terminal。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '同一终端是串行的：一次只发一条，多条命令请用 && 或 ; 串成一条。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '有执行超时上限：可能跑很久的命令（编译/安装/迁移/大文件下载/长时间脚本）改用 start_background。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '务必填 explain（给用户看的命令说明）。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + 'terminal_id 必填（漏填会被直接拒绝）：从系统提示的「当前终端」段取现成的 id，别用对话里出现过的旧 id（应用重启后会变）。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '变更类命令（改配置/启停服务/装删包/移动删除文件等）必须同时填 rollback（回滚命令）与 rollback_note（回滚说明），无法回滚的在 rollback_note 写明「不可回滚」及原因；生产主机上缺少会被拒绝。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        terminal_id: str(TID_DESC), command: str('要执行的命令'), explain,   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        rollback: optStr('变更类命令必填：撤销本次改动的回滚命令（可多行），用户可在执行记录里一键执行；只读命令不填'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        rollback_note: optStr('回滚说明：为什么这样回滚 / 注意事项；无法回滚时写「不可回滚」及原因'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
      output: textOut,
      async execute(args: any, exec: any) {
        const o = userOverride(exec)
        const edited = o?.command
        const command = edited ?? args.command
        // 失效 id 在这里换成真实终端（授权判定那一步已经拦过并做过同样的对应）
        const eff = effectiveTerminalId(deps, args.terminal_id)
        const tid = eff?.id ?? args.terminal_id
        const staleNote = eff?.stale
          ? tr('你给的终端 id {old} 已失效（应用重启或升级后 id 会变），已自动对应到当前唯一终端 {id}（{title}）', {
            old: args.terminal_id, id: tid, title: deps.terminals.list().find((t) => t.id === tid)?.title ?? '',
          })
          : ''
        const wire = wireOf(deps.secretVault, tid, command)   // 范围不符抛错（用户在授权卡上改出来的引用也要查）
        await beforeChange(exec, [tid], command)
        const r = await capture(exec, tid, command, exec?.signal, deps.execTimeoutMs?.(), wire)
        const callId = exec?.callId === undefined ? undefined : String(exec.callId)
        deps.audit({
          sessionId: sidOf(exec), terminalId: tid, command,
          decision: r.needsInput ? 'abort:needs_input' : edited ? 'exec_allowed:edited' : 'exec_allowed', exitCode: r.exitCode, truncated: r.truncated, ...ruleOf(o?.rule),
          ...rollbackOf(args), ...(callId ? { callId } : {}), ...(o?.review ? { review: o.review } : {}),
        })
        // 停在等输入：已经发过 Ctrl-C 中止。把「它在等什么」原样交给模型，由它决定换写法 / 问用户 / 交回用户手动跑
        if (r.needsInput) {
          return JSON.stringify({
            output: r.output, exit_code: r.exitCode, truncated: true,
            needs_input: r.needsInput,
            ...(r.handedOff ? { handed_off: true } : {}),
            note: [staleNote, autoNote(r.autoAnswered), r.handedOff ? handoffNote(r.needsInput) : needsInputNote(r.needsInput)].filter(Boolean).join('\n'),
          })
        }
        const notes = [
          ...(edited ? ['用户在授权时修改了命令，实际执行的是 executed_command'] : []),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
          ...(staleNote ? [staleNote] : []),
        ]
        return JSON.stringify({
          ...(notes.length ? { note: notes.join('；') } : {}),   // i18n-ignore 列表分隔符（中文分号）
          ...(edited ? { executed_command: edited } : {}),
          output: r.output, exit_code: r.exitCode, truncated: !!r.truncated,
        })
      },
    },
    {
      name: 'exec_on_terminals',
      description: `在多台主机（${MULTI_MIN}–${MULTI_MAX} 个终端）上并行执行同一条命令并汇总结果，用于批量巡检/对比配置与版本。`   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '返回每台的退出码与输出末尾，summary.same_output_groups 把输出完全相同的终端归为一组（只有一组=各台一致），failed 列出退出码非 0 的终端。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '只读命令按读取、写命令按写入，每台目标主机的授权合并成一张卡；危险命令会二次确认。只适合快速返回的命令，长任务请逐台用 start_background。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '务必填 explain（给用户看的命令说明）。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        terminal_ids: {
          type: 'array' as const, required: true as const, items: { type: 'string' as const },
          description: `必填。目标终端 id 列表（${MULTI_MIN}–${MULTI_MAX} 个，不同终端），从系统提示的「当前终端」段取，不确定先调 list_terminals`,   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        },
        command: str('要在每台上执行的命令'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        explain,
      },
      output: textOut,
      async execute(args: any, exec: any) {
        const rule = userOverride(exec)?.rule
        const ids = terminalIdsOf(args) ?? []
        if (ids.length < MULTI_MIN || ids.length > MULTI_MAX) throw new Error(tr('terminal_ids 需要 {min}–{max} 个不同终端', { min: MULTI_MIN, max: MULTI_MAX }))
        const command = String(args.command ?? '')
        const titles = new Map(deps.terminals.list().map((t) => [t.id, t.title]))
        const sessionId = sidOf(exec)
        const timeoutMs = deps.execTimeoutMs?.()
        await beforeChange(exec, ids, command)
        // 并行跑；单台失败（断线/超时）不影响其他台，记成该台的错误
        const runs = await Promise.all(ids.map(async (id) => {
          const base = { terminal_id: id, title: titles.get(id) ?? id, host: deps.resolveHostKey(id) }
          try {
            const r = await capture(exec, id, command, exec?.signal, timeoutMs, wireOf(deps.secretVault, id, command))
            deps.audit({ sessionId, terminalId: id, command, decision: 'exec_allowed:multi', exitCode: r.exitCode, truncated: r.truncated, ...ruleOf(rule) })
            // 先回写再截末尾：免得密钥被截成半截留在开头
            return { ...base, exit_code: r.exitCode, full: deps.secretVault ? deps.secretVault.mask(r.output) : r.output, truncated: !!r.truncated }
          } catch (e) {
            const error = e instanceof Error ? e.message : String(e)
            deps.audit({ sessionId, terminalId: id, command, decision: `exec_failed:multi:${error.slice(0, 100)}` })
            return { ...base, exit_code: -1, full: '', truncated: false, error }
          }
        }))
        if (exec?.signal?.aborted) throw new Error('aborted')
        const results: MultiResult[] = runs.map(({ full, ...r }) => ({
          ...r,
          output: full.length > MULTI_OUTPUT_TAIL ? full.slice(-MULTI_OUTPUT_TAIL) : full,
          truncated: r.truncated || full.length > MULTI_OUTPUT_TAIL,
        }))
        return JSON.stringify({
          results,
          summary: {
            same_output_groups: groupSameOutput(runs),
            failed: runs.filter((r) => r.exit_code !== 0).map((r) => r.terminal_id),
          },
        })
      },
    },
    {
      name: 'start_background',
      description: '在指定终端把一条命令放到后台运行并立即返回 job_id（输出写入日志文件）。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + 'exec_in_terminal 有执行超时上限，凡是可能超时的任务（编译/安装/迁移/大文件下载/长时间脚本）都用本工具启动，'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '结果用 check_background 查（状态 + 日志末尾 80 行）；'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '**起好就不用守着**：想给它一个镜头就调一次 check_background（wait_seconds ≤ 60）；还没结束就结束这一轮，如实说「在后台跑，完成会自动通知」——任务结束时会有人把结果推给你，不必自己 wait + check 循环。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '不要用 sleep 循环空等，也不要自己在 exec_in_terminal 里用 nohup / & / setsid 放后台。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '任务在独立通道里启动（不显示在用户终端里），工作目录同该终端的当前目录，但不继承终端里临时 export 的变量 / 激活的虚拟环境，需要时写进命令（如 source venv/bin/activate && …）。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '需该主机的写入授权；危险命令会二次确认。务必填 explain（给用户看的命令说明）。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: { terminal_id: str(TID_DESC), command: str('要在后台执行的命令（可用 && 串多条）'), explain },   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      output: textOut,
      async execute(args: any, exec: any) {
        const o = userOverride(exec)
        const edited = o?.command
        const command = edited ?? args.command
        const jobId = newJobId()
        // 先展开再包装：明文在包装命令的单引号里也按同一套规则转义
        const wire = wireOf(deps.secretVault, args.terminal_id, command, (c) => buildStartBackgroundCommand(jobId, c))
        await beforeChange(exec, [args.terminal_id], command)
        const r = await bgRun(args.terminal_id, buildStartBackgroundCommand(jobId, command), exec?.signal, deps.execTimeoutMs?.(), wire, true)
        const pid = parseStartBackgroundOutput(r.output)
        deps.audit({
          sessionId: sidOf(exec), terminalId: args.terminal_id, command,
          decision: edited ? 'background_started:edited' : 'background_started', exitCode: r.exitCode, ...ruleOf(o?.rule),
        })
        if (pid === undefined) throw new Error(tr('后台任务启动失败（exit {code}）：{output}', { code: r.exitCode, output: r.output }))
        // 交给宿主侧观察者：跑完由它叫醒模型，模型不用自己轮询（见 bgWatch.ts）
        deps.onBgStarted?.({ jobId, sessionId: sidOf(exec), terminalId: args.terminal_id, command })
        return JSON.stringify({
          ...(edited ? { note: '用户在授权时修改了命令，实际执行的是 executed_command', executed_command: edited } : {}),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
          job_id: jobId, pid, log_file: `${JOB_DIR}/${jobId}.log`,
        })
      },
    },
    {
      name: 'check_background',
      description: '查询后台任务：start_background 起的命令（status=running/finished/cancelled/unknown，finished 时带 exit_code 与日志末尾 80 行），'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '或 spawn_subagent 派出的后台子代理（status=running/done/blocked/failed，带最近一步与总结）。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '会先在远端等命令任务结束最多 wait_seconds 秒（默认 30，任务结束立即返回），**只等一次**：没等到就别连珠炮式轮询'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '（每次都是完整请求，历史里全是没有信息量的记录），结束这一轮说明「在后台跑，完成会自动通知」即可。需该主机的读取授权。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '命令任务须在启动该任务的同一主机的终端上查询（terminal_id 必填）；子代理任务不需要终端，terminal_id 可省略。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        terminal_id: optStr(`${TID_DESC}；命令任务必填（要与启动时同一主机），子代理任务可省略`),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        job_id: str('start_background 或 spawn_subagent 返回的 job_id'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        wait_seconds: optInt('最多等待任务结束的秒数，默认 30（受命令超时限制，会自动收紧；仅对命令任务生效）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
      output: textOut,
      async execute(args: any, exec: any) {
        if (!isJobId(args.job_id)) throw new Error(tr('非法 job_id：{id}（应为 16 位 hex）', { id: String(args.job_id) }))
        userOverride(exec)
        // 后台子代理没有终端：先在内存表里查，命中就直接返回状态
        const agentJob = deps.checkAgentJob?.(args.job_id)
        if (agentJob) {
          deps.audit({ sessionId: sidOf(exec), terminalId: 'local', command: `check_background ${args.job_id}（子代理）`, decision: 'read_allowed' })   // i18n-ignore 执行记录文案
          return JSON.stringify(agentJob)
        }
        if (!args.terminal_id) throw new Error(tr('查后台命令要提供 terminal_id；子代理任务不需要'))
        // 等待不能超过本次命令的超时（留 10 秒余量），否则命令被截断、拿不到状态
        const timeoutMs = deps.execTimeoutMs?.()
        const cap = Math.max(0, Math.floor((timeoutMs ?? 50_000) / 1000) - 10)
        const waitSec = Math.min(Number.isFinite(Number(args.wait_seconds)) ? Number(args.wait_seconds) : 30, cap)
        const r = await bgRun(args.terminal_id, buildCheckBackgroundCommand(args.job_id, 80, waitSec), exec?.signal, timeoutMs)
        deps.audit({ sessionId: sidOf(exec), terminalId: args.terminal_id, command: `check_background ${args.job_id}`, decision: 'read_allowed' })
        // 记下「模型刚自己查过」：观察者据此去重，避免同一条结果再通知一遍
        deps.onBgChecked?.({ jobId: args.job_id, sessionId: sidOf(exec) })
        return JSON.stringify(parseCheckBackgroundOutput(args.job_id, r.output))
      },
    },
    {
      name: 'wait',
      description: '原地等待指定秒数（1–300）再继续。用于需要时间生效的场景：重启服务后等它起来、等部署/DNS/缓存生效、'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '两次检查之间留间隔。不占用终端、无需授权；用户点停止会立即结束。不要用 exec_in_terminal 跑 sleep 来等。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '查后台任务直接用 check_background（它自带等待）。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        seconds: { type: 'integer' as const, required: true, description: '等待秒数，1–300' },   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        reason: optStr('为什么等（显示给用户看）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
      output: textOut,
      async execute(args: any, exec: any) {
        const sec = Math.min(300, Math.max(1, Math.floor(Number(args.seconds) || 0)))
        await abortableSleep(sec * 1000, exec?.signal)
        return JSON.stringify({ waited_seconds: sec })
      },
    },
    {
      name: 'create_terminal',
      description: '新开一个终端。type=local 开本地（自动 cd 到会话工作目录）；type=ssh 需传 hostId 开远程。返回新终端 id。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        type: { type: 'string' as const, required: true, description: 'local 或 ssh' },   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        hostId: { type: 'string' as const, description: 'type=ssh 时必填，已保存主机的 id' },   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
      output: textOut,
      async execute(args: any, exec: any) {
        const sessionId = sidOf(exec)
        if (args.type === 'ssh') {
          if (!args.hostId) throw new Error(tr('type=ssh 需提供 hostId（已保存的 SSH 主机 id）'))
          if (!deps.createSshTerminal) throw new Error(tr('SSH 终端创建不可用'))
          const r = await deps.createSshTerminal(sessionId, args.hostId)
          return JSON.stringify(withMeta(r.terminalId, { ok: true, ...r }))
        }
        if (!deps.createLocalTerminal) throw new Error(tr('本地终端创建不可用'))
        const r = await deps.createLocalTerminal(sessionId)
        return JSON.stringify(withMeta(r.terminalId, { ok: true, ...r }))
      },
    },
    {
      name: 'propose_host_memory',
      description: '提议把一条【长期有效】的知识保存到记忆库（新增一张记忆卡，或带 card_id 更新已有卡片）。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '排障中发现服务部署路径、配置/日志位置、启停/重启方式、踩过的坑时主动调用。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '不会直接写入：用户在对话里看到卡片预览、可修改，点「保存」才写入。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '一事一卡，标题简短；只记稳定、可复用、非敏感的事实，绝不包含密码、密钥、token、连接串；系统提示「主机记忆库」里已有的不要重复新建，要更正就带 card_id 更新。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + 'scope=host（缺省）时用 terminal_id（该终端所在主机）或 host_id 指定主机；scope=group 给 group（分组名）；scope=project 存进当前会话所属项目（该项目所有会话共享，不需要传 id）；scope=global 对所有主机通用。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        scope: optStr('host（缺省）/ group / project / global'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        terminal_id: optStr('scope=host：终端 id（取其所在主机），与 host_id 二选一'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        host_id: optStr('scope=host：已保存主机 id（本机为 local），与 terminal_id 二选一'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        group: optStr('scope=group：分组名'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        card_id: optStr('更新已有卡片时填它的 id（系统提示「主机记忆库」里方括号中的那个）；新建不填'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        title: str('卡片标题，简短（如「nginx 日志位置」）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        content: str('卡片内容（Markdown），简洁、可直接照做'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        category: optStr(`分类：${MEMORY_CATEGORIES.map((c) => `${c.id}=${c.label}`).join(' / ')}（缺省 other）`),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
      output: textOut,
      async execute(args: any, exec: any) {
        if (!deps.proposeMemory) throw new Error(tr('记忆库不可用'))
        const title = String(args.title ?? '').trim()
        const content = String(args.content ?? '').trim()
        if (!title || !content) throw new Error(tr('title 与 content 不能为空'))
        const scope = args.scope === 'group' || args.scope === 'global' || args.scope === 'project' ? args.scope : args.scope === 'host' || args.terminal_id || args.host_id ? 'host' : undefined
        let target: string | undefined
        if (scope === 'project') {
          // 项目 id 由主进程按当前会话所属项目补齐（AI 不需要也不该知道）
        } else if (scope === 'host') {
          if (args.host_id) target = String(args.host_id)
          else if (args.terminal_id) {
            // resolveHostKey 对未知终端回落 'local'，不先校验会把知识错记到本机上
            if (!deps.terminals.list().some((t) => t.id === args.terminal_id)) throw new Error(tr('终端不存在：{id}', { id: String(args.terminal_id) }))
            target = deps.resolveHostKey(args.terminal_id)
          } else throw new Error(tr('scope=host 需提供 terminal_id 或 host_id'))
        } else if (scope === 'group') {
          target = String(args.group ?? '').trim()
          if (!target) throw new Error(tr('scope=group 需提供 group（分组名）'))
        }
        const cardId = typeof args.card_id === 'string' && args.card_id.trim() ? args.card_id.trim() : undefined
        if (!scope && !cardId) throw new Error(tr('需指定归属：terminal_id / host_id（主机）、scope=group + group、或 scope=global'))
        const { targetLabel } = deps.proposeMemory(sidOf(exec), {
          ...(cardId ? { cardId } : {}), ...(scope ? { scope, target: target ?? '' } : {}), title, content, category: args.category,
        })
        return JSON.stringify({ ok: true, target: targetLabel, status: '已提交给用户确认，保存与否由用户决定，无需等待或重复提议' })   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
    },
    // 快速命令 / 运维手册提议：只校验规整、不落盘。对话里按工具入参出可编辑预览卡，用户点「保存」才写入（同记忆卡）
    {
      name: 'propose_quick_commands',
      description: '提议把一组命令存成终端底部的「快速命令」（一个命令组 + 若干条按钮）。用户说「把刚才这套检查存成快速命令」时调用。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '不会直接写入：对话里出可编辑的预览卡，用户点「保存」才写入。命令要可直接在终端执行、只放稳定可复用的；绝不包含密码、密钥、token。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        set_name: str('命令组名，简短（如「nginx 检查」）；与已有组同名时追加到该组'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        commands: {
          type: 'array' as const, required: true as const, description: '命令列表（1–30 条）',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
          items: { type: 'object' as const, additionalProperties: true, properties: { name: str('按钮名，简短'), command: str('要发进终端的命令'), description: optStr('一句话说明（可选）') } },   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        },
      },
      output: textOut,
      async execute(args: any) {
        const p = normalizeQuickProposal(args)
        return JSON.stringify({ ok: true, set_name: p.setName, count: p.commands.length, status: '已提交给用户确认（对话里的预览卡），保存与否由用户决定，无需等待或重复提议' })   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
    },
    {
      name: 'propose_runbook',
      description: '提议把一套操作沉淀成「运维手册」（标题、说明、按顺序的步骤、参数）。用户说「把刚才这套检查存成手册」时调用。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '会变的值（主机、IP、路径、服务名）提成参数，命令里用双花括号包住参数名。只读步骤 kind=check，改动系统的 kind=change。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '不会直接写入：对话里出可编辑的预览卡，用户点「保存」才写入；绝不包含密码、密钥、token。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        title: str('手册标题，简短（如「nginx 502 排查」）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        description: optStr('说明：什么时候用（可选）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        steps: {
          type: 'array' as const, required: true as const, description: '步骤（按执行顺序）',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
          items: { type: 'object' as const, additionalProperties: true, properties: { title: str('步骤标题'), command: optStr('命令（可选，可含参数占位）'), expect: optStr('预期结果（可选）'), kind: optStr('check（只读）或 change（改动）') } },   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        },
        params: {
          type: 'array' as const, description: '参数（可选；步骤里用到但没列出的会自动补上）',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
          items: { type: 'object' as const, additionalProperties: true, properties: { name: str('参数名（与命令里占位一致）'), label: optStr('显示名'), default: optStr('默认值') } },   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        },
      },
      output: textOut,
      async execute(args: any) {
        const r = runbookFromProposal(args)
        return JSON.stringify({ ok: true, title: r.name, steps: r.steps.length, params: r.params.map((p) => p.name), status: '已提交给用户确认（对话里的预览卡），保存与否由用户决定，无需等待或重复提议' })   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
    },
    {
      name: 'run_on_hosts',
      description: '跨主机提问：在多台已保存主机上并行执行同一条【只读】命令（每台独立通道，不占用、不需要打开终端），'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '返回每台的状态、退出码、输出（每台取末尾）、耗时、失败原因，summary 给出成功数、失败主机和输出完全相同的分组。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '用户问「哪些机器…」「所有机器的…」「对比各台…」时用它。targets 填主机 id 或分组名（见系统提示「跨主机提问」段）。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '只允许只读命令（查看类），非只读直接拒绝；需每台主机的读取授权（合并成一张授权卡）。务必填 explain。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        targets: {
          type: 'array' as const, required: true as const, items: { type: 'string' as const },
          description: '目标：主机 id 或分组名（可混填），如 ["web"] 或 ["host_a","host_b"]',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        },
        command: str('要在每台上执行的只读命令'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        timeout: optInt(`每台超时秒数，默认 ${FLEET_DEFAULT_TIMEOUT_SEC}，最大 ${FLEET_MAX_TIMEOUT_SEC}`),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        explain,
      },
      output: textOut,
      async execute(args: any, exec: any) {
        const rule = userOverride(exec)?.rule
        const c = fleetCheck(deps, args)
        if ('error' in c) throw new Error(c.error)
        const sec = clampInt(Number(args.timeout), 1, FLEET_MAX_TIMEOUT_SEC, FLEET_DEFAULT_TIMEOUT_SEC)
        const sessionId = sidOf(exec)
        const rows = await deps.runOnHosts!(c.hosts, c.command, sec * 1000, exec?.signal, sessionId)
        // 命令确实发出去了的才记执行记录（连接失败 / 没起就取消的不记；执行到一半被中止的带输出，要记）
        for (const r of rows) {
          if (r.status !== 'ok' && r.status !== 'fail' && r.status !== 'timeout' && !(r.status === 'canceled' && r.executed)) continue
          deps.audit({ sessionId, terminalId: '', hostKey: r.host_id, terminalTitle: r.label, command: c.command, decision: FLEET_DECISION,
            ...(typeof r.exit_code === 'number' ? { exitCode: r.exit_code } : {}), ...(r.truncated || r.status === 'timeout' ? { truncated: true } : {}), ...ruleOf(rule) })
        }
        if (exec?.signal?.aborted) throw new Error('aborted')
        return JSON.stringify({ command: c.command, results: rows, summary: summarizeFleet(rows) })
      },
    },
    {
      name: 'upload_file',
      description: '把【本地文件】上传到 SSH 主机（复用应用的加密传输）。上传动作【必须用本工具】，'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '禁止用 exec_in_terminal 跑 scp/rsync/sftp/base64/cat>file 自行上传。需目标主机的写入授权。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        local_path: str('运行本应用那台机器上的文件绝对路径'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        terminal_id: str(`${TID_DESC}；必须是 SSH 终端（连到已保存的主机）`),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        target_dir: str('服务器上的目标目录，不存在会自动创建'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
      output: textOut,
      async execute(args: any, exec: any) {
        if (!deps.uploadFile) throw new Error(tr('文件上传不可用'))
        userOverride(exec)
        await beforeChange(exec, [args.terminal_id])
        const r = await deps.uploadFile(args.local_path, args.terminal_id, args.target_dir)
        deps.audit({
          sessionId: sidOf(exec), terminalId: args.terminal_id,
          command: `upload ${args.local_path} → ${args.target_dir}`, decision: 'upload_allowed',
        })
        return JSON.stringify({ ok: true, host: r.host, target_dir: args.target_dir, encrypted: r.encrypted })
      },
    },
    {
      name: 'read_file',
      description: '读取终端所在主机（本地或 SSH）上的文本文件，可指定行号区间（1 起，含两端）；单次最多 2000 行，'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '截断时 truncated=true，用 start_line=end_line+1 续读。看文件内容请用本工具，不要在终端里 cat。需该主机的读取授权。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        terminal_id: str(TID_DESC),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        path: str('文件绝对路径（远程可用 ~/ 开头）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        start_line: optInt('起始行号，缺省 1'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        end_line: optInt('结束行号，缺省到文件末尾'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
      output: textOut,
      async execute(args: any, exec: any) {
        if (!deps.readFile) throw new Error(tr('文件读写不可用'))
        userOverride(exec)
        const text = await deps.readFile(args.terminal_id, args.path)
        if (text === undefined) throw new Error(tr('文件不存在：{path}', { path: String(args.path) }))
        assertText(text, args.path)
        deps.audit({ sessionId: sidOf(exec), terminalId: args.terminal_id, command: tr('读取 {path}', { path: String(args.path) }), decision: 'read_allowed' })
        return JSON.stringify({ path: args.path, ...sliceLines(text, args.start_line, args.end_line) })
      },
    },
    {
      name: 'write_file',
      description: '修改或新建终端所在主机（本地或 SSH）上的文本文件。判据只有一条：**有 old_text 就按局部替换处理，没有 old_text 就是整文件覆盖**；用不到的字段请直接省略，不要传空字符串；'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + 'old_text=要被替换的原文片段（须逐字一致、在文件中唯一出现，改局部首选）；new_text=替换成的新片段，省略表示删除这一段（缺失时也可用 content 代替）。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '父目录不存在会自动创建，**不要先跑 mkdir、也不要拆成「mkdir + 写文件」两步**（那样用户要点两次授权卡）。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '首次写入该主机、或会话为「确认」档 / 生产主机时会把 diff 给用户确认；覆盖前自动备份原文件，用户可在执行记录里一键还原。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '改文件请用本工具，不要在终端里用 sed -i / echo > / cat <<EOF 改。需该主机的写入授权。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + 'terminal_id 必填（漏填会被直接拒绝）：从系统提示的「当前终端」段取现成的 id，别用对话里出现过的旧 id（应用重启后会变）。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        terminal_id: str(TID_DESC),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        path: str('文件绝对路径（远程可用 ~/ 开头）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        content: optStr('整文件新内容：没有 old_text 时必填（新建或整体重写）；给了 old_text 但没给 new_text 时也可代替替换内容'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        old_text: optStr('要被替换的原文片段（须在文件中唯一出现）。给了它就按局部替换处理'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        new_text: optStr('替换成的新片段；省略或空串表示删除 old_text 这一段'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
      output: textOut,
      async execute(args: any, exec: any) {
        const o = userOverride(exec)
        const plan = await planWrite(deps, args)
        // 授权卡上展示的是当时的原文；之后文件又被改过就不写，免得用户批的 diff 和实际写的不一致
        if (o && 'base' in o && o.base !== (plan.old ?? null)) throw new Error(tr('文件在授权后被改动过，未写入；请重新 read_file 后再改'))
        await beforeChange(exec, [args.terminal_id])
        const r = await deps.writeFile!(args.terminal_id, args.path, plan.next)
        deps.audit({
          sessionId: sidOf(exec), terminalId: args.terminal_id, command: tr('写入 {path}', { path: r.path }),
          decision: 'write_allowed', filePath: r.path, backupPath: r.backupPath,
          created: plan.old === undefined, ...(r.hash ? { afterHash: r.hash } : {}),
          ...ruleOf(o?.rule),   // 执行记录注明按哪条规则 / 哪个执行模式放行
        })
        // diff 随结果回给 UI（工具卡展开可看改了什么，免弹卡时也看得到）；截断控制进模型的长度
        const diff = truncateLines(unifiedDiff(plan.old ?? '', plan.next, r.path), DIFF_MAX_LINES)
        // 结果里讲清楚这次实际用的是哪种方式（模型下一轮据此判断，不用靠猜）
        const mode: EditMode = plan.old === undefined ? 'create' : editModeOf(args)
        const n = (s: string) => s.split('\n').length
        const summary = mode === 'create'
          ? tr('已新建文件（{n} 行）', { n: n(plan.next) })
          : mode === 'overwrite'
            ? tr('已整文件重写（{before} 行 → {after} 行）', { before: n(plan.old ?? ''), after: n(plan.next) })
            : tr('已替换 1 处片段（{before} 行 → {after} 行）', { before: n(plan.old ?? ''), after: n(plan.next) })
        return JSON.stringify({ ok: true, mode, summary, path: r.path, created: plan.old === undefined, ...(r.backupPath ? { backup_path: r.backupPath } : {}), diff })
      },
    },
    {
      name: 'download_file',
      description: '把 SSH 主机上的单个文件下载到本机（~/Downloads/lingshell/ 下，重名自动加时间前缀），返回本地路径。'   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        + '下载请用本工具，不要在终端里跑 scp/sftp/base64。每次都需用户确认。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        terminal_id: str(`${TID_DESC}；必须是 SSH 终端、且是已保存的主机`),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        path: str('远程文件绝对路径'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
      output: textOut,
      async execute(args: any, exec: any) {
        if (!deps.downloadFile) throw new Error(tr('文件下载不可用'))
        userOverride(exec)
        const r = await deps.downloadFile(args.terminal_id, args.path)
        deps.audit({
          sessionId: sidOf(exec), terminalId: args.terminal_id,
          command: tr('下载 {path} → {local}', { path: String(args.path), local: r.localPath }), decision: 'download_allowed',
        })
        return JSON.stringify({ ok: true, local_path: r.localPath })
      },
    },
    {
      name: 'get_app_setting',
      description: '读取应用设置（白名单内的偏好项）。不传 key 列出全部可读项与当前值；传 key 返回单个。敏感字段（API Key、密码、凭据）永不返回。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: { key: optStr('设置键，如 system.terminalFontSize；留空 = 列出全部') },   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      output: textOut,
      async execute(args: any) {
        if (!deps.appSettings) throw new Error(tr('这台机器上没有提供设置读取'))
        const all = deps.appSettings()
        if (args.key) {
          const spec = specOf(String(args.key))
          if (!spec) return JSON.stringify({ ok: false, error: `没有这个设置项：${args.key}` })   // i18n-ignore 给模型的错误说明
          return JSON.stringify({ ok: true, key: spec.key, label: spec.label, value: readSetting(all, spec.key), writable: spec.writable })
        }
        const values: Record<string, unknown> = {}
        for (const s of APP_SETTING_SPECS) values[s.key] = readSetting(all, s.key)
        return JSON.stringify({ ok: true, settings: values, writable: APP_SETTING_SPECS.filter((s) => s.writable).map((s) => s.key) })
      },
    },
    {
      name: 'set_app_setting',
      description: '修改应用设置（只有白名单里的可写项）。值会先校验类型与范围，越界直接拒绝并说明原因；部分设置需要重启应用才生效。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        key: str('设置键，如 system.terminalFontSize'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        value: str('新值（按字符串传：数字 18、布尔 true、枚举 dark）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
      output: textOut,
      async execute(args: any, exec: any) {
        if (!deps.saveAppSettings) throw new Error(tr('这台机器上没有提供设置写入'))
        const key = String(args.key ?? '')
        const spec = specOf(key)
        if (!spec) return JSON.stringify({ ok: false, error: `没有这个设置项：${key}（可先调 get_app_setting 看全部可用的键）` })   // i18n-ignore 给模型的错误说明
        // 值按字符串传进来，先按规格解析成目标类型
        let value: unknown = args.value
        if (typeof value === 'string') {
          if (spec.type === 'number') value = Number(value)
          else if (spec.type === 'boolean') value = value === 'true' || value === '1'
        }
        const err = validateSetting(key, value)
        if (err) return JSON.stringify({ ok: false, error: err, spec: describeSettings() })
        const r = deps.saveAppSettings({ [key]: value })
        // 改配置是敏感操作：进执行记录（和命令一样可追溯）
        if (r.applied.length) {
          deps.audit({ sessionId: sidOf(exec), terminalId: 'local', command: `${spec.label}：${key} → ${JSON.stringify(value)}`, decision: 'setting_changed' })   // i18n-ignore 执行记录文案
        }
        return JSON.stringify({ ok: true, key, value, applied: r.applied, ...(r.applied.length ? { note: tr('已写入配置：终端字号 / 配色 / 字体等界面项会立即刷新；超时、上下文阈值等下一轮读取时生效。') } : {}) })   // i18n-ignore 给模型的说明
      },
    },
    {
      name: 'list_config',
      description: '列出可配置的实体：Skill / 数据库连接 / 模型配置 / MCP 服务。不传 kind 列出全部四类；传 kind 只看一类。返回值不含任何密钥或密码明文（数据库连接的密码只有密钥名）。改之前先列一遍，避免重复新建。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: { kind: optStr('要列哪一类：skill / db_connection / model_profile / mcp_server；留空 = 四类都列') },   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      output: textOut,
      async execute(args: any) {
        if (!deps.configEntities) throw new Error(tr('这台机器上没有提供配置读取'))
        const io = deps.configEntities
        const want = String(args?.kind ?? '').trim()
        if (want && !isAiConfigKind(want)) {
          return JSON.stringify({ ok: false, error: `没有这一类：${want}（可选：${AI_CONFIG_KINDS.join(' / ')}）` })   // i18n-ignore 给模型的错误说明
        }
        const kinds = want ? [want as AiConfigKind] : AI_CONFIG_KINDS
        const out: Record<string, unknown> = { ok: true }
        for (const k of kinds) {
          try {
            const items = await io.list(k)
            out[k] = { label: AI_CONFIG_KIND_LABEL[k], hint: AI_CONFIG_KIND_HINT[k], count: items.length, text: items.length ? items.map((x) => summarizeEntity(k, x)).join('\n') : '（还没有）' }   // i18n-ignore 给模型的输出
          } catch (e) {
            out[k] = { label: AI_CONFIG_KIND_LABEL[k], error: e instanceof Error ? e.message : String(e) }
          }
        }
        return JSON.stringify(out)
      },
    },
    {
      name: 'save_skill',
      description: '新建或修改一个 Skill（设置 → Skills 里的一条操作说明）。name 已存在 = 修改它。正文写清步骤、判断条件、注意事项，别写死的 IP / 密码。改完立即生效，不用重启。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        name: str('skill 名称：小写字母、数字、连字符，如 nginx-check（已存在 = 修改）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        description: str('一句话描述：什么时候该用这个 skill（AI 靠它判断）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        body: str('正文（Markdown）：具体步骤与判断依据'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        enabled: boolStr('是否启用，缺省沿用 / 新建即启用'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        model_invocable: boolStr('AI 是否可自动调用，缺省沿用 / 新建即允许'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
      output: textOut,
      async execute(args: any, exec: any) {
        if (!deps.configEntities) throw new Error(tr('这台机器上没有提供配置写入'))
        const r = checkSkillInput({
          name: args?.name, description: args?.description, body: args?.body,
          enabled: boolArg(args?.enabled), modelInvocable: boolArg(args?.model_invocable),
        })
        if (!r.ok) return JSON.stringify({ ok: false, error: r.error })
        const res = await deps.configEntities.saveSkill(r.value)
        deps.audit({ sessionId: sidOf(exec), terminalId: 'local', command: `${res.created ? '新建' : '修改'} Skill：${res.name}`, decision: 'config_changed' })   // i18n-ignore 执行记录文案
        return JSON.stringify({ ok: true, ...res })
      },
    },
    {
      name: 'save_db_connection',
      description: '新建或修改一条数据库连接（数据库快查用的）。密码只接受密钥保险箱里的名称（传给 secret），不传就把这条连接建成分无密码的骨架、让用户自己补；绝不能写明文密码。host_key 是要在哪台机器上执行客户端：local = 本机。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        name: str('连接名称，如 订单库（60 字以内）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        id: optStr('要修改的连接 id；留空 = 新建'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        kind: str('数据库类型：mysql / postgres / redis / mongo'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        host_key: optStr('在哪台机器上执行客户端：local = 本机，或已保存主机的 id；留空 = local'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        via: optStr('client = 本机客户端（缺省）；docker = 进容器执行'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        container: optStr('via=docker 时的容器名'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        host: optStr('数据库地址（留空 = 客户端默认的本机 socket）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        port: optInt('端口（留空 = 该类型默认）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        user: optStr('用户名'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        database: optStr('库名（Redis 填库序号 0–99）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        secret: optStr('密钥保险箱里的密钥名称（不是密码本身）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
      output: textOut,
      async execute(args: any, exec: any) {
        if (!deps.configEntities) throw new Error(tr('这台机器上没有提供配置写入'))
        const r = checkDbConnInput({ ...args, hostKey: args?.host_key ?? args?.hostKey }, deps.configEntities.secretNames?.())
        if (!r.ok) return JSON.stringify({ ok: false, error: r.error })
        const res = deps.configEntities.saveDbConn(r.value)
        deps.audit({ sessionId: sidOf(exec), terminalId: 'local', command: `${res.created ? '新建' : '修改'}数据库连接：${res.name}`, decision: 'config_changed' })   // i18n-ignore 执行记录文案
        return JSON.stringify({ ok: true, ...res, ...(r.value.secret ? {} : { note: tr('这条连接没有密码，需要用户自己在设置页补（或先建密钥再引用）') }) })
      },
    },
    {
      name: 'save_model_profile',
      description: '新建或修改一套模型配置（设置 → 模型配置）。只能改供应商 / 模型名 / 地址 / 上下文 / 思考深度 / 接口协议；API Key 绝不经过这里——新建的配置没有 Key，要提示用户自己去设置页填。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        provider: str('提供商 id（如 deepseek / openai-compatible / anthropic）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        model: str('模型名，如 deepseek-chat'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        id: optStr('要修改的配置 id（小写字母数字下划线）；留空 = 新建'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        name: optStr('显示名称（留空 = 用模型名）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        baseUrl: optStr('接口地址（留空 = 提供商默认）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        context_window: optInt('上下文窗口（0 / 留空 = 按模型自动）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        thinking: optStr('思考深度：off / low / medium / high'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        protocol: optStr('接口协议：anthropic / openai / openai-responses（留空 = 提供商默认）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        multimodal: boolStr('是否支持图片'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
      output: textOut,
      async execute(args: any, exec: any) {
        if (!deps.configEntities) throw new Error(tr('这台机器上没有提供配置写入'))
        const r = checkModelProfileInput({ ...args, contextWindow: args?.context_window ?? args?.contextWindow, multimodal: boolArg(args?.multimodal) })
        if (!r.ok) return JSON.stringify({ ok: false, error: r.error })
        const res = deps.configEntities.saveModelProfile(r.value)
        deps.audit({ sessionId: sidOf(exec), terminalId: 'local', command: `${res.created ? '新建' : '修改'}模型配置：${res.name}`, decision: 'config_changed' })   // i18n-ignore 执行记录文案
        return JSON.stringify({ ok: true, ...res, ...(res.needsApiKey ? { note: tr('这套配置还没有 API Key，需要用户在设置 → 模型设置里填') } : {}) })
      },
    },
    {
      name: 'save_mcp_server',
      description: '新建或修改一个 MCP 服务（设置 → MCP）。env / headers 里像密钥的值（TOKEN / SECRET / PASSWORD / KEY / AUTHORIZATION 等）会被自动换成中文占位注释，不报错、也不会写假 token——建完要提醒用户自己补真实值。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        name: str('服务名称'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        transport: str('传输方式：stdio（本地命令）或 http（远程地址）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        id: optStr('要修改的服务 id；留空 = 新建'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        command: optStr('transport=stdio 时启动命令，如 npx'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        args: optStr('启动参数，空格分隔，如 -y @modelcontextprotocol/server-filesystem'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        cwd: optStr('stdio 的工作目录'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        url: optStr('transport=http 时服务地址'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        env: optStr('环境变量：KEY=VALUE 每行一个，如 GITHUB_TOKEN=（留空让用户自己填）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        headers: optStr('请求头：KEY=VALUE 每行一个'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        enabled: boolStr('是否启用'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
      output: textOut,
      async execute(args: any, exec: any) {
        if (!deps.configEntities) throw new Error(tr('这台机器上没有提供配置写入'))
        const r = checkMcpServerInput({
          ...args,
          args: typeof args?.args === 'string' ? args.args.split(/\s+/).filter(Boolean) : args?.args,
          env: parseKvLines(args?.env),
          headers: parseKvLines(args?.headers),
          enabled: boolArg(args?.enabled),
        })
        if (!r.ok) return JSON.stringify({ ok: false, error: r.error })
        const res = deps.configEntities.saveMcpServer(r.value)
        deps.audit({ sessionId: sidOf(exec), terminalId: 'local', command: `${res.created ? '新建' : '修改'} MCP 服务：${res.name}`, decision: 'config_changed' })   // i18n-ignore 执行记录文案
        const note = maskedNote(r.value.masked)
        return JSON.stringify({ ok: true, ...res, ...(note ? { note } : {}) })
      },
    },
    {
      name: 'spawn_subagent',
      description: '把一个**单一、明确**的子任务派给子代理：它用独立会话在**后台**去做，立即返回 jobId，主对话可以继续；它跑完会自动叫醒你（结论作为新消息送回）。子代理不能跟你或用户交互、不能删除东西、不能再派子代理——它遇到需要拍板的事会返回 status=blocked 并带回问题，由你决定换做法还是去问用户。必须是一个能独立完成的单一子任务：单一功能、短时间内做得完、尽量不跨模块（跨模块的大改自己拆开、分几次派）。**适合派**：① 写代码类——改一个功能涉及的一批文件、跑测试/构建并修到通过、按某个思路重构一个模块、查清一个模块的实现（用 permission=write）；② 多台机器重复同一套检查、翻多个目录找线索、跑一段耗时命令（用缺省 permission=read）。**别派**：单条命令或单个文件的连续小修（自己做更快）；目标还没定、必须边看边决定的探索（先把范围定下来再派）；一次要改好几个模块的大重构（拆成几个子任务分别派）。写 task 时：① 目标终端要写清 id（如 term_28ae，从「当前终端」段取），只写主机名不算；② 当前没有合适的终端就让它先 create_terminal 新开一个（会自动 cd 到会话工作目录）；③ 只读子代理（permission=read，缺省）只能用查看类命令（cat / ls / grep / ps / df / systemctl status / nginx -v…），要改文件 / 跑测试 / 改系统状态用 permission=write——首次会弹一张授权卡，之后本会话内不再问。',   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      parameters: {
        task: str('要子代理做的事：一句话说清、范围明确（2000 字以内）；写明用哪个终端（term_xxx）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        title: optStr('给人看的一句话标题（≤40 字，如「查生产 nginx 版本」）：界面下拉里只显示它；不填就取 task 首句'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        permission: optStr('read = 只读（缺省，最安全）；write = 允许它改文件 / 跑变更命令（会单独弹一次授权卡）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        timeout_sec: optInt('超时秒数（缺省 600，最少 30，最多 1800）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        tools: optStr('限制它能用的工具，逗号分隔（如 read_file,list_terminals）；留空 = 除交互 / 递归 / 删除外都能用'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
        context_hint: optStr('一句话背景（它看不到你的对话，只看到 task 和这段背景）'),   // i18n-ignore 模型提示词 / 工具说明 / 给模型的结果
      },
      output: textOut,
      async execute(args: any, exec: any) {
        if (!deps.spawnSubagent) throw new Error(tr('这台机器上没有提供子代理'))
        const t = checkSubagentTask(args?.task)
        if (!t.ok) return JSON.stringify({ ok: false, error: t.error })
        const permission = args?.permission === 'write' ? 'write' : 'read'
        const r = await deps.spawnSubagent({
          task: t.value,
          ...(typeof args?.title === 'string' && args.title.trim() ? { title: args.title.trim() } : {}),
          // 原样交给控制器：默认值（设置页的「子代理默认超时」）在那边统一算，这里先夹会把默认值写死
          timeoutSec: args?.timeout_sec as number | undefined,
          contextHint: typeof args?.context_hint === 'string' ? args.context_hint : undefined,
          ...(parseToolList(args?.tools) ? { tools: parseToolList(args?.tools) } : {}),
          permission,
          parentSessionId: sidOf(exec),
        })
        deps.audit({ sessionId: sidOf(exec), terminalId: 'local', command: `子代理（${permission}）：${t.value.slice(0, 60)} → ${r.jobId}`, decision: 'subagent' })   // i18n-ignore 执行记录文案
        return JSON.stringify({
          ok: true, jobId: r.jobId, title: r.title, status: 'running',
          note: '已放到后台执行：主对话可以继续。它跑完会自动叫醒你（结论作为新消息送回）；用户问进度时用 check_background 查 job_id（最多等 60 秒，没结束就如实说还在跑，不要反复轮询）。',   // i18n-ignore 给模型的结果
        })
      },
    },
    {
      name: 'update_plan_progress',
      description: '上报当前计划的执行进度。每完成一步立刻调一次（action=done, step=N）；某步失败用 action=fail 并写 note；'   // i18n-ignore 模型提示词 / 工具说明
        + '计划被取消 / 中止 / 被新需求取代用 action=abandon 并写 note。不允许一次性把所有步都标 done。没有进行中的计划时调用会报错。',   // i18n-ignore 模型提示词 / 工具说明
      parameters: {
        action: str('done / fail / abandon'),   // i18n-ignore 模型提示词
        step: optInt('步骤号（1 起；done / fail 必填）'),   // i18n-ignore 模型提示词
        note: optStr('fail：失败原因；abandon：放弃原因（这两个 action 必填）'),   // i18n-ignore 模型提示词
      },
      output: textOut,
      async execute(args: any, exec: any) {
        if (!deps.updatePlanProgress) throw new Error(tr('计划进度不可用'))
        const action = args?.action
        if (action !== 'done' && action !== 'fail' && action !== 'abandon') throw new Error(tr('action 只能是 done / fail / abandon'))
        const note = typeof args?.note === 'string' ? args.note.trim() : ''
        if ((action === 'fail' || action === 'abandon') && !note) throw new Error(tr('fail / abandon 必须写 note（原因）'))
        const step = action === 'abandon' ? undefined : Number(args?.step)
        if (action !== 'abandon' && (!Number.isInteger(step) || step === undefined || step < 1)) throw new Error(tr('done / fail 必须给步骤号（1 起）'))
        return JSON.stringify(await deps.updatePlanProgress(sidOf(exec), action, step, note || undefined))
      },
    },
  ]
  // 每个工具体外包一层脱敏：返回值就是进模型的内容；拒绝时取走网关记下的 override
  // 密钥保险箱的明文回写不受「发给 AI 前脱敏」开关影响，始终做
  const mask = deps.secretVault ? (s: string) => deps.secretVault!.mask(s) : undefined
  // 可并发的工具在这里统一声明（见 CONCURRENT_OK）；包装层是 {...def}，字段不会丢
  return defs.map((d) => withRedaction(
    CONCURRENT_OK.has(d.name) ? { ...d, isConcurrencySafe: concurrencySafeOf(d.name) } : d,
    () => deps.aiSecrets?.(), (exec) => deps.takeUserOverride?.(String(exec?.callId ?? '')), mask))
}
