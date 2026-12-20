// 贴图置顶窗口：无边框透明窗口，按住图片拖动，右上角关闭（Esc 也可关）
import { tr } from '@lingshell/shared/i18n'
interface PinAPI {
  onInit(h: (v: { dataUrl: string; ratio?: number }) => void): () => void
  close(): void
}
const api = (window as unknown as { pinAPI?: PinAPI }).pinAPI
const root = document.getElementById('root')
if (root) {
  const style = document.createElement('style')
  style.textContent = `
    .pin-wrap{position:relative;width:100%;height:100%;-webkit-app-region:drag;border-radius:10px;overflow:hidden;box-shadow:0 8px 28px rgba(0,0,0,.35);background:rgba(0,0,0,.01)}
    #pin-img{display:block;width:100%;height:100%;object-fit:fill;-webkit-user-drag:none;pointer-events:none}
    #pin-close{position:absolute;top:6px;right:6px;width:24px;height:24px;border:0;border-radius:999px;background:rgba(0,0,0,.55);color:#fff;font-size:17px;line-height:22px;cursor:pointer;-webkit-app-region:no-drag;opacity:.78;padding:0}
    #pin-close:hover{opacity:1;background:rgba(0,0,0,.85)}
  `
  document.head.appendChild(style)
  const wrap = document.createElement('div')
  wrap.className = 'pin-wrap'
  const img = document.createElement('img')
  img.id = 'pin-img'
  img.alt = ''
  img.draggable = false
  const btn = document.createElement('button')
  btn.id = 'pin-close'
  const closeLabel = () => tr('关闭')
  btn.title = closeLabel()
  btn.textContent = '×'
  btn.addEventListener('click', (e) => { e.stopPropagation(); api?.close() })
  wrap.append(img, btn)
  root.appendChild(wrap)
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') api?.close() })
  api?.onInit((v) => {
    if (typeof v?.dataUrl === 'string') img.src = v.dataUrl
  })
}
