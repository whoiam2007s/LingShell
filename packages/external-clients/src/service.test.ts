import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AppEvent, ExternalRunEvent } from '@lingshell/shared'
import { ExternalClientsService } from './service.js'

const FAKE_CLI = fileURLToPath(new URL('../fixtures/fake-cli.mjs', import.meta.url))
const fixtureRoot = (p: string) => fileURLToPath(new URL(`../fixtures/${p}`, import.meta.url))

const ENV_KEYS = [
  'FAKE_CLI_LOG', 'FAKE_CLI_RESPONSE_LOG', 'FAKE_CLI_SESSION_ID', 'FAKE_CLI_SESSION_FILE',
  'FAKE_CLI_NO_SET_MODEL', 'FAKE_CLI_NO_PERMISSION', 'FAKE_CLI_NO_INTERACTIONS', 'FAKE_CLI_NO_MODELS',
  'FAKE_CLI_MODELS_FAIL', 'FAKE_CLI_CONTROL_FAIL',
] as const

async function waitFor(pred: () => boolean, timeoutMs = 8000): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (pred()) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return pred()
}

function makeWrapper(dir: string): string {
  if (process.platform === 'win32') {
    const p = join(dir, 'fake-cli.cmd')
    writeFileSync(p, `@echo off\r\nnode "${FAKE_CLI}" %*\r\n`)
    return p
  }
  const p = join(dir, 'fake-cli')
  writeFileSync(p, `#!/bin/sh\nexec node "${FAKE_CLI}" "$@"\n`)
  chmodSync(p, 0o755)
  return p
}

function readJsonl(path: string): Record<string, unknown>[] {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
}

function runEvents(events: AppEvent[]): ExternalRunEvent[] {
  return events.filter((e): e is Extract<AppEvent, { type: 'external:runEvent' }> => e.type === 'external:runEvent').map((e) => e.event)
}

interface Ctx {
  tmp: string
  root: string
  claudeData: string
  codexData: string
  wrapper: string
  logFile: string
  responseLog: string
  events: AppEvent[]
  service: ExternalClientsService
}

