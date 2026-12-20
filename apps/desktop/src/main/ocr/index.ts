// 文字识别（OCR）：按操作系统调用系统自带能力，不打包语言包/模型，不联网。
// - Windows：Windows.Media.Ocr（WinRT，经常驻 PowerShell 辅助进程调用；使用系统已安装的 OCR 语言，中文系统自带 zh-Hans）
//   常驻进程提前加载 WinRT + 引擎（Windows 上 PowerShell 冷启动就要数秒），空闲 2 分钟自动退出；不可用时不影响应用。
// - macOS：Vision 框架（osascript JXA 的 ObjC 桥；系统内置中英文识别）
// - Linux：系统已安装的 tesseract（没装则返回 NO_OCR_ENGINE，不自动下载）
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface OcrResult {
  ok: boolean
  text: string
  error?: 'NO_OCR_ENGINE' | 'NO_OCR_LANG' | 'UNSUPPORTED' | 'OCR_FAILED'
  detail?: string
  provider?: string
}

const CJK = '\\u3000-\\u303f\\u4e00-\\u9fff\\uff00-\\uffef'
const CJK_GAP = new RegExp(`([${CJK}])[ \\t]+(?=[${CJK}])`, 'g')

/** 去掉 Windows OCR 在中文/全角字符之间插入的空格，整理多余空行 */
export const normalizeOcrText = (text: string): string => text
  .replace(/\r\n?/g, '\n')
  .replace(CJK_GAP, '$1')
  .replace(/[ \t]+\n/g, '\n')
  .replace(/\n{3,}/g, '\n\n')
  .trim()

// 常驻脚本：初始化一次，打印 ready 行后循环读 stdin（base64 的图片路径），每行输出一个 JSON 结果。
// 脚本里避免使用反引号（TS 模板串 + PowerShell 转义）。
const WIN_OCR_DAEMON_PS = `
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime] | Out-Null
  [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime] | Out-Null
  [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime] | Out-Null
  [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
  $asyncName = 'IAsyncOperation' + [char]96 + '1'
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq $asyncName
  })[0]
  if (-not $asTaskGeneric) { throw 'AsTask generic method not found' }
  function Await($op, $type) {
    $task = $asTaskGeneric.MakeGenericMethod($type).Invoke($null, @($op))
    $task.Wait(-1) | Out-Null
    $task.Result
  }
  $langs = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
  if (-not $langs -or $langs.Count -eq 0) {
    Write-Output '{"ready":false,"error":"NO_OCR_LANG"}'
    [Console]::Out.Flush()
    exit 0
  }
  $lang = $langs | Where-Object { $_.LanguageTag -like 'zh-Hans*' } | Select-Object -First 1
  if (-not $lang) { $lang = $langs | Where-Object { $_.LanguageTag -like 'zh-*' } | Select-Object -First 1 }
  if (-not $lang) { $lang = $langs | Where-Object { $_.LanguageTag -like 'en*' } | Select-Object -First 1 }
  if (-not $lang) { $lang = $langs | Select-Object -First 1 }
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
  if (-not $engine) {
    Write-Output '{"ready":false,"error":"NO_OCR_LANG"}'
    [Console]::Out.Flush()
    exit 0
  }
  $engines = @{}
  $langTags = @()
  foreach ($l in $langs) { $langTags += $l.LanguageTag }
  $readyPayload = @{ ready = $true; provider = ('windows-ocr:' + $lang.LanguageTag); langs = $langTags }
  Write-Output ($readyPayload | ConvertTo-Json -Compress)
  [Console]::Out.Flush()
  $nl = [string][char]10
  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $line = $line.Trim()
    if ($line.Length -eq 0) { continue }
    try {
      $req = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line)) | ConvertFrom-Json
      $path = $req.path
      $reqLang = $req.lang
      $useEngine = $engine
      $provTag = $lang.LanguageTag
      if ($reqLang) {
        if ($engines.ContainsKey($reqLang)) {
          $useEngine = $engines[$reqLang]
          $provTag = $reqLang
        } else {
          $want = $reqLang.ToLower()
          $found = $langs | Where-Object { $_.LanguageTag.ToLower() -eq $want -or $_.LanguageTag.ToLower().StartsWith($want) } | Select-Object -First 1
          if ($found) {
            $useEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($found)
            $engines[$reqLang] = $useEngine
            $provTag = $found.LanguageTag
          } else { $useEngine = $null }
        }
      }
      if (-not $useEngine) {
        $payload = @{ ok = $false; error = 'NO_OCR_LANG' }
        Write-Output ($payload | ConvertTo-Json -Compress)
        [Console]::Out.Flush()
        continue
      }
      $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
      $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
      $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      $result = Await ($useEngine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
      $lines = @()
      foreach ($ocrLine in $result.Lines) {
        $words = @()
        foreach ($w in $ocrLine.Words) { $words += $w.Text }
        $lines += ($words -join ' ')
      }
      $payload = @{ ok = $true; text = ($lines -join $nl); provider = ('windows-ocr:' + $provTag) }
      Write-Output ($payload | ConvertTo-Json -Compress)
      try { $stream.Dispose() } catch {}
    } catch {
      $e = $_.Exception
      $msg = $e.Message
      while ($e.InnerException) { $e = $e.InnerException; $msg = $msg + ' | ' + $e.Message }
      $payload = @{ ok = $false; error = 'OCR_FAILED'; detail = $msg }
      Write-Output ($payload | ConvertTo-Json -Compress)
    }
    [Console]::Out.Flush()
  }
} catch {
  $e = $_.Exception
  $msg = $e.Message
  while ($e.InnerException) { $e = $e.InnerException; $msg = $msg + ' | ' + $e.Message }
  $payload = @{ ready = $false; error = 'OCR_FAILED'; detail = $msg }
  Write-Output ($payload | ConvertTo-Json -Compress)
  [Console]::Out.Flush()
  exit 0
}
`

