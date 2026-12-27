// 文件 / JSONL 小工具：有界读取、递归找 JSONL、原子写缓存
import { createReadStream } from 'node:fs'
import { open, readdir, rename, stat, writeFile, mkdir } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { createInterface } from 'node:readline'

export async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory()
  } catch {
    return false
  }
}

/** 只读文件开头最多 maxBytes / maxLines 行（元数据扫描用，避免把大文件读进内存） */
export async function readHeadLines(
  filePath: string,
  maxBytes = 64 * 1024,
  maxLines = 100,
): Promise<{ lines: string[]; truncated: boolean }> {
  const fh = await open(filePath, 'r')
  try {
    const buf = Buffer.alloc(maxBytes)
    const { bytesRead } = await fh.read(buf, 0, maxBytes, 0)
    const text = buf.subarray(0, bytesRead).toString('utf8')
    const truncated = bytesRead >= maxBytes
    const all = text.split(/\r?\n/)
    // 最后一段可能是被截断的半行，丢掉（除非文件本来就读完了）
    if (truncated && all.length) all.pop()
    const lines = all.slice(0, maxLines)
    return { lines, truncated: truncated || all.length > maxLines }
  } finally {
    await fh.close()
  }
}

/** 流式逐行读 JSONL，坏行不中断（交给调用方累计 warnings） */
export async function* readJsonlLines(
  filePath: string,
): AsyncGenerator<{ line: string; lineNo: number; parsed?: unknown; bad?: boolean }> {
  const stream = createReadStream(filePath, { encoding: 'utf8' })
  const rl = createInterface({ input: stream, crlfDelay: Infinity })
  let lineNo = 0
  for await (const raw of rl) {
    lineNo++
    const line = raw.trim()
    if (!line) continue
    try {
      yield { line, lineNo, parsed: JSON.parse(line) }
    } catch {
      yield { line, lineNo, bad: true }
    }
  }
}

/** 递归收集指定根目录下的 *.jsonl 文件（跳过符号链接，限制深度） */
export async function findJsonlFiles(
  roots: string[],
  opts?: { maxDepth?: number; maxFiles?: number },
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
      if (e.isDirectory()) await walk(full, depth + 1)
      else if (e.isFile() && extname(e.name).toLowerCase() === '.jsonl' && !seen.has(full)) {
        seen.add(full)
        out.push(full)
      }
    }
  }
  for (const r of roots) {
    if (await isDirectory(r)) await walk(r, 0)
  }
  return out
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

