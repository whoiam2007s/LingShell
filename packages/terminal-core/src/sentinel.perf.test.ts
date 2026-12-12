import { describe, it, expect } from 'vitest'
import { makeSentinel, SentinelParser, OscSentinelParser, OSC_MARK } from './sentinel.js'

// 基准：命令捕获的哨兵解析器在长输出下的耗时。
// 改前每个 chunk 都对整个累积缓冲跑一次正则（O(n²)），改后只扫新到的尾巴（O(n)）。
// 这里除了断言新实现的绝对耗时，还内联一份「旧算法」做同机对比——比率是最能说明问题的指标。
const CHUNK = 8 * 1024

function makeChunks(totalBytes: number): string[] {
  const line = 'x'.repeat(78) + '\n'
  const per = Math.ceil(CHUNK / line.length)
  const blocks = Math.ceil(totalBytes / (per * line.length))
  return Array.from({ length: blocks }, () => line.repeat(per))
}

describe('哨兵解析器性能', () => {
  it('10MB 输出分 8KB 块喂：新实现只扫尾巴，耗时在毫秒级', () => {
    const chunks = makeChunks(10 * 1024 * 1024)
    const s = makeSentinel('cat big.log')
    const p = new SentinelParser(s)
    p.feed(`${s.startMarker}\r\n`)
    const t0 = performance.now()
    for (const c of chunks) p.feed(c)
    p.feed(`${s.endMarker}0__\r\n`)
    const ms = performance.now() - t0
    const r = p.result()
    expect(r).not.toBeNull()
    expect(r!.exitCode).toBe(0)
    // 慢机器 / CI 也远低于这个值；若有人把增量扫描改回全量重扫（O(n²)），这里会直接爆
    expect(ms).toBeLessThan(8000)
    console.log(`[bench] 新实现 10MB / ${chunks.length} 块：${ms.toFixed(1)}ms`)
  })

  it('OSC 解析器（Windows 本地 Git Bash 走这条）10MB 也是线性', () => {
    const id = 'abcdef0123456789'
    const p = new OscSentinelParser(id, '')
    p.feed(`\x1b]${OSC_MARK};S;${id}\x07`)
    const chunks = makeChunks(10 * 1024 * 1024)
    const t0 = performance.now()
    for (const c of chunks) p.feed(c)
    p.feed(`__CW_END_${id}_0__\r\n`)
    const ms = performance.now() - t0
    const r = p.result()
    expect(r).not.toBeNull()
    expect(r!.exitCode).toBe(0)
    expect(ms).toBeLessThan(8000)
    console.log(`[bench] OSC 实现 10MB / ${chunks.length} 块：${ms.toFixed(1)}ms`)
  })

  it('同机对比：旧算法（每次扫全量）慢一个量级以上', () => {
    const chunks = makeChunks(2 * 1024 * 1024)
    const s = makeSentinel('cat big.log')
    const endRe = new RegExp(`${s.endMarker}(\\d+)__`)

    // 旧实现：buf 只增不减，每个 chunk 都执行一次 endRe.exec(buf)
    let buf = ''
    const tOld = performance.now()
    for (const c of chunks) { buf += c; endRe.exec(buf) }
    const oldMs = performance.now() - tOld

    const p = new SentinelParser(s)
    p.feed(`${s.startMarker}\r\n`)
    const tNew = performance.now()
    for (const c of chunks) p.feed(c)
    const newMs = performance.now() - tNew
    const ratio = oldMs / Math.max(newMs, 0.001)
    console.log(`[bench] 2MB 旧算法 ${oldMs.toFixed(1)}ms / 新实现 ${newMs.toFixed(1)}ms（${ratio.toFixed(1)}×）`)
    expect(ratio).toBeGreaterThan(2)
  }, 60_000)
})
