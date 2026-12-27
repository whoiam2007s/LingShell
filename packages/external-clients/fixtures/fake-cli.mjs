#!/usr/bin/env node
// 测试替身 CLI：模拟 Claude Code / Codex 的结构化输出、能力探测、模型列表与直接控制入口
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import readline from 'node:readline'

const args = process.argv.slice(2)
const logFile = process.env.FAKE_CLI_LOG
const responseLog = process.env.FAKE_CLI_RESPONSE_LOG

function log(entry) {
  if (!logFile) return
  try {
    mkdirSync(dirname(logFile), { recursive: true })
    appendFileSync(logFile, `${JSON.stringify({ ...entry, ts: Date.now() })}\n`)
  } catch { /* ignore */ }
}

function out(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

log({ argv: args, cwd: process.cwd(), kind: 'invoke' })

if (args.includes('--version')) {
  process.stdout.write('0.0.0-fake\n')
  process.exit(0)
}

if (args[0] === 'capabilities' && args.includes('--json')) {
  const caps = {
    send: true,
    resume: true,
    setModel: process.env.FAKE_CLI_NO_SET_MODEL !== '1',
    setPermissionMode: process.env.FAKE_CLI_NO_PERMISSION !== '1',
    interactions: process.env.FAKE_CLI_NO_INTERACTIONS !== '1',
    modelsList: process.env.FAKE_CLI_NO_MODELS !== '1',
  }
  out({ capabilities: caps })
  process.exit(0)
}

if (args[0] === 'models' && args[1] === 'list' && args.includes('--json')) {
  if (process.env.FAKE_CLI_MODELS_FAIL === '1') {
    process.stderr.write('models failed\n')
    process.exit(1)
  }
  out({
    models: [
      { id: 'fake-model-a', label: 'Fake Model A', isDefault: true },
      { id: 'fake-model-b', label: 'Fake Model B' },
    ],
  })
  process.exit(0)
}

if (args[0] === 'config' && args[1] === 'set') {
  log({ argv: args, cwd: process.cwd(), kind: 'control', key: args[2], value: args[3] })
  if (process.env.FAKE_CLI_CONTROL_FAIL === '1') {
    process.stderr.write('control failed\n')
    process.exit(3)
  }
  process.stdout.write('ok\n')
  process.exit(0)
}

// 测试支持：在不运行交互时返回固定历史会话（给列表/详情测试当 CLI 也行）
if (args[0] === 'emit-history' && process.env.FAKE_CLI_SESSION_FILE) {
  mkdirSync(dirname(process.env.FAKE_CLI_SESSION_FILE), { recursive: true })
  writeFileSync(process.env.FAKE_CLI_SESSION_FILE, '')
  process.exit(0)
}

// 解析运行参数（claude: [-p prompt] 或 [--resume id -p prompt]；codex: exec [resume id] --json prompt）
let prompt = ''
let resumed = ''
if (args[0] === 'exec') {
  let i = 1
  if (args[1] === 'resume' && args[2]) { resumed = args[2]; i = 3 }
  const jsonIdx = args.indexOf('--json')
  prompt = jsonIdx >= 0 ? (args[jsonIdx + 1] ?? '') : (args[i] ?? '')
} else {
  const ri = args.indexOf('--resume')
  if (ri >= 0) resumed = args[ri + 1] ?? ''
  const pi = args.indexOf('-p')
  prompt = pi >= 0 ? (args[pi + 1] ?? '') : (args.find((a) => !a.startsWith('-') && a !== resumed) ?? '')
}

const sessionId = resumed || process.env.FAKE_CLI_SESSION_ID || `sess_fake_${process.pid}`
log({ argv: args, cwd: process.cwd(), kind: 'run', prompt, sessionId, resumed })

function emitSessionRecords(userText, assistantText) {
  const file = process.env.FAKE_CLI_SESSION_FILE
  if (!file) return
  try {
    mkdirSync(dirname(file), { recursive: true })
    const base = {
      sessionId,
      cwd: process.cwd(),
      timestamp: new Date().toISOString(),
      uuid: `u_${Date.now()}`,
    }
    const records = [
      { ...base, type: 'user', message: { role: 'user', content: userText } },
      {
        sessionId,
        cwd: process.cwd(),
        timestamp: new Date(Date.now() + 5).toISOString(),
        type: 'assistant',
        message: { id: `m_${Date.now()}`, role: 'assistant', model: 'fake-model-a', content: [{ type: 'text', text: assistantText }] },
      },
    ]
    for (const rec of records) appendFileSync(file, `${JSON.stringify(rec)}\n`)
  } catch { /* ignore */ }
}

function emitMeta() {
  out({ type: 'lingshell.meta', sessionId, cwd: process.cwd(), model: 'fake-model-a' })
}

function waitForResponse(interactionId) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
    rl.on('line', (line) => {
      let j
      try { j = JSON.parse(line) } catch { return }
      if (j.type !== 'lingshell.interactionResponse') return
      if (j.interactionId && j.interactionId !== interactionId) return
      rl.close()
      if (responseLog) {
        try {
          mkdirSync(dirname(responseLog), { recursive: true })
          appendFileSync(responseLog, `${JSON.stringify(j)}\n`)
        } catch { /* ignore */ }
      }
      log({ kind: 'response', interactionId: j.interactionId, response: j })
      resolve(j)
    })
  })
}

