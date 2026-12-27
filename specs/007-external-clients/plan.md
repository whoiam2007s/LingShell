# Implementation Plan: 外部 AI 客户端集成（实时会话、输入框复用与 CLI 交互）

**Branch**: `feat/0.4.0-external-clients` | **Spec**: `spec.md`

## Summary

在项目会话面板顶部加入数据源 tab（默认「灵壳」，可切到 Claude Code、Codex 等），切到外部客户端时实时只读展示其本地会话列表与详情；**直接复用现有输入框**，发送时把输入框里的原话 + 上下文/终端块/路径/图片/Skill 统一转成文本追加到用户消息后，作为一条提示词传给客户端 CLI。**模型和权限四档切换是直接调用 CLI 应用并等待结果**（不在发送消息时携带配置）；CLI 无法提供模型列表时不显示模型设置，由 CLI 当前配置模型执行；权限沿用现有四档（预演 / 逐条确认 / 确认一次 / 信任）并由适配器映射为 CLI 原生模式。发送消息只带提示词、会话恢复信息和工作目录，由 CLI 按自身当前状态执行。CLI 的权限申请、提问、计划确认通过结构化交互桥转成会话窗口卡片并回传，不支持的版本降级为终端交互打开并只读刷新会话文件。会话正文不导入 LingShell，不触碰 `dsh-sessions`。

## Technical Context

- **Language / Version**: TypeScript 5.9（Node 22 / Electron 主进程 + React 19 渲染层）；pnpm 9 + Turborepo + Vite 8 + Vitest 4。
- **Primary Dependencies**:
  - 复用：`@lingshell/shared` 的附件文本序列化（`withContextBlocks` / `withPathsBlock` / `composeSkillPrompt` 等）、`apps/ui/src/lib/termBlock.ts` 的 `withTermBlocks`、现有 `Composer` / `ComposerFooter` / `InputActionsMenu` / `useAttachments` / `useAtMenu` / `Skill` / `ModeChip`（需从 `ChatPanel.tsx` 抽出复用）、`AuthRequestItem` / `AskRequestItem` 的卡片样式、`batchExec.ts` 的 `killTree`、`terminal-core` 本地终端。
  - 新增建议：`cross-spawn`（安全解析 Windows `.cmd`/`.bat` 并以参数数组传参，不拼 shell）；需同步并验证 `pnpm-lock.yaml`。
  - 无新增原生模块。
- **Storage**:
  - 会话正文**不落盘**到 LingShell：实时读源文件；详情仅内存 LRU。
  - 仅元数据索引缓存：`<数据目录>/cache/external-sessions/<platform>.json`（标题、路径、时间、id、模型等摘要，**不含正文**，可丢弃重建）。
  - 配置：`<数据目录>/config/external-clients.json`（只存自定义 CLI 路径/数据目录等 LingShell 自身设置；模型/权限状态由 CLI 自己持有，不在 LingShell 保存或随消息携带；不含凭据）。
  - 粘贴图片转文本用的临时文件：`<数据目录>/cache/external-attachments/`（有上限/可清理；仅用户发送的图片副本）。
  - **绝不写入** `<数据目录>/sessions/dsh-sessions`。
- **Testing**: Vitest；fixture JSONL 覆盖解析/索引/详情；假 CLI 覆盖流式输出、恢复/新会话、停止/进程树，以及**直接切换模型/权限的控制入口**（验证切换时立即调用 CLI、发送消息参数里没有模型/权限配置）；另一个**支持结构化交互协议的假 CLI**（从 stdin 读控制响应、向 stdout 发权限申请/提问）验证交互桥；另测不支持交互桥的假 CLI 降级与终端兜底、无模型列表时输入框不显示模型设置。500 会话样例验证性能与读取范围。
- **Target Platform**: Windows 10/11 优先，兼容 macOS / Linux；CLI 兼容 `.cmd` / `.exe` 与 POSIX 可执行文件。

## Project Structure

