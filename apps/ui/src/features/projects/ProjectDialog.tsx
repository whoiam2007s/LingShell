// 新建 / 编辑项目：名称 + 主目录（必填，新建会话的默认工作目录）+ 关联目录（仅登记展示）。
// 目录只是项目档案，不改变任何会话的读写范围或规则读取。
import { useState } from 'react'
import { FolderPlus, Trash2, X } from 'lucide-react'
import { tr, type ProjectView } from '@lingshell/shared'
import { client } from '../../client/index.js'
import { BTN2 } from '../../components/ui/form.js'

const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const INPUT = 'h-8 w-full rounded-md border border-[var(--color-border-default)] bg-[var(--color-bg-base)] px-2 text-[12px] text-[var(--color-text-primary)] outline-none focus:border-[color:color-mix(in_srgb,var(--color-accent)_60%,transparent)]'

export function ProjectDialog({ project, onClose, onSaved }: { project?: ProjectView; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(project?.name ?? '')
  const [rootDir, setRootDir] = useState(project?.rootDir ?? '')
  const [extraDirs, setExtraDirs] = useState<string[]>(project?.extraDirs ?? [])
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  const pick = async (apply: (p: string) => void) => {
    const d = await client.system.pickDirectory().catch(() => undefined)
    if (d) apply(d)
  }

  const save = async () => {
    setErr(''); setBusy(true)
    try {
      if (project) await client.project.update(project.id, { name: name.trim(), rootDir, extraDirs })
      else await client.project.create({ name: name.trim(), rootDir, extraDirs })
      onSaved(); onClose()
    } catch (e) { setErr(errText(e)) } finally { setBusy(false) }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="w-[560px] rounded-lg border border-[var(--color-border-default)] bg-[var(--color-bg-raised)] shadow-xl">
        <div className="flex h-11 items-center gap-2 border-b border-[var(--color-border-subtle)] px-4">
          <span className="flex-1 text-[13px] font-semibold text-[var(--color-text-primary)]">{project ? tr('编辑项目') : tr('新建项目')}</span>
          <button onClick={onClose} title={tr('关闭')} className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-3 px-4 py-3">
          <label className="block">
            <div className="mb-1 text-[11.5px] text-[var(--color-text-secondary)]">{tr('项目名称')}</div>
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('例如：灵壳')} className={INPUT} />
          </label>
          <div>
            <div className="mb-1 text-[11.5px] text-[var(--color-text-secondary)]">{tr('主目录（新建会话默认在这里工作）')}</div>
            <div className="flex gap-1.5">
              <input value={rootDir} onChange={(e) => setRootDir(e.target.value)} placeholder={tr('选择或粘贴绝对路径')} className={`${INPUT} font-mono text-[11.5px]`} />
              <button onClick={() => void pick(setRootDir)} className={`${BTN2} shrink-0`}>{tr('选择')}</button>
            </div>
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[11.5px] text-[var(--color-text-secondary)]">{tr('关联目录（可选，仅登记展示）')}</span>
              <button onClick={() => void pick((d) => { if (d !== rootDir && !extraDirs.includes(d)) setExtraDirs((l) => [...l, d]) })}
                className="flex items-center gap-1 text-[11.5px] text-[var(--color-accent)] hover:underline">
                <FolderPlus className="h-3.5 w-3.5" />{tr('添加文件夹')}
              </button>
            </div>
            {extraDirs.length === 0 && <div className="text-[11px] text-[var(--color-text-muted)]">{tr('项目还涉及别的文件夹时可以加在这里，不影响会话各自的工作目录')}</div>}
            {extraDirs.map((d, i) => (
              <div key={d} className="mt-1 flex items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--color-text-secondary)]" title={d}>{d}</span>
                <button onClick={() => setExtraDirs((l) => l.filter((_, j) => j !== i))} title={tr('移除')}
                  className="flex h-5 w-5 items-center justify-center rounded text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-danger)]">
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
          {err && <div className="text-[11.5px] text-[var(--color-danger)]">{err}</div>}
        </div>
        <div className="flex justify-end gap-2 border-t border-[var(--color-border-subtle)] px-4 py-2.5">
          <button onClick={onClose} className={BTN2}>{tr('取消')}</button>
          <button onClick={() => void save()} disabled={busy || !name.trim() || !rootDir.trim()}
            className="h-8 rounded-md bg-[var(--color-accent)] px-3 text-[12px] text-white disabled:opacity-40">
            {busy ? tr('保存中…') : tr('保存')}
          </button>
        </div>
      </div>
    </div>
  )
}
