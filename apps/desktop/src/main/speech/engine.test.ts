import { describe, it, expect } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SpeechEngine, type SpeechEngineOptions } from './engine.js'

// 假 worker：init 故意慢一点（模拟首次加载模型），用来复现「启动中关闭语音 → 再打开」的竞态
const WORKER = `
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
let active = null
rl.on('line', (line) => {
  if (!line.trim()) return
  const m = JSON.parse(line)
  if (m.cmd === 'init') setTimeout(() => send({ id: m.id, ok: true }), 150)
  else if (m.cmd === 'start') { active = m.sessionId; send({ id: m.id, ok: true }) }
  else if (m.cmd === 'end') { active = null; send({ id: m.id, ok: true, text: '' }) }
  else if (m.cmd === 'cancel') { active = null; send({ id: m.id, ok: true }) }
  else if (m.cmd === 'shutdown') process.exit(0)
  else send({ id: m.id, ok: true })
})
`

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))

function makeEngine(onStateChange: SpeechEngineOptions['onStateChange']) {
  const dir = mkdtempSync(join(tmpdir(), 'lingshell-speech-engine-'))
  const workerPath = join(dir, 'worker.cjs')
  writeFileSync(workerPath, WORKER)
  const engine = new SpeechEngine({
    modelDir: dir,
    workerPath,
    isModelReady: () => true,
    getIdleExitMin: () => 3,
    onStateChange,
  })
  return { engine, dir }
}

describe('SpeechEngine 启动中取消', () => {
  it('首次启动加载模型期间 stop 后，立即重新 startSession 不会被「已有语音输入正在进行」挡住', async () => {
    const states: string[] = []
    const { engine, dir } = makeEngine((s) => states.push(s))
    try {
      const first = engine.startSession()
      await delay(40) // 正处于 init 等待中
      engine.stop()
      await expect(first).rejects.toThrow()
      // 旧的启动失败不能把状态改成 error，也不能影响新一次启动
      const sid = await engine.startSession()
      expect(sid).toMatch(/^voice-/)
      expect(engine.getState().state).toBe('ready')
      expect(states).not.toContain('error')
      await engine.endSession(sid)
    } finally {
      engine.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('启动中再次 startSession 仍会明确报「已有语音输入正在进行」', async () => {
    const { engine, dir } = makeEngine(() => {})
    try {
      const first = engine.startSession()
      await delay(30)
      await expect(engine.startSession()).rejects.toThrow('已有语音输入正在进行')
      engine.stop()
      await expect(first).rejects.toThrow()
    } finally {
      engine.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
