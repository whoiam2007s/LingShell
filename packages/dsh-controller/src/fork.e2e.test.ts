// 端到端：真实 DshController + 真实 dsh 运行时 + 本地假模型（OpenAI 兼容，回「答:<最后一条用户消息>」），验证
//  - fork：从第 1 条消息之前分叉 = 新的空会话（标题「原标题 · 2」、工作目录照搬），发改后的内容，请求里没有原会话的内容；
//  - fork：从第 2 条消息之前分叉 = 继承第 1 轮，回放给界面；
//  - regenerate：原地重跑最后一轮——前面的轮不变，请求里第 2 条消息只出现一次；
//  - 重启（新控制器读同一目录）后原会话、分叉会话都能恢复并回放。
// 需要 zstd（Node ≥22.15 / Electron 的 Node），没有就跳过，手动跑法见 providers.e2e.test.ts。
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, type Server } from 'node:http'
import * as zlib from 'node:zlib'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentEvent, SessionMeta } from '@lingshell/shared'
import type { DshController, DshControllerConfig } from './DshController.js'

const textOf = (c: any): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b: any) => b?.text ?? '').join('') : '')
// 请求里用户说的话（去掉 dsh 注入的 runtime-context 等非用户消息：只认我们发的「问」字开头）
const askedIn = (body: any): string[] => body.messages.filter((m: any) => m.role === 'user').map((m: any) => textOf(m.content).replace(/<context[\s\S]*?<\/context>/g, '').trim()).filter((t: string) => t.startsWith('问'))

function fake(reqs: any[]): Server {
  return createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      if (!req.url?.endsWith('/chat/completions')) { res.writeHead(404); return res.end() }
      const body = JSON.parse(raw || '{}')
      reqs.push(body)
      const last = askedIn(body).at(-1) ?? ''
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const chunk = (delta: any, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
      // 标题生成是一次性调用：返回固定短标题（其余对话照旧回「答:<最后一条用户消息>」）
      const titleReq = JSON.stringify(body).includes('会话标题生成器')
      chunk({ role: 'assistant', content: titleReq ? '模型标题' : `答:${last}` })
      chunk({}, 'stop')
      res.end('data: [DONE]\n\n')
    })
  })
}

const hasZstd = typeof (zlib as any).zstdCompressSync === 'function'