interface Pending { resolve: (r: OcrResult) => void; timer: NodeJS.Timeout; provider: string }
interface WinWorker {
  proc: ChildProcessWithoutNullStreams
  ready: Promise<void>
  state: 'starting' | 'ready' | 'failed'
  provider: string
  langs: string[]
  initError: OcrResult | null
  pending: Pending[]
  buf: string
  idleTimer: NodeJS.Timeout | null
}

let worker: WinWorker | null = null
let winNoLang = false
const REQUEST_TIMEOUT = 25000
const IDLE_TIMEOUT = 120000

const parseResultLine = (line: string, provider: string): OcrResult => {
  try {
    const j = JSON.parse(line) as { ok?: boolean; text?: string; error?: string; detail?: string; provider?: string }
    if (j.ok) return { ok: true, text: normalizeOcrText(j.text ?? ''), provider: j.provider ?? provider }
    const err = j.error === 'NO_OCR_LANG' ? 'NO_OCR_LANG' : 'OCR_FAILED'
    return { ok: false, text: '', error: err, detail: j.detail }
  } catch {
    return { ok: false, text: '', error: 'OCR_FAILED', detail: line.slice(0, 300) }
  }
}

export const parseWinOcrOutput = (stdout: string): OcrResult => {
  const lines = String(stdout).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  return parseResultLine(lines[lines.length - 1] ?? '', 'windows-ocr')
}

const killWorker = (w: WinWorker | null) => {
  if (!w) return
  if (w.idleTimer) { clearTimeout(w.idleTimer); w.idleTimer = null }
  try { if (!w.proc.killed) w.proc.kill() } catch { /* ignore */ }
}

const failAll = (w: WinWorker, r: OcrResult) => {
  if (w.idleTimer) { clearTimeout(w.idleTimer); w.idleTimer = null }
  for (const p of w.pending) { clearTimeout(p.timer); p.resolve(r) }
  w.pending = []
}

const scheduleIdle = (w: WinWorker) => {
  if (w.idleTimer) clearTimeout(w.idleTimer)
  w.idleTimer = setTimeout(() => {
    if (w.pending.length) { scheduleIdle(w); return }
    if (worker === w) worker = null
    killWorker(w)
  }, IDLE_TIMEOUT)
}

const startWinWorker = (): WinWorker => {
  const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_OCR_DAEMON_PS], {
    windowsHide: true,
  })
  let readyResolve: () => void = () => {}
  const ready = new Promise<void>((res) => { readyResolve = res })
  const w: WinWorker = { proc, ready, state: 'starting', provider: 'windows-ocr', langs: [], initError: null, pending: [], buf: '', idleTimer: null }
  const onLine = (line: string) => {
    const s = line.trim()
    if (!s) return
    if (w.state === 'starting') {
      try {
        const j = JSON.parse(s) as { ready?: boolean; provider?: string; langs?: string[] | string; error?: string; detail?: string }
        if (j.ready === true) {
          w.provider = j.provider ?? 'windows-ocr'
          w.langs = Array.isArray(j.langs) ? j.langs : j.langs ? [j.langs] : []
          w.state = 'ready'
          readyResolve()
          scheduleIdle(w)
          return
        }
        w.state = 'failed'
        w.initError = { ok: false, text: '', error: j.error === 'NO_OCR_LANG' ? 'NO_OCR_LANG' : 'OCR_FAILED', detail: j.detail }
        if (w.initError.error === 'NO_OCR_LANG') winNoLang = true
        readyResolve()
      } catch { /* 非 JSON 行（启动横幅等）忽略，继续等 ready */ }
      return
    }
    if (w.state !== 'ready') return
    const p = w.pending.shift()
    if (!p) return
    clearTimeout(p.timer)
    p.resolve(parseResultLine(s, w.provider || p.provider))
    scheduleIdle(w)
  }
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk: string) => {
    w.buf += chunk
    let idx: number
    while ((idx = w.buf.indexOf('\n')) >= 0) {
      const line = w.buf.slice(0, idx).replace(/\r$/, '')
      w.buf = w.buf.slice(idx + 1)
      onLine(line)
    }
  })
  const onDead = () => {
    if (w.state === 'starting') {
      w.state = 'failed'
      w.initError = w.initError ?? { ok: false, text: '', error: 'OCR_FAILED', detail: 'powershell helper exited' }
      readyResolve()
    }
    failAll(w, { ok: false, text: '', error: 'OCR_FAILED', detail: 'powershell helper exited' })
    if (worker === w) worker = null
    if (w.idleTimer) { clearTimeout(w.idleTimer); w.idleTimer = null }
  }
  proc.on('error', onDead)
  proc.on('exit', onDead)
  proc.stderr.on('data', () => { /* 忽略 PowerShell 警告/CLIXML，结果以 stdout JSON 为准 */ })
  return w
}

