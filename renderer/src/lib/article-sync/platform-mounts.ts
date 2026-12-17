/**
 * 「挂载」：把一篇本地文章指派到某个平台的某个账号下。
 *
 * 为什么要在 `remoteRefs` 之外单独存一份：
 * `remoteRefs` 记的是**发布之后**的远端基线（用来做三方比对与冲突判定），
 * 它回答不了「我打算把这篇发到哪个账号」——发布意图发生在发布之前，
 * 而且同一平台的多个账号各自需要一条。所以挂载是独立的一层：
 *
 *   挂载（意图，本文件） → 发布助手（执行） → remoteRefs（结果基线）
 *
 * 落点：草稿 JSON 顶层 `platformMounts`，与 `remoteRefs` 一样经 Go 侧
 * `articles.Meta.Extra` 原样往返，不需要改 Go 结构、不碰官网接口。
 */

/** 目前只接入这两个平台：公众号（接口建草稿）与小红书（填进图文编辑页）。 */
export type MountPlatform = 'wechat_mp' | 'xiaohongshu'

export const MOUNT_PLATFORMS: readonly MountPlatform[] = ['wechat_mp', 'xiaohongshu']

export const MOUNT_PLATFORM_LABEL: Record<MountPlatform, string> = {
  wechat_mp: '微信公众号',
  xiaohongshu: '小红书',
}

/**
 * 挂载状态：
 * - `mounted`          已挂载、还没发布
 * - `draft`            草稿已在平台侧就位（公众号拿到 appMsgId / 小红书图文编辑页已填好内容）
 * - `awaiting_confirm` 公众号草稿待扫码确认发表
 * - `published`        已发布（用户在平台上真发出去之后手动确认的也算）
 * - `manual`           已复制正文到剪贴板，等人工粘贴（小红书「填入草稿」不可用时的退路）
 * - `failed`           最近一次发布失败，`message` 里是原因
 */
export type MountStatus =
  | 'mounted'
  | 'draft'
  | 'awaiting_confirm'
  | 'published'
  | 'manual'
  | 'failed'

/**
 * `published` 有两个来源：平台流程的成功回执与用户在发布助手里
 * 自己确认「我已经在平台上发出去了」（公众号扫码群发、小红书在创作页点发布之后）。
 * 承认后者是刻意的：这两个平台的关键一步本来就在浏览器里，卡片不提供这条出口
 * 就会永远停在「待确认」，列表也就失去意义。
 */
export interface PlatformMount {
  platform: MountPlatform
  accountHandle: string
  /** 冗余存一份账号名：账号被删后仍能显示「这篇原本挂到哪」。 */
  accountName?: string
  status: MountStatus
  /** 远端标识：公众号 appMsgId / 小红书笔记 ID。 */
  remoteId?: string
  wechatDraftHash?: string
  /** 失败原因或下一步提示（例如「请到草稿箱扫码确认发表」）。 */
  message?: string
  /** 用户确认已发表的时间（`published` 时用）。 */
  publishedAt?: number
  /** 新记录区分人工确认和平台回执；旧记录缺省，允许纠正本地状态。 */
  publishedSource?: 'manual' | 'platform'
  /** 人工确认前的状态与提示，随草稿持久化；只保留最后一次可撤销的确认。 */
  manualPublishPrevious?: {
    status: Exclude<MountStatus, 'published'>
    message?: string
  }
  /** 公众号封面图的地址（发布时随草稿一起带上）。 */
  coverUrl?: string
  wechatFields?: {
    title?: string
    author?: string
    digest?: string
    bodyText?: string
    imageUrls?: Record<string, string>
    /** 发表时是否打开微信的「群发通知」开关；缺省为关闭，只发表不推送关注者。 */
    groupSend?: boolean
  }
  /** 小红书发布资料：与文章内容分开存，预览、重发和填入草稿取同一份。 */
  xhsFields?: XhsFields
  mountedAt: number
  updatedAt: number
}

/**
 * 小红书发布资料。
 *
 * 标题 / 正文是可选覆盖：不填时用文章自己的内容；填了之后预览与填入都用这一份，
 * 避免「改了资料但发出去还是旧标题」。话题是平台话题实体（不是正文里的 # 文本），
 * 地点 / 合集 / 活动是创作页设置项。
 */
export interface XhsFields {
  title?: string
  body?: string
  topics?: XhsTopicRef[]
  location?: XhsLocationRef
  collection?: XhsCollectionRef
  activity?: XhsActivityRef
}

export interface XhsTopicRef {
  id?: string
  name: string
  link?: string
}

export interface XhsLocationRef {
  poiId?: string
  poiType?: number
  name: string
  subname?: string
}

export interface XhsCollectionRef {
  /** 为空表示按名称在创作页里找，找不到就新建。 */
  id?: string
  name: string
  desc?: string
}

