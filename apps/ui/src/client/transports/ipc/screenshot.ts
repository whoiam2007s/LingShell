// AppClient 系统截图的 IPC 实现（接口见 packages/shared/src/protocol/client/screenshot.ts，主进程见 apps/desktop/src/main/screenshot/index.ts）
import type { ScreenshotApi, ScreenshotStartOptions } from '@lingshell/shared'

export function createScreenshotIpc(): ScreenshotApi {
  return {
    screenshot: {
      start: (opts?: ScreenshotStartOptions) => window.electronAPI.invoke('screenshot:start', opts) as Promise<void>,
    },
  }
}
