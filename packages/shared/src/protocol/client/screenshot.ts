// AppClient 的系统截图：主进程注册见 apps/desktop/src/main/screenshot/index.ts，渲染层实现见 apps/ui/src/client/transports/ipc/screenshot.ts
import type { ScreenshotStartOptions } from '../types.js'
export interface ScreenshotApi {
  // 触发一次系统截图：主进程捕获所有显示器并打开覆盖层；确认后经 app:event 'screenshot:captured' 回报 PNG 路径
  // 可指定模式（选区 / 活动窗口 / 全屏 / 全部显示器拼接）、延迟、已有图片或剪贴板图片
  screenshot: {
    start(opts?: ScreenshotStartOptions): Promise<void>
  }
}