export interface XhsActivityRef {
  activityId?: number
  activityName: string
}

/** 平台已确认的发表结果不作为人工误点撤销；旧记录允许回退到待确认。 */
export function canUndoManualPublished(mount: PlatformMount): boolean {
  return mount.status === 'published' && mount.publishedSource !== 'platform'
}

/**
 * 一次「已经发出去」的发布记录。
 *
 * 它和挂载是两层：挂载回答「这篇现在要发到哪」，记录回答「这篇以前发出去过几次」。
 * 重新发布要新建草稿、覆盖当前挂载，但历史记录不能跟着丢，否则用户无法核对
 * 「上次到底是什么时候发的、发的哪一版、链接在哪」。
 *
 * 落点：草稿 JSON 顶层 `publishRecords`，与 `platformMounts` 一样经 Go 侧
 * `articles.Meta.Extra` 原样往返。
 */
export interface PublishRecord {
  /** 稳定 id：同一平台 + 账号 + 发布时间 + 来源只应有一条。 */
  id: string
  platform: MountPlatform
  accountHandle: string
  accountName?: string
  title: string
  coverUrl?: string
  publishedAt: number
  source: 'platform' | 'manual'
  /** 这次发布用的公众号草稿 id / 小红书远端标识。 */
  draftId?: string
  /** 能从已发布列表匹配到时的公众号发表 id 与文章链接。 */
  publishedAppMsgId?: number
  link?: string
}

export function publishRecordId(record: Pick<PublishRecord, 'platform' | 'accountHandle' | 'publishedAt' | 'source'>): string {
  return `${record.platform}#${record.accountHandle.trim()}#${record.publishedAt}#${record.source}`
}

/** 同一平台同账号、同一份草稿的「平台回执」记录：只有它能证明这篇已经发出去过。 */
export function platformPublishedRecord(
  records: readonly PublishRecord[],
  platform: MountPlatform,
  accountHandle: string,
  draftId?: string,
): PublishRecord | undefined {
  if (!draftId) return undefined
  const handle = accountHandle.trim()
  return records.find((record) =>
    record.source === 'platform' &&
    record.platform === platform &&
    record.accountHandle === handle &&
    record.draftId === draftId,
  )
}

/** 只改变人工工作流状态，保留远端 ID、封面和账号资料。重复点击不得覆盖回退点。 */
export function markMountManuallyPublished(mount: PlatformMount, now: number): PlatformMount {
  if (mount.status === 'published') return mount
  return {
    ...mount,
    manualPublishPrevious: { status: mount.status, message: mount.message },
    status: 'published',
    publishedSource: 'manual',
    publishedAt: now,
    updatedAt: now,
    message: undefined,
  }
}

export function undoMountManuallyPublished(mount: PlatformMount, now: number): PlatformMount {
  if (!canUndoManualPublished(mount)) return mount
  const previous = mount.manualPublishPrevious
  // 兼容旧数据和不合法快照。未知原状态退到待确认，避免直接进入批量重发队列。
  const validPrevious = previous && ['mounted', 'draft', 'awaiting_confirm', 'manual', 'failed'].includes(previous.status)
  return {
    ...mount,
    status: validPrevious ? previous.status : 'awaiting_confirm',
    message: validPrevious ? previous.message : undefined,
    publishedAt: undefined,
    publishedSource: undefined,
    manualPublishPrevious: undefined,
    updatedAt: now,
  }
}

/** 挂载的唯一键：一个账号对一个平台只挂一次。 */
export function mountKey(mount: Pick<PlatformMount, 'platform' | 'accountHandle'>): string {
  return `${mount.platform}#${mount.accountHandle.trim()}`
}

function isMount(value: unknown): value is PlatformMount {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<PlatformMount>
  return (
    (candidate.platform === 'wechat_mp' || candidate.platform === 'xiaohongshu') &&
    typeof candidate.accountHandle === 'string' &&
    candidate.accountHandle.trim() !== ''
  )
}

export function platformMountsOf(draft: unknown): PlatformMount[] {
  if (!draft || typeof draft !== 'object') return []
  const raw = (draft as { platformMounts?: unknown }).platformMounts
  if (!Array.isArray(raw)) return []
  if (!raw.every(isMount)) {
    throw new Error('文章挂载缺少平台账号信息，请先确认原挂载的账号归属')
  }
  return raw.map((mount) => ({
    ...mount,
    accountHandle: mount.accountHandle.trim(),
    status: mount.status ?? 'mounted',
    mountedAt: mount.mountedAt ?? mount.updatedAt ?? 0,
    updatedAt: mount.updatedAt ?? mount.mountedAt ?? 0,
  }))
}

