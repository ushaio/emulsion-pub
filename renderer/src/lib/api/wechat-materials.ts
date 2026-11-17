/**
 * 公众号素材 API 包装层。
 *
 * 六个绑定在 Go 层已经按 `GetCloudService()` 分流（`"mo"` → official 站，
 * 其余 → 自部署站点），两边返回同一组 DTO，前端不需要判断云服务，因此这一层
 * 只做两件事：
 *   ① 把 Wails 调用的空值收敛成调用方一眼能判断的形状（用户取消返回空串 / null）；
 *   ② 把服务端返回的中文 `error`（微信 errcode / errmsg、MO 云未开放时的
 *      「暂未开放」）原样归一成 Error，交给 UI 直接显示。
 *
 * 「加载失败」这类通用文案是最后手段，只在连异常文本都拿不到时才使用。
 */
import * as App from '@/../bindings/mo-gallery-desktop/app'
import type {
  WeChatBindingDTO,
  WeChatMaterialCapability,
  WeChatMaterialItem,
  WeChatMaterialPage,
} from '@/types/service-models'
import { requireWailsResult } from '@/lib/desktop/wails-contracts'

/** 永久素材 / 临时素材。 */
export type WeChatMaterialKind = 'permanent' | 'temporary'

/** 永久素材按类型分栏；临时素材的列表不分类型（服务端回 `type: "all"`）。 */
export type WeChatMaterialType = 'image' | 'voice' | 'video'

/** 列表请求用的类型：临时素材传 `'all'`（对顾客端表现为「不传类型」）。 */
export type WeChatMaterialListType = WeChatMaterialType | 'all'

/** 服务端 count 上限为 20（design.md §2）。 */
export const WECHAT_MATERIAL_PAGE_SIZE = 20

/** 永久素材的三个类型，顺序与 UI 的类型切换一致。 */
export const WECHAT_MATERIAL_TYPES: readonly WeChatMaterialType[] = ['image', 'voice', 'video']

/** 素材类型在 DTO 里可能是 `image | voice | video | news`，判断是否是可上传的三类。 */
export function isWeChatMaterialType(value: string): value is WeChatMaterialType {
  return value === 'image' || value === 'voice' || value === 'video'
}

/**
 * 把桥接层抛出的异常归一成给用户看的 Error。
 *
 * Wails 把 Go 的 `error` 文本原样放进 `Error.message`，而 Go 侧会把服务端的中文
 * error（微信 errcode / errmsg、「暂未开放」）透传上来，所以这里优先保留原文；
 * 拿不到任何文本时才退回调用方给的本地化兜底文案。
 */
export function toWeChatMaterialError(error: unknown, fallback: string): Error {
  if (error instanceof Error && error.message.trim()) return error
  if (typeof error === 'string' && error.trim()) return new Error(error.trim())
  return new Error(fallback)
}

/** 拉取一页素材。永久素材必须给类型，临时素材传 `'all'`。 */
export async function getWeChatMaterials(
  kind: WeChatMaterialKind,
  materialType: WeChatMaterialListType,
  offset: number,
  count: number = WECHAT_MATERIAL_PAGE_SIZE,
): Promise<WeChatMaterialPage> {
  const result = await App.GetWeChatMaterials(
    kind,
    materialType === 'all' ? '' : materialType,
    offset,
    count,
  )
  return requireWailsResult(result, 'GetWeChatMaterials')
}

/**
 * 能力自检（`get_materialcount`）。
 *
 * 微信的业务错误不会被抛成异常，而是回在 `errcode` / `errmsg` 里，所以这里把
 * 结果原样返回给 UI 判定；绑定自身失败（拿不到结果）时返回 `null`。
 */
export async function getWeChatMaterialCapability(): Promise<WeChatMaterialCapability | null> {
  return await App.GetWeChatMaterialCapability()
}

/** 弹本地文件对话框选文件并上传；用户取消返回 `null`。 */
export async function uploadWeChatMaterial(
  kind: WeChatMaterialKind,
  materialType: WeChatMaterialType,
): Promise<WeChatMaterialItem | null> {
  return await App.UploadWeChatMaterial(kind, materialType)
}

/** 删除素材；临时素材只从服务端索引里移除（微信侧无法删除）。 */
export async function deleteWeChatMaterial(
  mediaId: string,
  kind: WeChatMaterialKind,
): Promise<void> {
  await App.DeleteWeChatMaterial(mediaId, kind)
}

/** 按需取缩略图（data URL）；非图片 / 超 3MB / 取不到时返回空串。 */
export async function getWeChatMaterialThumb(
  mediaId: string,
  kind: WeChatMaterialKind,
  materialType: string,
): Promise<string> {
  const result = await App.GetWeChatMaterialThumb(mediaId, kind, materialType)
  return result ?? ''
}

/** 弹保存对话框并把素材写入本地；用户取消返回空串。 */
export async function saveWeChatMaterial(
  mediaId: string,
  kind: WeChatMaterialKind,
  materialType: string,
  suggestedName: string,
): Promise<string> {
  const result = await App.SaveWeChatMaterial(mediaId, kind, materialType, suggestedName)
  return result ?? ''
}

/**
 * 公众号绑定状态。
 *
 * MO 云未开放该能力时服务端返回 403 + 中文文案，这里同样原样抛出，调用方
 * 直接显示 `error.message` 即可，不要替换成通用「加载失败」。
 */
export async function getWeChatBinding(): Promise<WeChatBindingDTO | null> {
  return await App.GetWeChatBinding()
}
