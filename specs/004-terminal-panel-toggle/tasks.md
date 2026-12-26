# Tasks: 终端面板可收起

## 阶段 1：快捷键与组件入口
- [x] T001 `packages/shared/src/ui/keybindings.ts` 增加 `terminalPanel` 快捷键（panels 组，默认 `Ctrl+Alt+T`）并在 `keybindings.test.ts` 补断言
- [x] T002 `apps/ui/src/features/shell/TitleBar.tsx` 增加「终端」显示 / 隐藏开关按钮
- [x] T003 `apps/ui/src/features/shell/CommandPalette.tsx` 增加「显示 / 隐藏终端面板」动作及 prop
- [x] T004 `apps/ui/src/features/terminals/TerminalView.tsx` 增加面板隐藏按钮、props、隐藏时快捷键禁用与显式动作自动展开

## 阶段 2：主布局与状态
- [x] T005 `apps/ui/src/App.tsx` 接入面板显示 / 隐藏状态、localStorage 持久化、对话区占满与 TerminalView 保活隐藏
- [x] T006 `apps/ui/src/App.tsx` 接入快捷键、隐藏 / 展开焦点流转，以及 `focus.terminal` / `tab.new` 隐藏时的自动展开
- [x] T007 `apps/ui/src/features/terminals/useTerminalShortcuts.ts` 增加 `enabled` 参数

## 阶段 3：文案、测试与自检
- [x] T008 补英文翻译（`packages/shared/src/i18n/locales/en/*.ts`）并跑 `pnpm i18n:check`
- [x] T009 新增状态持久化与布局辅助单测，验证隐藏状态、宽度保持、默认显示
- [x] T010 跑包内测试、UI / desktop typecheck、目标文件 eslint、`pnpm check:structure` 并回收临时文件
