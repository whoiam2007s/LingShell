import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { tr } from '@lingshell/shared'
import { uiLayerBusy } from './ui/layer.js'

/**
 * 侧边面板的通用壳（左右共用）。
 *
 * 两种形态：
 * - 浮层（默认）：createPortal 挂到 document.body + fixed 定位，盖在对应区域上，带半透明遮罩；
 * - 内联（inline）：作为布局里的一列，不 portal、不遮罩、不盖住对话 / 终端，收起时 display:none 保留挂载
 *   （搜索词、滚动位置、选中项都还在）。宽度上限按父容器的 60% 算，保证旁边的内容不被挤没。
 *
 * 宽度都可拖：浮层贴内侧边缘拖；内联拖同一侧的边。双击恢复默认，宽度按 key 记在 localStorage。
 */
const MIN_W = 280
const MAX_RATIO = 0.5
const INLINE_MAX_RATIO = 0.6
/** 内联面板即使按比例放得下，也要给旁边的内容留出这么多像素，否则中间会被挤成 0 */
const INLINE_MIN_CONTENT = 360
/** 内联面板在父容器宽 pw 时的宽度上限：不超过 60%，且旁边内容至少留 INLINE_MIN_CONTENT，最低 MIN_W */
export const inlineMaxWidth = (pw: number) =>
  Math.max(MIN_W, Math.min(Math.floor(pw * INLINE_MAX_RATIO), Math.max(MIN_W, Math.floor(pw - INLINE_MIN_CONTENT))))
const storeKey = (k: string) => `sidePanel.width.${k}`
const maxW = () => Math.max(MIN_W, Math.floor(window.innerWidth * MAX_RATIO))

