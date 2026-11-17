/**
 * AI 配置的单一事实源。
 *
 * 背景：AI 配置原先有七八个读者，各自在挂载时调一次 `GetAiConfig()` 就缓着：
 * AI 对话页、悬浮球、zine 设计助手、首页默认 Agent、生图页、用量统计、智能体广场。
 * 设置页保存后只能靠 `lib/cache/data-revision` 的 `'ai-config'` 失效信号喊一声，
 * 谁没订阅、谁的 effect 依赖写漏了（悬浮球与 zine 就是 `deps: []`），谁的清单就一直是旧的——
 * 表现为「Agent tab 里改了，别处还是原来那几个 / 还是 MO Agent」。
 *
 * 现在改成一份共享状态：谁写谁 `applySaved`，谁读谁订阅同一份 `config`，
 * 不再各拉各的。多窗口仍走 data-revision 广播：别的窗口保存后本窗口自动重读一次。
 *
 * 这里只放**已保存**的配置。设置页里的草稿仍归 `useAiConfig` 自己管，
 * 未保存的改动不会漏给其他页面（那是另一条已经定过的规矩）。
 */
import { create } from 'zustand'

import { GetAiConfig } from '@/../bindings/mo-gallery-desktop/app'
import { getDataRevision, subscribeDataRevision, type DataRevisionKey } from '@/lib/cache/data-revision'
import { normalizeAiConfig, type AiConfig } from '@/pages/settings/ai/config'

/**
 * 会把 AI 配置写脏的信号。
 * `'ai-config'` 是保存 AI 配置本身；`'settings'` 兜底云身份/全局失效（配置可能被整份替换）。
 */
const WATCHED_KEYS: readonly DataRevisionKey[] = ['ai-config', 'settings']

function watchedRevision() {
  let total = 0
  for (const key of WATCHED_KEYS) total += getDataRevision(key)
  return total
}

interface AiConfigStore {
  /** 已保存的配置；`null` 表示还没读过。 */
  config: AiConfig | null
  /** 每次 `config` 真正换过就 +1，页面把它当订阅键。 */
  revision: number
  loading: boolean
  /** 上一次同步时看到的失效版本号，用来判断是否需要重读。 */
  syncedRevision: number
  /**
   * 读一次配置（有缓存时直接返回；外部改了配置则重读）。
   * 并发调用共用同一个请求，不会重复打 IPC。
   */
  refresh: (options?: { force?: boolean }) => Promise<AiConfig | null>
  /** 设置页保存成功后调用：把刚落盘的配置推进来，所有订阅方立即拿到新值。 */
  applySaved: (config: AiConfig) => void
}

let inflight: Promise<AiConfig | null> | null = null

export const useAiConfigStore = create<AiConfigStore>((set, get) => ({
  config: null,
  revision: 0,
  loading: false,
  syncedRevision: -1,

  refresh: async (options) => {
    if (inflight) return inflight
    const state = get()
    if (!options?.force && state.config && state.syncedRevision === watchedRevision()) {
      return state.config
    }
    set({ loading: true })
    inflight = GetAiConfig()
      .then((result) => {
        const config = normalizeAiConfig(result)
        set(current => ({ config, revision: current.revision + 1, syncedRevision: watchedRevision(), loading: false }))
        return config
      })
      .catch(() => {
        set({ loading: false })
        return get().config
      })
      .finally(() => {
        inflight = null
      })
    return inflight
  },

  applySaved: (config) => {
    // 调用方必须**先** broadcast 再 applySaved：这里记下的是广播之后的版本号，
    // 否则下面的订阅器会把自己这次写入当成「外部改动」再重读一遍。
    set(current => ({ config, revision: current.revision + 1, syncedRevision: watchedRevision(), loading: false }))
  },
}))

if (typeof window !== 'undefined') {
  subscribeDataRevision(() => {
    // 放到下一个宏任务：本窗口保存时是「broadcast → applySaved」，同步比较会误判成外部改动。
    window.setTimeout(() => {
      const state = useAiConfigStore.getState()
      if (state.syncedRevision === watchedRevision()) return
      void state.refresh({ force: true })
    }, 0)
  })
}

/** 供非组件代码（对话框、模块级工具）同步读取。 */
export function currentAiConfig(): AiConfig | null {
  return useAiConfigStore.getState().config
}
