// AppClient 的项目领域（文件 / 目录名用 projects，与主进程 apps/desktop/src/main/projects 对齐；
// 通道前缀是 project:）。项目 = 会话归组 + 共享记忆的管理单元，不是工作目录：
// 会话各自的工作目录独立；项目只在概览里登记涉及的目录（仅展示，不影响会话行为）。
// 主进程注册见 apps/desktop/src/main/projects/register.ts，渲染层实现见 apps/ui/src/client/transports/ipc/projects.ts
import type { ProjectActivity, ProjectInput, ProjectMeta, ProjectPatch, ProjectView } from '../types.js'

export interface ProjectsApi {
  project: {
    list(): Promise<ProjectView[]>
    create(input: ProjectInput): Promise<ProjectMeta>
    update(id: string, patch: ProjectPatch): Promise<ProjectMeta>
    /** 删除项目：其下会话变「未归类」，会话本身与历史不删 */
    remove(id: string): Promise<void>
    /** 会话改归属（null = 移出项目）；不动会话的工作目录 */
    setSessionProject(sessionId: string, projectId: string | null): Promise<void>
    activity(projectId: string, n?: number): Promise<ProjectActivity[]>
    clearActivity(projectId: string): Promise<void>
  }
}
