// 外部 CLI 结构化交互卡片：权限确认 / 提问 / 计划审批；提问直接复用原生提问卡，
// 不自动放行，必须由用户点选
import { useMemo, useState } from 'react'
import { AlertTriangle, Check, ListChecks, MessageCircleQuestion, ShieldAlert, X } from 'lucide-react'
import { tr, type ExternalInteractionQuestion, type ExternalInteractionResponse } from '@lingshell/shared'
import type { LiveInteraction } from './runStore.js'
import {
  ASK_OTHER, AskQuestionCard, MarkdownBody, errMsg,
  type AskQuestionView,
} from '../chat/index.js'

function toViewOptions(options: ExternalInteractionQuestion['options']) {
  return (options ?? []).map((o) => ({ id: o.id, label: o.label, ...(o.description ? { description: o.description } : {}) }))
}

export function ExternalInteractionCard({ interaction, onRespond, unsupported }: {
  interaction: LiveInteraction
  onRespond: (response: ExternalInteractionResponse) => Promise<void>
  unsupported?: boolean
}) {
  // 多问题（Claude AskUserQuestion / Codex requestUserInput）按问题 id 存；单问题旧结构也走同一套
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
  const viewQuestions = useMemo<AskQuestionView[]>(() => {
    if (questions) {
      return questions.map((q) => ({
        id: q.id,
        ...(q.header ? { header: q.header } : {}),
        question: q.question,
        options: toViewOptions(q.options),
        ...(q.multiSelect !== undefined ? { multiSelect: q.multiSelect } : {}),
        allowOther: q.allowFreeText === true,
      }))
    }
    const options = interaction.options ?? []
    return [{
      id: '__question__',
      question: interaction.message || interaction.title || tr('需要回答'),
      options: toViewOptions(options),
      ...(interaction.multiSelect !== undefined ? { multiSelect: interaction.multiSelect } : {}),
      allowOther: interaction.allowFreeText === true || options.length === 0,
    }]
  }, [questions, interaction.options, interaction.message, interaction.title, interaction.multiSelect, interaction.allowFreeText])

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

  const answerOf = (q: AskQuestionView): string[] => {
    const sel = picked[q.id] ?? []
    const free = (texts[q.id] ?? '').trim()
    const out = sel.filter((id) => id !== ASK_OTHER)
    if (sel.includes(ASK_OTHER) && free && !out.includes(free)) out.push(free)
    return out
  }
  const allQuestionsAnswered = viewQuestions.every((q) => answerOf(q).length > 0)
  const submitQuestion = () => {
    if (disabled || busy || !allQuestionsAnswered) return
    if (questions) {
      const questionAnswers: Record<string, string[]> = {}
      for (const q of questions) {
        const view = viewQuestions.find((x) => x.id === q.id)
        questionAnswers[q.id] = view ? answerOf(view) : []
      }
      if (questions.length === 1) {
        const first = questions[0]
        const arr = questionAnswers[first.id]
        const free = (texts[first.id] ?? '').trim()
        void respond({ questionAnswers, answers: arr, ...(free ? { text: free } : {}) })
        return
      }
      void respond({ questionAnswers })
      return
    }
    const only = viewQuestions[0]
    const answers = answerOf(only)
    if (!answers.length) return
    const free = (texts[only.id] ?? '').trim()
    void respond({ answers, ...(free ? { text: free } : {}) })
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

  const unsupportedNote = !resolved && (kind === 'unknown' || unsupported)
    ? <div data-interaction-unsupported className="mt-2 text-[11.5px] leading-relaxed text-[var(--color-text-secondary)]">
        {unsupported
          ? tr('当前 CLI 协议不支持在对话中处理这类交互，可停止本次运行后重试。')
          : tr('当前 CLI 发来的交互类型暂时无法处理，可停止本次运行后重试。')}
      </div>
    : null
  const errorNote = error
    ? <div data-interaction-error className="mt-1.5 flex items-center gap-1 text-[11.5px] text-[var(--color-danger)]"><X className="h-3 w-3 shrink-0" />{tr('提交失败：{msg}', { msg: error })}</div>
    : null

  if (kind === 'question') {
    const first = viewQuestions[0]
    if (resolved) {
      return (
        <div data-interaction={interaction.id} data-interaction-kind={kind} className="animate-fade-in px-3 py-0.5">
          <div title={first?.question} className="flex items-center gap-1.5 rounded-md border border-[var(--color-border-subtle)] px-2.5 py-1 text-[11.5px] text-[var(--color-text-muted)]">
            <MessageCircleQuestion className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{first?.question}</span>
            {interaction.expired
              ? <span className="shrink-0">{resolvedLabel()}</span>
              : <span className="flex shrink-0 items-center gap-1 text-[var(--color-success)]"><Check className="h-3.5 w-3.5 shrink-0" />{resolvedLabel()}</span>}
          </div>
        </div>
      )
    }
    const footer = (
      <>
        <div className="mt-2 flex items-center gap-2">
          <button onClick={submitQuestion} disabled={disabled || busy || !allQuestionsAnswered} data-interaction-submit
            className="flex items-center gap-1 rounded-md border border-transparent bg-[var(--color-accent)] px-3 py-1 text-[12px] font-medium text-[var(--color-bg-base)] transition-colors hover:bg-[var(--color-accent-dim)] disabled:opacity-50">
            <Check className="h-3.5 w-3.5" />{tr('ask|提交')}
          </button>
        </div>
        {errorNote}
      </>
    )
    return (
      <div data-interaction={interaction.id} data-interaction-kind={kind} className="my-1 animate-fade-in space-y-0.5">
        {viewQuestions.map((q, i) => (
          <div key={q.id} data-interaction-question={questions ? q.id : undefined}>
            <AskQuestionCard
              question={q}
              selected={picked[q.id] ?? []}
              other={texts[q.id] ?? ''}
              pending={busy}
              disabled={disabled}
              onSelectedChange={(next) => setPicked((prev) => ({ ...prev, [q.id]: next }))}
              onOtherChange={(value) => setTexts((prev) => ({ ...prev, [q.id]: value }))}
              onEnter={i === viewQuestions.length - 1 ? submitQuestion : undefined}
              footer={i === viewQuestions.length - 1 ? footer : undefined}
            />
          </div>
        ))}
        {unsupportedNote}
      </div>
    )
  }

  const Icon = kind === 'permission' ? ShieldAlert : kind === 'plan' ? ListChecks : AlertTriangle
  const border = interaction.risk === 'high'
    ? 'border-[color:color-mix(in_srgb,var(--color-danger)_55%,transparent)]'
    : kind === 'permission' || kind === 'plan'
      ? 'border-[var(--color-border-default)]'
      : 'border-[var(--color-border-default)]'
  const iconTone = kind === 'plan'
    ? 'text-[var(--color-accent)]'
    : interaction.risk === 'high' ? 'text-[var(--color-danger)]' : 'text-[var(--color-warn)]'

  return (
    <div data-interaction={interaction.id} data-interaction-kind={kind}
      className={`my-2 animate-fade-in ${resolved ? 'opacity-75' : ''}`}>
      <div className={`overflow-hidden rounded-md border bg-[var(--color-bg-raised)] ${border}`}>
        <div className="flex items-start gap-2 px-2.5 py-2">
          <Icon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${iconTone}`} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[12.5px] font-semibold text-[var(--color-text-primary)]">{interaction.title || tr('需要确认')}</span>
              {interaction.tool && <span className="rounded bg-[var(--color-bg-base)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--color-text-secondary)]">{interaction.tool}</span>}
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
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button disabled={busy} onClick={() => void respond({ decision: 'allow' })} data-interaction-allow
                  className="flex items-center gap-1 rounded-md border border-transparent bg-[var(--color-accent)] px-3 py-1 text-[12px] font-medium text-[var(--color-bg-base)] transition-colors hover:bg-[var(--color-accent-dim)] disabled:opacity-50">
                  <Check className="h-3.5 w-3.5" />{tr('允许一次')}
                </button>
                <button disabled={busy} onClick={() => void respond({ decision: 'allow_session' })} data-interaction-allow-session
                  className="rounded-md border border-[var(--color-border-default)] px-3 py-1 text-[12px] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-bg-hover)] disabled:opacity-50">{tr('本会话内允许')}</button>
                <button disabled={busy} onClick={() => void respond({ decision: 'deny' })} data-interaction-deny
                  className="flex items-center gap-1 rounded-md border border-[var(--color-border-default)] px-3 py-1 text-[12px] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-bg-hover)] disabled:opacity-50">
                  <X className="h-3.5 w-3.5" />{tr('拒绝')}
                </button>
              </div>
            )}
            {!disabled && kind === 'plan' && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button disabled={busy} onClick={() => void respond({ decision: 'approve' })} data-interaction-approve
                  className="flex items-center gap-1 rounded-md border border-transparent bg-[var(--color-accent)] px-3 py-1 text-[12px] font-medium text-[var(--color-bg-base)] transition-colors hover:bg-[var(--color-accent-dim)] disabled:opacity-50">
                  <Check className="h-3.5 w-3.5" />{tr('批准执行')}
                </button>
                <button disabled={busy} onClick={() => void respond({ decision: 'reject' })} data-interaction-reject
                  className="flex items-center gap-1 rounded-md border border-[var(--color-border-default)] px-3 py-1 text-[12px] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-bg-hover)] disabled:opacity-50">
                  <X className="h-3.5 w-3.5" />{tr('拒绝')}
                </button>
              </div>
            )}
            {unsupportedNote}
            {errorNote}
          </div>
        </div>
      </div>
    </div>
  )
}
