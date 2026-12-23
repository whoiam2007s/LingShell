// AppClient 的AI：会话与对话、授权、执行记录、用量、MCP、模板、Skills、附件、记忆库、安全规则、改动汇总与回滚。主进程注册见 apps/desktop/src/main/ai/register.ts，渲染层实现见 apps/ui/src/client/transports/ipc/ai.ts
import type { SessionInfo, SessionMeta, ApprovalAnswer, AuthLevel, AuditEntry, McpServerSummary, McpServerInput, McpServerStatus, McpToolInfo, ThinkingLevel } from '../types.js'
import type { PromptTemplate, TemplateInput } from '../../ops/index.js'
import type { NlCommandRequest } from '../../terminal/index.js'
import type { UsageRange, UsageSummary, UsageTotals, UsageCurrency, UsagePrices } from '../../ai/index.js'

export interface AiApi {
  agent: {
    createSession(opts?: { title?: string; workDir?: string; projectId?: string; modelProfileId?: string; thinking?: import('../types.js').ThinkingLevel; agentId?: string }): Promise<SessionInfo>
    listSessions(): Promise<SessionInfo[]>
    sendTurn(sessionId: string, prompt: string): Promise<void>
    interruptTurn(sessionId: string): Promise<void>   // Phase 5：用户主动中断当前 turn
    // 手动压缩上下文：把较早的历史压成摘要、保留最近原文（界面点用量百分比时直接触发）。
    // 返回 false = 没有可压缩的历史；会话正在跑回合时抛错（dsh 报 busy）
    compact(sessionId: string): Promise<boolean>
    // 设置里改过模型配置（上下文窗口 / 压缩阈值）后调用：让主进程重算各空闲会话的窗口与压缩阈值并重推用量
    refreshUsage(): Promise<void>
    // 回合进行中追问：当前步骤结束、模型下一次请求前插进对话（dsh steering）；返回消息 id（被接纳时 user_message 的 itemId 就是它）
    steer(sessionId: string, prompt: string, attachments?: import('../../ai/index.js').TurnAttachment[]): Promise<string>
    // 撤回还没插入的追问；已插入 / 已清掉返回 false
    unsteer(sessionId: string, messageId: string): Promise<boolean>
    // Phase 4 多会话：持久化会话列表 + 重连/删除/重命名
    listPersisted(): Promise<SessionMeta[]>
    reconnectSession(sessionId: string): Promise<SessionInfo>
    deleteSession(sessionId: string): Promise<void>
    renameSession(sessionId: string, title: string): Promise<void>
    // 归档 / 取消归档会话（只打标记：不动对话数据、项目进展和项目记忆）
    setSessionArchived(sessionId: string, archived: boolean): Promise<void>
    // 新会话首条消息：根据需求让模型生成简短标题；仅标题仍为默认「新会话」时落盘
    autoTitle(sessionId: string, text: string): Promise<string | undefined>
    // 会话拖拽排序：orderedIds 是这一组（项目 / 未归类）从上到下的完整顺序；按序写入 sortOrder
    reorderSessions(projectId: string | null, orderedIds: string[]): Promise<void>
    // 全文搜索历史会话（用户消息 / AI 回复 / 执行过的命令），返回命中的会话与片段
    search(query: string): Promise<{ sessionId: string; snippet: string }[]>
    setWorkDir(sessionId: string, workDir: string): Promise<void>   // 绑定工作目录，重启会话应用
    // 上下文重置：作废旧 thread 换一个空的（保留 workspace/授权），seed 作为新上下文的首条消息发出
    resetContext(sessionId: string, seed?: string): Promise<void>
    // 接续：用摘要开一个新会话，源会话原样保留在列表里（不换 thread、不清历史）；
    // 新会话继承源会话的工作目录与模型配置，标题根据最新摘要生成
    continueSession(sourceSessionId: string, opts?: { title?: string }): Promise<{ session: SessionInfo; digest: string }>
    // 终端里自然语言写命令：用当前模型一次性生成一条命令（不建会话、不带工具、不带终端内容）。失败抛错（中文原因）
    suggestCommand(req: NlCommandRequest): Promise<string>
    // 从某条用户消息（messageId = 界面上该消息的服务端 id）之前分叉：fork = 新会话先用「原标题 · N」兜底并立即返回，后台按最新摘要生成标题，原会话保留；
    // regenerate = 本会话原地重跑这条消息（切点前的历史回放给界面）。回合进行中抛 turn_in_progress。text = 该消息原话
    forkSession(sessionId: string, messageId: string, mode: 'fork' | 'regenerate', opts?: { includeTurn?: boolean }): Promise<{ session: SessionInfo; text: string; digest?: string }>
  }
  // 授权按 hostKey（'local' | hostId | 'host:port'）记录：同主机所有终端共享一份授权
  auth: {
    decide(approvalId: string, ans: ApprovalAnswer): Promise<void>
    listForSession(sessionId: string): Promise<{ hostKey: string; level: AuthLevel }[]>
    grant(sessionId: string, hostKey: string, level: AuthLevel): Promise<void>
    revoke(sessionId: string, hostKey: string): Promise<void>
    // 信任档不再是独立入口：由四档执行模式派生（见 safety.execMode / safety.setExecMode）
  }
  // AI 在终端上的执行记录（新在前）
  audit: {
    listForSession(sessionId: string): Promise<AuditEntry[]>
    listRecent(): Promise<AuditEntry[]>   // 所有会话的最近记录，新在前
    // 用某条记录（按 sessionId + at 定位）的 backupPath 覆盖回 filePath；覆盖前同样先备份，还原本身也可再还原
    restore(sessionId: string, at: string): Promise<void>
  }
  // 常用任务模板（内置模板首次启动写入，之后可改可删）
  templates: {
    list(): Promise<PromptTemplate[]>
    save(input: TemplateInput): Promise<PromptTemplate>
    delete(id: string): Promise<void>
  }
  // MCP 服务：env/headers 加密存储，读取只给键名。保存/删除/改免确认后主进程按新配置重连并重新注册工具
  mcp: {
    list(): Promise<McpServerSummary[]>
    save(input: McpServerInput): Promise<McpServerSummary>
    delete(id: string): Promise<void>
    status(): Promise<McpServerStatus[]>
    // 连接测试：按表单临时连一次、列出工具后断开（不注册给 AI）
    test(input: McpServerInput): Promise<{ ok: boolean; error?: string; tools?: McpToolInfo[] }>
    setAutoApprove(id: string, tools: string[]): Promise<void>
  }
  // 用量统计：每次模型请求的 tokens（usage.jsonl），花费按用户填的单价估算（没填不算钱）
  usage: {
    summary(range: UsageRange): Promise<UsageSummary>
    session(sessionId: string): Promise<UsageTotals & { currency: UsageCurrency }>   // 聊天头部「本会话 tokens」
    /** 该会话最近一次请求的性能快照（回填底栏 tok/s / 缓存率 / thinking）；没有记录返回 null */
    lastRequest(sessionId: string): Promise<{ outputTokens: number; inputTokens: number; cacheReadTokens: number; ms?: number; thinkingTokens?: number; thinkingChars?: number } | null>
    getPrices(): Promise<UsagePrices>
    savePrices(prices: UsagePrices): Promise<UsagePrices>
  }
  // 多模型配置（设置 → 模型设置；配置本身随 settings.get/save 读写，见 desktop/main/ai/modelProfilesIpc.ts）：
  // test 只在用户点「测试连接」时调（表单没填 Key 用已存的，Key 不回渲染层）；
  // 会话级切换模型：setSessionModel 空闲时立即生效、回合进行中返回 pending（下一回合生效）；profileId 空 = 跟随默认配置
  modelProfiles: {
    test(profile: import('../types.js').ModelProfile): Promise<import('../types.js').ModelTestResult>
    // 「获取可用列表」：只读模型列表（GET {地址}/models，404/405 再试 /v1/models），不发对话请求
    list(input: { id?: string; keyFrom?: string; provider: string; baseUrl: string; protocol?: import('../types.js').ModelProtocol; apiKey?: string }): Promise<import('../types.js').ModelTestResult>
    sessionModel(sessionId: string): Promise<{ profileId?: string; pending: boolean }>
    setSessionModel(sessionId: string, profileId?: string): Promise<{ pending: boolean }>
    // 会话级思考深度：只影响本会话（不动模型配置里的默认值）；回合进行中改会在下一回合生效。
    // level 传 undefined = 跟随模型配置
    setSessionThinking(sessionId: string, level?: ThinkingLevel): Promise<{ pending: boolean }>
    // 当前会话实际生效的思考深度（缺省 = 跟随配置，返回 undefined）
    sessionThinking(sessionId: string): Promise<{ level?: ThinkingLevel; pending: boolean }>
  }
  // Skills（设置 → Skills，见 desktop/main/ai/skillsIpc.ts）：<数据目录>/skills/<name>/SKILL.md。改动后立即生效（无需重启）。
  // 导入两步走：pickImport / inspect 暂存校验并返回预览（取消选择返回 null）→ 用户确认 commitImport（重名时 overwrite 或 rename）
  skills: {
    list(): Promise<import('../types.js').SkillInfo[]>
    listProject(workDir?: string, includeUser?: boolean): Promise<import('../types.js').ProjectSkillView[]>
    read(name: string): Promise<import('../types.js').SkillInput>
    save(input: import('../types.js').SkillInput, oldName?: string): Promise<void>
    remove(name: string): Promise<void>
    /** 内置 skill：把自己改过的内容重置成随应用发布的版本（会覆盖用户修改） */
    resetBuiltin(name: string): Promise<void>
    setFlags(name: string, flags: { enabled?: boolean; modelInvocable?: boolean }): Promise<void>
    pickImport(kind: 'folder' | 'file'): Promise<import('../types.js').SkillImportPreview | null>
    inspect(path: string): Promise<import('../types.js').SkillImportPreview>
    commitImport(token: string, opts?: { overwrite?: boolean; rename?: string }): Promise<string>
    cancelImport(token: string): Promise<void>
    openDir(): Promise<void>
  }
  // Agent（角色）：<数据目录>/agents/<name>.md + 项目内 .lingshell/agents、.claude/agents、.codex/agents（只读兼容）。
  // 外来源默认不启用；会话绑定后正文进系统提示、tools 收窄工具集。
  agents: {
    list(workDir?: string): Promise<import('../types.js').AgentView[]>
    read(id: string, workDir?: string): Promise<import('../types.js').AgentView | null>
    save(input: import('../types.js').AgentInput, oldName?: string): Promise<void>
    remove(id: string): Promise<void>
    /** 内置角色（dev / ops）：把改过的内容恢复成随应用内置的版本 */
    restoreBuiltin(id: string): Promise<void>
    setEnabled(id: string, enabled: boolean): Promise<void>
    openDir(): Promise<void>
    sessionAgent(sessionId: string): Promise<{ agentId?: string; pending: boolean }>
    setSessionAgent(sessionId: string, agentId?: string): Promise<{ pending: boolean }>
  }
  // 第三方导入：扫描 Claude Code / Codex / Cursor 的用户目录，导入它们的 agents / skills / MCP
  importer: {
    platforms(): Promise<{ id: string; label: string; dir: string }[]>
    scan(kind: 'agent' | 'skill' | 'mcp', platform: string): Promise<import('../types.js').ImportGroupView>
    commit(kind: 'agent' | 'skill' | 'mcp', ids: string[]): Promise<{ ok: number; failed: string[] }>
    openDir(platform: string): Promise<void>
  }
  // AI 对话附件（输入框「+」菜单 / 粘贴 / 拖入，见 desktop/main/ai/attachIpc.ts）。pick* 取消返回 []；
  // pickImages 只返回路径；kinds 区分文件 / 目录 / 图片文件（扩展名 + 文件头）；imageFile 读图片文件为 data URL（svg 为 image/svg+xml，非图片 null）；
  // clipboardPaths 读系统剪贴板里复制的文件（粘贴兜底）；send 带附件发一轮（文件 / 目录只发路径，图片要当前模型配置开了「支持图片」）；
  // image 按存档 id 取图片副本（历史回放的缩略图 / 大图）；open 用系统程序打开文件 / 在资源管理器打开目录（不存在时返回原因）
  attachments: {
    pickFiles(): Promise<string[]>
    pickDirs(): Promise<string[]>
    pickImages(): Promise<string[]>
    kinds(paths: string[]): Promise<('file' | 'dir' | 'image' | null)[]>
    imageFile(path: string): Promise<string | null>
    clipboardPaths(): Promise<string[]>
    send(sessionId: string, prompt: string, attachments: import('../../ai/index.js').TurnAttachment[]): Promise<void>
    image(id: string): Promise<string | null>
    open(path: string): Promise<string | null>
    // 图片预览：复制到系统剪贴板 / 弹保存框写本地文件（返回保存路径，取消 undefined）
    copyImage(dataUrl: string): Promise<void>
    saveImage(dataUrl: string, name: string): Promise<string | undefined>
  }
  // 回合末改动汇总 / 按回合撤销（见 desktop/main/ai/turnUndo.ts）：数据全来自执行记录。keys 缺省 = 本轮全部文件。
  // check 撤销前查文件是否已被后续改动覆盖；diff 是本轮之前 → 当前；undo 逆序逐个撤销、逐个返回结果
  turnChanges: {
    list(sessionId: string): Promise<import('../../ai/index.js').TurnChanges[]>
    check(sessionId: string, turnId: string, keys?: string[]): Promise<import('../../ai/index.js').TurnFileCheck[]>
    diff(sessionId: string, turnId: string, key: string): Promise<{ diff: string; state: import('../../ai/index.js').TurnFileState }>
    undo(sessionId: string, turnId: string, keys?: string[]): Promise<import('../../ai/index.js').TurnUndoResult[]>
  }
  // 一键回滚（见 desktop/main/ai/rollbackIpc.ts）：按执行记录（sessionId + at）取 AI 给的回滚命令。
  // check 只检查不执行（确认框展示）；run 经同主机终端执行，危险命令须 ackDanger，结果记一条 decision=rollback
  rollback: {
    check(sessionId: string, at: string): Promise<import('../../ai/index.js').RollbackCheck>
    run(sessionId: string, at: string, ackDanger: boolean): Promise<import('../../ai/index.js').RollbackResult>
  }
  // 主机记忆库（见 desktop/main/ai/memoryIpc.ts）：list 前先把旧「主机备注」同步成卡片；save 新增 / 更新（id 有值 = 更新）
  memory: {
    list(): Promise<import('../../ai/index.js').MemoryCard[]>
    save(input: import('../../ai/index.js').MemoryInput): Promise<import('../../ai/index.js').MemoryCard>
    remove(id: string): Promise<void>
    /** 梳理：让模型产出合并 / 更新 / 删除清单（不落库）；trigger 说明为什么触发 */
    consolidate(trigger?: 'manual' | 'size' | 'schedule', ids?: string[]): Promise<import('../../ai/index.js').ConsolidatePlan>
    /** 应用用户勾选的清单动作；返回实际应用条数 */
    consolidateApply(actions: import('../../ai/index.js').ConsolidateAction[]): Promise<{ applied: number }>
    /** 后台自动梳理攒下的待处理清单（没有则 null）；界面在记忆库入口提示条数 */
    consolidatePending(): Promise<{ at: string; plan: import('../../ai/index.js').ConsolidatePlan } | null>
    /** 用户把建议放一边：清掉待处理清单（不应用） */
    consolidatePendingClear(): Promise<void>
  }
  // 子代理：某个会话派过哪些（会话标题栏下拉里显示；新的在前）
  subagent: {
    list(sessionId: string): Promise<import('../../protocol/types.js').SubagentView[]>
    /** 用户手动停止：停掉该会话的子代理（给 subagentId 就只停那一条）；返回实际停掉的条数 */
    cancel(sessionId: string, subagentId?: string): Promise<number>
  }
  // 后台任务（start_background 起的）：该会话**还在跑**的（状态条 / 任务面板用；跑完即从列表移除）
  bg: {
    list(sessionId: string): Promise<{ jobId: string; command: string; startedAt: number; terminalId: string }[]>
    /** 用户点停止：停掉该会话的后台任务（先 TERM 后 KILL，整棵进程树），且不叫醒模型；给 jobId 就只停那一条 */
    cancel(sessionId: string, jobId?: string): Promise<void>
  }
  // 左侧对话增强（见 desktop/main/ai/chatPlusIpc.ts）：digest 历史会话摘要（@ 引用）；search 跨会话全文检索；
  // runShell 输入框 `!命令` 在终端里执行并取回结果（输出已按脱敏设置处理、只留末尾 4KB）；answerAsk 回答 AI 提问卡（null = 跳过）
  chatPlus: {
    digest(sessionId: string): Promise<string>
    search(query: string): Promise<import('../../ai/index.js').ChatSearchHit[]>
    runShell(terminalId: string, command: string, sessionId?: string): Promise<{ exitCode: number; output: string; truncated: boolean; terminal: string }>
    answerAsk(askId: string, answer: import('../../ai/index.js').AskAnswer | null): Promise<void>
  }
  // AI 与终端联动（见 desktop/main/ai/aiLinkIpc.ts）：预测下一条命令（无 API / 拿不准返回空串）；录像 AI 摘要（存录像旁 .summary.json，没有时 summary 返回 null）
  aiLink: {
    predictCommand(req: import('../../ai/index.js').PredictRequest): Promise<string>
    summarizeRecording(id: string): Promise<import('../../ai/index.js').RecordingSummary>
    recordingSummary(id: string): Promise<import('../../ai/index.js').RecordingSummary | null>
  }
  // 安全与流程（见 desktop/main/ai/safetyIpc.ts、shared/ai/safety.ts）：
  // rules 分组 / 主机规则（整份读，按项写，text 空 = 删除）；preview 会话级预演模式（只说不做），approvePlan 关掉预演并把勾选的步骤记为已批准计划；
  // sudo 本会话的限时提权（只在内存，重启即失效），revokeSudo 立即收回
  safety: {
    rules(): Promise<import('../../ai/index.js').LayerRules>
    setGroupRules(group: string, text: string): Promise<void>
    setHostRules(hostId: string, text: string): Promise<void>
    preview(sessionId: string): Promise<boolean>
    // 会话级执行模式（四档）：preview 预演 / confirm 逐条确认 / auto 确认一次 / trust 信任
    execMode(sessionId: string): Promise<'preview' | 'confirm' | 'auto' | 'trust'>
    setExecMode(sessionId: string, mode: 'preview' | 'confirm' | 'auto' | 'trust'): Promise<void>
    setPreview(sessionId: string, on: boolean): Promise<void>
    approvePlan(sessionId: string, steps: import('../types.js').PlanStep[]): Promise<void>
    sudoLeases(sessionId: string): Promise<import('../../ai/index.js').SudoLease[]>
    revokeSudo(sessionId: string, hostKey: string): Promise<void>
  }
}
