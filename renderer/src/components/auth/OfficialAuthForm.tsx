import { useEffect, useMemo, useState, type FormEvent } from 'react'
import {
  ArrowRight,
  ChevronDown,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Lock,
  User,
} from 'lucide-react'
import { Browser } from '@wailsio/runtime'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { Label } from '@/components/ui/label'
import { useOfficialAuth, type OfficialAuthStateInfo, type OfficialUser } from '@/contexts/OfficialAuthContext'
import { getErrorMessage } from '@/lib/session/auth-errors'
import { SlideDown } from '@/lib/ui/motion-presets'
import { usePreferences } from '@/store/preferences'
import { t } from '@/lib/i18n'
import { GetOfficialAuthState, OfficialLogin } from '@/../bindings/mo-gallery-desktop/app'

interface OfficialAuthFormProps {
  /** 登录成功（officialLogin 已写入上下文）后的回调 */
  onSuccess: (user: OfficialUser) => void
  /** 是否显示「去官网注册」的切换链接（向导内可关闭，只保留登录） */
  showModeSwitch?: boolean
}

/**
 * 官网账号登录表单。
 *
 * 这里只保留登录：官网注册已改为「先发邮箱验证码、再带码建号」，两步流程不在客户端复制，
 * 「去注册」改为打开官网注册页（与移动端「创建账号」同一做法）。
 */
