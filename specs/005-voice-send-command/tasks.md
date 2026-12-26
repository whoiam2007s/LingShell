# Tasks: 语音结尾口令发送

## 阶段 1：口令解析
- [x] T001 新增 `apps/ui/src/features/voice/voiceCommand.ts`：`parseVoiceCommand` 与 `VoiceFinalAction`；新增 `voiceCommand.test.ts` 覆盖口令、标点、边界与反例

## 阶段 2：语音状态机与输入接线
- [x] T002 `apps/ui/src/features/voice/useVoiceSession.ts`：整理前解析口令、处理取消/重来/空正文、`onFinal(text, action)`；补状态机测试（`useVoiceSession.command.test.tsx`）
- [x] T003 `apps/ui/src/features/voice/useVoiceInput.ts`：新增 `onSubmit` 选项，按动作插入/换行/发送；`Composer.tsx` 透传 `onVoiceSubmit`
- [x] T004 `apps/ui/src/features/chat/ChatPanel.tsx`：`submit`/`doSend` 支持文本覆盖，新增 `submitVoice`，`!` 命令不自动执行；补测试或复用状态机测试验收

## 阶段 3：悬浮球与说明
- [x] T005 `apps/ui/src/ball/Ball.tsx`：抽出 `submitQuickText`，语音 `onFinal` 支持发送动作（含空正文发已有草稿）；更新 `ballFormat.test.ts`（如需要），新增 `Ball.test.tsx` 覆盖悬浮球语音发送
- [x] T006 `apps/ui/src/features/settings/basics/VoiceSettings.tsx` 增加语音口令说明；`packages/shared/src/i18n/locales/en/voice.ts` 补译文；更新 `settingsIndex.gen.ts` 快照
- [x] T007 全部勾选实现后跑 `pnpm --filter @lingshell/ui test`、`pnpm --filter @lingshell/shared test`、`pnpm typecheck`、`pnpm lint`、`pnpm i18n:check`、`pnpm check:structure`