const ensureWinWorker = (): WinWorker => {
  if (worker && worker.state !== 'failed') return worker
  worker = startWinWorker()
  return worker
}

/** 预热 Windows OCR 辅助进程（应用启动/进入截图时不阻塞调用方） */
export function warmOcr(): void {
  if (process.platform !== 'win32' || winNoLang) return
  if (worker) return
  try { ensureWinWorker() } catch { /* 预热失败不影响调用时再重试 */ }
}

/** 退出应用时清理常驻辅助进程 */
export function disposeOcr(): void {
  const w = worker
  worker = null
  killWorker(w)
}

async function winOcr(imagePath: string, lang?: string): Promise<OcrResult> {
  if (winNoLang && !lang) return { ok: false, text: '', error: 'NO_OCR_LANG' }
  const w = ensureWinWorker()
  await w.ready
  if (w.state === 'failed') {
    const err = w.initError ?? { ok: false, text: '', error: 'OCR_FAILED' as const }
    killWorker(w)
    if (worker === w) worker = null
    return { ...err, text: '' }
  }
  if (w.state !== 'ready') return { ok: false, text: '', error: 'OCR_FAILED', detail: 'ocr helper not ready' }
  // WinRT 的 GetFileFromPathAsync 只接受 Windows 反斜杠路径
  const winPath = imagePath.replace(/\//g, '\\')
  return await new Promise<OcrResult>((resolve) => {
    const pending: Pending = {
      resolve,
      provider: w!.provider,
      timer: setTimeout(() => {
        const idx = w!.pending.indexOf(pending)
        if (idx >= 0) w!.pending.splice(idx, 1)
        resolve({ ok: false, text: '', error: 'OCR_FAILED', detail: 'ocr timeout' })
        const dead = w
        if (worker === dead) worker = null
        failAll(dead!, { ok: false, text: '', error: 'OCR_FAILED', detail: 'ocr timeout' })
        killWorker(dead)
      }, REQUEST_TIMEOUT),
    }
    w!.pending.push(pending)
    try {
      const req = Buffer.from(JSON.stringify({ path: winPath, lang: lang ?? '' }), 'utf8').toString('base64')
      w!.proc.stdin.write(`${req}\n`)
    } catch (e) {
      clearTimeout(pending.timer)
      const idx = w!.pending.indexOf(pending)
      if (idx >= 0) w!.pending.splice(idx, 1)
      resolve({ ok: false, text: '', error: 'OCR_FAILED', detail: String(e) })
    }
    // ready 后已经排过空闲计时器，这里重置一下
    if (w!.idleTimer) clearTimeout(w!.idleTimer)
    w!.idleTimer = null
  })
}

const macScript = (imagePath: string, lang?: string) => `
ObjC.import('Foundation');
ObjC.import('Vision');
function run() {
  try {
    if (!$.VNRecognizeTextRequest || !$.VNImageRequestHandler) {
      return JSON.stringify({ ok: false, error: 'UNSUPPORTED' });
    }
    const path = ${JSON.stringify(imagePath)};
    const langs = ${JSON.stringify(lang ? [lang, 'en-US'].filter((v, i, a) => a.indexOf(v) === i) : ['zh-Hans', 'zh-Hant', 'en-US'])};
    const url = $.NSURL.fileURLWithPath(path);
    const req = $.VNRecognizeTextRequest.alloc.init;
    req.recognitionLevel = 0;
    req.usesLanguageCorrection = true;
    try { req.recognitionLanguages = langs; } catch (e) {}
    const handler = $.VNImageRequestHandler.alloc.initWithURLOptions(url, $());
    handler.performRequestsError($.NSArray.arrayWithObject(req), null);
    const results = req.results;
    const out = [];
    if (results) {
      for (let i = 0; i < results.count; i++) {
        const obs = results.objectAtIndex(i);
        const cands = obs.topCandidates(1);
        if (cands && cands.count > 0) out.push(ObjC.unwrap(cands.objectAtIndex(0).string));
      }
    }
    return JSON.stringify({ ok: true, text: out.join('\\n'), provider: 'macos-vision' });
  } catch (e) {
    return JSON.stringify({ ok: false, error: 'OCR_FAILED', detail: String(e) });
  }
}
`

const parseJsonResult = (stdout: string, provider: string): OcrResult => {
  const raw = String(stdout).trim()
  const line = raw.split(/\r?\n/).filter(Boolean).pop() ?? ''
  try {
    const j = JSON.parse(line) as { ok?: boolean; text?: string; error?: string; detail?: string; provider?: string }
    if (j.ok) return { ok: true, text: normalizeOcrText(j.text ?? ''), provider: j.provider ?? provider }
    const code = j.error === 'UNSUPPORTED' || j.error === 'NO_OCR_LANG' ? j.error : 'OCR_FAILED'
    return { ok: false, text: '', error: code, detail: j.detail }
  } catch {
    return { ok: false, text: '', error: 'OCR_FAILED', detail: line.slice(0, 300) }
  }
}

async function macOcr(imagePath: string, lang?: string): Promise<OcrResult> {
  try {
    const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', macScript(imagePath, lang)], {
      timeout: 25000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8',
    })
    return parseJsonResult(String(stdout), 'macos-vision')
  } catch (e) {
    return { ok: false, text: '', error: 'OCR_FAILED', detail: String(e) }
  }
}

