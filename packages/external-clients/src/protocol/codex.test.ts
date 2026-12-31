import { describe, it, expect } from 'vitest'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCodexHost } from './codex.js'
import type { LiveEvent } from './types.js'

async function waitFor(pred: () => boolean, timeoutMs = 3000): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (pred()) return true
    await new Promise((r) => setTimeout(r, 20))
  }
  return pred()
}

function makeWrapper(dir: string, scriptPath: string): string {
  if (process.platform === 'win32') {
    const p = join(dir, 'fake-codex.cmd')
    writeFileSync(p, `@echo off\r\nnode "${scriptPath}" %*\r\n`)
    return p
  }
  const p = join(dir, 'fake-codex')
  writeFileSync(p, `#!/bin/sh\nexec node "${scriptPath}" "$@"\n`)
  chmodSync(p, 0o755)
  return p
}

describe('Codex 实时宿主', () => {
  it('取消发生在 turn/start 返回前时，迟到旧回合的 started/completed 不会误结束新回合', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lingshell-codex-race-'))
    const logFile = join(dir, 'rpc.log')
    const script = join(dir, 'fake-codex.mjs')
    writeFileSync(script, `
import readline from 'node:readline'
import { appendFileSync } from 'node:fs'
const logFile = process.env.FAKE_CODEX_RACE_LOG
const log = (entry) => { if (logFile) appendFileSync(logFile, JSON.stringify(entry) + '\\n') }
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n')
let turnStarts = 0
let heldId
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  const { id, method, params } = msg
  log({ method, params })
  if (method === 'initialize') return send({ jsonrpc: '2.0', id, result: {} })
  if (method === 'thread/resume' || method === 'thread/start') {
    return send({ jsonrpc: '2.0', id, result: { thread: { id: 's1' } } })
  }
  if (method === 'turn/interrupt') return send({ jsonrpc: '2.0', id, result: {} })
  if (method === 'turn/start') {
    turnStarts++
    if (turnStarts === 1) { heldId = id; return }
    send({ jsonrpc: '2.0', id, result: { turn: { id: 'turn2' } } })
    send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId: 's1', turn: { id: 'turn2' } } })
    setTimeout(() => {
      if (heldId !== undefined) {
        send({ jsonrpc: '2.0', id: heldId, result: { turn: { id: 'turn1' } } })
        send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId: 's1', turn: { id: 'turn1' } } })
      }
      setTimeout(() => {
        send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 's1', turn: { id: 'turn1', status: 'completed' } } })
      }, 30)
      setTimeout(() => {
        send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 's1', turn: { id: 'turn2', status: 'completed' } } })
      }, 320)
    }, 30)
  }
})
`)
    const wrapper = makeWrapper(dir, script)
    const env = { ...process.env, FAKE_CODEX_RACE_LOG: logFile }
    const host = createCodexHost({ cliPath: wrapper, homeDir: dir, env })
    const logText = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8') : '')
    try {
      const events1: LiveEvent[] = []
      const events2: LiveEvent[] = []
      const p1 = host.send({ cwd: dir, sessionId: 's1' }, '第一轮', 'run1', (e) => events1.push(e))
      expect(await waitFor(() => logText().includes('"method":"turn/start"'))).toBe(true)
      await host.cancel('run1')
      // 第一轮 turn/start 还没返回就立刻发第二轮
      const p2 = host.send({ cwd: dir, sessionId: 's1' }, '第二轮', 'run2', (e) => events2.push(e))
      await p2
      await new Promise((r) => setTimeout(r, 180))
      expect(events2.some((e) => e.type === 'completed' || e.type === 'failed' || e.type === 'cancelled')).toBe(false)
      expect(await waitFor(() => events2.some((e) => e.type === 'completed'), 1500)).toBe(true)
      await p1.catch(() => {})
      expect(await waitFor(() => logText().includes('"turn/interrupt"'), 1000)).toBe(true)
      const interrupts = logText().split('\n').filter(Boolean)
        .map((l) => JSON.parse(l) as { method?: string; params?: { turnId?: string } })
        .filter((x) => x.method === 'turn/interrupt')
      expect(interrupts.some((x) => x.params?.turnId === 'turn1')).toBe(true)
    } finally {
      host.close()
      await new Promise((r) => setTimeout(r, 100))
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
    }
  })
})
