# Implementation Plan: 确认窗口超时默认行为

**Spec**: `specs/006-confirm-timeout-default/spec.md`

## 技术上下文

- 授权 / 计划请求在主进程 `apps/desktop/src/main/ai/register.ts` 创建，等待 5 分钟（`APPROVAL_TIMEOUT_MS`）后自动拒绝；事件经 `auth:request` / `plan:request` 发给渲染层，结果经 `auth:resolved` 回传。
- 系统设置定义在 `packages/shared/src/protocol/types.ts` 的 `SystemSettings` 与 `DEFAULT_SYSTEM_SETTINGS`，持久化经 `packages/config/src/SettingsStore.ts`，设置页在 `apps/ui/src/features/settings/basics/AiSecuritySettings.tsx`。
- 卡片展示在 `apps/ui/src/features/chat/items/AuthRequestItem.tsx`、`PlanRequestItem.tsx`，会话状态在 `apps/ui/src/features/chat/useConversation.ts`，报告在 `packages/shared/src/ai/report.ts`。

## 架构与改动点

1. **共享类型与默认值**：`SystemSettings` 增加 `confirmTimeoutAction?: 'deny' | 'allow'`，`DEFAULT_SYSTEM_SETTINGS` 默认 `'deny'`；`AuthRequestEvent`、`PlanRequestEvent` 增加可选 `timeoutAction` 字段；`AuthResolvedEvent.result` 增加 `'timeout-allow'`。
2. **主进程超时处理**：新增纯函数 `apps/desktop/src/main/ai/approvalTimeout.ts`，按 `timeoutAction` 返回事件结果与 `ApprovalAnswer`；`register.ts` 在创建请求时读取当前设置写入 `timeoutAction`，超时时调用该函数替代原先固定拒绝；无人值守巡检分支保持立即拒绝。
3. **设置页与 AI 设置白名单**：`AiSecuritySettings.tsx` 在 AI 执行区新增「确认窗口默认行为」下拉（默认拒绝 / 默认允许）；`appSettings.ts` 增加只读设置项（AI 可读不可改，避免自行放开）。
4. **卡片与报告展示**：`useConversation.ts` 保存 `timeoutAction`，将 `timeout-allow` 视为已完成；授权卡、计划卡按 `timeoutAction` 显示倒计时和「已超时（自动允许）」；报告增加 `timeout-allow` 结论与统计。
5. **文档与测试**：补英文翻译、帮助 / 指南 / CHANGELOG / README 说明；新增主进程超时映射单测、报告与设置持久化测试，重新生成设置页索引快照。

## 关键决策

- 用事件携带 `timeoutAction` 而不是界面再查设置：保证卡片倒计时与实际超时结果一致，也避免等待期间设置变化造成显示错配。
- 新增 `timeout-allow` 结果值而不是复用 `allow`：界面能明确提示「自动允许」，会话状态、进度与报告不会把自动放行伪装成人工批准。
- 不自动授予 sudo 限时提权；无人值守巡检保持强制拒绝。

## 风险与回滚

- 风险：选择「默认允许」后危险命令 / 生产主机操作可能在 5 分钟无人处理时自动执行。设置提示中明确写出风险，且默认仍为拒绝；AI 只能读不能改该设置。
- 回滚：把设置改回「默认拒绝」即恢复原行为；代码回滚删除新增类型、字段、设置行与文案即可，旧配置中多余字段会被忽略。
