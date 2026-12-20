// @vitest-environment jsdom
// 最高推理档判定：只有该模型可用档位里的最后一档才触发电流环绕动效。
import { describe, it, expect, vi } from 'vitest'
vi.mock('../../lib/appearance.js', () => ({ useLook: () => ({ look: { uiEffects: true } }) }))

import { THINKING_LEVELS } from '@lingshell/shared'
import { electricLevelOf, isMaxThinkingLevel } from './ThinkingBar.js'

describe('isMaxThinkingLevel', () => {
  it('四档里只有 high 算最高档', () => {
    expect(isMaxThinkingLevel('high', THINKING_LEVELS)).toBe(true)
    expect(isMaxThinkingLevel('medium', THINKING_LEVELS)).toBe(false)
    expect(isMaxThinkingLevel('low', THINKING_LEVELS)).toBe(false)
    expect(isMaxThinkingLevel('off', THINKING_LEVELS)).toBe(false)
  })

  it('档位列表不含 high 时按列表最后一项判定；单档不触发', () => {
    expect(isMaxThinkingLevel('high', ['off', 'low', 'high'])).toBe(true)
    expect(isMaxThinkingLevel('low', ['off', 'low'])).toBe(true)
    expect(isMaxThinkingLevel('high', ['high'])).toBe(false)
  })
})

describe('electricLevelOf', () => {
  it('高=3（快），中=2，低=1（慢），关=0', () => {
    expect(electricLevelOf('high', THINKING_LEVELS)).toBe(3)
    expect(electricLevelOf('medium', THINKING_LEVELS)).toBe(2)
    expect(electricLevelOf('low', THINKING_LEVELS)).toBe(1)
    expect(electricLevelOf('off', THINKING_LEVELS)).toBe(0)
  })

  it('单档或档位不在列表里不触发', () => {
    expect(electricLevelOf('high', ['high'])).toBe(0)
    expect(electricLevelOf('medium', ['off', 'high'])).toBe(0)
    expect(electricLevelOf('low', ['off', 'high'])).toBe(0)
  })
})
