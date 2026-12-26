// 本地语音引擎子进程管理：懒启动（首次 startSession 才 spawn + 加载模型）、
// 单活动会话、空闲超时自动退出释放内存、应用退出立即清理。
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { tr, type SpeechEngineState } from '@lingshell/shared'

interface WorkerResponse {
  id?: number
  ok?: boolean
  text?: string
  error?: string
}
interface Pending {
  resolve: (r: WorkerResponse) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export interface SpeechEngineOptions {
  modelDir: string
  workerPath: string
  isModelReady: () => boolean
  /** 每次会话结束排空闲定时器时读最新设置（分钟，1–30） */
  getIdleExitMin: () => number
  onStateChange: (state: SpeechEngineState, error?: string) => void
}

const errMsg = (e: unknown): string => String((e as Error)?.message ?? e)

export class SpeechEngine {
  private child: ChildProcessWithoutNullStreams | null = null
  private ready = false
  private state: SpeechEngineState = 'stopped'
  private lastError: string | undefined
  private pending = new Map<number, Pending>()
  private nextId = 1
  private activeSession: string | null = null
  private startingSession: number | null = null
  private startSeq = 0
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private starting: Promise<void> | null = null
  private disposed = false
  private stderrTail = ''

  constructor(private readonly opts: SpeechEngineOptions) {}

  getState(): { state: SpeechEngineState; error?: string } {
    return { state: this.state, ...(this.lastError ? { error: this.lastError } : {}) }
  }

  private setState(state: SpeechEngineState, error?: string): void {
    this.state = state
    this.lastError = error
    this.opts.onStateChange(state, error)
  }

