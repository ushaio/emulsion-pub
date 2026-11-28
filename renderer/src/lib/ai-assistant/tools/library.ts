/**
 * `library_search_assets` / `library_list` 工具：在本地资源库里找素材（最近添加、按时间、
 * 按关键词、按器材 / 标签），以及列出用户有哪几个资源库。
 *
 * 为什么需要它们（2026-10 两次真实对话）：
 *
 * 1. 用户问「最近添加了哪些照片到资源库」时，内建 MOAgent 手上唯一和照片有关的工具是
 *    `photos_context`，而它要的是**已经在对话里**的照片 id。于是模型去 `run_command`
 *    里 `ls` / `find . -iname '*.jpg'` / 找 `*.db` —— 那是文章工作区，资源库不在那儿 ——
 *    找到 0 条后又让用户「粘贴照片 id」，并断言「读不到什么时候被加进资源库」。
 * 2. 桌面端可以登记多个资源库，而同一时刻只有一个是「打开」的。第一版只查当前库，用户
 *    的另外几个库对模型完全不存在，回复里也从不说明查的是哪个库。
 *
 * 所以这里有两条只读通道：
 *
 * - `library_list`：每个已登记资源库的名称 / 根路径 / 素材数 / 是否当前打开 / 不可用原因；
 * - `library_search_assets`：默认查**所有**已登记资源库（`library` 可限定一个），结果在
 *   Go 侧归并排序、每条都带 `libraryId` / `libraryName`，不切换用户当前打开的库。
 *
 * 两条都只读（`SearchLocalLibraryAssets` 不写盘，误调一次只是白查一次），因此不做逐次
 * 审批。查询失败 / 库全都读不到时执行体把宿主的原话带回去让模型转述，不抛出整轮失败。
 *
 * 两个工具都返回**结构化对象**而不是纯文本：对话里的缩略图卡片直接用这份数据渲染
 * （见 `components/ai/message/LibrarySearchResults.tsx` 与 `library-result.ts`），模型只需要
 * 写一两句概括。返回的 id 与 `photos_context` 是同一套本地资源 id。
 */
import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'
import type { AssetQuery, LibraryAssetHit, LibraryAssetScope } from '@/features/library/local/types'
import { formatLibraryError, localLibraryApi } from '@/features/library/local/api'
import { formatLocalDateTime, formatWallClock } from './library-time'
import {
  DEFAULT_LIBRARY_SEARCH_LIMIT,
  MAX_LIBRARY_SEARCH_LIMIT,
  libraryLatestDayOf,
  libraryToday,
  planLibrarySearch,
  type LibrarySearchDateScope,
  type LibrarySearchPlan,
  type LibrarySearchPlanError,
} from './library-query'
import {
  LIBRARY_LIST_RESULT_KIND,
  LIBRARY_SEARCH_RESULT_KIND,
  type LibraryListToolResult,
  type LibrarySearchItem,
  type LibrarySearchLibraryInfo,
  type LibrarySearchSort,
  type LibrarySearchToolResult,
} from './library-result'
import { localFact } from './photos'

/**
 * 工具名。检索工具名与工具输出的 `kind` 是同一个字符串 —— 消息里的卡片按这个 name 找
 * trace block，分成两处写迟早会漂。
 */
export const LIBRARY_SEARCH_TOOL = LIBRARY_SEARCH_RESULT_KIND
export const LIBRARY_LIST_TOOL = 'library_list'