```text
packages/external-clients/                  新增包（纯 Node 逻辑，不依赖 Electron）
  package.json
  src/index.ts
  src/types.ts                              适配器、模型（含不可用状态）、权限映射、控制状态、交互请求、运行事件类型
  src/platforms.ts                          统一平台元数据（供本包与现有 importIpc 共用）
  src/adapters/claude.ts                    Claude Code 列表/详情解析、模型获取与直接切换、四档权限映射与直接切换、CLI 运行参数与 stdout 事件/交互协议
  src/adapters/codex.ts                     Codex 同上
  src/adapters/index.ts                     适配器注册表
  src/sessionIndex.ts                       实时会话索引：发现/stat 指纹/有界元数据读取/增量刷新/元数据缓存/watch 防抖
  src/detail.ts                             按需流式详情解析 + 内存 LRU + stat 失效 + 取消
  src/detect.ts                             CLI 与数据目录探测、版本/能力/模型检测
  src/config.ts                             配置读写（无凭据、不保存模型/权限状态）
  src/prompt.ts                             若共享层不够：图片暂存 + 调共享转文本函数（主要纯函数放 shared）
  src/runner.ts                             子进程、双向 stdio（交互桥）、stdout 解析、停止/进程树、并发上限
  src/control.ts                            模型/权限直接切换动作：调用 CLI 控制入口、等待结果、串行/失效处理
  src/*.test.ts / src/__fixtures__/         单测、样例会话、假 CLI（普通 + 直接切换模型/权限 + 交互协议 + 无模型列表）

packages/shared/src/
  protocol/external.ts                      外部客户端 DTO：平台/模型可用性/四档权限映射/控制状态/会话摘要详情/交互请求/运行事件
  protocol/client/external.ts               AppClient external 域接口
  protocol/client/index.ts                  组合 ExternalApi
  protocol/events.ts                        external:sessionsChanged / external:runEvent / external:controlStateChanged / external:interaction*
  ai/externalPrompt.ts                      输入框载荷 → CLI 文本提示词纯函数（复用 attachments/termBlock 格式）+ 单测
  ai/appSettings.ts                         可选：AI 只读查询客户端状态

apps/desktop/src/main/external/
  register.ts                               实例化索引/详情/探测/运行器/控制动作，注册 IPC，终端运行关联，退出清理
  externalIpc.ts                            external:* 处理、事件转发、控制切换、交互响应
  terminalLaunch.ts                         在本地终端交互打开 CLI；记录会话↔终端关联；结束后刷新/解锁
  externalIpc.test.ts                       IPC/直接切换/交互桥/终端兜底/隔离测试

apps/desktop/src/main/ai/importIpc.ts        改为复用 platforms.ts 元数据，行为不变
apps/desktop/src/main/ipc.ts                 装配外部客户端域
apps/desktop/src/preload/index.ts            通道暴露
apps/ui/src/client/transports/ipc/external.ts  渲染层实现

apps/ui/src/features/sessions/
  SessionSourceTabs.tsx                      项目会话面板顶部数据源 tab
apps/ui/src/features/clients/
  ExternalSessionList.tsx                    左侧外部会话列表（分组/过滤/刷新/新建/空状态）
  ExternalChatPanel.tsx                      会话窗口（详情 + 草稿 + 流式运行 + 交互卡 + 输入框）
  ExternalTimeline.tsx                       统一时间线展示（复用现有消息/思考/工具样式）
  ExternalInteractionCard.tsx                权限申请/提问/计划确认卡片（复用现有确认/提问卡样式）
  useExternalSessions.ts                     列表加载/刷新/竞态
  useExternalControls.ts                     模型/权限切换状态（直接调用 CLI、进行中/失败回滚/CLI 当前状态）
  useExternalRuns.ts                         消息运行与交互状态（按 platform+session/draft 保存，切走不丢）
  ExternalModelMenu.tsx                      来自 CLI 的模型选项（CLI 无模型列表时不渲染输入框 model 槽位）
  useExternalComposer.ts                     复用输入框附件/@/Skill/模板/`!命令` 状态与提交构建（供 ExternalChatPanel）
  ExternalClientSettings.tsx                 设置页「AI 客户端」
  index.ts
apps/ui/src/features/chat/
  ModeChip.tsx                               （从 ChatPanel.tsx 抽出四档权限 chip，原生复用不变）
  Composer.tsx                               尽量不改；如需暴露外部提交/禁用状态只加可选 props
apps/ui/src/features/projects/ProjectList.tsx 行为不变，与 tab 容器衔接
apps/ui/src/App.tsx                          数据源状态、左面板 tab、会话窗口切换并保持原生 ChatPanel 挂载
apps/ui/src/features/settings/              新增「AI 客户端」页签、设置索引快照
apps/ui/src/features/help/helpContent*.ts   帮助文档
packages/shared/src/i18n/locales/en/        新增文案英文翻译
```

