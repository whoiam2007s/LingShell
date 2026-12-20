# Implementation Plan: 项目（Project）

**Branch**: `feat/0.3.0` | **Spec**: `spec.md`

## Summary

给会话加一层「项目」：项目 = 名称 + 主目录 + 若干关联目录（仅档案），`SessionMeta` 增 `projectId`；会话的 `workDir` 完全独立，项目只负责归属与共享；项目记忆复用现有记忆库（`MemoryScope` 加 `project`）；会话的工具调用自动沉淀成项目活动流（存应用数据目录，不进 dsh 存档）；左栏从平铺会话改为「项目 → 会话」。

## Technical Context

- **Language / Version**: TypeScript 5.x，Electron 40 主进程 + React 19 渲染层
- **Primary Dependencies**: `@lingshell/shared`（类型/纯逻辑/i18n）、`@lingshell/config`（JSON 存储）、`@lingshell/dsh-controller`（AI 引擎封装）、`@deepseek-ai/dsh-*` 0.2.1-rc.2
- **Storage**: `<配置目录>/projects.json`（项目 + 目录档案）、`<配置目录>/memory.json`（记忆，已有）、`<配置目录>/projects/<projectId>/activity.jsonl`（活动流）、`<配置目录>/sessions.json`（会话，已有，加 `projectId`）
- **Testing**: vitest（包内 `pnpm --filter <pkg> test`）；纯逻辑测试放 `packages/shared`，存储测试放 `packages/config`，控制器行为测试放 `packages/dsh-controller`
- **Target Platform**: Windows 优先（盘符 / 空格 / 中文 / 反斜杠 / UNC），Linux 可用
- **Constraints**: 注入总量 ≤ 6000 字；首轮本地准备 ≤ 200ms（目录可用性检测不在请求路径）；活动流单文件 ≤ 2MB（滚动淘汰）；不改 dsh 存档目录结构

## Project Structure

```
packages/shared/src/
  protocol/types.ts                 # SessionMeta + projectId；ProjectMeta（rootDir + extraDirs）/ ProjectActivity / ProjectDir / ProjectView
  ai/memory.ts                      # MemoryScope 加 'project'；normalizeMemory / relevantCards / buildMemoryContext / filterMemory 扩项目
  ai/project.ts                     # [新] 活动条目规整、活动摘要拼装（纯函数，可测）
  index.ts                          # 导出新增类型与函数
packages/config/src/
  ProjectStore.ts                   # [新] projects.json 增删改查（仿 SessionStore）
  ProjectActivityStore.ts           # [新] projects/<id>/activity.jsonl 追加 + 滚动淘汰 + 读取最近 N 条
  index.ts                          # 导出
apps/desktop/src/main/
  services.ts                       # 实例化 ProjectStore / ProjectActivityStore
  projects/register.ts              # [新] project:* IPC（list/create/update/remove/setSessionProject/activity/clearActivity/dirs）
  ai/register.ts                    # 注入 projectMemory / projectActivity 回调给控制器
  ai/memoryIpc.ts                   # context() 加 projectId
  ai/projectSearchIpc.ts            # [新] 项目内历史会话检索（复用 chatPlus.search）
packages/dsh-controller/src/
  DshController.ts                  # createSession 接受 projectId；组装提示词时带上项目记忆；工具结果回流活动
  prompt.ts                         # 项目活动 section 注册（order 紧邻 memory）
  terminalTools.ts                  # propose_host_memory 支持 project；新增 search_project_history
apps/ui/src/
  App.tsx                           # 项目状态、左栏布局、新建会话带 projectId（workDir 默认主目录）
  features/projects/ProjectList.tsx # [新] 左栏项目分组
  features/projects/ProjectView.tsx # [新] 项目概览（目录档案/会话/记忆/活动）
  features/projects/ProjectDialog.tsx# [新] 新建/编辑项目（名称 + 主目录 + 关联目录登记）
  features/memory/                  # 记忆面板加「项目」筛选
specs/001-project/                  # 本 spec 三件套
```

**Structure Decision**: 项目数据是配置类数据，放 `packages/config`（与 SessionStore/MemoryStore 同级），不新建包；IPC 按现有 `apps/desktop/src/main/<领域>/register.ts` 模式单独成目录；界面按 features 目录惯例新建 `projects/`。

## Decisions