export const tesseractLangs = (listOutput: string): string[] =>
  listOutput.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !/^List of available/i.test(s) && !s.includes(':') && /^[a-z0-9_]+$/i.test(s))

/** 从 tesseract --list-langs 的输出里挑可用语言（chi_sim + eng 优先） */
export const pickTesseractLang = (listOutput: string): string | null => {
  const langs = tesseractLangs(listOutput)
  const set = new Set(langs)
  const picked = ['chi_sim', 'eng'].filter((l) => set.has(l))
  if (picked.length) return picked.join('+')
  return langs.find((l) => l !== 'osd') ?? langs[0] ?? null
}

async function linuxOcr(imagePath: string, lang?: string): Promise<OcrResult> {
  try {
    let listOut = ''
    try {
      const r = await execFileAsync('tesseract', ['--list-langs'], { timeout: 5000, encoding: 'utf8' })
      listOut = String(r.stdout) + String(r.stderr ?? '')
    } catch (e) {
      const err = e as NodeJS.ErrnoException
      if (err.code === 'ENOENT') return { ok: false, text: '', error: 'NO_OCR_ENGINE' }
      return { ok: false, text: '', error: 'OCR_FAILED', detail: String(e) }
    }
    const picked = lang ? (tesseractLangs(listOut).includes(lang) ? lang : null) : pickTesseractLang(listOut)
    if (!picked) return { ok: false, text: '', error: 'NO_OCR_LANG' }
    const { stdout } = await execFileAsync('tesseract', [imagePath, 'stdout', '-l', picked, '--psm', '6'], {
      timeout: 25000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8',
    })
    return { ok: true, text: normalizeOcrText(String(stdout).replace(/\f/g, '')), provider: `tesseract:${picked}` }
  } catch (e) {
    return { ok: false, text: '', error: 'OCR_FAILED', detail: String(e) }
  }
}

/** 当前系统可用的 OCR 语言（供覆盖层选择；取不到返回空数组） */
export async function listOcrLanguages(): Promise<string[]> {
  try {
    if (process.platform === 'win32') {
      if (winNoLang) return []
      const w = ensureWinWorker()
      await w.ready
      return w.state === 'ready' ? w.langs : []
    }
    if (process.platform === 'darwin') return ['zh-Hans', 'zh-Hant', 'en-US']
    if (process.platform === 'linux') {
      try {
        const r = await execFileAsync('tesseract', ['--list-langs'], { timeout: 5000, encoding: 'utf8' })
        return tesseractLangs(String(r.stdout) + String(r.stderr ?? '')).filter((l) => l !== 'osd')
      } catch { return [] }
    }
    return []
  } catch { return [] }
}

export async function recognizeImage(imagePath: string, lang?: string): Promise<OcrResult> {
  try {
    if (process.platform === 'win32') return await winOcr(imagePath, lang)
    if (process.platform === 'darwin') return await macOcr(imagePath, lang)
    if (process.platform === 'linux') return await linuxOcr(imagePath, lang)
    return { ok: false, text: '', error: 'UNSUPPORTED' }
  } catch (e) {
    return { ok: false, text: '', error: 'OCR_FAILED', detail: String(e) }
  }
}
