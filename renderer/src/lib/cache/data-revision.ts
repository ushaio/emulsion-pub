/**
 * 数据域失效计数。
 *
 * 菜单页被 <Activity> 常驻缓存后，「重新进入页面」不再触发重新加载，
 * 因此需要一个显式信号来表达「这块数据已经被写操作改过了」。
 * 写入方调用 bumpDataRevision，页面把 useDataRevision 的返回值作为
 * useCachedPageEffect 的依赖，即可在下次显示时恰好重新加载一次。
 *
 * 这里只保存计数，不保存数据；真正的缓存仍由 lib/cache/app-cache.ts 与
 * lib/cache/persistent-cache.ts 负责。
 */

export type DataRevisionKey =
  | 'overview'
  | 'equipment'
  | 'photos'
  | 'albums'
  | 'tags'
  | 'film-rolls'
  | 'stories'
  | 'friends'
  | 'storage-sources'
  | 'settings'
  // AI 配置（模型源 / Agent / 提示词 / 搜索设置）被写操作改过。
  // 与 'settings' 分开：设置页的站点配置（SettingsPage）用 'settings' 作骨架判据，
  // 保存 AI 配置若复用同一个键，会把整个设置页重新拉一遍并闪一遍骨架。
  // 读者按需同时订阅两键（'settings' 用于「云身份 / 全局失效」，'ai-config' 用于保存）。
  | 'ai-config'
  | 'zine-projects'
  | 'canvas-projects'
  // 云上下文（云服务 + MO 会话 scope）变化时统一失效的信号：
  // 域键表达「写操作影响面」，cloud-scope 表达「云身份变化」。
  | 'cloud-scope'
  // 本机资源库没有可持久化的 payload（persistent-cache 以站点+用户为 scope，
  // 离线时取不到），工作台/资源库每次显示时重读本地 SQLite，因此只用一个版本号。
  | 'local-library'
  // 文章「本地优先」同步：拉取远端文章入库 / 处理冲突后本地文章集合变了，
  // 本地文档列表据此重新加载（见 lib/article-sync 与 store/article-sync）。
  | 'article-sync'
  | 'writing-history'
  // Agent 扩展（Skill / MCP / 授权）快照变化。智能体广场添加内置 Agent 时会顺带装上
  // 它关联的内置 Skill，设置页的「Agent 扩展」若已挂载需要据此重读快照。
  | 'agent-extensions'

const revisions = new Map<DataRevisionKey, number>()
const listeners = new Set<() => void>()

export function getDataRevision(key: DataRevisionKey) {
  return revisions.get(key) ?? 0
}

export function bumpDataRevision(...keys: DataRevisionKey[]) {
  if (keys.length === 0) return

  for (const key of keys) revisions.set(key, getDataRevision(key) + 1)
  for (const listener of [...listeners]) listener()
}

export function subscribeDataRevision(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

// 多窗口：写操作可能发生在另一个窗口（如独立的存储源表单窗口）。bumpDataRevision
// 只作用于本窗口实例，因此写入方走 localStorage 广播，其余窗口通过 storage 事件
// 转成自己的 bump —— 与 preferences 的跨窗口同步同一套机制。
const REVISION_BROADCAST_KEY = 'mo-gallery-data-revision-bump'
const VALID_KEYS: readonly DataRevisionKey[] = [
  'overview', 'equipment', 'photos', 'albums', 'tags', 'film-rolls', 'stories',
  'friends', 'storage-sources', 'settings', 'ai-config', 'zine-projects', 'canvas-projects',
  'cloud-scope', 'local-library', 'article-sync', 'writing-history', 'agent-extensions',
]

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== REVISION_BROADCAST_KEY || !event.newValue) return
    try {
      const payload = JSON.parse(event.newValue) as
        | string[]
        | { keys?: string[]; at?: number }
      // 兼容旧形状（纯键名数组）与新形状（{ keys, at }）。
      const keys = Array.isArray(payload) ? payload : payload.keys
      if (Array.isArray(keys)) {
        bumpDataRevision(...keys.filter((key): key is DataRevisionKey => VALID_KEYS.includes(key as DataRevisionKey)))
      }
    } catch { /* 忽略损坏的广播 */ }
  })
}

/** 在本窗口 bump 之外，把失效信号广播给其他窗口。 */
export function broadcastDataRevision(...keys: DataRevisionKey[]) {
  bumpDataRevision(...keys)
  try {
    // 载荷必须带时间戳 nonce：localStorage.setItem 写入相同字符串不会触发 storage 事件，
    // 而统一失效（如云上下文变化）每次都广播同一份键名列表，只用键名数组会让
    // 第二次及以后的相同失效永远传不到其他窗口（如设置窗口）。
    localStorage.setItem(REVISION_BROADCAST_KEY, JSON.stringify({ keys, at: Date.now() }))
  } catch { /* localStorage 不可用时退化为仅本窗口失效 */ }
}

export function sumDataRevisions(keys: readonly DataRevisionKey[]) {
  let total = 0
  for (const key of keys) total += getDataRevision(key)
  return total
}
