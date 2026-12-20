// read_image 工具卡里的图片路径 + 缩略图列表：滚到可见再读图，点任意一项打开图片查看器。
import { useContext, useEffect, useRef, useState } from 'react'
import { ImageOff, Loader2 } from 'lucide-react'
import { previewMime, tr, type MsgAttachment } from '@lingshell/shared'
import { client } from '../../../client/index.js'
import { ImageViewer } from '../../../components/ImageViewer.js'
import { storedImage } from '../../../lib/imageSrc.js'
import { resolveLocalImagePath } from '../../../lib/localImage.js'
import { ChatWorkDirContext } from '../chatWorkDir.js'

const IMAGE_ID_RE = /^(?:img_[a-z0-9]+|[a-f0-9]{32,})$/i

/** read_image 的 paths 入参：数组，或模型偶尔给的逗号 / 换行分隔文本 */
export function parseImagePaths(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\n,，;；]+/) : []
  return list.map((x) => String(x).trim()).filter(Boolean)
}

interface Thumb {
  raw: string
  src?: string
  name?: string
  localPath?: string
  loading?: boolean
  failed?: boolean
}

export function ReadImageStrip({ paths, terminalId }: { paths: string[]; terminalId?: string }) {
  const workDir = useContext(ChatWorkDirContext)
  const boxRef = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(false)
  const [thumbs, setThumbs] = useState<Thumb[]>([])
  const [viewer, setViewer] = useState<{ items: MsgAttachment[]; index: number } | null>(null)

  // 历史会话里可能有很多 read_image 卡片：滚进视口才开始读文件 / 走 SFTP
  useEffect(() => {
    if (seen) return
    const el = boxRef.current
    if (!el) return
    if (typeof IntersectionObserver === 'undefined') { setSeen(true); return }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect() }
    })
    io.observe(el)
    return () => io.disconnect()
  }, [seen])

  useEffect(() => {
    if (!seen || !paths.length) return
    let alive = true
    setThumbs(paths.map((raw) => ({ raw, loading: true })))
    void (async () => {
      let scope: 'local' | { terminalId: string } = 'local'
      if (terminalId) {
        const t = (await client.terminal.list().catch(() => [])).find((x) => x.id === terminalId)
        if (t?.type === 'ssh') scope = { terminalId }
      }
      const list = await Promise.all(paths.map(async (raw): Promise<Thumb> => {
        try {
          if (IMAGE_ID_RE.test(raw)) {
            const src = await storedImage(raw)
            return src ? { raw, src, name: raw } : { raw, failed: true }
          }
          if (scope !== 'local') {
            const d = await client.preview.read(scope, raw)
            if (d.kind !== 'image' || !d.base64) return { raw, failed: true }
            return { raw, src: `data:${previewMime(d.name)};base64,${d.base64}`, name: d.name }
          }
          const abs = resolveLocalImagePath(raw, workDir)
          if (!abs) return { raw, failed: true }
          const d = await client.preview.read('local', abs)
          if (d.kind !== 'image' || !d.base64) return { raw, failed: true }
          return {
            raw, name: d.name,
            src: `data:${previewMime(d.name)};base64,${d.base64}`,
            ...(abs.startsWith('~') ? {} : { localPath: abs }),
          }
        } catch { return { raw, failed: true } }
      }))
      if (alive) setThumbs(list)
    })()
    return () => { alive = false }
  }, [seen, paths, terminalId, workDir])

  const items: Thumb[] = thumbs.length === paths.length ? thumbs : paths.map((raw) => ({ raw, loading: true }))
  const loaded = items.filter((t): t is Thumb & { src: string } => !!t.src)

  const openAt = (i: number) => {
    const cur = items[i]
    if (!cur?.src) return
    const vi = loaded.findIndex((t) => t === cur)
    setViewer({
      items: loaded.map((t) => ({
        kind: 'image' as const,
        name: t.name || t.raw.split(/[\\/]/).pop() || t.raw,
        src: t.src,
        ...(t.localPath ? { path: t.localPath } : {}),
      })),
      index: Math.max(0, vi),
    })
  }

  if (!paths.length) return null
  return (
    <div ref={boxRef} data-read-image-list className="border-t border-[var(--color-border-subtle)] bg-[var(--color-bg-base)] px-2.5 py-1.5">
      <div className="flex flex-col gap-1">
        {items.map((t, i) => (
          <button key={`${t.raw}:${i}`} type="button" data-read-image-item={t.raw} disabled={!t.src}
            onClick={() => openAt(i)} title={t.src ? tr('点击查看文件') : t.failed ? tr('无法读取图片：{name}', { name: t.raw.split(/[\\/]/).pop() || t.raw }) : undefined}
            className={`flex w-full items-center gap-2 rounded px-1 py-0.5 text-left ${t.src ? 'cursor-zoom-in hover:bg-[var(--color-bg-hover)]' : 'cursor-default'}`}>
            {t.src
              ? <img src={t.src} alt={t.name ?? ''} loading="lazy" className="h-11 w-11 shrink-0 rounded border border-[var(--color-border-subtle)] object-cover" />
              : (
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded border border-[var(--color-border-subtle)] bg-[var(--color-bg-raised)] text-[var(--color-text-muted)]">
                  {t.failed ? <ImageOff className="h-4 w-4" /> : <Loader2 className="h-4 w-4 animate-spin-slow" />}
                </span>
              )}
            <span className="min-w-0 flex-1 break-all font-mono text-[11px] text-[var(--color-text-secondary)]">{t.raw}</span>
          </button>
        ))}
      </div>
      {viewer && <ImageViewer items={viewer.items} index={viewer.index} onClose={() => setViewer(null)} />}
    </div>
  )
}