export function SidePanel({ open, onClose, side, widthClass, widthKey, inline, className, children }: {
  open: boolean
  onClose: () => void
  side: 'left' | 'right'
  /** 默认宽度（Tailwind 类）；没拖过时用它 */
  widthClass?: string
  /** 宽度记忆的 key；不传则按方向 + 默认宽度归类 */
  widthKey?: string
  /** 内联模式：占布局的一列（不浮层、不遮罩），用于常驻侧边面板 */
  inline?: boolean
  /** 内联时额外拼到容器上的类（比如 flex order） */
  className?: string
  children: ReactNode
}) {
  const base = 450
  const memKey = widthKey ?? `auto-${side}-${widthClass ?? base}`
  const boxRef = useRef<HTMLDivElement | null>(null)
  // 父容器宽度：内联时用它算宽度上限，拖中间分割线（改的是父容器宽度）或缩放窗口都会变
  const [parentW, setParentW] = useState(0)
  // 宽度上限：浮层按窗口一半；内联按父容器 60%，并且给旁边内容留 INLINE_MIN_CONTENT，避免把对话 / 终端挤没
  const maxFor = useCallback((pw?: number) => {
    if (inline) {
      const w = pw ?? boxRef.current?.parentElement?.getBoundingClientRect().width ?? 0
      if (w > 0) return inlineMaxWidth(w)
    }
    return maxW()
  }, [inline])
  const clampFor = useCallback((v: number, pw?: number) => Math.max(MIN_W, Math.min(maxFor(pw), v)), [maxFor])
  const [w, setW] = useState<number | undefined>(() => {
    const raw = localStorage.getItem(storeKey(memKey))
    const v = raw ? Number(raw) : NaN
    return Number.isFinite(v) && v >= MIN_W ? Math.max(MIN_W, Math.min(maxW(), v)) : undefined
  })
  // 顶部避让：应用标题栏（h-9 + 边框）不能被浮层盖住
  const [top, setTop] = useState(36)
  // 左右避让：活动栏（最左/最右的图标列）要给浮层让出位置，否则浮层会盖住它们
  const [inset, setInset] = useState({ left: 0, right: 0 })

  useEffect(() => {
    if (inline) return
    const bar = document.querySelector('[data-app-titlebar]')
    if (!(bar instanceof HTMLElement)) return
    const measure = () => setTop(bar.getBoundingClientRect().height)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(bar)
    return () => ro.disconnect()
  }, [inline])

  useEffect(() => {
    if (inline) return
    const l = document.querySelector('[data-activity-bar="left"]')
    const r = document.querySelector('[data-activity-bar="right"]')
    const measure = () => setInset({
      left: l instanceof HTMLElement ? Math.round(l.getBoundingClientRect().width) : 0,
      right: r instanceof HTMLElement ? Math.round(r.getBoundingClientRect().width) : 0,
    })
    measure()
    const ro = new ResizeObserver(measure)   // 图标缩放会改活动栏宽度，跟着重算
    if (l instanceof HTMLElement) ro.observe(l)
    if (r instanceof HTMLElement) ro.observe(r)
    return () => ro.disconnect()
  }, [inline])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  // 窗口变小后，记住的宽度可能超上限，重新夹一次
  useEffect(() => {
    const onResize = () => setW((v) => (v ? clampFor(v) : v))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [clampFor])

  // 内联：跟随父容器宽度（拖中间那条分割线改的是父容器宽度，不会触发 window.resize）。
  // 父容器变窄时把记住的宽度重新夹紧，避免把旁边的对话 / 终端挤没。
  useEffect(() => {
    if (!inline) return
    const el = boxRef.current?.parentElement
    if (!el) return
    const sync = () => {
      const pw = el.getBoundingClientRect().width
      if (pw <= 0) return
      setParentW(pw)
      setW((v) => (v === undefined ? v : Math.max(MIN_W, Math.min(inlineMaxWidth(pw), v))))
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [inline])

  // 拖动调宽：左侧面板拖右边缘（向右变宽），右侧面板拖左边缘（向左变宽）
  const onDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const cur = boxRef.current?.getBoundingClientRect().width ?? base
    // 内联时上限按拖动当下的父容器宽度算（父容器可能被分割线拖过）
    const pw = boxRef.current?.parentElement?.getBoundingClientRect().width ?? 0
    const startX = e.clientX
    const dir = side === 'left' ? 1 : -1
    const move = (ev: MouseEvent) => setW(clampFor(cur + dir * (ev.clientX - startX), pw || undefined))
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      const el = boxRef.current
      if (el) {
        const width = Math.round(el.getBoundingClientRect().width)
        if (width >= MIN_W) localStorage.setItem(storeKey(memKey), String(width))
      }
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }, [base, clampFor, memKey, side])

  const reset = useCallback(() => {
    setW(undefined)
    localStorage.removeItem(storeKey(memKey))
  }, [memKey])

  const fallback = widthClass ?? 'w-[450px]'
  const isLeft = side === 'left'
  const grabber = (
    <div
      data-side-panel-resize
      onMouseDown={onDown}
      onDoubleClick={reset}
      title={tr('拖动调整宽度，双击恢复默认')}
      className={`absolute top-0 z-20 h-full w-[5px] cursor-col-resize hover:bg-[var(--color-accent)]/35 active:bg-[var(--color-accent)]/55 ${isLeft ? 'right-0 translate-x-[2px]' : 'left-0 -translate-x-[2px]'}`}
    />
  )

  if (inline) {
    return (
      <div
        ref={boxRef}
        data-side-panel={side}
        data-side-panel-inline="true"
        style={{ width: w, maxWidth: parentW > 0 ? inlineMaxWidth(parentW) : undefined }}
        className={`relative h-full shrink-0 overflow-hidden border-[var(--color-border-default)] bg-[var(--color-bg-panel)] ${isLeft ? 'border-r' : 'border-l'} ${w ? '' : `${fallback} max-w-[60%]`} ${open ? '' : 'hidden'} ${className ?? ''}`}>
        {grabber}
        <div className="h-full overflow-hidden">{children}</div>
      </div>
    )
  }

  const el = (
    <div className="pointer-events-none fixed bottom-0 z-40 overflow-hidden" style={{ top, left: inset.left, right: inset.right }}>
      {/* 抽屉里下拉面板开着时点遮罩只关面板，不关抽屉 */}
      {open && <div onClick={() => { if (!uiLayerBusy()) onClose() }} className="pointer-events-auto absolute inset-0 bg-black/20 transition-opacity" />}
      <div
        ref={boxRef}
        data-side-panel={side}
        style={w ? { width: w } : undefined}
        className={`pointer-events-auto absolute top-0 h-full ${w ? '' : fallback} ${isLeft ? 'left-0 border-r' : 'right-0 border-l'} border-[var(--color-border-default)] bg-[var(--color-bg-panel)] shadow-2xl transition-transform duration-200 ease-out ${open ? 'translate-x-0' : isLeft ? '-translate-x-full' : 'translate-x-full'}`}>
        {grabber}
        {children}
      </div>
    </div>
  )
  return createPortal(el, document.body)
}
