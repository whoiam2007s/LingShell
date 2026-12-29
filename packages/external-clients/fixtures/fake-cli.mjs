#!/usr/bin/env node
// 测试替身 CLI：按真实协议模拟 Claude Code stream-json 控制会话与 Codex app-server JSON-RPC
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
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

function logResponse(entry) {
  if (!responseLog) return
  try {
    mkdirSync(dirname(responseLog), { recursive: true })
    appendFileSync(responseLog, `${JSON.stringify({ ...entry, ts: Date.now() })}\n`)
  } catch { /* ignore */ }
}

function out(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

log({ argv: args, cwd: process.cwd(), kind: 'invoke', platform: args[0] === 'app-server' ? 'codex' : 'claude' })

if (args.includes('--version')) {
  process.stdout.write('0.0.0-fake\n')
  process.exit(0)
}

const NO_MODELS = process.env.FAKE_CLI_NO_MODELS === '1' || process.env.FAKE_CLI_MODELS_FAIL === '1'

function firstLineOf(prompt) {
  return prompt.split('\n').find((l) => l.trim())?.slice(0, 80) ?? ''
}

// ── Claude Code：stream-json 持久进程 ──────────────────────────────
function runClaude() {
  const isProbe = args.includes('--no-session-persistence')
  const resumeIdx = args.indexOf('--resume')
  const resumed = resumeIdx >= 0 ? (args[resumeIdx + 1] ?? '') : ''
  const sessionId = resumed || process.env.FAKE_CLI_SESSION_ID || `sess_fake_${process.pid}`
  let model = 'fake-model-a'
  let permissionMode = 'default'
  let effortLevel = process.env.FAKE_CLI_EFFORT ?? 'high'
  let totalCost = 0.0123
  let controlSeq = 0
  let msgSeq = 0
  let active = false
  let sleeping = false
  const pendingControlResponses = new Map()

  const models = () => {
    if (NO_MODELS) return []
    const efforts = { supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportsThinkingOff: false }
    return [
      { value: 'fake-model-a', resolvedModel: 'fake-model-a', displayName: 'Fake Model A', description: '测试模型 A', isDefault: true, ...efforts },
      { value: 'fake-model-b', resolvedModel: 'fake-model-b', displayName: 'Fake Model B', description: '测试模型 B', ...efforts },
    ]
  }

  const respondControl = (requestId, payload) => {
    out({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response: payload } })
  }
  const respondControlError = (requestId, error) => {
    out({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error } })
  }

  const requestFromHost = (subtype, extra = {}) => {
    const requestId = `host_${process.pid}_${++controlSeq}`
    out({ type: 'control_request', request_id: requestId, request: { subtype, ...extra } })
    return { requestId, promise: new Promise((resolve) => pendingControlResponses.set(requestId, resolve)) }
  }

  const emitTextDelta = (msgId, index, text) => {
    out({ type: 'stream_event', event: { type: 'content_block_delta', index, delta: { type: 'text_delta', text } } })
  }
  const emitThinkingDelta = (msgId, index, text) => {
    out({ type: 'stream_event', event: { type: 'content_block_delta', index, delta: { type: 'thinking_delta', text } } })
  }
  const emitMessageStart = (msgId) => {
    out({ type: 'stream_event', event: { type: 'message_start', message: { id: msgId } } })
  }
  const finishSuccess = (text) => {
    active = false
    sleeping = false
    totalCost = Math.round((totalCost + 0.001) * 1e6) / 1e6
    out({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: text,
      session_id: sessionId,
      total_cost_usd: totalCost,
      modelUsage: {
        [model]: {
          inputTokens: 120,
          outputTokens: 30,
          thinkingTokens: 5,
          cacheReadInputTokens: 40,
          cacheCreationInputTokens: 10,
          costUSD: totalCost,
          contextWindow: 200000,
        },
      },
      usage: { input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 40, cache_creation_input_tokens: 10 },
    })
  }

  async function runPrompt(prompt) {
    active = true
    out({ type: 'system', subtype: 'init', session_id: sessionId, cwd: process.cwd(), model, permissionMode, tools: ['Bash', 'Read', 'Edit'] })
    if (prompt.includes('[fail]')) {
      active = false
      out({ type: 'result', subtype: 'error', is_error: true, result: 'fake cli failed', session_id: sessionId })
      return
    }
    const msgId = `msg_${++msgSeq}`
    if (prompt.includes('[sleep]')) {
      sleeping = true
      emitMessageStart(msgId)
      emitTextDelta(msgId, 1, '开始长时间任务…\n')
      return
    }
    if (prompt.includes('[ask-permission]')) {
      emitMessageStart(msgId)
      const { requestId, promise } = requestFromHost('can_use_tool', {
        tool_name: 'Bash',
        input: { command: 'rm -rf /tmp/fake-target' },
        permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'rm -rf /tmp/fake-target' }] }],
        description: '需要你确认后才会执行',
      })
      const result = await promise
      logResponse({ interactionId: `claude:${requestId}`, platform: 'claude', result })
      emitTextDelta(msgId, 1, `权限结果：${result?.behavior ?? 'unknown'}\n`)
      finishSuccess(`权限结果：${result?.behavior ?? 'unknown'}`)
      return
    }
    if (prompt.includes('[ask-question]')) {
      emitMessageStart(msgId)
      const { requestId, promise } = requestFromHost('can_use_tool', {
        tool_name: 'AskUserQuestion',
        input: {
          questions: [{
            question: '要部署到哪个环境？',
            header: '部署环境',
            options: [
              { label: 'staging', description: '测试环境' },
              { label: 'prod', description: '生产环境' },
            ],
            multiSelect: false,
          }],
        },
      })
      const result = await promise
      logResponse({ interactionId: `claude:${requestId}`, platform: 'claude', result })
      const answers = result?.updatedInput?.answers ?? {}
      emitTextDelta(msgId, 1, `答案：${JSON.stringify(answers)}\n`)
      finishSuccess(`答案：${JSON.stringify(answers)}`)
      return
    }
    if (prompt.includes('[ask-plan]')) {
      emitMessageStart(msgId)
      const { requestId, promise } = requestFromHost('can_use_tool', {
        tool_name: 'ExitPlanMode',
        input: { plan: '1. 检查文件\n2. 更新配置' },
      })
      const result = await promise
      logResponse({ interactionId: `claude:${requestId}`, platform: 'claude', result })
      const outcome = result?.behavior === 'allow' ? 'approve' : 'deny'
      emitTextDelta(msgId, 1, `计划结果：${outcome}\n`)
      finishSuccess(`计划结果：${outcome}`)
      return
    }
    if (prompt.includes('[subagent-async]')) {
      emitMessageStart(msgId)
      const subToolId = 'toolu_sub_async'
      const subInput = { description: '查询合肥今日天气', prompt: '查天气', subagent_type: 'general-purpose', run_in_background: true }
      out({
        type: 'assistant',
        message: {
          id: msgId,
          role: 'assistant',
          model,
          content: [{ type: 'tool_use', id: subToolId, name: 'Agent', input: subInput }],
        },
      })
      out({
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: subToolId, content: 'Async agent launched' }],
        },
        tool_use_result: {
          isAsync: true,
          status: 'async_launched',
          agentId: 'agent_async',
          description: subInput.description,
          prompt: subInput.prompt,
        },
      })
      out({
        type: 'assistant',
        parent_tool_use_id: subToolId,
        message: {
          id: 'msg_sub_async_1',
          role: 'assistant',
          model,
          content: [{ type: 'text', text: '子代理正在后台检查联网能力' }],
        },
      })
      out({
        type: 'user',
        origin: { kind: 'task-notification', producer: 'session-task' },
        message: {
          role: 'user',
          content: [
            '<task-notification>',
            '<task-id>agent_async</task-id>',
            `<tool-use-id>${subToolId}</tool-use-id>`,
            '<status>completed</status>',
            '<summary>Agent "查询合肥今日天气" finished</summary>',
            '<result>暂时无法联网获取天气。</result>',
            '<usage><subagent_tokens>200</subagent_tokens><tool_uses>3</tool_uses><duration_ms>2000</duration_ms></usage>',
            '</task-notification>',
          ].join('\n'),
        },
      })
      out({
        type: 'assistant',
        message: {
          id: 'msg_final_sub_async',
          role: 'assistant',
          model,
          content: [{ type: 'text', text: '后台子代理已反馈结果' }],
        },
      })
      finishSuccess('后台子代理已反馈结果')
      return
    }
    if (prompt.includes('[subagent]')) {
      emitMessageStart(msgId)
      const subToolId = 'toolu_sub_1'
      const subInput = { description: '检查目录', prompt: '统计目录大小', subagent_type: 'Explore' }
      out({
        type: 'system',
        subtype: 'task_started',
        tool_use_id: subToolId,
        description: subInput.description,
        subagent_type: subInput.subagent_type,
        prompt: subInput.prompt,
      })
      out({
        type: 'assistant',
        message: {
          id: msgId,
          role: 'assistant',
          model,
          content: [{ type: 'tool_use', id: subToolId, name: 'Agent', input: subInput }],
        },
      })
      out({
        type: 'stream_event',
        parent_tool_use_id: subToolId,
        event: { type: 'message_start', message: { id: 'msg_sub_1' } },
      })
      out({
        type: 'stream_event',
        parent_tool_use_id: subToolId,
        event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '子代理处理中' } },
      })
      out({
        type: 'assistant',
        parent_tool_use_id: subToolId,
        message: {
          id: 'msg_sub_1',
          role: 'assistant',
          model,
          content: [{ type: 'text', text: '子代理处理中' }],
        },
      })
      out({
        type: 'assistant',
        parent_tool_use_id: subToolId,
        message: {
          id: 'msg_sub_2',
          role: 'assistant',
          model,
          content: [{ type: 'tool_use', id: 'toolu_child_1', name: 'Bash', input: { command: 'du -sh' } }],
        },
      })
      out({
        type: 'user',
        parent_tool_use_id: subToolId,
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_child_1', content: '12M' }],
        },
      })
      out({
        type: 'system',
        subtype: 'task_notification',
        tool_use_id: subToolId,
        status: 'completed',
        summary: '目录共 12M',
        usage: { total_tokens: 100, tool_uses: 1, duration_ms: 1200 },
      })
      out({
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: subToolId, content: '子代理完成' }],
        },
        tool_use_result: {
          status: 'completed',
          agentId: 'a1',
          content: [{ type: 'text', text: '子代理完成' }],
          totalDurationMs: 1200,
          totalTokens: 100,
          totalToolUseCount: 1,
        },
      })
      out({
        type: 'assistant',
        message: {
          id: 'msg_final_sub',
          role: 'assistant',
          model,
          content: [{ type: 'text', text: '子代理已完成检查' }],
        },
      })
      finishSuccess('子代理已完成检查')
      return
    }
    if (prompt.includes('[rate-limit]')) {
      out({
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'allowed_warning',
          resetsAt: Math.floor((Date.now() + 3600_000) / 1000),
          rateLimitType: 'five_hour',
          utilization: 85,
        },
      })
    }
    const answerText = `收到：${firstLineOf(prompt)}`
    emitMessageStart(msgId)
    emitThinkingDelta(msgId, 0, '先看一下当前请求。')
    emitTextDelta(msgId, 1, answerText)
    out({
      type: 'assistant',
      message: {
        id: msgId,
        role: 'assistant',
        model,
        content: [
          { type: 'thinking', thinking: '先看一下当前请求。' },
          { type: 'text', text: answerText },
        ],
      },
    })
    finishSuccess(answerText)
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on('line', (line) => {
    if (!line.trim()) return
    let j
    try { j = JSON.parse(line) } catch { return }
    if (j.type === 'control_response') {
      const rid = j.response?.request_id
      const resolve = pendingControlResponses.get(rid)
      if (resolve) {
        pendingControlResponses.delete(rid)
        resolve(j.response?.subtype === 'success' ? j.response.response : { error: j.response?.error })
      }
      return
    }
    if (j.type === 'control_request') {
      const requestId = j.request_id
      const request = j.request ?? {}
      if (request.subtype === 'initialize') {
        if (isProbe) log({ kind: 'probe', platform: 'claude' })
        respondControl(requestId, {
          commands: [],
          agents: [],
          models: models(),
          current_permission_mode: permissionMode,
          capabilities: { send: true, resume: true, interactions: true },
        })
        return
      }
      if (request.subtype === 'set_model') {
        log({ kind: 'control', platform: 'claude', key: 'model', value: request.model })
        if (process.env.FAKE_CLI_CONTROL_FAIL === '1') {
          respondControlError(requestId, 'control failed')
          return
        }
        model = request.model || 'fake-model-a'
        const resolved = model === 'default' ? 'fake-model-a' : model
        respondControl(requestId, { model: resolved })
        return
      }
      if (request.subtype === 'set_permission_mode') {
        log({ kind: 'control', platform: 'claude', key: 'permissionMode', value: request.mode })
        if (process.env.FAKE_CLI_CONTROL_FAIL === '1') {
          respondControlError(requestId, 'control failed')
          return
        }
        permissionMode = request.mode || 'default'
        respondControl(requestId, { mode: permissionMode })
        out({ type: 'system', subtype: 'status', permissionMode })
        return
      }
      if (request.subtype === 'apply_flag_settings') {
        const effort = request.settings?.effortLevel
        log({ kind: 'control', platform: 'claude', key: 'reasoningEffort', value: effort })
        if (process.env.FAKE_CLI_CONTROL_FAIL === '1') {
          respondControlError(requestId, 'control failed')
          return
        }
        if (typeof effort !== 'string' || !effort) {
          respondControlError(requestId, 'missing effortLevel')
          return
        }
        effortLevel = effort
        respondControl(requestId, {})
        return
      }
      if (request.subtype === 'get_settings') {
        respondControl(requestId, {
          applied: { effort: effortLevel },
          effective: { effortLevel },
        })
        return
      }
      if (request.subtype === 'get_usage') {
        const noQuota = process.env.FAKE_CLI_NO_QUOTA === '1'
        const resetAt = (ms) => new Date(Date.now() + ms).toISOString()
        respondControl(requestId, {
          session: {
            total_cost_usd: totalCost,
            total_api_duration_ms: 1200,
            total_duration_ms: 2300,
            total_lines_added: 3,
            total_lines_removed: 1,
            model_usage: {
              [model]: {
                inputTokens: 1200,
                outputTokens: 300,
                thinkingTokens: 50,
                cacheReadInputTokens: 800,
                cacheCreationInputTokens: 100,
                costUSD: totalCost,
                contextWindow: 200000,
              },
            },
          },
          subscription_type: noQuota ? null : 'max',
          rate_limits_available: !noQuota,
          rate_limits: noQuota
            ? null
            : {
                five_hour: { utilization: 42, utilization_precise: 42.5, resets_at: resetAt(3600_000) },
                seven_day: { utilization: 18, resets_at: resetAt(3 * 86400_000) },
                extra_usage: { is_enabled: true, monthly_limit: 50, used_credits: 12.5, utilization: 25, currency: 'USD' },
              },
        })
        return
      }
      if (request.subtype === 'get_context_usage') {
        respondControl(requestId, {
          totalTokens: 2500,
          maxTokens: 200000,
          rawMaxTokens: 200000,
          percentage: 1.25,
          categories: [],
          gridRows: [],
        })
        return
      }
      if (request.subtype === 'interrupt') {
        respondControl(requestId, {})
        sleeping = false
        active = false
        return
      }
      respondControlError(requestId, `unsupported control request: ${request.subtype}`)
      return
    }
    if (j.type === 'user') {
      if (isProbe) return
      const content = j.message?.content
      const prompt = Array.isArray(content)
        ? content.map((b) => (b?.type === 'text' ? b.text ?? '' : '')).join('')
        : String(content ?? '')
      log({ kind: 'run', platform: 'claude', argv: args, prompt, sessionId, cwd: process.cwd() })
      void runPrompt(prompt)
    }
  })
}

