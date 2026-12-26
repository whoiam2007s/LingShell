# Implementation Plan: 本地语音输入（STT）

**Spec**: `specs/003-voice-input/spec.md`

## 技术上下文

- 渲染层 React 19 + Tailwind；主进程 Electron；IPC 协议三方一致：`packages/shared/src/protocol/client/speech.ts` ↔ `apps/ui/src/client/transports/ipc/speech.ts` ↔ `apps/desktop/src/main/speech/*`；跑 `node scripts/check-protocol.mjs --write`。
- 语音运行时：`sherpa-onnx-node@2.0.4`（N-API 原生模块 + 平台可选包 `sherpa-onnx-<platform>-<arch>`），纯 CPU、`provider: 'cpu'`、`numThreads: 1`；electron-vite `forceExternal` 与 electron-builder `asarUnpack` 保持 external / 解包。
- 模型：X-ASR zh-en 480ms streaming Zipformer transducer int8 + punct（Apache-2.0），4 个文件（encoder.int8.onnx 155MB / decoder.onnx 11MB / joiner.int8.onnx 2.6MB / tokens.txt 59KB），存 `~/.lingshell/speech/models/x-asr-480ms-zh-en-punct-int8/`；从 Hugging Face 镜像 `hf-mirror.com/lorneluo/...` 分块并发下载（Range，8 连接），逐个校验 SHA256。
- 识别配置：`featConfig { sampleRate: 16000, featureDim: 80 }`，`modelConfig { transducer: { encoder, decoder, joiner }, tokens, numThreads: 1, provider: 'cpu', modelType: 'zipformer2' }`，`decodingMethod: 'greedy_search'`，`enableEndpoint: false`（静音判断由渲染层做）；文本按 X-ASR 规则去掉汉字/中文标点间多余空格。

## 架构

1. **主进程 `apps/desktop/src/main/speech/`**
   - `model.ts`：模型清单（文件、大小、SHA256）、状态探测、初始化下载（8 路 Range 并发、进度节流事件、取消、原子落盘）。**不**在应用启动时下载或加载模型。
   - `worker.ts`：electron-vite 第二个 main 入口，运行时用 `ELECTRON_RUN_AS_NODE=1` 启动；stdin/stdout 行分隔 JSON 协议（init/start/audio/end/cancel/shutdown），音频以 base64 PCM16 传输；进程随 stdin 关闭退出。
   - `engine.ts`：子进程管理器：首次 `startSession` 才 spawn + init；单活动会话；结束后启动空闲定时器（读 `system.voiceIdleExitMin`，默认 3 分钟）超时 kill；应用退出/窗口销毁立即 kill；状态事件 `speech:status`。
   - `polish.ts`：`controller.complete()` 一次性 LLM 调用（source=`voice-polish`），固定整理 system prompt，15 秒超时、支持按 id abort；失败返回原始文本。
   - `ipc.ts`：`speech:status/initLocal/cancelInit/stopEngine/startSession/audio/endSession/cancelSession/polish/cancelPolish`；在 `ipc.ts` 组合根注册，`before-quit`/`closed` 清理。
   - `permissions.ts`：`session.defaultSession` 权限处理器仅允许本应用来源（dev URL origin / file://）申请 `media` 的 audio，拒绝视频与外部来源；`index.ts` 启动时安装。
2. **共享协议**
   - `types.ts`：`SpeechStatus`、`SpeechInitState`、`SpeechEngineState` 等；`SystemSettings` 新增 `voiceIdleExitMin`（默认 3）、`voiceSilenceStopSec`（默认 2）、`voicePolish`（默认 true）。
   - `client/speech.ts` + `AppClient`；`events.ts` 增加 `speech:status`。
3. **渲染层**
   - `apps/ui/src/features/voice/`：`audio.ts`（16kHz 重采样 / PCM16 / 能量计算，纯函数可测）、`recorder.ts`（getUserMedia + AudioContext + ScriptProcessor，100ms 分片回调）、`useVoiceInput.ts`（状态机：starting/recording/finalizing/polishing/error；静音/最长时长自动停止；取消中止整理；插入草稿用 `insertCapped`，只在光标处插入不发送）、`VoiceOverlay.tsx`（轻量 Canvas 2D 粒子/声波动效 + 实时文本 + 控件，遵循 reduced-motion）、`VoiceMicButton.tsx`。
   - `ComposerFooter.tsx` 增加 `voice` 插槽放在停止/发送按钮前；`Composer.tsx` 在 `data-compose-box` 内挂覆盖层并接入 hook；textarea 录音中只读。
   - 设置页 `basics/VoiceSettings.tsx` + `titles.ts` / `SettingsModal.tsx` / `settingsIndexGen.ts` 注册 `voice` 页；云端识别卡片 disabled 显示「暂未开发」。
4. **权限与打包**
   - `electron.vite.config.ts`：main 多入口 `{ index, 'speech-worker' }`；`forceExternal` 加 `sherpa-onnx-node`。
   - `apps/desktop/package.json`：依赖 `sherpa-onnx-node@2.0.4` + 平台 optionalDependencies。
   - `electron-builder.yml`：`asarUnpack` 解包 sherpa-onnx 原生目录；mac `extendInfo.NSMicrophoneUsageDescription`。

## 关键决策

- 音频流式：渲染层每 100ms 发送 Int16 PCM 到主进程，再经 JSON base64 转发子进程；单路串行请求保证顺序，未就绪时 UI 显示启动中，简化缓冲。
- 引擎不常驻：模型加载在子进程内，空闲 kill 进程释放内存；设置页初始化只准备文件。
- 静音检测在渲染层用自适应 RMS 阈值（起录校准噪声底）+ 首次说话后才开始计时；8 秒无语音自动取消提示。
- LLM 整理不建 dsh 会话、不落会话日志；每次语音只调用一次；取消时通过 AbortController 中止。

## 风险与回滚

- 模型下载 170MB：8 路并发缩短耗时，提供取消与重试；下载失败不破坏已有就绪模型（临时目录原子 rename）。
- 原生模块跨平台打包：与 node-pty/koffi 同样 external + 平台 optional 包 + asarUnpack；本机验证 Windows dev 与 build。
- 回滚：删除新增 speech 模块/协议/UI 与依赖，还原 settings 默认值、协议快照、设置索引；无数据库迁移，删除 `~/.lingshell/speech` 即可清理模型。
