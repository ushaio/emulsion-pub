import { useCallback, useEffect, useRef, useState } from 'react'
import type { PaletteFilter } from '@mo-gallery/image-pipeline/colors'
import { useCloudService } from '@/store/cloud-service'
import { usePhotoFilters } from '@/store/preferences'
import { useLocalLibraryStore } from './local/store'
import type { AssetAvailability, AssetStructuredFilters } from './local/types'
import type { LibrarySource } from './source'

/**
 * 资源库的浏览历史：只记「导航跳转」，不记选中、排序、搜索输入这类连续动作。
 *
 * 为什么放在来源外壳（ResourceLibrary）而不是各库内部：上一步 / 下一步要能跨
 * 「云端 ↔ 本地 ↔ 公众号」回退，而切来源本身就是一次跳转；两个库各自记一份，
 * 切回来源时就接不上前后顺序了。
 *
 * 存档的字段是「当前在看什么」的最小集合：文件夹 / 可用性 / 收藏 / 集合 / 标签 /
 * 结构化筛选（本地），相册 / 视图 / 标签与各项筛选（云端）。搜索词与排序刻意不记：
 * 搜索是逐字输入的过程，排序只是呈现顺序，把它们纳入历史会让每敲一个字、每换一次
 * 排序都占一个「上一步」，回退时也分不清用户想回到哪一屏。
 */

export type CloudLibraryView = 'photos' | 'albums' | 'film-rolls'

/**
 * 工作台自己的「在看哪一面」：人物 / 特征识别、相似图检查、视频与 Live Photo 范围、
 * 以图搜图条件。这些状态留在 `LocalLibraryWorkbench` 里（覆盖层要保持网格挂载、
 * 关掉回到原滚动位置），不在 store 里，所以用适配器交道浏览历史：捕获时读、回放时写。
 */
export interface LocalLibraryViewState {
  peopleOpen: boolean
  focusedPersonId: string | null
  peoplePersonId: string | null
  nearDupOpen: boolean
  livePhotoOnly: boolean
  videoOnly: boolean
  clipsOnly: boolean
  imageSearch: { assetId: string; fileName: string; mode: 'semantic' | 'phash' } | null
}

interface LocalLibraryViewAdapter {
  get: () => LocalLibraryViewState
  set: (state: LocalLibraryViewState) => void
}

let localViewAdapter: LocalLibraryViewAdapter | null = null
const viewChangeListeners = new Set<() => void>()

/** 工作台挂载时登记读数与写回；卸载时注销，历史在该库未打开时不会保留面板状态。 */
export function registerLocalLibraryViewAdapter(adapter: LocalLibraryViewAdapter) {
  localViewAdapter = adapter
  viewChangeListeners.forEach((listener) => listener())
  return () => {
    if (localViewAdapter === adapter) localViewAdapter = null
  }
}

/** 面板 / 范围开关变了：让历史知道这是一次浏览跳转（与 store 订阅同一套延迟判重）。 */
export function notifyLocalLibraryViewChanged() {
  viewChangeListeners.forEach((listener) => listener())
}

export interface LibraryNavigationSnapshot {
  source: LibrarySource
  /** 记录当时的云服务：自部署与 MO云 的相册 id 互不相通，切了来源就不能沿用旧记录。 */
  cloudService: string
  local: {
    /** 当前打开的资源库；换了库（或没打开库）时历史不能沿用，见 `identityOf`。 */
    libraryId: string
    folder: string
    availability: AssetAvailability
    favoritesOnly: boolean
    collectionIds: string[]
    tagNames: string[]
    filters: AssetStructuredFilters
    /** 工作台面板与范围；库没打开时为 null。 */
    view: LocalLibraryViewState | null
  }
  cloud: {
    view: CloudLibraryView
    /** 相册详情（`?manage=<id>`）：打开相册也是一次跳转，不能只回到相册列表。 */
    manageId: string | null
    albumTab: 'overview' | 'photos'
    albumId: string | null
    tags: string[]
    photoType: string | null
    fileFormats: string[]
    channel: string | null
    cameraId: string | null
    lensId: string | null
    featured: boolean | null
    colorLabels: string[]
    ratingMin: number | null
    ratingMax: number | null
    palette: PaletteFilter | undefined
  }
}