// ── Codex：app-server JSON-RPC 持久进程 ────────────────────────────
function runCodex() {
  const threads = new Map()
  let threadSeq = 0
  let turnSeq = 0
  let serverSeq = 0
  const pendingServer = new Map()
  const timers = new Map()

  const models = () => {
    if (NO_MODELS) return []
    const efforts = [
      { reasoningEffort: 'low', description: '更快' },
      { reasoningEffort: 'medium', description: '平衡' },
      { reasoningEffort: 'high', description: '更深入' },
    ]
    return [
      { id: 'fake-model-a', model: 'fake-model-a', displayName: 'Fake Model A', description: '测试模型 A', hidden: false, isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: efforts },
      { id: 'fake-model-b', model: 'fake-model-b', displayName: 'Fake Model B', description: '测试模型 B', hidden: false, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: efforts },
    ]
  }
  const sandboxObj = (sandbox) => {
    if (sandbox === 'workspace-write') return { type: 'workspaceWrite', networkAccess: false }
    if (sandbox === 'danger-full-access') return { type: 'dangerFullAccess' }
    return { type: 'readOnly', networkAccess: false }
  }
  const rateLimitsSnapshot = () => ({
    planType: 'plus',
    limitId: 'codex',
    limitName: 'Codex',
    primary: { usedPercent: 35, windowDurationMins: 300, resetsAt: Math.floor((Date.now() + 18000_000) / 1000) },
    secondary: { usedPercent: 60, windowDurationMins: 10080, resetsAt: Math.floor((Date.now() + 4 * 86400_000) / 1000) },
    credits: { hasCredits: true, unlimited: false, balance: '12.50' },
  })
  const defaultThread = (threadId, cwd = process.cwd()) => ({
    id: threadId,
    cwd,
    model: 'fake-model-a',
    reasoningEffort: null,
    approvalPolicy: 'untrusted',
    sandbox: 'read-only',
    activeTurnId: null,
    interrupted: false,
    timers: [],
    tokens: {
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: 0,
      totalTokens: 0,
    },
  })
  const threadOf = (threadId) => threads.get(threadId) ?? defaultThread(threadId)
  const sendRpcResult = (id, result) => out({ jsonrpc: '2.0', id, result })
  const sendRpcError = (id, message) => out({ jsonrpc: '2.0', id, error: { code: -32000, message } })
  const notify = (method, params) => out({ jsonrpc: '2.0', method, params })
  const requestClient = (method, params) => {
    const id = `srv_${process.pid}_${++serverSeq}`
    out({ jsonrpc: '2.0', id, method, params })
    return new Promise((resolve) => pendingServer.set(String(id), resolve))
  }
  const clearThreadTimers = (thread) => {
    for (const t of thread.timers) clearTimeout(t)
    thread.timers = []
  }
  const completeTurn = (thread, turnId, status, error) => {
    thread.activeTurnId = null
    if (status === 'completed' || status === 'failed') {
      const last = {
        inputTokens: 120,
        cachedInputTokens: 40,
        cacheWriteInputTokens: 10,
        outputTokens: 50,
        reasoningOutputTokens: 5,
        totalTokens: 170,
      }
      for (const key of Object.keys(last)) thread.tokens[key] += last[key]
      notify('thread/tokenUsage/updated', {
        threadId: thread.id,
        turnId,
        tokenUsage: { last, total: thread.tokens, modelContextWindow: 200000 },
      })
      if (process.env.FAKE_CLI_CODEX_NO_QUOTA !== '1') {
        notify('account/rateLimits/updated', { rateLimits: rateLimitsSnapshot() })
      }
    }
    notify('turn/completed', {
      threadId: thread.id,
      turn: { id: turnId, status, ...(error ? { error: { message: error } } : {}) },
    })
  }

  async function simulateTurn(thread, turnId, prompt) {
    if (thread.interrupted) return
    if (prompt.includes('[fail]')) {
      completeTurn(thread, turnId, 'failed', 'fake codex failed')
      return
    }
    if (prompt.includes('[sleep]')) {
      notify('item/agentMessage/delta', { threadId: thread.id, turnId, itemId: 'msg_sleep', delta: '开始长时间任务…\n' })
      return
    }
    if (prompt.includes('[ask-permission]')) {
      const res = await requestClient('item/commandExecution/requestApproval', {
        itemId: 'cmd_1',
        startedAtMs: Date.now(),
        threadId: thread.id,
        turnId,
        command: 'rm -rf /tmp/fake-target',
        cwd: thread.cwd,
        reason: '需要你确认后才会执行',
      })
      if (thread.interrupted) return
      const decision = res?.decision ?? 'decline'
      notify('item/agentMessage/delta', { threadId: thread.id, turnId, itemId: 'msg_1', delta: `权限结果：${decision}` })
      notify('item/completed', { threadId: thread.id, turnId, item: { id: 'msg_1', type: 'agentMessage', text: `权限结果：${decision}` } })
      completeTurn(thread, turnId, 'completed')
      return
    }
    if (prompt.includes('[ask-question]')) {
      const res = await requestClient('item/tool/requestUserInput', {
        isBlocking: true,
        itemId: 'q_1',
        threadId: thread.id,
        turnId,
        questions: [{
          id: 'env',
          header: '部署环境',
          question: '要部署到哪个环境？',
          options: [
            { label: 'staging', description: '测试环境' },
            { label: 'prod', description: '生产环境' },
          ],
          isOther: true,
        }],
      })
      if (thread.interrupted) return
      const answers = res?.answers ?? {}
      const text = `答案：${JSON.stringify(answers)}`
      notify('item/agentMessage/delta', { threadId: thread.id, turnId, itemId: 'msg_1', delta: text })
      notify('item/completed', { threadId: thread.id, turnId, item: { id: 'msg_1', type: 'agentMessage', text } })
      completeTurn(thread, turnId, 'completed')
      return
    }
    const text = `收到：${firstLineOf(prompt)}`
    notify('item/agentMessage/delta', { threadId: thread.id, turnId, itemId: 'msg_1', delta: text })
    notify('item/completed', { threadId: thread.id, turnId, item: { id: 'msg_1', type: 'agentMessage', text } })
    completeTurn(thread, turnId, 'completed')
  }

  const handleRequest = (id, method, params) => {
    if (method === 'initialize') {
      log({ kind: 'probe', platform: 'codex' })
      sendRpcResult(id, { userAgent: 'fake-codex/0.0.0', codexHome: process.cwd(), platformFamily: 'windows', platformOs: 'windows' })
      return
    }
    if (method === 'model/list') {
      sendRpcResult(id, { data: models(), nextCursor: null })
      return
    }
    if (method === 'thread/start') {
      const threadId = `thread_fake_${++threadSeq}`
      const t = defaultThread(threadId, params?.cwd ?? process.cwd())
      t.model = params?.model || 'fake-model-a'
      const cfgEffort = params?.config?.model_reasoning_effort
      if (typeof cfgEffort === 'string' && cfgEffort) {
        t.reasoningEffort = cfgEffort
        log({ kind: 'control', platform: 'codex', key: 'reasoningEffort', value: cfgEffort })
      }
      t.approvalPolicy = params?.approvalPolicy || 'untrusted'
      t.sandbox = params?.sandbox || 'read-only'
      threads.set(threadId, t)
      if (params?.model) log({ kind: 'control', platform: 'codex', key: 'model', value: params.model })
      if (params?.approvalPolicy || params?.sandbox) {
        log({ kind: 'control', platform: 'codex', key: 'permissionMode', value: `${t.approvalPolicy}/${t.sandbox}` })
      }
      log({ kind: 'threadStart', platform: 'codex', threadId, params })
      sendRpcResult(id, {
        thread: { id: threadId, path: null, model: t.model, cwd: t.cwd },
        model: t.model,
        reasoningEffort: t.reasoningEffort,
        approvalPolicy: t.approvalPolicy,
        sandbox: sandboxObj(t.sandbox),
      })
      return
    }
    if (method === 'thread/resume') {
      const threadId = params?.threadId
      let t = threads.get(threadId)
      if (!t) {
        t = defaultThread(threadId, params?.cwd ?? process.cwd())
        threads.set(threadId, t)
      }
      if (params?.model) {
        t.model = params.model
        log({ kind: 'control', platform: 'codex', key: 'model', value: params.model })
      }
      if (params?.config?.model_reasoning_effort) {
        t.reasoningEffort = params.config.model_reasoning_effort
        log({ kind: 'control', platform: 'codex', key: 'reasoningEffort', value: t.reasoningEffort })
      }
      if (params?.approvalPolicy) t.approvalPolicy = params.approvalPolicy
      if (params?.sandbox) t.sandbox = params.sandbox
      if (params?.approvalPolicy || params?.sandbox) {
        log({ kind: 'control', platform: 'codex', key: 'permissionMode', value: `${t.approvalPolicy}/${t.sandbox}` })
      }
      log({ kind: 'resume', platform: 'codex', threadId, params })
      sendRpcResult(id, {
        thread: { id: t.id, path: null, model: t.model, cwd: t.cwd },
        model: t.model,
        reasoningEffort: t.reasoningEffort,
        approvalPolicy: t.approvalPolicy,
        sandbox: sandboxObj(t.sandbox),
      })
      return
    }
    if (method === 'turn/start') {
      const threadId = params?.threadId
      const t = threadOf(threadId)
      threads.set(threadId, t)
      if (params?.model) {
        t.model = params.model
        log({ kind: 'control', platform: 'codex', key: 'model', value: params.model })
      }
      if (params?.effort) {
        t.reasoningEffort = params.effort
        log({ kind: 'control', platform: 'codex', key: 'reasoningEffort', value: params.effort })
      }
      if (params?.approvalPolicy) t.approvalPolicy = params.approvalPolicy
      if (params?.sandboxPolicy) {
        const type = params.sandboxPolicy?.type
        t.sandbox = type === 'workspaceWrite' ? 'workspace-write' : type === 'dangerFullAccess' ? 'danger-full-access' : 'read-only'
      }
      if (params?.approvalPolicy || params?.sandboxPolicy) {
        log({ kind: 'control', platform: 'codex', key: 'permissionMode', value: `${t.approvalPolicy}/${t.sandbox}` })
      }
      const prompt = Array.isArray(params?.input)
        ? params.input.map((p) => (p?.type === 'text' ? p.text ?? '' : '')).join('')
        : ''
      const turnId = `turn_${++turnSeq}`
      t.activeTurnId = turnId
      t.interrupted = false
      log({ kind: 'run', platform: 'codex', argv: args, prompt, sessionId: threadId, threadId, turnParams: params })
      sendRpcResult(id, { turn: { id: turnId, status: 'inProgress' } })
      const timer = setTimeout(() => { void simulateTurn(t, turnId, prompt) }, 5)
      t.timers.push(timer)
      return
    }
    if (method === 'account/read') {
      const noAuth = process.env.FAKE_CLI_CODEX_NO_QUOTA === '1'
      sendRpcResult(id, {
        account: noAuth ? null : { type: 'chatgpt', email: 'fake@example.com', planType: 'plus' },
        requiresOpenaiAuth: noAuth,
        userId: noAuth ? null : 'user_fake',
      })
      return
    }
    if (method === 'account/rateLimits/read') {
      if (process.env.FAKE_CLI_CODEX_NO_QUOTA === '1') {
        sendRpcError(id, 'codex account authentication required to read rate limits')
        return
      }
      sendRpcResult(id, { rateLimits: rateLimitsSnapshot(), rateLimitsByLimitId: null, ordinaryUsageAllowed: true })
      return
    }
    if (method === 'account/usage/read') {
      if (process.env.FAKE_CLI_CODEX_NO_QUOTA === '1') {
        sendRpcError(id, 'codex account authentication required to read usage')
        return
      }
      sendRpcResult(id, {
        summary: 'fake usage summary',
        threadUsage: {
          threadId: params?.threadId ?? null,
          nativeUsageUsdMicros: 123456,
          estimatedUsageCreditsMicros: 123456,
          groups: [{ inputTokens: 300, cachedInputTokens: 100, outputTokens: 80, totalTokens: 480 }],
        },
      })
      return
    }
    if (method === 'turn/interrupt') {
      const t = threads.get(params?.threadId)
      sendRpcResult(id, {})
      if (t) {
        t.interrupted = true
        clearThreadTimers(t)
        const turnId = params?.turnId ?? t.activeTurnId
        if (turnId) completeTurn(t, turnId, 'interrupted')
      }
      return
    }
    sendRpcError(id, `unknown method: ${method}`)
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on('line', (line) => {
    if (!line.trim()) return
    let j
    try { j = JSON.parse(line) } catch { return }
    if (j.method) {
      handleRequest(j.id, j.method, j.params ?? {})
      return
    }
    if (j.id !== undefined) {
      const key = String(j.id)
      const resolve = pendingServer.get(key)
      if (resolve) {
        pendingServer.delete(key)
        const result = j.error ? { error: j.error } : (j.result ?? null)
        logResponse({ interactionId: `codex:${key}`, platform: 'codex', result })
        resolve(result)
      }
    }
  })
}

if (args[0] === 'app-server') {
  runCodex()
} else if (args.includes('--output-format') && args.includes('stream-json')) {
  runClaude()
} else {
  process.stderr.write(`unsupported fake cli args: ${args.join(' ')}\n`)
  process.exit(2)
}
