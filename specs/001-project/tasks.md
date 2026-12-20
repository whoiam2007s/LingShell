# Tasks: 项目（Project）

**Input**: `spec.md` + `plan.md`

**Format**: `- [ ] T### [P] [US#] 描述（含文件路径）`
- `[P]` = 可并行（不同文件、无依赖）
- `[US#]` = 归属哪个用户故事

## Phase 1: Setup

- [ ] T001 [P] 定义 `ProjectMeta`（id/name/`rootDir`/`extraDirs`/createdAt/lastActiveAt/pinned/archived/defaultAgentId）、`ProjectDir`（path/isRoot/available）、`ProjectActivity`（at/sessionId/kind/target/ok）、`ProjectView`（ProjectMeta + 会话数 + 记忆数），`SessionMeta` 加 `projectId?`（`packages/shared/src/protocol/types.ts:893` 附近）。验收：`pnpm typecheck`
- [ ] T002 [P] 导出新类型与纯函数（`packages/shared/src/protocol/index.ts`、`packages/shared/src/index.ts`）。验收：`pnpm typecheck`
- [ ] T003 [P] 新增界面文案（项目/未归类/新建项目/主目录/关联目录/登记文件夹/目录不可用/最近活动等）到 `packages/shared/src/i18n` 词典，中英各一份。验收：`pnpm i18n:check`

## Phase 2: Foundational

- [ ] T004 [P] 新建 `packages/config/src/ProjectStore.ts`（仿 `SessionStore.ts` 的 read/upsert/remove/touch + `list()` 过滤缺字段的脏数据；`extraDirs` 缺省按 `[]`），并补 `ProjectStore.test.ts`（增删改、排序、多目录往返、脏数据不抛错）。验收：`pnpm --filter @lingshell/config test`
- [ ] T005 [P] 新建 `packages/config/src/ProjectActivityStore.ts`：`append(projectId, entry)` 追加 JSONL、`recent(projectId, n)` 读最近 n 条、超 2MB 或超 500 条滚动淘汰；写文件放 `<配置目录>/projects/<id>/activity.jsonl`。补单测（追加/读取/淘汰/文件损坏降级）。验收：`pnpm --filter @lingshell/config test`
- [ ] T006 [P] `packages/config/src/index.ts` 导出两个新 Store。验收：`pnpm typecheck`
- [ ] T007 在 `apps/desktop/src/main/services.ts` 实例化 `ProjectStore` / `ProjectActivityStore`（与 `SessionStore` 同一处装配）。验收：`pnpm typecheck`
- [ ] T008 新建 `apps/desktop/src/main/projects/register.ts`：`project:list|create|update|remove|setSessionProject|activity|clearActivity|dirs`，参考 `ai/memoryIpc.ts` 的 handle 写法；`create` 校验名称非空、主目录存在、关联目录去重且不与主目录重复（不存在时给警告但允许保存，兼容网络盘未挂载）。验收：手工调 IPC 能建/删多目录项目
- [ ] T009 在 `packages/shared/src/protocol/client/` 声明项目 API 方法，`apps/ui/src/client/transports/ipc/` 补调用，`HttpTransport.ts` 补桩。验收：`node scripts/check-protocol.mjs --write && pnpm check:structure`

## Phase 3: User Story 1 - 项目管理交互 (P1)

