/**
 * 落稿前的「媒体卡有没有图」检查。
 *
 * 走 Milkdown 的解析器，而不是按行找 `src=`：拼图（`kind="gallery"`）的图片地址在
 * `images` 的 JSON 里，指令本身没有 `src` 属性。按行找会把一张完全合法的拼图当成
 * 裂图，整篇落稿被拒（2026-10-28 的对话 c4fa3a98… 就卡在这里：模型写对了 gallery，
 * 预览卡却始终弹不出来）。
 */
import { getMilkdownMedia, type MediaCardData } from '@mo-gallery/milkdown/media'

/** 一条媒体卡是否有可用的图片 / 媒体来源。 */
export function mediaHasSource(media: MediaCardData): boolean {
  if (media.kind === 'gallery') {
    // 拼图只要有一格能渲染出来就不算裂图；每一格的外观由预览与渲染器继续校验。
    return (media.images ?? []).some(image => Boolean(image.src || image.photoId || image.uploadId))
  }
  if (media.kind === 'upload') return Boolean(media.uploadId)
  return Boolean(media.src || media.photoId)
}

/** 统计没有可用来源的媒体卡条数；0 表示可以落稿。 */
export function countMediaWithoutSource(markdown: string): number {
  return getMilkdownMedia(markdown).filter(media => !mediaHasSource(media)).length
}
