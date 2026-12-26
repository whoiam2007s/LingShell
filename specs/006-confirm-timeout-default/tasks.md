# Tasks: 确认窗口超时默认行为

## 阶段 1：共享协议与设置
- [x] T001 `packages/shared/src/protocol/types.ts` 增加 `confirmTimeoutAction` 字段与默认值，补充协议类型测试与 `SettingsStore.test.ts` 持久化断言
- [x] T002 `packages/shared/src/protocol/events.ts` 为授权 / 计划请求事件增加 `timeoutAction`、为结果事件增加 `timeout-allow`
- [x] T003 `packages/shared/src/ai/appSettings.ts` 增加只读设置项说明

## 阶段 2：主进程与界面
- [x] T004 `apps/desktop/src/main/ai/approvalTimeout.ts` 实现并单测超时映射纯函数
- [x] T005 `apps/desktop/src/main/ai/register.ts` 授权 / 计划请求按设置计算超时结果并随事件下发 `timeoutAction`
- [x] T006 `apps/ui/src/features/settings/basics/AiSecuritySettings.tsx` 增加「确认窗口默认行为」下拉并重新生成设置索引快照
- [x] T007 `apps/ui/src/features/chat/useConversation.ts`、`AuthRequestItem.tsx`、`PlanRequestItem.tsx` 显示并处理自动允许文案与状态
- [x] T008 `packages/shared/src/ai/report.ts` 支持 `timeout-allow` 结论与统计并补测试

## 阶段 3：文案、文档与验证
- [x] T009 补英文翻译（`packages/shared/src/i18n/locales/en/*.ts`）并跑 `pnpm i18n:check`
- [x] T010 同步帮助、指南、CHANGELOG、README 说明
- [x] T011 跑相关包测试、`pnpm lint`、`pnpm test:ci`、`pnpm build` 与 `pnpm check:structure`