**Structure Decision**: 解析/索引/运行/适配器/控制动作放独立包，不碰 `dsh-controller` 与 `dsh-sessions`。输入框**不另写一套**：`ExternalChatPanel` 复用现有 `Composer` 及附件/@/Skill/模板能力；把 ChatPanel 中可复用的 `ModeChip`、`!命令` 执行与提交构建逻辑抽成共享组件/hook，保持原生 ChatPanel 行为回归通过。外部会话时间线与交互卡复用现有展示组件/样式。

## Live Reading & Performance Design

（沿用上一版方案，核心不变）

1. **列表只读元数据**：适配器发现会话文件 + `stat` 指纹；新/变更文件只读有界头部（如前 64KB 或 100 行）提取 id/cwd/标题/时间/模型；不统计消息数、不读全文。
2. **增量刷新 + 缓存**：元数据缓存 `<数据目录>/cache/external-sessions/<platform>.json`（仅摘要、原子写、坏缓存重建）；切 tab/聚焦/手动刷新/递归 `fs.watch`（500ms 防抖）触发增量 stat 检查；不支持 watch 的平台退化为切 tab/聚焦刷新；活跃运行中的会话 watcher 刷新暂时跳过，结束后校准。
3. **详情按需流式解析**：点击后读源文件，逐行解析，坏行/未知事件跳过计数；内存 LRU（8 个/64MB，`path+size+mtime` 失效）；不写正文磁盘缓存；>50MB 提示 + 异步加载；请求序号/Abort 丢弃过期结果。
4. **性能验收**：热缓存切 tab ≤200ms；冷扫描 500 会话 ≤5s；10MB 详情首屏 ≤2s；测试断言列表不读全文、缓存无正文。

## Prompt Conversion Design（复用输入框）

### 输入框能力与数据来源

`ExternalChatPanel` 复用现有输入框组件与 hooks：

- 文本输入、Enter/Shift+Enter、发送/停止、输入高度等由现有 `Composer` 提供；
- @ 上下文引用（终端/主机/历史会话/git/容器/k8s 等）使用现有 `useAtMenu`，生成 `ContextAttachment`；
- 文件/目录/图片选择、拖拽、粘贴使用现有 `useAttachments`（注意：外部模式下模型能力不取 LingShell 模型，粘贴位图不做多模态限制，统一转文本路径）；
- 终端块（拖入/附加）与 `!命令` 通过现有终端块能力生成 `TermBlock`；`!命令` 仍在 LingShell 本地终端执行并生成终端块，不把 `!` 原文发 CLI（把 `!命令` 执行/确认逻辑从 ChatPanel 抽成可复用 hook，原生行为不变）；
- Skill 选择沿用现有 Skill 菜单与 `SelectedSkill`；全局 Skill 在外部模式下需要取到指令正文（现有 Skill 库接口读取 SKILL.md/指令；项目 Skill 已有 `body`）；
- 模板/运维手册仍可填入输入框文本；模板内容最终作为用户文本一部分。

### 转换函数与顺序

在 `packages/shared/src/ai/externalPrompt.ts` 新增纯函数（复用现有格式，保证可测与界面可反解）：

```ts
interface ExternalPromptInput {
  text: string
  skills: { name: string; body?: string }[]
  contexts: ContextAttachment[]       // 来自 TurnAttachment kind=context
  termBlocks: TermBlock[]             // 与 apps/ui/src/lib/termBlock.ts 相同结构（或移到 shared）
  paths: { kind: 'file' | 'dir'; path: string }[] // 文件/目录/图片最终路径
}
buildExternalPromptText(input, platform): string
```

最终文本顺序固定：

1. 用户原话（`text.trimEnd()`）；
2. 已选 Skill 文本：名称 + 可读到的指令正文（区别于原生 `/name` 占位，CLI 不认识 LingShell Skill 注入，所以直接附正文；读不到正文则附名称与说明）；
3. 上下文块：复用 `withContextBlocks` 的 `<context type=... name=...>…</context>` 格式；
4. 终端块：复用 `withTermBlocks` 的 `[终端块] 终端「…」…` 格式；
5. 本地路径块：复用 `withPathsBlock` 的 `[附带的本地路径]` 格式（包含文件/目录/图片路径；Windows 同时给 Git Bash 路径）；
6. 空用户文本但有附件/上下文/Skill 时仍生成合法提示词；全部为空则阻止发送。

图片处理：