- **项目记忆复用 `MemoryStore`**：`MemoryScope` 加 `'project'`，`target` 存项目 id。不新建存储与注入段，`buildMemoryContext` / `filterMemory` / 整理逻辑全部复用；`normalizeMemory` 增加「项目必须给 target」校验。
  - 备选：每项目一个 memory 文件——记忆面板要扫多个文件、整理逻辑要重写，放弃。
- **共享的只有记忆与活动，不共享上下文**：项目会话之间不合并对话、不共享 workDir、不做跨目录读写；每次请求只额外注入「项目记忆 + 最近活动摘要」。
- **会话 `workDir` 完全独立**：新建时默认取项目主目录；之后沿用现有 `setWorkDir` 可改到任意目录（不校验是否属于项目）。移动会话只改 `projectId`，不动 `workDir`。
  - 备选：限制 workDir ∈ 项目目录——用户明确不需要（会话各干各的），且会让现有「改工作目录」能力变复杂，放弃。
- **规则 / skill 读取不因项目变化**：仍按当前会话的 `workDir` 读 AGENTS.md / `.lingshell/rules.md` / 项目内 skill，**不合并**主目录或其它关联目录的规则。
- **项目目录清单只用于展示**：`ProjectMeta.rootDir + extraDirs` 存盘；概览里显示清单与可用状态（异步 `fs.stat` + 300ms 超时，只在打开概览/列表时跑），**不注入系统提示**、不参与任何读写范围判断。
- **活动流放 `<配置目录>/projects/<id>/activity.jsonl`，不进 `dsh-sessions`**：dsh 存档根目录只允许 dsh 自己写，一级目录出现 `*.jsonl` 会让全部会话打不开（记忆卡 `kb_98ae7be9`）；活动流写前就知道路径，必须在存档外。
  - 备选：写进二层会话目录——会话删了活动就丢，且跨会话读取要扫全目录，放弃。
- **活动记录由工具结果回流，不解析终端输出**：控制器在工具完成时把「工具名 + 目标 + 结果」交给注入的回调，主进程写盘。只记录写文件、执行命令、失败，不记录纯问答（避免噪音）。
- **提示词分两段**：项目记忆沿用 memory section（`buildMemoryContext` 加 `projectId`）；活动摘要单独注册 section，顺序紧邻 memory，且只在「属于项目的会话」出现。
- **项目→会话是弱引用**：`SessionMeta.projectId` 指向 `ProjectMeta.id`；项目删除时把相关会话的 `projectId` 清空（变「未归类」），不删会话。
- **多目录下 dsh 存档分散是可接受的**：dsh 按 cwd 生成 projectKey，同一项目里不同工作目录的会话落在不同存档目录；会话元数据在 `sessions.json`，界面按 `projectId` 聚合，功能不受影响。

## Risks / Trade-offs

- **上下文膨胀导致成本上升** → 注入总量硬上限 6000 字；项目记忆优先，活动摘要只占 1000 字以内；放不下的只列计数。
- **活动流可能记到敏感命令（含密码/密钥）** → 只记命令前 200 字符与结果状态，不记输出；凭据占位符在发进终端前才替换，日志里存的是占位符文本；概览里可单条删除、可清空活动。
- **工具结果回流改变控制器与主进程的耦合** → 回调可选（未注入时完全不记录），dsh-controller 不直接依赖 fs；便于单测。
- **会话移动到别的项目后记忆突然变化** → 移动时在确认框里说明「记忆上下文会换成新项目的」，避免用户误以为丢东西。
- **左栏改版影响现有布局与快捷键** → 先按「项目分组 + 未归类」增量改造 `HistoryDrawer` 与 `App.tsx`，不改终端区布局；保留搜索、改名、删除交互。

## Migration Plan

1. **数据**：只新增 `projects.json` 与活动目录；`sessions.json` 仅多一个可选字段，旧记录原样可读。升级后旧会话全部落「未归类」。
2. **回滚**：删除 `projects.json` 与 `<配置目录>/projects/` 目录即可回到 0.2.x 行为（`projectId` 字段被旧版本忽略）；会话与记忆文件不涉及破坏性改动。
3. **验收**：升级前后 `sessions.json` 记录数一致（SC-004）；手工按 spec 的 3 个用户故事各跑一遍，其中记忆共享要覆盖「两个会话工作目录不同」的场景。