/** 写回挂载清单（保持调用方传进来的顺序，便于 UI 稳定渲染）。 */
export function withPlatformMounts(
  record: Record<string, unknown>,
  mounts: readonly PlatformMount[],
): Record<string, unknown> {
  return { ...record, platformMounts: mounts }
}

/** 新增或更新一条挂载（同平台同账号只留一条）。 */
export function upsertMount(
  mounts: readonly PlatformMount[],
  next: PlatformMount,
): PlatformMount[] {
  if (!next.accountHandle.trim()) throw new Error('未获取到平台账号，请完成登录后再挂载')
  const key = mountKey(next)
  const index = mounts.findIndex((mount) => mountKey(mount) === key)
  if (index < 0) return [...mounts, next]
  const copy = mounts.slice()
  copy[index] = { ...mounts[index], ...next }
  return copy
}

/** 取消挂载。 */
export function withoutMount(
  mounts: readonly PlatformMount[],
  platform: MountPlatform,
  accountHandle: string,
): PlatformMount[] {
  const key = mountKey({ platform, accountHandle })
  return mounts.filter((mount) => mountKey(mount) !== key)
}

/** 某个账号是否已挂载这篇文章。 */
export function hasMount(
  mounts: readonly PlatformMount[],
  platform: MountPlatform,
  accountHandle: string,
): boolean {
  const key = mountKey({ platform, accountHandle })
  return mounts.some((mount) => mountKey(mount) === key)
}

/** 读到最新挂载清单 → 改 → 落盘。发布助手的所有状态变更都走它。 */
export async function updateDraftMounts(
  key: string,
  load: (key: string) => Promise<Record<string, unknown> | undefined>,
  save: (key: string, record: Record<string, unknown>) => Promise<void>,
  mutate: (mounts: PlatformMount[]) => PlatformMount[],
): Promise<PlatformMount[]> {
  const record = (await load(key)) ?? { id: key }
  const next = mutate(platformMountsOf(record))
  await save(key, withPlatformMounts(record, next))
  return next
}

function isPublishRecord(value: unknown): value is PublishRecord {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<PublishRecord>
  return (
    (candidate.platform === 'wechat_mp' || candidate.platform === 'xiaohongshu') &&
    typeof candidate.accountHandle === 'string' &&
    candidate.accountHandle.trim() !== '' &&
    typeof candidate.publishedAt === 'number' &&
    (candidate.source === 'platform' || candidate.source === 'manual')
  )
}

export function publishRecordsOf(draft: unknown): PublishRecord[] {
  if (!draft || typeof draft !== 'object') return []
  const raw = (draft as { publishRecords?: unknown }).publishRecords
  if (!Array.isArray(raw)) return []
  return raw.filter(isPublishRecord).map((record) => ({
    ...record,
    id: record.id || publishRecordId(record),
    accountHandle: record.accountHandle.trim(),
    title: typeof record.title === 'string' ? record.title : '',
  }))
}

export function withPublishRecords(
  record: Record<string, unknown>,
  records: readonly PublishRecord[],
): Record<string, unknown> {
  return { ...record, publishRecords: records }
}

/** 追加一条发布记录；同 id 已存在时覆盖，不重复堆叠。 */
export function appendPublishRecord(
  records: readonly PublishRecord[],
  next: PublishRecord,
): PublishRecord[] {
  const withId = { ...next, id: next.id || publishRecordId(next) }
  const exists = records.some((record) => record.id === withId.id)
  return exists
    ? records.map((record) => record.id === withId.id ? withId : record)
    : [...records, withId]
}

export function removePublishRecord(
  records: readonly PublishRecord[],
  id: string,
): PublishRecord[] {
  return records.filter((record) => record.id !== id)
}

/**
 * 同时改挂载与发布记录：发表成功 / 撤销已发布 / 重新发布前重置都走它，
 * 避免两次写入之间出现「挂载已变、历史没跟上」的中间态。
 */
export async function updateDraftPublishState(
  key: string,
  load: (key: string) => Promise<Record<string, unknown> | undefined>,
  save: (key: string, record: Record<string, unknown>) => Promise<void>,
  mutate: (state: { mounts: PlatformMount[]; records: PublishRecord[] }) => {
    mounts: PlatformMount[]
    records: PublishRecord[]
  },
): Promise<{ mounts: PlatformMount[]; records: PublishRecord[] }> {
  const record = (await load(key)) ?? { id: key }
  const next = mutate({
    mounts: platformMountsOf(record),
    records: publishRecordsOf(record),
  })
  await save(key, withPublishRecords(withPlatformMounts(record, next.mounts), next.records))
  return next
}

/** 状态文案（发布助手列表与工具条共用）。 */
export const MOUNT_STATUS_TEXT: Record<MountStatus, string> = {
  mounted: '待发布',
  draft: '草稿已建',
  awaiting_confirm: '待扫码确认',
  published: '已发布',
  manual: '待手动发布',
  failed: '失败',
}
