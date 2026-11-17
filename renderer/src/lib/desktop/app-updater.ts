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

interface AppUpdaterAPI {
  CheckForUpdates(currentVersion: string, force: boolean): Promise<UpdateInfo>
  DownloadUpdate(): Promise<UpdateDownloadResult>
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
  return { ...info, asset: info.asset ? { ...info.asset, installMode: installMode(info.asset.installMode) } : undefined }
}

export async function isDevelopmentBuild() {
  // v2 读 Environment().buildType === 'dev'，v3 的 EnvironmentInfo 已无该字段。
  // 改为直接问后端，拿到与后端**同一判据**（编译期常量 isDevBuild）。
  //
  // Wails uses `dev` only for `wails3 dev`. A debug production binary still
  // uses the production trust boundary and must not install unpacked plugin
  // directories.
  return App.IsDevBuild()
}

export function downloadUpdate(onProgress: (progress: UpdateDownloadProgress) => void) {
  const unsubscribe = Events.On('app-update:progress', (event) => {
    const progress = event.data as UpdateDownloadProgress | undefined
    if (!progress) return
    onProgress(progress)
  })
  return appApi().DownloadUpdate().then((value): UpdateDownloadResult => {
    const result = requireWailsResult(value, 'DownloadUpdate')
    return { ...result, installMode: installMode(result.installMode) }
  }).finally(unsubscribe)
}

export function openDownloadedUpdate() {
  return appApi().OpenDownloadedUpdate()
}
