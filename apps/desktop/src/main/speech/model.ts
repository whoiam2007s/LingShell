// 本地语音模型管理：文件清单、就绪探测、初始化下载（分块并发 + 校验 + 原子落盘）。
// 只准备模型文件，不加载模型 / 不启动引擎；模型在 ~/.lingshell/speech/models/<id>/。
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream, createWriteStream, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { tr, type SpeechInitState } from '@lingshell/shared'

export const SPEECH_MODEL_ID = 'x-asr-480ms-zh-en-punct-int8'

export interface SpeechModelFile {
  /** 本地文件名（worker 按这个名字找） */
  name: string
  /** 仓库里的文件名 */
  path: string
  size: number
  sha256: string
}

// 模型为 X-ASR-zh-en 480ms streaming Zipformer transducer int8 + 标点（Apache-2.0）。
// 四个文件来自官方 tarball 的未修改分文件镜像（Hugging Face），逐个按 SHA256 校验。
export const SPEECH_MODEL_FILES: SpeechModelFile[] = [
  {
    name: 'encoder.int8.onnx', path: 'encoder.int8.onnx', size: 155278641,
    sha256: '908596dcc137a73b95be908ca55e88caa1b3dbbe8027c171615f4b0609c5eb1e',
  },
  {
    name: 'decoder.onnx', path: 'decoder.onnx', size: 11309084,
    sha256: 'a1cbc9eac2d5e3fb6617a218c67ad6daaa7f4e0fd225f08b2c22ab0413c8c257',
  },
  {
    name: 'joiner.int8.onnx', path: 'joiner.int8.onnx', size: 2581422,
    sha256: 'aedb7fa697b2ab43f20499826fff7c997eea7d67db77be97769aeeeb726e63b3',
  },
  {
    name: 'tokens.txt', path: 'tokens.txt', size: 58806,
    sha256: 'b818a60878b9aae978cbb8ad594acbd403d76d1af2e31ef4197c84e2dbdba27c',
  },
]

export const SPEECH_MODEL_TOTAL_BYTES = SPEECH_MODEL_FILES.reduce((n, f) => n + f.size, 0)

const MIRROR_BASES = [
  'https://hf-mirror.com/lorneluo/sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05/resolve/main',
  'https://huggingface.co/lorneluo/sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05/resolve/main',
]

export function speechModelDir(rootDir: string): string {
  return join(rootDir, 'speech', 'models', SPEECH_MODEL_ID)
}

function isFilesReady(dir: string, files: SpeechModelFile[]): boolean {
  try {
    return files.every((f) => {
      const st = statSync(join(dir, f.name))
      return st.isFile() && st.size === f.size
    })
  } catch {
    return false
  }
}

/** 模型文件齐全（大小对上）才算就绪；不再每次重算 170MB 的哈希（初始化时已校验）。 */
export function isModelReady(dir: string): boolean {
  return isFilesReady(dir, SPEECH_MODEL_FILES)
}

export interface SpeechModelManagerOptions {
  /** 镜像根地址（测试时可指向本地 HTTP 服务）；缺省用内置镜像列表 */
  bases?: string[]
  /** 大文件分块并发数，缺省 8 */
  connections?: number
  /** 超过这个大小的文件才分块并发（缺省 8MB；测试可调小） */
  parallelMinBytes?: number
  /** 文件清单（缺省用真实模型清单；测试可注入小文件） */
  files?: SpeechModelFile[]
  /** 状态 / 进度变化回调（用于推送 speech:status 事件） */
  onChange?: () => void
  /** 进度刷新间隔（毫秒） */
  progressIntervalMs?: number
}

const abortError = (): Error => Object.assign(new Error('aborted'), { name: 'AbortError' })
const errMsg = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^Error:\s*/, '')
const sleep = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  if (signal.aborted) { reject(abortError()); return }
  const onAbort = () => { clearTimeout(t); reject(abortError()) }
  const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, ms)
  signal.addEventListener('abort', onAbort, { once: true })
})