- 有本地路径的图片：直接作为文件路径进入路径块；
- 粘贴/拖入的无路径位图（`TurnAttachment.kind=image`，含 base64）：主进程在发送前落盘到 `<数据目录>/cache/external-attachments/<hash>.<ext>`（按内容 hash 去重、启动/超过上限时清理旧文件），再把该临时路径加入路径块。CLI 通过自身文件读取能力使用它；LingShell 不把它注入模型消息块（因为 CLI 只收文本提示词）。
- 主进程最终以转换后的整段文本作为提示词参数传给 CLI；UI 乐观气泡显示原始用户文本 + 附件/上下文标签；从源文件重读后，对已知格式尽量用现有 `splitContextBlocks` / `splitPathsBlock` / `splitSkillPrompt` / `splitTermBlocks` 还原为用户原话 + 标签展示，无法还原时显示完整文本并标注「含上下文附件」。

转换函数单测：顺序、各类型内容、转义/边界（含 `</context>` 等）、空文本、图片路径、Skill 正文、不含 shell 注入。

## Model & Permission Switching（切换即调用 CLI）

### 原则

- **模型和权限状态由 CLI 自己持有**。LingShell 不保存模型/权限偏好，也不在发送消息时把模型/权限参数带给 CLI。
- 切换模型/权限档时，主进程**立即调用适配器定义的 CLI 直接设置入口**（例如向 CLI 当前会话发控制请求、调用 CLI 子命令或 CLI 自己的配置命令；具体机制按实际 CLI 版本验证），等待 CLI 返回结果后更新界面状态；失败或被拒绝则保留原值并提示错误。
- 新建对话尚未绑定 session 时切换：适配器按其支持的直接方式调用 CLI（如 CLI 自身设置命令，或在目标 cwd 启动控制会话）并以其结果为准；CLI 不支持直接切换时，对应选项禁用并说明原因，**不**回退成发送消息时携带配置。
- 切换进行中显示进行态；快速连续切换按序/以最后 CLI 返回状态为准，过期响应不覆盖新状态。

### 模型

- 适配器 `models(ctx)` 只通过 CLI 自身能力/配置获取模型列表和当前默认项（实现时按实际版本验证）。
- 返回 `{ available: boolean; options: { id, label, isDefault? }[] }`：
  - CLI 能提供模型列表时：`available=true`，包含 CLI 当前默认项；
  - CLI 无法提供模型列表时：`available=false`、`options=[]`。**不回退常用模型列表、不提供自定义模型输入**；输入框不渲染模型设置（`Composer` 的 `model` 槽位不渲染），发送消息不涉及模型参数，由 CLI 当前配置模型执行。
- UI 模型选择切换时调用 `external.setModel({ platform, sessionId?, draftId?, model })`：
  - 适配器执行 `setModel`：直接调用 CLI 设置模型并等待结果；成功时返回 CLI 确认后的当前模型状态并推送 `external:controlStateChanged`；失败抛出可读错误。
  - 当前有运行中的消息时：CLI 支持在运行中直接切换则立即调用；不支持则禁用切换并提示需等待/停止本轮（不排队塞到下一次发送参数里）。
  - UI 仅以 CLI 确认后的状态作为选中值；不把模型写入 `external.send`。
- 不使用 LingShell 的模型配置/API Key；CLI 模型不可用由 CLI 自己报错并展示。设置页「刷新模型」只刷新 CLI 返回的模型列表。

### 权限四档映射与切换

- 直接把 `ChatPanel.tsx` 中的 `ModeChip` 提取为共享组件（原生 ChatPanel 行为不变），外部会话输入框 `mode` 槽位复用它，仍是原来的四档：
  - `preview` 预演 → 只读排查/出方案，不执行写操作；
  - `confirm` 逐条确认 → 每条写操作/命令需确认；
  - `auto` 确认一次 → 同类操作批过一次后记住，越界/危险仍问；
  - `trust` 信任 → 工作区高自主，但外部 CLI 的原生模式语义可能更宽，界面标注映射。
- 适配器声明每个 `ExecMode` 的映射：
  ```ts
  interface ExternalPermissionMode {
    mode: ExecMode
    supported: boolean
    unsupportedReason?: string
    cliMode: string                 // 展示的 CLI 原生模式名
    description: string             // 映射后的实际语义
    needsRiskConfirm?: boolean      // 映射到 bypass/full-access 时切换前确认
  }
  ```