async function main() {
  emitMeta()

  if (prompt.includes('[fail]')) {
    process.stderr.write('fake cli failed\n')
    process.exit(2)
  }
  if (prompt.includes('[sleep]')) {
    out({ type: 'lingshell.delta', kind: 'assistant', text: '开始长时间任务…\n' })
    setInterval(() => {}, 1000)
    return
  }

  const userText = prompt
  const answerText = `收到：${prompt.split('\n').find((l) => l.trim())?.slice(0, 80) ?? ''}`
  emitSessionRecords(userText, answerText)

  if (prompt.includes('[ask-permission]')) {
    out({
      type: 'lingshell.interaction',
      interaction: {
        id: 'perm-1',
        kind: 'permission',
        title: '是否允许执行命令？',
        tool: 'bash',
        detail: 'rm -rf /tmp/fake-target',
        risk: 'high',
        message: '需要你确认后才会执行',
      },
    })
    const resp = await waitForResponse('perm-1')
    out({ type: 'lingshell.delta', kind: 'assistant', text: `权限结果：${resp.decision ?? 'none'}\n` })
    process.exit(0)
  }

  if (prompt.includes('[ask-question]')) {
    out({
      type: 'lingshell.interaction',
      interaction: {
        id: 'q-1',
        kind: 'question',
        title: '选择部署环境',
        message: '要部署到哪个环境？',
        options: [
          { id: 'staging', label: '测试环境' },
          { id: 'prod', label: '生产环境' },
        ],
        multiSelect: false,
        allowFreeText: true,
      },
    })
    const resp = await waitForResponse('q-1')
    out({ type: 'lingshell.delta', kind: 'assistant', text: `答案：${(resp.answers ?? []).join(',')} ${resp.text ?? ''}\n` })
    process.exit(0)
  }

  if (prompt.includes('[ask-plan]')) {
    out({
      type: 'lingshell.interaction',
      interaction: {
        id: 'plan-1',
        kind: 'plan',
        title: '执行计划',
        detail: '1. 检查文件\n2. 更新配置',
      },
    })
    const resp = await waitForResponse('plan-1')
    out({ type: 'lingshell.delta', kind: 'assistant', text: `计划结果：${resp.decision ?? 'none'}\n` })
    process.exit(0)
  }

  out({ type: 'lingshell.delta', kind: 'thinking', text: '先看一下当前请求。\n' })
  out({ type: 'lingshell.item', item: { id: 'tool-1', kind: 'tool_call', name: 'shell', input: { command: 'echo hi' } } })
  out({ type: 'lingshell.item', item: { id: 'tool-2', kind: 'tool_result', name: 'shell', output: 'hi\n' } })
  out({ type: 'lingshell.delta', kind: 'assistant', text: answerText })
  out({ type: 'lingshell.delta', kind: 'assistant', text: '\n完成。\n' })
  process.exit(0)
}

main().catch((e) => {
  process.stderr.write(`${String(e?.stack ?? e)}\n`)
  process.exit(1)
})
