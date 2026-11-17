import { GetDesktopPluginMarketplace, GetDesktopStoragePlugins } from '@/../bindings/mo-gallery-desktop/app'

/**
 * 市场索引里的可国际化文案（`name` / `description`），以及「插件显示名」的统一取法。
 *
 * 为什么要有这一份：同一款插件名下**有两个名字**——已发布签名包内 manifest 的名字，和市场索引里的
 * 名字。manifest 躺在签名包里，改插件仓库的源码只对下一个版本生效；索引却立刻生效（`webdav` 的
 * 包内名字还是「WebDAV (飞牛云 / 通用)」，索引里早已改成「WebDAV」）。设置页与上传参数面板各解析
 * 一遍，同一个插件就会在两处显示成两个名字 —— 所以两边都走这里这一份。
 */

/**
 * 索引里既能写单个字符串（各语言共用），也能写「界面语言代码 → 文案」映射；宿主把单个字符串广播到
 * zh 与 en 再给界面，所以拿到的通常是映射。入参放宽到字符串：宿主比界面旧时（`wails3 dev` 下 Go 侧
 * 没重编就会这样）拿到的还是索引里的原始写法，直接拿来用，不要因为拿不到映射键就显示空白。
 */
export type MarketplaceText = { [key: string]: string | undefined }

/** 按界面语言取一段索引文案；缺哪个语言就退回另一个，取不到返回空串。 */
export function marketplaceText(value: MarketplaceText | string | undefined, english: boolean): string {
  if (typeof value === 'string') return value.trim()
  const text = english ? value?.en || value?.zh : value?.zh || value?.en
  return text?.trim() ?? ''
}

/** 把一段文案的**所有**语言都摊平成搜索用的词表：用中文搜得到、用英文也搜得到。 */
export function marketplaceTextValues(value: MarketplaceText | string | undefined): string[] {
  if (typeof value === 'string') return value.trim() === '' ? [] : [value.trim()]
  return Object.values(value ?? {}).filter((text): text is string => typeof text === 'string' && text !== '')
}

/**
 * 插件 id → 界面显示名，供「存储源下拉右侧那枚插件名小标签」这类地方使用。
 *
 * 优先用索引里同一个 id 的本地化名字（索引是这些文案当下唯一能跟着界面语言走的来源），拿不到再退回
 * 插件包 manifest 的名字，最后退回插件 id。两个绑定都按「失败不影响主流程」处理：插件名只用于显示。
 */
export async function loadStoragePluginDisplayNames(english: boolean): Promise<Record<string, string>> {
  const [plugins, catalog] = await Promise.all([
    GetDesktopStoragePlugins().catch(() => []),
    GetDesktopPluginMarketplace(false).catch(() => null),
  ])
  const names: Record<string, string> = {}
  for (const plugin of plugins || []) {
    const indexed = marketplaceText((catalog?.plugins || []).find((item) => item.id === plugin.id)?.name, english)
    names[plugin.id] = indexed || plugin.name || plugin.id
  }
  return names
}
