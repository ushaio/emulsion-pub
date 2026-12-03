import { Events } from '@wailsio/runtime'
import * as App from '@/../bindings/mo-gallery-desktop/app'
import { requireWailsResult } from './wails-contracts'

export interface UpdateAsset {
  name: string
  downloadUrl: string
  size: number
  digest: string
  platform: string
  arch: string
  installMode: 'installer' | 'reveal'
}

export interface UpdateInfo {
  currentVersion: string
  latestVersion: string
  updateAvailable: boolean
  releaseUrl: string
  publishedAt: string
  notes: string
  asset?: UpdateAsset
}

export interface UpdateDownloadProgress {
  downloaded: number
  total: number
  percent: number
}

export interface UpdateDownloadResult {
  path: string
  name: string
  installMode: 'installer' | 'reveal'
}

/**
 * 后台下载任务的快照。下载在 Go 侧跑，界面只是观察者：靠它恢复进度与「已下载」，
 * 而不是把任务绑在某一次 RPC 调用上（调用超时/断开时任务仍然继续）。
 */
export interface UpdateDownloadState {
  downloading: boolean
  downloaded: boolean
  path: string
  name: string
  installMode: UpdateDownloadResult['installMode'] | null
  progress: UpdateDownloadProgress
  error: string
}

interface AppUpdaterAPI {
  CheckForUpdates(currentVersion: string, force: boolean): Promise<UpdateInfo>
  StartUpdateDownload(): Promise<void>
  GetUpdateDownloadState(): Promise<UpdateDownloadState>
  OpenDownloadedUpdate(): Promise<void>
}

function appApi() {
  return App
}

function installMode(value: string): UpdateAsset['installMode'] {
  if (value !== 'installer' && value !== 'reveal') throw new Error(`未知更新安装方式: ${value}`)
  return value
}

export async function checkForUpdates(currentVersion: string, force = false): Promise<UpdateInfo> {
  const info = requireWailsResult(await appApi().CheckForUpdates(currentVersion, force), 'CheckForUpdates')
  // 兜底：更新与否最终以「远端版本 > 本机版本」为准。后端也会比一次，但它手里的
  // currentVersion 可能来自旧构建的元数据（历史上出现过安装包 0.9.7、后端仍自报
  // 0.9.3 的情况），那样会把 0.9.6 当成新版本推给用户。前端手里这个 version 是
  // 编译时打进界面的版本，和安装包同源，所以再拦一道：远端不比自己新就不提示。
  const newer = compareVersions(info.latestVersion, currentVersion) > 0
  return {
    ...info,
    asset: info.asset ? { ...info.asset, installMode: installMode(info.asset.installMode) } : undefined,
    updateAvailable: info.updateAvailable && newer,
  }
}

/** 解析 `v0.9.7` / `0.9.7-beta.1` / `0.9.7.1`；解析不了返回 null。 */
function parseVersion(value: string): { parts: number[]; prerelease: string } | null {
  const normalized = String(value || '').trim().replace(/^v/, '')
  const core = normalized.split('-')[0]
  const parts = core.split('.').map(Number)
  if (parts.length < 3 || parts.length > 4 || parts.some((n) => !Number.isInteger(n) || n < 0)) return null
  while (parts.length < 4) parts.push(0)
  return { parts, prerelease: normalized.split('-').slice(1).join('-') }
}

/** 与 Go 侧 compareVersions 同语义：左大返回 1，右大返回 -1，相等 0；解析失败按相等处理。 */
function compareVersions(left: string, right: string): number {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) return 0
  for (let i = 0; i < 4; i += 1) {
    if (a.parts[i] < b.parts[i]) return -1
    if (a.parts[i] > b.parts[i]) return 1
  }
  if (a.prerelease === b.prerelease) return 0
  if (!a.prerelease) return 1
  if (!b.prerelease) return -1
  return a.prerelease < b.prerelease ? -1 : 1
}

export async function isDevelopmentBuild() {
  // v2 读 Environment().buildType === 'dev'，v3 的 EnvironmentInfo 已无该字段。
  // 改为直接问后端，拿到与后端**同一判据**（编译期常量 isDevBuild）。
  return App.IsDevBuild()
}

/** 启动后台下载。立即返回；进度走 `app-update:progress`，终态用 `getUpdateDownloadState` 读。 */
export function startUpdateDownload() {
  return appApi().StartUpdateDownload()
}

/** 读取后台下载任务快照（切页回来 / 整页重载后恢复用）。 */
export function getUpdateDownloadState(): Promise<UpdateDownloadState> {
  return appApi().GetUpdateDownloadState().then((value) => {
    const state = requireWailsResult(value, 'GetUpdateDownloadState')
    return {
      ...state,
      installMode: state.installMode ? installMode(state.installMode) : null,
    }
  })
}

/** 订阅下载进度事件；返回取消订阅函数。 */
export function onUpdateProgress(listener: (progress: UpdateDownloadProgress) => void) {
  return Events.On('app-update:progress', (event) => {
    const progress = event.data as UpdateDownloadProgress | undefined
    if (!progress) return
    listener(progress)
  })
}

export function openDownloadedUpdate() {
  return appApi().OpenDownloadedUpdate()
}
