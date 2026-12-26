import { describe, it, expect, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SPEECH_MODEL_FILES, SpeechModelManager, isModelReady, type SpeechModelFile } from './model.js'

const sha = (buf: Buffer) => createHash('sha256').update(buf).digest('hex')

function makeFixture(): { files: SpeechModelFile[]; bodies: Map<string, Buffer> } {
  const bodies = new Map<string, Buffer>()
  const files: SpeechModelFile[] = []
  for (const [name, body] of [
    ['encoder.bin', Buffer.from(Array.from({ length: 3000 }, (_, i) => i % 251))],
    ['decoder.bin', Buffer.alloc(20, 2)],
    ['joiner.bin', Buffer.alloc(10, 3)],
    ['tokens.txt', Buffer.from('a 1\n')],
  ] as const) {
    const buf = Buffer.from(body)
    bodies.set(name, buf)
    files.push({ name, path: name, size: buf.length, sha256: sha(buf) })
  }
  return { files, bodies }
}

/** 本地测试 HTTP 服务：按需支持 Range、损坏内容、慢速/延迟 */
function serve(bodies: Map<string, Buffer>, opts: { range?: boolean; corrupt?: string; delayMs?: number; failRangeStart?: number } = {}) {
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const name = decodeURIComponent((req.url ?? '/').slice(1))
    const body = bodies.get(name)
    if (!body) { res.writeHead(404); res.end('nope'); return }
    let data = body
    if (opts.corrupt === name) {
      data = Buffer.from(body)
      data[0] = (data[0] + 1) % 256
    }
    if (opts.range && opts.failRangeStart !== undefined && req.headers.range) {
      const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range)
      if (m && Number(m[1]) === opts.failRangeStart) { res.writeHead(404); res.end('no range'); return }
    }
    const send = () => {
      const range = req.headers.range
      if (opts.range && range) {
        const m = /^bytes=(\d+)-(\d+)$/.exec(range)
        if (!m) { res.writeHead(416); res.end(); return }
        const start = Number(m[1])
        const end = Number(m[2])
        if (opts.failRangeStart === start) { res.writeHead(404); res.end('no range'); return }
        const slice = data.subarray(start, end + 1)
        res.writeHead(206, { 'Content-Length': String(slice.length), 'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Accept-Ranges': 'bytes' })
        res.end(slice)
      } else {
        res.writeHead(200, { 'Content-Length': String(data.length) })
        res.end(data)
      }
    }
    if (opts.delayMs) setTimeout(send, opts.delayMs)
    else send()
  })
  return new Promise<{ server: Server; base: string }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      resolve({ server, base: `http://127.0.0.1:${port}` })
    })
  })
}

