// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadTermPanelOpen, saveTermPanelOpen } from './termPanelPrefs.js'

describe('termPanelPrefs', () => {
  beforeEach(() => localStorage.clear())

  it('默认显示', () => {
    expect(loadTermPanelOpen()).toBe(true)
  })

  it('记住隐藏与重新显示', () => {
    saveTermPanelOpen(false)
    expect(localStorage.getItem('term.panelHidden')).toBe('1')
    expect(loadTermPanelOpen()).toBe(false)
    saveTermPanelOpen(true)
    expect(localStorage.getItem('term.panelHidden')).toBe('0')
    expect(loadTermPanelOpen()).toBe(true)
  })

  it('存储不可用时退回默认显示且不抛错', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    expect(loadTermPanelOpen()).toBe(true)
    expect(() => saveTermPanelOpen(false)).not.toThrow()
    get.mockRestore(); set.mockRestore()
  })
})
