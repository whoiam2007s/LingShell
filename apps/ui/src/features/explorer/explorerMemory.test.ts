import { describe, it, expect } from 'vitest'
import { validLastDir } from './explorerMemory.js'

describe('资源管理器记住的目录', () => {
  it('本地面板的 / 只是兜底，不能当初始根', () => {
    expect(validLastDir('/', false)).toBeUndefined()
  })
  it('远端的 / 是正常的根', () => {
    expect(validLastDir('/', true)).toBe('/')
  })
  it('正常路径原样返回，空值当作没有', () => {
    expect(validLastDir('D:\\projects\\LingShell\\source', false)).toBe('D:\\projects\\LingShell\\source')
    expect(validLastDir('C:\\Users\\Administrator', false)).toBe('C:\\Users\\Administrator')
    expect(validLastDir(undefined, false)).toBeUndefined()
    expect(validLastDir('', true)).toBeUndefined()
  })
})