describe('语音模型下载管理', () => {
  const dirs: string[] = []
  const servers: Server[] = []
  const tempDir = () => { const d = mkdtempSync(join(tmpdir(), 'ls-speech-')); dirs.push(d); return d }
  afterEach(() => {
    for (const s of servers.splice(0)) s.close()
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('真实模型清单含 4 个文件、总大小合理、哈希格式正确', () => {
    expect(SPEECH_MODEL_FILES).toHaveLength(4)
    expect(SPEECH_MODEL_FILES.map((f) => f.name)).toEqual(['encoder.int8.onnx', 'decoder.onnx', 'joiner.int8.onnx', 'tokens.txt'])
    expect(SPEECH_MODEL_FILES.reduce((n, f) => n + f.size, 0)).toBeGreaterThan(160 * 1024 * 1024)
    expect(SPEECH_MODEL_FILES.every((f) => /^[0-9a-f]{64}$/.test(f.sha256))).toBe(true)
  })

  it('isModelReady 只认真实模型文件齐全且大小一致', () => {
    const dir = tempDir()
    expect(isModelReady(dir)).toBe(false)
    for (const f of SPEECH_MODEL_FILES) writeFileSync(join(dir, f.name), Buffer.alloc(f.size))
    expect(isModelReady(dir)).toBe(true)
    writeFileSync(join(dir, SPEECH_MODEL_FILES[0].name), Buffer.alloc(1))
    expect(isModelReady(dir)).toBe(false)
  })

  it('单连接下载 + 校验通过 → 原子落盘为就绪，临时目录清理', async () => {
    const { files, bodies } = makeFixture()
    const { server, base } = await serve(bodies)
    servers.push(server)
    const root = tempDir()
    const modelDir = join(root, 'models', 'x')
    const phases: string[] = []
    const mgr = new SpeechModelManager(modelDir, {
      bases: [base], files, progressIntervalMs: 0,
      onChange: () => phases.push(mgr.initState().phase),
    })
    await mgr.startInit()
    expect(mgr.initState()).toEqual({ phase: 'done' })
    expect(mgr.isReady()).toBe(true)
    for (const f of files) expect(readFileSync(join(modelDir, f.name)).equals(bodies.get(f.name)!)).toBe(true)
    expect(existsSync(`${modelDir}.downloading`)).toBe(false)
    expect(phases).toContain('downloading')
    expect(phases).toContain('verifying')
    expect(phases.at(-1)).toBe('done')
  })

  it('分块下载某块失败：等其它分块收尾并清理后回退单连接，残留分块不会落进模型目录', async () => {
    const { files, bodies } = makeFixture()
    const { server, base } = await serve(bodies, { range: true, failRangeStart: 0, delayMs: 200 })
    servers.push(server)
    const root = tempDir()
    const modelDir = join(root, 'models', 'x')
    const mgr = new SpeechModelManager(modelDir, {
      bases: [base], files, connections: 4, parallelMinBytes: 100, progressIntervalMs: 0,
    })
    await mgr.startInit()
    expect(mgr.initState()).toEqual({ phase: 'done' })
    for (const f of files) expect(readFileSync(join(modelDir, f.name)).equals(bodies.get(f.name)!)).toBe(true)
    expect(readdirSync(modelDir).sort()).toEqual(files.map((f) => f.name).sort())
    expect(existsSync(`${modelDir}.downloading`)).toBe(false)
  })

  it('分块 Range 并发下载正确拼接，进度不超 100%', async () => {
    const { files, bodies } = makeFixture()
    const { server, base } = await serve(bodies, { range: true })
    servers.push(server)
    const root = tempDir()
    const modelDir = join(root, 'models', 'x')
    const progress: number[] = []
    const mgr = new SpeechModelManager(modelDir, {
      bases: [base], files, connections: 4, parallelMinBytes: 100, progressIntervalMs: 0,
      onChange: () => { const s = mgr.initState(); if (s.phase === 'downloading') progress.push(s.percent ?? 0); else if (s.phase === 'done') progress.push(100) },
    })
    await mgr.startInit()
    expect(mgr.initState()).toEqual({ phase: 'done' })
    for (const f of files) expect(readFileSync(join(modelDir, f.name)).equals(bodies.get(f.name)!)).toBe(true)
    expect(progress.length).toBeGreaterThan(0)
    expect(Math.max(...progress)).toBe(100)
    expect(Math.min(...progress)).toBeGreaterThanOrEqual(0)
  })

  it('服务端不支持 Range（回 200）自动回退单连接下载', async () => {
    const { files, bodies } = makeFixture()
    const { server, base } = await serve(bodies, { range: false })
    servers.push(server)
    const root = tempDir()
    const modelDir = join(root, 'models', 'x')
    const mgr = new SpeechModelManager(modelDir, {
      bases: [base], files, connections: 4, parallelMinBytes: 100, progressIntervalMs: 0,
    })
    await mgr.startInit()
    expect(mgr.initState()).toEqual({ phase: 'done' })
    for (const f of files) expect(readFileSync(join(modelDir, f.name)).equals(bodies.get(f.name)!)).toBe(true)
  })

  it('校验失败进入 error 且不落盘', async () => {
    const { files, bodies } = makeFixture()
    const { server, base } = await serve(bodies, { corrupt: 'decoder.bin' })
    servers.push(server)
    const root = tempDir()
    const modelDir = join(root, 'models', 'x')
    const mgr = new SpeechModelManager(modelDir, {
      bases: [base], files, connections: 1, progressIntervalMs: 0,
    })
    await mgr.startInit()
    expect(mgr.initState().phase).toBe('error')
    expect(mgr.initState().error).toContain('decoder.bin')
    expect(mgr.isReady()).toBe(false)
    expect(existsSync(modelDir)).toBe(false)
    expect(existsSync(`${modelDir}.downloading`)).toBe(false)
  })

  it('取消下载 → 状态回到 idle、清理临时文件', async () => {
    const { files, bodies } = makeFixture()
    const { server, base } = await serve(bodies, { delayMs: 300 })
    servers.push(server)
    const root = tempDir()
    const modelDir = join(root, 'models', 'x')
    const mgr = new SpeechModelManager(modelDir, {
      bases: [base], files, connections: 1, progressIntervalMs: 0,
    })
    const task = mgr.startInit()
    expect(mgr.isDownloading()).toBe(true)
    await mgr.cancel()
    await task
    expect(mgr.initState()).toEqual({ phase: 'idle' })
    expect(mgr.isDownloading()).toBe(false)
    expect(existsSync(modelDir)).toBe(false)
    expect(existsSync(`${modelDir}.downloading`)).toBe(false)
  })
})
