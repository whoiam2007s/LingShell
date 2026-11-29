// 接口调试面板（见 shared/ops/apiDebug.ts）：请求集合 / 环境变量存数据目录 api-debug.json；发送在主进程做。
// 本机发送 = Node fetch（不跟随重定向）；从某台主机发送 = 该 SSH 终端的独立 exec channel 跑 curl -K -，
// URL / 请求头 / 请求体经 stdin 传给 curl，不出现在远端命令行里。密钥占位符发送前才展开成明文，
// 响应里出现的密钥明文换回占位符；集合 / 历史里只存模板（占位符）。
//
// 响应按形态分流（见 shared 的 apiMode）：SSE / 流式文本逐块推事件给界面；二进制落盘下载 + 进度；
// 其余一次性读完。流式与一次性内容只在内存里（关掉面板就没了），只有下载的文件落盘。
import { readJson, writeJson } from '@lingshell/config'
import {
  API_BODY_MAX, API_DOWNLOAD_FREE_MAX, API_DOWNLOAD_RESERVE, API_HISTORY_MAX, API_TIMEOUT_MS, apiFileName, apiMode, apiSpaceVerdict, checkApiUrl, curlConfig,
  emptyApiStore, encodeApiForm, fmtBytes, parseCurlHead, parseCurlOutput, remoteCurlCommand, resolveApiRequest, sanitizeApiRequest, sanitizeApiStore, tr,
  type ApiFileInfo, type ApiHistoryItem, type ApiKV, type ApiMode, type ApiResponse, type ApiStore, type AppEvent, type ResolvedRequest, type TerminalInfo,
} from '@lingshell/shared'
import type { ExecStreamHandlers } from '@lingshell/terminal-core'
import { createWriteStream, type WriteStream } from 'node:fs'
import { mkdir, readFile, statfs, unlink } from 'node:fs/promises'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { basename, dirname, extname, join, parse, resolve } from 'node:path'
import { StringDecoder } from 'node:string_decoder'

export interface ApiDebugDeps {
  handle(channel: string, fn: (e: unknown, ...args: unknown[]) => unknown): void
  /** 推事件给界面（流式分块 / 下载进度） */
  send(ev: AppEvent): void
  /** 下载文件的保存目录（数据目录下；删除也只允许删这里的） */
  dir: string
  file: string
  terminal(id: string): TerminalInfo | undefined
  hostKey(terminalId: string): string | undefined
  /** 远程发送：独立 exec channel，边收边回调（见 terminal-core 的 execStream）；stdin = curl 的配置（URL / 头 / 体） */
  execStream(terminalId: string, command: string, h: ExecStreamHandlers, stdin?: string): () => void
  /** 密钥占位符 → 明文（不加 shell 引号；hostKey 决定可用范围，不能用时抛错） */
  expandSecrets(hostKey: string, text: string): string
  /** 明文 → 占位符 */
  mask(text: string): string
  fetch?: typeof fetch
}

// 二进制判定在 shared/ops/apiDebug.ts（API_BINARY_RE）：响应形态判定和这里共用一套规则
// multipart 本机文件字段的 Content-Type：按扩展名猜，猜不到用 octet-stream
const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf', '.zip': 'application/zip', '.gz': 'application/gzip', '.json': 'application/json', '.txt': 'text/plain',
  '.csv': 'text/csv', '.xml': 'application/xml', '.html': 'text/html', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg',
}
const mimeOf = (p: string) => MIME[extname(p).toLowerCase()] ?? 'application/octet-stream'

export function loadApiStore(file: string): ApiStore {
  // readJson：损坏时改名为 .corrupt-<时间戳> 再返回 undefined，下一次保存不会静默覆盖；写盘统一 0600 + 原子写
  try { return sanitizeApiStore(readJson<unknown>(file)) } catch { return emptyApiStore() }
}
function saveApiStore(file: string, s: ApiStore): void {
  writeJson(file, s)
}

