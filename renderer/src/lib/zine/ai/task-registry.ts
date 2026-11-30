import type { EditorAiMessageDto } from '@/lib/api/types'

import type { ZineDirectEditHost } from './direct-edit-host'

/**
 * taskId → 宿主 的登记表。
 *
 * 一次 AI 改动（无论来自内建直改还是外部 CLI Agent 经 MCP 提交）都会生成一个
 * taskId，改动集卡片的撤销/重做要靠它找到当初那个宿主。以前这张表只活在设计助手
 * 组件的 ref 里，于是「外部 Agent 提交的改动」在同一个面板里就撤不了。现在两条
 * 来源都登记到同一个模块级表里，面板按消息元数据里的 taskId 查表。
 *
 * 只保留本次运行内最近的若干条：宿主引用很轻（它按 projectId/spreadId 懒查 store），
 * 但没必要无限增长。
 */
const MAX_TRACKED_TASKS = 64

const hostsByTaskId = new Map<string, ZineDirectEditHost>()

export function registerZineTaskHost(taskId: string, host: ZineDirectEditHost): void {
  if (!taskId) return
  hostsByTaskId.delete(taskId)
  hostsByTaskId.set(taskId, host)
  while (hostsByTaskId.size > MAX_TRACKED_TASKS) {
    const oldest = hostsByTaskId.keys().next()
    if (oldest.done) break
    hostsByTaskId.delete(oldest.value)
  }
}

export function getZineTaskHost(taskId: string | undefined): ZineDirectEditHost | null {
  if (!taskId) return null
  return hostsByTaskId.get(taskId) ?? null
}

export type ZineExternalChangeSet = {
  conversationId: string
  message: EditorAiMessageDto
}

const changeSetListeners = new Set<(event: ZineExternalChangeSet) => void>()

export function publishZineExternalChangeSet(event: ZineExternalChangeSet): void {
  for (const listener of changeSetListeners) {
    try {
      listener(event)
    } catch {
      // 观察者失败不能影响这一轮已经落盘的改动。
    }
  }
}

export function subscribeZineExternalChangeSets(listener: (event: ZineExternalChangeSet) => void): () => void {
  changeSetListeners.add(listener)
  return () => {
    changeSetListeners.delete(listener)
  }
}
