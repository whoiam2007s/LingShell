// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, fireEvent, waitFor } from '@testing-library/react'
import { fmtCost, type ExternalPlatformInfo } from '@lingshell/shared'

const getUsage = vi.fn()
vi.mock('../../client/index.js', () => ({
  client: {
    external: {
      getUsage: (...args: unknown[]) => getUsage(...args),
    },
    on: () => () => {},
  },
}))
vi.mock('../../lib/appearance.js', () => ({ useLook: () => ({ look: { uiEffects: false } }) }))

if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}
if (typeof ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
}
if (typeof HTMLCanvasElement !== 'undefined') {
  const noop = () => {}
  const gradient = { addColorStop: noop }
  const ctx2d = new Proxy(
    { createLinearGradient: () => gradient, measureText: () => ({ width: 0 }) },
    {
      get: (target, key) => (key in target ? target[key as keyof typeof target] : typeof key === 'string' ? noop : undefined),
      set: () => true,
    },
  )
  HTMLCanvasElement.prototype.getContext = (() => ctx2d) as unknown as HTMLCanvasElement['getContext']
}

const { ExternalUsageStrip } = await import('./ExternalUsageMenu.js')
const { ExternalUsageModal } = await import('./ExternalUsageModal.js')
const { ExternalModelPicker } = await import('./ExternalModelPicker.js')

const platform = { id: 'claude', label: 'Claude Code' } as ExternalPlatformInfo

function usageState(overrides: Record<string, unknown> = {}) {
  return {
    snapshot: {
      platform: 'claude' as const,
      quota: {
        available: true,
        plan: 'max',
        windows: [
          { id: 'five_hour', label: '5 小时额度', usedPercent: 42.5, remainingPercent: 57.5, resetsAt: Date.now() + 3_600_000 },
          { id: 'seven_day', usedPercent: 18, remainingPercent: 82 },
          { id: 'extra_usage', usedPercent: 25, remainingPercent: 75, usedAmount: 12.5, limitAmount: 50, currency: 'USD' },
        ],
        credits: { hasCredits: true, balance: '12.50' },
      },
      updatedAt: Date.now(),
    },
    session: {
      totalTokens: 2400,
      inputTokens: 1200,
      outputTokens: 300,
      cacheReadTokens: 800,
      cacheWriteTokens: 100,
      costUsd: 0.0123,
      contextUsedTokens: 2500,
      contextMaxTokens: 200000,
      contextUsedPercent: 1.25,
      contextRemainingTokens: 197500,
      lastInputTokens: 1200,
      lastOutputTokens: 300,
      lastCacheReadTokens: 800,
      lastDurationMs: 3000,
    },
    loading: false,
    error: '',
    targetKey: 'claude:s1',
    reload: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }
}

