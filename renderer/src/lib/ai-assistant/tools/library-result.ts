/**
 * `library_search_assets` / `library_list` 的工具结果形状，以及从工具输出还原卡片分组。
 *
 * 为什么工具返回**对象**而不是一段纯文本：用户实测的反馈是「回复全是文字，不适合观看」——
 * 模型把工具结果改写成了一串文件名清单。照片查询的结果应当直接看见图，所以工具输出里
 * 携带足以渲染缩略图网格的结构化数据（id / 库 / 时间 / 器材 / 缩略图与预览地址），对话里
 * 的卡片直接用这份数据渲染；模型自己只需要写一两句概括。
 *
 * 这份数据同时是**历史消息的渲染来源**：工具输出被存进消息 metadata 的 trace block
 * （`type: 'tool'` 的 `output`），重新打开对话时 `readLibrarySearchToolResult` 把它读回来，
 * 所以卡片在回放时同样出现，不依赖本次会话的临时状态。
 */

export const LIBRARY_SEARCH_RESULT_KIND = 'library_search_assets'
export const LIBRARY_LIST_RESULT_KIND = 'library_list'

/** 一个参与本次检索的资源库。库根路径（盘符目录）**故意不在这里**：卡片不显示它，
 * 模型拿到只会把它写进回复（2026-10 实测里就是「H:\\图片资源库」这类内部信息）。 */
export interface LibrarySearchLibraryInfo {
  id: string
  name: string
  /** 是否是用户当前打开着的那个库。 */
  open: boolean
  /** 本次命中的总数（library_list 里是库内素材总数）。 */
  matched: number
  /** 库内活跃素材数（library_list 才有）。 */
  assetCount?: number
  /** 非空表示这个库这次没读成。原话是给人看的短句，模型只在相关时用一句人话转述。 */
  error?: string
}

/** 一条命中：卡片渲染所需的最小集合 + 模型回答所需的元数据。 */
export interface LibrarySearchItem {
  id: string
  libraryId: string
  libraryName: string
  /** 标题（displayTitle，缺失时就是文件名）。 */
  title: string
  fileName: string
  /** 进入资源库的时间，**用户本地时间** `YYYY-MM-DD HH:mm`（无 Z）。 */
  addedAt?: string
  /** 拍摄时间，EXIF 原样的**墙上时间** `YYYY-MM-DD HH:mm`（不换算时区）。 */
  capturedAt?: string
  camera?: string
  /** 库内文件夹（人能看懂的相册名），不含盘符。 */
  folder?: string
  /** 镜头与曝光（焦距 / 光圈 / 快门 / ISO），有就带上，省一次 photos_context。 */
  lens?: string
  exposure?: string
  /** 有没有 GPS（只给有无，不把坐标塞进回复）。 */
  gps?: boolean
  /**
   * 文件大小（字节）。瓦片的 caption 显示成「1.2 MB」—— 资源库里的瓦片就是这一项，
   * 对话里也照同一口径，不再塞时间 / 相机这些资源库不放在瓦片上的信息。
   */
  byteSize?: number
  /** 是否收藏：决定瓦片左下角那枚心标。 */
  favorite?: boolean
  /** 缩略图 / 预览地址（已带 `?library=<id>`，关闭的库也能显示）。 */
  thumb: string
  preview: string
  width: number
  height: number
}

export type LibrarySearchSort = 'added' | 'captured'

/**
 * 这一轮要检索的素材类型（按用户诉求决定，见 `library-query.ts`）：
 * - `photo`（默认）= 只按图片扩展名白名单查（对应后端 `photosOnly`）；
 * - `video` = 只按可播放视频扩展名查（对应后端 `videoOnly`）；
 * - `all` = 不做类型过滤（照片、视频与非媒体文件都会返回，仅当用户明确要「文件/全部」时用）。
 */
export type LibrarySearchMediaType = 'photo' | 'video' | 'all'

