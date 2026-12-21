// 新手引导与左右抽屉的状态迁移（纯函数）：进入「项目」步骤展开项目面板并记住原抽屉，离开 / 关闭时还原。
import { describe, it, expect } from 'vitest'
import { guideDrawerStep, guideDrawerClose } from './guideDrawer.js'

describe('新手引导：抽屉状态迁移', () => {
  it('进入「项目」步骤：展开项目面板并记住原来打开的抽屉', () => {
    expect(guideDrawerStep('explorer', undefined, 'projects')).toEqual({ drawer: 'projects', saved: 'explorer' })
    // 原来没开抽屉（null）也要记住，离开时还原成 null
    expect(guideDrawerStep(null, undefined, 'projects')).toEqual({ drawer: 'projects', saved: null })
  })

  it('本来就在项目面板 / 再次进入「项目」步骤：不覆盖已记住的抽屉', () => {
    expect(guideDrawerStep('projects', undefined, 'projects')).toEqual({ drawer: 'projects', saved: undefined })
    expect(guideDrawerStep('projects', 'explorer', 'projects')).toEqual({ drawer: 'projects', saved: 'explorer' })
  })

  it('离开「项目」步骤：还原到进步骤前的抽屉', () => {
    expect(guideDrawerStep('projects', 'explorer', 'chat')).toEqual({ drawer: 'explorer', saved: undefined })
    expect(guideDrawerStep('projects', null, 'chat')).toEqual({ drawer: null, saved: undefined })
  })

  it('没进过「项目」步骤时切换步骤：抽屉不变', () => {
    expect(guideDrawerStep('git', undefined, 'chat')).toEqual({ drawer: 'git', saved: undefined })
  })

  it('关闭引导：有记住的抽屉就还原，没有就不动', () => {
    expect(guideDrawerClose('projects', 'database')).toEqual({ drawer: 'database', saved: undefined })
    expect(guideDrawerClose('projects', undefined)).toEqual({ drawer: 'projects', saved: undefined })
    expect(guideDrawerClose(null, null)).toEqual({ drawer: null, saved: undefined })
  })
})
