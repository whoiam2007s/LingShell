import { createContext } from 'react'

/** 当前会话的工作目录：对话 Markdown 图片 / read_image 缩略图里的相对路径按它解析 */
export const ChatWorkDirContext = createContext<string | undefined>(undefined)