describe.skipIf(!hasZstd)('对话分叉 / 重新生成端到端', () => {
  const reqs: any[] = []
  const srv = fake(reqs)
  const store = new Map<string, SessionMeta>()
  const events: AgentEvent[] = []
  const dir = mkdtempSync(join(tmpdir(), 'dsh-fork-'))
  let base = ''
  let ctrl: DshController
  let sid = ''
  let ids: string[] = []   // 原会话两条用户消息的 id

  const make = async () => {
    const cfg: DshControllerConfig = {
      baseDir: dir,
      terminals: { list: () => [], readSnapshot: () => '', execCapture: async () => ({ output: '', exitCode: 0 }) } as any,
      resolveHostKey: () => 'local', decide: () => ({ kind: 'allow' }), grant: () => {}, audit: () => {},
      requestApproval: async () => ({ decision: 'allow' }),
      resolveSettings: () => ({ profileId: 'p', provider: 'openai-compatible', model: 'fake', apiKey: 'sk-a', baseUrl: base }),
      sessionStore: { upsert: (m) => { store.set(m.id, m) }, remove: (id) => { store.delete(id) }, list: () => [...store.values()], touch: () => {} },
    }
    const c = new (await import('./DshController.js')).DshController(cfg)
    c.onEvent((e) => events.push(e))
    return c
  }
  const waitTurn = (s: string) => new Promise<void>((resolve, reject) => {
    const off = ctrl.onEvent((e) => {
      if (!('sessionId' in e) || e.sessionId !== s) return
      if (e.type === 'agent:turnCompleted') { off(); resolve() }
      if (e.type === 'agent:turnFailed') { off(); reject(new Error(e.error)) }
    })
  })
  const runTurn = async (s: string, text: string) => { const w = waitTurn(s); await ctrl.sendTurn(s, text); await w }
  // 分叉 / 续写标题在后台生成：轮询到标题从初始值更新（最多 5 秒）
  const waitTitleChanged = async (id: string, before: string): Promise<string> => {
    for (let i = 0; i < 200; i++) {
      const t = store.get(id)?.title
      if (t && t !== before) return t
      await new Promise((r) => setTimeout(r, 25))
    }
    return store.get(id)?.title ?? before
  }
  // 某会话收到的消息（user_message / 完成的 agent_message），按顺序
  const msgsOf = (s: string, evs = events) => evs
    .filter((e): e is Extract<AgentEvent, { type: 'agent:itemUpdated' }> => e.type === 'agent:itemUpdated' && e.sessionId === s && (e.kind === 'user_message' || (e.kind === 'agent_message' && e.status === 'completed')))
    .map((e) => `${e.kind === 'user_message' ? 'U' : 'A'}:${e.text}`)

  beforeAll(async () => {
    base = await new Promise<string>((r) => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(srv.address() as any).port}/v1`)))
    ctrl = await make()
    const s = await ctrl.createSession({ title: '排查' })
    sid = s.id
    await ctrl.setWorkDir(sid, dir)
    await runTurn(sid, '问一')
    await runTurn(sid, '问二')
    ids = events.filter((e) => e.type === 'agent:itemUpdated' && e.kind === 'user_message' && e.sessionId === sid).map((e: any) => e.itemId)
    // 源会话归属某个项目：分叉出来的新会话要继承它
    store.set(sid, { ...store.get(sid)!, projectId: 'prj_fork' })
  }, 60_000)
  afterAll(async () => {
    await ctrl.stopAll()
    srv.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('原会话有两轮', () => {
    expect(ids).toHaveLength(2)
    expect(msgsOf(sid)).toEqual(['U:问一', 'A:答:问一', 'U:问二', 'A:答:问二'])
  })

  it('新会话首条消息：按需求生成标题；用户已改名就不覆盖', async () => {
    const s = await ctrl.createSession({ title: '新会话' })
    await expect(ctrl.autoTitle(s.id, '帮我排查 nginx 502')).resolves.toBe('模型标题')
    expect(store.get(s.id)?.title).toBe('模型标题')
    ctrl.renameSession(s.id, '我自己起的')
    await expect(ctrl.autoTitle(s.id, '别的需求')).resolves.toBeUndefined()
    expect(store.get(s.id)?.title).toBe('我自己起的')
  }, 60_000)

  it('从第 1 条之前分叉：新的空会话，发改后的内容不带原会话内容', async () => {
    events.length = 0
    const r = await ctrl.forkSession(sid, ids[0], 'fork')
    expect(r.text).toBe('问一')
    expect(r.session.id).not.toBe(sid)
    const m = store.get(r.session.id)!
    expect(m.title).toBe('排查 · 2')   // 新命名：原标题 · 第几个分支（不再追加（分叉））
    expect(m.workDir).toBe(dir)
    expect(m.projectId).toBe('prj_fork')
    expect(msgsOf(r.session.id)).toEqual([])
    reqs.length = 0
    await runTurn(r.session.id, '问一改')
    expect(askedIn(reqs[0])).toEqual(['问一改'])
    expect(msgsOf(r.session.id)).toEqual(['U:问一改', 'A:答:问一改'])
  }, 60_000)

  let fork2 = ''
  it('从第 2 条之前分叉：摘要 + 最近几轮（只读展示）一起带过去', async () => {
    events.length = 0
    const r = await ctrl.forkSession(sid, ids[1], 'fork')
    fork2 = r.session.id
    expect(r.text).toBe('问二')
    expect(store.get(fork2)!.projectId).toBe('prj_fork')
    // 标题按最新摘要后台生成（不阻塞分叉返回），生成后发事件让界面刷新
    expect(await waitTitleChanged(fork2, r.session.title)).toBe('模型标题')
    expect(events.some((e) => e.type === 'agent:sessionTitle' && e.sessionId === fork2 && e.title === '模型标题')).toBe(true)
    // 最近几轮不再拷真事件（长会话里拷种子会被 dsh 拒收，新会话直接空白），改成 meta 上的只读展示
    expect(msgsOf(fork2)).toEqual([])
    expect(store.get(fork2)!.forkPreview).toEqual([{ role: 'user', text: '问一' }, { role: 'ai', text: '答:问一' }])
    expect(r.digest).toBe('')                              // 摘要记在 meta 上，界面不再拼一遍
    // 从 AI 回复分叉：这一轮也要带上（用户反馈「丢了最新的一轮」）
    const r2 = await ctrl.forkSession(sid, ids[1], 'fork', { includeTurn: true })
    await waitTitleChanged(r2.session.id, r2.session.title)
    expect(store.get(r2.session.id)!.forkPreview).toEqual([
      { role: 'user', text: '问一' }, { role: 'ai', text: '答:问一' },
      { role: 'user', text: '问二' }, { role: 'ai', text: '答:问二' },
    ])
    reqs.length = 0
    await runTurn(fork2, '问三')
    expect(askedIn(reqs[0])).toEqual(['问三'])             // 历史不在事件里：模型靠下面那份摘要
    // 摘要以 <context type="session"> 块随第一条消息发出去，且用的是模型生成的摘要 ——
    // 本地兜底会以【上一会话的压缩摘要】开头，不应出现
    const body = JSON.stringify(reqs[0])
    expect(body).toContain('上一会话摘要')   // 摘要作为上下文块挂在这条消息上（JSON 里会转义引号，所以按名字断言）
    // 最近几轮原文也一起带给模型（只给界面看气泡的话，模型还得重新翻一遍）
    expect(body).toContain('【上一会话最近几轮原文】')
    expect(body).toContain('答:问一')
    expect(body).not.toContain('【上一会话的压缩摘要】')
  }, 60_000)

  it('重新生成最后一轮：前面不变，最后一条只问一次', async () => {
    events.length = 0
    reqs.length = 0
    const w = waitTurn(sid)
    const r = await ctrl.forkSession(sid, ids[1], 'regenerate')
    await w
    expect(r.session.id).toBe(sid)
    expect(askedIn(reqs[0])).toEqual(['问一', '问二'])
    expect(msgsOf(sid)).toEqual(['U:问一', 'A:答:问一', 'U:问二', 'A:答:问二'])
    expect(store.get(sid)!.dshId).toMatch(new RegExp(`^${sid}_`))
  }, 60_000)

  it('重新生成失败（找不到消息）：会话不变，下次 reconnect 把历史重放回界面', async () => {
    await expect(ctrl.forkSession(sid, 'nope', 'regenerate')).rejects.toThrow(/message_not_found/)
    events.length = 0
    await ctrl.reconnectSession(store.get(sid)!)
    expect(msgsOf(sid)).toEqual(['U:问一', 'A:答:问一', 'U:问二', 'A:答:问二'])
  }, 60_000)

  it('重启后原会话与分叉会话都能恢复', async () => {
    await ctrl.stopAll()
    ctrl = await make()
    events.length = 0
    await ctrl.reconnectSession(store.get(sid)!)
    await ctrl.reconnectSession(store.get(fork2)!)
    expect(msgsOf(sid)).toEqual(['U:问一', 'A:答:问一', 'U:问二', 'A:答:问二'])
    expect(msgsOf(fork2)).toEqual(['U:问三', 'A:答:问三'])   // 分叉会话只有自己那一轮（上一段历史是只读气泡）
  }, 60_000)
})
