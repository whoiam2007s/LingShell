import { defineConfig } from 'vitest/config'

// 用例会反复启动假 CLI 子进程（Windows 上经 cmd.exe），并行跑测试时单条可能超过
// vitest 默认 5 秒超时；放宽超时，并把范围限定到 src（dist 里有编译后的同名测试）。
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    hookTimeout: 60_000,
    testTimeout: 60_000,
  },
})
