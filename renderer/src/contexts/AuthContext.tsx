import { createContext, useContext, useState, useEffect, useCallback, useLayoutEffect, useRef, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { clearDesktopRuntimeCache, invalidateDesktopCacheForMutation } from '@/lib/cache/app-cache'
import { clearCurrentPersistentCache } from '@/lib/cache/persistent-cache'
import {
  AUTH_ERROR_MESSAGE_KEY,
  AUTH_FAILURE_EVENT,
  getAuthErrorMessage,
  isAuthError,
} from '@/lib/session/auth-errors'
import type { UserInfo } from '@/types/index'
import {DisconnectSite, SetAuth} from '@/../bindings/mo-gallery-desktop/app'
import { configuredLoginUrl } from '@/lib/session/auth-config'
import { loadSiteSession, setSiteToken, type SiteSession } from '@/lib/session/site-session'

interface AuthContextType {
  token: string | null
  user: UserInfo | null
  isAuthenticated: boolean
  isReady: boolean
  login: (token: string, user: UserInfo) => void
  logout: () => void
}

const AuthContext = createContext<AuthContextType | null>(null)

// 站点会话 token 由 Go 侧加密持久化（config 的 api.token），localStorage 里只留
// 非凭证的身份标识：`mo-gallery-user` 是持久缓存分域的输入（见 lib/cache/persistent-cache.ts）。
const USER_KEY = 'mo-gallery-user'
// 历史版本把站点 JWT 明文存在这个键里；现在只保留键名用于清理旧安装的残留。
const LEGACY_TOKEN_KEY = 'mo-gallery-token'

// Go/Wails 重建耗时不固定。认证桥接暂时不可用时持续退避重试，
// 会话本身由 Go 侧加密持久化，避免开发模式被误跳转到登录页。
const RESTORE_RETRY_DELAYS_MS = [300, 900, 1800, 3000]

type WailsFunction = ((...args: unknown[]) => unknown) & {
  __authWrapped?: true
  __authOriginal?: WailsFunction
}

const AUTH_BOOTSTRAP_METHODS = new Set(['GetApiConfig', 'GetSiteSession', 'Login', 'SetAuth'])

interface WailsRuntimeWindow {
  go?: {
    main?: {
      App?: Record<string, WailsFunction>
    }
  }
}

function readStoredUser(): UserInfo | null {
  try {
    const raw = localStorage.getItem(USER_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as UserInfo | null
    return parsed && typeof parsed.username === 'string' ? parsed : null
  } catch {
    return null
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const [token, setToken] = useState<string | null>(null)
  const [user, setUser] = useState<UserInfo | null>(null)
  const [isReady, setIsReady] = useState(false)
  const authSyncPendingRef = useRef(false)

  const clearAuthState = useCallback(() => {
    setToken(null)
    setUser(null)
    setSiteToken(null)
    clearDesktopRuntimeCache()
    // Scope lookup depends on the stored user, so remove that user's cache first.
    clearCurrentPersistentCache()
    localStorage.removeItem(LEGACY_TOKEN_KEY)
    localStorage.removeItem(USER_KEY)
  }, [])

  const handleAuthFailure = useCallback((error?: unknown, notice?: string) => {
    clearAuthState()
    setIsReady(true)
    sessionStorage.setItem(AUTH_ERROR_MESSAGE_KEY, notice ?? getAuthErrorMessage(error))
    // /login 是官方账号登录页；web 站点会话失效统一引导到 /connect 重连。
    navigate('/connect', { replace: true })
  }, [clearAuthState, navigate])

  useEffect(() => {
    const handleFailure = (event: Event) => {
      if (authSyncPendingRef.current) return
      handleAuthFailure((event as CustomEvent<unknown>).detail)
    }

    window.addEventListener(AUTH_FAILURE_EVENT, handleFailure)
    return () => window.removeEventListener(AUTH_FAILURE_EVENT, handleFailure)
  }, [handleAuthFailure])

  useLayoutEffect(() => {
    let active = true
    const wrappedMethods: Array<{
      app: Record<string, WailsFunction>
      key: string
      original: WailsFunction
      wrapped: WailsFunction
    }> = []

    const installWrappers = () => {
      const app = (window as unknown as WailsRuntimeWindow).go?.main?.App
      if (!app) return

      for (const key of Object.keys(app)) {
        if (AUTH_BOOTSTRAP_METHODS.has(key)) continue

        const current = app[key] as unknown
        if (typeof current !== 'function') continue
        const currentFn = current as WailsFunction
        if (currentFn.__authWrapped) continue

        const wrapped: WailsFunction = (...args: unknown[]) => {
          const suppressAuthFailure = authSyncPendingRef.current
          // 断开站点是本地会话的主动终止，Go 端清除 token 后随后的业务请求
          // 必然返回 401；这些 401 属于预期噪音，不应再触发一次「登录已失效」
          // 的清退跳转。
          const suppressDisconnectNoise = key === 'DisconnectSite'
          const result = currentFn.apply(app, args)
          if (!result || typeof (result as Promise<unknown>).catch !== 'function') return result
          return (result as Promise<unknown>)
            .then((value) => {
              if (active && !suppressDisconnectNoise) invalidateDesktopCacheForMutation(key)
              return value
            })
            .catch((error: unknown) => {
              if (active && !suppressAuthFailure && isAuthError(error)) handleAuthFailure(error)
              throw error
            })
        }
        wrapped.__authWrapped = true
        wrapped.__authOriginal = currentFn
        app[key] = wrapped
        wrappedMethods.push({ app, key, original: currentFn, wrapped })
      }
    }

    installWrappers()
    const installTimer = window.setInterval(installWrappers, 500)

    // The bridge may be injected after React mounts. Polling is cheap and also covers
    // methods restored by Wails/HMR without leaving wrappers bound to an old Provider.
    return () => {
      active = false
      window.clearInterval(installTimer)
      for (const { app, key, original, wrapped } of wrappedMethods) {
        if (app[key] === wrapped) app[key] = original
      }
    }
  }, [handleAuthFailure])

  // 会话恢复：token 的唯一持久化来源是 Go（GetSiteSession，配置里存密文）。
  // 取回后先乐观放行页面渲染，再走 SetAuth 让服务端校验一次；IPC 瞬断只做后台
  // 退避重试，只有明确的认证错误才清理登录态。
  useEffect(() => {
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined

    // 旧版本可能仍在 localStorage 里留着明文 token，启动即清除。
    localStorage.removeItem(LEGACY_TOKEN_KEY)

    const scheduleRetry = (attempt: number) => {
      const delay = RESTORE_RETRY_DELAYS_MS[Math.min(attempt, RESTORE_RETRY_DELAYS_MS.length - 1)]
      retryTimer = setTimeout(() => {
        void tryRestore(attempt + 1)
      }, delay)
    }

    const giveUp = () => {
      authSyncPendingRef.current = false
      // 地址失效、端口变更或服务器暂时不可达时，不能无限期阻塞启动页。
      // 让用户回到登录页修正服务器地址（例如 3001 已切换为 3000）。
      handleAuthFailure(undefined, '无法连接到服务器，请检查服务器地址、端口和网络后重新登录。')
    }

    // 没有可恢复的会话：未配置站点（本地模式）、已断开或已登出。静默清理即可，
    // 不引导用户去连接页——连接站点是可选步骤。
    const clearLocalSession = () => {
      authSyncPendingRef.current = false
      setSiteToken(null)
      localStorage.removeItem(USER_KEY)
      if (!cancelled) {
        setToken(null)
        setUser(null)
        setIsReady(true)
      }
    }

    const tryRestore = async (attempt: number) => {
      const session: SiteSession | null = await loadSiteSession()
      if (cancelled) return

      if (!session) {
        // 桥接还没就绪（开发模式下 React 可能先于 Go 启动）。
        if (attempt >= RESTORE_RETRY_DELAYS_MS.length - 1) {
          giveUp()
          return
        }
        scheduleRetry(attempt)
        return
      }

      const restoredToken = session.token?.trim() ?? ''
      const server = configuredLoginUrl(session) || session.base_url?.trim() || ''
      if (!restoredToken || !server) {
        clearLocalSession()
        return
      }

      // HMR 重新挂载 Provider 时先保留已有会话，避免同步期间清空本地登录信息。
      // 刷新优化：先从内存恢复会话并立即放行页面渲染，与 Go 端的 SetAuth 并行。
      // Go 端在写入 token 前会挂起代理请求，因此页面首屏请求不会因缺少认证头而失败。
      authSyncPendingRef.current = true
      setSiteToken(restoredToken)
      if (!cancelled) {
        setToken(restoredToken)
        const savedUser = readStoredUser()
        if (savedUser) setUser(savedUser)
        setIsReady(true)
      }

      try {
        const currentUser = await SetAuth(server, restoredToken)
        authSyncPendingRef.current = false
        if (cancelled || !currentUser) return
        setUser(currentUser)
        // 服务端校验过的身份写回本地，供持久缓存分域推导使用。
        localStorage.setItem(USER_KEY, JSON.stringify(currentUser))
      } catch (error) {
        if (cancelled) return
        if (isAuthError(error)) {
          authSyncPendingRef.current = false
          handleAuthFailure(error)
          return
        }
        if (attempt >= RESTORE_RETRY_DELAYS_MS.length - 1) {
          giveUp()
          return
        }
        scheduleRetry(attempt)
      }
    }

    void tryRestore(0)

    return () => {
      cancelled = true
      authSyncPendingRef.current = false
      if (retryTimer) clearTimeout(retryTimer)
    }
  }, [handleAuthFailure])

  const login = useCallback((newToken: string, newUser: UserInfo) => {
    authSyncPendingRef.current = false
    setSiteToken(newToken)
    setToken(newToken)
    setUser(newUser)
    // token 只留在内存与 Go 侧（Login/SetAuth 已完成加密持久化），
    // localStorage 里只写缓存分域需要的身份标识。
    localStorage.removeItem(LEGACY_TOKEN_KEY)
    localStorage.setItem(USER_KEY, JSON.stringify(newUser))
  }, [])

  const logout = useCallback(() => {
    authSyncPendingRef.current = false
    clearAuthState()
    // 同步清除 Go 侧加密持久化的站点会话，否则下次启动会把它恢复回来。
    void DisconnectSite().catch(() => undefined)
  }, [clearAuthState])

  return (
    <AuthContext.Provider value={{
      token,
      user,
      isAuthenticated: !!token,
      isReady,
      login,
      logout,
    }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
