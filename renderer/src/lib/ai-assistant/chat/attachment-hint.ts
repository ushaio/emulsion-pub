/**
 * 用户往对话里直接附上的图片：模型看得到画面，但图片本体只是聊天输入图。
 *
 * 应用会把它们持久化成回环地址（`/ai/input-image/<id>`）——这个地址足以在正文里
 * 引用，成文落稿时再按它把字节写进文章文件夹、换成文章内地址。于是这里把真实地址
 * 明确交给模型：能写图片卡，但只能抄这一份地址，不能自己编，也不能留空图位
 * （2026-10-28 的真实对话就是一排空图位）。
 */
export function buildAttachmentAddressHint(imageUrls: readonly string[]): string {
  const urls = imageUrls.map(url => url.trim()).filter(Boolean)
  if (urls.length === 0) return ''
  const count = urls.length === 1 ? '1 image' : `${urls.length} images`
  return [
    `This turn includes ${count} attached to the chat.`,
    'You can place them in the article with ::media{kind="image" src="<url>" title="<short description>"}, copying one of these URLs verbatim:',
    ...urls.map((url, index) => `${index + 1}. ${url}`),
    'The app copies the bytes into the article folder when the draft is saved, so use these exact URLs — never invent a different src, and never leave src/photoId blank.',
    'If you are not placing a photo, write the prose as plain text and do not emit a ::media directive for it.',
  ].join('\n')
}
