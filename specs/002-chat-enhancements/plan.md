# Implementation Plan: 对话工具增强

**Spec**: `specs/002-chat-enhancements/spec.md`

## 技术上下文

- 渲染层 React 19 + Tailwind；主进程 Electron 40；IPC 通过 `packages/shared/src/protocol/client` ↔ `apps/ui/src/client/transports/ipc` ↔ `apps/desktop/src/main/<domain>` 三方一致，快照用 `node scripts/check-protocol.mjs --write`。
- Git 操作只在本机目录：新增 `git:branchList(dir)`、`git:switchBranch(dir, branch)` 专用 IPC（操作校验复用 `isRefName`，执行走 `runSh`）；切换后清 `branchCache`。
- 图片查看复制/下载：新增 `attachments.copyImage(dataUrl)`、`attachments.saveImage(dataUrl, name)` 或直接在现有 attachments IPC 增加；主进程用 `nativeImage.createFromDataURL`、`clipboard.writeImage`、`dialog.showSaveDialog` + `writeFile`。渲染层用当前已加载图片的 dataURL（必要时经 canvas 转 PNG）。
- 截图：
  - 新增独立渲染入口 `apps/ui/shot.html` + `src/screenshot/main.tsx`（仿 `ball.html`）、preload `src/preload/shot.ts`（构建出 `out/preload/shot.cjs`），只暴露截图所需通道。
  - 主进程 `apps/desktop/src/main/screenshot/`：捕获（`desktopCapturer.getSources` 屏幕 + 窗口）、窗口矩形枚举（Windows koffi user32）、为每个显示器创建覆盖层 `BrowserWindow`（覆盖显示器 bounds、透明无边框、置顶、全屏可交互），把 `{ display, imageDataUrl, windows }` 发给该覆盖层；接收选区确认 PNG，写临时文件并 `send({type:'screenshot:captured', path})` 给主窗口；主窗口通过现有 `attachPathsToChat([path])` 加入输入框。
  - 快捷键：在共享 `KEY_ACTIONS` 增加 `app.screenshot`（group app，默认 `Alt+Shift+A`，global，editable），主进程用 Electron `globalShortcut` 注册/更新，读取 `settings.get().system?.keybindings` 生效值；设置保存后重新注册；也支持 + 菜单 IPC `screenshot:start`。
  - 标注绘制区用 Canvas：底层为显示器截图（按物理/DIP 换算），用选区坐标映射；操作列表（矩形/椭圆/箭头/文字/马赛克）+ 颜色状态，重绘时按序绘制；确认时按选区裁切并按 devicePixelRatio/原图像素导出 PNG。
  - 窗口吸附：覆盖层接收窗口矩形（按显示器 DIP 坐标），悬停窗口高亮，点击选中；拖选靠近屏幕/窗口边时按阈值吸附。
  - 光标所在显示器优先激活焦点，其它显示器同时显示覆盖层。

## 关键决策

- 分支下拉使用专用简单 IPC 而非 `git:op`（后者需要 terminalId；标题栏只有本机 workDir）。失败把 git stderr 返回渲染层，用标题栏内/右上角轻提示显示。
- 会话名同时承担切换触发器：点击进入下拉，原「铅笔」仍通过 `⋯` 菜单重命名；不改变重命名入口。
- 截图以「选区导出」而非整屏保存：确认时只导出选中区域 + 标注，避免把无关屏幕内容带进对话。
- 截图覆盖层使用独立极简入口，不加载主界面（避免主界面快捷键 / client 初始化与截图态互相干扰）。

## 风险与回滚

- 新增 IPC 通道需同步协议快照；新增设置快捷键需兼容旧 `keybindings`（缺省取默认值）。
- Windows `globalShortcut` 可能与其它软件冲突：注册失败时记录状态并回退到应用内菜单触发；设置页显示失败原因可选。
- 截图窗口未及时关闭或崩溃：主进程保存窗口集合，确认/取消/Esc/closed 都清理；`before-quit` 关闭。
- 回滚：删除新增 screenshot 入口与快捷键注册，恢复 `SessionHeader` / `SessionTabs` / `ImageViewer` 旧实现；无数据迁移（截图临时文件可清理）。