async function sha256OfFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

export class SpeechModelManager {
  private readonly bases: string[]
  private readonly connections: number
  private readonly parallelMinBytes: number
  private readonly files: SpeechModelFile[]
  private readonly totalBytes: number
  private readonly onChange?: () => void
  private readonly progressIntervalMs: number
  private state: SpeechInitState = { phase: 'idle' }
  private task: Promise<void> | null = null
  private abortCtrl: AbortController | null = null
  private lastNotifyAt = 0
  private receivedBytes = 0
  private fileBytes = new Map<string, number>()

  constructor(private readonly modelDir: string, opts: SpeechModelManagerOptions = {}) {
    this.bases = opts.bases ?? MIRROR_BASES
    this.connections = Math.max(1, Math.min(16, Math.round(opts.connections ?? 8)))
    this.parallelMinBytes = opts.parallelMinBytes ?? 8 * 1024 * 1024
    this.files = opts.files ?? SPEECH_MODEL_FILES
    this.totalBytes = this.files.reduce((n, f) => n + f.size, 0)
    this.onChange = opts.onChange
    this.progressIntervalMs = opts.progressIntervalMs ?? 250
  }

  isReady(): boolean { return isFilesReady(this.modelDir, this.files) }

  /** 当前初始化状态（模型已就绪时恒为 done） */
  initState(): SpeechInitState {
    return this.isReady() ? { phase: 'done' } : { ...this.state }
  }

  isDownloading(): boolean { return this.task !== null }

  /** 开始初始化；已就绪 / 已在进行中时直接返回当前任务。失败不 reject，原因记在 initState().error */
  startInit(): Promise<void> {
    if (this.isReady()) {
      this.state = { phase: 'done' }
      this.onChange?.()
      return Promise.resolve()
    }
    if (this.task) return this.task
    const ac = new AbortController()
    this.abortCtrl = ac
    this.receivedBytes = 0
    this.fileBytes = new Map(this.files.map((f) => [f.name, 0]))
    this.state = { phase: 'downloading', receivedBytes: 0, totalBytes: this.totalBytes, percent: 0 }
    this.onChange?.()
    const task = this.runInit(ac.signal).finally(() => {
      if (this.abortCtrl === ac) this.abortCtrl = null
      if (this.task === task) this.task = null
      this.onChange?.()
    })
    this.task = task
    return task
  }

  /** 取消初始化：中止下载并等清理完成，状态回到未初始化 */
  async cancel(): Promise<void> {
    const ac = this.abortCtrl
    const task = this.task
    if (ac) ac.abort()
    if (task) await task.catch(() => {})
    if (!this.isReady()) {
      this.state = { phase: 'idle' }
      this.onChange?.()
    }
  }

  private addBytes(file: SpeechModelFile, n: number): void {
    this.fileBytes.set(file.name, (this.fileBytes.get(file.name) ?? 0) + n)
    let total = 0
    for (const v of this.fileBytes.values()) total += v
    this.receivedBytes = Math.min(this.totalBytes, total)
    this.reportProgress()
  }

  private resetFileBytes(file: SpeechModelFile): void {
    this.fileBytes.set(file.name, 0)
    let total = 0
    for (const v of this.fileBytes.values()) total += v
    this.receivedBytes = Math.min(this.totalBytes, total)
  }

  private reportProgress(): void {
    const now = Date.now()
    if (now - this.lastNotifyAt < this.progressIntervalMs && this.receivedBytes < this.totalBytes) return
    this.lastNotifyAt = now
    const percent = this.totalBytes > 0
      ? Math.min(100, Math.round((this.receivedBytes / this.totalBytes) * 1000) / 10)
      : 100
    this.state = {
      phase: 'downloading',
      receivedBytes: this.receivedBytes,
      totalBytes: this.totalBytes,
      percent,
    }
    this.onChange?.()
  }