- 候选映射（实现时按安装版本 `--help`/实测校准并写进适配器）：
  | LingShell 四档 | 目标语义 | Claude Code 候选 | Codex 候选 |
  |---|---|---|---|
  | 预演 preview | 只读/方案 | plan / 只读工具集 | read-only 沙箱、禁写/禁审批 |
  | 逐条确认 confirm | 逐项审批 | default/ask + 交互桥（需支持权限提示协议；不支持则禁用该档或提示换终端/预演） | workspace/read-only + on-request 审批 + 交互桥 |
  | 确认一次 auto | 记忆批准/自动，越界仍问 | acceptEdits + 交互桥处理剩余请求 | workspace-write + 自动/记忆审批 + 交互桥处理越界 |
  | 信任 trust | 高自主 | bypass 类模式（风险提示 + 切换前确认） | danger-full-access 类模式（风险提示 + 切换前确认） |
- UI 在四档选项的提示里显示「映射为 <CLI 模式>」与语义差异；不可用档位置灰并显示原因。
- 用户选中某档时调用 `external.setPermissionMode({ platform, sessionId?, draftId?, mode, riskAck? })`：
  - 映射含绕过审批/完整访问（`needsRiskConfirm`）时，先弹现有 `ConfirmDialog` 风险确认，确认后才调用 CLI；取消不调用、选择保持原档；
  - 主进程通过适配器直接调用 CLI 应用映射后的原生模式并等待结果；成功更新 chip 并广播状态，失败保留原档并提示；
  - 切换进行中显示进行态；运行中 CLI 不支持在线切换时禁用并说明；
  - 发送消息不携带权限/模式参数。
- 默认档展示以 CLI 当前会话/配置的实际模式为准；若适配器能读到 CLI 当前模式且属于四档映射，则显示对应档位，否则显示 CLI 当前模式说明并允许切换。若 CLI 不支持某档直接切换，该档禁用并写明原因。

## CLI Interaction Bridge & Terminal Fallback

### 结构化交互桥（支持协议的 CLI/版本）

- 能力声明：适配器返回 `interactions: { permission: boolean; question: boolean; plan: boolean; transport: 'stdio' | ... }`，由版本探测/实测确定。
- 统一交互模型（`packages/shared/src/protocol/external.ts`）：
  ```ts
  type ExternalInteraction =
    | { id: string; kind: 'permission'; title: string; detail?: string; tool?: string; command?: string; risk?: 'safe' | 'dangerous'; options: ('allow_once' | 'allow_session' | 'deny')[] }
    | { id: string; kind: 'question'; question: string; header?: string; options?: { label: string; description?: string }[]; multiSelect?: boolean; allowFreeText?: boolean }
    | { id: string; kind: 'plan'; title: string; summary?: string; steps?: string[] }
    | { id: string; kind: 'unknown'; rawText: string }
  type ExternalInteractionResponse =
    | { interactionId: string; decision: 'allow_once' | 'allow_session' | 'deny' }
    | { interactionId: string; answers: string[] }
  ```
- 运行器：
  - 适配器声明使用双向 stdio 协议时，`runner` 保持 stdin 可写；stdout 逐行解析时区分普通输出事件与交互请求事件，交适配器翻译为 `ExternalInteraction`；
  - 主进程把 pending interaction 存入运行上下文并推送 `external:runEvent`（kind=interaction），等待 `external.respondInteraction(runId, response)`；
  - 收到回答后由适配器编码为 CLI 协议响应写入 stdin（并做新行/JSON 安全序列化）；交互卡片状态更新为已允许/已拒绝/已回答并留在时间线；
  - 等待期间运行状态为 `waiting_interaction`，界面禁用发送、显示停止按钮；无超时自动允许；停止/取消/应用退出时终止进程并把 pending 交互标记 cancelled/denied；
  - 若 CLI 发出未知类型交互：渲染 `unknown` 卡片（展示原文 + 允许/拒绝/终端打开/停止），无法安全回传则不允许自动放行，提供终端兜底。
- 具体协议候选（实现前用真实 CLI 版本 + `--help`/官方协议验证）：
  - Claude Code：结构化流式 JSON 输出 + 双向控制通道 / 权限提示回调 / MCP 权限提示工具等（按版本能力选择）；模型/权限直接切换优先复用其控制协议（如控制请求 `set_model` / `set_permission_mode` 类能力，按版本验证）；ask question 工具/计划确认映射到提问/计划卡片；
  - Codex：非交互 JSON 流或 app-server/JSON-RPC 协议中的审批、用户输入、模型/权限控制请求；
  - 任何版本不支持的交互或直接切换类型标记能力为 false，不硬猜协议。
