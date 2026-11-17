/**
 * 人物视图的接口层。
 *
 * 只做两件事：把绑定函数转成 Promise 友好的薄包装；把人脸缩略图地址交还给后端。
 * 人脸裁剪图由后端按 (资产, 人脸, 内容版本) 算好键并缓存，前端**不自己拼 URL**
 * —— 键算错只会得到 404，且缓存策略（immutable）会把这个错误固化一年。
 */
import {
  AssignLocalPersonFace,
  CancelLocalPeopleIndex,
  DeleteAllLocalFaceData,
  DeleteLocalPersonGroups,
  EnsureLocalFaceModels,
  GetFacePluginStatus,
  GetLocalFaceModels,
  GetLocalLibraryPreferences,
  GetLocalPeopleIndexStatus,
  GetLocalPersonGroup,
  ListLocalAssetPeople,
  ListLocalPeopleGroups,
  MergeLocalPersonGroups,
  RemoveLocalPersonFace,
  RenameLocalPersonGroup,
  SetLocalLibraryAutoAnalyzePeople,
  SetLocalPersonGroupCover,
  SetLocalPersonGroupState,
  StartLocalPeopleIndex,
  VerifyLocalFaceModels,
} from '@/../bindings/mo-gallery-desktop/app'
import type {
  AssetPersonDTO,
  FaceIndexStatus,
  FaceInferenceModels,
  FaceModelsStatus,
  LocalLibraryPreferences,
  PeopleGroupQuery,
  PeopleIndexScope,
  PersonDeleteResult,
  PersonFaceDTO,
  PersonGroupDTO,
  PersonGroupDetailDTO,
} from '@/../bindings/mo-gallery-desktop/local_library/models'
import type { FacesPluginStatus } from '@/../bindings/mo-gallery-desktop/storage_plugins/models'

export type {
  AssetPersonDTO,
  FaceIndexStatus,
  FaceInferenceModels,
  FaceModelsStatus,
  FacesPluginStatus,
  LocalLibraryPreferences,
  PeopleIndexScope,
  PersonDeleteResult,
  PersonFaceDTO,
  PersonGroupDTO,
  PersonGroupDetailDTO,
}

/** 人物分组的可见状态。空字符串表示「默认列表」（已确认 + 待确认）。 */
export type PersonGroupState = 'candidate' | 'confirmed' | 'hidden' | 'rejected' | ''

/** Wails 的失败对象是 { code, message }，普通异常是 Error。 */
export function peopleErrorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message) return message
  }
  if (error instanceof Error && error.message) return error.message
  return typeof error === 'string' ? error : 'Unknown error'
}

export interface PeopleGroupFilter {
  state?: PersonGroupState
  nameContains?: string
}

export async function listPeopleGroups(filter: PeopleGroupFilter = {}): Promise<PersonGroupDTO[]> {
  const query: PeopleGroupQuery = {}
  if (filter.state) query.state = filter.state
  if (filter.nameContains?.trim()) query.nameContains = filter.nameContains.trim()
  return await ListLocalPeopleGroups(query)
}

export async function getPersonGroup(personId: string, faceLimit = 200, faceOffset = 0): Promise<PersonGroupDetailDTO> {
  return await GetLocalPersonGroup(personId, faceLimit, faceOffset)
}

export async function listAssetPeople(assetId: string): Promise<AssetPersonDTO[]> {
  return await ListLocalAssetPeople(assetId)
}

export async function renamePersonGroup(personId: string, name: string): Promise<PersonGroupDTO> {
  return await RenameLocalPersonGroup(personId, name)
}

export async function setPersonGroupCover(personId: string, faceId: string): Promise<PersonGroupDTO> {
  return await SetLocalPersonGroupCover(personId, faceId)
}

export async function setPersonGroupState(personId: string, state: Exclude<PersonGroupState, ''>): Promise<PersonGroupDTO> {
  return await SetLocalPersonGroupState(personId, state)
}

export async function mergePersonGroups(sourceId: string, targetId: string): Promise<PersonGroupDTO> {
  return await MergeLocalPersonGroups(sourceId, targetId)
}

export async function removePersonFace(personId: string, faceId: string): Promise<PersonGroupDTO> {
  return await RemoveLocalPersonFace(personId, faceId)
}

export async function assignPersonFace(personId: string, faceId: string): Promise<PersonGroupDTO> {
  return await AssignLocalPersonFace(personId, faceId)
}

export async function deletePersonGroups(personIds: string[]): Promise<PersonDeleteResult> {
  return await DeleteLocalPersonGroups(personIds)
}

export async function deleteAllFaceData(deleteModels: boolean): Promise<PersonDeleteResult> {
  return await DeleteAllLocalFaceData(deleteModels)
}

export async function startPeopleIndex(scope: PeopleIndexScope = {}): Promise<FaceIndexStatus> {
  return await StartLocalPeopleIndex(scope)
}

export async function peopleIndexStatus(): Promise<FaceIndexStatus> {
  return await GetLocalPeopleIndexStatus()
}

export async function cancelPeopleIndex(): Promise<void> {
  await CancelLocalPeopleIndex()
}

// 人脸模型是进程级的内存快照，与打开的库、会话都无关。这里留一份最近一次读到的
// 副本：人物面板每次打开都是重新挂载，有它就能直接上屏，不必先闪一下「未安装」。
let cachedFaceModelsStatus: FaceModelsStatus | null = null

/** 最近一次读到的人脸模型状态（同步）。用它做首屏，避免重新挂载时闪「尚未安装」。 */
export function readCachedFaceModelsStatus(): FaceModelsStatus | null {
  return cachedFaceModelsStatus
}

// 人脸能力的来源是插件，不是宿主内置功能：左栏「人物」入口只在装好、启用且当前平台
// 可运行 faces@1 插件时才出现。这份快照同样是进程级的，重挂载时先用它决定入口的显隐。
let cachedFacePluginStatus: FacesPluginStatus | null = null

/** 最近一次读到的人脸插件状态（同步）。没读到过时返回 null，界面按「不可用」处理。 */
export function readCachedFacePluginStatus(): FacesPluginStatus | null {
  return cachedFacePluginStatus
}

/** 人脸插件状态：只读宿主登记表，不会拉起插件进程。 */
export async function facePluginStatus(): Promise<FacesPluginStatus> {
  const status = await GetFacePluginStatus()
  cachedFacePluginStatus = status
  return status
}

export async function faceModelsStatus(): Promise<FaceModelsStatus> {
  const status = await GetLocalFaceModels()
  cachedFaceModelsStatus = status
  return status
}

/** 只校验磁盘上的模型文件（sha256 与尺寸），不触发下载。 */
export async function verifyFaceModels(): Promise<FaceInferenceModels> {
  return await VerifyLocalFaceModels()
}

/** 缺哪个下哪个；已装好的不会重复下载。 */
export async function ensureFaceModels(): Promise<FaceModelsStatus> {
  const status = await EnsureLocalFaceModels()
  cachedFaceModelsStatus = status
  return status
}

export async function setAutoAnalyzePeople(enabled: boolean) {
  return await SetLocalLibraryAutoAnalyzePeople(enabled)
}

/** 本地库偏好（含 autoAnalyzePeople）。设置页开关需要读回真实值再显示。 */
export async function libraryPreferences(): Promise<LocalLibraryPreferences> {
  return await GetLocalLibraryPreferences()
}
