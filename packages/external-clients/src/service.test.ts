import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AppEvent, ExternalRunEvent, ExternalTimelineItem } from '@lingshell/shared'
import { ExternalClientsService } from './service.js'

const FAKE_CLI = fileURLToPath(new URL('../fixtures/fake-cli.mjs', import.meta.url))
const fixtureRoot = (p: string) => fileURLToPath(new URL(`../fixtures/${p}`, import.meta.url))

const ENV_KEYS = [
  'FAKE_CLI_LOG', 'FAKE_CLI_RESPONSE_LOG', 'FAKE_CLI_SESSION_ID', 'FAKE_CLI_SESSION_FILE',
  'FAKE_CLI_NO_SET_MODEL', 'FAKE_CLI_NO_PERMISSION', 'FAKE_CLI_NO_INTERACTIONS', 'FAKE_CLI_NO_MODELS',
  'FAKE_CLI_MODELS_FAIL', 'FAKE_CLI_CONTROL_FAIL', 'FAKE_CLI_EFFORT', 'FAKE_CLI_NO_QUOTA',
  'FAKE_CLI_CODEX_NO_QUOTA',
] as const

async function waitFor(pred: () => boolean, timeoutMs = 10000): Promise<boolean> {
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

  it('检测 CLI / 原生协议握手 / 模型列表，直接切换模型与权限模式', async () => {
    const { service: svc, events, logFile, tmp } = await setup()
    const infos = await svc.platforms(true)
    const claude = infos.find((p) => p.id === 'claude')!
    const codex = infos.find((p) => p.id === 'codex')!
    for (const p of [claude, codex]) {
      expect(p.cli.found).toBe(true)
      expect(p.cli.version).toBe('0.0.0-fake')
      expect(p.cli.path).toBeTruthy()
      expect(p.capabilities).toMatchObject({
        send: true, resume: true, setModel: true, setPermissionMode: true, interactions: true, modelsList: true,
      })
      expect(p.models.map((m) => m.id)).toEqual(['fake-model-a', 'fake-model-b'])
      expect(p.modelsAvailable).toBe(true)
    }
    expect(claude.permissions).toHaveLength(6)
    expect(codex.permissions).toHaveLength(9)
    expect(claude.permissions.map((p) => p.id)).toContain('acceptEdits')
    expect(codex.permissions.map((p) => p.id)).toContain('read-only / on-request')
    expect(claude.models[0].description).toBe('测试模型 A')

    const modelOk = await svc.setModel({ platform: 'claude', draftId: 'd1', cwd: tmp, model: 'fake-model-b' })
    expect(modelOk.ok).toBe(true)
    expect(modelOk.state.model).toBe('fake-model-b')

    const modelBad = await svc.setModel({ platform: 'claude', draftId: 'd1', cwd: tmp, model: 'not-exist' })
    expect(modelBad.ok).toBe(false)
    expect(modelBad.error).toBeTruthy()

    const trustNoAck = await svc.setPermissionMode({ platform: 'claude', draftId: 'd1', cwd: tmp, mode: 'bypassPermissions' })
    expect(trustNoAck.ok).toBe(false)
    expect(trustNoAck.state.permissionMode).not.toBe('bypassPermissions')

    const trustAck = await svc.setPermissionMode({ platform: 'claude', draftId: 'd1', cwd: tmp, mode: 'bypassPermissions', riskAck: true })
    expect(trustAck.ok).toBe(true)
    expect(trustAck.state).toMatchObject({ model: 'fake-model-b', permissionMode: 'bypassPermissions' })
    expect('cliPermissionMode' in trustAck.state).toBe(false)

    const controls = readJsonl(logFile).filter((e) => e.kind === 'control' && e.platform === 'claude')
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
    const controls = readJsonl(logFile).filter((e) => e.kind === 'control' && e.platform === 'claude' && e.key === 'model')
    expect(controls).toHaveLength(1)
    expect(controls[0].value).toBe('fake-model-b')
    expect(events.filter((e) => e.type === 'external:controlStateChanged' && e.draftId === 'race')).toHaveLength(1)
  })

  it('持久 stream-json 进程发送；不传模型 / 权限参数；事件流与完成元数据正确', async () => {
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
    expect(events.some((e) => e.type === 'external:controlStateChanged' && e.platform === 'claude' && e.sessionId === 'sess_fake_send'
      && e.state.model === 'fake-model-b' && e.state.permissionMode === 'auto')).toBe(true)
    const deltas = runEvents(events)
      .filter((e) => e.type === 'delta' && e.runId === sent.runId)
      .map((e) => (e as { text: string }).text).join('')
    expect(deltas).toContain('收到：hello world')
    const items = runEvents(events)
      .filter((e) => e.type === 'item' && e.runId === sent.runId)
      .map((e) => (e as { item: { kind: string; text?: string } }).item)
    expect(items.some((it) => it.kind === 'thinking')).toBe(true)
    expect(items.some((it) => it.kind === 'assistant' && (it.text ?? '').includes('收到：hello world'))).toBe(true)

    const run = readJsonl(logFile).find((e) => e.kind === 'run' && e.platform === 'claude')!
    expect(run.prompt).toContain('hello world')
    const argv = run.argv as string[]
    expect(argv).toContain('--input-format')
    expect(argv).toContain('stream-json')
    expect(argv).toContain('--permission-prompt-tool=stdio')
    expect(argv).toContain('--include-partial-messages')
    expect(argv).not.toContain('-p')
    expect(argv).not.toContain('--model')
    expect(argv).not.toContain('--permission-mode')
    expect(argv.join(' ')).not.toContain('fake-model-b')
    expect(argv.join(' ')).not.toContain('acceptEdits')
  })

  it('Claude 实时子代理：归一 spawn_subagent、转发子代理内部消息并汇总结果', async () => {
    const { service: svc, events, logFile, tmp } = await setup({ FAKE_CLI_SESSION_ID: 'sess_fake_sub' })
    await svc.platforms(true)
    const sent = await svc.send({ platform: 'claude', draftId: 'draft-sub', cwd: tmp, text: '[subagent]' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'completed' && e.runId === sent.runId))).toBe(true)

    const items = runEvents(events)
      .filter((e): e is Extract<ExternalRunEvent, { type: 'item' }> => e.type === 'item' && e.runId === sent.runId)
      .map((e) => e.item)
    const parent = items.filter((it) => it.id === 'claude:tool:toolu_sub_1').pop()
    expect(parent).toMatchObject({
      kind: 'tool_call',
      name: 'spawn_subagent',
      callId: 'toolu_sub_1',
      input: { title: '检查目录', task: '统计目录大小', subagent_type: 'Explore' },
      status: 'completed',
    })
    expect(JSON.parse(parent?.output ?? '{}')).toMatchObject({
      subagentId: 'toolu_sub_1', status: 'done', summary: '目录共 12M', tokens: 100, toolUses: 1, elapsedMs: 1200,
    })
    const childText = items.find((it) => it.kind === 'assistant' && it.parentId === 'toolu_sub_1')
    expect(childText?.text).toContain('子代理处理中')
    const childTool = items.find((it) => it.kind === 'tool_call' && it.parentId === 'toolu_sub_1')
    expect(childTool).toMatchObject({ name: 'Bash', callId: 'toolu_child_1' })
    const childResult = items.find((it) => it.kind === 'tool_result' && it.parentId === 'toolu_sub_1')
    expect(childResult).toMatchObject({ name: 'Bash', callId: 'toolu_child_1', output: '12M' })
    const parentResult = items.find((it) => it.kind === 'tool_result' && it.callId === 'toolu_sub_1')
    expect(parentResult).toMatchObject({ name: 'spawn_subagent' })
    expect(JSON.parse(parentResult?.output ?? '{}')).toMatchObject({
      subagentId: 'a1', status: 'done', summary: '子代理完成', toolUses: 1,
    })
    const deltas = runEvents(events)
      .filter((e): e is Extract<ExternalRunEvent, { type: 'delta' }> => e.type === 'delta' && e.runId === sent.runId)
    expect(deltas.some((d) => d.parentId === 'toolu_sub_1' && d.kind === 'assistant')).toBe(true)
    const usageEv = events.find((e): e is Extract<AppEvent, { type: 'external:usageChanged' }> =>
      e.type === 'external:usageChanged' && e.platform === 'claude')
    expect(usageEv?.snapshot.session).toMatchObject({
      lastInputTokens: 120, lastOutputTokens: 30,
    })

    const run = readJsonl(logFile).find((e) => e.kind === 'run' && e.platform === 'claude')!
    expect(run.argv as string[]).toContain('--forward-subagent-text')
  })

  it('Claude 异步子代理：启动后先运行中，完成通知更新子代理结果且不产生用户消息', async () => {
    const { service: svc, events, tmp } = await setup({ FAKE_CLI_SESSION_ID: 'sess_fake_sub_async' })
    await svc.platforms(true)
    const sent = await svc.send({ platform: 'claude', draftId: 'draft-sub-async', cwd: tmp, text: '[subagent-async]' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'completed' && e.runId === sent.runId))).toBe(true)

    const allItemEvents = runEvents(events)
      .filter((e): e is Extract<ExternalRunEvent, { type: 'item' }> => e.type === 'item' && e.runId === sent.runId)
      .map((e) => e.item)
    expect(allItemEvents.some((it) => it.kind === 'user' && (it.text ?? '').includes('<task-notification>'))).toBe(false)
    const launchResult = allItemEvents.find((it) => it.kind === 'tool_result' && it.callId === 'toolu_sub_async')
    expect(launchResult?.status).toBe('in_progress')
    expect(JSON.parse(launchResult?.output ?? '{}')).toMatchObject({ status: 'running', subagentId: 'agent_async' })

    const latest = new Map<string, ExternalTimelineItem>()
    for (const it of allItemEvents) latest.set(it.id, it)
    const parent = [...latest.values()].find((it) => it.id === 'claude:tool:toolu_sub_async')
    expect(parent).toMatchObject({ kind: 'tool_call', name: 'spawn_subagent', status: 'completed' })
    expect(JSON.parse(parent?.output ?? '{}')).toMatchObject({
      subagentId: 'agent_async', status: 'done', summary: '暂时无法联网获取天气。', elapsedMs: 2000, tokens: 200, toolUses: 3,
    })
    const finalResult = [...latest.values()].find((it) => it.kind === 'tool_result' && it.callId === 'toolu_sub_async')
    expect(finalResult?.status).toBe('completed')
    expect(JSON.parse(finalResult?.output ?? '{}')).toMatchObject({ status: 'done', elapsedMs: 2000 })
    expect(allItemEvents.some((it) => it.kind === 'assistant' && it.parentId === 'toolu_sub_async')).toBe(true)
  })

  it('Claude 权限 / 提问 / 计划交互经真实 control_request 往返，失败与停止有明确事件', async () => {
    const { service: svc, events, responseLog, tmp } = await setup({ FAKE_CLI_SESSION_ID: 'sess_fake_int' })
    await svc.platforms(true)

    const permSend = await svc.send({ platform: 'claude', draftId: 'int-perm', cwd: tmp, text: '请确认 [ask-permission]' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'interaction' && e.runId === permSend.runId))).toBe(true)
    const permEv = runEvents(events).find((e) => e.type === 'interaction' && e.runId === permSend.runId)
    const permInteraction = permEv && 'interaction' in permEv ? permEv.interaction : undefined
    expect(permInteraction).toMatchObject({ kind: 'permission', tool: 'Bash', risk: 'high', detail: 'rm -rf /tmp/fake-target' })
    expect(permInteraction?.title).toContain('Bash')

    await svc.respondInteraction(permSend.runId, { interactionId: permInteraction!.id, decision: 'allow' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'completed' && e.runId === permSend.runId))).toBe(true)
    expect(runEvents(events).some((e) => e.type === 'interactionResolved' && e.runId === permSend.runId && e.interactionId === permInteraction!.id)).toBe(true)
    expect(readJsonl(responseLog).some((r) => r.interactionId === permInteraction!.id && (r.result as { behavior?: string } | undefined)?.behavior === 'allow')).toBe(true)
    const permDeltas = runEvents(events).filter((e) => e.type === 'delta' && e.runId === permSend.runId).map((e) => (e as { text: string }).text).join('')
    expect(permDeltas).toContain('权限结果：allow')

    const qSend = await svc.send({ platform: 'claude', draftId: 'int-q', cwd: tmp, text: '选一个 [ask-question]' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'interaction' && e.runId === qSend.runId))).toBe(true)
    const qEv = runEvents(events).find((e) => e.type === 'interaction' && e.runId === qSend.runId)
    const qInteraction = qEv && 'interaction' in qEv ? qEv.interaction : undefined
    expect(qInteraction).toMatchObject({ kind: 'question', allowFreeText: true })
    expect(qInteraction?.questions?.[0]).toMatchObject({
      id: 'q0',
      header: '部署环境',
      question: '要部署到哪个环境？',
      options: [
        { id: 'staging', label: 'staging', description: '测试环境' },
        { id: 'prod', label: 'prod', description: '生产环境' },
      ],
    })
    await expect(svc.respondInteraction(qSend.runId, { interactionId: qInteraction!.id, answers: [] })).rejects.toThrow(/回答/)
    await svc.respondInteraction(qSend.runId, {
      interactionId: qInteraction!.id,
      questionAnswers: { q0: ['staging', '生产环境'] },
    })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'completed' && e.runId === qSend.runId))).toBe(true)
    const qResp = readJsonl(responseLog).find((r) => r.interactionId === qInteraction!.id)
    expect((qResp?.result as { updatedInput?: { answers?: Record<string, string> } } | undefined)?.updatedInput?.answers?.['要部署到哪个环境？'])
      .toBe('staging, 生产环境')

    const planSend = await svc.send({ platform: 'claude', draftId: 'int-plan', cwd: tmp, text: '看一下计划 [ask-plan]' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'interaction' && e.runId === planSend.runId))).toBe(true)
    const planEv = runEvents(events).find((e) => e.type === 'interaction' && e.runId === planSend.runId)
    const planInteraction = planEv && 'interaction' in planEv ? planEv.interaction : undefined
    expect(planInteraction).toMatchObject({ kind: 'plan', detail: '1. 检查文件\n2. 更新配置' })
    await svc.respondInteraction(planSend.runId, { interactionId: planInteraction!.id, decision: 'approve' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'completed' && e.runId === planSend.runId))).toBe(true)
    const planResp = readJsonl(responseLog).find((r) => r.interactionId === planInteraction!.id)
    expect((planResp?.result as { behavior?: string } | undefined)?.behavior).toBe('allow')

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

  it('Codex 原生 app-server：模型 / 沙箱审批状态切换、命令审批与提问往返', async () => {
    const { service: svc, events, logFile, responseLog, tmp } = await setup()
    await svc.platforms(true)

    const modelSwitch = await svc.setModel({ platform: 'codex', draftId: 'cx-ctrl', cwd: tmp, model: 'fake-model-b' })
    expect(modelSwitch.ok).toBe(true)
    expect(modelSwitch.state.model).toBe('fake-model-b')
    const modeSwitch = await svc.setPermissionMode({ platform: 'codex', draftId: 'cx-ctrl', cwd: tmp, mode: 'workspace-write / on-request' })
    expect(modeSwitch.ok).toBe(true)
    expect(modeSwitch.state).toMatchObject({ permissionMode: 'workspace-write / on-request' })
    expect('cliPermissionMode' in modeSwitch.state).toBe(false)
    const controls = readJsonl(logFile).filter((e) => e.kind === 'control' && e.platform === 'codex')
    expect(controls.some((e) => e.key === 'model' && e.value === 'fake-model-b')).toBe(true)
    expect(controls.some((e) => e.key === 'permissionMode' && e.value === 'on-request/workspace-write')).toBe(true)

    const permSend = await svc.send({ platform: 'codex', draftId: 'cx-perm', cwd: tmp, text: '请确认 [ask-permission]' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'interaction' && e.runId === permSend.runId))).toBe(true)
    const permEv = runEvents(events).find((e) => e.type === 'interaction' && e.runId === permSend.runId)
    const permInteraction = permEv && 'interaction' in permEv ? permEv.interaction : undefined
    expect(permInteraction).toMatchObject({ kind: 'permission', tool: 'shell', risk: 'high', detail: 'rm -rf /tmp/fake-target' })
    await svc.respondInteraction(permSend.runId, { interactionId: permInteraction!.id, decision: 'allow_session' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'completed' && e.runId === permSend.runId))).toBe(true)
    const permResp = readJsonl(responseLog).find((r) => r.interactionId === permInteraction!.id)
    expect((permResp?.result as { decision?: string } | undefined)?.decision).toBe('acceptForSession')
    const completed = runEvents(events).find((e) => e.type === 'completed' && e.runId === permSend.runId)
    expect(completed && 'sessionId' in completed ? completed.sessionId : '').toMatch(/^thread_fake_/)

    const qSend = await svc.send({ platform: 'codex', draftId: 'cx-q', cwd: tmp, text: '问一下 [ask-question]' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'interaction' && e.runId === qSend.runId))).toBe(true)
    const qEv = runEvents(events).find((e) => e.type === 'interaction' && e.runId === qSend.runId)
    const qInteraction = qEv && 'interaction' in qEv ? qEv.interaction : undefined
    expect(qInteraction).toMatchObject({ kind: 'question' })
    expect(qInteraction?.questions?.[0]).toMatchObject({ id: 'env', header: '部署环境', question: '要部署到哪个环境？' })
    await svc.respondInteraction(qSend.runId, { interactionId: qInteraction!.id, questionAnswers: { env: ['staging'] } })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'completed' && e.runId === qSend.runId))).toBe(true)
    const qResp = readJsonl(responseLog).find((r) => r.interactionId === qInteraction!.id)
    expect((qResp?.result as { answers?: Record<string, { answers?: string[] }> } | undefined)?.answers?.env?.answers)
      .toEqual(['staging'])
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
    expect(detail.items.find((i) => i.kind === 'tool_result')?.name).toBe('Bash')

    const codexList = await svc.listSessions('codex')
    expect(codexList[0]).toMatchObject({ id: 'sess_codex', title: '分析 nginx 配置' })
    const codexDetail = await svc.getSession('codex', 'sess_codex')
    expect(codexDetail.items.map((i) => i.kind)).toEqual(['user', 'tool_call', 'tool_result', 'assistant'])
    expect(codexDetail.items.find((i) => i.kind === 'tool_result')?.name).toBe('shell')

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

  it('模型元数据带思考等级；原生协议直接切换思考等级并拒绝不支持的等级', async () => {
    const { service: svc, events, logFile, tmp } = await setup()
    const infos = await svc.platforms(true)
    const claude = infos.find((p) => p.id === 'claude')!
    const codex = infos.find((p) => p.id === 'codex')!
    expect(claude.capabilities.setReasoningEffort).toBe(true)
    expect(codex.capabilities.setReasoningEffort).toBe(true)
    expect(claude.models[0].reasoningEfforts?.map((e) => e.id)).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(codex.models[0].reasoningEfforts?.map((e) => e.id)).toEqual(['low', 'medium', 'high'])
    expect(codex.models[0].defaultReasoningEffort).toBe('medium')

    const cEff = await svc.setReasoningEffort({ platform: 'claude', draftId: 'eff-claude', cwd: tmp, effort: 'max' })
    expect(cEff.ok).toBe(true)
    expect(cEff.state.reasoningEffort).toBe('max')
    const cBad = await svc.setReasoningEffort({ platform: 'claude', draftId: 'eff-claude', cwd: tmp, effort: 'ultra' })
    expect(cBad.ok).toBe(false)
    expect(cBad.error).toContain('不在当前模型')

    const xEff = await svc.setReasoningEffort({ platform: 'codex', draftId: 'eff-codex', cwd: tmp, effort: 'high' })
    expect(xEff.ok).toBe(true)
    expect(xEff.state.reasoningEffort).toBe('high')

    const logs = readJsonl(logFile)
    expect(logs.some((e) => e.kind === 'control' && e.platform === 'claude' && e.key === 'reasoningEffort' && e.value === 'max')).toBe(true)
    expect(logs.some((e) => e.kind === 'control' && e.platform === 'codex' && e.key === 'reasoningEffort' && e.value === 'high')).toBe(true)
    expect(logs.some((e) => e.kind === 'threadStart' && e.platform === 'codex'
      && (e.params as { config?: { model_reasoning_effort?: string } } | undefined)?.config?.model_reasoning_effort === 'high')).toBe(true)

    // 已有对话的 Codex 线程：下一轮 turn/start 用 effort 覆盖，不改写历史线程
    const sent = await svc.send({ platform: 'codex', draftId: 'eff-codex', cwd: tmp, text: '第一轮' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'completed' && e.runId === sent.runId))).toBe(true)
    expect(sent.sessionId).toMatch(/^thread_fake_/)
    const mid = await svc.setReasoningEffort({ platform: 'codex', draftId: 'eff-codex', cwd: tmp, effort: 'low' })
    expect(mid.ok).toBe(true)
    expect(mid.state.reasoningEffort).toBe('low')
    const sent2 = await svc.send({ platform: 'codex', draftId: 'eff-codex', cwd: tmp, text: '第二轮' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'completed' && e.runId === sent2.runId))).toBe(true)
    const runs = readJsonl(logFile).filter((e) => e.kind === 'run' && e.platform === 'codex')
    const lastRun = runs[runs.length - 1]
    expect((lastRun.turnParams as { effort?: string } | undefined)?.effort).toBe('low')
  })

  it('Claude 原生用量：套餐额度窗口、会话消耗与上下文剩余、运行中实时更新', async () => {
    const { service: svc, events, tmp } = await setup()
    await svc.platforms(true)
    const usage = await svc.getUsage({ platform: 'claude', draftId: 'u-claude', cwd: tmp, refresh: true })
    expect(usage.error).toBeUndefined()
    expect(usage.quota).toMatchObject({ available: true, plan: 'max' })
    expect(usage.quota?.windows.map((w) => w.id)).toEqual(['five_hour', 'seven_day', 'extra_usage'])
    const five = usage.quota!.windows[0]
    expect(five.usedPercent).toBe(42.5)
    expect(five.remainingPercent).toBe(57.5)
    expect(five.resetsAt).toBeGreaterThan(Date.now())
    expect(usage.quota!.windows[2]).toMatchObject({ usedAmount: 12.5, limitAmount: 50, currency: 'USD' })
    expect(usage.session).toMatchObject({
      totalTokens: 2400,
      inputTokens: 1200,
      outputTokens: 300,
      cacheReadTokens: 800,
      cacheWriteTokens: 100,
      contextUsedTokens: 2500,
      contextMaxTokens: 200000,
      contextRemainingTokens: 197500,
    })
    expect(usage.session?.costUsd).toBeCloseTo(0.0123)

    const sent = await svc.send({ platform: 'claude', draftId: 'u-claude', cwd: tmp, text: '统计 [rate-limit]' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'completed' && e.runId === sent.runId))).toBe(true)
    const usageEvents = events.filter((e): e is Extract<AppEvent, { type: 'external:usageChanged' }> =>
      e.type === 'external:usageChanged' && e.platform === 'claude')
    const fiveEvent = usageEvents.find((e) => e.snapshot.quota?.windows.some((w) => w.id === 'five_hour' && w.usedPercent === 85 && w.status === 'warning'))
    expect(fiveEvent).toBeTruthy()
    expect(fiveEvent?.draftId).toBe('u-claude')
    expect(usageEvents.some((e) => (e.snapshot.session?.totalTokens ?? 0) > 0 && (e.snapshot.session?.costUsd ?? 0) > 0)).toBe(true)
  })

  it('Claude 无套餐额度时优雅降级：保留会话消耗并给出说明', async () => {
    const { service: svc, tmp } = await setup({ FAKE_CLI_NO_QUOTA: '1' })
    await svc.platforms(true)
    const usage = await svc.getUsage({ platform: 'claude', draftId: 'u-noquota', cwd: tmp, refresh: true })
    expect(usage.quota).toMatchObject({ available: false, windows: [] })
    expect(usage.quota?.note).toBeTruthy()
    expect(usage.session?.totalTokens).toBe(2400)
    expect(usage.session?.contextUsedTokens).toBe(2500)
  })

  it('Codex 原生用量：套餐额度 + 线程 token / 上下文 + 费用；未登录时降级', async () => {
    const { service: svc, events, tmp } = await setup()
    await svc.platforms(true)
    const sent = await svc.send({ platform: 'codex', draftId: 'cx-usage', cwd: tmp, text: '你好' })
    expect(await waitFor(() => runEvents(events).some((e) => e.type === 'completed' && e.runId === sent.runId))).toBe(true)
    const sid = sent.sessionId!
    const live = events.filter((e): e is Extract<AppEvent, { type: 'external:usageChanged' }> =>
      e.type === 'external:usageChanged' && e.platform === 'codex')
    expect(live.some((e) => e.snapshot.session?.contextUsedTokens === 170 && e.snapshot.quota?.available === true)).toBe(true)

    const usage = await svc.getUsage({ platform: 'codex', sessionId: sid, cwd: tmp, refresh: true })
    expect(usage.quota).toMatchObject({ available: true, plan: 'plus' })
    expect(usage.quota?.windows.map((w) => w.id)).toEqual(['primary', 'secondary'])
    expect(usage.quota?.windows[0]).toMatchObject({ usedPercent: 35, remainingPercent: 65, durationMins: 300 })
    expect(usage.quota?.windows[1]).toMatchObject({ usedPercent: 60, remainingPercent: 40, durationMins: 10080 })
    expect(usage.quota?.credits).toMatchObject({ hasCredits: true, unlimited: false, balance: '12.50' })
    expect(usage.session).toMatchObject({
      totalTokens: 170,
      inputTokens: 70,
      outputTokens: 50,
      cacheReadTokens: 40,
      cacheWriteTokens: 10,
      thinkingTokens: 5,
      contextUsedTokens: 170,
      contextMaxTokens: 200000,
      contextRemainingTokens: 199830,
    })
    expect(usage.session?.costUsd).toBeCloseTo(0.123456)

    await svc.close()
    service = undefined
    const second = await setup({ FAKE_CLI_CODEX_NO_QUOTA: '1' })
    await second.service.platforms(true)
    const s2 = await second.service.send({ platform: 'codex', draftId: 'cx-noquota', cwd: tmp, text: '你好' })
    expect(await waitFor(() => runEvents(second.events).some((e) => e.type === 'completed' && e.runId === s2.runId))).toBe(true)
    const u2 = await second.service.getUsage({ platform: 'codex', sessionId: s2.sessionId!, cwd: tmp, refresh: true })
    expect(u2.quota).toMatchObject({ available: false, windows: [] })
    expect(u2.quota?.note).toContain('未登录')
    expect(u2.session?.totalTokens).toBe(170)
  })

  it('外部会话可归档 / 取消归档并持久化；删除会删源文件并从列表移除', async () => {
    const { service: svc, tmp, root } = await setup()
    const list = await svc.listSessions('claude')
    expect(list.length).toBeGreaterThan(0)
    const target = list[0]
    expect(target.archived).toBeUndefined()

    await svc.setArchived('claude', [target.id], true)
    expect((await svc.listSessions('claude')).find((s) => s.id === target.id)?.archived).toBe(true)
    expect((await svc.refresh('claude')).find((s) => s.id === target.id)?.archived).toBe(true)

    await svc.close()
    service = undefined
    const reopened = new ExternalClientsService({
      rootDir: root,
      configDir: join(root, 'config'),
      homeDir: join(tmp, 'home'),
    })
    service = reopened
    expect((await reopened.listSessions('claude')).find((s) => s.id === target.id)?.archived).toBe(true)

    await reopened.renameSession('claude', target.id, '重命名后的会话')
    expect((await reopened.listSessions('claude')).find((s) => s.id === target.id)?.title).toBe('重命名后的会话')
    expect((await reopened.getSession('claude', target.id)).title).toBe('重命名后的会话')

    await reopened.setArchived('claude', [target.id], false)
    const unarchived = (await reopened.listSessions('claude')).find((s) => s.id === target.id)
    expect(unarchived?.archived).toBeUndefined()
    expect(unarchived?.title).toBe('重命名后的会话')

    const sourcePath = target.sourcePath
    expect(existsSync(sourcePath)).toBe(true)
    await reopened.deleteSessions('claude', [target.id])
    expect(existsSync(sourcePath)).toBe(false)
    expect((await reopened.listSessions('claude')).some((s) => s.id === target.id)).toBe(false)
  })

  it('CLI 协议握手失败时禁用直接控制并在界面信息里给出原因', async () => {
    const { service: svc, tmp } = await setup({ FAKE_CLI_NO_SET_MODEL: '1', FAKE_CLI_NO_PERMISSION: '1', FAKE_CLI_NO_MODELS: '1' })
    const info = (await svc.platforms(true)).find((p) => p.id === 'claude')!
    expect(info.capabilities.setModel).toBe(false)
    expect(info.capabilities.setPermissionMode).toBe(false)
    expect(info.capabilities.setReasoningEffort).toBe(false)
    expect(info.capabilities.modelsList).toBe(false)
    expect(info.modelsAvailable).toBe(false)
    expect(info.permissions.every((p) => !p.supported && p.reason)).toBe(true)
    const r = await svc.setModel({ platform: 'claude', draftId: 'x', cwd: tmp, model: 'fake-model-a' })
    expect(r.ok).toBe(false)
    const p = await svc.setPermissionMode({ platform: 'claude', draftId: 'x', cwd: tmp, mode: 'default' })
    expect(p.ok).toBe(false)
    const e = await svc.setReasoningEffort({ platform: 'claude', draftId: 'x', cwd: tmp, effort: 'high' })
    expect(e.ok).toBe(false)
  })

  it('历史会话控制请求以索引中的真实 cwd 为准，忽略过期/错误 cwd', async () => {
    const { service: svc, claudeData, logFile, tmp } = await setup()
    const realCwd = join(tmp, 'real-project')
    const wrongCwd = join(tmp, 'home')
    mkdirSync(realCwd, { recursive: true })
    const projDir = join(claudeData, 'projects', '-fixture-real')
    mkdirSync(projDir, { recursive: true })
    writeFileSync(join(projDir, 'sess_real_cwd.jsonl'), [
      {
        type: 'user', sessionId: 'sess_real_cwd', cwd: realCwd,
        uuid: 'u1', timestamp: '2026-03-05T01:00:00.000Z',
        message: { role: 'user', content: '真实目录会话' },
      },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n')
    await svc.listSessions('claude')
    const r = await svc.setModel({
      platform: 'claude', sessionId: 'sess_real_cwd', cwd: wrongCwd, model: 'fake-model-b',
    })
    expect(r.ok).toBe(true)
    const invokes = readJsonl(logFile).filter((x) => x.kind === 'invoke' && x.platform === 'claude')
    const sessionInvokes = invokes.filter((x) =>
      Array.isArray(x.argv) && (x.argv as unknown[]).includes('--resume'))
    expect(sessionInvokes.length).toBeGreaterThan(0)
    expect(sessionInvokes.every((x) => String(x.cwd).toLowerCase() === realCwd.toLowerCase())).toBe(true)
    expect(sessionInvokes.some((x) => String(x.cwd).toLowerCase() === wrongCwd.toLowerCase())).toBe(false)
  })
})
