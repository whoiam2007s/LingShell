// 新手引导与左右抽屉的状态迁移（纯函数）：走到「项目」步骤时展开项目面板、记住原来打开的抽屉，
// 离开该步骤 / 关闭引导时还原。App.tsx 的 onOnboardingStep / closeOnboarding 用这两个函数。
export type GuideDrawer = 'auth' | 'explorer' | 'git' | 'database' | 'projects' | null

/** 引导切到某一步：projects 步骤展开项目面板（记住原来抽屉）；离开该项目步骤时还原 */
export function guideDrawerStep(
  drawer: GuideDrawer, saved: GuideDrawer | undefined, stepId: string,
): { drawer: GuideDrawer; saved: GuideDrawer | undefined } {
  if (stepId === 'projects') return { drawer: 'projects', saved: drawer !== 'projects' ? drawer : saved }
  if (saved !== undefined) return { drawer: saved, saved: undefined }
  return { drawer, saved }
}

/** 关闭引导：还原进「项目」步骤前的抽屉 */
export function guideDrawerClose(
  drawer: GuideDrawer, saved: GuideDrawer | undefined,
): { drawer: GuideDrawer; saved: GuideDrawer | undefined } {
  return saved !== undefined ? { drawer: saved, saved: undefined } : { drawer, saved }
}
