# Tasks: 外部 AI 客户端集成（实时会话、输入框复用与 CLI 交互）

**Branch**: `feat/0.4.0-external-clients` | **Spec**: `spec.md` | **Plan**: `plan.md`

> 约定：每个任务完成需配对应测试或说明不适用；涉及 `apps/desktop/src/main/ipc.ts` / preload 的新 IPC 后运行 `node scripts/check-protocol.mjs --write`；改设置项后按 AGENTS.md 重新生成设置索引快照。

## Phase 1: 基础包与平台元数据

- [ ] **T001** 创建 `packages/external-clients` 包骨架（`package.json`、tsconfig、`src/index.ts`），加入 workspace 与 turbo 配置；如引入 `cross-spawn` 同步更新 `pnpm-lock.yaml` 并验证 frozen lockfile。
- [ ] **T002** 定义适配器与统一模型 `packages/external-clients/src/types.ts`：`ExternalAdapter` 能力声明（列表/详情/运行/恢复/模型获取与直接切换/四档权限映射与直接切换/交互桥/终端交互）、标准化列表摘要、详情时间线条目、模型、权限映射、`ExternalControlState`、交互请求与运行事件、CLI 探测结果。
- [ ] **T003** 建立统一平台元数据 `packages/external-clients/src/platforms.ts`（Claude Code、Codex 及现有 14 平台标识/名称/数据目录规则），让 `apps/desktop/src/main/ai/importIpc.ts` 复用并保持现有导入行为（回归测试）。
- [ ] **T004** 适配器注册表 `adapters/index.ts` 与共享解析工具（JSONL 行解析容错、UTF-8 分块、时间规范化、标题提取、用量汇总）。

## Phase 2: Claude Code / Codex 解析与实时索引

- [ ] **T005** Claude Code 适配器列表/详情：发现 `~/.claude/projects/<encoded-cwd>/*.jsonl`，解析 message（text/thinking/tool_use/tool_result）、summary/元数据、模型与用量，产出统一时间线；坏行/未知内容容错并计数。配 fixture 单测。
- [ ] **T006** Codex 适配器列表/详情：发现 `~/.codex/sessions/YYYY/MM/DD/*.jsonl`（兼容旧扁平），解析 `session_meta` / `response_item`（message/reasoning/function_call/function_call_output）/`event_msg`，产出统一时间线与元数据；坏行容错。配 fixture 单测。
- [ ] **T007** 实时会话索引 `sessionIndex.ts`：递归发现 + stat 指纹、新/变更文件有界头部读取（≤64KB/100 行）、元数据摘要、按项目分组排序/过滤；不读取完整正文、不统计消息数。
- [ ] **T008** 元数据缓存 `cache/external-sessions/<platform>.json`（原子写、只含摘要、损坏重建、与源文件指纹校验）；写测试断言缓存中无消息正文。
- [ ] **T009** 增量刷新与监听：切 tab/聚焦/手动刷新增量 stat；递归 `fs.watch` 500ms 防抖+降级；活跃运行中的会话刷新策略（运行中以流式为准，结束后校准）；`external:sessionsChanged` 推送。
- [ ] **T010** 详情服务 `detail.ts`：按需流式解析、内存 LRU（8 个/64MB，按 path+size+mtime 失效）、并发/取消/过期请求丢弃；>50MB 加载提示；错误类型区分（不存在/不可读/退出）。
- [ ] **T011** 性能与隔离测试：生成 500 条样例会话验证热列表 ≤200ms、冷扫描 ≤5s 且不读取完整文件；10MB 详情首屏 ≤2s；断言索引/详情不写 `dsh-sessions`、源文件校验和不变。

## Phase 3: CLI 探测、模型/权限直接切换与运行器

