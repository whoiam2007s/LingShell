// 语音领域服务：组合模型管理、引擎子进程、一次性 LLM 整理与状态广播。
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { DshController } from '@lingshell/dsh-controller'
import { DEFAULT_SYSTEM_SETTINGS, tr, type SpeechEndResult, type SpeechPolishResult, type SpeechStartResult, type SpeechStatus } from '@lingshell/shared'
import type { MainContext } from '../core/index.js'
import { SpeechModelManager, speechModelDir } from './model.js'
import { SpeechEngine } from './engine.js'
import { VoicePolisher } from './polish.js'

const here = dirname(fileURLToPath(import.meta.url))
const nodeRequire = createRequire(import.meta.url)

export interface SpeechServiceOptions {
  modelDir?: string
  workerPath?: string
  bases?: string[]
  connections?: number
}

export class SpeechService {
  readonly modelDir: string
  readonly model: SpeechModelManager
  readonly engine: SpeechEngine
  readonly polisher: VoicePolisher
  private disposed = false

  constructor(private readonly ctx: MainContext, controller: DshController, opts: SpeechServiceOptions = {}) {
    this.modelDir = opts.modelDir ?? speechModelDir(ctx.paths.root)
    this.model = new SpeechModelManager(this.modelDir, {
      bases: opts.bases,
      connections: opts.connections,
      onChange: () => { this.emitStatus() },
    })
    // main 构建产物是 out/main/index.js；worker 同目录 speech-worker.js。
    // 打包后 worker 被 asarUnpack 解包到 app.asar.unpacked，优先用解包路径给子进程执行。
    const packedWorker = join(here, 'speech-worker.js')
    const unpackedWorker = packedWorker.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked')
    const workerPath = opts.workerPath ?? (existsSync(unpackedWorker) ? unpackedWorker : packedWorker)
    this.engine = new SpeechEngine({
      modelDir: this.modelDir,
      workerPath,
      isModelReady: () => this.model.isReady(),
      getIdleExitMin: () => {
        const s = { ...DEFAULT_SYSTEM_SETTINGS, ...(this.ctx.settings.get().system ?? {}) }
        return s.voiceIdleExitMin ?? 3
      },
      onStateChange: () => { this.emitStatus() },
    })
    this.polisher = new VoicePolisher(controller)
  }

  private runtimeAvailable(): boolean {
    try {
      nodeRequire.resolve('sherpa-onnx-node')
      return true
    } catch {
      return false
    }
  }

  status(): SpeechStatus {
    return {
      runtimeAvailable: this.runtimeAvailable(),
      localReady: this.model.isReady(),
      init: this.model.initState(),
      engine: this.engine.getState(),
    }
  }

  private emitStatus(): void {
    if (this.disposed) return
    this.ctx.send({ type: 'speech:status', status: this.status() })
  }

  initLocal(): SpeechStatus {
    if (!this.runtimeAvailable()) throw new Error(tr('当前平台不支持本地语音识别'))
    if (!this.model.isReady()) {
      // 启动异步下载；状态 / 进度通过 speech:status 事件推送（失败已记在 initState，这里只兜未捕获拒绝）
      void this.model.startInit().catch(() => {})
    }
    return this.status()
  }

  async cancelInit(): Promise<SpeechStatus> {
    await this.model.cancel()
    return this.status()
  }

  stopEngine(): SpeechStatus {
    this.engine.stop()
    return this.status()
  }

  async startSession(): Promise<SpeechStartResult> {
    if (!this.runtimeAvailable()) throw new Error(tr('当前平台不支持本地语音识别'))
    if (!this.model.isReady()) throw new Error(tr('本地语音模型尚未初始化'))
    return { sessionId: await this.engine.startSession() }
  }

  audio(sessionId: string, pcm: Int16Array): Promise<{ text: string }> {
    return this.engine.audio(sessionId, pcm).then((text) => ({ text }))
  }

  endSession(sessionId: string): Promise<SpeechEndResult> {
    return this.engine.endSession(sessionId).then((text) => ({ text }))
  }

  cancelSession(sessionId: string): Promise<void> {
    return this.engine.cancelSession(sessionId)
  }

  polish(id: string, text: string, context?: string): Promise<SpeechPolishResult> {
    return this.polisher.polish(id, text, context)
  }

  cancelPolish(id: string): void {
    this.polisher.cancel(id)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    void this.model.cancel()
    this.engine.dispose()
    this.polisher.cancelAll()
  }
}
