// 会话标题栏的「子代理」下拉：这个会话派过哪些子代理、各自状态与耗时，点一行看总结。
// 只存内存（重启就没了）——列表是「这次在干什么」的窗口，不是存档；要看过程进子会话记录。
//
// 一行只显示「标题」（模型给的一句话，或 task 首句截 40 字）：完整 prompt 收进详情，
// 下拉与悬停提示都出在按钮正下方居中（与对话区 hover 模型的 tooltip 一致），不再用原生 title。
import { useEffect, useRef, useState } from 'react'
import { Bot, ChevronDown, Loader2, Check, X, MessageCircleQuestion, Terminal, Square } from 'lucide-react'
import { fmtMs, tr, type SubagentView } from '@lingshell/shared'
import { client } from '../../client/index.js'
import { cn } from '../../lib/cn.js'

// 用户手动停的仍是 failed（后端语义不变），但界面要显示「已停止」而不是「失败」
const statusText = (x: SubagentView): string =>
  x.cancelled ? tr('已停止') : x.status === 'running' ? tr('运行中') : x.status === 'done' ? tr('完成') : x.status === 'blocked' ? tr('等你拍板') : tr('失败')

const statusTone = (x: SubagentView): string =>
  x.cancelled ? 'text-[var(--color-text-muted)]' : x.status === 'running' ? 'text-[var(--color-warn)]' : x.status === 'done' ? 'text-[var(--color-success)]' : x.status === 'blocked' ? 'text-[var(--color-warn)]' : 'text-[var(--color-danger)]'

function StatusIcon({ x }: { x: SubagentView }) {
  if (x.cancelled) return <Square className="h-3 w-3 fill-current" />
  if (x.status === 'running') return <Loader2 className="h-3 w-3 animate-spin-slow" />
  if (x.status === 'done') return <Check className="h-3 w-3" />
  if (x.status === 'blocked') return <MessageCircleQuestion className="h-3 w-3" />
  return <X className="h-3 w-3" />
}

/** 浮层统一位置：按钮正下方、右边缘对齐（贴着窗口右边也不会出屏） */
const BELOW_CENTER = 'absolute right-0 top-full z-40 mt-1'

/** 记录里的时间是 ISO（UTC）：必须转成本地时区再显示，否则东八区会差 8 小时 */
const clockOf = (iso: string): string => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(11, 19)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export interface SubagentBadgeBackgroundTask {
  jobId: string
  command: string
  startedAt: number
}