- 交互卡片复用现有样式组件（`AuthRequestItem` / `AskRequestItem`）：权限卡显示工具/命令/说明与允许一次、会话内允许（若 CLI 支持）、拒绝；提问卡支持单选/多选/自由输入；计划卡支持批准/拒绝。

### 不支持的降级与终端兜底

- 发送前：若所选权限档需要交互桥而该平台/版本不支持，该档直接不可用/置灰并提示原因；若运行时仍收到无法桥接的交互：
  - 不自动允许，不解析终端提示符猜测回答；
  - 发出明确事件/卡片：「<客户端> 需要交互确认，但当前版本不支持在 LingShell 内回答」，提供「在终端中打开」「停止」按钮；
  - 进程若无法继续交互则停止并释放，不挂死。
- 终端兜底 `external.openInteractive({ platform, sessionId?, cwd? })`：
  - 用现有 `terminal-core`/终端管理创建本地终端，cwd 为会话项目目录（或新对话选定目录），向终端发送适配器的交互式启动命令（已有会话带恢复参数；不拼用户输入）；
  - 主进程记录 `{platform, sessionId|draft, terminalId}` 关联；外部面板显示该会话「终端交互运行中」，禁用该会话输入框与模型/权限切换，其它会话不受影响；
  - 会话窗口订阅索引刷新事件，实时展示 CLI 在终端写入的源会话更新（不接管终端 UI，不解析终端内容）；
  - 终端进程退出/终端关闭后解除关联并刷新详情/列表；若终端已退出但界面未感知，提供「刷新并恢复输入」安全解锁；若用户在终端中新建了会话，刷新后列表出现该会话，界面可按 cwd/时间提示用户选择。
- 交互与终端兜底的测试：交互协议假 CLI（从 stdin 读取响应，校验允许/拒绝/回答格式并继续输出）；不支持交互的假 CLI（输出需交互提示，验证界面显示兜底不自动放行）；终端启动单元测试（cwd、恢复参数、不拼用户输入、会话关联/解锁）。

## IPC & Protocol（示意）

- `external.platforms()`：平台列表（能力、数据目录状态、CLI 路径/版本、模型可用性与列表、四档权限映射、控制状态、交互能力）；
- `external.listSessions(platform, opts?)` / `external.getSession(platform, id)` / `external.refresh(platform)`；
- `external.refreshModels(platform)` / `external.saveConfig(patch)` / `external.detect()` / `external.clearCache(platform?)`；
- **模型/权限直接切换**：
  ```ts
  external.setModel({ platform, sessionId?, draftId?, model }): Promise<ExternalControlResult>
  external.setPermissionMode({ platform, sessionId?, draftId?, mode, riskAck? }): Promise<ExternalControlResult>
  // ExternalControlResult: { ok: true; state: ExternalControlState } | { ok: false; error: string; state?: ExternalControlState }
  ```
  主进程通过适配器的直接 CLI 设置入口应用并等待结果；不进入消息发送队列；成功后发送 `external:controlStateChanged`。
- **发送消息（不含模型/权限配置）**：
  ```ts
  interface ExternalSendRequest {
    platform: string
    sessionId?: string       // 已有会话 → resume
    draftId?: string         // 新对话
    cwd?: string             // 新对话工作目录
    text: string             // 用户原话
    skills?: { name: string; body?: string }[]
    attachments?: TurnAttachment[] // contexts / files / dirs / images（复用现有类型）
    termBlocks?: TermBlock[]
  }
  ```
  主进程负责：图片暂存、调用共享 `buildExternalPromptText` 组装最终提示词、适配器只拼装会话恢复/新会话/cwd/提示词参数启动 runner、推送事件。**不向 CLI 传模型或权限参数**。
- `external.respondInteraction({ runId, interactionId, response })`；
- `external.openInteractive({ platform, sessionId?, cwd? })`；
- 事件：`external:sessionsChanged`、`external:runEvent`（started/delta/item/interaction/interactionResolved/completed/error/status）、`external:controlStateChanged`、终端关联事件。
- 新增 IPC 后执行 `node scripts/check-protocol.mjs --write` 更新协议快照。

## UI Design

### 1. 项目会话面板 tab