export interface LibrarySearchToolResult {
  kind: typeof LIBRARY_SEARCH_RESULT_KIND
  /** 给模型看的一句话概括；卡片不复用它（卡片自己按语言拼表头）。 */
  summary: string
  sort: LibrarySearchSort
  /** 这一轮检索的素材类型；缺省（历史消息）按照片处理。 */
  mediaType?: LibrarySearchMediaType
  libraries: LibrarySearchLibraryInfo[]
  /** 各库命中数之和，可能大于 items.length。 */
  total: number
  returned: number
  truncated: boolean
  items: LibrarySearchItem[]
  /** 空结果 / 部分库失败时的提示，模型据此决定是换个说法还是如实转述。 */
  note?: string
}

export interface LibraryListToolResult {
  kind: typeof LIBRARY_LIST_RESULT_KIND
  summary: string
  total: number
  libraries: LibrarySearchLibraryInfo[]
  /** 给模型的操作提示：这份清单不该被逐条念给用户，见 `executeLibraryList`。 */
  note?: string
}

/** 日期分组：同一天的照片放在一组，标题就是这一天。 */
export interface LibrarySearchDayGroup {
  key: string
  /** `YYYY-MM-DD`；时间缺失时是空串，标题由界面补「时间未知」。 */
  date: string
  items: LibrarySearchItem[]
}

/** 先按库、再按天分组；只有一个库有结果时，界面只渲染日期那一级。 */
export interface LibrarySearchGroup {
  key: string
  libraryId: string
  libraryName: string
  libraryOpen: boolean
  items: LibrarySearchItem[]
  days: LibrarySearchDayGroup[]
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}/

/**
 * 一条命中的日期键（卡片按天分组的键）：按本轮排序口径取，缺失时退回另一个，
 * 两个都没有就是空串（界面归到「时间未知」）。
 *
 * 这里的时间已经是**本地化的字符串**（`library-time.ts` 的 `formatLocalDateTime` /
 * `formatWallClock`），所以直接切前 10 位就是用户眼里的那一天，不再走 `new Date()`
 * ——那会把本地时间又解释一次，跨零点的照片会分到错的一天。
 */
export function libraryItemDate(item: LibrarySearchItem, sort: LibrarySearchSort): string {
  const primary = sort === 'captured' ? item.capturedAt : item.addedAt
  const fallback = sort === 'captured' ? item.addedAt : item.capturedAt
  const source = (primary || fallback || '').trim()
  return ISO_DATE.test(source) ? source.slice(0, 10) : ''
}

/**
 * 分组：库 → 天。库的顺序保持结果里的先后（Go 侧已把打开的库排在最前），天按出现顺序
 * （结果本身已按时间倒序）。只有单库结果时调用方可以忽略库那一级。
 */
