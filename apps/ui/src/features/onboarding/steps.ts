// i18n-ignore-file 中文原文即 i18n key（渲染时 tr()），英文译文见 packages/shared/src/i18n/locales/en/onboarding.ts；
// OnboardingGuide.test.tsx 会校验每条文案都有英文词条，两份必须一起改。
// 新手引导的步骤数据：一步一个唯一区域，只讲这个区域能干什么，不重复介绍同一个入口。
// selector 指向界面元素上的 data-onboarding / data-activity-bar / data-app-titlebar 属性；
// 找不到时组件会兜底到左侧对话区。
export interface OnboardingStep {
  id: string
  title: string
  body: string
  selector: string
}

/** 完成 / 跳过时写进 SystemSettings.onboardingDoneVersion 的版本号 */
export const ONBOARDING_VERSION = '0.3.0'

export const ONBOARDING_STEPS: OnboardingStep[] = [
  {
    id: 'title-bar',
    title: '顶部标题栏：全局入口',
    body: '左边是主机面板和主机仪表盘；中间搜索框（Ctrl+K）能搜主机、会话、命令和帮助；右边是用量统计、帮助、设置，有新版本时这里会出现更新提示，启用应用锁后还有锁定按钮。',
    selector: '[data-app-titlebar]',
  },
  {
    id: 'activity-bar',
    title: '左侧活动栏：各功能入口',
    body: '从上到下：项目、资源管理器（当前会话目录）、Git、会话授权 / 执行记录、记忆库；分隔线后是数据库、表格查看、接口调试、部署评审。点图标打开对应抽屉，再点一次收起。',
    selector: '[data-activity-bar="left"]',
  },
  {
    id: 'projects',
    title: '项目：把会话归到一起',
    body: '左侧展开的是项目面板（点活动栏的「项目」可展开 / 收起）：顶部「新建」创建项目并设置主目录，会话可拖进项目、置顶或归档；同一项目的会话共享项目记忆与自动进展。面板顶部能搜索标题、对话内容和执行过的命令。',
    selector: '[data-onboarding="projects-panel"]',
  },
  {
    id: 'session-header',
    title: '对话标题栏：分支与会话切换',
    body: '会话名前的标签是绑定的工作目录和当前 Git 分支，点分支可直接切换；点会话名切换同项目最近会话。新会话发出第一条消息后，会按需求自动生成简短标题，分叉 / 拆分新对话则按最新摘要生成，都不阻塞对话，可随时在「⋯」里重命名。',
    selector: '[data-onboarding="session-header"]',
  },
  {
    id: 'chat-messages',
    title: '对话区：AI 在这里干活',
    body: 'AI 的回答、工具调用、授权卡都显示在这里；多步任务会出现执行计划进度条；子代理和后台任务在标题栏汇总，可以单独停止。图片消息点击可预览、复制、下载或标注，随时能打断或追问。',
    selector: '[data-onboarding="chat-messages"]',
  },
  {
    id: 'composer',
    title: '输入框：提问、引用与执行模式',
    body: 'Enter 发送、Shift+Enter 换行；# 引用终端 / 主机 / 历史会话 / 文件，/ 选 Skill，! 直接跑命令，@ 切角色；「+」菜单可附加文件 / 目录 / 系统截图、Skills、常用任务和运维手册。下方底栏管工作目录、Agent、模型与思考深度、用量和执行模式（预演 / 逐条确认 / 确认一次 / 信任）。',
    selector: '[data-compose-box]',
  },
  {
    id: 'screenshot',
    title: '系统截图、标注与贴图',
    body: '按 Alt+Shift+A 或点「+」→「添加上下文」→「系统截图」：可框选区域、选活动窗口或截全屏 / 全部显示器，支持标注、马赛克、OCR 识别文字、导出和置顶贴图；截图确认后按设置加入对话、保存到截图目录或复制到剪贴板。',
    selector: '[data-onboarding="composer-plus"]',
  },
  {
    id: 'terminal-area',
    title: '终端区域：主机与工具',
    body: '顶部标签栏管理多个终端（拖拽排序、改名、固定、「…」全部终端）；右侧控制区是新建终端（本地 / SSH / 已保存主机）、录制、广播、分屏；右侧活动栏有资源管理器、命令历史、主机视图（体检 / 进程 / 服务 / 容器 / 端口 / 更多）、告警、日志、回放、连通性、批量执行、运维手册和文件传输。',
    selector: '[data-onboarding="terminal-area"]',
  },
  {
    id: 'help',
    title: '帮助与快捷键',
    body: '按 F1 或点标题栏的帮助按钮打开使用帮助，可搜索所有功能；「快速开始」里能重新查看本引导；快捷键清单也在帮助里。准备好了就按「完成」开始。',
    selector: '[data-onboarding="help-btn"]',
  },
]
