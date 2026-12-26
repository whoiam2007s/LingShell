# Implementation Plan: 终端面板可收起

**Spec**: `specs/004-terminal-panel-toggle/spec.md`

## 技术上下文

- 渲染层 React 19 + Tailwind；主界面布局在 `apps/ui/src/App.tsx`：左侧会话区固定 `chatWidth`、1px 分割线、右侧 `flex-1` 包 `<TerminalView />`。
- 终端进程在主进程（node-pty / ssh2）；`TerminalView` / `TerminalPane` 是渲染层视图，`TerminalPane` 已有 ResizeObserver 处理容器 0 ↔ 实际尺寸的 fit。
- 快捷键统一在 `packages/shared/src/ui/keybindings.ts` 注册；命令面板动作在 `CommandPalette.tsx`；跨区域动作走 `paletteBus`。

## 架构与改动点

1. **`apps/ui/src/App.tsx`**
   - 新增 `termPanelOpen` 状态（localStorage `term.panelHidden`，默认显示），提供稳定的 open / close / toggle 回调。
   - 显示时左侧容器保持 `width: chatWidth`；隐藏时改为 `flex-1`，分割线条件渲染；终端外层容器隐藏时用 `hidden`（保持 `<TerminalView />` 挂载），不卸载终端。
   - 标题栏 / 命令面板接入开关；快捷键处理 `terminalPanel`；隐藏时 `focus.terminal` 展开并聚焦，`tab.new` 展开后发送 `newLocal`；隐藏时收起焦点回对话输入框。
   - 展开时聚焦当前终端（不拦截首次启动）。
2. **`apps/ui/src/features/terminals/TerminalView.tsx`**
   - 接收 `panelOpen`、`onClosePanel`、`onOpenPanel`；标签栏最右加隐藏图标按钮（`PanelRightClose`）。
   - `TerminalPane` 的 `active` 加上 `panelOpen &&`，隐藏时释放当前终端聚焦和 `focus.terminal` 监听，恢复时触发 fit / 角标同步。
   - `useTerminalShortcuts` 增加 `enabled`，隐藏时不响应终端快捷键。
   - `paletteRef` 中明确打开终端的动作先调用 `onOpenPanel`；`terminal:created` 等后台事件不自动展开；`quickInputText` 常规后台发送不展开，需要主窗口确认时展开。
3. **`apps/ui/src/features/shell/TitleBar.tsx`**：左侧加「终端」开关按钮（高亮表示显示，`PanelRight` 图标，title 随状态 + 快捷键提示）。
4. **`apps/ui/src/features/shell/CommandPalette.tsx`**：新增 `onToggleTerminal` prop 和「显示 / 隐藏终端面板」动作。
5. **`packages/shared/src/ui/keybindings.ts`**：新增 `terminalPanel`（panels 组，默认 `Ctrl+Alt+T`，global），描述说明只隐藏界面、后台继续运行。
6. **文案与测试**：英文 locale 补新键；新增渲染层面板偏好/布局逻辑测试（覆盖持久化、恢复宽度、标题栏 / 快捷键切换）与快捷键注册断言。

## 关键决策

- 不卸载 `TerminalView`：xterm 缓冲、标签状态、Drawer 挂载状态和终端会话都不丢；只靠 CSS 隐藏。
- 用 `TerminalPane` 的 `active` 表达「面板可见且窗格可见」：隐藏时不抢焦点、不接 `focus.terminal`，恢复时复用现有 active 效果重新 fit 和同步滚动条。
- 隐藏状态存 localStorage，不改共享 IPC / 设置，避免协议快照与主进程迁移；对话区宽度仍走已有 `client.layout` 持久化，隐藏时不覆盖。
- 恢复宽度复用 `useResizable` 的 `width`（窗口 resize 已按 `desired` 夹取），不需要另存一份宽度。

## 风险与回滚

- 风险：隐藏后容器尺寸为 0 时 xterm 错误 fit。已在 `TerminalPane` 的 ResizeObserver / active 效果里保证 `clientWidth > 0` 才 fit；恢复显示由 ResizeObserver 触发重新 fit。
- 风险：隐藏状态导致全局快捷键拦截或误操作隐藏终端。`useTerminalShortcuts` 增加 enabled，`TerminalPane` 的 `focus.terminal` 监听随 active 关闭；App 显式处理展开 + 聚焦 / 新建。
- 回滚：还原上述文件改动并删除新增测试；localStorage 里残留的 `term.panelHidden` 不影响旧逻辑（旧代码不读取）。
