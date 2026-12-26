// 本地语音识别子进程（Electron spawn 时带 ELECTRON_RUN_AS_NODE=1）：
// 只有收到 init 才加载模型；stdin 行分隔 JSON 协议，stdout 只输出协议响应。
// 主进程断开 stdin（应用退出 / 空闲 kill）时本进程随之退出，不常驻。
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import * as readline from 'node:readline'
import { normalizeTranscript } from './text.js'

interface OnlineStreamLike {
  acceptWaveform(o: { samples: Float32Array; sampleRate: number }): void
  inputFinished(): void
}
interface OnlineRecognizerLike {
  createStream(): OnlineStreamLike
  isReady(s: OnlineStreamLike): boolean
  decode(s: OnlineStreamLike): void
  getResult(s: OnlineStreamLike): { text?: string }
}
interface SherpaModule {
  OnlineRecognizer: new (config: unknown) => OnlineRecognizerLike
}

interface Req {
  id?: number
  cmd: string
  modelDir?: string
  sessionId?: string
  pcm?: string
}

const nodeRequire = createRequire(import.meta.url)

let recognizer: OnlineRecognizerLike | null = null
let stream: OnlineStreamLike | null = null
let activeSession: string | null = null

function send(obj: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(obj) + '\n')
}

function decodeReady(): string {
  if (!recognizer || !stream) return ''
  while (recognizer.isReady(stream)) recognizer.decode(stream)
  return normalizeTranscript(recognizer.getResult(stream)?.text ?? '')
}

function init(modelDir: string): void {
  const files = {
    encoder: join(modelDir, 'encoder.int8.onnx'),
    decoder: join(modelDir, 'decoder.onnx'),
    joiner: join(modelDir, 'joiner.int8.onnx'),
    tokens: join(modelDir, 'tokens.txt'),
  }
  for (const [k, p] of Object.entries(files)) {
    if (!existsSync(p)) throw new Error(`model file missing: ${k}`)
  }
  const sherpa = nodeRequire('sherpa-onnx-node') as SherpaModule
  recognizer = new sherpa.OnlineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: files,
      tokens: files.tokens,
      numThreads: 1,
      provider: 'cpu',
      modelType: 'zipformer2',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    enableEndpoint: false,
    maxActivePaths: 4,
  })
}

function handle(req: Req): Record<string, unknown> {
  const id = req.id
  switch (req.cmd) {
    case 'init': {
      if (!recognizer) init(String(req.modelDir ?? ''))
      return { id, ok: true }
    }
    case 'start': {
      if (!recognizer) throw new Error('not initialized')
      stream = recognizer.createStream()
      activeSession = req.sessionId ?? null
      return { id, ok: true }
    }
    case 'audio': {
      if (!recognizer || !stream) throw new Error('no active session')
      if (req.sessionId !== activeSession) throw new Error('session mismatch')
      const raw = Buffer.from(String(req.pcm ?? ''), 'base64')
      const n = raw.length >> 1
      const samples = new Float32Array(n)
      for (let i = 0; i < n; i++) samples[i] = raw.readInt16LE(i * 2) / 32768
      stream.acceptWaveform({ samples, sampleRate: 16000 })
      return { id, ok: true, text: decodeReady() }
    }
    case 'end': {
      if (!recognizer || !stream) throw new Error('no active session')
      if (req.sessionId !== activeSession) throw new Error('session mismatch')
      // 补一小段静音再结束输入，让尾部字的输出更稳定（手动停止时尤其明显）
      stream.acceptWaveform({ samples: new Float32Array(4800), sampleRate: 16000 })
      while (recognizer.isReady(stream)) recognizer.decode(stream)
      stream.inputFinished()
      while (recognizer.isReady(stream)) recognizer.decode(stream)
      const text = normalizeTranscript(recognizer.getResult(stream)?.text ?? '')
      stream = null
      activeSession = null
      return { id, ok: true, text }
    }
    case 'cancel': {
      stream = null
      activeSession = null
      return { id, ok: true }
    }
    case 'shutdown': {
      stream = null
      activeSession = null
      return { id, ok: true, shutdown: true }
    }
    default:
      throw new Error(`unknown cmd: ${req.cmd}`)
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

rl.on('line', (line) => {
  if (!line.trim()) return
  let req: Req
  try {
    req = JSON.parse(line) as Req
  } catch {
    return
  }
  try {
    const res = handle(req)
    send(res)
    if (req.cmd === 'shutdown') {
      rl.close()
      process.exit(0)
    }
  } catch (e) {
    send({ id: req.id, ok: false, error: String((e as Error)?.message ?? e) })
  }
})

// 主进程退出 / 空闲 kill 关掉 stdin：进程自行退出，释放模型内存
rl.on('close', () => {
  stream = null
  activeSession = null
  process.exit(0)
})
