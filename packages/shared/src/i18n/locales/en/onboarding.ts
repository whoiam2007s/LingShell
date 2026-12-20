// 英文译文：新手引导（apps/ui/src/features/onboarding/steps.ts 与 OnboardingGuide.tsx）
export const onboarding: Record<string, string> = {
  // OnboardingGuide.tsx：卡片外壳
  '新手引导': 'Getting started',
  '第 {n} / {total} 步': 'Step {n} of {total}',
  '跳过引导': 'Skip tour',
  '重新查看新手引导': 'Replay the tour',
  '跳过': 'Skip',
  '上一步': 'Back',
  '下一步': 'Next',
  '完成': 'Done',

  // steps.ts：9 步，一步一个区域
  '顶部标题栏：全局入口': 'Title bar: global entries',
  '左边是主机面板和主机仪表盘；中间搜索框（Ctrl+K）能搜主机、会话、命令和帮助；右边是用量统计、帮助、设置，有新版本时这里会出现更新提示，启用应用锁后还有锁定按钮。': 'On the left are the hosts panel and host dashboard; the search box (Ctrl+K) searches hosts, sessions, commands and help; on the right are usage, help and settings — update prompts appear here when there is a new version, and a lock button when app lock is enabled.',

  '左侧活动栏：各功能入口': 'Left activity bar: feature entries',
  '从上到下：项目、资源管理器（当前会话目录）、Git、会话授权 / 执行记录、记忆库；分隔线后是数据库、表格查看、接口调试、部署评审。点图标打开对应抽屉，再点一次收起。': 'Top to bottom: Projects, Explorer (current session folder), Git, session authorization / execution log, and Memory; below the divider are Database, Table viewer, API debug and Deploy review. Click an icon to open its drawer, click again to close.',

  '项目：把会话归到一起': 'Projects: group sessions together',
  '左侧展开的是项目面板（点活动栏的「项目」可展开 / 收起）：顶部「新建」创建项目并设置主目录，会话可拖进项目、置顶或归档；同一项目的会话共享项目记忆与自动进展。面板顶部能搜索标题、对话内容和执行过的命令。': 'The projects panel is open on the left (click Projects in the activity bar to open or close it): click New at the top to create a project and set its main folder, then drag sessions into projects, pin or archive them; sessions in the same project share project memory and automatic progress notes. Search titles, chat content and executed commands at the top.',

  '对话标题栏：分支与会话切换': 'Session header: branch and session switching',
  '会话名前的标签是绑定的工作目录和当前 Git 分支，点分支可直接切换；点会话名切换同项目最近会话。新会话发出第一条消息后，会按需求自动生成简短标题，分叉 / 拆分新对话则按最新摘要生成，都不阻塞对话，可随时在「⋯」里重命名。': 'The tags before the session name are the bound working folder and the current Git branch — click the branch to switch; click the session name to switch between recent sessions in the same project. After the first message, a new session gets a short title generated from your request; forked / split sessions generate one from the latest summary. Neither blocks the chat, and you can rename anytime from "⋯".',

  '对话区：AI 在这里干活': 'Chat area: where the AI works',
  'AI 的回答、工具调用、授权卡都显示在这里；多步任务会出现执行计划进度条；子代理和后台任务在标题栏汇总，可以单独停止。图片消息点击可预览、复制、下载或标注，随时能打断或追问。': 'AI answers, tool calls and approval cards appear here; multi-step tasks show the plan progress bar; subagents and background jobs are summarized in the title bar and can be stopped individually. Click an image message to preview, copy, download or annotate it. You can interrupt or follow up at any time.',

  '输入框：提问、引用与执行模式': 'Input box: ask, reference and execution mode',
  'Enter 发送、Shift+Enter 换行；# 引用终端 / 主机 / 历史会话 / 文件，/ 选 Skill，! 直接跑命令，@ 切角色；「+」菜单可附加文件 / 目录 / 系统截图、Skills、常用任务和运维手册。下方底栏管工作目录、Agent、模型与思考深度、用量和执行模式（预演 / 逐条确认 / 确认一次 / 信任）。': 'Enter sends, Shift+Enter adds a line; # references a terminal / host / past session / file, / picks a Skill, ! runs a command directly, @ switches role; the "+" menu attaches files / folders / system screenshots and opens Skills, templates and runbooks. The bottom bar controls working folder, Agent, model and thinking level, usage and execution mode (Preview / Confirm each / Confirm once / Trust).',

  '系统截图、标注与贴图': 'System screenshot, annotation and pinning',
  '按 Alt+Shift+A 或点「+」→「添加上下文」→「系统截图」：可框选区域、选活动窗口或截全屏 / 全部显示器，支持标注、马赛克、OCR 识别文字、导出和置顶贴图；截图确认后按设置加入对话、保存到截图目录或复制到剪贴板。': 'Press Alt+Shift+A or click "+" → "Add context" → "System screenshot": select a region or active window, or capture the fullscreen / all displays. It supports annotation, mosaic, OCR text recognition, export and pinning on top; after you confirm, it follows your settings to join the chat, save to the screenshots folder or copy to the clipboard.',

  '终端区域：主机与工具': 'Terminal area: hosts and tools',
  '顶部标签栏管理多个终端（拖拽排序、改名、固定、「…」全部终端）；右侧控制区是新建终端（本地 / SSH / 已保存主机）、录制、广播、分屏；右侧活动栏有资源管理器、命令历史、主机视图（体检 / 进程 / 服务 / 容器 / 端口 / 更多）、告警、日志、回放、连通性、批量执行、运维手册和文件传输。': 'The top tab bar manages multiple terminals (drag to reorder, rename, pin, "…" for all terminals); the right control area has new terminal (local / SSH / saved host), recording, broadcast and split layout; the right activity bar has Explorer, command history, host views (checkup / processes / services / containers / ports / more), alerts, logs, replay, connectivity probe, batch execution, runbooks and file transfer.',

  '帮助与快捷键': 'Help and shortcuts',
  '按 F1 或点标题栏的帮助按钮打开使用帮助，可搜索所有功能；「快速开始」里能重新查看本引导；快捷键清单也在帮助里。准备好了就按「完成」开始。': 'Press F1 or click the help button in the title bar to open Help and search every feature; Quick start lets you replay this tour; the shortcut list is in Help too. Hit "Done" when you are ready.',
}
