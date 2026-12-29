// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, fireEvent, waitFor } from '@testing-library/react'

const getUsage = vi.fn()
vi.mock('../../client/index.js', () => ({
  client: {
    external: {
      getUsage: (...args: unknown[]) => getUsage(...args),
    },
    on: () => () => {},
  },
}))

const { ExternalUsageMenu } = await import('./ExternalUsageMenu.js')
const { ExternalEffortMenu } = await import('./ExternalEffortMenu.js')

describe('ExternalUsageMenu', () => {
  beforeEach(() => {
    getUsage.mockReset()
  })

  it('打开后展示套餐额度窗口、剩余百分比、余额与上下文剩余，并支持刷新', async () => {
    getUsage.mockResolvedValue({
      platform: 'claude',
      draftId: 'd1',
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
      },
      updatedAt: Date.now(),
    })
    const { container } = render(<ExternalUsageMenu platform="claude" draftId="d1" cwd="/tmp" />)
    fireEvent.click(container.querySelector('[data-external-usage-trigger]')!)
    await waitFor(() => expect(getUsage).toHaveBeenCalledWith(expect.objectContaining({ platform: 'claude', draftId: 'd1', cwd: '/tmp' })))
    const five = await waitFor(() => {
      const el = container.querySelector('[data-usage-window="five_hour"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(five.textContent).toContain('42.5')
    expect(five.textContent).toContain('57.5')
    expect(five.textContent).toContain('1 小时后重置')
    const menu = container.querySelector('[data-external-usage-menu]')!
    expect(menu.textContent).toContain('max')
    expect(menu.textContent).toContain('12.50')
    expect(menu.textContent).toContain('USD')
    expect(menu.textContent).toContain('2.5K / 200K')
    expect(menu.textContent).toContain('198K tokens')
    expect(menu.textContent).toContain('$0.0123')
    expect(container.querySelector('[data-external-usage-trigger]')?.textContent).toContain('5 小时 剩 57.5%')

    fireEvent.click(container.querySelector('[data-external-usage-refresh]')!)
    await waitFor(() => expect(getUsage).toHaveBeenLastCalledWith(expect.objectContaining({ refresh: true })))
  })

  it('无套餐额度时展示说明；未打开时用历史 token 作为消耗展示', async () => {
    getUsage.mockResolvedValue({
      platform: 'claude',
      quota: { available: false, windows: [], note: '当前账号没有可用的套餐额度信息（按量计费）' },
      updatedAt: Date.now(),
    })
    const { container } = render(
      <ExternalUsageMenu platform="claude" draftId="d2" cwd="/tmp" detailUsage={{ inputTokens: 100, outputTokens: 20 }} />,
    )
    expect(container.querySelector('[data-external-usage-trigger]')?.textContent).toContain('120 tokens')
    fireEvent.click(container.querySelector('[data-external-usage-trigger]')!)
    await waitFor(() => expect(container.querySelector('[data-external-usage-menu]')?.textContent).toContain('按量计费'))
    const menu = container.querySelector('[data-external-usage-menu]')
    expect(menu?.textContent).toContain('120')
    expect(menu?.textContent).toContain('上下文')
  })
})

describe('ExternalEffortMenu', () => {
  it('显示当前思考等级并回调选择', () => {
    const onPick = vi.fn()
    const { container } = render(
      <ExternalEffortMenu
        efforts={[
          { id: 'low', description: '更快' },
          { id: 'high', description: '更深入' },
          { id: 'max' },
        ]}
        current="high"
        onPick={onPick}
      />,
    )
    const trigger = container.querySelector('[data-external-effort-picker]')!
    expect(trigger.textContent).toContain('思考：高')
    fireEvent.click(trigger)
    expect(container.querySelector('[data-external-effort-menu]')?.textContent).toContain('最高')
    fireEvent.click(container.querySelector('[data-external-effort="max"]')!)
    expect(onPick).toHaveBeenCalledWith('max')
  })
})
