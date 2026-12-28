import { createContext, useContext, type ReactNode } from 'react'
import { useCloudService, type CloudService } from '@/store/cloud-service'

/**
 * 云端资源库的云服务作用域：同一套 CloudLibrary / CloudPhotos / CloudAlbums /
 * CloudFilmRolls 组件同时服务两朵云，子树内的组件通过 `useCloudScope()` 知道
 * 自己当前绑的是自部署还是 MO云，并把该值传给按云分派的 API（desktop-library）。
 *
 * 两朵云可以同时在连接；资源库同一时刻只挂载当前选中的云端来源，但显式作用域
 * 仍然比读全局默认值可靠（选择弹窗、嵌套预览等场景不会串到另一朵云）。
 */
const CloudScopeContext = createContext<CloudService | null>(null)

export function CloudScopeProvider({
  service,
  children,
}: {
  service: CloudService
  children: ReactNode
}) {
  return <CloudScopeContext.Provider value={service}>{children}</CloudScopeContext.Provider>
}

/** 当前云端资源库子树绑定的云服务；未包 Provider 时回落到站点优先的默认云服务。 */
export function useCloudScope(): CloudService {
  const scoped = useContext(CloudScopeContext)
  const fallback = useCloudService((state) => state.service)
  return scoped ?? fallback
}