- [ ] T010 [US1] `DshController.createSession`（`packages/dsh-controller/src/DshController.ts:1181` 附近）接受 `projectId`，写入 `SessionMeta`；新增 `setSessionProject(sid, projectId | null)`：只改归属，**不动 `workDir`**。验收：包内单测 + 手工建会话看 `sessions.json`
- [ ] T011 [US1] 项目内新建会话默认主目录：`agent:createSession` 透传 `projectId`，未显式传 `workDir` 时主进程取项目 `rootDir`（`apps/desktop/src/main/ai/register.ts:418`、`apps/desktop/src/main/projects/register.ts`）；**不校验** `workDir` 是否属于项目目录。验收：不传目录 = 主目录；传任意目录都生效
- [ ] T012 [US1] `apps/ui/src/App.tsx` 增加项目状态（`projects`、`activeProjectId`）与加载/刷新（参考 `refreshSessions` `:161-165`），启动恢复（`:285-309`）优先恢复上次项目。验收：重启后回到上次项目
- [ ] T013 [US1] 新建 `apps/ui/src/features/projects/ProjectList.tsx`：左栏项目分组（折叠/展开、置顶排序、归档收进「已归档」），项目下挂会话，末尾「未归类」分组；复用 `HistoryDrawer` 的会话行样式。验收：手工验收 spec US1 场景 1/2/3
- [ ] T014 [US1] 新建 `apps/ui/src/features/projects/ProjectDialog.tsx`：新建（名称输入 + 主目录选择 + 关联目录登记可增删）、编辑、改名、置顶、归档、删除（二次确认文案写明「会话会变未归类，不删除」），复用 `ConfirmDialog` 与 `client.system.pickDirectory()`。验收：spec US1 场景 1/4/5
- [ ] T015 [US1] 会话移动：会话行 `⋯` 加「移到项目…」，弹项目列表，确认文案说明「记忆上下文会换成新项目的，工作目录不变」；调 `project:setSessionProject`。验收：spec US1 场景 6
- [ ] T016 [US1] 旧数据落「未归类」：`ProjectList` 里 `projectId` 不存在或指向已删项目时归入未归类，且不报错。验收：用 0.2.7 的 `sessions.json` 启动，全部会话可见
- [ ] T017 [US1] 手工跑 US1 全部 7 个场景并记录结果（`specs/001-project/spec.md`），重点验收场景 2（会话工作目录可改到项目外）与 6（移动不改工作目录）。验收：7/7 通过
- [ ] T035 [US1] 项目目录可用性（仅展示）：主进程 `project:dirs` 用异步 `fs.stat` + 300ms 超时逐个检测，返回 `ProjectDir[]`；`ProjectView` 与 `ProjectDialog` 里显示 ✅/⚠️；主目录不可用时项目节点加标记。此数据**不进入提示词组装路径**。验收：把关联目录改成不存在的路径，界面显示不可用、会话照常对话

## Phase 4: User Story 2 - 项目记忆共享 (P1)

- [ ] T018 [P] [US2] `MemoryScope` 加 `'project'`（`packages/shared/src/ai/memory.ts:7`）；`normalizeMemory` 支持 project 且必须给 target；补 `memory.test.ts` 用例。验收：`pnpm --filter @lingshell/shared test`
- [ ] T019 [US2] `relevantCards` / `buildMemoryContext` / `filterMemory` / `memoryScopeText` 扩项目段（新增 `projectId` + 项目名入参），项目卡排在主机卡之前、全局卡之后；`memoryConsolidate.ts` 的 `SCOPES` 同步加 project。验收：新增单测「项目卡可见 / 项目隔离 / 超限降级为标题行」
- [ ] T020 [US2] 注入接线：`apps/desktop/src/main/ai/memoryIpc.ts:187` 的 `context(hostKeys, window)` 加 `projectId`，`apps/desktop/src/main/ai/register.ts:338` 透传，`packages/dsh-controller/src/DshController.ts:394-399` 组装提示词时带当前会话的 `projectId`。验收：单测 + 手工：A 存卡后 B（不同工作目录）的请求里出现卡内容
- [ ] T021 [US2] `propose_host_memory` 支持 `scope=project`（`packages/dsh-controller/src/terminalTools.ts:1334-1386`）：参数校验用当前会话的 `projectId`，不能伪造；提议卡片显示项目名（`apps/ui/src/features/chat/items/MemoryItem.tsx`）。验收：AI 提议 → 用户保存 → 卡片落到项目
- [ ] T022 [US2] 记忆面板加「项目」筛选（`apps/ui/src/features/memory/`）：scope 下拉增「项目」，选中后按项目过滤；`scopeValue/parseScopeValue` 同步支持。验收：手工筛选正确
- [ ] T023 [US2] 手工跑 US2 全部 5 个场景并记录结果，其中场景 1 必须用「两个工作目录不同的会话」验证。验收：5/5 通过

