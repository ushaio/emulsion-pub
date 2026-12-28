import { useLocation, useNavigate } from 'react-router-dom'

import { useAiConversationSidebar } from '@/store/ai-conversation-sidebar'

/**
 * 侧栏触发「新建对话 / 切换会话」的统一入口。
 *
 * - 已经在 AI 对话页且页面命令已登记：直接调用页面里的操作（不经过路由，保留草稿等状态）。
 * - 其他情况：把请求写进桥里再跳到 `/ai-assistant`，由页面在可见并加载完成后消费。
 *
 * 改名 / 删除 / 生成标题不经过本入口：侧栏在页面不可见时直接就地完成（见 SidebarConversations），
 * 不跳转页面。
 */
export function useAiConversationBridge() {
  const location = useLocation()
  const navigate = useNavigate()
  const onAiPage = location.pathname === '/ai-assistant'

  const newConversation = () => {
    const commands = useAiConversationSidebar.getState().commands
    if (onAiPage && commands) {
      commands.onNew()
      return
    }
    useAiConversationSidebar.getState().setRequest({ type: 'new' })
    if (!onAiPage) navigate('/ai-assistant')
  }

  const switchConversation = (id: string) => {
    const commands = useAiConversationSidebar.getState().commands
    if (onAiPage && commands) {
      commands.onSwitch(id)
      return
    }
    useAiConversationSidebar.getState().setRequest({ type: 'switch', id })
    if (!onAiPage) navigate('/ai-assistant')
  }

  return { onAiPage, newConversation, switchConversation }
}