- App 状态 `source: 'lingshell' | platformId`（默认 `lingshell`，可 localStorage 记忆）；每个外部平台记住上次选中会话。
- `lingshell` 渲染现有 `ProjectList`（拖拽/归档/项目归属/搜索完全不变）。
- 外部平台渲染 `ExternalSessionList`：按 cwd 分组、按更新时间倒序、标题/路径过滤、刷新/新建对话/设置入口；空/错误/CLI 未安装状态分别提示；不做原生管理操作。
- 切换 tab 不改变原生 `activeId` 与 `ChatPanel` 挂载状态。

### 2. 会话窗口 `ExternalChatPanel`

- 原生 `ChatPanel` 在外部 tab 激活时保持挂载但隐藏，切回恢复。
- Header：客户端徽标/名称、会话标题、项目目录、运行/等待交互状态、刷新、在终端中打开、设置入口。
- Timeline：`ExternalTimeline` 复用现有消息/Markdown/思考/工具卡片样式；系统/摘要轻量卡；顶部解析警告；用量/模型信息；交互卡片嵌入时间线（等待中/已处理/已取消）。
- 空/新建对话：提示选择左侧会话或直接输入开新对话；工作目录选择器（默认当前原生会话工作目录/最近目录）；发送首条创建 draft 并绑定新 session id。
- 运行中/等待交互中：显示状态与停止；完成后按源文件重读校准并刷新列表；错误显示退出码与摘要；CLI 缺失或会话不可恢复时禁用输入并提示。

### 3. 输入框（复用现有）

- `ExternalChatPanel` 直接使用现有 `Composer` + `useAttachments` + `useAtMenu` + Skill 选择 + 模板/手册 + 终端块/`!命令` 等（抽出的共享 hook/组件供原生与外部共用，原生回归测试保证不变）。
- `model` 槽位：仅当适配器从 CLI 获取到模型列表时渲染 `ExternalModelMenu`；拿不到模型列表时**不显示模型设置**（Composer 的 `model` 槽位传空），发送消息不涉及模型参数，交给 CLI 当前配置模型执行。
- 模型切换（`useExternalControls`）：选中后立即调用 `external.setModel`，等待 CLI 结果；切换中显示进行态并避免重复提交，成功以 CLI 返回状态更新，失败回退原值并提示；运行中 CLI 不支持在线切换时禁用并说明。**不在发送时携带模型**。
- `mode` 槽位：抽出的 `ModeChip` + 适配器四档映射（提示中显示 CLI 原生模式、不可用原因、危险档位风险）；`usage` 可显示本次运行 token/耗时（有则显示）。
- 权限切换（`useExternalControls`）：选中某档时若 `needsRiskConfirm` 先用现有 `ConfirmDialog` 确认；确认后立即调用 `external.setPermissionMode`，等待 CLI 结果，成功更新、失败回退原档并提示；取消不调用、不改变选择；运行中不支持在线切换时禁用并说明。**不在发送时携带权限配置**。
- 提交：校验非空/非仅空白 → 乐观显示用户消息与原附件/上下文标签 → 调 `external.send`（只传结构化输入载荷与会话信息，主进程转文本）；清空输入框与附件（发送失败则保留）。运行中发送按钮变停止。
- 运行状态在 App 层 `useExternalRuns` 按 `platform + sessionId/draftId` 保存，切换 tab/会话不丢流式状态；原生 ChatPanel 运行不受影响。模型/权限切换状态独立保存，不与消息运行混淆。
- 新对话绑定：`draftId` → 运行事件返回 `sessionId` 后更新当前选中并刷新列表；后续消息走 resume。

### 4. 设置与扩展

- 设置页签「AI 客户端」：每平台数据目录/会话数/CLI 路径版本/自定义路径与目录/重新检测/刷新模型（有模型列表时更新，无则提示「将使用 CLI 当前模型」）/打开目录/清缓存；不展示/不保存凭据，不保存模型/权限偏好。
- `importIpc.ts` 复用平台元数据，现有配置导入回归不变。
- 扩展性：仅支持列表/详情的测试适配器 → tab 与详情可用、输入框禁用并说明。

## Decisions

- **实时读取、不导入**：客户端数据为唯一事实源；性能靠元数据有界读 + 增量 stat + 元数据缓存 + 按需流式详情 + LRU + 事件防抖刷新。
- **沿用现有输入框并转文本**：用户熟悉 @ 上下文、终端块、附件、Skill、模板；CLI 只收文本提示词，因此把输入框信息按现有格式序列化并追加在用户原话后，界面显示仍还原为原话+标签；不在 UI 中丢掉输入内容。
  - 备选：为 CLI 另做精简输入框——不再采用，体验割裂。
