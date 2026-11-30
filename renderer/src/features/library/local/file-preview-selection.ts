import type { FilePreviewProvider } from './file-preview-api'

/** 该插件为 `extension` 声明的那一组格式里有多少后缀；不支持时为 null。 */
export function matchingFormatSize(provider: FilePreviewProvider, extension: string): number | null {
  const format = provider.formats.find(format => format.extensions.includes(extension))
  return format ? format.extensions.length : null
}

/**
 * 打开某个后缀的文件时默认用哪个预览插件。
 *
 * - 用户上次在这一格式里手动选过的插件优先，只要它仍声明支持；
 * - 否则选「匹配格式组最窄」的那个：只声明 `.csv` / `.tsv` 的 CSV 查看器
 *   会排在同时声明几十种文本格式的通用文本查看器前面；
 * - 一样窄时保持接口返回的插件顺序，结果稳定可预期。
 *
 * 返回空串表示没有插件支持该格式（调用方据此显示「未安装」空态）。
 */
export function defaultFilePreviewProvider(providers: FilePreviewProvider[], extension: string, rememberedId = ''): string {
  if (rememberedId && providers.some(provider => provider.id === rememberedId && matchingFormatSize(provider, extension) !== null)) {
    return rememberedId
  }
  let best = ''
  let bestSize = Number.POSITIVE_INFINITY
  for (const provider of providers) {
    const size = matchingFormatSize(provider, extension)
    if (size === null || size >= bestSize) continue
    best = provider.id
    bestSize = size
  }
  return best
}
