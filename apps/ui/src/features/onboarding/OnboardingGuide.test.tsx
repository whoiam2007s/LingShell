// @vitest-environment jsdom
// 新手引导：推进 / 回退、完成与跳过写标记、Esc，以及「每个中文字符串都有英文词条」。
// 文案断言用 tr() 生成期望值，测试跑在中文还是英文界面下都成立。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'

const h = vi.hoisted(() => ({ save: vi.fn() }))
vi.mock('../../lib/systemSave.js', () => ({ saveSystemPatch: h.save }))

// jsdom 没有 matchMedia；appearance.ts（useLook 依赖）在模块顶层就调它，先补一个最小实现
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

const { OnboardingGuide } = await import('./OnboardingGuide.js')
const { ONBOARDING_STEPS, ONBOARDING_VERSION } = await import('./steps.js')
const { EN } = await import('../../../../../packages/shared/src/i18n/locales/en/index.js')
const { tr } = await import('@lingshell/shared')

const onClose = vi.fn()
const setup = () => render(<OnboardingGuide onClose={onClose} />)

describe('新手引导', () => {
  beforeEach(() => {
    cleanup()
    h.save.mockReset().mockResolvedValue(undefined)
    onClose.mockReset()
  })

  it('显示第 1 步与总步数', () => {
    setup()
    expect(screen.getByText(tr(ONBOARDING_STEPS[0].title))).toBeTruthy()
    expect(screen.getByText(tr('第 {n} / {total} 步', { n: 1, total: ONBOARDING_STEPS.length }))).toBeTruthy()
  })

  it('下一步 / 上一步', () => {
    setup()
    fireEvent.click(screen.getByTestId('onboarding-next'))
    expect(screen.getByText(tr(ONBOARDING_STEPS[1].title))).toBeTruthy()
    fireEvent.click(screen.getByTestId('onboarding-prev'))
    expect(screen.getByText(tr(ONBOARDING_STEPS[0].title))).toBeTruthy()
  })

  it('最后一步点完成：写标记并关闭', () => {
    setup()
    for (let i = 0; i < ONBOARDING_STEPS.length - 1; i++) fireEvent.click(screen.getByTestId('onboarding-next'))
    expect(screen.getByText(tr(ONBOARDING_STEPS[ONBOARDING_STEPS.length - 1].title))).toBeTruthy()
    fireEvent.click(screen.getByTestId('onboarding-next'))
    expect(h.save).toHaveBeenCalledWith({ onboardingDoneVersion: ONBOARDING_VERSION })
    expect(onClose).toHaveBeenCalled()
  })

  it('跳过：写标记并关闭', () => {
    setup()
    fireEvent.click(screen.getByTestId('onboarding-skip'))
    expect(h.save).toHaveBeenCalledWith({ onboardingDoneVersion: ONBOARDING_VERSION })
    expect(onClose).toHaveBeenCalled()
  })

  it('Esc 等于跳过', () => {
    setup()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(h.save).toHaveBeenCalledWith({ onboardingDoneVersion: ONBOARDING_VERSION })
    expect(onClose).toHaveBeenCalled()
  })

  it('切到「项目」步骤时通知宿主展开项目面板', () => {
    const onStep = vi.fn()
    render(<OnboardingGuide onClose={onClose} onStep={onStep} />)
    expect(onStep).toHaveBeenLastCalledWith(ONBOARDING_STEPS[0])
    fireEvent.click(screen.getByTestId('onboarding-next'))
    fireEvent.click(screen.getByTestId('onboarding-next'))
    const projectsStep = ONBOARDING_STEPS.find((s) => s.id === 'projects')
    expect(projectsStep?.selector).toBe('[data-onboarding="projects-panel"]')
    expect(onStep).toHaveBeenLastCalledWith(projectsStep)
  })

  it('每一步都有唯一的高亮选择器（不重复介绍同一个区域）', () => {
    const selectors = ONBOARDING_STEPS.map((s) => s.selector)
    expect(new Set(selectors).size).toBe(selectors.length)
  })

  it('每条引导文案都有英文词条', () => {
    for (const s of ONBOARDING_STEPS) {
      expect(EN[s.title], `步骤标题：${s.title}`).toBeTruthy()
      expect(EN[s.body], `步骤正文：${s.body.slice(0, 30)}`).toBeTruthy()
    }
    for (const k of ['新手引导', '第 {n} / {total} 步', '跳过引导', '重新查看新手引导', '跳过', '上一步', '下一步', '完成']) {
      expect(EN[k], `界面文案：${k}`).toBeTruthy()
    }
  })
})
