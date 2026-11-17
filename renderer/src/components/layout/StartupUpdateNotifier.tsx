// 进入应用自动检查更新：发现新版本时用一条带「下载更新」按钮的 toast 提示用户。
// 点该按钮 → 跳到「设置 · 关于」并自动开始下载（意图经 lib/desktop/update-prompt 交接）。
import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { version } from '../../../package.json'
import { checkForUpdates, isDevelopmentBuild } from '@/lib/desktop/app-updater'
import { useUpdatePrompt } from '@/lib/desktop/update-prompt'
import { useSettingsNav } from '@/store/preferences'

// 每次应用启动只检查一次。React 严格模式下 effect 会执行两遍，用模块级标记挡住。
let started = false

export function StartupUpdateNotifier() {
  const navigate = useNavigate()
  const setSettingsTab = useSettingsNav((state) => state.setTab)
  const requestAutoDownload = useUpdatePrompt((state) => state.requestAutoDownload)

  useEffect(() => {
    if (started) return
    started = true

    void (async () => {
      try {
        // 开发构建（wails3 dev）没有可信的更新清单，跳过——与「关于」页同一判据。
        if (await isDevelopmentBuild()) return
        const info = await checkForUpdates(version, false)
        if (!info.updateAvailable) return

        toast(`发现新版本 v${info.latestVersion}`, {
          description: '有新版本可用，点击下方按钮下载更新。',
          duration: Infinity,
          action: {
            label: '下载更新',
            onClick: () => {
              // 先把「自动下载」意图写进 store，再跳到设置·关于；关于页读到后自动开始下载。
              requestAutoDownload()
              setSettingsTab('about')
              navigate('/settings')
            },
          },
        })
      } catch {
        // 自动检查失败保持静默，不打扰用户；手动「检查更新」仍会给出错误提示。
      }
    })()
  }, [navigate, setSettingsTab, requestAutoDownload])

  return null
}