## Phase 5: User Story 3 - 自动进展沉淀与跨会话检索 (P2)

- [ ] T024 [P] [US3] 新建 `packages/shared/src/ai/project.ts`：`toActivity(tool, input, result)` 纯函数（只有 write/edit/exec/run_on_hosts 与失败才返回条目；命令只留前 200 字），`buildActivityDigest(entries, limit)` 压缩成摘要。补单测。验收：`pnpm --filter @lingshell/shared test`
- [ ] T025 [US3] 活动回流：`DshController` 注入可选回调 `projectActivity(projectId, entry)`，工具结束时调用；主进程接 `ProjectActivityStore.append`（`apps/desktop/src/main/ai/register.ts`、`services.ts`）。验收：改一个文件后 `activity.jsonl` 多一条
- [ ] T026 [US3] `packages/dsh-controller/src/prompt.ts` 注册项目活动 section（order 紧邻 memory `:120-123`），只在会话有 `projectId` 时输出；总量上限 1000 字，超出只列计数。验收：单测 + 手工看请求体
- [ ] T027 [US3] 新会话/后续轮注入同一套组装：`DshController` 每次组装提示词都取项目记忆 + 最近 20 条活动摘要（与 T020/T026 同一函数），不注入项目目录清单。验收：新会话首句能回答「最近改了什么」
- [ ] T028 [US3] 跨会话检索工具 `search_project_history`：`packages/dsh-controller/src/terminalTools.ts` 注册（无授权要求，只读）；主进程 `apps/desktop/src/main/ai/projectSearchIpc.ts` 复用 `chatPlus.search` 并限定项目内会话。验收：AI 能检索到历史会话片段
- [ ] T029 [US3] 新建 `apps/ui/src/features/projects/ProjectView.tsx` 概览：主目录（标「默认」）+ 关联目录列表（各带可用状态、打开按钮）、会话列表、记忆条数、最近 20 条活动、打开规则文件入口。验收：spec US3 场景 1 + FR-014 + SC-003
- [ ] T030 [US3] 手工跑 US3 全部 5 个场景并记录结果，其中场景 2 用「两个不同工作目录的会话」验证。验收：5/5 通过

## Phase 6: Polish

- [ ] T031 [P] 文档：`README.md` / `apps/ui/src/features/help/helpContent.ts`（+ `.en.ts`）/ `CHANGELOG.md` 补项目功能说明（强调「会话各用各的目录，共享的只有记忆」）。验收：`pnpm i18n:check`
- [ ] T032 全量自检：`pnpm typecheck && pnpm lint && pnpm check:structure && pnpm test:ci && pnpm build`。验收：全绿（本机 flaky 用例按既有记忆卡处理）
- [ ] T033 真机冒烟：`pnpm dev` 走一遍「建项目（主目录 + 1 个关联目录）→ 建 2 个会话（一个主目录、一个关联目录）→ A 存记忆 → B 使用 → 看活动流 → 归档/删除项目」。验收：无报错、数据落盘位置符合 plan

## Dependencies & Execution Order

- Phase 1 → Phase 2 → Phase 3/4/5（US1 是地基，US2、US3 可在 T008/T009 之后并行）
- 每个阶段结束是一个可独立验收的检查点
- T009（协议快照）必须在 T008 之后、任何 UI 调用之前跑
- T011 依赖 T008（默认主目录在 IPC 层取）；T035 依赖 T008
- T020 依赖 T018/T019；T021 依赖 T020；T025 依赖 T004/T005；T027 依赖 T020/T026