/** 历史栈上限：浏览记录只用来自如地来回走，不承担「回到很久以前」的职责。 */
const MAX_ENTRIES = 50
/** 合并连点：一次跳转往往连着改几个字段，等落定后再记一条。 */
const RECORD_DELAY_MS = 80
/** 回放期间放宽的窗口，避免回放过程中的中间态被误记成新的一步。 */
const APPLY_GUARD_MS = 140

export function captureLibraryNavigation(
  source: LibrarySource,
  view: CloudLibraryView,
  url: { manageId: string | null; albumTab: 'overview' | 'photos' },
): LibraryNavigationSnapshot {
  const local = useLocalLibraryStore.getState()
  const cloud = usePhotoFilters.getState()
  const cloudService =
    source === 'mo-cloud'
      ? 'mo'
      : source === 'cloud'
        ? 'self'
        : useCloudService.getState().service
  return {
    source,
    cloudService,
    local: {
      libraryId: local.snapshot?.libraryId ?? '',
      folder: local.folder,
      availability: local.availability,
      favoritesOnly: local.favoritesOnly,
      collectionIds: [...local.collectionIds],
      tagNames: [...local.tagNames],
      filters: { ...local.filters },
      view: localViewAdapter?.get() ?? null,
    },
    cloud: {
      view,
      manageId: url.manageId,
      albumTab: url.albumTab,
      albumId: cloud.albumId,
      tags: [...cloud.tags],
      photoType: cloud.photoType,
      fileFormats: [...cloud.fileFormats],
      channel: cloud.channel,
      cameraId: cloud.cameraId,
      lensId: cloud.lensId,
      featured: cloud.featured,
      colorLabels: [...cloud.colorLabels],
      ratingMin: cloud.ratingMin,
      ratingMax: cloud.ratingMax,
      palette: cloud.palette,
    },
  }
}

const snapshotSignature = (snapshot: LibraryNavigationSnapshot) => JSON.stringify(snapshot)

/**
 * 历史只在同一个「资源库 + 云服务」内成立：换了库或切了云服务，旧记录里的文件夹、
 * 相册在新环境下不一定存在，退回过去只会得到一屏空结果 —— 这种时候直接从头记。
 */
const identityOf = (snapshot: LibraryNavigationSnapshot) =>
  `${snapshot.local.libraryId}|${snapshot.cloudService}`

/** 把存档写回两个库；调用方另外负责来源与 URL 参数（`view` 是 URL 上的，不在这里）。 */
export function applyLibraryNavigation(snapshot: LibraryNavigationSnapshot) {
  useLocalLibraryStore.setState({
    folder: snapshot.local.folder,
    availability: snapshot.local.availability,
    favoritesOnly: snapshot.local.favoritesOnly,
    collectionIds: [...snapshot.local.collectionIds],
    tagNames: [...snapshot.local.tagNames],
    filters: { ...snapshot.local.filters },
    selectedAsset: null,
    // 回放是一次视图跳转：上图预览留着会把恢复出来的覆盖层（人物 / 相似图）整个盖住。
    previewAsset: null,
  })
  // 面板状态在工作台里：连同人物聚焦、相似图检查、视频范围、以图搜图一起写回。
  if (snapshot.local.view) localViewAdapter?.set(snapshot.local.view)
  usePhotoFilters.setState({
    albumId: snapshot.cloud.albumId,
    tags: [...snapshot.cloud.tags],
    photoType: snapshot.cloud.photoType,
    fileFormats: [...snapshot.cloud.fileFormats],
    channel: snapshot.cloud.channel,
    cameraId: snapshot.cloud.cameraId,
    lensId: snapshot.cloud.lensId,
    featured: snapshot.cloud.featured,
    colorLabels: [...snapshot.cloud.colorLabels],
    ratingMin: snapshot.cloud.ratingMin,
    ratingMax: snapshot.cloud.ratingMax,
    palette: snapshot.cloud.palette,
  })
}

export interface LibraryNavigationHistory {
  canUndo: boolean
  canRedo: boolean
  undo: () => void
  redo: () => void
}

