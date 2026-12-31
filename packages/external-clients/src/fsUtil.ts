// 文件 / JSONL 小工具：有界读取、递归找 JSONL、原子写缓存
import { createReadStream } from 'node:fs'
import { readdir, rename, stat, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { Readable } from 'node:stream'
import { createZstdDecompress } from 'node:zlib'

export async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory()
  } catch {
    return false
  }
}

/** 去掉 rollout / JSONL 文件的 .jsonl 或 .jsonl.zst 后缀 */
export function stripJsonlExt(name: string): string {
  return name.replace(/\.jsonl(?:\.zst)?$/i, '')
}

function isZstdJsonl(filePath: string): boolean {
  return /\.jsonl\.zst$/i.test(filePath)
}

function openJsonlStream(filePath: string): Readable {
  const raw = createReadStream(filePath)
  if (!isZstdJsonl(filePath)) return raw
  const decoder = createZstdDecompress()
  raw.on('error', (err) => decoder.destroy(err))
  decoder.on('close', () => { raw.destroy() })
  raw.pipe(decoder)
  return decoder
}

/** 只读文件开头最多 maxBytes（解压后字节数）/ maxLines 行（元数据扫描用） */
export async function readHeadLines(
  filePath: string,
  maxBytes = 64 * 1024,
  maxLines = 100,
): Promise<{ lines: string[]; truncated: boolean }> {
  const chunks: Buffer[] = []
  let total = 0
  let truncated = false
  const stream = openJsonlStream(filePath)
  try {
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
      if (total >= maxBytes) {
        truncated = true
        break
      }
      const remain = maxBytes - total
      if (buf.length > remain) {
        chunks.push(buf.subarray(0, remain))
        total = maxBytes
        truncated = true
        break
      }
      chunks.push(buf)
      total += buf.length
      if (total >= maxBytes) {
        truncated = true
        break
      }
    }
  } finally {
    stream.destroy()
  }
  const text = Buffer.concat(chunks).toString('utf8')
  const all = text.split(/\r?\n/)
  // 最后一段可能是被截断的半行，丢掉（除非文件本来就读完了）
  if (truncated && all.length) all.pop()
  const lines = all.slice(0, maxLines)
  return { lines, truncated: truncated || all.length > maxLines }
}

/** 流式逐行读 JSONL（支持 .jsonl.zst；endByteOffset 按解压后的字节数计算），坏行不中断 */
export async function* readJsonlLines(
  filePath: string,
  opts?: { endByteOffset?: number },
): AsyncGenerator<{ line: string; lineNo: number; parsed?: unknown; bad?: boolean }> {
  const end = opts?.endByteOffset
  if (end !== undefined && end <= 0) return
  const stream = openJsonlStream(filePath)
  const decoder = new StringDecoder('utf8')
  let lineNo = 0
  let pending = ''
  let bytes = 0
  let hitLimit = false
  try {
    for await (const chunk of stream) {
      let buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
      if (end !== undefined) {
        const remain = end - bytes
        if (remain <= 0) {
          hitLimit = true
          break
        }
        if (buf.length > remain) {
          buf = buf.subarray(0, remain)
          hitLimit = true
        }
      }
      bytes += buf.length
      pending += decoder.write(buf)
      let idx: number
      while ((idx = pending.indexOf('\n')) >= 0) {
        const raw = pending.slice(0, idx)
        pending = pending.slice(idx + 1)
        lineNo++
        const line = raw.replace(/\r$/, '').trim()
        if (!line) continue
        try {
          yield { line, lineNo, parsed: JSON.parse(line) }
        } catch {
          yield { line, lineNo, bad: true }
        }
      }
      if (hitLimit) break
    }
    if (!hitLimit) {
      pending += decoder.end()
      const line = pending.replace(/\r$/, '').trim()
      if (line) {
        lineNo++
        try {
          yield { line, lineNo, parsed: JSON.parse(line) }
        } catch {
          yield { line, lineNo, bad: true }
        }
      }
    }
  } finally {
    stream.destroy()
  }
}

/** 递归收集指定根目录下的 *.jsonl / *.jsonl.zst 文件（跳过符号链接，限制深度；同名时优先明文） */
export async function findJsonlFiles(
  roots: string[],
  opts?: { maxDepth?: number; maxFiles?: number; excludeDir?: (name: string, fullPath: string) => boolean },
): Promise<string[]> {
  const maxDepth = opts?.maxDepth ?? 6
  const maxFiles = opts?.maxFiles ?? 5000
  const out: string[] = []
  const seen = new Set<string>()
  async function walk(dir: string, depth: number): Promise<void> {
    if (out.length >= maxFiles || depth > maxDepth) return
    let entries: import('node:fs').Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (out.length >= maxFiles) return
      const full = join(dir, e.name)
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) {
        if (opts?.excludeDir?.(e.name, full)) continue
        await walk(full, depth + 1)
      }
      else if (e.isFile() && /\.jsonl(?:\.zst)?$/i.test(e.name) && !seen.has(full)) {
        seen.add(full)
        out.push(full)
      }
    }
  }
  for (const r of roots) {
    if (await isDirectory(r)) await walk(r, 0)
  }
  // Codex 压缩 rollout 后可能短暂同时存在明文与 .zst，官方读取优先明文
  const plain = new Set(
    out.filter((p) => /\.jsonl$/i.test(p)).map((p) => p.toLowerCase()),
  )
  return out.filter((p) =>
    !/\.jsonl\.zst$/i.test(p) || !plain.has(p.replace(/\.zst$/i, '').toLowerCase()),
  )
}

export async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, JSON.stringify(data), 'utf8')
  await rename(tmp, filePath)
}

export async function readJsonFile<T>(filePath: string): Promise<T | undefined> {
  try {
    const { readFile } = await import('node:fs/promises')
    return JSON.parse(await readFile(filePath, 'utf8')) as T
  } catch {
    return undefined
  }
}
