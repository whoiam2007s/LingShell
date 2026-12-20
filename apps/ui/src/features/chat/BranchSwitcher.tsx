// 标题栏当前分支：点击展开本地分支列表，直接切换当前会话工作目录的 Git 分支。
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, GitBranch } from 'lucide-react'
import { tr } from '@lingshell/shared'
import { client } from '../../client/index.js'
import { cn } from '../../lib/cn.js'
import { errMsg } from './attachments.js'

export function BranchSwitcher({ workDir, visible = true }: { workDir?: string; visible?: boolean }) {
  const [branch, setBranch] = useState<string>()
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState('')
  const boxRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)

  useEffect(() => {
    setBranch(undefined); setOpen(false); setErr('')
    if (!workDir) return
    let alive = true
    void client.git.branchOf(workDir).then((b) => { if (alive) setBranch(b) }).catch(() => { if (alive) setBranch(undefined) })
    return () => { alive = false }
  }, [workDir])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false) } }
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node
      if (!boxRef.current?.contains(t) && !menuRef.current?.contains(t)) setOpen(false)
    }
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('mousedown', onDoc)
    return () => { document.removeEventListener('keydown', onKey, true); document.removeEventListener('mousedown', onDoc) }
  }, [open])

  useLayoutEffect(() => {
    if (!open || !boxRef.current || !menuRef.current) return
    const a = boxRef.current.getBoundingClientRect()
    const m = menuRef.current.getBoundingClientRect()
    const pad = 8
    const left = Math.min(Math.max(a.left, pad), Math.max(pad, window.innerWidth - pad - m.width))
    const below = a.bottom + 4
    const top = below + m.height <= window.innerHeight - pad ? below : Math.max(pad, a.top - 4 - m.height)
    setAt((cur) => (cur && Math.abs(cur.left - left) < 0.5 && Math.abs(cur.top - top) < 0.5 ? cur : { left, top }))
  }, [open, list.length, err])

  if (!branch || !workDir || !visible) return null

  const toggle = () => {
    const next = !open
    setOpen(next)
    setErr('')
    if (!next) return
    setLoading(true)
    void client.git.branches(workDir).then((r) => {
      setList(r.branches)
      if (r.current) setBranch(r.current)
    }).catch((e) => setErr(errMsg(e))).finally(() => setLoading(false))
  }

  const pick = async (b: string) => {
    if (busy) return
    if (b === branch) { setOpen(false); return }
    setBusy(b); setErr('')
    try {
      await client.git.switchBranch(workDir, b)
      setBranch(b)
      setOpen(false)
    } catch (e) {
      setErr(errMsg(e))
    } finally { setBusy(null) }
  }

  return (
    <div ref={boxRef} data-branch-switcher className="relative shrink-0">
      <button data-branch-tag onClick={toggle} title={tr('当前分支：{branch}\n点击切换分支', { branch })}
        aria-expanded={open} aria-haspopup="menu"
        className="flex max-w-[150px] items-center gap-1 truncate rounded bg-[color:color-mix(in_srgb,var(--color-accent)_14%,transparent)] px-1.5 py-0.5 font-mono text-[10.5px] font-normal text-[var(--color-accent)] transition-colors hover:bg-[color:color-mix(in_srgb,var(--color-accent)_24%,transparent)]">
        <span className="truncate">{branch}</span>
        <ChevronDown className={cn('h-3 w-3 shrink-0 opacity-70 transition-transform', open && 'rotate-180')} />
      </button>
      {open && createPortal(
        <div ref={menuRef} data-branch-menu role="menu" style={{ left: at?.left ?? -9999, top: at?.top ?? -9999 }}
          className="fixed z-[1000] w-[240px] overflow-hidden rounded-md border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] shadow-2xl ring-1 ring-black/40">
          <div className="flex items-center justify-between px-2.5 py-1 text-[10.5px] text-[var(--color-text-muted)]">
            <span>{tr('本地分支')}</span>
            {loading && <span>{tr('加载中…')}</span>}
          </div>
          <div className="max-h-[300px] overflow-y-auto">
            {list.map((b) => {
              const cur = b === branch
              return (
                <button key={b} data-branch-item={b} role="menuitem" disabled={!!busy} onClick={() => void pick(b)}
                  title={cur ? tr('当前分支') : tr('切换到 {branch}', { branch: b })}
                  className={cn('flex w-full items-center gap-1.5 px-2.5 py-1 text-left text-[11.5px] font-mono transition-colors hover:bg-[var(--color-bg-hover)] disabled:opacity-50',
                    cur ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-secondary)]')}>
                  <GitBranch className="h-3 w-3 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{b}</span>
                  {busy === b ? <span className="text-[10px] text-[var(--color-text-muted)]">{tr('正在切换…')}</span>
                    : cur && <Check className="h-3 w-3 shrink-0" />}
                </button>
              )
            })}
            {!loading && !list.length && <div className="px-2.5 py-3 text-center text-[11.5px] text-[var(--color-text-muted)]">{tr('没有本地分支')}</div>}
          </div>
          {err && <div data-branch-error className="border-t border-[var(--color-border-subtle)] px-2.5 py-1.5 text-[11px] leading-snug text-[var(--color-danger)] break-words">{err}</div>}
        </div>,
        document.body,
      )}
    </div>
  )
}
