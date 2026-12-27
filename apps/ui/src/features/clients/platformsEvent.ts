// 设置里保存 / 重新检测外部客户端后通知页面刷新平台信息
export const EXTERNAL_PLATFORMS_EVENT = 'lingshell:external-platforms-changed'

export function emitExternalPlatformsChanged(): void {
  window.dispatchEvent(new Event(EXTERNAL_PLATFORMS_EVENT))
}