export const LIBRARY_SEARCH_DESCRIPTION = [
  'Search the user\'s local photo libraries (资源库) — the catalog of every photo, video and file they have added to the app.',
  'By default it searches EVERY library the user has registered, newest first GLOBALLY (all libraries merged, never grouped per library), and each result says which library it came from; pass library to look at just one (id, name or root path).',
  'Each result carries the asset id, title, when it was added to the library (user local time), when it was taken (the camera\'s own time), camera, lens, exposure, folder and whether it has GPS — usually enough to answer without photos_context.',
  'sort "added" (default) orders by when the asset entered the library, "captured" by when the photo was taken; both newest first.',
  'Pass formats for format-level requests: omit it for a broad 查图片 / 查照片 (defaults to the full image whitelist); 查视频 → formats:["video"]; a specific format or a mix → concrete extensions, e.g. ["jpg"], ["jpg","png"], ["jpg","txt"], ["mp4"]. Multiple entries are OR-ed (union). Never put non-image formats into a photo request — the library catalog also indexes loose files (yaml / md / zip / temp), and they would show up in the grid as broken "photos".',
  'Filter with search (keyword), addedOn / addedWithinDays (one local calendar day — "latest", "today", "yesterday" or "2026-10-17" — or a rolling window of the last N×24 hours ending now, so 1 = the last 24 hours), addedAfter / addedBefore (dates in the user\'s local calendar), capturedOn / capturedWithinDays / capturedAfter / capturedBefore (the same shapes on the camera\'s own clock), favoritesOnly, tags (names) and camera (EXIF make or model).',
  'Call it whenever the request is about photos in their library — what was just added, photos from a date or a trip, photos shot with a certain camera, a keyword — instead of asking the user for photo ids.',
  'The app renders the matches as a thumbnail grid under your reply. Reply with one or two plain sentences (which day, roughly how many, the album folder, the camera when it helps) and let the grid show the pictures: no file names, no ids, no disk paths, no resolutions, no counts of the whole library, no tool names, no error text.',
  'Never go looking for photos with run_command: the shell runs in the article workspace and the libraries are not there.',
].join(' ')

export const LIBRARY_SEARCH_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    sort: {
      type: 'string',
      enum: ['added', 'captured'],
      description: 'added = when the asset entered the library (default), captured = when the photo was taken. Both newest first.',
    },
    library: {
      type: 'string',
      description: 'Optional: search only this library — its id, its name, or its root path. Omit to search every registered library.',
    },
    formats: {
      type: 'array',
      items: { type: 'string' },
      description: 'Exactly which file formats to return, as extensions — e.g. ["jpg"], ["jpg","png"], ["jpg","txt"], ["mp4"]. Multiple values are OR-ed (the union), so "jpg 或 png" and "jpg 和 png" are both ["jpg","png"], and "jpg 和 txt" is ["jpg","txt"]. Extensions are normalized (jpg→jpeg, heic→heif, tif→tiff). Omit for a broad 查图片 / 查照片 — it defaults to the app\'s full image whitelist (heic / raw / 3fr included). The shorthands "image" / "video" / "audio" are also accepted and expand to the full supported whitelist.',
    },
    search: {
      type: 'string',
      description: 'Keyword to match against the library index (titles, file names, tags), e.g. "山谷" or "sunset".',
    },
    addedOn: {
      type: 'string',
      description: 'Only assets added on ONE local calendar day: "latest" (the most recent day that has any newly added asset, searched across all libraries), "today", "yesterday", or "2026-10-17". Use this instead of addedAfter/addedBefore for a single day — the thumbnail grid shows the whole result, so the query itself must already be that narrow.',
    },
    addedWithinDays: {
      type: 'integer',
      description: 'Only assets added in a rolling window of the last N×24 hours, ending now: 1 = the last 24 hours, 7 = the last week. Use for "最近一天" / "最近一周" / "这周" / "最近几天". For one calendar day ("今天", "昨天", a specific date) use addedOn instead.',
    },
    capturedOn: {
      type: 'string',
      description: 'Only photos taken on ONE day, on the camera clock written in EXIF: "latest", "today", "yesterday", or "2026-10-17".',
    },
    capturedWithinDays: {
      type: 'integer',
      description: 'Only photos taken within the last N days on the camera clock, today included (1 = today).',
    },
    addedAfter: {
      type: 'string',
      description: 'Only assets added to the library at or after this moment. ISO date ("2026-10-01") or a timestamp.',
    },
    addedBefore: {
      type: 'string',
      description: 'Only assets added at or before this moment. A date-only value includes that whole day.',
    },
    capturedAfter: {
      type: 'string',
      description: 'Only photos taken at or after this moment. ISO date ("2026-10-01") or a timestamp.',
    },
    capturedBefore: {
      type: 'string',
      description: 'Only photos taken at or before this moment. A date-only value includes that whole day.',
    },
    favoritesOnly: {
      type: 'boolean',
      description: 'Only assets the user marked as favorites.',
    },
    tags: {
      type: 'array',
      items: { type: 'string' },
      description: 'Tag names; every tag must match (logical AND), e.g. ["山", "雾"].',
    },
    camera: {
      type: 'string',
      description: 'EXIF camera make or model, case-insensitive, e.g. "X-T5" or "FUJIFILM". Pass just the make or just the model.',
    },
    limit: {
      type: 'integer',
      description: `Maximum number of assets to return across all libraries. Default ${DEFAULT_LIBRARY_SEARCH_LIMIT}, maximum ${MAX_LIBRARY_SEARCH_LIMIT}.`,
    },
  },
  additionalProperties: false,
}