export function buildLibrarySearchGroups(result: LibrarySearchToolResult): LibrarySearchGroup[] {
  const groups: LibrarySearchGroup[] = []
  const byLibrary = new Map<string, LibrarySearchGroup>()
  for (const item of result.items) {
    const key = item.libraryId || item.libraryName || 'unknown'
    let group = byLibrary.get(key)
    if (!group) {
      group = {
        key,
        libraryId: item.libraryId,
        libraryName: item.libraryName,
        libraryOpen: result.libraries.find(library => library.id === item.libraryId)?.open ?? false,
        items: [],
        days: [],
      }
      byLibrary.set(key, group)
      groups.push(group)
    }
    group.items.push(item)
    const date = libraryItemDate(item, result.sort)
    let day = group.days.find(entry => entry.date === date)
    if (!day) {
      day = { key: `${key}#${date || 'unknown'}`, date, items: [] }
      group.days.push(day)
    }
    day.items.push(item)
  }
  return groups
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * 工具输出可能的两种形态：内建模型的循环交给 trace 的是**对象**，而经 MCP 桥回来的是
 * **JSON 字符串**（桥的约定就是「载荷是什么样，模型就读什么样」）。卡片两者都要认，
 * 否则同一条检索换个后端就画不出来 —— 只是多一次 parse，失败就当没这个结果。
 *
 * MCP 桥还有第三层信封：`{"content":[{"type":"text","text":"{…真正的载荷…}"}]}`。Mastra
 * 链路拿到的正是它（实测 `library_search_assets` 的 trace 输出是一个 map，`kind` 埋在
 * 里面的 text 里），只认顶层的话 `kind` 永远对不上，照片网格整块不出现 —— 用户在对话里
 * 只看到一段文字。所以顺手拆信封：content / structuredContent / result 任一层拿到形状
 * 正确的对象就返回。
 */
function readPayload(value: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 4 || value === undefined || value === null) return null
  if (typeof value === 'string') {
    const text = value.trim()
    if (!text.startsWith('{')) return null
    try {
      const parsed: unknown = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return readPayload(parsed, depth + 1)
    } catch {
      return null
    }
    return null
  }
  if (typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (Array.isArray(record.content)) {
    for (const part of record.content) {
      if (!part || typeof part !== 'object') continue
      const text = (part as Record<string, unknown>).text
      if (typeof text !== 'string') continue
      const inner = readPayload(text, depth + 1)
      if (inner) return inner
    }
  }
  for (const key of ['structuredContent', 'result']) {
    const inner = readPayload(record[key], depth + 1)
    if (inner) return inner
  }
  return record
}

function readLibraryInfo(value: unknown): LibrarySearchLibraryInfo | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const id = readString(record.id)
  const name = readString(record.name)
  if (!id && !name) return null
  return {
    id,
    name,
    // 库根路径（盘符目录）不往模型那边发：卡片不需要，模型却会把它写进回复。
    open: record.open === true,
    matched: readNumber(record.matched),
    ...(record.assetCount === undefined ? {} : { assetCount: readNumber(record.assetCount) }),
    ...(readString(record.error) ? { error: String(record.error) } : {}),
  }
}

function readItem(value: unknown): LibrarySearchItem | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const id = readString(record.id)
  if (!id) return null
  const fileName = readString(record.fileName)
  return {
    id,
    libraryId: readString(record.libraryId),
    libraryName: readString(record.libraryName),
    title: readString(record.title) || fileName || id,
    fileName,
    ...(readString(record.addedAt) ? { addedAt: String(record.addedAt) } : {}),
    ...(readString(record.capturedAt) ? { capturedAt: String(record.capturedAt) } : {}),
    ...(readString(record.camera) ? { camera: String(record.camera) } : {}),
    ...(readString(record.folder) ? { folder: String(record.folder) } : {}),
    ...(readString(record.lens) ? { lens: String(record.lens) } : {}),
    ...(readString(record.exposure) ? { exposure: String(record.exposure) } : {}),
    ...(record.gps === true ? { gps: true } : {}),
    ...(typeof record.byteSize === 'number' && Number.isFinite(record.byteSize) && record.byteSize > 0
      ? { byteSize: record.byteSize }
      : {}),
    ...(record.favorite === true ? { favorite: true } : {}),
    thumb: readString(record.thumb),
    preview: readString(record.preview),
    width: readNumber(record.width),
    height: readNumber(record.height),
  }
}

/**
 * 从工具输出（本轮事件或历史消息里的 trace block）还原检索结果；不是这个工具的输
 * 出、或者形状不对时返回 null，调用方据此不渲染卡片。
 */
export function readLibrarySearchToolResult(value: unknown): LibrarySearchToolResult | null {
  const record = readPayload(value)
  if (!record) return null
  if (record.kind !== LIBRARY_SEARCH_RESULT_KIND) return null
  const items = Array.isArray(record.items) ? record.items.map(readItem).filter((item): item is LibrarySearchItem => item !== null) : []
  const libraries = Array.isArray(record.libraries)
    ? record.libraries.map(readLibraryInfo).filter((library): library is LibrarySearchLibraryInfo => library !== null)
    : []
  const sort: LibrarySearchSort = record.sort === 'captured' ? 'captured' : 'added'
  const mediaType: LibrarySearchMediaType = record.mediaType === 'video' || record.mediaType === 'all' ? record.mediaType : 'photo'
  return {
    kind: LIBRARY_SEARCH_RESULT_KIND,
    summary: readString(record.summary),
    sort,
    mediaType,
    libraries,
    total: readNumber(record.total),
    returned: readNumber(record.returned) || items.length,
    truncated: record.truncated === true,
    items,
    // `note` 是给模型的操作提示（「只在相关时一句话告知」），不是给用户看的原文：
    // 不保留，免得时间线把它当 detail 展示出来。
  }
}