- **模型/权限切换直接调用 CLI，发送消息不带配置**：模型与权限由 CLI 持有；切换时调用 CLI 的直接设置入口并等待结果，失败回滚；CLI 无模型列表时不显示模型设置；发送请求只带提示词/恢复信息/cwd，适配器不给发送参数添加模型或权限选项。
  - 备选：在发送消息时把模型/权限作为参数带给 CLI——不再采用，与「切换即调用 CLI」不一致。
  - 备选：拿不到模型列表时回退常用列表/自定义输入——不再采用，直接使用 CLI 当前模型。
  - 备选：另设只读/工作区/完全访问三档——不再采用，统一复用现有四档。
- **CLI 交互通过结构化桥优先、终端兜底**：有双向结构化协议就转成会话窗口卡片并回传结果；没有就明确告知并打开真实终端交互，LingShell 只读刷新源文件，不解析/猜测终端提示符、不自动允许。
- **外部会话独立面板与存储域**：不把外部 CLI 伪装成 dsh 会话；不写 `dsh-sessions`；原生 ChatPanel 保持挂载。
- **输入框转换与图片暂存放主进程 + shared 纯函数**：保证提示词构造单一可测；粘贴图片落独立缓存临时文件后按路径附入文本，不假装 CLI 支持图像块。
- **新增 `cross-spawn`**：Windows `.cmd` 需安全解析参数数组；若不接受依赖则适配器内实现并单测安全 quoting。

## Risks / Trade-offs

- **各 CLI 交互协议/模型列表/权限模式/直接切换能力随版本变化** → 适配器能力探测 + 版本帮助校准 + 假 CLI 测试；实现后用真实 Claude/Codex 最小样例验证；不支持的直接切换/交互明确禁用或降级终端，不硬编码猜测。
- **CLI 只支持启动参数、不支持运行中/会话级直接切换模型或权限** → 对应选项禁用并说明原因，不在发送消息时偷偷携带配置（否则违背「切换直接调用 CLI」），也避免用户以为切换成功。
- **CLI 无法提供模型列表** → 不显示模型设置，发送消息不涉及模型参数，由 CLI 当前配置模型执行；设置页说明当前使用 CLI 模型。
- **快速连续切换模型/权限或切换与发送并发** → 控制动作串行/带版本号，只接受最新结果；切换中显示进行态；必要时与发送互斥/提示等待。
- **四档映射语义不完全等价**（例如「信任」映射到 CLI 的绕过/全权限可能比 LingShell 更宽） → 映射表与提示明示差异；完整访问/绕过审批在切换前确认；默认档与不支持时按 CLI 实际状态显示/禁用。
- **输入框转文本格式与已有反解不一致** → 复用既有 `withContextBlocks`/`withPathsBlock`/`withTermBlocks` 格式；新 Skill/图片格式集中在一个 shared 函数并测试；无法反解时保留完整文本展示。
- **实时扫描/大文件性能** → 元数据有界读、增量 stat、缓存只含摘要、流式详情、LRU、可取消；实测阻塞再考虑 worker/分片 yield。
- **文件监听平台差异** → watch + 防抖，失败回退切 tab/聚焦/手动刷新。
- **CLI 运行/终端兜底与源文件读取冲突** → 活跃运行期间跳过 watcher 重读；终端兜底标记会话运行中并禁用输入；结束后刷新校准。
- **权限与安全** → 参数数组传参、不拼 shell、不读凭据、交互不自动允许、停止/退出杀进程树、映射到 bypass 切换前确认。
- **误触 `dsh-sessions`** → 外部缓存/配置独立目录；隔离测试 + 原生会话回归。
- **抽共享组件造成原生回归** → `ModeChip`/`!命令`/Composer 抽取后跑现有 ChatPanel 相关测试与手工回归；能不改 Composer 就不改。
- **锁文件不同步** → 新增依赖后 `pnpm install --lockfile-only` + frozen 验证，随功能提交。

## Migration Plan

- 无既有数据迁移；首次使用自动创建独立缓存/临时附件目录与 CLI 配置（只含 CLI 路径/数据目录）。
- 回滚：移除 tab/外部面板/IPC/适配器并清理 `<数据目录>/cache/external-sessions/`、`cache/external-attachments/`、`config/external-clients.json`；源客户端数据从未被 LingShell 修改，不影响原生会话。
- 版本号保持 0.3.4；功能与文档测试完成后按项目 7 步发版流程升到 0.4.0 并写入 CHANGELOG（含锁文件检查）。
