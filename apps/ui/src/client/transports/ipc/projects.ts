// AppClient 项目领域的 IPC 实现（接口见 packages/shared/src/protocol/client/projects.ts，主进程见 apps/desktop/src/main/projects/register.ts）
import type { ProjectActivity, ProjectsApi, ProjectInput, ProjectMeta, ProjectPatch, ProjectView } from '@lingshell/shared'

export function createProjectsIpc(): ProjectsApi {
  return {
    project: {
      list: () => window.electronAPI.invoke('project:list') as Promise<ProjectView[]>,
      create: (input: ProjectInput) => window.electronAPI.invoke('project:create', input) as Promise<ProjectMeta>,
      update: (id: string, patch: ProjectPatch) => window.electronAPI.invoke('project:update', id, patch) as Promise<ProjectMeta>,
      remove: (id: string) => window.electronAPI.invoke('project:remove', id) as Promise<void>,
      setSessionProject: (sid: string, pid: string | null) => window.electronAPI.invoke('project:setSessionProject', sid, pid) as Promise<void>,
      activity: (pid: string, n?: number) => window.electronAPI.invoke('project:activity', pid, n) as Promise<ProjectActivity[]>,
      clearActivity: (pid: string) => window.electronAPI.invoke('project:clearActivity', pid) as Promise<void>,
    },
  }
}
