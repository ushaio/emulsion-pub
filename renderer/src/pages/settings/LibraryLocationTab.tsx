import { useEffect, useRef, useState } from 'react'
import { Browser, Events } from '@wailsio/runtime'
import { Eye, EyeOff, Loader2, MapPin, RefreshCw, Save, Square } from 'lucide-react'
import { toast } from 'sonner'
import {
  CancelLibraryLocationBackfill, GetLibraryLocationBackfillStatus, GetLibraryLocationSettings,
  GetLocalLibrarySnapshot, SaveLibraryLocationSettings, StartLibraryLocationBackfill, TestLibraryLocation,
} from '@/../bindings/mo-gallery-desktop/app'
import type { GeocodingSettings, LibrarySnapshot, LocationBackfillStatus } from '@/../bindings/mo-gallery-desktop/local_library/models'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { formatLibraryError, parseLocalLibraryError } from '@/features/library/local/api'
import { usePreferences } from '@/store/preferences'
import { ProgressBar, Section, SettingRow } from './shared'

const LANGUAGES = [{ value: '', label: '跟随应用' }, { value: 'zh', label: '中文' }, { value: 'en', label: 'English' }]
const STATE_LABELS: Record<string, string> = { running: '正在补全', completed: '补全完成', canceled: '已停止', failed: '任务中断' }