  private spawnWorker(): void {
    this.stderrTail = ''
    const child = spawn(process.execPath, [this.opts.workerPath], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    }) as ChildProcessWithoutNullStreams
    this.child = child
    // 子进程突然退出时写 stdin 可能异步抛 EPIPE；不接住会变成主进程未捕获异常
    child.stdin.on('error', () => {})

    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let msg: WorkerResponse
      try { msg = JSON.parse(trimmed) as WorkerResponse } catch { return }
      if (typeof msg.id !== 'number') return
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.ok) p.resolve(msg)
      else p.reject(new Error(msg.error || tr('语音引擎请求失败')))
    })
    // worker 正常不写 stderr；只保留末尾一小段给报错（不含音频 / 转录文本）
    child.stderr.on('data', (d: Buffer) => {
      this.stderrTail = (this.stderrTail + d.toString()).slice(-1000)
    })
    child.on('error', (e) => {
      if (this.child !== child) return
      this.handleExit(tr('语音引擎启动失败：{error}', { error: errMsg(e) }))
    })
    child.on('exit', (code) => {
      if (this.child !== child) return
      const tail = this.stderrTail.trim().split('\n').pop()
      const msg = tail || tr('语音引擎意外退出（代码 {code}）', { code: code ?? '-' })
      this.handleExit(msg)
    })
  }

  private handleExit(message: string): void {
    this.child = null
    this.ready = false
    this.starting = null
    this.activeSession = null
    this.startingSession = null
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new Error(tr('语音引擎已退出')))
    }
    this.pending.clear()
    if (this.disposed || this.state === 'stopped') {
      if (!this.disposed) this.setState('stopped')
    } else {
      this.setState('error', message)
    }
  }

  private request(cmd: string, payload: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<WorkerResponse> {
    const child = this.child
    if (!child || !child.stdin.writable) return Promise.reject(new Error(tr('语音引擎未启动')))
    const id = this.nextId++
    return new Promise<WorkerResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(tr('语音引擎响应超时')))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        child.stdin.write(JSON.stringify({ id, cmd, ...payload }) + '\n')
      } catch (e) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(new Error(errMsg(e)))
      }
    })
  }

  private ensureReady(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error(tr('语音输入已关闭')))
    if (this.ready && this.child) return Promise.resolve()
    if (this.starting) return this.starting
    if (!this.opts.isModelReady()) return Promise.reject(new Error(tr('本地语音模型尚未初始化')))
    this.setState('starting')
    let child: ChildProcessWithoutNullStreams | null = null
    const p = (async () => {
      this.spawnWorker()
      child = this.child
      await this.request('init', { modelDir: this.opts.modelDir }, 30_000)
      if (!this.child || this.child !== child) throw new Error(tr('语音引擎已退出'))
      this.ready = true
      this.setState('ready')
    })()
    this.starting = p
    p.catch((e) => {
      if (this.disposed) return
      // 启动过程中被 stop() 或新的启动替换：旧流程的失败不要覆盖当前状态，也不要杀掉新子进程
      if (child && this.child !== child) return
      this.stopChild()
      this.setState('error', errMsg(e))
    }).finally(() => {
      if (this.starting === p) this.starting = null
    })
    return p
  }

  private clearIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private scheduleIdle(): void {
    this.clearIdle()
    if (this.disposed || !this.child) return
    const raw = Number(this.opts.getIdleExitMin())
    const minutes = Number.isFinite(raw) ? Math.max(1, Math.min(30, raw)) : 3
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (!this.activeSession) this.stop()
    }, minutes * 60_000)
    this.idleTimer.unref?.()
  }

  private stopChild(): void {
    const child = this.child
    this.child = null
    this.ready = false
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new Error(tr('语音引擎已停止')))
    }
    this.pending.clear()
    if (!child) return
    try { child.stdin.write(JSON.stringify({ id: 0, cmd: 'shutdown' }) + '\n') } catch { /* ignore */ }
    try { child.stdin.end() } catch { /* ignore */ }
    try { child.kill() } catch { /* ignore */ }
  }

  /** 立即停止引擎（空闲超时 / 设置页手动停止 / 应用退出） */
  stop(): void {
    this.clearIdle()
    this.activeSession = null
    this.startingSession = null
    const had = !!this.child || this.state !== 'stopped'
    this.starting = null
    this.stopChild()
    if (had) this.setState('stopped')
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.stop()
  }

  /** 开始一次语音会话；首次触发时拉起子进程并加载模型 */
  async startSession(): Promise<string> {
    if (this.disposed) throw new Error(tr('语音输入已关闭'))
    this.clearIdle()
    if (this.activeSession || this.startingSession !== null) throw new Error(tr('已有语音输入正在进行'))
    const startId = ++this.startSeq
    this.startingSession = startId
    try {
      await this.ensureReady()
      if (this.disposed) throw new Error(tr('语音输入已关闭'))
      // 启动期间被 stop()（用户在首次加载模型时关闭语音）中止，不再创建会话
      if (this.startingSession !== startId) throw new Error(tr('语音输入已取消'))
      const sessionId = `voice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      await this.request('start', { sessionId }, 10_000)
      if (this.startingSession !== startId) throw new Error(tr('语音输入已取消'))
      this.activeSession = sessionId
      return sessionId
    } finally {
      if (this.startingSession === startId) this.startingSession = null
    }
  }

  async audio(sessionId: string, pcm: Int16Array): Promise<string> {
    if (!this.activeSession || this.activeSession !== sessionId) throw new Error(tr('语音会话已结束'))
    if (!pcm || pcm.length === 0) return ''
    const buf = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)
    const res = await this.request('audio', { sessionId, pcm: buf.toString('base64') }, 15_000)
    return res.text ?? ''
  }

  async endSession(sessionId: string): Promise<string> {
    if (this.activeSession !== sessionId) throw new Error(tr('语音会话已结束'))
    try {
      const res = await this.request('end', { sessionId }, 15_000)
      return res.text ?? ''
    } finally {
      if (this.activeSession === sessionId) this.activeSession = null
      this.scheduleIdle()
    }
  }

  async cancelSession(sessionId: string): Promise<void> {
    if (this.activeSession !== sessionId) return
    try { await this.request('cancel', { sessionId }, 5_000) } catch { /* 会话已断 / 子进程已退 */ }
    if (this.activeSession === sessionId) this.activeSession = null
    this.scheduleIdle()
  }
}
