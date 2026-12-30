import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { findJsonlFiles, readHeadLines, readJsonlLines, stripJsonlExt } from './fsUtil.js'

describe('JSONL 工具（含 .jsonl.zst）', () => {
  let dir: string | undefined
  const makeDir = (): string => {
    dir = mkdtempSync(join(tmpdir(), 'lingshell-fsutil-'))
    return dir
  }
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = undefined
  })

  it('stripJsonlExt 去掉 .jsonl 与 .jsonl.zst', () => {
    expect(stripJsonlExt('rollout-1.jsonl')).toBe('rollout-1')
    expect(stripJsonlExt('rollout-1.jsonl.zst')).toBe('rollout-1')
    expect(stripJsonlExt('rollout-1.txt')).toBe('rollout-1.txt')
  })

  it('readHeadLines / readJsonlLines 透明解压并按解码字节截断', async () => {
    const d = makeDir()
    const lines = [
      JSON.stringify({ seq: 1, text: '第一行中文' }),
      '{bad json',
      JSON.stringify({ seq: 2, text: '第二行中文' }),
      JSON.stringify({ seq: 3, text: '第三行中文' }),
    ]
    const text = lines.join('\n') + '\n'
    const zst = join(d, 'session.jsonl.zst')
    writeFileSync(zst, zstdCompressSync(Buffer.from(text, 'utf8')))

    const head = await readHeadLines(zst, 100, 100)
    expect(head.lines.length).toBeGreaterThanOrEqual(2)
    expect(head.lines[0]).toContain('第一行中文')
    expect(head.lines.some((l) => l.includes('第二行中文'))).toBe(true)

    const offset = Buffer.byteLength(lines.slice(0, 2).join('\n') + '\n', 'utf8')
    const limited: { line: string; lineNo: number; parsed?: unknown; bad?: boolean }[] = []
    for await (const rec of readJsonlLines(zst, { endByteOffset: offset })) limited.push(rec)
    expect(limited.map((r) => r.lineNo)).toEqual([1, 2])
    expect(limited[0].parsed).toEqual({ seq: 1, text: '第一行中文' })
    expect(limited[1]).toMatchObject({ bad: true, line: '{bad json' })

    const all: number[] = []
    for await (const rec of readJsonlLines(zst)) {
      if (rec.parsed) all.push((rec.parsed as { seq: number }).seq)
    }
    expect(all).toEqual([1, 2, 3])
  })

  it('findJsonlFiles 递归查找并优先明文，同名 .jsonl.zst 不重复列出', async () => {
    const d = makeDir()
    const nested = join(d, '2026', '01')
    writeFileSync(join(d, 'a.jsonl'), '')
    writeFileSync(join(d, 'a.jsonl.zst'), zstdCompressSync(Buffer.from('')))
    const b = join(d, 'b.jsonl.zst')
    writeFileSync(b, zstdCompressSync(Buffer.from(JSON.stringify({ ok: true }) + '\n')))
    writeFileSync(join(d, 'ignore.txt'), '')
    mkdirSync(nested, { recursive: true })
    const c = join(nested, 'c.jsonl')
    writeFileSync(c, '')
    const files = (await findJsonlFiles([d])).sort()
    expect(files).toEqual([join(d, 'a.jsonl'), b, c].sort())
  })
})