export function LibraryLocationTab() {
  const appLanguage = usePreferences(state => state.language)
  const [settings, setSettings] = useState<GeocodingSettings | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [language, setLanguage] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState<'save' | 'test' | 'start' | 'cancel' | null>(null)
  const [library, setLibrary] = useState<LibrarySnapshot | null>(null)
  const [libraryRevision, setLibraryRevision] = useState(0)
  const [status, setStatus] = useState<LocationBackfillStatus | null>(null)
  const runningID = useRef('')
  const statusRequest = useRef(0)
  const running = status?.state === 'running'
  const dirty = settings !== null && (apiKey.trim() !== settings.apiKey || language !== settings.language)
  const resolvedLanguage = language === '' ? appLanguage : language
  const languageLabel = resolvedLanguage === 'zh' ? '中文' : 'English'

  useEffect(() => {
    let active = true
    setLoading(true)
    GetLibraryLocationSettings().then(value => {
      if (!active) return
      setSettings(value)
      setApiKey(value.apiKey)
      setLanguage(value.language)
    }).catch(error => { if (active) toast.error(formatLibraryError(error)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [revision])

  useEffect(() => {
    let active = true
    let request = 0
    async function readLibrary() {
      const id = ++request
      try {
        const value = await GetLocalLibrarySnapshot()
        if (active && id === request) setLibrary(value)
      } catch (error) {
        if (!active || id !== request) return
        setLibrary(null)
        if (parseLocalLibraryError(error).code !== 'NO_ACTIVE_LIBRARY') toast.error(formatLibraryError(error))
      }
    }
    void readLibrary()
    const off = Events.On('local-library:event', () => { void readLibrary() })
    window.addEventListener('focus', readLibrary)
    return () => { active = false; off(); window.removeEventListener('focus', readLibrary) }
  }, [libraryRevision])

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      const request = ++statusRequest.current
      try {
        const next = await GetLibraryLocationBackfillStatus()
        if (!active || request !== statusRequest.current) return
        setStatus(next)
        if (next.state === 'running') runningID.current = next.runId
        else if (next.runId && runningID.current === next.runId) {
          runningID.current = ''
          if (next.state === 'failed') toast.error(next.errorText)
          else toast.success(next.state === 'completed' ? '地址补全完成' : '地址补全已停止', {
            description: `已补全 ${next.updated} 张，未找到地址 ${next.notFound} 张。`,
          })
        }
      } catch (error) {
        if (active) toast.error(formatLibraryError(error), { id: 'location-backfill-status' })
      } finally {
        if (active) timer = setTimeout(() => { void poll() }, 1000)
      }
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [])

  async function save() {
    if (loading || running || busy || !settings) return
    setBusy('save')
    const next = { apiKey: apiKey.trim(), language }
    try {
      await SaveLibraryLocationSettings(next)
      setApiKey(next.apiKey)
      setSettings(next)
      toast.success(next.apiKey ? '拍摄位置设置已保存' : '拍摄位置查询已关闭')
    } catch (error) { toast.error(formatLibraryError(error)) }
    finally { setBusy(null) }
  }

  async function test() {
    setBusy('test')
    try {
      const location = await TestLibraryLocation(apiKey.trim(), resolvedLanguage)
      if (location) toast.success('Geoapify 连接成功', { description: location.formatted })
    } catch (error) { toast.error(formatLibraryError(error)) }
    finally { setBusy(null) }
  }

  async function start() {
    if (!library || dirty || !settings?.apiKey || busy || running) return
    setBusy('start')
    try {
      const next = await StartLibraryLocationBackfill(library.rootPath, appLanguage)
      statusRequest.current++
      runningID.current = next.runId
      setStatus(next)
    } catch (error) { toast.error(formatLibraryError(error)) }
    finally { setBusy(null) }
  }

  async function cancel() {
    if (!status) return
    setBusy('cancel')
    try { await CancelLibraryLocationBackfill(status.runId) }
    catch (error) { toast.error(formatLibraryError(error)) }
    finally { setBusy(null) }
  }

  return (
    <div className="space-y-6">
      <Section title="拍摄位置" description="将照片 GPS 转为可读地址，查询结果保存到资源库数据库，随资源库一起保留。">
        <form aria-label="拍摄位置设置" className="space-y-5" onSubmit={event => { event.preventDefault(); void save() }}>
          <div className="space-y-2">
            <div className="flex max-w-xl items-center justify-between gap-3">
              <Label htmlFor="geoapify-api-key">Geoapify API Key</Label>
              <Button type="button" variant="link" size="sm" onClick={() => {
                void Browser.OpenURL('https://myprojects.geoapify.com/').catch(error => toast.error(formatLibraryError(error)))
              }}>获取 API Key</Button>
            </div>
            <div className="flex max-w-xl items-center gap-2">
              <Input id="geoapify-api-key" name="apiKey" type={showKey ? 'text' : 'password'} value={apiKey}
                onChange={event => setApiKey(event.target.value)} disabled={loading || !settings || running || busy !== null}
                autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="输入 Geoapify API Key" aria-describedby="geoapify-key-help" />
              <Button type="button" variant="ghost" size="icon" aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
                aria-pressed={showKey} onClick={() => setShowKey(value => !value)}>{showKey ? <EyeOff /> : <Eye />}</Button>
            </div>
            <p id="geoapify-key-help" className="text-label text-muted-foreground">密钥加密保存在本机。清空并保存即可关闭查询。</p>
          </div>
          <fieldset className="space-y-3" disabled={loading || !settings || running || busy !== null}>
            <legend className="text-ui-sm font-medium">地址语言</legend>
            <RadioGroup aria-label="地址语言" name="language" value={language === '' ? 'app' : language}
              onValueChange={value => setLanguage(value === 'app' ? '' : value)} disabled={loading || !settings || running || busy !== null}
              className="flex flex-wrap gap-x-6 gap-y-3">
              {LANGUAGES.map(option => (
                <div key={option.value} className="flex items-center gap-2">
                  <RadioGroupItem id={`location-language-${option.value || 'app'}`} value={option.value || 'app'} className="data-[state=checked]:border-primary data-[state=checked]:bg-primary" />
                  <Label htmlFor={`location-language-${option.value || 'app'}`}>{option.label}</Label>
                </div>
              ))}
            </RadioGroup>
            <p className="text-label leading-relaxed text-muted-foreground">当前请求语言：{languageLabel}。每次请求只返回一种语言；切换语言后，仅查询尚未保存的对应语言地址。</p>
          </fieldset>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={loading || !settings || running || busy !== null || !dirty}>
              {busy === 'save' ? <Loader2 className="animate-spin" /> : <Save />}保存设置
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => void test()}
              disabled={loading || !settings || running || busy !== null || !apiKey.trim()}>
              {busy === 'test' && <Loader2 className="animate-spin" />}测试连接
            </Button>
            {loading && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="正在读取设置" />}
            {!loading && !settings && <Button type="button" variant="outline" size="sm" onClick={() => setRevision(value => value + 1)}>重新读取</Button>}
            {dirty && <span className="text-label text-muted-foreground">有未保存的更改</span>}
          </div>
          <p className="text-label leading-relaxed text-muted-foreground">仅发送经纬度和语言，不上传照片。测试连接使用公开地点，消耗一次调用且不保存设置；附近地址仅供参考。</p>
        </form>
      </Section>
      <Section title="补全缺失地址" description="为当前资源库中有有效 GPS、但缺少所选语言地址的图片补全信息。相同坐标共用一次查询，已有地址会跳过。"
        action={<Button type="button" variant="ghost" size="sm" onClick={() => setLibraryRevision(value => value + 1)}><RefreshCw />刷新资源库</Button>}>
        <SettingRow title={library ? library.name : '尚未打开资源库'}
          description={library ? `补全语言：${languageLabel}。结果保存在此资源库，切换或关闭资源库会停止任务。` : '请先打开需要补全地址的本地资源库。'}>
          <Button type="button" size="sm" onClick={() => void start()}
            disabled={loading || !settings?.apiKey || dirty || !library || library.state !== 'open' || status === null || running || busy !== null}>
            {busy === 'start' ? <Loader2 className="animate-spin" /> : <MapPin />}补全缺失地址
          </Button>
        </SettingRow>
        {dirty && <p className="text-label text-muted-foreground">请先保存设置，再开始补全。</p>}
        {status && status.state !== 'idle' && (
          <div className="space-y-3 rounded-md bg-muted/50 p-3">
            <div className="flex items-center justify-between gap-3">
              <p role="status" className="text-ui-sm">{STATE_LABELS[status.state]} · {status.libraryName} · {status.language === 'zh' ? '中文' : 'English'}</p>
              {running && <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => void cancel()}><Square />停止</Button>}
              {status.state === 'failed' && <Button type="button" variant="outline" size="sm" onClick={() => toast.error(status.errorText)}>查看原因</Button>}
            </div>
            {running && <ProgressBar percent={status.total > 0 ? status.processed / status.total * 100 : 0} indeterminate={status.total === 0} ariaLabel="地址补全进度" />}
            <p className="text-label text-muted-foreground">已处理 {status.processed} / {status.total} 张 · 已补全 {status.updated} 张 · 未找到 {status.notFound} 张 · 接口请求 {status.requests} 次</p>
          </div>
        )}
        <p className="text-label text-muted-foreground">补全会消耗 Geoapify 额度。任务停止或失败时保留已完成结果，再次执行会继续补齐缺失地址。</p>
      </Section>
    </div>
  )
}
