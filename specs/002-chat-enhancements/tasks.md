# Tasks: 对话工具增强

**Input**: `spec.md` + `plan.md`

## Phase 1: 分支与会话切换

- [ ] T001 [US1] 新增 `git:branchList` / `git:switchBranch` 协议与主进程实现（`packages/shared/src/protocol/client/git.ts`、`apps/ui/src/client/transports/ipc/git.ts`、`HttpTransport.ts`、`apps/desktop/src/main/git/register.ts`），补 `packages/shared` / git 解析测试
- [ ] T002 [US1] `SessionHeader` 分支 tag 改为下拉：列出本地分支、当前高亮、点击切换、失败提示（`apps/ui/src/features/chat/ChatPanel.tsx`）
- [ ] T003 [US2] `SessionHeader` 去掉下拉箭头，会话名可点击（hover 高亮 + tooltip 仅完整名）；`SessionSwitcher` 改为由会话名触发、只显示同归属最近会话（`ChatPanel.tsx`、`SessionTabs.tsx`、`App.tsx` 传归属过滤后的会话）
- [ ] T004 [US2] 更新/补充组件测试与 i18n（`packages/shared/src/i18n/locales/en/*`）

## Phase 2: 图片查看复制/下载

- [ ] T005 [US3] 新增 attachments 复制/保存图片 IPC（协议、主进程 `nativeImage`/`clipboard`/`dialog`、渲染层 transport）
- [ ] T006 [US3] `ImageViewer` 顶栏增加复制/下载按钮与反馈，内嵌模式同样可用（`apps/ui/src/components/ImageViewer.tsx`）

## Phase 3: 截图入口与快捷键

- [ ] T007 [US4] `KEY_ACTIONS` 增加 `app.screenshot`（默认 `Alt+Shift+A`），主进程按设置注册全局快捷键；补 keybindings 测试
- [ ] T008 [US4] `InputActionsMenu` 的「添加上下文」二级菜单增加「系统截图」，点击关闭菜单并调用 `client.screenshot.start()`
- [ ] T009 [US4] 新增 `screenshot:start` / `screenshot:confirm` / `screenshot:cancel` 协议与 `AppEvent` 截图结果事件

## Phase 4: 截图覆盖层与标注

- [ ] T010 [US4] 新增 `apps/ui/shot.html`、`src/screenshot/main.tsx`、独立 preload 与 vite/electron-vite 配置；主进程 `screenshot/` 捕获多显示器与窗口矩形并创建覆盖层
- [ ] T011 [US4] 截图交互：悬停/点击选窗口与整屏、拖选、边界吸附、选区控制点调整/移动、重选
- [ ] T012 [US4] 标注工具：矩形、椭圆、文字、箭头、马赛克、颜色选择；确认导出 PNG 并作为附件加入输入框，Esc 取消
- [ ] T013 [US4] 主窗口监听 `screenshot:captured` 事件，经 `attachPathsToChat` 加入当前会话输入框

## Phase 5: 验收

- [ ] T014 跑 `pnpm typecheck`、`pnpm lint`、`pnpm i18n:check`、`node scripts/check-protocol.mjs --write` 及相关单测
- [ ] T015 按 spec 手工验收四项功能（分支切换、同项目会话切换、图片复制/下载、多显示器截图与标注）
