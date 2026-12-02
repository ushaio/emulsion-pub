import { useZineStore } from '@/store/zine'

export type ZineAgentTarget = {
  readonly requestId: string
  readonly projectId: string | null
  readonly spreadId: string | null
  assertCurrent: () => void
  release: () => void
}

export function captureZineAgentTarget(signal?: AbortSignal): ZineAgentTarget {
  const state = useZineStore.getState()
  const projectId = state.project?.id ?? null
  const spreadId = state.activeSpreadId
  let valid = true
  let released = false
  const unsubscribe = useZineStore.subscribe(current => {
    if ((current.project?.id ?? null) !== projectId || current.activeSpreadId !== spreadId) valid = false
  })
  const release = () => {
    released = true
    unsubscribe()
    signal?.removeEventListener('abort', release)
  }
  signal?.addEventListener('abort', release, { once: true })
  if (signal?.aborted) release()
  return {
    requestId: crypto.randomUUID(),
    projectId,
    spreadId,
    assertCurrent() {
      if (released || !valid) throw new Error('影集或跨页已切换，或请求已结束；本轮影集操作已失效，请重新发送请求。')
      if (!projectId || !spreadId) throw new Error('发送请求时没有打开影集或跨页；请打开目标作品后重新发送请求。')
    },
    release,
  }
}