describe('ExternalUsageStrip', () => {
  it('用原生 UsageStrip 口径展示速度、缓存率、总量和上下文圆环，点击圆环查看用量', () => {
    const onOpen = vi.fn()
    const { container } = render(<ExternalUsageStrip usage={usageState() as never} onOpen={onOpen} />)
    const strip = container.querySelector('[data-usage-strip]')!
    expect(strip.textContent).toContain('100 tok/s')
    expect(strip.textContent).toContain('40.0%')
    expect(strip.textContent).toContain('2.4K')
    expect(strip.textContent).toContain('1%')
    const ring = container.querySelector('[data-ctx-ring]') as HTMLButtonElement
    expect(ring.title).toContain('点击查看用量')
    fireEvent.click(ring)
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('没有用量和上下文时不显示占位', () => {
    const { container } = render(
      <ExternalUsageStrip usage={usageState({ snapshot: undefined, session: undefined }) as never} onOpen={() => {}} />,
    )
    expect(container.querySelector('[data-usage-strip]')).toBeNull()
  })
})

describe('ExternalUsageModal', () => {
  beforeEach(() => {
    getUsage.mockReset()
  })

  it('展示会话用量与最近一次请求，可切套餐额度并刷新', async () => {
    const usage = usageState()
    const onClose = vi.fn()
    const { container } = render(
      <ExternalUsageModal open onClose={onClose} platform={platform} usage={usage as never} />,
    )
    expect(container.querySelector('[data-external-usage-modal]')).not.toBeNull()
    const text = container.textContent ?? ''
    expect(text).toContain('2.4K')
    expect(text).toContain('2.5K / 200K')
    expect(text).toContain('100 tok/s')
    expect(text).toContain('40.0%')
    expect(text).toContain(fmtCost(0.0123, 'USD'))

    fireEvent.click(container.querySelector('[data-external-usage-view="quota"]')!)
    await waitFor(() => expect(container.querySelector('[data-usage-window="five_hour"]')).not.toBeNull())
    const five = container.querySelector('[data-usage-window="five_hour"]')!
    expect(five.textContent).toContain('42.5')
    expect(five.textContent).toContain('57.5')
    expect(five.textContent).toContain('1 小时后重置')
    const quotaText = container.textContent ?? ''
    expect(quotaText).toContain('max')
    expect(quotaText).toContain('12.50')
    expect(quotaText).toContain('USD')

    fireEvent.click(container.querySelector('[data-external-usage-refresh]')!)
    await waitFor(() => expect(usage.reload).toHaveBeenCalledWith(true))
  })

  it('无套餐额度时展示说明；无会话用量时展示空态', async () => {
    const usage = usageState({
      snapshot: {
        platform: 'claude',
        quota: { available: false, windows: [], note: '当前账号没有可用的套餐额度信息（按量计费）' },
        updatedAt: Date.now(),
      },
      session: undefined,
    })
    const { container } = render(
      <ExternalUsageModal open onClose={() => {}} platform={platform} usage={usage as never} />,
    )
    expect(container.textContent).toContain('暂无本会话用量记录')
    fireEvent.click(container.querySelector('[data-external-usage-view="quota"]')!)
    await waitFor(() => expect(container.textContent).toContain('按量计费'))
  })
})

describe('ExternalModelPicker', () => {
  it('合并展示模型和思考等级，面板内切换模型、思考等级并进入用量', () => {
    const onPick = vi.fn()
    const onPickEffort = vi.fn()
    const onViewUsage = vi.fn()
    const { container } = render(
      <ExternalModelPicker
        models={[
          { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', isDefault: true, description: '主力模型' },
          { id: 'deepseek-flash', label: 'DeepSeek Flash' },
        ]}
        current="deepseek-v4-pro"
        efforts={[
          { id: 'low', description: '更快' },
          { id: 'high', description: '更深入' },
          { id: 'max' },
        ]}
        currentEffort="high"
        onPick={onPick}
        onPickEffort={onPickEffort}
        onViewUsage={onViewUsage}
      />,
    )
    const trigger = container.querySelector('[data-external-model-picker]')!
    expect(trigger.textContent).toContain('DeepSeek V4 Pro')
    expect(trigger.textContent).toContain('高')
    expect(trigger.textContent).not.toContain('思考：')

    fireEvent.click(trigger)
    expect(container.querySelector('[data-external-model-menu]')).not.toBeNull()
    expect(container.querySelector('[data-external-model-picker-panel]')).not.toBeNull()
    expect(container.querySelector('[data-thinking-bar]')?.textContent).toContain('高')

    fireEvent.click(container.querySelector('[data-external-model="deepseek-flash"]')!)
    expect(onPick).toHaveBeenCalledWith('deepseek-flash')

    fireEvent.click(trigger)
    fireEvent.keyDown(container.querySelector('[data-thinking-track]')!, { key: 'ArrowRight' })
    expect(onPickEffort).toHaveBeenCalledWith('max')

    fireEvent.click(container.querySelector('[data-usage-entry]')!)
    expect(onViewUsage).toHaveBeenCalledTimes(1)
  })
})
