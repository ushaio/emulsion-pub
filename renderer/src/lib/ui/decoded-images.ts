/**
 * 已解码图片元素的短期缓存。
 *
 * 浏览大图上的 `<img>` 已经把原图解好、画在屏幕上；裁剪编辑器如果自己 `new Image()`
 * 再来一遍，即使命中了内存缓存，`onload` 也是异步的 —— 从挂载到第一帧之间有 1~2 帧
 * 什么都没有，用户看到的就是「闪一下」。这里把加载完成的元素登记一份，编辑器直接
 * 拿同一个元素同步 `drawImage`，首帧就带着画面出现。
 *
 * 只留最近几张：资源库里翻页很快，留多了等于把解码位图全钉在内存里。
 */
const MAX_ENTRIES = 4
const decoded = new Map<string, HTMLImageElement>()

/** `<img>` 的 onLoad 里调用：登记这张已经解码完成的元素。 */
export function rememberDecodedImage(src: string, element: HTMLImageElement): void {
  if (!src || !element.complete || element.naturalWidth <= 0) return
  decoded.delete(src)
  decoded.set(src, element)
  while (decoded.size > MAX_ENTRIES) {
    const oldest = decoded.keys().next().value
    if (oldest === undefined) break
    decoded.delete(oldest)
  }
}

/** 取一张已经解码完成的元素；没有登记或已经失效时返回 null。 */
export function recallDecodedImage(src: string): HTMLImageElement | null {
  const element = decoded.get(src)
  if (!element) return null
  if (!element.complete || element.naturalWidth <= 0) {
    decoded.delete(src)
    return null
  }
  return element
}