/** 同上，还原 `library_list` 的输出。 */
export function readLibraryListToolResult(value: unknown): LibraryListToolResult | null {
  const record = readPayload(value)
  if (!record) return null
  if (record.kind !== LIBRARY_LIST_RESULT_KIND) return null
  const libraries = Array.isArray(record.libraries)
    ? record.libraries.map(readLibraryInfo).filter((library): library is LibrarySearchLibraryInfo => library !== null)
    : []
  return {
    kind: LIBRARY_LIST_RESULT_KIND,
    summary: readString(record.summary),
    total: readNumber(record.total) || libraries.length,
    libraries,
    ...(readString(record.note) ? { note: String(record.note) } : {}),
  }
}
/**
 * 过程时间线里那一行的一句话：`3 张 · 我的照片库` /
 * `没有命中 · 2026-10-01 之后` —— 让用户不必展开就知道这次查了什么。
 */
export function describeLibrarySearchStep(input: unknown, output: unknown, language: 'zh' | 'en'): { summary: string, detail?: string } {
  const zh = language === 'zh'
  const args = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const parts: string[] = []
  const search = readString(args.search)
  if (search) parts.push(search)
  const camera = readString(args.camera)
  if (camera) parts.push(camera)
  const library = readString(args.library)
  if (library) parts.push(library)
  const tags = Array.isArray(args.tags) ? args.tags.filter((tag): tag is string => typeof tag === 'string') : []
  if (tags.length > 0) parts.push(tags.join(' + '))
  const sort = args.sort === 'captured' ? 'captured' : 'added'
  parts.push(sort === 'captured' ? (zh ? '按拍摄时间' : 'by capture time') : (zh ? '按添加时间' : 'by addition time'))

  const result = readLibrarySearchToolResult(output)
  const summary = parts.join(' · ')
  if (!result) return { summary }
  if (result.items.length === 0) {
    const failed = result.libraries.filter(library => library.error)
    // 失败原因优先，其次是工具带回的 note（查询本身失败时一个库都列不出来），最后才是「没命中」。
    const detail = failed.length > 0
      ? failed.map(library => `${library.name || library.id}: ${library.error}`).join('; ')
      : (zh ? '没有命中的素材' : 'no matching asset')
    return { summary, detail }
  }
  const libraries = new Set(result.items.map(item => item.libraryName || item.libraryId)).size
  const count = zh ? `${result.total} 张` : `${result.total} asset(s)`
  const scope = libraries > 1
    ? (zh ? `${libraries} 个资源库` : `${libraries} libraries`)
    : (result.items[0]?.libraryName || (zh ? '资源库' : 'library'))
  return { summary: `${summary} → ${count} · ${scope}` }
}

/**
 * 一条助手消息里可能有多轮 `library_search_assets`（先查一个读不到的库得空、再查另一个
 * 库）。卡片只渲染**最后一次有结果**的那一轮：一条消息里堆三四张重复卡既难看，也让人
 * 以为查了好几次都没结果。全失败 / 全空的那几轮不渲染卡片（失败原因已经在时间线那一行
 * 里），正文说一句就够。
 *
 * 输入是 trace 里按出现顺序排好的工具输出；返回要渲染的那一份（没有就 null）。
 */
export function pickLibrarySearchCardOutput(outputs: readonly unknown[]): LibrarySearchToolResult | null {
  let picked: LibrarySearchToolResult | null = null
  for (const output of outputs) {
    const result = readLibrarySearchToolResult(output)
    if (result && result.items.length > 0) picked = result
  }
  return picked
}
