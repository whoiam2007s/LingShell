# 灵壳 LingShell

> 会思考的终端 · 研发与运维工作台：AI 排查、执行和写代码，你掌控每一步。

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)](#安装)
[![Status](https://img.shields.io/badge/status-early%20preview-orange.svg)](#项目状态)
[![CI](https://github.com/whoiam2007s/LingShell/actions/workflows/ci.yml/badge.svg)](https://github.com/whoiam2007s/LingShell/actions/workflows/ci.yml)

[English](README.en.md) · 简体中文 · [功能详解](#功能详解) · [在线文档](https://whoiam2007s.github.io/LingShell/)

灵壳是一个开源的 AI 终端工作台，明确面向**研发和运维两种角色**：左边是 AI 对话，右边是本地终端和 SSH 主机。会话里先选角色——「开发（默认）」按工程师的方式干活：读代码、改代码、跑测试、看 CI；「运维」按值班同事的方式干活：先看现象和证据、变更前说清影响与回滚、只读排查优先。角色决定系统提示、工作习惯和示例，安全边界仍由执行模式统一约束。

![灵壳主界面：项目面板、AI 对话与终端](guide/assets/hero.png)

- **两种角色，一套工具**：内置「开发（默认）」「运维」两位 Agent，可在底栏或输入框 `@` 随时切换；也可以自己做角色，或从 Claude Code / Codex 导入。角色只改工作方式，不改安全边界。
- **子代理后台跑**：复杂任务可以拆给子代理并行做（查代码、扫主机、跑测试），主对话不阻塞；标题栏能看到每个子代理在干什么，可单独停或全部停止。
- **本地优先**：配置、主机会话、审计和密钥都在你自己的机器上；模型 API Key 由你自己提供（BYO Key）。
- **不锁定模型**：18 家提供商（DeepSeek、通义千问、Kimi、智谱、Gemini、Ollama…），按「服务」配置——一个服务 = 一个 API 地址 + 一份 Key + 一种协议，点「获取可用列表」直接从端点拉模型并勾选；三种接口协议（Anthropic Messages / OpenAI 兼容 / OpenAI Responses）对任何提供商都放开，选错可一键切换重测。思考深度四档（关 / 低 / 中 / 高）对所有模型开放。
- **外部客户端原生接入**：项目列表上方可切到 Claude Code / Codex 页签，实时读取本机客户端保存的会话并以灵壳原生时间线展示，不导入、不改写源文件；继续对话沿用灵壳输入框（附件、`@`、Skill、模板/手册、`!命令`），通过 Claude `stream-json` / Codex `app-server` 原生协议常驻运行，模型、思考等级与执行模式在界面内直接切换，底栏可查看套餐额度消耗 / 剩余、会话 token / 花费与上下文剩余，权限 / 提问 / 计划以交互卡片在对话中完成。
- **既写代码也做运维**：研发侧——AI 读写代码、跑测试、代码审查角色、Git 面板（改动 / 暂存 / 提交 / 分支 / merge / rebase / stash / blame）、报错定位与编辑器跳转；运维侧——多主机、文件传输、数据库、Docker、Kubernetes、定时巡检、证书、合规、部署评审、日志与排障。
- **安全可控**：应用锁、密钥保险箱、四档执行模式（逐条确认 / 确认一次 / 信任 / 预演）、命令规则、按主机授权、确认窗口默认行为（授权 / 计划卡超时默认拒绝或允许）、AI 复核、限时提权、本地审计。

> 当前是 0.4.0-beta.1（早期测试版），接口、配置格式和功能都可能变化。请先在测试环境使用。

## 功能

### 先选角色，再干活

- **开发（默认）**：面向代码仓库和本机开发。读代码、改代码、跑测试 / 构建、看 lint 与类型错误、解释报错、写提交说明；需要时也能连服务器。
- **运维**：面向线上和主机。先只读排查（状态、日志、磁盘、端口、进程），再给变更方案；变更前说清影响、验证方式和回滚，生产环境写操作逐条确认。
- 两个角色都是可编辑的 Agent（名称 / 描述 / 版本 / 正文）：可以在设置里改，也可以自己新建（全局，或只对某个项目生效），或从 Claude Code / Codex 等目录导入。会话底栏或输入框 `@` 切换，子代理继承当前角色。

### 研发工作流

- 本地终端（Windows Git Bash / PowerShell / cmd / WSL，macOS / Linux shell）与 SSH 终端。
- **终端面板可收起**：标题栏「终端」开关、面板隐藏按钮、命令面板或 `Ctrl+Alt+T` 隐藏 / 恢复整个右侧终端区；只隐藏界面，终端会话、SSH 与 AI 执行继续运行，重新打开恢复原宽度、标签和分屏。
- AI 对话、工具调用、授权卡、四档执行模式、执行计划与进度条、回滚方案、执行记录、本轮文件改动与撤销。
- 从任意消息分叉（新会话带模型生成的「上一会话摘要 + 最近 3 轮原文」，标题按最新摘要后台生成）、用摘要开新会话（同样按摘要后台起标题）、新会话发出第一条消息后按需求自动生成简短明确的标题（均不阻塞对话与切换）、思考深度四档（关 / 低 / 中 / 高，配置级 + 会话级；滑杆带不同强度的环绕电流与电弧动效，可在外观里关闭）；上下文自动压缩，提示条或底栏上下文圆环可手动立即压缩。
- Git 面板：改动与 diff、暂存 / 提交、分支 / merge / rebase / stash / blame、AI 提交说明。
- 报错定位（`文件:行号` / VS Code Remote）、配置解释、接口调试（SSE / 流式 / 文件下载）、本机 / 远程 Docker 与 K8s。
- 分屏、广播输入、标签固定 / 颜色 / 重命名、tmux 断线保持、命令成败标记、命令历史、自动补全、快速命令、撰写栏、关键字高亮与告警。
- **语音输入与语音口令**：设置 → 语音输入 初始化本地模型后，输入框麦克风按钮支持本地流式听写，停止后可让 AI 整理并插入草稿；句尾说「发送 / 换行 / 取消 / 重来」等口令控制发送与重录，主窗口和悬浮球快速输入都支持。
- **项目**：把同一件事的会话归到项目里，项目记录主目录与关联目录（仅展示），会话各自用自己的工作目录；同项目共享项目记忆与自动进展，项目面板支持按项目名称 / 对话名称筛选、拖拽排序、置顶 / 归档、会话归档（不删历史与项目进展）与批量归档 / 删除。
- **对话与截图**：标题栏点分支直接切换本地分支、点会话名切换同项目最近会话；内置系统截图（选区 / 活动窗口 / 全屏 / 全部显示器拼接、延迟、标注、OCR、导出、置顶贴图，默认 Alt+Shift+A）；图片预览支持复制 / 下载 / 标注，Markdown 支持本地图片。
- 附件 / 图片、Skills、MCP、记忆库、跨主机提问、主机仪表盘。

### 运维工作流

- 多主机与分组、跳板 / 代理 / ProxyCommand、端口转发、OTP、断线重连；文件传输（SFTP、断点续传、双栏、sudo、目录同步）。
- 主机体检、配置漂移、变更快照、监听端口、进程、服务、日志（tail / 多主机合流 / 历史检索）、连通性探测、磁盘分析。
- 数据库：MySQL / PostgreSQL / SQLite / Redis / MongoDB 查询、结构、脚本、备份与还原、慢日志。
- 容器与 K8s：本机 / 远程 Docker、Compose、Kubernetes。
- 定时巡检、看门狗、证书巡检、基线合规、部署评审、群机器人推送、告警一键 AI 排查。
- 子代理：把并行的排查 / 采集拆出去后台跑，主对话继续；下拉里逐个看进度，可单独停或全部停止。

### 平台与安全

- 底部工具栏：`+` → 工作区 → Agent → 模型 → 用量；四个用量指标（tok/s / 缓存率 / 总量 / 上下文）悬停看明细。
- 应用锁、密钥保险箱、命令规则、危险命令确认、确认窗口默认行为（超时默认拒绝或允许）、AI 复核、预演模式、sudo 限时提权、执行记录、终端录像与会话日志。
- **悬浮球**：左键弹出迷你快速输入条直接发消息，悬停看会话步骤 / 待授权 / 看门狗 / 传输 / 主机状态与更新提示；支持球大小、贴边半隐藏延迟与右键新建会话 / 终端 / 截图 / 连接主机。
- 手机在局域网查看会话、处理授权（只读 + 授权，不能发消息）。

### 功能详解

每块功能怎么用、细节和注意事项单独成篇（中英双语）：

| 主题 | 内容 |
| --- | --- |
| [AI 对话与执行](guide/zh/ai-chat.md) | 授权卡、执行计划与进度条、回滚方案、执行记录、自动会话标题与标题栏分支切换、上下文与手动压缩、语音输入与语音口令、图片预览、Skills / MCP / 记忆库、用量明细 |
| [外部客户端（Claude Code / Codex）](guide/zh/external-clients.md) | 实时读取外部会话与原生时间线、输入框复用与提示词拼装、原生协议常驻运行、模型 / 思考等级 / 执行模式界面内切换、额度与用量展示、交互卡片、设置与限制 |
| [项目、项目记忆与进展](guide/zh/projects.md) | 项目面板、主目录 / 关联目录、拖拽归组、置顶归档、会话归档与批量管理、项目记忆、自动进展与历史搜索 |
| [系统截图、标注与贴图](guide/zh/screenshot.md) | 选区 / 活动窗口 / 全屏 / 全部显示器拼接、延迟截图、标注工具、OCR、导出、置顶贴图、图片预览与本地图片 |
| [Agent 角色与子代理](guide/zh/agents.md) | 开发 / 运维两位内置角色、自定义与导入、子代理后台任务、单独停止与全部停止、思考深度 |
| [终端](guide/zh/terminal.md) | 本地与 SSH、面板收起与快捷键、分屏与广播、搜索、快速命令、撰写栏、高亮告警、命令标记、即时回放 |
| [主机与连接](guide/zh/hosts.md) | 主机与分组、导入、密钥与凭据、跳板 / 代理 / ProxyCommand、端口转发、OTP、断线重连 |
| [文件与传输](guide/zh/files.md) | 资源管理器、SFTP 上传下载、断点续传、双栏、sudo 模式、外部编辑器、目录同步 |
| [Git](guide/zh/git.md) | 改动与差异、暂存提交、分支 / 合并 / rebase / stash、blame、AI 提交说明 |
| [数据库](guide/zh/database.md) | MySQL / PostgreSQL / SQLite / Redis / MongoDB 查询、结构、脚本、结果导出、备份与还原、慢日志 |
| [容器与 K8s](guide/zh/containers.md) | 本机 / 远程 Docker、Compose、Kubernetes |
| [运维与排障](guide/zh/ops.md) | 主机体检、配置漂移、日志、端口 / 进程 / 服务、磁盘、连通性、部署评审、批量执行 |
| [自动化与巡检](guide/zh/automation.md) | 定时巡检、看门狗、证书巡检、基线合规、群机器人推送、快速命令、运维手册 |
| [安全与设置](guide/zh/security.md) | 应用锁、密钥保险箱、授权规则、危险命令、确认窗口默认行为、AI 复核、预演、审计、数据与更新、手机访问 |

## 安装

从 [Releases](https://github.com/whoiam2007s/LingShell/releases) 下载对应平台的安装包。

- **Windows**：`LingShell-<版本>-win-x64.exe`（NSIS，当前未签名，SmartScreen 会提示）。
- **Linux**：`LingShell-<版本>-linux-x86_64.AppImage`（每次发布都由 CI 构建验证；下载后先 `chmod +x`）。
- **macOS（实验版）**：不随正式发布提供。CI 每次都会构建 DMG，可从 [CI 运行记录](https://github.com/whoiam2007s/LingShell/actions/workflows/ci.yml) 里最近一次成功的 `macOS 打包验证` 作业下载 `macos-dmg` 产物（保留 30 天）。
  未签名、未公证：首次打开需右键 → 打开，或到「系统设置 → 隐私与安全性」里放行；**自动更新在 macOS 上不可用**（未签名包无法走 Squirrel.Mac），升级需手动重新下载。欢迎反馈问题。
- 首次启动在「设置 → 模型设置」填入你自己的 API Key；没有 Key 时不会发起任何模型请求。

> 安装包目前未签名。下载后请核对发布页的 SHA256；企业环境建议使用自己构建的签名版本。

## 安全模型

- **本地优先**：业务数据在 `~/.lingshell`，浏览器数据 / 系统密钥链绑定在系统用户目录；不上传到灵壳服务器。
- **AI 不会静默执行**：会话级四档执行模式，默认「逐条确认」（每条写操作都问）；「确认一次」按工具 + 范围记忆，「信任」放行工作目录内的写（目录外按目录各问一次），「预演」只排查不动手；生产主机上的写操作、危险命令任何档位都逐条确认。
- **角色只管工作方式**：Agent（开发 / 运维 / 自定义）只改系统提示、工作习惯和示例；工具权限始终由执行模式、主机授权和危险命令规则决定。子代理继承父会话的角色，你可以随时停掉单个子代理或全部停止。
- **密钥不落明文**：API Key、主机密码 / 私钥、保险箱值经系统密钥链加密；发给模型前可按设置脱敏。
- **可审计**：执行记录、授权、回滚、文件改动都可追溯；支持导出会话报告。
- **无默认遥测**：不收集使用数据；你配置的模型 / Webhook / MCP 等第三方服务除外。

安全漏洞请按 [SECURITY.md](SECURITY.md) 私下报告，不要公开 issue。

## 开发

前置：Node.js ≥ 22、pnpm 9、Git。Windows 上本地终端需要 Git for Windows（Git Bash）；开发 node-pty 可能需要 VS Build Tools，打包使用其自带预编译件。

```bash
pnpm install
pnpm dev        # 前端 dev server + Electron（自动等待前端就绪）
pnpm test:ci    # 单元 / 集成测试（CI 同款；pnpm test 会连真实 Git Bash / SSH / Docker 跑 *.real.test.ts）
pnpm typecheck
pnpm lint
pnpm check:structure   # 目录边界、IPC 协议三方一致、循环依赖检查
pnpm dist:win   # Windows 安装包（仓库根目录 release/）
pnpm dist:linux # Linux AppImage
pnpm dist:mac   # macOS DMG（需在 macOS 上执行）
```

工程结构：

```
apps/
  desktop/        Electron 主进程 + preload + IPC 装配
  ui/             React 前端（Vite）
packages/
  shared/         客户端契约、事件、纯逻辑与类型
  terminal-core/  本地 / SSH 终端、命令捕获、互斥锁
  dsh-controller/ DeepSeek Harness 会话与工具封装
  auth-registry/  授权与危险命令检测
  config/         设置 / 主机 / 会话 / 布局持久化
  platform/       路径与日志
cli/              外部 agent 调用本地 API 的脚本
docs/             设计、迁移与功能说明
scripts/          结构检查、i18n 检查等仓库脚本
```

主进程、共享协议、前端 IPC 实现按同一组领域（terminal、ai、ops、files、git、db、integrations、mobile、app）分目录，跨目录只经 `index.ts` 引用。新功能放哪、加 IPC 通道要改哪几处，见 [CONTRIBUTING.md 的「代码结构」](CONTRIBUTING.md#代码结构)。

## 项目状态与边界

- 当前仓库是**社区版**：单机、本地数据、完整安全能力，永久免费，Apache-2.0。
- 团队协作 / 集中治理（共享凭据、集中策略与审批、集中审计、SSO/RBAC、远程中继、私有化等）会作为独立的商业 Team / Enterprise 版本提供，见 [COMMERCIAL.md](COMMERCIAL.md)。
- 我们承诺：**不把现有单机功能挪进付费墙，安全修复永远免费**。

## 赞助

如果灵壳帮到了你，可以[扫码赞助](SPONSORS.md)（微信支付 / 支付宝）。赞助用于开发时间和测试机器，**不影响任何功能可用性** —— 社区版永远完整免费。

## 贡献

欢迎 issue、文档、测试和 PR。提交前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。首次贡献需要同意 [CLA](CLA.md)（用于保留商业版与双许可所需的授权）。

## 许可证与商标

- 代码：[Apache License 2.0](LICENSE)。
- 名称与 Logo：[TRADEMARK.md](TRADEMARK.md)。
- 第三方组件：[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 隐私说明：[PRIVACY.md](PRIVACY.md)。

灵壳 LingShell 与 Logo 是项目商标；未经许可不得用于修改版分发或暗示官方认可。

## 联系

- 维护者：BigZ
- 邮箱：whoiam2007s@163.com
- 安全漏洞请按 [SECURITY.md](SECURITY.md) 私下报告。