/** 一次请求的运行态：reqId 用于推事件，stop 让「停止」能掐断（本地 abort / 远程关 exec channel） */
interface SendRun {
  reqId?: string
  forceStream: boolean
  stopped: boolean
  stop?: () => void
  /** 上次推进度事件的时刻（节流用） */
  lastAt: number
}

// 分块按到达顺序逐块脱敏；万一密钥正好被切在两个分块中间会漏（一次性响应是整段脱敏的）
const chunkEvent = (run: SendRun, d: ApiDebugDeps, kind: 'sse' | 'text', text: string) => {
  if (run.reqId && text) d.send({ type: 'api:debugChunk', reqId: run.reqId, kind, text: d.mask(text) })
}
/** 进度按 120ms 节流（下载回调很密，逐块发会把界面刷爆）；最后一块一定发 */
const progressEvent = (run: SendRun, d: ApiDebugDeps, received: number, total?: number) => {
  if (!run.reqId) return
  if (received < (total ?? Number.POSITIVE_INFINITY) && Date.now() - run.lastAt < 120) return
  run.lastAt = Date.now()
  d.send({ type: 'api:debugProgress', reqId: run.reqId, received, ...(total !== undefined ? { total } : {}) })
}

/** 停止 / 超时换成给人看的说明，别把 AbortError 抛到界面 */
function stoppedOr(e: unknown, run: SendRun, timedOut: boolean): Error {
  if (run.stopped) return new Error(tr('已停止'))
  if (timedOut) return new Error(tr('请求超时（{n} 秒）', { n: API_TIMEOUT_MS / 1000 }))
  return e instanceof Error ? e : new Error(String(e))
}

/** 本机发送的请求体：multipart 的 key=@路径 读本机文件，Content-Type 交给 fetch 带 boundary 生成 */
async function localBody(r: ResolvedRequest): Promise<{ headers: [string, string][]; body: string | FormData | undefined }> {
  if (!r.multipart) return { headers: r.headers, body: r.body }
  const fd = new FormData()
  for (const [k, v] of r.multipart) {
    if (!v.startsWith('@')) { fd.append(k, v); continue }
    const p = v.slice(1)
    try {
      const buf = await readFile(p)
      fd.append(k, new Blob([buf], { type: mimeOf(p) }), basename(p))
    } catch (e) {
      throw new Error(tr('读取文件失败：{path}（{err}）', { path: p, err: e instanceof Error ? e.message : String(e) }), { cause: e })
    }
  }
  return { headers: r.headers.filter(([k]) => k.toLowerCase() !== 'content-type'), body: fd }
}

/**
 * 读响应体：流式形态每块推给界面（界面自己滚），最多留前 API_BODY_MAX 字节；一次性形态攒够就停读。
 * 中途断流不能当完整响应当成功（已收到的字节不可信）。
 */
async function readBody(res: Response, run: SendRun, d: ApiDebugDeps, kind?: 'sse' | 'text'): Promise<{ text: string; total: number; truncated: boolean }> {
  const chunks: Uint8Array[] = []
  const dec = new StringDecoder('utf8')
  let total = 0, kept = 0, truncated = false
  const reader = res.body?.getReader()
  if (reader) {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.length
        if (kept < API_BODY_MAX) {
          const take = value.subarray(0, Math.min(value.length, API_BODY_MAX - kept))
          chunks.push(take); kept += take.length
        } else truncated = true
        if (kind) chunkEvent(run, d, kind, dec.write(Buffer.from(value)))
        else if (total > API_BODY_MAX) {   // 一次性：够显示了就不再读
          truncated = true
          await reader.cancel().catch(() => {})
          break
        }
      }
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') throw e   // 停止 / 超时由外层翻译
      throw new Error(tr('响应读取中断（已收到 {n} 字节）：{error}', { n: total, error: e instanceof Error ? e.message : String(e) }), { cause: e })
    }
  }
  return { text: Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8'), total, truncated }
}

