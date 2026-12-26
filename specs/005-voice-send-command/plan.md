# Implementation Plan: 语音结尾口令发送

**Spec**: `specs/005-voice-send-command/spec.md`

## 技术上下文

- 渲染层 React 19 + TypeScript + Vitest；语音状态机 `apps/ui/src/features/voice/useVoiceSession.ts` 被主窗口 `useVoiceInput.ts` 和悬浮球 `Ball.tsx` 共用。
- 主窗口发送入口集中在 `apps/ui/src/features/chat/ChatPanel.tsx` 的 `submit` / `doSend`；`Composer.tsx` 通过 `useVoiceInput` 接入语音。
- 悬浮球快速输入通过 `window.ballAPI.send('ball:quickSubmit', 'ask', text)` 提交，主进程 `background.ts` 仅关闭面板并发送 `ball:quickAsk`。
- 约定：界面文案中文原文即键，英文词典在 `packages/shared/src/i18n/locales/en/voice.ts`；改设置页静态内容后需更新 `settingsIndex.gen.ts` 快照。

## 架构

1. **口令解析（新增 `apps/ui/src/features/voice/voiceCommand.ts`）**
   - 纯函数 `parseVoiceCommand(raw)`：先去掉尾部空白和标点用于匹配，按「整句口令」或「前置分隔符 + 口令」匹配，返回 `{ text, action }`。
   - 动作：`insert | send | newline | cancel | restart`；口令表按长度从长到短匹配，避免「发送消息」被「发送」抢先匹配。
   - 非口令返回原始 `raw.trim()`，不改正文标点。
2. **语音状态机（`useVoiceSession.ts`）**
   - 在拿到 `endSession` 原始文本后、调用 `polish` 前调用 `parseVoiceCommand`。
   - `cancel`：直接清空状态回 `idle`，不调用 `onFinal`。
   - `restart`：清空状态回 `idle` 后调用 `start`（通过 ref 访问，避免循环依赖）。
   - `send` 且正文与上下文都为空：直接回 `idle`，不调用 `onFinal`。
   - `send`/`newline`/`insert`：只把剔除口令后的正文交给整理；空正文跳过整理；`onFinal(text, action)` 透传动作。
   - 导出 `VoiceFinalAction` 类型；现有调用方兼容第二参数可选。
3. **主窗口输入接线（`useVoiceInput.ts` / `Composer.tsx` / `ChatPanel.tsx`）**
   - `useVoiceInput` 增加可选 `onSubmit?: (text: string) => void`。
   - `action=send` 且正文为空：不改选区，直接把当前 `inputRef.current` 交给 `onSubmit`。
   - 其他动作：`newline` 把 `text + '\n'` 插入光标处；`insert` 保持原行为；`send` 插入后调用 `onSubmit(r.value)`。
   - `Composer` 透传 `onVoiceSubmit`；`ChatPanel` 增加 `submitVoice(text)`：`!` 命令只提示不自动执行，其他调用 `submit({ text })`。
   - `doSend` / `submit` 支持可选 `text` 覆盖当前 state，避免自动发送读到旧输入；发送失败/取消时不丢输入框内容。
4. **悬浮球（`Ball.tsx`）**
   - 抽出 `submitQuickText(value)` 复用现有快速提交逻辑（trim、非空、发送、清空）。
   - `onFinal(text, action)`：`send` 且正文为空时提交当前草稿；否则按 `insertQuickText` 插入（`newline` 由现有多行压平规则变空格），`send` 插入后立即提交。
5. **口令说明（`VoiceSettings.tsx`）**
   - 「语音输入偏好」增加「语音口令」说明行（不使用开关/输入），列出四类口令；英文词典补翻译；运行设置索引快照更新。

## 关键决策

- 口令在整理前剥离：整理模型只看到正文，不会被口令干扰，也不会把口令吐回输入框。
- 不直接让语音层调用发送：语音状态机保持与输入框解耦，发送由 `ChatPanel` 统一走 `submit` 校验，保证 Skill、附件、步数上限、`!` 确认等逻辑不绕过。
- `ChatPanel` 发送仍以 `send()` 返回值为准：成功才清空输入与附件，旧草稿不被误清。
- 空正文 + 无草稿不发：符合 spec 安全默认，避免误说「发送」发出空消息。

## 风险与回滚

- 误触发：只在句尾且前有空白/标点才匹配；正文中的「发送」不受影响。像「不要了」这类短句作为正常消息会被当作口令，需要正文加「发送」才能发出，已在 Assumptions 说明。
- 自动发送与弹窗流程：`stepLimit` / 上下文重置由 `submit` 现有分支处理，用户确认后发送当前输入。
- 回滚：删除 `voiceCommand.ts` 与对应 spec、还原 `useVoiceSession` / `useVoiceInput` / `Composer` / `ChatPanel` / `Ball` / `VoiceSettings` 与英文词典、设置索引快照；无数据迁移。