- [ ] **T012** 探测服务 `detect.ts` + 配置 `config.ts`：检测 CLI 路径与版本（Windows `.cmd`/`.exe` 与 POSIX，使用 `cross-spawn` 或等价安全封装）、数据目录状态、自定义路径/目录、能力缓存；不读取凭据文件（排除 `auth.json` 等）、不自动安装/登录；配置不保存模型/权限偏好。
- [ ] **T013** 模型获取与直接切换：适配器 `models()` 仅按 CLI 自身能力/配置获取模型列表与默认项（无法提供时返回不可用/空列表，不硬编码、不提供自定义模型）；`setModel()` 直接调用 CLI 设置入口应用模型并等待结果（支持已有会话/草稿、进行中与失败错误），写测试覆盖「有模型列表」「无模型列表」「切换成功」「切换失败」。
- [ ] **T014** 四档权限映射与直接切换：适配器实现 `preview / confirm / auto / trust` → CLI 原生模式/沙箱/审批映射与展示文案；`setPermissionMode()` 直接调用 CLI 应用映射后的模式并等待结果（`confirm` 依赖交互桥时声明可用性；映射到 bypass/full-access 标记 `needsRiskConfirm`，由上层在调用前确认）；按 CLI `--help`/实测校准，写映射与切换单测（成功/失败/不支持）。
- [ ] **T015** 输入框文本转换共享函数 `packages/shared/src/ai/externalPrompt.ts` + 类型：复用现有上下文/路径/终端块格式与 Skill 说明，按「用户原话 → Skill → 上下文块 → 终端块 → 路径块」生成最终 CLI 提示词；处理空文本、转义边界；单测覆盖所有输入类型与顺序。
- [ ] **T016** 运行器基础 `runner.ts`：参数数组启动 CLI（不拼 shell）、工作目录、流式 stdout/stderr 分块行处理、ANSI 处理、状态机、单会话互斥与全局并发上限、退出码/错误摘要、`killTree` 停止进程树。用假 CLI 单测覆盖参数数组含 shell 元字符、流式输出、停止 3 秒内退出。
- [ ] **T017** Claude Code 运行适配：已有会话 resume 参数、新会话参数、非/双向 stdio 模式、结构化 stdout 事件解析（文本/思考/工具/结果/用量/错误）；**发送消息的启动参数不包含模型/权限配置**。用假 CLI 测恢复/新会话/提示词参数及「无模型/权限参数」断言；模型/权限切换由 T013/T014 的直接切换接口验证。
- [ ] **T018** Codex 运行适配：同上（resume/新会话/输出事件解析，发送参数不含模型/权限）。用假 CLI 测试。
- [ ] **T019** 模型/权限直接切换动作 `control.ts`：封装调用适配器 `setModel`/`setPermissionMode`、等待 CLI 结果、进行中串行/过期响应丢弃、失败错误规范化、推送 `controlStateChanged`；配假 CLI 测试（切换时立即调用 CLI，不经过发送消息路径）。同时实现结构化交互桥协议层（权限申请/提问/计划/未知、响应安全写回 stdin、pending/取消清理）并配交互协议假 CLI 单测。

## Phase 4: 协议、IPC 与主进程装配

