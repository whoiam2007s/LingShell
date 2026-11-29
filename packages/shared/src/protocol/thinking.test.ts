import { describe, it, expect } from 'vitest'
import {
  THINKING_LEVELS, thinkingLevelsOf, thinkingLevelsOfModel, thinkingSupportedModel,
  thinkingWireOf, thinkingWireOfModel,
} from './types.js'

describe('思考档位：所有模型都给四档', () => {
  it('任何厂商 / 模型都有 off / low / medium / high', () => {
    for (const p of ['deepseek', 'openai', 'openai-compatible', 'anthropic', 'ollama', 'volcengine', 'hunyuan']) {
      expect(thinkingLevelsOfModel(p, 'any-model'), p).toEqual(THINKING_LEVELS)
      expect(thinkingSupportedModel(p, 'any-model'), p).toBe(true)
    }
  })

  it('已核对厂商用自己的线上值；未声明的按 OpenAI 官方 reasoningEffort 词汇', () => {
    // 厂商级表照旧
    expect(thinkingWireOfModel('deepseek', undefined, 'high')).toBe('max')
    expect(thinkingWireOfModel('glm', undefined, 'high')).toBe('max')
    // 不再因模型名置灰：gpt-4o / deepseek-chat / gemini-1.5 等也照常给值
    expect(thinkingWireOfModel('openai', 'gpt-4o', 'high')).toBe('high')
    expect(thinkingWireOfModel('deepseek', 'deepseek-chat', 'medium')).toBe('high')
    expect(thinkingWireOfModel('gemini', 'gemini-1.5-pro', 'medium')).toBe('medium')
    // 未登记厂商（含 openai 兼容 / anthropic）回退通用词汇
    expect(thinkingWireOfModel('openai-compatible', 'my-model', 'medium')).toBe('medium')
    expect(thinkingWireOfModel('anthropic', 'claude-sonnet', 'low')).toBe('low')
    expect(thinkingWireOfModel('volcengine', 'x', 'high')).toBe('high')
    // 「关」= 支持但不发参数
    expect(thinkingWireOfModel('openai', undefined, 'off')).toBeNull()
  })

  it('没选档位 = 一个参数都不发', () => {
    expect(thinkingWireOfModel('deepseek', undefined, undefined)).toBeUndefined()
    expect(thinkingWireOfModel('openai-compatible', 'x', undefined)).toBeUndefined()
  })

  it('老接口行为一致；四档顺序固定', () => {
    expect(thinkingWireOf('deepseek', 'low')).toBe('low')
    expect(thinkingWireOf('openai-compatible', 'high')).toBe('high')
    expect(thinkingLevelsOf('openai-compatible')).toEqual(THINKING_LEVELS)
    expect(THINKING_LEVELS).toEqual(['off', 'low', 'medium', 'high'])
  })
})
