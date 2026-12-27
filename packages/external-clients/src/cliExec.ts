// 外部 CLI 进程调用：PATH 解析、短命令执行（探测 / 模型 / 直接切换）、子进程树清理
import { spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { delimiter, extname, isAbsolute, join } from 'node:path'
// @ts-expect-error cross-spawn 没有自带类型声明，桌面端直接编译本包源码时也不依赖 d.ts
import crossSpawnRaw from 'cross-spawn'

const crossSpawn = crossSpawnRaw as (command: string, args?: readonly string[], options?: SpawnOptions) => ChildProcess


export interface ExecResult {
  code: number | null
  stdout: string
  stderr: string
  error?: string
}

function isFileAccessible(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false
    accessSync(p, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

function winExts(env: NodeJS.ProcessEnv): string[] {
  const raw = env.PATHEXT || '.COM;.EXE;.BAT;.CMD'
  return raw.split(';').map((s) => s.trim().toLowerCase()).filter(Boolean)
}

/** 把配置 / 默认命令解析成实际可执行文件路径（找不到返回 undefined，由调用方报未检测到） */
export function resolveExecutable(command: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const cmd = command.trim()
  if (!cmd) return undefined
  const hasSep = cmd.includes('/') || cmd.includes('\\') || isAbsolute(cmd)
  const candidatesFor = (base: string): string[] => {
    if (process.platform !== 'win32') return [base]
    const ext = extname(base).toLowerCase()
    if (ext) return [base]
    return [base, ...winExts(env).map((e) => `${base}${e}`)]
  }
  if (hasSep) {
    for (const c of candidatesFor(cmd)) if (isFileAccessible(c)) return c
    return undefined
  }
  const dirs = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)
  for (const dir of dirs) {
    for (const c of candidatesFor(join(dir, cmd))) {
      if (isFileAccessible(c)) return c
    }
  }
  return undefined
}

/** 终止子进程及其子进程树 */
export function killChildTree(child: ChildProcess): void {
  const pid = child.pid
  if (!pid) {
    try { child.kill() } catch { /* ignore */ }
    return
  }
  if (process.platform === 'win32') {
    const taskkill = `${process.env.SystemRoot || process.env.windir || 'C:\\Windows'}\\System32\\taskkill.exe`
    try {
      const r = existsSync(taskkill)
        ? spawnSync(taskkill, ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 })
        : spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 })
      if (r.error || (r.status !== 0 && r.status !== 128)) {
        try { child.kill() } catch { /* ignore */ }
      }
    } catch {
      try { child.kill() } catch { /* ignore */ }
    }
    return
  }
  try { process.kill(-pid, 'SIGTERM') } catch { try { child.kill('SIGTERM') } catch { /* ignore */ } }
  const timer = setTimeout(() => {
    try { process.kill(-pid, 'SIGKILL') } catch { try { child.kill('SIGKILL') } catch { /* ignore */ } }
  }, 2000)
  timer.unref?.()
}

export interface SpawnCliOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  detachedGroup?: boolean
}

export function spawnCli(command: string, args: string[], opts: SpawnCliOptions = {}): ChildProcess {
  return crossSpawn(command, args, {
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
    windowsHide: true,
    detached: opts.detachedGroup === true && process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
  })
}

export function runCli(
  command: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<ExecResult> {
  const timeoutMs = opts.timeoutMs ?? 10_000
  const maxBytes = 2 * 1024 * 1024
  return new Promise((resolve) => {
    let done = false
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let killFallback: ReturnType<typeof setTimeout> | undefined
    let child: ChildProcess
    try {
      child = crossSpawn(command, args, {
        cwd: opts.cwd,
        env: { ...process.env, ...opts.env },
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (e) {
      resolve({ code: null, stdout: '', stderr: '', error: String((e as Error)?.message ?? e) })
      return
    }
    function finish(r: ExecResult): void {
      if (done) return
      done = true
      clearTimeout(timer)
      if (killFallback) clearTimeout(killFallback)
      resolve(r)
    }
    const timer = setTimeout(() => {
      if (done) return
      timedOut = true
      killChildTree(child)
      killFallback = setTimeout(() => {
        finish({ code: null, stdout, stderr, error: 'CLI 命令超时' })
      }, 1500)
      killFallback.unref?.()
    }, timeoutMs)
    timer.unref?.()
    child.stdout?.on('data', (d: Buffer | string) => {
      if (stdout.length < maxBytes) stdout += d.toString()
    })
    child.stderr?.on('data', (d: Buffer | string) => {
      if (stderr.length < maxBytes) stderr += d.toString()
    })
    child.on('error', (e: Error) => {
      finish({ code: null, stdout, stderr, error: String(e.message ?? e) })
    })
    child.on('close', (code) => {
      finish({
        code,
        stdout,
        stderr,
        ...(timedOut ? { error: 'CLI 命令超时' } : {}),
      })
    })
  })
}