- [ ] **T020** 共享协议 `packages/shared/src/protocol/external.ts` + `client/external.ts`：平台/会话摘要/详情/模型可用性与列表/四档权限映射/`ExternalControlState`/`setModel`/`setPermissionMode` 请求与结果/运行事件/交互请求响应/配置/设置 DTO；组合进 `client/index.ts`。
- [ ] **T021** 事件与通道：`external:sessionsChanged`、`external:runEvent`（started/delta/item/interaction/interactionResolved/status/completed/error）、`external:controlStateChanged`、`external:terminalLink` 等；更新 `packages/shared/src/protocol/events.ts` 与协议快照（`node scripts/check-protocol.mjs --write`）。
- [ ] **T022** 主进程 `external/register.ts` + `externalIpc.ts`：实例化索引/详情/探测/运行器/控制动作/配置；实现 `platforms/listSessions/getSession/refresh/refreshModels/saveConfig/detect/clearCache/send/respondInteraction/openInteractive` 以及 **`setModel`/`setPermissionMode`**；退出时清理子进程/交互等待。
- [ ] **T023** `external.send` 主进程流程：接收结构化输入（text/skills/attachments/termBlocks/cwd/sessionId/draftId；**不含模型/权限配置**）；暂存粘贴图片到 `cache/external-attachments/`（hash 去重、限额清理）；调用共享函数组装最终提示词；经适配器只拼装恢复/新会话/工作目录/提示词参数启动运行（不添加模型/权限参数）；推送事件与绑定新会话 id；结束后触发索引刷新。配 IPC 测试断言启动参数不含模型/权限。
- [ ] **T024** `external.setModel` / `external.setPermissionMode` IPC 处理：校验 `riskAck`（`needsRiskConfirm` 档缺失则拒绝）；调用控制动作直接调 CLI、返回结果/错误并广播状态；保证切换进行态与快速连续切换的过期结果丢弃；等待交互期间/终端交互运行中的可用性策略。
- [ ] **T025** 终端兜底 `external/terminalLaunch.ts`：用 `terminal-core` 在 cwd 打开本地终端并运行适配器交互启动命令（已有会话带恢复参数、不拼用户输入；不带模型/权限参数）；记录平台/会话/终端关联；结束/关闭后解锁并刷新；提供安全解锁入口；单测覆盖启动参数与会话关联。
- [ ] **T026** preload 与 UI 客户端桥接 `apps/ui/src/client/transports/ipc/external.ts`，类型从 shared 推导；`apps/desktop/src/main/ipc.ts`、`apps/desktop/src/preload/index.ts` 接线；结构检查通过。

## Phase 5: UI 集成

- [ ] **T027** 抽取共享 UI：从 `ChatPanel.tsx` 抽出 `ModeChip.tsx`（四档，原生行为/样式不变）与 `!命令` 执行/提交构建所需 hook（如可行，保持原生 ChatPanel 回归测试通过）；`ModeChip` 支持外部传入各档说明/禁用/警告/进行中状态。
- [ ] **T028** 数据源 tab：`SessionSourceTabs.tsx` 接到项目会话面板顶部（默认「灵壳」）；`App.tsx` 增加 `source` 状态与每平台上次选中会话；原生 `ProjectList` 行为不变；切换 tab 保持原生 `ChatPanel` 挂载、运行状态和选中会话。
- [ ] **T029** 外部会话列表 `ExternalSessionList.tsx` + `useExternalSessions.ts`：平台 tab 下按项目分组/过滤/排序展示、刷新、错误/空状态/CLI 未安装提示、设置入口、新建对话入口；竞态丢弃过期响应；原生拖拽排序/归档/项目归属只在灵壳 tab。
- [ ] **T030** 会话详情 `ExternalTimeline.tsx` + `ExternalChatPanel.tsx` 只读态：复用现有消息/Markdown/思考/工具组件与样式；系统/摘要/解析警告/用量/模型展示；源文件缺失/错误状态；loading 骨架；外部会话状态与原生隔离。
- [ ] **T031** 复用输入框 `useExternalComposer.ts` + `ExternalChatPanel` 接入现有 `Composer`：保留 `@` 上下文（`useAtMenu`）、附件/拖拽/粘贴（`useAttachments`）、终端块、`!命令`、Skill 选择（解析 Skill 指令正文）、模板/手册、预览状态按四档映射；提交收集结构化载荷（text/skills/attachments/termBlocks，**不含模型/权限**）调 `external.send`；乐观消息显示原话+标签；源文件重读后尽量用现有 split 函数还原标签，否则展示完整文本并标明含上下文。补组件/交互测试。
- [ ] **T032** 模型选择器 `ExternalModelMenu.tsx` + `useExternalControls.ts`：仅当 CLI 提供模型列表时渲染（显示 CLI 返回模型 + 默认项）；CLI 无法获取模型时不渲染 model 槽位、不显示模型设置、发送不涉及模型；**选中模型时立即调用 `external.setModel`，等待 CLI 结果，成功更新、失败回退并提示，切换中显示进行态**；刷新模型；不保存到 LingShell 配置、不随发送传参；测试覆盖有/无模型列表、切换成功/失败与「发送不含模型」。
- [ ] **T033** 权限选择器：复用 `ModeChip` 四档 + 适配器映射说明/不可用原因/危险档警示；**选中档位时如 `needsRiskConfirm` 先用现有确认弹窗确认（取消不调用、不改变选择），确认后立即调用 `external.setPermissionMode`，等待 CLI 结果，成功更新、失败回退并提示**；切换中显示进行态；CLI 不支持在线切换/终端运行中时禁用并说明；不在发送时携带权限；测试切换调用、确认/取消、失败回退。
- [ ] **T034** 运行与交互状态 `useExternalRuns.ts`：按 `platform+sessionId/draftId` 保存流式事件/状态/等待交互；运行中显示停止、禁用并发发送；新会话返回 id 后绑定当前选中并刷新列表；完成后按源文件校准并刷新；切 tab/会话不丢；切换回原生不影响原生运行。控制切换状态（模型/权限）独立于消息运行状态。
- [ ] **T035** 交互卡片 `ExternalInteractionCard.tsx` + 时间线嵌入：复用确认/提问卡样式展示权限申请、提问（单选/多选/文本）、计划确认、未知交互；等待态/已处理/已取消；用户操作调 `external.respondInteraction`；等待时禁用发送；无自动允许；停止/退出取消。
- [ ] **T036** 终端兜底 UI：交互不支持时显示明确提示与「在终端中打开」；打开后显示会话「终端交互运行中」横幅并禁用该会话输入框与模型/权限切换，其它会话不受影响；监听源文件刷新展示终端中产生的内容；终端结束/安全解锁后恢复输入并刷新；补交互测试。
- [ ] **T037** 设置页「AI 客户端」`ExternalClientSettings.tsx`：平台数据目录/会话数/CLI 路径版本、自定义路径与目录、重新检测、刷新模型（CLI 提供模型列表时更新；无则说明将使用 CLI 当前模型）、打开目录、清缓存；不保存模型/权限偏好；更新 `settings/titles.ts`、`SettingsModal.tsx`、重新生成 `settingsIndex.gen.ts` 快照；测试。

