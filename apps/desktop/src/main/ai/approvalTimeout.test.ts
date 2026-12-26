import { describe, it, expect } from 'vitest'
import { confirmTimeoutAnswer } from './approvalTimeout.js'

describe('确认卡超时默认行为', () => {
  it('默认拒绝保持超时拒绝', () => {
    expect(confirmTimeoutAnswer('deny')).toEqual({ result: 'timeout', answer: { decision: 'deny' } })
  })
  it('设置为允许时超时放行', () => {
    expect(confirmTimeoutAnswer('allow')).toEqual({ result: 'timeout-allow', answer: { decision: 'allow' } })
  })
})
