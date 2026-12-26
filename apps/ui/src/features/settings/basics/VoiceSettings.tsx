// 设置 → 语音输入：本地语音模型初始化、引擎状态、输入偏好；云端识别入口（暂未开发）。
import { useEffect, useState } from 'react'
import { Loader2, Mic } from 'lucide-react'
import { tr, type SpeechEngineState, type SpeechStatus } from '@lingshell/shared'
import { client } from '../../../client/index.js'
import { NumberInput } from '../../../components/ui/NumberInput.js'
import { Switch } from '../../../components/ui/Switch.js'
import { BTN1, BTN2, Page, Row, Section, errText } from '../ui.js'
import { Loading, useSystemSettings } from '../SystemSettings.js'

const ENGINE_LABEL = (s: SpeechEngineState): string =>
  s === 'ready' ? tr('运行中')
    : s === 'starting' ? tr('启动中…')
    : s === 'error' ? tr('异常')
    : tr('未运行')

export function VoiceSettings() {
  const { loaded, sys, set, onBlur } = useSystemSettings()
  const [status, setStatus] = useState<SpeechStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    let alive = true
    client.speech.status()
      .then((s) => { if (alive) setStatus(s) })
      .catch((e) => { if (alive) setErr(errText(e)) })
    const off = client.on((ev) => {
      if (ev.type === 'speech:status') setStatus(ev.status)
    })
    return () => { alive = false; off() }
  }, [])

  if (!loaded) return <Loading />

  const init = status?.init
  const downloading = init?.phase === 'downloading' || init?.phase === 'verifying'
  const localReady = status?.localReady === true
  const percent = init?.percent ?? 0
  const engineState = status?.engine.state ?? 'stopped'

  const startInit = async () => {
    setErr('')
    setBusy(true)
    try {
      const s = await client.speech.initLocal()
      setStatus(s)
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const cancelInit = async () => {
    setErr('')
    try { setStatus(await client.speech.cancelInit()) } catch (e) { setErr(errText(e)) }
  }
  const stopEngine = async () => {
    setErr('')
    try { setStatus(await client.speech.stopEngine()) } catch (e) { setErr(errText(e)) }
  }

  return (
    <Page onBlur={onBlur}>
      <Section title={tr('本地语音识别')} tip={tr('语音模型和识别都在本机运行，音频与识别文本只在本机内存中处理，不上传、不落盘、不写日志。')}>
        <Row label={tr('本地语音引擎')}
          hint={status ? (localReady ? tr('模型已就绪') : downloading ? (init?.phase === 'verifying' ? tr('正在校验模型…') : tr('正在下载模型…')) : tr('尚未初始化')) : err ? tr('读取失败') : tr('检查中…')}
          tip={tr('引擎按需启动：点输入框的麦克风按钮才会加载，空闲达到设定时间自动退出释放内存；应用退出时也会立即停止。')}>
          <div className="flex items-center gap-2">
            <span data-voice-engine-state
              className={`flex items-center gap-1.5 text-[12px] ${engineState === 'error' ? 'text-[var(--color-danger)]' : localReady ? 'text-[var(--color-success)]' : 'text-[var(--color-text-secondary)]'}`}>
              {engineState === 'starting' && <Loader2 className="h-3 w-3 animate-spin-slow" />}
              <Mic className="h-3 w-3" />
              {status ? ENGINE_LABEL(engineState) : '—'}
            </span>
            {(engineState === 'ready' || engineState === 'starting' || engineState === 'error') && (
              <button type="button" data-voice-stop-engine onClick={stopEngine} className={BTN2}>{tr('停止引擎')}</button>
            )}
          </div>
        </Row>
        {status && !status.runtimeAvailable && (
          <Row label={tr('运行环境')} hint={tr('当前平台暂不支持本地语音识别')}
            tip={tr('本地语音依赖 sherpa-onnx 原生运行库，仅随支持的平台安装包提供。')}>
            <span className="text-[12px] text-[var(--color-warn)]">{tr('不可用')}</span>
          </Row>
        )}
        {status && !localReady && !downloading && (
          <Row label={tr('初始化本地语音模型')} hint={tr('约 170 MB，仅首次需要')}
            tip={tr('从镜像下载 X-ASR 中英双语流式识别模型（int8 + 标点），校验通过后即可在输入框使用语音输入。')}>
            <button type="button" data-voice-init onClick={startInit} disabled={busy || !status.runtimeAvailable} className={BTN1}>
              {init?.phase === 'error' ? tr('重新初始化') : tr('下载并初始化')}
            </button>
          </Row>
        )}
        {downloading && (
          <div data-voice-init-progress className="space-y-2 px-3.5 py-2.5">
            <div className="flex items-center gap-2 text-[12px] text-[var(--color-text-secondary)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin-slow text-[var(--color-accent)]" />
              {init?.phase === 'verifying' ? tr('正在校验模型文件…') : tr('正在下载模型文件…')}
              {init?.phase === 'downloading' && <span className="ml-auto tabular-nums text-[11px] text-[var(--color-text-muted)]">{Math.round(percent)}%</span>}
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-[var(--color-bg-hover)]">
              <div className="h-full rounded-full bg-[var(--color-accent)] transition-[width] duration-300" style={{ width: `${init?.phase === 'verifying' ? 100 : Math.max(2, percent)}%` }} />
            </div>
            {init?.phase === 'downloading' && init.totalBytes
              ? <div className="text-[11px] text-[var(--color-text-muted)]">{Math.round((init.receivedBytes ?? 0) / 1024 / 1024)} MB / {Math.round(init.totalBytes / 1024 / 1024)} MB</div>
              : null}
            <button type="button" data-voice-init-cancel onClick={cancelInit} className={BTN2}>{tr('取消下载')}</button>
          </div>
        )}
        {(err || init?.phase === 'error' || status?.engine.error) && (
          <div data-voice-init-error className="px-3.5 py-2 text-[12px] text-[var(--color-danger)]">{err || init?.error || status?.engine.error}</div>
        )}
        {localReady && (
          <div className="px-3.5 py-2 text-[12px] text-[var(--color-text-muted)]">{tr('模型已就绪，现在可以在对话输入框使用语音输入。')}</div>
        )}
      </Section>

      <Section title={tr('云端识别')} tip={tr('云端语音识别需要服务端支持流式转写，当前版本尚未接入，这里仅预留入口。')}>
        <Row label={tr('云端识别（DeepSeek ASR）')} hint={tr('暂未开发')}
          tip={tr('后续版本会提供，打开开关即可使用；当前版本请使用本地语音识别。')}>
          <Switch checked={false} disabled onCheckedChange={() => {}} />
        </Row>
      </Section>

      <Section title={tr('语音输入偏好')}>
        <Row label={tr('静音自动停止')} hint={tr('秒')}
          tip={tr('说话过程中连续这么久没有检测到声音就自动停止并整理文字（1–10 秒）。')}>
          <NumberInput className="w-24" value={sys.voiceSilenceStopSec ?? 3} min={1} max={10} onChange={(n) => set({ voiceSilenceStopSec: n })} />
        </Row>
        <Row label={tr('停止后用 AI 整理')} hint={tr('推荐开启')}
          tip={tr('停止识别后独立调用一次模型，把口语转成通顺规范的文字再放进输入框；失败或超时会自动使用识别原文。')}>
          <Switch checked={sys.voicePolish !== false} onCheckedChange={(v) => set({ voicePolish: v })} />
        </Row>
        <Row label={tr('空闲自动退出')} hint={tr('分钟')}
          tip={tr('语音引擎无人使用超过这段时间就自动退出释放内存（1–30 分钟）；下次点麦克风再自动启动。')}>
          <NumberInput className="w-24" value={sys.voiceIdleExitMin ?? 3} min={1} max={30} onChange={(n) => set({ voiceIdleExitMin: n })} />
        </Row>
        <Row label={tr('语音口令')} hint={tr('说在句尾：发送 / 换行 / 取消 / 重来')}
          tip={tr('语音结束时在最后单独说口令：说「发送」「发送消息」「就这样发送」「直接发送」或「发送吧」会去掉口令并直接发出；说「换行」只插入换行；说「取消」或「不要了」丢弃本次识别；说「重来」丢弃并重新录音。口令前需要停顿或标点，正文里的相同字样不会触发；以 ! 开头的终端命令不会自动执行。')} />
      </Section>
    </Page>
  )
}
