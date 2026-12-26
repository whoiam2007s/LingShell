import { describe, it, expect, vi, beforeEach } from 'vitest'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const handlers = vi.hoisted(() => ({} as {
  req?: (wc: unknown, permission: string, callback: (ok: boolean) => void, details: unknown) => void
  check?: (wc: unknown, permission: string, origin: string, details: unknown) => boolean
}))
vi.mock('electron', () => ({
  session: {
    defaultSession: {
      setPermissionRequestHandler: (fn: NonNullable<typeof handlers.req>) => { handlers.req = fn },
      setPermissionCheckHandler: (fn: NonNullable<typeof handlers.check>) => { handlers.check = fn },
    },
  },
}))

import { installSpeechPermissions, trustedAppUrl } from './permissions.js'

const uiRoot = resolve('ui-root-test')
const indexUrl = pathToFileURL(join(uiRoot, 'index.html')).href
const ballUrl = pathToFileURL(join(uiRoot, 'ball.html')).href
const evilFile = pathToFileURL(join(resolve('ui-root-test-other'), 'evil.html')).href
const devUrl = 'http://localhost:5183'
const devPage = `${devUrl}/index.html`

function ask(opts: {
  page: string
  requestingUrl?: string
  permission?: string
  isMainFrame?: boolean
  mediaTypes?: string[]
}) {
  let result: boolean | undefined
  handlers.req?.(
    { getURL: () => opts.page },
    opts.permission ?? 'media',
    (ok) => { result = ok },
    {
      isMainFrame: opts.isMainFrame ?? true,
      requestingUrl: opts.requestingUrl ?? opts.page,
      ...(opts.mediaTypes ? { mediaTypes: opts.mediaTypes } : {}),
    },
  )
  return result
}

function check(page: string, mediaType: string | undefined, requestingUrl?: string): boolean {
  return handlers.check?.(
    { getURL: () => page },
    'media',
    page,
    { isMainFrame: true, requestingUrl: requestingUrl ?? page, mediaType },
  ) ?? false
}

describe('语音麦克风权限', () => {
  beforeEach(() => {
    delete handlers.req
    delete handlers.check
    installSpeechPermissions(devUrl, uiRoot)
  })

  it('只信任 dev 同源和 ui 目录内的 file 页面', () => {
    expect(trustedAppUrl(devPage, new URL(devUrl).origin, uiRoot)).toBe(true)
    expect(trustedAppUrl(indexUrl, new URL(devUrl).origin, uiRoot)).toBe(true)
    expect(trustedAppUrl(ballUrl, new URL(devUrl).origin, uiRoot)).toBe(true)
    expect(trustedAppUrl(evilFile, new URL(devUrl).origin, uiRoot)).toBe(false)
    expect(trustedAppUrl('https://evil.example/', new URL(devUrl).origin, uiRoot)).toBe(false)
    expect(trustedAppUrl(evilFile, 'null', uiRoot)).toBe(false)
  })

  it('应用主页面 / 悬浮球主 frame 申请音频时放行', () => {
    expect(ask({ page: indexUrl, mediaTypes: ['audio'] })).toBe(true)
    expect(ask({ page: ballUrl, mediaTypes: ['audio'] })).toBe(true)
    expect(ask({ page: devPage, mediaTypes: ['audio'] })).toBe(true)
  })

  it('拒绝视频、子 frame 与外部 requestingUrl（即使顶层页面可信）', () => {
    expect(ask({ page: indexUrl, mediaTypes: ['audio', 'video'] })).toBe(false)
    expect(ask({ page: indexUrl, isMainFrame: false, mediaTypes: ['audio'] })).toBe(false)
    expect(ask({ page: indexUrl, requestingUrl: 'https://evil.example/frame.html', mediaTypes: ['audio'] })).toBe(false)
    expect(ask({ page: evilFile, mediaTypes: ['audio'] })).toBe(false)
  })

  it('权限检查同样校验页面与请求来源，只放行 audio', () => {
    expect(check(indexUrl, 'audio')).toBe(true)
    expect(check(indexUrl, 'video')).toBe(false)
    expect(check(indexUrl, 'audio', 'https://evil.example/frame.html')).toBe(false)
    expect(check(devPage, 'audio')).toBe(true)
  })
})