  private async runInit(signal: AbortSignal): Promise<void> {
    const tmpDir = `${this.modelDir}.downloading`
    try {
      rmSync(tmpDir, { recursive: true, force: true })
      mkdirSync(tmpDir, { recursive: true })
      // 每次初始化一个内部取消信号：某个文件失败时中止其它文件下载，并等它们都收尾后再清临时目录
      const ac = new AbortController()
      const onOuterAbort = () => ac.abort()
      if (signal.aborted) ac.abort()
      else signal.addEventListener('abort', onOuterAbort, { once: true })
      try {
        let rootError: unknown
        // 大文件分块并发；小文件同时下
        const jobs = this.files.map(async (f) => {
          try {
            const dest = join(tmpDir, f.name)
            await this.downloadFile(f, dest, ac.signal)
            if (statSync(dest).size !== f.size) {
              throw new Error(tr('模型文件不完整：{file}', { file: f.name }))
            }
          } catch (e) {
            if (!rootError) rootError = e
            ac.abort()
            throw e
          }
        })
        const results = await Promise.allSettled(jobs)
        if (signal.aborted) throw abortError()
        const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
        if (failed) throw rootError ?? failed.reason
        this.state = { phase: 'verifying', receivedBytes: this.totalBytes, totalBytes: this.totalBytes, percent: 100 }
        this.onChange?.()
        // 所有文件下载并收尾后再统一校验哈希，避免重复读盘
        for (const f of this.files) {
          if (signal.aborted) throw abortError()
          const dest = join(tmpDir, f.name)
          if (statSync(dest).size !== f.size) {
            throw new Error(tr('模型文件不完整：{file}', { file: f.name }))
          }
          if ((await sha256OfFile(dest)) !== f.sha256) {
            throw new Error(tr('模型文件校验失败：{file}', { file: f.name }))
          }
        }
        if (signal.aborted) throw abortError()
        mkdirSync(dirname(this.modelDir), { recursive: true })
        rmSync(this.modelDir, { recursive: true, force: true })
        renameSync(tmpDir, this.modelDir)
        this.state = { phase: 'done' }
        this.onChange?.()
      } finally {
        signal.removeEventListener('abort', onOuterAbort)
      }
    } catch (e) {
      // 清理失败（如文件仍被占用）不能把状态更新一起吞掉
      try { rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
      if (signal.aborted) {
        this.state = { phase: 'idle' }
      } else {
        this.state = { phase: 'error', error: errMsg(e) }
        this.onChange?.()
      }
    }
  }

  private async downloadFile(file: SpeechModelFile, dest: string, signal: AbortSignal): Promise<void> {
    // 大文件用 Range 分块并发（镜像单连接限速，8 路能明显缩短初始化时间）
    if (file.size > this.parallelMinBytes && this.connections > 1) {
      try {
        await this.downloadParallel(file, dest, signal)
        return
      } catch (e) {
        if (signal.aborted) throw e
        // 镜像不支持 Range / 分块失败：清掉分块与进度，回退单连接重下（分块任务在 downloadParallel 内已全部收尾）
        this.resetFileBytes(file)
        for (let i = 0; i < this.connections; i++) rmSync(`${dest}.part-${i}`, { force: true })
        rmSync(dest, { force: true })
      }
    }
    await this.downloadSingle(file, dest, signal)
  }

  private async fetchWithRetry(file: SpeechModelFile, range: string | null, signal: AbortSignal): Promise<Response> {
    let lastErr: unknown
    for (const base of this.bases) {
      const url = `${base.replace(/\/+$/, '')}/${file.path}`
      for (let attempt = 0; attempt < 3; attempt++) {
        if (signal.aborted) throw abortError()
        try {
          const res = await fetch(url, {
            ...(range ? { headers: { Range: range } } : {}),
            redirect: 'follow',
            signal,
          })
          if (res.ok) return res
          lastErr = new Error(`HTTP ${res.status}`)
          try { await res.body?.cancel() } catch { /* ignore */ }
          if (res.status === 404 || res.status === 403) break
        } catch (e) {
          if (signal.aborted) throw abortError()
          lastErr = e
        }
        await sleep(400 * 2 ** attempt, signal)
      }
    }
    throw new Error(tr('下载模型文件失败：{file}（{error}）', { file: file.name, error: errMsg(lastErr) }))
  }

  private async pipeToFile(file: SpeechModelFile, res: Response, dest: string, signal: AbortSignal, maxBytes: number): Promise<void> {
    if (!res.body) {
      throw new Error(tr('下载模型文件失败：{file}（{error}）', { file: file.name, error: 'empty body' }))
    }
    const src = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0])
    let received = 0
    const counter = new Transform({
      transform: (chunk, _enc, cb) => {
        const n = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk as Uint8Array)
        received += n
        if (received > maxBytes) {
          cb(new Error(tr('模型文件不完整：{file}', { file: file.name })))
          return
        }
        this.addBytes(file, n)
        cb(null, chunk)
      },
    })
    await pipeline(src, counter, createWriteStream(dest), { signal })
  }

  private async downloadSingle(file: SpeechModelFile, dest: string, signal: AbortSignal): Promise<void> {
    const res = await this.fetchWithRetry(file, null, signal)
    await this.pipeToFile(file, res, dest, signal, file.size)
  }

  private async downloadParallel(file: SpeechModelFile, dest: string, signal: AbortSignal): Promise<void> {
    const n = this.connections
    const chunkSize = Math.ceil(file.size / n)
    const parts: string[] = []
    // 某块失败时中止其它块，并等全部 fetch/pipeline 收尾后才清理临时分块或回退
    const ac = new AbortController()
    const onOuterAbort = () => ac.abort()
    if (signal.aborted) ac.abort()
    else signal.addEventListener('abort', onOuterAbort, { once: true })
    let rootError: unknown
    try {
      const tasks = Array.from({ length: n }, async (_, i) => {
        const start = i * chunkSize
        const end = Math.min(file.size - 1, start + chunkSize - 1)
        if (start > end) return
        const part = `${dest}.part-${i}`
        parts[i] = part
        try {
          const res = await this.fetchWithRetry(file, `bytes=${start}-${end}`, ac.signal)
          if (res.status !== 206) {
            try { await res.body?.cancel() } catch { /* ignore */ }
            throw new Error('range not supported')
          }
          await this.pipeToFile(file, res, part, ac.signal, end - start + 1)
          if (statSync(part).size !== end - start + 1) throw new Error('bad chunk size')
        } catch (e) {
          if (!rootError) rootError = e
          ac.abort()
          throw e
        }
      })
      const results = await Promise.allSettled(tasks)
      if (signal.aborted) throw abortError()
      const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
      if (failed) throw rootError ?? failed.reason
      // 合并分块到最终临时文件
      const out = createWriteStream(dest)
      let outErr: Error | null = null
      const onOutError = (e: Error) => { outErr = e }
      out.on('error', onOutError)
      try {
        for (const part of parts) {
          if (!part) continue
          for await (const chunk of createReadStream(part)) {
            if (signal.aborted) throw abortError()
            if (outErr) throw outErr
            if (!out.write(chunk)) await once(out, 'drain')
          }
        }
        if (outErr) throw outErr
        await new Promise<void>((resolve, reject) => {
          function onFinish() { out.off('error', onEndError); resolve() }
          function onEndError(e: Error) { out.off('finish', onFinish); reject(e) }
          out.once('finish', onFinish)
          out.once('error', onEndError)
          out.end()
        })
      } catch (e) {
        out.destroy()
        throw e
      } finally {
        out.off('error', onOutError)
      }
    } finally {
      signal.removeEventListener('abort', onOuterAbort)
      for (const part of parts) if (part) rmSync(part, { force: true })
    }
  }
}