/** 本机磁盘剩余字节（拿不到返回 undefined：放行，界面标注一句「未能确认剩余空间」） */
async function freeOnDisk(dir: string): Promise<number | undefined> {
  try {
    await mkdir(dir, { recursive: true })
    const s = await statfs(dir)
    return s.bavail * s.bsize
  } catch { return undefined }
}

/** 空间不够的说明：D 盘剩余 8.2 GB，小于「文件 12 GB + 1 GB 预留」，已取消下载。 */
const refuseText = (dir: string, free: number, size: number) =>
  tr('{disk}剩余 {free}，小于「文件 {size} + {reserve} 预留」，已取消下载。', {
    disk: process.platform === 'win32' ? tr('{d} 盘', { d: parse(dir).root.replace(/[\\/]+$/, '') }) : tr('磁盘'),
    free: fmtBytes(free), size: fmtBytes(size), reserve: fmtBytes(API_DOWNLOAD_RESERVE),
  })

/** 落盘下载：先按 content-length 判剩余空间，边读边写；停止 / 出错删掉半截文件（别让人以为下完了） */
async function saveLocal(res: Response, o: { ct: string; contentLength?: number; url: string; run: SendRun; d: ApiDebugDeps }): Promise<{ file: ApiFileInfo; freeChecked: boolean }> {
  const needCheck = o.contentLength !== undefined && o.contentLength > API_DOWNLOAD_FREE_MAX
  const free = needCheck ? await freeOnDisk(o.d.dir) : undefined
  const verdict = apiSpaceVerdict(o.contentLength, free)
  if (verdict === 'refuse') throw new Error(refuseText(o.d.dir, free ?? 0, o.contentLength ?? 0))
  await mkdir(o.d.dir, { recursive: true })
  const name = apiFileName(o.url, o.ct)
  const path = join(o.d.dir, name)
  let received = 0
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      received += chunk.length
      progressEvent(o.run, o.d, received, o.contentLength)
      cb(null, chunk)
    },
  })
  try {
    const web = res.body as Parameters<typeof Readable.fromWeb>[0] | null
    await pipeline(web ? Readable.fromWeb(web) : Readable.from([]), counter, createWriteStream(path))
  } catch (e) {
    await unlink(path).catch(() => {})
    throw stoppedOr(e, o.run, false)
  }
  progressEvent(o.run, o.d, received, received)
  return { file: { path, name, size: received, contentType: o.ct }, freeChecked: verdict !== 'unknown' }
}

/** 本机发送：不跟随重定向（3xx 原样给人看）；按响应形态分流（SSE / 流式文本 / 文件下载 / 一次性） */
export async function sendLocal(r: ResolvedRequest, d: ApiDebugDeps, run: SendRun): Promise<{ res: Omit<ApiResponse, 'via'>; file?: ApiFileInfo }> {
  const t0 = performance.now()
  const { headers: reqHeaders, body: reqBody } = await localBody(r)
  const ac = new AbortController()
  let timedOut = false
  // 先只给「拿到响应头」这么长的时间；一次性形态读完 body 再给一个同样的时限（大文件下载 / SSE 由用户点停止）
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => { timedOut = true; ac.abort() }, API_TIMEOUT_MS)
  const clearTimer = () => { if (timer) { clearTimeout(timer); timer = undefined } }
  run.stop = () => ac.abort()
  let res: Response
  try {
    res = await (d.fetch ?? fetch)(r.url, { method: r.method, headers: reqHeaders, body: reqBody, redirect: 'manual', signal: ac.signal })
  } catch (e) {
    clearTimer()
    throw stoppedOr(e, run, timedOut)
  }
  clearTimer()
  const headers = [...res.headers.entries()] as [string, string][]
  const ct = res.headers.get('content-type') ?? ''
  const cl = Number(res.headers.get('content-length'))
  const contentLength = Number.isFinite(cl) ? cl : undefined
  const mode = apiMode(ct, { chunked: /chunked/i.test(res.headers.get('transfer-encoding') ?? ''), contentLength, forceStream: run.forceStream })
  const base = { status: res.status, statusText: res.statusText, headers, mode }
  if (mode === 'file') {
    const { file, freeChecked } = await saveLocal(res, { ct, contentLength, url: r.url, run, d })
    return {
      file,
      res: { ...base, ms: Math.round(performance.now() - t0), truncated: false, size: file.size,
        body: tr('（文件已保存：{name}，{size}）', { name: file.name, size: fmtBytes(file.size) }) + (freeChecked ? '' : tr('（未能确认剩余空间）')) },
    }
  }
  const kind = mode === 'sse' || mode === 'text' ? mode : undefined
  if (!kind) timer = setTimeout(() => { timedOut = true; ac.abort() }, API_TIMEOUT_MS)
  try {
    const b = await readBody(res, run, d, kind)
    return { res: { ...base, ms: Math.round(performance.now() - t0), body: b.text, truncated: b.truncated, size: contentLength !== undefined && contentLength > b.total ? contentLength : b.total } }
  } catch (e) {
    throw stoppedOr(e, run, timedOut)
  } finally { clearTimer() }
}