describe('ExternalClientsService', () => {
  let tmp: string
  let service: ExternalClientsService | undefined
  const savedEnv = new Map<string, string | undefined>()

  const setEnv = (key: string, value: string | undefined): void => {
    if (!savedEnv.has(key)) savedEnv.set(key, process.env[key])
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'lingshell-ext-svc-'))
    for (const k of ENV_KEYS) savedEnv.set(k, process.env[k])
    for (const k of ENV_KEYS) delete process.env[k]
  })

  afterEach(async () => {
    await service?.close()
    service = undefined
    for (const [k, v] of savedEnv) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    savedEnv.clear()
    rmSync(tmp, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 })
  })

  async function setup(extraEnv: Record<string, string> = {}): Promise<Ctx> {
    const root = join(tmp, 'lingshell')
    const claudeData = join(tmp, 'claude-data')
    const codexData = join(tmp, 'codex-data')
    cpSync(fixtureRoot('claude'), claudeData, { recursive: true })
    cpSync(fixtureRoot('codex'), codexData, { recursive: true })
    const logFile = join(tmp, 'cli.log')
    const responseLog = join(tmp, 'responses.log')
    setEnv('FAKE_CLI_LOG', logFile)
    setEnv('FAKE_CLI_RESPONSE_LOG', responseLog)
    for (const [k, v] of Object.entries(extraEnv)) setEnv(k, v)
    const wrapper = makeWrapper(tmp)
    mkdirSync(join(tmp, 'home'), { recursive: true })
    const events: AppEvent[] = []
    service = new ExternalClientsService({
      rootDir: root,
      configDir: join(root, 'config'),
      homeDir: join(tmp, 'home'),
      onEvent: (ev) => events.push(ev),
    })
    await service.saveConfig({
      platforms: {
        claude: { cliPath: wrapper, dataDir: claudeData },
        codex: { cliPath: wrapper, dataDir: codexData },
      },
    })
    return { tmp, root, claudeData, codexData, wrapper, logFile, responseLog, events, service }
  }

  it('检测 CLI / 能力 / 模型列表，直接切换模型与权限模式', async () => {
    const { service: svc, events, logFile, tmp } = await setup()
    const infos = await svc.platforms(true)
    const claude = infos.find((p) => p.id === 'claude')!
    expect(claude.cli.found).toBe(true)
    expect(claude.cli.version).toBe('0.0.0-fake')
    expect(claude.cli.path).toBeTruthy()
    expect(claude.capabilities).toMatchObject({
      send: true, resume: true, setModel: true, setPermissionMode: true, interactions: true, modelsList: true,
    })
    expect(claude.models.map((m) => m.id)).toEqual(['fake-model-a', 'fake-model-b'])
    expect(claude.modelsAvailable).toBe(true)
    expect(claude.permissions).toHaveLength(4)

    const modelOk = await svc.setModel({ platform: 'claude', draftId: 'd1', cwd: tmp, model: 'fake-model-b' })
    expect(modelOk.ok).toBe(true)
    expect(modelOk.state.model).toBe('fake-model-b')

    const modelBad = await svc.setModel({ platform: 'claude', draftId: 'd1', cwd: tmp, model: 'not-exist' })
    expect(modelBad.ok).toBe(false)
    expect(modelBad.error).toBeTruthy()

    const trustNoAck = await svc.setPermissionMode({ platform: 'claude', draftId: 'd1', cwd: tmp, mode: 'trust' })
    expect(trustNoAck.ok).toBe(false)
    expect(trustNoAck.state.permissionMode).toBeUndefined()

    const trustAck = await svc.setPermissionMode({ platform: 'claude', draftId: 'd1', cwd: tmp, mode: 'trust', riskAck: true })
    expect(trustAck.ok).toBe(true)
    expect(trustAck.state).toMatchObject({ model: 'fake-model-b', permissionMode: 'trust', cliPermissionMode: 'bypassPermissions' })

    const controls = readJsonl(logFile).filter((e) => e.kind === 'control')
    expect(controls.some((e) => e.key === 'model' && e.value === 'fake-model-b')).toBe(true)
    expect(controls.some((e) => e.key === 'permissionMode' && e.value === 'bypassPermissions')).toBe(true)
    expect(events.some((e) => e.type === 'external:controlStateChanged' && e.platform === 'claude' && e.draftId === 'd1')).toBe(true)
  })

  it('快速连续切换模型只接受最后一次结果，过期响应被丢弃', async () => {
    const { service: svc, events, logFile, tmp } = await setup()
    await svc.platforms(true)
    const p1 = svc.setModel({ platform: 'claude', draftId: 'race', cwd: tmp, model: 'fake-model-a' })
    const p2 = svc.setModel({ platform: 'claude', draftId: 'race', cwd: tmp, model: 'fake-model-b' })
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.ok).toBe(false)
    expect(r1.error).toContain('取代')
    expect(r2.ok).toBe(true)
    expect(r2.state.model).toBe('fake-model-b')
    const controls = readJsonl(logFile).filter((e) => e.kind === 'control' && e.key === 'model')
    expect(controls).toHaveLength(1)
    expect(controls[0].value).toBe('fake-model-b')
    expect(events.filter((e) => e.type === 'external:controlStateChanged' && e.draftId === 'race')).toHaveLength(1)
  })

  it('发送不带模型 / 权限参数；事件流与完成元数据正确', async () => {
    const { service: svc, events, logFile, tmp } = await setup({ FAKE_CLI_SESSION_ID: 'sess_fake_send' })
    await svc.platforms(true)
    await svc.setModel({ platform: 'claude', draftId: 'draft-1', cwd: tmp, model: 'fake-model-b' })
    await svc.setPermissionMode({ platform: 'claude', draftId: 'draft-1', cwd: tmp, mode: 'auto' })

    const sent = await svc.send({ platform: 'claude', draftId: 'draft-1', cwd: tmp, text: 'hello world' })
    expect(sent.runId).toMatch(/^ext_/)
    expect(sent.draftId).toBe('draft-1')
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'completed' && e.runId === sent.runId))).toBe(true)

    const completed = runEvents(events).find((e) => e.type === 'completed' && e.runId === sent.runId)
    expect(completed).toMatchObject({ sessionId: 'sess_fake_send' })
    // 草稿上的模型 / 权限状态在新会话生成后迁移过去，界面切到新会话时不会丢
    expect(events.some((e) => e.type === 'external:controlStateChanged' && e.platform === 'claude' && e.sessionId === 'sess_fake_send'
      && e.state.model === 'fake-model-b' && e.state.permissionMode === 'auto')).toBe(true)
    const deltas = runEvents(events)
      .filter((e) => e.type === 'delta' && e.runId === sent.runId)
      .map((e) => (e as { text: string }).text).join('')
    expect(deltas).toContain('收到：hello world')

    const run = readJsonl(logFile).find((e) => e.kind === 'run')!
    expect(run.prompt).toContain('hello world')
    const argv = run.argv as string[]
    expect(argv).toContain('-p')
    expect(argv).not.toContain('--model')
    expect(argv).not.toContain('--permission-mode')
    expect(argv.join(' ')).not.toContain('fake-model-b')
    expect(argv.join(' ')).not.toContain('acceptEdits')
  })

  it('权限 / 提问 / 计划交互通过结构化桥回写 stdin，失败与停止有明确事件', async () => {
    const { service: svc, events, responseLog, tmp } = await setup({ FAKE_CLI_SESSION_ID: 'sess_fake_int' })
    await svc.platforms(true)

    const permSend = await svc.send({ platform: 'claude', draftId: 'int-perm', cwd: tmp, text: '请确认 [ask-permission]' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'interaction' && e.runId === permSend.runId))).toBe(true)
    const permEv = runEvents(events).find((e) => e.type === 'interaction' && e.runId === permSend.runId)
    expect(permEv).toMatchObject({ interaction: { id: 'perm-1', kind: 'permission', tool: 'bash', risk: 'high' } })

    await svc.respondInteraction(permSend.runId, { interactionId: 'perm-1', decision: 'allow' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'completed' && e.runId === permSend.runId))).toBe(true)
    expect(runEvents(events).some((e) => e.type === 'interactionResolved' && e.runId === permSend.runId && e.interactionId === 'perm-1')).toBe(true)
    expect(readJsonl(responseLog).some((r) => r.interactionId === 'perm-1' && r.decision === 'allow')).toBe(true)
    const permDeltas = runEvents(events).filter((e) => e.type === 'delta' && e.runId === permSend.runId).map((e) => (e as { text: string }).text).join('')
    expect(permDeltas).toContain('权限结果：allow')

    const qSend = await svc.send({ platform: 'claude', draftId: 'int-q', cwd: tmp, text: '选一个 [ask-question]' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'interaction' && e.runId === qSend.runId))).toBe(true)
    const qEv = runEvents(events).find((e) => e.type === 'interaction' && e.runId === qSend.runId)
    expect(qEv).toMatchObject({ interaction: { id: 'q-1', kind: 'question', multiSelect: false, allowFreeText: true } })
    await expect(svc.respondInteraction(qSend.runId, { interactionId: 'q-1' })).rejects.toThrow(/回答/)
    await svc.respondInteraction(qSend.runId, { interactionId: 'q-1', answers: ['staging'], text: '补充说明' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'completed' && e.runId === qSend.runId))).toBe(true)
    expect(readJsonl(responseLog).some((r) => r.interactionId === 'q-1' && Array.isArray(r.answers))).toBe(true)

    const planSend = await svc.send({ platform: 'claude', draftId: 'int-plan', cwd: tmp, text: '看一下计划 [ask-plan]' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'interaction' && e.runId === planSend.runId))).toBe(true)
    await svc.respondInteraction(planSend.runId, { interactionId: 'plan-1', decision: 'approve' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'completed' && e.runId === planSend.runId))).toBe(true)

    const failSend = await svc.send({ platform: 'claude', draftId: 'int-fail', cwd: tmp, text: '故意失败 [fail]' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'failed' && e.runId === failSend.runId))).toBe(true)
    const failed = runEvents(events).find((e) => e.type === 'failed' && e.runId === failSend.runId)
    expect(failed && 'error' in failed ? failed.error : '').toContain('fake cli failed')
  })

  it('同一目标带图片并发发送只允许一个进入运行', async () => {
    const { service: svc, tmp } = await setup({ FAKE_CLI_SESSION_ID: 'sess_fake_img' })
    await svc.platforms(true)
    const image = {
      kind: 'image' as const,
      name: 'a.png',
      mediaType: 'image/png' as const,
      data: Buffer.from('fake-png').toString('base64'),
    }
    const p1 = svc.send({ platform: 'claude', draftId: 'img-race', cwd: tmp, text: '第一条 [sleep]', attachments: [image] })
    const p2 = svc.send({ platform: 'claude', draftId: 'img-race', cwd: tmp, text: '第二条', attachments: [image] })
    const [a, b] = await Promise.allSettled([p1, p2])
    const ok = [a, b].find((r) => r.status === 'fulfilled')
    const bad = [a, b].find((r) => r.status === 'rejected')
    expect(ok?.status).toBe('fulfilled')
    expect(bad?.status).toBe('rejected')
    if (bad?.status === 'rejected') expect(String(bad.reason)).toMatch(/正在运行|等待/)
    if (ok?.status === 'fulfilled') await svc.cancel(ok.value.runId)
  })

  it('同一会话运行中阻止并发发送；停止后待处理交互默认拒绝', async () => {
    const { service: svc, events, tmp } = await setup({ FAKE_CLI_SESSION_ID: 'sess_fake_cancel' })
    await svc.platforms(true)
    const send = await svc.send({ platform: 'claude', draftId: 'cancel-1', cwd: tmp, text: '做很久的任务 [sleep]' })
    await expect(svc.send({ platform: 'claude', draftId: 'cancel-1', cwd: tmp, text: '同时再发一条' })).rejects.toThrow(/正在运行|等待/)
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'delta' && e.runId === send.runId))).toBe(true)
    await svc.cancel(send.runId)
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'cancelled' && e.runId === send.runId))).toBe(true)
    await expect(svc.respondInteraction(send.runId, { interactionId: 'x', decision: 'allow' })).rejects.toThrow(/结束|不存在/)
  })

  it('会话列表 / 详情 / 终端回退命令；配置与缓存不写 dsh 目录、不存模型权限', async () => {
    const { service: svc, root, tmp } = await setup()
    const dsh = join(root, 'sessions', 'dsh-sessions')
    mkdirSync(dsh, { recursive: true })
    writeFileSync(join(dsh, 'sentinel.jsonl'), 'untouched\n')

    await svc.platforms(true)
    const list = await svc.listSessions('claude', { query: '磁盘' })
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: 'sess_claude', title: '排查磁盘占用' })
    const detail = await svc.getSession('claude', 'sess_claude')
    expect(detail.warnings).toBe(1)
    expect(detail.items.map((i) => i.kind)).toContain('tool_result')

    const codexList = await svc.listSessions('codex')
    expect(codexList[0]).toMatchObject({ id: 'sess_codex', title: '分析 nginx 配置' })
    const codexDetail = await svc.getSession('codex', 'sess_codex')
    expect(codexDetail.items.map((i) => i.kind)).toEqual(['user', 'tool_call', 'tool_result', 'assistant'])

    const cacheFile = join(root, 'cache', 'external-sessions', 'claude.json')
    expect(existsSync(cacheFile)).toBe(true)
    const cached = readFileSync(cacheFile, 'utf8')
    expect(cached).not.toContain('磁盘主要占用')
    expect(readFileSync(join(dsh, 'sentinel.jsonl'), 'utf8')).toBe('untouched\n')

    const claudeCmd = await svc.interactiveInvocation({ platform: 'claude', sessionId: 'sess_claude', cwd: tmp })
    expect(claudeCmd.commandLine).toContain('--resume')
    expect(claudeCmd.commandLine).toContain('sess_claude')
    expect(claudeCmd.cwd).toBe(tmp)
    const codexCmd = await svc.interactiveInvocation({ platform: 'codex', sessionId: 'sess_codex', cwd: tmp })
    expect(codexCmd.commandLine).toContain('resume')
    expect(codexCmd.commandLine).toContain('sess_codex')

    const cfgText = readFileSync(join(root, 'config', 'external-clients.json'), 'utf8')
    expect(cfgText).not.toContain('fake-model')
    expect(cfgText).not.toContain('permission')
    expect(cfgText).not.toContain('riskAck')
  })

  it('能力不支持时禁用直接控制并在界面信息里给出原因', async () => {
    const { service: svc, tmp } = await setup({ FAKE_CLI_NO_SET_MODEL: '1', FAKE_CLI_NO_PERMISSION: '1', FAKE_CLI_NO_MODELS: '1' })
    const info = (await svc.platforms(true)).find((p) => p.id === 'claude')!
    expect(info.capabilities.setModel).toBe(false)
    expect(info.capabilities.setPermissionMode).toBe(false)
    expect(info.capabilities.modelsList).toBe(false)
    expect(info.modelsAvailable).toBe(false)
    expect(info.permissions.every((p) => !p.supported && p.reason)).toBe(true)
    const r = await svc.setModel({ platform: 'claude', draftId: 'x', cwd: tmp, model: 'fake-model-a' })
    expect(r.ok).toBe(false)
    const p = await svc.setPermissionMode({ platform: 'claude', draftId: 'x', cwd: tmp, mode: 'confirm' })
    expect(p.ok).toBe(false)
  })
})