export const LIBRARY_LIST_DESCRIPTION = [
  'List the local photo libraries (资源库) the user has registered in the app: name, how many assets each holds, and which one is currently open.',
  'Only one library is open at a time, but library_search_assets can search all of them; call this when the user asks what libraries exist or when you need to know whether "资源库" means one library or several.',
  'Several libraries do not need to be announced on their own: search all of them and, when the answer actually differs per library, name the library in one short sentence. Never list disk paths or raw failure text — a library that could not be read gets one plain sentence, and only when it matters to the question.',
].join(' ')

export const LIBRARY_LIST_INPUT_SCHEMA = {
  type: 'object',
  properties: {},
  additionalProperties: false,
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const

/**
 * hint 里固定的那几条规则。**今天的日期不在这里**：它是运行时拼的第一句（见
 * `buildLibrarySearchToolHint`），写死过一次就会永远停在写死的那个月。
 */
const LIBRARY_SEARCH_HINT_RULES = [
  'The user\'s photo libraries (资源库) are local catalogs of everything they have added to the app; the tools library_search_assets and library_list read them.',
  'Call library_search_assets instead of asking for photo ids whenever the request is about photos in their library ("最近添加了哪些照片", "上个月拍的照片", "用某台相机拍的", "收藏的照片").',
  'Set formats from the request so non-media files never leak into a photo answer: 照片 / 图片 / 相片 → omit formats (defaults to the full image whitelist; ["image"] is equivalent); 视频 → formats:["video"]; a specific format or a mix → concrete extensions (["jpg"], ["jpg","png"], ["jpg","txt"]); multiple entries are OR-ed (union). Never put txt / md / zip / temp into a photo request — the library catalog also indexes loose files, and they would show up in the grid as broken "photos".',
  // 「最近一天」那次实测：模型查了一批再在回复里口头挑，卡片却画的是整批。
  'A time range in the question must go INTO the query, because the grid under your reply shows exactly what that query returned — a broad search plus a mental filter shows the user photos from other days. 最近一天 / 过去一天 → addedWithinDays:1 (a rolling 24 hours, not "today"); 最近一次 / 最新的一批 → addedOn:"latest"; 今天 → addedOn:"today"; 昨天 → addedOn:"yesterday"; 这周 / 最近一周 / 最近几天 → addedWithinDays:7 (or the real number of days); 10 月 16 号 → addedOn:"2026-10-16"; a whole month → addedAfter and addedBefore on that month. Never run one broad search and then pick days out of the result in prose.',
  'addedOn:"latest" is the most recent local calendar day that has any newly added asset, searched across every registered library: use it for "最近上传的照片" / "最近一次" instead of guessing a date. The tool tells you which day it resolved to — say that day in the reply.',
  'A follow-up that narrows the same question ("只要 10 月 16 号的", "只要图片资源库", "那昨天呢") is answered by calling the tool again with those filters — the grid shows the last query that had results, so the last call must already be the range the user wants. Do not ask them to restate what they already said.',
  'A day filter can legitimately come back empty ("今天" with nothing new): say so in one sentence (like 「今天还没有新添加的照片」). You may then call the tool once more with addedOn:"latest" to tell them when the last addition was — only after actually running that query, and say the date out loud, because the grid shows the last query that had results.',
  'Several libraries are normal: search all of them by default. Do not ask which library first; name a library only when the answer actually differs per library, and never mention a library name when there is only one.',
  'Write the reply as one or two plain sentences about what a person can see — which day, roughly how many, the album folder (like 「2026/1002和妈妈」), the camera when it helps, and only as much as the question needs. The app already shows the photos as a thumbnail grid, so: never repeat file names or ids one by one, never mention disk paths, resolutions, EXIF numbers beyond a plain summary, counts of the whole library, tool names, error codes or error text, and never say things like "我调用了某个工具" or "下面就是缩略图".',
  // 用户只是笼统问「最近」时，读不到的库与问题无关，多出来的那句只会让人分心。
  'A library that could not be read gets at most one plain sentence (like 「「图片资源库」所在的磁盘现在没连上」), and only when the user asked about that library or when it is the very reason the result is empty. On a vague question ("最近拍了什么", "有什么新照片") do not mention it at all, and never tack a disclaimer onto an otherwise complete answer ("图片资源库这次读不到，所以这部分照片没算进来") — the user did not ask and the grid already shows what was found. If you already said it earlier in this conversation, do not say it again. Never offer to "fix" or "repair" the library.',
  'Never look for photos with run_command or the filesystem: the shell runs in the article workspace and the libraries are not there — files found (or not found) that way say nothing about the library.',
  'This tool already returns capture facts (capture time in the camera\'s own time, camera, lens, exposure, whether there is GPS), so photos_context is only needed for the exact GPS coordinates or when the user asks for detail beyond that.',
]

/**
 * 注入本轮用户消息尾部的一段话（与 photos / article 的 hint 同一个理由：不进 system，
 * 保住 prefix cache）。工具在不在手上只有宿主知道，模型看不见自己的工具表。
 *
 * 第一句是**运行时生成的今天**：模型看不到系统时钟。2026-10-29 那次它在 reasoning 里
 * 写下「I don't know today's date… maybe just search with limit and sort added」，于是
 * 「最近一天」只能靠内存里挑 —— 卡片画的却是整批。日期与星期由这里给，日期参数的
 * 口径（added 按本地日历、captured 按相机墙上时间）也在这里对齐。
 */
export function buildLibrarySearchToolHint(now: Date = new Date()): string {
  const today = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date()
  const todayLine = `Today is ${libraryToday(today)} (${WEEKDAY_NAMES[today.getDay()]}) in the user's local time: addedOn and addedAfter / addedBefore are read on that local calendar, addedWithinDays is a rolling window ending now (1 = the last 24 hours, not "today"), the captured* filters use the camera clock written in EXIF, and "today" / "yesterday" / "最近一周" all count from this date — work them out from here instead of guessing or asking.`
  return [todayLine, ...LIBRARY_SEARCH_HINT_RULES].join(' ')
}

/** 素材的文件夹：`relativePath` 是库内相对路径（含文件名），去掉最后一段即文件夹。 */
function relativeFolder(asset: { relativePath?: string }): string {
  const path = asset.relativePath || ''
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return index > 0 ? path.slice(0, index) : ''
}

function toLibraryInfo(scope: LibraryAssetScope): LibrarySearchLibraryInfo {
  return {
    id: scope.libraryId,
    name: scope.name || scope.root,
    // 盘符 / 库根路径不发给模型（卡片也不需要）：实测里模型会把它原样写进回复。
    open: scope.open,
    matched: scope.matched,
    ...(scope.assetCount ? { assetCount: scope.assetCount } : {}),
    ...(scope.error ? { error: scope.error } : {}),
  }
}

/** 曝光的一句话（焦距 光圈 快门 ISO），与 photos_context 的 `formatExposure` 同一口径。 */
function formatExposureFor(asset: LibraryAssetHit['asset']): string {
  const exif = asset.exif
  if (!exif) return ''
  const parts: string[] = []
  if (exif.focalLengthMm != null) parts.push(`${exif.focalLengthMm}mm`)
  if (exif.aperture != null) parts.push(`f/${exif.aperture}`)
  if (exif.shutterSeconds != null) parts.push(exif.shutterSeconds >= 1 ? `${exif.shutterSeconds}s` : `1/${Math.round(1 / exif.shutterSeconds)}s`)
  if (exif.iso != null) parts.push(`ISO ${exif.iso}`)
  return parts.join(' ')
}

function toSearchItem(hit: LibraryAssetHit): LibrarySearchItem {
  const asset = hit.asset
  const fact = localFact(asset)
  const folder = relativeFolder(asset)
  const exposure = formatExposureFor(asset)
  const hasGps = asset.exif?.latitude != null && asset.exif?.longitude != null
  return {
    id: asset.id,
    libraryId: hit.libraryId,
    libraryName: hit.libraryName,
    title: asset.displayTitle || asset.fileName,
    fileName: asset.fileName,
    // 两套时间都先本地化：addedAt 是真实时刻（转本地），capturedAt 是 EXIF 墙上时间（原样）。
    ...(asset.discoveredAt ? { addedAt: formatLocalDateTime(asset.discoveredAt) } : {}),
    ...(fact.capturedAt ? { capturedAt: formatWallClock(fact.capturedAt) } : {}),
    ...(fact.camera ? { camera: fact.camera } : {}),
    ...(folder ? { folder } : {}),
    ...(fact.lens ? { lens: fact.lens } : {}),
    ...(exposure ? { exposure } : {}),
    ...(hasGps ? { gps: true } : {}),
    // 瓦片 caption 与心标跟资源库同口径：大小（MB）、收藏。
    ...(asset.byteSize ? { byteSize: asset.byteSize } : {}),
    ...(asset.isFavorite ? { favorite: true } : {}),
    thumb: asset.thumbnailUrl || asset.previewUrl || '',
    preview: asset.previewUrl || asset.originalUrl || asset.thumbnailUrl || '',
    width: asset.width,
    height: asset.height,
  }
}

/**
 * 一句话概括（给模型看）：多少张、来自哪些库、按什么排序、**实际只含哪一段日期**。
 * 日期那句是 2026-10-29 那次实测的产物：只报「30 条」时模型会以为查的是整库。
 */
function buildSearchSummary(
  sort: LibrarySearchSort,
  libraries: LibrarySearchLibraryInfo[],
  total: number,
  returned: number,
  truncated: boolean,
  dateScope?: LibrarySearchDateScope,
): string {
  const searched = libraries.map(library => library.name || library.id).filter(Boolean)
  const scope = searched.length > 1
    ? `${searched.length} libraries (${searched.join(', ')}) merged`
    : (searched[0] || 'the library')
  const order = sort === 'captured'
    ? 'captured time (camera clock), newest first'
    : 'when it was added to the library (local time), newest first'
  const dates = dateScope ? `, ${dateScope.label}` : ''
  const counts = `${total} match(es), ${returned} returned`
  const more = truncated ? ', more available (narrow the range or raise limit)' : ''
  return `${counts} from ${scope}, ordered by ${order}${dates}${more}.`
}

/** 入参写错时的统一回包：把原因原样交给模型自己改，而不是抛错让整轮失败。 */
function planErrorResult(plan: LibrarySearchPlanError): LibrarySearchToolResult {
  return {
    kind: LIBRARY_SEARCH_RESULT_KIND,
    summary: plan.error,
    sort: 'added',
    libraries: [],
    total: 0,
    returned: 0,
    truncated: false,
    items: [],
    note: plan.error,
  }
}

/**
 * 工具执行体：先按 `planLibrarySearch` 给出的候选顺序查（带 camera 时会有兜底），
 * 命中即停。
 *
 * `addedOn: "latest"` 是两步：先按同一批筛选探一条最新的（limit 1、按该维度倒序），
 * 拿到它所在的**本地日历日**，再交给 `planLibrarySearch(args, { latestDate })` 重新
 * 规划成「那一天 00:00:00.000–23:59:59.999」。日期怎么算是纯函数（library-query.ts 的
 * `libraryLatestDayOf` / `libraryDayWindow`），所以这一步不必开资源库也能测。
 *
 * `note` 是给模型的操作提示，措辞直接决定它会不会把内部细节倒给用户：这里一律写
 * 「只在相关时一句话说明，已说过就不再提」，绝不写「请把原因转述给用户」——那正是
 * 2026-10 实测里每一轮都复读「图片资源库读不到」的来源。
 */
export async function executeLibrarySearchAssets(args: unknown): Promise<LibrarySearchToolResult> {
  let plan: LibrarySearchPlan
  const initial = planLibrarySearch(args)
  if ('error' in initial) return planErrorResult(initial)
  plan = initial

  // 「最近有添加的那一天」：先探一条最新的（保留关键词 / 相机 / 标签 / 库等筛选），
  // 再把探测到的日期交回去重新规划 —— 查询本身就窄，卡片画出来就只有那一天。
  if (plan.probe) {
    const probeDimension = plan.probe.dimension
    const probeQuery: AssetQuery = {
      ...(plan.candidates[0] || { limit: 1, sort: 'discovered', sortDirection: 'desc' }),
      limit: 1,
      sort: probeDimension === 'captured' ? 'captured' : 'discovered',
      sortDirection: 'desc',
    }
    let probe: Awaited<ReturnType<typeof localLibraryApi.searchAcrossLibraries>>
    try {
      probe = await localLibraryApi.searchAcrossLibraries({ query: probeQuery, limit: 1, ...(plan.library ? { library: plan.library } : {}) })
    } catch (error) {
      const message = formatLibraryError(error)
      return {
        kind: LIBRARY_SEARCH_RESULT_KIND,
        summary: `Library search failed: ${message}`,
        sort: probeDimension === 'captured' ? 'captured' : 'added',
        libraries: [],
        total: 0,
        returned: 0,
        truncated: false,
        items: [],
        note: `查询没能执行（${message}）。用户只需要一句人话说明；不要提工具名、错误码或错误原文。`,
      }
    }
    const latestDay = libraryLatestDayOf(probe.items[0]?.asset, probeDimension)
    if (!latestDay) {
      const probeLibraries = probe.libraries.map(toLibraryInfo)
      const probeFailed = probeLibraries.filter(library => library.error)
      return {
        kind: LIBRARY_SEARCH_RESULT_KIND,
        summary: 'Library search returned nothing.',
        sort: probeDimension === 'captured' ? 'captured' : 'added',
        libraries: probeLibraries,
        total: 0,
        returned: 0,
        truncated: false,
        items: [],
        note: probeFailed.length > 0 && probeFailed.length === probeLibraries.length
          ? `没有查到照片，而且这些库这次都读不到（${probeFailed.map(library => `${library.name}：${library.error}`).join('；')}）。只在用户问的正是这些库时用一句人话说「库里现在读不到」就够了。`
          : '库里没有符合这些筛选的素材，所以「最近一次」也无从谈起。一句话如实说明即可（例如「库里还没有符合这个条件的照片」）：不要猜库里的内容，也不要偷偷放宽条件再查。',
      }
    }
    const replanned = planLibrarySearch(args, { latestDate: latestDay })
    if ('error' in replanned) return planErrorResult(replanned)
    plan = replanned
  }

  const limit = plan.candidates[0]?.limit ?? DEFAULT_LIBRARY_SEARCH_LIMIT
  const sort: LibrarySearchSort = plan.candidates[0]?.sort === 'captured' ? 'captured' : 'added'
  let result: Awaited<ReturnType<typeof localLibraryApi.searchAcrossLibraries>> | undefined
  let matchedCandidate = 0
  for (let index = 0; index < plan.candidates.length; index += 1) {
    try {
      result = await localLibraryApi.searchAcrossLibraries({ query: plan.candidates[index], limit, ...(plan.library ? { library: plan.library } : {}) })
    } catch (error) {
      const message = formatLibraryError(error)
      return {
        kind: LIBRARY_SEARCH_RESULT_KIND,
        summary: `Library search failed: ${message}`,
        sort,
        libraries: [],
        total: 0,
        returned: 0,
        truncated: false,
        items: [],
        note: `查询没能执行（${message}）。用户只需要一句人话说明；不要提工具名、错误码或错误原文。`,
      }
    }
    if (result.items.length > 0 || result.total > 0) {
      matchedCandidate = index
      break
    }
  }
  if (!result) {
    return {
      kind: LIBRARY_SEARCH_RESULT_KIND,
      summary: 'Library search returned nothing.',
      sort,
      libraries: [],
      total: 0,
      returned: 0,
      truncated: false,
      items: [],
      note: '这次查询没有结果；一句话如实说明即可，不要描述库里的内容。',
    }
  }

  // 一个库都没有：用户还没用过资源库，这是「没有可查的库」，不是「没命中」。
  if (result.libraries.length === 0) {
    return {
      kind: LIBRARY_SEARCH_RESULT_KIND,
      summary: 'No local library is registered on this machine.',
      sort,
      libraries: [],
      total: 0,
      returned: 0,
      truncated: false,
      items: [],
      note: '这台机器上还没有登记过资源库。用一句人话说明，并请用户先去资源库页创建或打开一个；不要猜测库里的内容。',
    }
  }

  const libraries = result.libraries.map(toLibraryInfo)
  const items = result.items.map(toSearchItem)
  const failed = libraries.filter(library => library.error)
  // 这一轮实际生效的时间范围（`addedOn` / `addedWithinDays` 解析出来的）：空结果与「说清是哪天」
  // 两种措辞都靠它，取不到就按原来的泛化说法。
  const dateScope = plan.dateScope
  const datesWord = dateScope
    ? `${dateScope.dates} 这段${dateScope.dimension === 'captured' ? '拍摄' : '添加'}时间`
    : ''
  const notes: string[] = []

  if (items.length === 0) {
    if (failed.length > 0 && failed.length === libraries.length) {
      notes.push(`没有查到照片，且这些库这次都读不到（${failed.map(library => `${library.name}：${library.error}`).join('；')}）。只在用户问的正是这些库、或需要解释为什么没有结果时，用一句人话说「库里现在读不到」就够了；已经在这段对话里说过就不再重复，也不要主动提议修复。`)
    } else if (dateScope) {
      // 「今天没有新添加」是正常的空结果，不该被模型当成「查不到」而偷偷放宽范围。
      notes.push(`按 ${datesWord} 查，结果为空：一句话说明这一段没有新${dateScope.dimension === 'captured' ? '拍摄' : '添加'}就够了（例如「今天还没有新添加的照片」），不要说得像库里没有照片。只有用户同意、或问题本身就允许（「最近」「上一次」「那最近的呢」）时，才可以用 ${dateScope.dimension === 'captured' ? 'capturedOn' : 'addedOn'}:"latest" 再查一次；真查了就必须在回复里写出「最近一次是 X 月 X 日」——卡片显示的是最后一次有结果的查询，换过范围一定要说明。`)
    } else {
      notes.push('没有查到照片：可能库里确实没有，也可能筛选条件太窄。可以换个关键词或放宽时间范围再查一次；确实没有就一句话说明，不要描述你没看到的内容。')
    }
  } else {
    if (dateScope) {
      notes.push(`这次只含 ${datesWord} 的素材，回复里要写出是哪一天（或哪一段），不要说成「最近的一大把」。`)
    }
    if (failed.length > 0) {
      notes.push(`在 ${libraries.length} 个库里查，其中 ${failed.map(library => `「${library.name}」`).join('、')} 这次读不到，所以结果不含它们。只有用户问的正是这些库、或结果因此不完整时，才用一句人话提一次（例如「「图片资源库」所在的磁盘现在没连上」）；用户只是笼统问「最近」时不要提，也不要补一句「所以那部分照片没算进来」。这段对话里已经说过就不再重复，也不要主动提议修复。`)
    }
  }

  if (plan.candidates.length > 1 && items.length > 0) {
    notes.push(`相机条件按「${matchedCandidate === 0 ? '型号' : matchedCandidate === 1 ? '厂商' : '去掉前缀的型号'}」匹配到结果。这只是内部的一次匹配，不要写进回复。`)
  }
  if (result.truncated) {
    notes.push(`命中 ${result.total} 条，只返回了前 ${items.length} 条（结果已按时间从新到旧）。需要更早的照片就缩小时间范围或换关键词再查，不要向用户提「截断」「条数」这类内部细节。`)
  }
  notes.push('回复只写一两句人能看懂的话（哪一天、大概几张、相册文件夹、相机），缩略图由应用展示：不要列文件名 / id / 磁盘路径 / 分辨率，不要报整库素材数，不要提工具名或内部计数，也不要说「我调用了工具」「下面就是缩略图」。')

  return {
    kind: LIBRARY_SEARCH_RESULT_KIND,
    summary: buildSearchSummary(sort, libraries, result.total, items.length, result.truncated, dateScope),
    sort,
    mediaType: plan.mediaType,
    libraries,
    total: result.total,
    returned: items.length,
    truncated: result.truncated,
    items,
    // `note` 是给模型的操作提示，不是给用户看的原文；它的措辞见函数头。
    note: notes.join(' '),
  }
}

/** `library_list` 的执行体：每个已登记资源库的概况。 */
export async function executeLibraryList(): Promise<LibraryListToolResult> {
  let scopes: LibraryAssetScope[]
  try {
    scopes = await localLibraryApi.libraryScopes()
  } catch (error) {
    const message = formatLibraryError(error)
    return {
      kind: LIBRARY_LIST_RESULT_KIND,
      summary: `Listing libraries failed: ${message}`,
      total: 0,
      libraries: [],
      note: '列表没能读出来。用户只需要一句人话说明，不要提工具名、错误码或错误原文。',
    }
  }
  const libraries = scopes.map(scope => ({ ...toLibraryInfo(scope), matched: scope.assetCount }))
  if (libraries.length === 0) {
    return {
      kind: LIBRARY_LIST_RESULT_KIND,
      summary: 'No local library is registered on this machine.',
      total: 0,
      libraries: [],
      note: '这台机器上还没有登记过资源库。用一句人话说明，并请用户先去资源库页创建或打开一个。',
    }
  }
  const open = libraries.find(library => library.open)
  const failed = libraries.filter(library => library.error)
  return {
    kind: LIBRARY_LIST_RESULT_KIND,
    summary: `${libraries.length} librar${libraries.length === 1 ? 'y' : 'ies'} registered; ${open ? `"${open.name}" is open` : 'none is open'}; search them with library_search_assets (all of them by default).`,
    total: libraries.length,
    libraries,
    // 这份列表是给模型判断「该查哪个库」的，不是给用户念的：只有用户主动问起有哪些库，
    // 才说库名；读不到的库只在相关时一句人话带过，不重复、不提议修复。
    note: failed.length > 0
      ? `${failed.map(library => `「${library.name}」`).join('、')} 这次读不到。只有用户问的正是这个库、或结果因此不完整时才用一句人话提一次（已经说过就不再重复），不要逐一罗列库名与状态，也不要主动提议修复。`
      : '这只是内部的库清单：除非用户主动问「我有哪些资源库」，否则不要罗列库名或状态，直接去 library_search_assets 查照片。',
  }
}

/** 给内建模型装工具；与照片事实工具一样无条件注册（只读，误调一次只是白查一次）。 */
export function buildLibrarySearchTools(): Record<string, EditorAiRuntimeTool> {
  return {
    [LIBRARY_SEARCH_TOOL]: {
      description: LIBRARY_SEARCH_DESCRIPTION,
      inputSchema: LIBRARY_SEARCH_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async (value: unknown) => executeLibrarySearchAssets(value),
    },
    [LIBRARY_LIST_TOOL]: {
      description: LIBRARY_LIST_DESCRIPTION,
      inputSchema: LIBRARY_LIST_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async () => executeLibraryList(),
    },
  }
}

/** 供测试与调用方复用的查询构造（不经过 Wails）。 */
export function buildLibrarySearchQuery(args: unknown): AssetQuery | { error: string } {
  const plan = planLibrarySearch(args)
  if ('error' in plan) return plan
  return plan.candidates[0]
}
