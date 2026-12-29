// 外部 CLI 结构化交互卡片：权限确认 / 提问 / 计划审批；不自动放行，必须由用户点选
import { useMemo, useState } from 'react'
import { AlertTriangle, Check, HelpCircle, ListChecks, ShieldAlert, X } from 'lucide-react'
import { tr, type ExternalInteractionQuestion, type ExternalInteractionResponse } from '@lingshell/shared'
import type { LiveInteraction } from './runStore.js'
import { MarkdownBody, errMsg } from '../chat/index.js'

export function ExternalInteractionCard({ interaction, onRespond, unsupported }: {
  interaction: LiveInteraction
  onRespond: (response: ExternalInteractionResponse) => Promise<void>
  unsupported?: boolean
}) {
  // 单问题旧结构沿用 selected / text；多问题（Claude AskUserQuestion / Codex requestUserInput）按问题 id 存
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const [texts, setTexts] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const resolved = interaction.resolved === true
  const kind = interaction.kind
  const disabled = resolved || unsupported === true
  const questions = useMemo<ExternalInteractionQuestion[] | undefined>(
    () => (interaction.questions?.length ? interaction.questions : undefined),
    [interaction.questions],
  )

  const respond = async (response: Omit<ExternalInteractionResponse, 'interactionId'>) => {
    if (busy || disabled) return
    setBusy(true); setError('')
    try {
      await onRespond({ interactionId: interaction.id, ...response })
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  const toggleOption = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  const options = interaction.options ?? []
  const allowText = interaction.allowFreeText === true || options.length === 0
  const canSendQuestion = options.length > 0 || allowText
  const submitQuestion = () => {
    const answers = options.length
      ? options.filter((o) => selected.has(o.id)).map((o) => o.id)
      : []
    if (allowText && text.trim()) answers.push(text.trim())
    if (!answers.length) return
    void respond({ answers, ...(text.trim() ? { text: text.trim() } : {}) })
  }

  const answerOf = (q: ExternalInteractionQuestion): string[] => {
    const chosen = picked[q.id] ?? []
    const free = (texts[q.id] ?? '').trim()
    const out = [...chosen]
    if (free && !out.includes(free)) out.push(free)
    return out
  }
  const allQuestionsAnswered = !!questions && questions.every((q) => answerOf(q).length > 0)
  const submitQuestions = () => {
    if (!questions || !allQuestionsAnswered) return
    const questionAnswers: Record<string, string[]> = {}
    for (const q of questions) questionAnswers[q.id] = answerOf(q)
    if (questions.length === 1) {
      const first = questions[0]
      const arr = questionAnswers[first.id]
      const free = (texts[first.id] ?? '').trim()
      void respond({ questionAnswers, answers: arr, ...(free ? { text: free } : {}) })
      return
    }
    void respond({ questionAnswers })
  }

  const resolvedLabel = () => {
    if (interaction.expired) return tr('已结束')
    const d = interaction.resolvedDecision
    if (d === 'allow' || d === 'approve') return tr('已同意')
    if (d === 'allow_session') return tr('已同意（本会话）')
    if (d === 'deny' || d === 'reject') return tr('已拒绝')
    if (kind === 'question') return tr('已回答')
    return tr('已处理')
  }

  const Icon = kind === 'permission' ? ShieldAlert : kind === 'plan' ? ListChecks : kind === 'question' ? HelpCircle : AlertTriangle
  const border = interaction.risk === 'high'
    ? 'border-[color:color-mix(in_srgb,var(--color-danger)_55%,transparent)]'
    : kind === 'permission' || kind === 'plan'
      ? 'border-[color:color-mix(in_srgb,var(--color-warn)_50%,transparent)]'
      : 'border-[var(--color-border-default)]'

  return (
    <div data-interaction={interaction.id} data-interaction-kind={kind}
      className={`my-2 rounded-lg border bg-[var(--color-bg-panel)] px-3 py-2.5 shadow-sm ${border} ${resolved ? 'opacity-75' : ''}`}>
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-warn)]" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12.5px] font-semibold text-[var(--color-text-primary)]">{interaction.title || tr('需要确认')}</span>
            {interaction.tool && <span className="rounded bg-[var(--color-bg-raised)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--color-text-secondary)]">{interaction.tool}</span>}
            {interaction.risk === 'high' && <span className="rounded bg-[color:color-mix(in_srgb,var(--color-danger)_15%,transparent)] px-1.5 py-0.5 text-[10.5px] text-[var(--color-danger)]">{tr('高风险')}</span>}
            {resolved && <span className="ml-auto inline-flex items-center gap-1 text-[11px] text-[var(--color-success)]"><Check className="h-3 w-3" />{resolvedLabel()}</span>}
          </div>
          {interaction.message && <div className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-[var(--color-text-secondary)]">{interaction.message}</div>}
          {interaction.detail && (
            kind === 'plan'
              ? <div className="mt-1.5 max-h-64 overflow-auto rounded-md bg-[var(--color-bg-base)] px-2.5 py-2 text-[12px]"><MarkdownBody text={interaction.detail} streaming={false} /></div>
              : <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md bg-[var(--color-bg-base)] p-2 font-mono text-[11px] leading-relaxed text-[var(--color-text-primary)]">{interaction.detail}</pre>
          )}

          {!disabled && kind === 'permission' && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <button disabled={busy} onClick={() => void respond({ decision: 'allow' })} data-interaction-allow
                className="rounded-md bg-[var(--color-accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-bg-base)] hover:bg-[var(--color-accent-dim)] disabled:opacity-40">{tr('允许一次')}</button>
              <button disabled={busy} onClick={() => void respond({ decision: 'allow_session' })} data-interaction-allow-session
                className="rounded-md border border-[var(--color-border-default)] px-2.5 py-1 text-[11.5px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-40">{tr('本会话内允许')}</button>
              <button disabled={busy} onClick={() => void respond({ decision: 'deny' })} data-interaction-deny
                className="rounded-md border border-[color:color-mix(in_srgb,var(--color-danger)_45%,transparent)] px-2.5 py-1 text-[11.5px] text-[var(--color-danger)] hover:bg-[color:color-mix(in_srgb,var(--color-danger)_10%,transparent)] disabled:opacity-40">{tr('拒绝')}</button>
            </div>
          )}
          {!disabled && kind === 'plan' && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <button disabled={busy} onClick={() => void respond({ decision: 'approve' })} data-interaction-approve
                className="rounded-md bg-[var(--color-accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-bg-base)] hover:bg-[var(--color-accent-dim)] disabled:opacity-40">{tr('批准计划')}</button>
              <button disabled={busy} onClick={() => void respond({ decision: 'reject' })} data-interaction-reject
                className="rounded-md border border-[color:color-mix(in_srgb,var(--color-danger)_45%,transparent)] px-2.5 py-1 text-[11.5px] text-[var(--color-danger)] hover:bg-[color:color-mix(in_srgb,var(--color-danger)_10%,transparent)] disabled:opacity-40">{tr('拒绝')}</button>
            </div>
          )}

          {!disabled && kind === 'question' && questions && (
            <div className="mt-2 space-y-2.5">
              {questions.map((q) => {
                const qOpts = q.options ?? []
                const choose = q.multiSelect === true
                const pickedIds = picked[q.id] ?? []
                const qText = texts[q.id] ?? ''
                const allowFree = q.allowFreeText !== false
                return (
                  <div key={q.id} data-interaction-question={q.id} className="space-y-1">
                    {q.header && <div className="text-[10.5px] font-medium uppercase tracking-wide text-[var(--color-text-muted)]">{q.header}</div>}
                    <div className="text-[12px] leading-relaxed text-[var(--color-text-primary)]">{q.question}</div>
                    {qOpts.length > 0 && (
                      <div className="space-y-1">
                        {qOpts.map((o) => {
                          const on = pickedIds.includes(o.id)
                          return (
                            <button key={o.id} disabled={busy}
                              onClick={() => setPicked((prev) => {
                                const cur = prev[q.id] ?? []
                                const next = choose
                                  ? (cur.includes(o.id) ? cur.filter((x) => x !== o.id) : [...cur, o.id])
                                  : [o.id]
                                return { ...prev, [q.id]: next }
                              })}
                              data-interaction-q-option={`${q.id}:${o.id}`}
                              className={`flex w-full items-start gap-2 rounded-md border px-2 py-1.5 text-left transition-colors ${on
                                ? 'border-[var(--color-accent)] bg-[var(--color-accent-bg)]'
                                : 'border-[var(--color-border-subtle)] hover:bg-[var(--color-bg-hover)]'}`}>
                              <span className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center border ${choose ? 'rounded-sm' : 'rounded-full'} ${on ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-white' : 'border-[var(--color-border-default)]'}`}>
                                {on && <Check className="h-2.5 w-2.5" />}
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block text-[12px] text-[var(--color-text-primary)]">{o.label}</span>
                                {o.description && <span className="block text-[11px] leading-relaxed text-[var(--color-text-muted)]">{o.description}</span>}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    )}
                    {allowFree && (
                      <textarea value={qText} onChange={(e) => setTexts((prev) => ({ ...prev, [q.id]: e.target.value }))} rows={2} disabled={busy}
                        placeholder={qOpts.length ? tr('自定义回答（可选）') : tr('输入回答…')} data-interaction-q-text={q.id}
                        className="w-full resize-y rounded-md border border-[var(--color-border-default)] bg-[var(--color-bg-base)] px-2 py-1.5 text-[12px] text-[var(--color-text-primary)] outline-none placeholder:text-[var(--color-text-muted)] focus:border-[color:color-mix(in_srgb,var(--color-accent)_60%,transparent)]" />
                    )}
                  </div>
                )
              })}
              <button disabled={busy || !allQuestionsAnswered} onClick={submitQuestions} data-interaction-submit
                className="rounded-md bg-[var(--color-accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-bg-base)] hover:bg-[var(--color-accent-dim)] disabled:opacity-40">{tr('提交回答')}</button>
            </div>
          )}

          {!disabled && kind === 'question' && !questions && (
            <div className="mt-2 space-y-1.5">
              {options.length > 0 && (
                <div className="space-y-1">
                  {options.map((o) => {
                    const on = selected.has(o.id)
                    return (
                      <button key={o.id} disabled={busy} onClick={() => { if (interaction.multiSelect) toggleOption(o.id); else setSelected(new Set([o.id])) }}
                        data-interaction-option={o.id}
                        className={`flex w-full items-start gap-2 rounded-md border px-2 py-1.5 text-left transition-colors ${on
                          ? 'border-[var(--color-accent)] bg-[var(--color-accent-bg)]'
                          : 'border-[var(--color-border-subtle)] hover:bg-[var(--color-bg-hover)]'}`}>
                        <span className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center border ${interaction.multiSelect ? 'rounded-sm' : 'rounded-full'} ${on ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-white' : 'border-[var(--color-border-default)]'}`}>
                          {on && <Check className="h-2.5 w-2.5" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-[12px] text-[var(--color-text-primary)]">{o.label}</span>
                          {o.description && <span className="block text-[11px] leading-relaxed text-[var(--color-text-muted)]">{o.description}</span>}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
              {allowText && (
                <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} disabled={busy}
                  placeholder={tr('输入回答…')} data-interaction-text
                  className="w-full resize-y rounded-md border border-[var(--color-border-default)] bg-[var(--color-bg-base)] px-2 py-1.5 text-[12px] text-[var(--color-text-primary)] outline-none placeholder:text-[var(--color-text-muted)] focus:border-[color:color-mix(in_srgb,var(--color-accent)_60%,transparent)]" />
              )}
              {canSendQuestion && (
                <button disabled={busy || (!selected.size && !text.trim())} onClick={submitQuestion} data-interaction-submit
                  className="rounded-md bg-[var(--color-accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-bg-base)] hover:bg-[var(--color-accent-dim)] disabled:opacity-40">{tr('提交回答')}</button>
              )}
            </div>
          )}

          {!resolved && (kind === 'unknown' || unsupported) && (
            <div data-interaction-unsupported className="mt-2 text-[11.5px] leading-relaxed text-[var(--color-text-secondary)]">
              {unsupported
                ? tr('当前 CLI 协议不支持在对话中处理这类交互，可停止本次运行后重试。')
                : tr('当前 CLI 发来的交互类型暂时无法处理，可停止本次运行后重试。')}
            </div>
          )}
          {error && <div data-interaction-error className="mt-1.5 flex items-center gap-1 text-[11.5px] text-[var(--color-danger)]"><X className="h-3 w-3 shrink-0" />{tr('提交失败：{msg}', { msg: error })}</div>}
        </div>
      </div>
    </div>
  )
}
