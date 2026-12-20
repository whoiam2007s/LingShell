import { ipcMain } from 'electron'
import { MemoryStore } from '@lingshell/config'
import { log, type MainContext } from '../core/index.js'
import { registerProject } from './register.js'

// 项目领域的对外入口（ipc.ts 装配用）。controller 用来同步内存里的会话归属，
// 避免运行中的会话下次 upsert 把旧 projectId 写回磁盘。
export function registerProjectIpc(ctx: MainContext, deps: { controller: { setSessionProject(sessionId: string, projectId: string | null): void } }) {
  const memory = new MemoryStore(ctx.paths.config)
  return registerProject({
    handle: (ch, fn) => ipcMain.handle(ch, fn),
    store: ctx.projectStore,
    progress: ctx.projectProgress,
    sessions: ctx.sessionStore,
    setSessionProject: (sid, pid) => deps.controller.setSessionProject(sid, pid),
    // 项目记忆卡落在 memory.json：按 scope=project 数一遍
    memoryCount: (pid) => memory.list().filter((c) => c.scope === 'project' && c.target === pid).length,
    log: (lv, m, data) => log(lv, 'main', 'project', m, data),
  })
}

export { registerProject, type ProjectIpcDeps } from './register.js'