export function OfficialAuthForm({ onSuccess, showModeSwitch = true }: OfficialAuthFormProps) {
  const [server, setServer] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [rememberLogin, setRememberLogin] = useState(true)
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [loading, setLoading] = useState(false)
  const { login: officialLogin, baseUrl } = useOfficialAuth()
  const { language } = usePreferences()
  const zh = language === 'zh'

  // 官方服务器地址默认值：优先取已配置地址，否则回退官方正式站
  useEffect(() => {
    setServer((current) => current || baseUrl || 'https://mo.shaio.top')
  }, [baseUrl])

  // 回填上次「记住登录」保存的账号密码：退出登录只清会话 token、不动凭据，
  // 所以重新登录时不必重敲（与站点侧的 WebConnectPanel 同一写法）。
  // 只在配置确实有值时覆盖，避免用空值冲掉用户已经敲进去的内容。
  useEffect(() => {
    let cancelled = false
    void GetOfficialAuthState()
      .then((state) => {
        if (cancelled) return
        const saved = state as unknown as OfficialAuthStateInfo | null
        setUsername((current) => current || saved?.saved_username || '')
        setPassword((current) => current || saved?.saved_password || '')
      })
      .catch(() => {
        // 读取失败（开发模式无 Wails 桥接等）就留空，用户照常手动输入。
      })
    return () => {
      cancelled = true
    }
  }, [])

  const copy = useMemo(() => zh ? {
    switchToRegister: t('admin.official_switch_register', language),
    username: t('admin.username', language),
    password: t('admin.password', language),
    serverAddress: t('admin.official_server_address', language),
    advanced: t('admin.advanced_options', language),
    remember: t('admin.remember_login', language),
    submitLogin: t('admin.loginButton', language),
    show: '显示',
    hide: '隐藏',
    failed: t('admin.loginFailed', language),
  } : {
    switchToRegister: t('admin.official_switch_register', language),
    username: t('admin.username', language),
    password: t('admin.password', language),
    serverAddress: t('admin.official_server_address', language),
    advanced: t('admin.advanced_options', language),
    remember: t('admin.remember_login', language),
    submitLogin: t('admin.loginButton', language),
    show: 'Show',
    hide: 'Hide',
    failed: t('admin.loginFailed', language),
  }, [zh, language])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setLoading(true)
    try {
      const result = await OfficialLogin(server, username, password, rememberLogin)
      if (result?.token && result?.user) {
        officialLogin(result.user)
        onSuccess(result.user)
      } else {
        toast.error(copy.failed)
      }
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || copy.failed)
    } finally {
      setLoading(false)
    }
  }

  /**
   * 注册不在桌面端做：官网注册已改为「发邮箱验证码 → 带码建号」两步，
   * 在客户端里复制一套发码界面既难同步也会绕过限流文案。与移动端「创建账号」一致，
   * 直接打开官网注册页，回来在同一个表单登录即可。
   */
  const openRegisterPage = () => {
    const base = (server || baseUrl || 'https://mo.shaio.top').replace(/\/+$/, '')
    void Browser.OpenURL(`${base}/login?mode=register`)
  }

  return (
    <div>
      <form onSubmit={handleSubmit} className="space-y-5" aria-busy={loading}>
        {/* 用户名 */}
        <div>
          <Label htmlFor="official-username" className="mb-1.5 text-xs font-medium text-muted-foreground">
            {copy.username}
          </Label>
          <InputGroup>
            <InputGroupAddon>
              <User />
            </InputGroupAddon>
            <InputGroupInput
              id="official-username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              disabled={loading}
              required
              autoComplete="username"
            />
          </InputGroup>
        </div>

        {/* 密码 */}
        <div>
          <Label htmlFor="official-password" className="mb-1.5 text-xs font-medium text-muted-foreground">
            {copy.password}
          </Label>
          <InputGroup>
            <InputGroupAddon>
              <Lock />
            </InputGroupAddon>
            <InputGroupInput
              id="official-password"
              type={passwordVisible ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={loading}
              required
              autoComplete="current-password"
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                size="icon-xs"
                onClick={() => setPasswordVisible((v) => !v)}
                aria-label={passwordVisible ? copy.hide : copy.show}
              >
                {passwordVisible ? <EyeOff /> : <Eye />}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </div>

        {/* 高级：官方服务器地址 */}
        <div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => setShowAdvanced((v) => !v)}
            className="gap-1 px-0 text-xs text-muted-foreground hover:bg-transparent hover:text-foreground"
          >
            <ChevronDown
              className={`size-3.5 transition-transform duration-200 ease-out ${showAdvanced ? 'rotate-180' : ''}`}
            />
            {copy.advanced}
          </Button>
          {showAdvanced && (
            <SlideDown className="mt-2 space-y-1.5">
              <InputGroup>
                <InputGroupAddon>
                  <Globe />
                </InputGroupAddon>
                <InputGroupInput
                  id="official-server"
                  type="url"
                  value={server}
                  onChange={(e) => setServer(e.target.value)}
                  disabled={loading}
                  required
                  autoComplete="url"
                  placeholder="https://mo.shaio.top"
                />
              </InputGroup>
              <p className="text-[11px] text-muted-foreground/70">{copy.serverAddress}</p>
            </SlideDown>
          )}
        </div>

        {/* 记住登录 */}
        <Label
          htmlFor="official-remember"
          className="cursor-pointer gap-2 text-xs font-normal text-muted-foreground"
        >
          <Checkbox
            id="official-remember"
            checked={rememberLogin}
            onCheckedChange={(value) => setRememberLogin(value === true)}
            disabled={loading}
          />
          {copy.remember}
        </Label>

        <Button
          type="submit"
          size="lg"
          disabled={loading}
          className="group h-11 w-full gap-2 shadow-sm"
        >
          {loading ? (
            <>
              <Loader2 className="animate-spin" />
              {copy.submitLogin}
            </>
          ) : (
            <>
              {copy.submitLogin}
              <ArrowRight className="transition-transform group-hover:translate-x-0.5" />
            </>
          )}
        </Button>
      </form>

      {showModeSwitch && (
        <div className="mt-5">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={openRegisterPage}
            disabled={loading}
            className="w-full text-xs font-medium text-muted-foreground hover:bg-transparent hover:text-foreground"
          >
            {copy.switchToRegister}
          </Button>
        </div>
      )}
    </div>
  )
}