/** 标题栏子代理 / 后台任务浮层（原生与外部客户端共用同一套交互） */
export function SubagentBadgeView({
  list, bg = [], onStopOne, onStopAll, onCancelBg,
}: {
  list: SubagentView[]
  bg?: SubagentBadgeBackgroundTask[]
  onStopOne?: (id: string) => void
  onStopAll?: () => void
  onCancelBg?: (jobId: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [hover, setHover] = useState(false)
  const [detail, setDetail] = useState<string | undefined>()
  const rootRef = useRef<HTMLDivElement>(null)

  // 点外面关掉
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false) }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [open])

  if (!list.length && !bg.length) return null
  const running = list.filter((x) => x.status === 'running' && !x.cancelled).length
  const liveParts = [
    running > 0 ? tr('{n} 个子代理', { n: running }) : '',
    bg.length > 0 ? tr('{n} 个后台任务', { n: bg.length }) : '',
  ].filter(Boolean).join(' · ')
  const tip = tr('这个会话派过的子代理（{n} 个）', { n: list.length })

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button onClick={() => setOpen((o) => !o)} aria-label={tip} aria-expanded={open}
        onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
        onFocus={() => setHover(true)} onBlur={() => setHover(false)}
        className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11.5px] transition-colors hover:bg-[var(--color-bg-hover)]">
        {/* 图标跟名字同一个主题色；正在跑的在名字后面挂一个转圈（一眼看出还在动） */}
        {!!list.length && (
          <span data-badge-subagent className={cn('flex items-center gap-1', running ? 'text-[var(--color-warn)]' : 'text-[var(--color-text-muted)]')}>
            <Bot className="h-3 w-3" />
            {tr('子代理 {n}', { n: list.length })}
            {running > 0 && <Loader2 className="h-3 w-3 animate-spin-slow" />}
          </span>
        )}
        {!!bg.length && (
          <span data-badge-bg className="flex items-center gap-1 text-[var(--color-accent)]">
            <Terminal className="h-3 w-3" />
            {tr('后台 {n}', { n: bg.length })}
            <Loader2 className="h-3 w-3 animate-spin-slow" />
          </span>
        )}
        <ChevronDown className={cn('h-3 w-3 text-[var(--color-text-muted)] transition-transform', open && 'rotate-180')} />
      </button>
      {hover && !open && (
        <div data-subagent-tip className={`${BELOW_CENTER} pointer-events-none whitespace-nowrap rounded-md border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] px-2 py-1 text-[11px] text-[var(--color-text-secondary)] shadow-lg`}>
          {tip}
        </div>
      )}
      {open && (
        <div className={`${BELOW_CENTER} max-h-[min(420px,60vh)] w-[min(500px,calc(100vw-24px))] overflow-y-auto rounded-lg border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] p-1.5 shadow-xl`}>
          {/* 还在跑的任务汇总：一眼看到「有几个」，给一个全部停止的入口（子代理 + 后台命令一起停） */}
          {liveParts && (
            <div data-live-tasks className="mb-1 flex items-center gap-2 rounded-md border-b border-[var(--color-border-subtle)] px-2 py-1.5">
              <Loader2 className="h-3 w-3 shrink-0 animate-spin-slow text-[var(--color-warn)]" />
              <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--color-text-muted)]">{tr('正在进行中：')}{liveParts}</span>
              {onStopAll && (
                <button onClick={onStopAll} title={tr('停止本会话所有运行中的子代理与后台任务')}
                  className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-[var(--color-danger)] transition-colors hover:bg-[color:color-mix(in_srgb,var(--color-danger)_14%,transparent)]">{tr('全部停止')}</button>
              )}
            </div>
          )}
          {/* 后台任务：只列还在跑的，跑完自动从列表消失（内存态，不落盘） */}
          {bg.map((t) => (
            <div key={t.jobId} data-bg-task className="flex items-center gap-2 rounded-md border-b border-[var(--color-border-subtle)] px-2 py-1.5 last:border-b-0">
              <span className="flex shrink-0 items-center gap-1 text-[11px] text-[var(--color-warn)]"><Loader2 className="h-3 w-3 animate-spin-slow" />{tr('后台')}</span>
              <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--color-text-secondary)]" title={t.command}>{t.command}</span>
              <span className="shrink-0 font-mono text-[10.5px] text-[var(--color-text-muted)]">{fmtMs(Date.now() - t.startedAt)}</span>
              {onCancelBg && (
                <button onClick={() => onCancelBg(t.jobId)} title={tr('停止这个任务（进程会被杀掉）')}
                  className="shrink-0 rounded p-1 text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-danger)]"><X className="h-3 w-3" /></button>
              )}
            </div>
          ))}
          {list.map((x) => (
            <div key={x.subagentId} className="rounded-md border-b border-[var(--color-border-subtle)] px-2 py-1.5 last:border-b-0">
              <div className="flex items-center gap-1">
                <button onClick={() => setDetail(detail === x.subagentId ? undefined : x.subagentId)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left">
                  <span className={cn('flex shrink-0 items-center gap-1 text-[11px]', statusTone(x))}>
                    <StatusIcon x={x} />{statusText(x)}
                  </span>
                  {/* 只看标题：一行放得下，能一眼分清谁是谁 */}
                  <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--color-text-secondary)]">{x.title || x.task}</span>
                  {(x.elapsedMs !== undefined || x.status === 'running') && (
                    <span className="shrink-0 text-[10.5px] text-[var(--color-text-muted)]">
                      {fmtMs(x.elapsedMs ?? Date.now() - Date.parse(x.startedAt))}
                    </span>
                  )}
                  <ChevronDown className={cn('h-3 w-3 shrink-0 text-[var(--color-text-muted)] transition-transform', detail === x.subagentId && 'rotate-180')} />
                </button>
                {/* 运行中才给停止：与后台任务行一致，点一下只停这一条（不碰父会话 / 其它子代理） */}
                {onStopOne && x.status === 'running' && !x.cancelled && (
                  <button onClick={() => onStopOne(x.subagentId)} title={tr('停止这个子代理')}
                    className="shrink-0 rounded p-1 text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-danger)]"><Square className="h-3 w-3 fill-current" /></button>
                )}
              </div>
              {/* 最近一步：只知道「运行中」看不出卡在哪，这里显示它正在调什么 / 正在写什么 */}
              {x.status === 'running' && x.step && detail !== x.subagentId && (
                <div className="mt-0.5 flex items-center gap-1 pl-[52px] text-[11px] text-[var(--color-text-muted)]">
                  <span className="shrink-0">{x.step.kind === 'tool' ? '⚙' : '✎'}</span>
                  <span className="truncate">{x.step.label}</span>
                </div>
              )}
              {detail === x.subagentId && (
                <div className="mt-1 space-y-1">
                  {x.task && (
                    <div className="rounded border border-[var(--color-border-subtle)] px-2 py-1 text-[11px]">
                      <div className="text-[var(--color-text-muted)]">{tr('任务：')}</div>
                      <div className="mt-0.5 whitespace-pre-wrap break-words text-[var(--color-text-secondary)]">{x.task}</div>
                    </div>
                  )}
                  {!!x.steps?.length && (
                    <div className="rounded border border-[var(--color-border-subtle)] px-2 py-1 text-[11px]">
                      <div className="text-[var(--color-text-muted)]">
                        {x.stepsTotal && x.stepsTotal > x.steps.length
                          ? tr('执行轨迹（共 {total} 步，显示最近 {n} 步）：', { total: x.stepsTotal, n: x.steps.length })
                          : tr('执行轨迹（{n} 步）：', { n: x.steps.length })}
                      </div>
                      <div className="mt-0.5 max-h-40 space-y-0.5 overflow-auto">
                        {x.steps.map((s, i) => (
                          <div key={i} className="flex items-start gap-1">
                            <span className="shrink-0 text-[var(--color-text-muted)]">{s.kind === 'tool' ? '⚙' : '✎'}</span>
                            <span className="min-w-0 flex-1 truncate text-[var(--color-text-secondary)]" title={s.label}>{s.label}</span>
                            <span className="shrink-0 text-[10px] text-[var(--color-text-muted)]">{clockOf(s.at)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {x.blocked && (
                    <div className="rounded border border-[var(--color-border-default)] bg-[color:color-mix(in_srgb,var(--color-warn)_8%,transparent)] px-2 py-1 text-[11px]">
                      <div>{tr('问题：')}{x.blocked.question}</div>
                      <div className="mt-0.5 whitespace-pre-wrap text-[var(--color-text-muted)]">{tr('上下文：')}{x.blocked.context}</div>
                    </div>
                  )}
                  {x.summary && <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[var(--color-text-muted)]">{x.summary}</pre>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function SubagentBadge({ sessionId, live = false }: { sessionId: string; live?: boolean }) {
  const [list, setList] = useState<SubagentView[]>([])
  // 后台任务（start_background 起的）：只显示还在跑的，跑完自动消失（不持久化）
  const [bg, setBg] = useState<SubagentBadgeBackgroundTask[]>([])
  // 刚点过停止、后端还没收尾的那几秒：先本地按「已停止」显示，别被轮询拉回转圈闪一下
  const stopping = useRef(new Set<string>())

  // live（回合进行中）时轮询密一点：子代理跑起来/结束时状态要跟着变。
  // 常驻轮询（忙 3 秒 / 闲 8 秒）：只是读内存表，配合下面的内容比对不会引起重渲染；
  // 之前只在「有东西在显示」时轮询，短回合起完任务就结束的话永远补不上（手测 A4/A5 就是如此）
  const active = live || list.length > 0 || bg.length > 0
  useEffect(() => {
    let alive = true
    // 内容没变就保持原引用，别让轮询把界面每几秒重渲一次
    type Row = { jobId?: string; id?: string; status?: string; cancelled?: boolean; steps?: { at?: string }[]; elapsedMs?: number }
    // 步骤内容变了也要刷新：文本合并后 steps.length 不变，只按长度比对会一直显示旧的那一行
    const keyOf = (x: Row) => `${x.jobId ?? x.id ?? ''}|${x.status ?? ''}|${x.cancelled ? 'x' : ''}|${x.steps?.length ?? 0}|${x.steps?.at(-1)?.at ?? ''}|${x.elapsedMs ?? ''}`
    const same = (a: Row[], b: Row[]) => a.length === b.length && a.every((x, i) => keyOf(x) === keyOf(b[i]))
    const load = () => {
      void client.subagent.list(sessionId).then((l: SubagentView[]) => {
        if (!alive) return
        // 刚点过停止、后端还在收尾的这几秒：先按「已停止」显示，别被轮询拉回「运行中」闪一下
        const next = l.map((x) => {
          if (!stopping.current.has(x.subagentId)) return x
          if (x.status === 'running' && !x.cancelled) return { ...x, status: 'failed' as const, cancelled: true }
          stopping.current.delete(x.subagentId)
          return x
        })
        setList((cur) => (same(cur, next) ? cur : next))
      }).catch(() => {})
      void client.bg.list(sessionId).then((l) => { if (alive) setBg((cur) => (same(cur, l) ? cur : l)) }).catch(() => {})
    }
    load()
    const t = setInterval(load, active ? 3000 : 8000)
    return () => { alive = false; clearInterval(t) }
  }, [sessionId, live, active])

  /** 停止单个子代理：本地先标「已停止」，后端收尾后以真实状态为准（见 stopping） */
  const stopOne = (id: string) => {
    stopping.current.add(id)
    setList((cur) => cur.map((x) => x.subagentId === id ? { ...x, status: 'failed' as const, cancelled: true } : x))
    void client.subagent.cancel(sessionId, id).catch(() => {})
  }
  /** 全部停止：本会话运行中的子代理 + 后台命令任务一起停（主会话本身不动） */
  const stopAll = () => {
    for (const x of list) if (x.status === 'running' && !x.cancelled) stopping.current.add(x.subagentId)
    setList((cur) => cur.map((x) => x.status === 'running' && !x.cancelled ? { ...x, status: 'failed' as const, cancelled: true } : x))
    setBg([])
    void client.subagent.cancel(sessionId).catch(() => {})
    void client.bg.cancel(sessionId).catch(() => {})
  }

  return (
    <SubagentBadgeView
      list={list}
      bg={bg}
      onStopOne={stopOne}
      onStopAll={stopAll}
      onCancelBg={(jobId) => {
        // 先从本地列表摘掉这一行（否则要等下一轮轮询才消失，最多 3 秒，看着像没反应），再让主进程杀进程
        setBg((cur) => cur.filter((x) => x.jobId !== jobId))
        void client.bg.cancel(sessionId, jobId).catch(() => {})
      }}
    />
  )
}
