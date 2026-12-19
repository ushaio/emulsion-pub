import { useEffect, useState } from 'react'
import {GetApiConfig} from '@/../bindings/mo-gallery-desktop/app'
import { useCloudService } from '@/store/cloud-service'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'

// 桌面端应用身份写死为 "Emulsion"，不再根据站点名称显示。
const APP_TITLE = 'Emulsion'

/**
 * 读取当前站点连接信息。refreshKey 变化时（如连接/断开站点后）重新拉取配置，
 * 保证标题栏的跳转地址与连接状态保持同步。
 */
export function useDesktopSiteIdentity(refreshKey?: unknown) {
  const [siteTitle] = useState(APP_TITLE)
  const [siteUrl, setSiteUrl] = useState('')
  const [siteBaseUrl, setSiteBaseUrl] = useState('')

  useEffect(() => {
    let cancelled = false
    GetApiConfig().then((apiRes) => {
      if (cancelled) return
      const loginUrl = typeof apiRes?.login_url === 'string' ? apiRes.login_url.replace(/\/+$/, '') : ''
      let baseUrl = typeof apiRes?.base_url === 'string' ? apiRes.base_url.trim().replace(/\/+$/, '') : ''
      // 兼容只保存了登录地址（含 /login/<后缀>）的旧配置：站点根地址取协议 + 主机。
      if (!baseUrl && loginUrl) {
        try {
          baseUrl = new URL(loginUrl).origin
        } catch {
          baseUrl = ''
        }
      }
      setSiteBaseUrl(baseUrl)
      setSiteUrl(loginUrl)
    })
    return () => {
      cancelled = true
    }
  }, [refreshKey])

  return { siteTitle, siteUrl, siteBaseUrl }
}

/**
 * MO云 模式下当前账号的个人站点地址：官网 base_url + /user/{username}。
 * 自部署模式、未登录官方账号或地址/用户名缺失时返回空串，调用方据此回落
 * 到自部署站点的跳转逻辑。官方会话变化（登录/登出/切号）由 OfficialAuthContext
 * 驱动，无需额外轮询。
 */
export function usePersonalSiteUrl(): string {
  const service = useCloudService((state) => state.service)
  const { user, baseUrl } = useOfficialAuth()
  if (service !== 'mo' || !user?.username || !baseUrl) return ''
  return `${baseUrl.replace(/\/+$/, '')}/user/${user.username}`
}
