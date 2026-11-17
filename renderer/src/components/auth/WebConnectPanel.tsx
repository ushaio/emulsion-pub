import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Eye, EyeOff, Globe, Loader2, Lock, TriangleAlert, UserRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { Label } from '@/components/ui/label'
import { useAuth } from '@/contexts/AuthContext'
import { getErrorMessage } from '@/lib/session/auth-errors'
import { usePreferences } from '@/store/preferences'
import { t } from '@/lib/i18n'
import {Login, GetApiConfig} from '@/../bindings/mo-gallery-desktop/app'
import { configuredLoginUrl, type SavedAuthConfig } from '@/lib/session/auth-config'

const CONFIG_RETRY_DELAYS_MS = [0, 300, 900, 1800]

interface WebConnectPanelProps {
  /** 连接成功（AuthContext 已写入 web 会话）后的回调 */
  onConnected?: () => void
  /** 自动补全用户名/密码（设置页重连时不回填已存密码可关掉） */
  prefillCredentials?: boolean
}

/**
 * 连接自建 web 站点的表单：服务器/管理员登录地址 + 账号密码。
 * 供首次向导第二步、/connect 重连页、设置页站点连接复用。
 */
export function WebConnectPanel({ onConnected, prefillCredentials = true }: WebConnectPanelProps) {
  const [server, setServer] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [rememberLogin, setRememberLogin] = useState(false)
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const { login } = useAuth()
  const { language } = usePreferences()
  const zh = language === 'zh'

  // 恢复上次使用的服务器地址和保存的凭据。开发模式下 React 可能先于
  // Wails bridge 恢复，按间隔重试而不是只调用一次。
  useEffect(() => {
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined

    const applyConfig = (config: SavedAuthConfig) => {
      if (cancelled) return
      const configServer = configuredLoginUrl(config)
      // 仅当配置里确实有值时覆盖，避免空值冲掉已输入内容
      if (configServer) setServer(configServer)
      setRememberLogin(Boolean(config.remember_login))
      if (prefillCredentials && config.remember_login) {
        setUsername((current) => current || config.saved_username || '')
        setPassword((current) => current || config.saved_password || '')
      }
    }

    const restoreConfig = async (attempt: number) => {
      try {
        const config = (await GetApiConfig()) as SavedAuthConfig | null
        if (cancelled) return
        if (config && Object.keys(config).length > 0) {
          applyConfig(config)
          return
        }
      } catch {
        if (cancelled) return
      }

      const nextAttempt = attempt + 1
      if (nextAttempt >= CONFIG_RETRY_DELAYS_MS.length) return
      retryTimer = setTimeout(() => {
        void restoreConfig(nextAttempt)
      }, CONFIG_RETRY_DELAYS_MS[nextAttempt])
    }

    void restoreConfig(0)

    return () => {
      cancelled = true
      if (retryTimer) clearTimeout(retryTimer)
    }
  }, [prefillCredentials])

  const copy = useMemo(() => zh ? {
    server: t('admin.server_address', language),
    serverHint: t('admin.server_address_hint', language),
    username: t('admin.login_username', language),
    password: t('admin.login_password', language),
    remember: t('admin.remember_login', language),
    submit: t('admin.connect_site', language),
    secretSaved: zh ? '已保存，留空则继续沿用' : 'Saved. Leave blank to keep the current value.',
    failed: t('admin.loginFailed', language),
  } : {
    server: t('admin.server_address', language),
    serverHint: t('admin.server_address_hint', language),
    username: t('admin.login_username', language),
    password: t('admin.login_password', language),
    remember: t('admin.remember_login', language),
    submit: t('admin.connect_site', language),
    secretSaved: 'Saved. Leave blank to keep the current value.',
    failed: t('admin.loginFailed', language),
  }, [zh, language])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      const result = await Login(server, username, password, rememberLogin)
      if (result?.token) {
        login(result.token, result.user)
        onConnected?.()
      } else {
        setError(copy.failed)
      }
    } catch (err: unknown) {
      setError(getErrorMessage(err) || copy.failed)
    } finally {
      setLoading(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5" aria-busy={loading}>
      {/* 服务器或管理员登录地址 */}
      <div>
        <Label htmlFor="connect-server" className="mb-1.5 text-xs font-medium text-muted-foreground">
          {copy.server}
        </Label>
        <InputGroup>
          <InputGroupAddon>
            <Globe />
          </InputGroupAddon>
          <InputGroupInput
            id="connect-server"
            type="url"
            value={server}
            onChange={(e) => {
              setServer(e.target.value)
              setError('')
            }}
            disabled={loading}
            required
            autoComplete="url"
            placeholder="https://gallery.example.com/login/private"
          />
        </InputGroup>
        <p className="mt-1 text-[11px] text-muted-foreground/70">{copy.serverHint}</p>
      </div>

      {/* 用户名 */}
      <div>
        <Label htmlFor="connect-username" className="mb-1.5 text-xs font-medium text-muted-foreground">
          {copy.username}
        </Label>
        <InputGroup>
          <InputGroupAddon>
            <UserRound />
          </InputGroupAddon>
          <InputGroupInput
            id="connect-username"
            type="text"
            value={username}
            onChange={(e) => {
              setUsername(e.target.value)
              setError('')
            }}
            disabled={loading}
            required
            autoComplete="username"
          />
        </InputGroup>
      </div>

      {/* 密码：前置锁图标与尾部明文切换都走 InputGroup（原实现是绝对定位叠在原生 input 上） */}
      <div>
        <Label htmlFor="connect-password" className="mb-1.5 text-xs font-medium text-muted-foreground">
          {copy.password}
        </Label>
        <InputGroup>
          <InputGroupAddon>
            <Lock />
          </InputGroupAddon>
          <InputGroupInput
            id="connect-password"
            type={passwordVisible ? 'text' : 'password'}
            value={password}
            onChange={(e) => {
              setPassword(e.target.value)
              setError('')
            }}
            disabled={loading}
            required
            autoComplete="current-password"
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-xs"
              onClick={() => setPasswordVisible((v) => !v)}
              aria-label={zh ? (passwordVisible ? '隐藏' : '显示') : passwordVisible ? 'Hide' : 'Show'}
            >
              {passwordVisible ? <EyeOff /> : <Eye />}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </div>

      {/* 记住登录 */}
      <Label
        htmlFor="connect-remember"
        className="cursor-pointer gap-2 text-xs font-normal text-muted-foreground"
      >
        <Checkbox
          id="connect-remember"
          checked={rememberLogin}
          onCheckedChange={(value) => setRememberLogin(value === true)}
          disabled={loading}
        />
        {copy.remember}
      </Label>

      {error && (
        <div
          role="alert"
          aria-live="polite"
          className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive"
        >
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <Button type="submit" size="lg" disabled={loading} className="h-11 w-full">
        {loading && <Loader2 className="animate-spin" />}
        {copy.submit}
      </Button>
    </form>
  )
}