/**
 * 从主机发送：独立 exec channel 跑 curl -i -N，边收边解析（头到手才知道是哪种形态）。
 * 流式每块推给界面，二进制按字节写本机文件，其余整段交给 parseCurlOutput（与只用 execFull 时的口径一致）。
 * curl 的 stderr 与 stdout 合并到达：没收到响应头就结束说明命令自己报错了，那段文字就是错误信息。
 */
async function sendRemote(r: ResolvedRequest, terminalId: string, d: ApiDebugDeps, run: SendRun): Promise<{ res: Omit<ApiResponse, 'via'>; file?: ApiFileInfo }> {
  const t0 = performance.now()
  const dec = new StringDecoder('utf8')
  let head = Buffer.alloc(0)          // 响应头没切出来之前先按字节攒（正文可能是二进制）
  let scanFrom = 0                    // 已处理过的头块末端（1xx 之后还有真正的响应）
  let status = 0, statusText = '', headers: [string, string][] = []
  let mode: ApiMode | undefined, ct = '', contentLength: number | undefined
  let all: string | undefined         // 一次性：头 + 正文的整段文本
  let text = ''                       // 流式：保留前 API_BODY_MAX 供复制
  let kept = 0, truncated = false
  let file: { path: string; name: string; out: WriteStream; size: number } | undefined
  let freeChecked = true
  const queued: Buffer[] = []         // 还没建好写流就先到正文了（建目录 / 判空间是异步的）
  let timedOut = false, settled = false, close = () => {}
  let timer: ReturnType<typeof setTimeout> | undefined
  let settle: (e?: Error) => void
  const done = new Promise<void>((ok, bad) => {
    settle = (e) => {
      if (settled) return
      settled = true
      clearTimer()
      // 出错时顺手关掉通道：不然远端 curl 还在往这边灌数据（已经没人要了）
      if (e) { close(); bad(e) } else ok()
    }
  })
  const clearTimer = () => { if (timer) { clearTimeout(timer); timer = undefined } }

  /** 切出一个（>=200 的）响应头块；还不够返回 false */
  const takeHead = (): boolean => {
    for (;;) {
      const i = head.indexOf('\r\n\r\n', scanFrom)
      if (i < 0) return false
      const h = parseCurlHead(head.subarray(scanFrom, i).toString('utf8'))
      scanFrom = i + 4
      if (!h) { settle(new Error(tr('无法解析主机返回的响应头'))); return false }
      if (h.status >= 200 || h.status < 100) { status = h.status; statusText = h.statusText; headers = h.headers; return true }
    }
  }

  /** 头到手：定形态、开写流、清掉超时（流式 / 下载由用户点停止）。headText = 响应头原文（一次性形态要连头一起解析） */
  const startBody = (headText: string) => {
    ct = headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? ''
    const cl = Number(headers.find(([k]) => k.toLowerCase() === 'content-length')?.[1])
    contentLength = Number.isFinite(cl) ? cl : undefined
    mode = apiMode(ct, { contentLength, forceStream: run.forceStream })
    if (mode !== 'one') clearTimer()
    if (mode === 'one') { all = headText; return }
    if (mode !== 'file') return
    const name = apiFileName(r.url, ct)
    const path = join(d.dir, name)
    void (async () => {
      try {
        const free = contentLength !== undefined && contentLength > API_DOWNLOAD_FREE_MAX ? await freeOnDisk(d.dir) : undefined
        const verdict = apiSpaceVerdict(contentLength, free)
        freeChecked = verdict !== 'unknown'
        if (verdict === 'refuse') throw new Error(refuseText(d.dir, free ?? 0, contentLength ?? 0))
        await mkdir(d.dir, { recursive: true })
        file = { path, name, out: createWriteStream(path), size: 0 }
        for (const b of queued.splice(0)) { file.out.write(b); file.size += b.length }
        progressEvent(run, d, file.size, contentLength)
      } catch (e) { settle(e as Error) }
    })()
  }

  const feed = (b: Buffer) => {
    if (all !== undefined) {
      if (kept < API_BODY_MAX) { all += dec.write(b); kept += b.length } else truncated = true
      return
    }
    if (mode === 'file') {
      if (file) { file.out.write(b); file.size += b.length; progressEvent(run, d, file.size, contentLength) }
      else queued.push(b)
      return
    }
    const piece = dec.write(b)
    if (mode === 'sse' || mode === 'text') chunkEvent(run, d, mode, piece)
    if (text.length < API_BODY_MAX) {
      text += piece
      if (text.length > API_BODY_MAX) { text = text.slice(0, API_BODY_MAX); truncated = true }
    } else truncated = true
  }

  const onData = (chunk: Buffer) => {
    if (settled) return
    if (mode) return feed(chunk)
    head = Buffer.concat([head, chunk])
    // curl 的 stderr 可能先于 stdout 到达（传输中途断掉时它先报错、后把已收到的头刷出来）：
    // 跳过状态行之前的那段报错文字
    const at = head.indexOf('HTTP/')
    if (at > 0) { head = head.subarray(at); scanFrom = 0 }
    if (head.length > 256 * 1024) { settle(new Error(tr('响应头过大，已停止：{s}', { s: head.subarray(0, 500).toString('utf8') }))); return close() }
    if (!takeHead()) return
    const rest = head.subarray(scanFrom)
    const headText = head.subarray(0, scanFrom).toString('utf8')
    head = Buffer.alloc(0)
    startBody(headText)
    if (rest.length) feed(rest)
  }

  /** 收尾：写流落盘 → 拼响应；被停止时删掉半截文件 */
  const build = async (): Promise<{ res: Omit<ApiResponse, 'via'>; file?: ApiFileInfo }> => {
    const ms = Math.round(performance.now() - t0)
    if (file) {
      await new Promise<void>((ok, bad) => file!.out.end((e?: Error | null) => (e ? bad(e) : ok())))
      if (run.stopped) { await unlink(file.path).catch(() => {}); throw new Error(tr('已停止')) }
      if (contentLength !== undefined && file.size < contentLength) {
        await unlink(file.path).catch(() => {})
        throw new Error(tr('请求未完成（已收到 HTTP {status}，响应不完整）', { status }).slice(0, 1500))
      }
      progressEvent(run, d, file.size, file.size)
      return {
        file: { path: file.path, name: file.name, size: file.size, contentType: ct },
        res: { status, statusText, headers, mode, ms, truncated: false, size: file.size,
          body: tr('（文件已保存：{name}，{size}）', { name: file.name, size: fmtBytes(file.size) }) + (freeChecked ? '' : tr('（未能确认剩余空间）')) },
      }
    }
    if (run.stopped) throw new Error(tr('已停止'))
    if (mode === 'sse' || mode === 'text') {
      return { res: { status, statusText, headers, mode, ms, body: text, truncated, size: contentLength ?? Buffer.byteLength(text) } }
    }
    // 一次性：整段交给 parseCurlOutput（「没装 curl」「连不上」这类错误也在这里变成人话）
    const p = parseCurlOutput(all ?? head.toString('utf8'))
    if ('error' in p) throw new Error(p.error)
    // curl 不解压，所以比 content-length 就能发现「响应没收完」（curl 的报错会混在正文末尾，一起带出去）
    if (!truncated && contentLength !== undefined && Buffer.byteLength(p.body) < contentLength) {
      const why = p.body.slice(-300).trim()
      throw new Error(tr('请求未完成{got}：{why}', { got: tr('（已收到 HTTP {status}，响应不完整）', { status: p.status }), why }).slice(0, 1500))
    }
    return { res: { status: p.status, statusText: p.statusText, headers: p.headers, body: p.body, mode: 'one', ms, truncated, size: contentLength ?? Buffer.byteLength(p.body) } }
  }

  timer = setTimeout(() => { timedOut = true; close() }, API_TIMEOUT_MS)
  close = d.execStream(terminalId, remoteCurlCommand(API_TIMEOUT_MS / 1000, { stream: true }), {
    data: onData,
    end: (e) => settle(e ? new Error(e) : undefined),
  }, curlConfig(r))
  run.stop = () => { if (!settled) close() }
  await done
  if (timedOut) throw new Error(tr('请求超时（{n} 秒）', { n: API_TIMEOUT_MS / 1000 }))
  return await build()
}