## Phase 6: 文档、i18n、验证与回归

- [ ] **T038** 新增界面文案补 `packages/shared/src/i18n/locales/en/` 翻译（含 tab、外部面板、权限映射说明、模型/权限切换状态、交互卡片、终端兜底、设置、错误），跑 `pnpm i18n:check`。
- [ ] **T039** 帮助文档与 README/使用说明更新：外部客户端实时读取、输入框转文本规则、模型（CLI 提供列表时可选、无法获取则不显示设置并使用 CLI 当前模型）/四档权限映射与切换直接调用 CLI、发送消息不携带模型/权限配置、交互桥与终端兜底、限制（本机 CLI、不导入、不代管凭据）；`helpContent.ts` / `helpContent.en.ts` 同步。
- [ ] **T040** 测试补齐与回归：适配器 fixture、假 CLI（普通 + 直接切换模型/权限 + 交互协议 + 不支持交互 + 无模型列表）、输入框转文本单测、四档映射、模型/权限切换直接调用 CLI、发送消息不含模型/权限、恢复/停止/隔离/性能；关键 UI 交互测试；确认既有 `importIpc` 测试、原生 ChatPanel/会话相关测试通过。
- [ ] **T041** 本地校验：`pnpm i18n:check`、`pnpm typecheck`、`pnpm lint`、`pnpm check:structure`、相关包测试与 `pnpm test:ci`、`pnpm build`；真实安装 Claude Code / Codex 时用真实 CLI 做最小验证（模型可用性/模型与权限直接切换/交互协议），未验证项在交付说明中明确列出。
- [ ] **T042** 检查工作区未触碰 `dsh-sessions` 与源客户端数据、无凭据文件读取/写入；更新 CHANGELOG/版本号留到发版流程（版本保持 0.3.4 直到发布准备）。