/**
 * 记录浏览跳转并给出上一步 / 下一步。
 *
 * 记录方式是从两个 zustand store 订阅变化，延迟判重后入栈：中间态（点文件夹时
 * 顺带清空集合这类）会在延迟窗口里合并掉，回放时又被 guard 挡住，不会出现
 * 「回退一次只退了一半」的记录。
 */
export function useLibraryNavigationHistory(params: {
  source: LibrarySource
  view: CloudLibraryView
  manageId: string | null
  albumTab: 'overview' | 'photos'
  apply: (snapshot: LibraryNavigationSnapshot) => void
}): LibraryNavigationHistory {
  const { source, view, manageId, albumTab, apply } = params

  const sourceRef = useRef(source)
  const viewRef = useRef(view)
  const manageIdRef = useRef(manageId)
  const albumTabRef = useRef(albumTab)
  const applyRef = useRef(apply)
  sourceRef.current = source
  viewRef.current = view
  manageIdRef.current = manageId
  albumTabRef.current = albumTab
  applyRef.current = apply

  const stackRef = useRef<{ entries: LibraryNavigationSnapshot[]; index: number }>({
    entries: [],
    index: -1,
  })
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const applyingRef = useRef(false)
  const [state, setState] = useState({ canUndo: false, canRedo: false })

  const sync = useCallback(() => {
    const { entries, index } = stackRef.current
    setState({ canUndo: index > 0, canRedo: index >= 0 && index < entries.length - 1 })
  }, [])

  const scheduleRef = useRef<() => void>(() => {})

  useEffect(() => {
    const flush = () => {
      timerRef.current = null
      if (applyingRef.current) return
      const snapshot = captureLibraryNavigation(sourceRef.current, viewRef.current, {
        manageId: manageIdRef.current,
        albumTab: albumTabRef.current,
      })
      const signature = snapshotSignature(snapshot)
      const stack = stackRef.current
      const top = stack.entries[stack.index]
      // 换了库 / 云服务：旧记录在新环境里没有意义，清空后从当前位置重新起一条。
      if (top && identityOf(top) !== identityOf(snapshot)) {
        stack.entries = []
        stack.index = -1
      }
      if (stack.index >= 0 && snapshotSignature(stack.entries[stack.index]) === signature) return
      // 新跳转从当前位置切开：已经在右侧的「下一步」不再有意义。
      stack.entries = stack.entries.slice(0, stack.index + 1)
      stack.entries.push(snapshot)
      stack.index = stack.entries.length - 1
      if (stack.entries.length > MAX_ENTRIES) {
        stack.entries = stack.entries.slice(-MAX_ENTRIES)
        stack.index = stack.entries.length - 1
      }
      sync()
    }

    const schedule = () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(flush, RECORD_DELAY_MS)
    }
    scheduleRef.current = schedule

    // 开局先落一条基准，否则第一次跳转之后没有「上一步」可回。
    flush()
    const unsubscribeLocal = useLocalLibraryStore.subscribe(schedule)
    const unsubscribeCloud = usePhotoFilters.subscribe(schedule)
    viewChangeListeners.add(schedule)

    return () => {
      unsubscribeLocal()
      unsubscribeCloud()
      viewChangeListeners.delete(schedule)
      scheduleRef.current = () => {}
      if (timerRef.current !== null) clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [sync])

  // 来源与视图是外壳上的状态（URL 派生），store 订阅覆盖不到，单独触发一次。
  useEffect(() => {
    scheduleRef.current()
  }, [source, view, manageId, albumTab])

  const step = useCallback((offset: number) => {
    const stack = stackRef.current
    const target = stack.index + offset
    if (target < 0 || target >= stack.entries.length) return
    stack.index = target
    applyingRef.current = true
    if (timerRef.current !== null) clearTimeout(timerRef.current)
    timerRef.current = null
    applyRef.current(stack.entries[target])
    // 回放会连着改来源与两个 store；等这些更新都落地再恢复记录，避免碎片被记账。
    setTimeout(() => {
      applyingRef.current = false
      sync()
    }, APPLY_GUARD_MS)
    sync()
  }, [sync])

  const undo = useCallback(() => step(-1), [step])
  const redo = useCallback(() => step(1), [step])

  return { canUndo: state.canUndo, canRedo: state.canRedo, undo, redo }
}
