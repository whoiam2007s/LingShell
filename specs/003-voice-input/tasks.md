# Tasks: 本地语音输入（STT）

## 阶段 1：协议与设置基础
- [x] T001 `packages/shared/src/protocol/types.ts` 增加语音类型、`SystemSettings` 三个语音字段与默认值；更新 `types.test.ts` / `SettingsStore.test.ts`
- [x] T002 新增 `client/speech.ts`，接入 `AppClient`、`IpcTransport`、`HttpTransport`
- [x] T003 `events.ts` 增加 `speech:status` 事件类型
- [x] T004 `check-protocol.mjs --write` 更新协议快照

## 阶段 2：主进程语音服务
- [x] T005 `sherpa-onnx-node` 依赖与 electron-vite / electron-builder 配置（worker 及公共 chunks / 原生包都解包）
- [x] T006 `speech/model.ts`：模型清单/状态/分块并行下载/校验/取消/原子落盘 + 单测
- [x] T007 `speech/text.ts`：识别结果去空格规整 + 单测
- [x] T008 `speech/worker.ts`：sherpa-onnx 流式识别子进程协议
- [x] T009 `speech/engine.ts`：懒启动子进程、单会话、空闲退出、退出清理、状态事件
- [x] T010 `speech/polish.ts`：一次性 LLM 整理 + 超时/取消/降级 + 单测
- [x] T011 `speech/ipc.ts` 并接入 `ipc.ts` 组合根；安装麦克风权限处理
- [x] T012 用真实模型验证 sherpa-onnx 流式识别输出（官方测试音频，partial 持续输出、最终文本正确）

## 阶段 3：渲染层语音输入 UI
- [x] T013 `features/voice/audio.ts` + `recorder.ts`（16k PCM 与静音检测基础）+ 单测
- [x] T014 `useVoiceInput.ts` 状态机（启动/录音/自动停止/整理/取消/失败/插入草稿）
- [x] T015 `VoiceOverlay.tsx` 粒子动效 + 实时文本 + 控件；`VoiceMicButton.tsx`
- [x] T016 `ComposerFooter.tsx` / `Composer.tsx` 接入（按钮位置、覆盖层、未就绪隐藏）
- [x] T017 设置页 `VoiceSettings.tsx` + 标题/菜单/索引注册（本地初始化 + 云端暂未开发）

## 阶段 4：文案与验证
- [x] T018 英文翻译 + `pnpm i18n:check`
- [x] T019 设置索引快照更新
- [x] T020 `pnpm typecheck`、`pnpm lint`、`pnpm check:structure`、`pnpm test:ci`、`pnpm build`