export function registerApiDebug(d: ApiDebugDeps): void {
  let store = loadApiStore(d.file)
  const live = new Map<string, SendRun>()   // reqId → 正在跑的请求（供「停止」按 reqId 掐断）
  const errMsg = (e: unknown) => {
    const m = e instanceof Error ? (e.name === 'TimeoutError' ? tr('请求超时（{n} 秒）', { n: API_TIMEOUT_MS / 1000 }) : (e.cause instanceof Error ? tr('{a}：{b}', { a: e.message, b: e.cause.message }) : e.message)) : String(e)
    return d.mask(m)
  }

  d.handle('api:load', () => store)
  // 集合 / 环境：整份覆盖（历史只由发送追加，不让渲染层改）
  d.handle('api:save', (_e, v) => {
    const s = sanitizeApiStore(v)
    store = { ...s, history: store.history }
    saveApiStore(d.file, store)
    return store
  })
  d.handle('api:clearHistory', () => { store = { ...store, history: [] }; saveApiStore(d.file, store) })
  // 停止：SSE / 流式文本掐掉连接；文件下载关掉通道并删掉半截文件（见 build）
  d.handle('api:cancelStream', (_e, reqId) => {
    const run = typeof reqId === 'string' ? live.get(reqId) : undefined
    if (!run) return
    run.stopped = true
    run.stop?.()
  })
  // 删除已下载的文件：只允许删下载目录里的（别把任意路径交给渲染层）
  d.handle('api:deleteFile', async (_e, path) => {
    const p = typeof path === 'string' ? resolve(path) : ''
    if (!p || dirname(p) !== resolve(d.dir)) throw new Error(tr('只能删除下载目录里的文件'))
    await unlink(p)
    // 历史里那条的下载信息一起清掉，界面的「最近下载」不留死链接
    store = { ...store, history: store.history.map((h) => (h.file?.path === p ? { ...h, file: undefined } : h)) }
    saveApiStore(d.file, store)
  })

  d.handle('api:send', async (_e, input) => {
    const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
    const req = sanitizeApiRequest(o.request)
    if (!req) throw new Error(tr('非法的请求'))
    const vars = sanitizeApiStore({ envs: [{ id: 'x', vars: o.vars }] }).envs[0]?.vars ?? ([] as ApiKV[])
    const via = typeof o.via === 'string' ? o.via : 'local'
    const t = via === 'local' ? undefined : d.terminal(via)
    if (via !== 'local' && (!t || t.type !== 'ssh')) throw new Error(tr('发送位置的 SSH 终端已关闭，请重新选择'))
    if (t && t.os === 'windows') throw new Error(tr('Windows 主机不支持（需要 sh 和 curl）'))
    const { resolved, missing } = resolveApiRequest(req, vars)
    if (missing.length) throw new Error(tr('未定义的变量：{names}（在「环境」里添加，或检查拼写）', { names: missing.join(tr('、')) }))
    const hk = t ? d.hostKey(t.id) : 'local'
    // 终端映射缺失时不能回退成本机：否则 scope=local 的密钥会被放行到这台 SSH 主机
    if (t && !hk) throw new Error(tr('找不到这个终端对应的主机，已拒绝发送'))
    const hostKey = hk ?? 'local'
    // 密钥展开（范围不对 / 没值直接报错，不发）。表单先展开再编码，否则占位符会变成 %7B%7Bsecret...
    const form = resolved.form?.map(([k, v]) => [d.expandSecrets(hostKey, k), d.expandSecrets(hostKey, v)] as [string, string])
    const multipart = resolved.multipart?.map(([k, v]) => [d.expandSecrets(hostKey, k), d.expandSecrets(hostKey, v)] as [string, string])
    const wire: ResolvedRequest = {
      method: resolved.method, url: d.expandSecrets(hostKey, resolved.url),
      headers: resolved.headers.map(([k, v]) => [d.expandSecrets(hostKey, k), d.expandSecrets(hostKey, v)]),
      ...(form ? { body: encodeApiForm(form) } : multipart ? { multipart } : resolved.body !== undefined ? { body: d.expandSecrets(hostKey, resolved.body) } : {}),
    }
    const bad = checkApiUrl(wire.url)
    if (bad) throw new Error(d.mask(bad))
    const viaLabel = t ? t.title : tr('本机')
    // 历史里存模板 URL（可能含变量占位符），不把环境变量里的 token / 密码写进 api-debug.json
    const hist: ApiHistoryItem = { at: new Date().toISOString(), method: req.method, url: req.url, via: viaLabel, request: req }
    const record = (h: ApiHistoryItem) => {
      store = { ...store, history: [h, ...store.history].slice(0, API_HISTORY_MAX) }
      try { saveApiStore(d.file, store) } catch { /* 写盘失败不影响这次结果 */ }
    }
    const reqId = typeof o.reqId === 'string' && o.reqId ? o.reqId.slice(0, 64) : undefined
    const run: SendRun = { reqId, forceStream: o.forceStream === true, stopped: false, lastAt: 0 }
    if (reqId) live.set(reqId, run)
    let out: { res: Omit<ApiResponse, 'via'>; file?: ApiFileInfo }
    try {
      out = t ? await sendRemote(wire, t.id, d, run) : await sendLocal(wire, d, run)
    } catch (e) {
      // 用户自己停止的不进历史（不是失败）
      if (!run.stopped) record({ ...hist, error: errMsg(e) })
      throw new Error(errMsg(e), { cause: e })
    } finally {
      if (reqId) live.delete(reqId)
    }
    record({ ...hist, status: out.res.status, ms: out.res.ms, ...(out.file ? { file: out.file } : {}) })
    // 响应里回显的密钥明文换回占位符（界面上只看到占位符）
    const response: ApiResponse = { ...out.res, headers: out.res.headers.map(([k, v]) => [k, d.mask(v)]), body: d.mask(out.res.body), via: viaLabel }
    return { response, ...(out.file ? { file: out.file } : {}), history: store.history }
  })
}
