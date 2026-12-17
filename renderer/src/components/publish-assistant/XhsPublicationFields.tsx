'use client'

import { useEffect, useRef, useState } from 'react'
import {
  CalendarDays,
  FilePenLine,
  FolderPlus,
  Loader2,
  MapPin,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import {
  ListXhsActivities,
  ListXhsCollections,
  ListXhsTopics,
  SearchXhsPoi,
} from '@/lib/xhs-draft'
import type {
  xhsActivityOption,
  xhsCollectionOption,
  xhsPoiOption,
  xhsTopicOption,
} from '@/lib/xhs-draft'
import type {
  XhsActivityRef,
  XhsCollectionRef,
  XhsFields,
  XhsLocationRef,
  XhsTopicRef,
} from '@/lib/article-sync/platform-mounts'

/** 与创作页的默认上限一致；部分账号会被平台压到 3 个，这里只做提示不拦。 */
const XHS_TOPIC_LIMIT = 10
const XHS_TITLE_LIMIT = 20
const XHS_BODY_LIMIT = 1000

type Props = {
  accountId: string
  accountName: string
  articleTitle: string
  articleBody: string
  fields?: XhsFields
  onClose: () => void
  onSave: (fields: XhsFields) => Promise<void>
}

function SectionTitle({ icon, children, hint }: { icon: React.ReactNode; children: React.ReactNode; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <div className="flex items-center gap-1.5 text-ui-sm font-medium">
        {icon}
        {children}
      </div>
      {hint ? <span className="text-label-sm text-muted-foreground">{hint}</span> : null}
    </div>
  )
}

function topicRefOf(topic: { id?: string; name: string; link?: string }): XhsTopicRef {
  return { id: topic.id || undefined, name: topic.name, link: topic.link || undefined }
}

function sameTopic(a: XhsTopicRef, name: string): boolean {
  return a.name === name
}

/**
 * 小红书发布资料：话题 / 地点 / 合集 / 活动，以及标题与正文的可选覆盖。
 *
 * 这里只做「选什么」，真正的写入发生在 Go 侧 `PublishXhsDraft`：它会把这些项
 * 通过创作页自己的话题联想、地点搜索、合集设置和活动卡片逐项应用。因此保存后
 * 还要点「填入草稿 / 发布」，别把这里的保存理解成已经发到小红书。
 */
export function XhsPublicationFields({
  accountId,
  accountName,
  articleTitle,
  articleBody,
  fields,
  onClose,
  onSave,
}: Props) {
  const [title, setTitle] = useState(fields?.title ?? articleTitle)
  const [body, setBody] = useState(fields?.body ?? articleBody)
  const [topics, setTopics] = useState<XhsTopicRef[]>(fields?.topics ?? [])
  const [location, setLocation] = useState<XhsLocationRef | undefined>(fields?.location)
  const [collection, setCollection] = useState<XhsCollectionRef | undefined>(fields?.collection)
  const [activity, setActivity] = useState<XhsActivityRef | undefined>(fields?.activity)

  const [recommended, setRecommended] = useState<xhsTopicOption[]>([])
  const [topicQuery, setTopicQuery] = useState('')
  const [topicResults, setTopicResults] = useState<xhsTopicOption[]>([])
  const [topicsLoading, setTopicsLoading] = useState(true)
  const [topicSearching, setTopicSearching] = useState(false)

  const [locationQuery, setLocationQuery] = useState('')
  const [locationResults, setLocationResults] = useState<xhsPoiOption[]>([])
  const [locationLoading, setLocationLoading] = useState(false)

  const [collections, setCollections] = useState<xhsCollectionOption[]>([])
  const [collectionsLoading, setCollectionsLoading] = useState(true)
  const [showNewCollection, setShowNewCollection] = useState(false)
  const [newCollectionName, setNewCollectionName] = useState('')
  const [newCollectionDesc, setNewCollectionDesc] = useState('')

  const [activities, setActivities] = useState<xhsActivityOption[]>([])
  const [activitiesLoading, setActivitiesLoading] = useState(true)

  const [loadErrors, setLoadErrors] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    setTopicsLoading(true)
    setCollectionsLoading(true)
    setActivitiesLoading(true)
    const errors: string[] = []
    // 串行加载：第一次调用会确保该账号的创作页已打开，后面两次直接复用，
    // 避免并发各开一个窗口。
    void (async () => {
      try {
        const list = await ListXhsTopics(accountId, '', articleTitle, articleBody)
        if (!cancelled) setRecommended(list ?? [])
      } catch (cause) {
        errors.push('话题推荐：' + errorMessage(cause))
      } finally {
        if (!cancelled) setTopicsLoading(false)
      }
      try {
        const list = await ListXhsCollections(accountId)
        if (!cancelled) setCollections(list ?? [])
      } catch (cause) {
        errors.push('合集列表：' + errorMessage(cause))
      } finally {
        if (!cancelled) setCollectionsLoading(false)
      }
      try {
        const list = await ListXhsActivities(accountId)
        if (!cancelled) setActivities(list ?? [])
      } catch (cause) {
        errors.push('活动列表：' + errorMessage(cause))
      } finally {
        if (!cancelled) setActivitiesLoading(false)
      }
      if (!cancelled) setLoadErrors(errors)
    })()
    return () => { cancelled = true }
  }, [accountId, articleTitle, articleBody])

  useEffect(() => {
    const keyword = topicQuery.trim()
    if (!keyword) {
      setTopicResults([])
      setTopicSearching(false)
      return
    }
    let cancelled = false
    setTopicSearching(true)
    const timer = setTimeout(() => {
      ListXhsTopics(accountId, keyword, articleTitle, articleBody)
        .then((list) => { if (!cancelled) setTopicResults(list ?? []) })
        .catch((cause) => { if (!cancelled) setTopicResults([]); toast.error(errorMessage(cause)) })
        .finally(() => { if (!cancelled) setTopicSearching(false) })
    }, 320)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [accountId, articleBody, articleTitle, topicQuery])

  const selectedTopicNames = new Set(topics.map((topic) => topic.name))
  const topicLimitReached = topics.length >= XHS_TOPIC_LIMIT

  function addTopic(topic: { id?: string; name: string; link?: string }) {
    const name = topic.name.trim()
    if (!name || selectedTopicNames.has(name)) return
    if (topicLimitReached) {
      toast.info(`最多添加 ${XHS_TOPIC_LIMIT} 个话题；部分账号限制 3 个，以创作页为准`)
      return
    }
    setTopics((previous) => [...previous, topicRefOf(topic)])
  }

  function removeTopic(name: string) {
    setTopics((previous) => previous.filter((topic) => !sameTopic(topic, name)))
  }

  async function searchLocation() {
    const keyword = locationQuery.trim()
    if (!keyword) return
    setLocationLoading(true)
    try {
      const list = await SearchXhsPoi(accountId, keyword)
      setLocationResults(list ?? [])
      if (!list || list.length === 0) toast.info('没有找到相关地点')
    } catch (cause) {
      setLocationResults([])
      toast.error(errorMessage(cause))
    } finally {
      setLocationLoading(false)
    }
  }

  function selectLocation(poi: xhsPoiOption) {
    setLocation({
      poiId: poi.poiId || undefined,
      poiType: poi.poiType || undefined,
      name: poi.name,
      subname: poi.subname || poi.fullAddress || poi.address || undefined,
    })
    setLocationResults([])
    setLocationQuery('')
  }

  function selectCollection(item: xhsCollectionOption) {
    setCollection({ id: item.id || undefined, name: item.name, desc: item.desc || undefined })
    setShowNewCollection(false)
  }

  function saveNewCollection() {
    const name = newCollectionName.trim()
    if (!name) {
      toast.error('请输入合集名称')
      return
    }
    setCollection({ name, desc: newCollectionDesc.trim() || undefined })
    setShowNewCollection(false)
    setNewCollectionName('')
    setNewCollectionDesc('')
  }

  async function submit() {
    if (savingRef.current) return
    const nextTitle = title.trim()
    const nextBody = body.trim()
    if (!nextBody) {
      toast.error('正文为空，没有可填入的内容')
      return
    }
    const next: XhsFields = {
      title: nextTitle && nextTitle !== articleTitle.trim() ? nextTitle : undefined,
      body: nextBody !== articleBody.trim() ? nextBody : undefined,
      topics: topics.length ? topics : undefined,
      location,
      collection,
      activity,
    }
    savingRef.current = true
    setSaving(true)
    try {
      await onSave(next)
    } catch (cause) {
      toast.error(errorMessage(cause))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !savingRef.current) onClose() }}>
      <DialogContent className="flex max-h-[88vh] flex-col gap-0 p-0 sm:max-w-2xl">
        <DialogHeader icon={FilePenLine} className="border-b px-5 py-4">
          <DialogTitle>小红书发布资料</DialogTitle>
          <DialogDescription>{accountName} · {articleTitle || '未命名文章'}</DialogDescription>
        </DialogHeader>
        <ScrollArea className="min-h-0 flex-auto" contentClassName="p-5">
          <div className="grid gap-6">
            {loadErrors.length > 0 ? (
              <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-label leading-relaxed text-amber-900 dark:text-amber-200">
                {loadErrors.map((message) => <p key={message}>{message}</p>)}
                <p className="mt-1 opacity-80">账号窗口没有打开或登录态失效时，先在「社媒平台」里打开该账号再回来。</p>
              </div>
            ) : null}

            <section className="grid gap-3">
              <SectionTitle icon={<FilePenLine className="size-3.5" aria-hidden />} hint="留空使用文章原标题／正文">
                标题与正文
              </SectionTitle>
              <div className="grid gap-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <Label htmlFor="xhs-publish-title">标题</Label>
                  <span className="text-label-sm text-muted-foreground">{[...title].length} / {XHS_TITLE_LIMIT}</span>
                </div>
                <Input
                  id="xhs-publish-title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="填写标题会有更多赞哦"
                />
              </div>
              <div className="grid gap-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <Label htmlFor="xhs-publish-body">正文</Label>
                  <span className="text-label-sm text-muted-foreground">{body.replace(/\s/g, '').length} / {XHS_BODY_LIMIT}</span>
                </div>
                <Textarea
                  id="xhs-publish-body"
                  rows={6}
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  placeholder="正文"
                />
              </div>
            </section>

            <section className="grid gap-3">
              <SectionTitle icon={<Sparkles className="size-3.5" aria-hidden />} hint={`${topics.length} / ${XHS_TOPIC_LIMIT}`}>
                话题
              </SectionTitle>
              <p className="text-label-sm leading-relaxed text-muted-foreground">
                选中的话题会由创作页写成真正的话题实体，而不是正文里的一段 # 文本。
              </p>
              {topics.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {topics.map((topic) => (
                    <span key={topic.name} className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-label">
                      #{topic.name}
                      <button type="button" aria-label={`移除话题 ${topic.name}`} onClick={() => removeTopic(topic.name)} className="rounded-full p-0.5 hover:bg-background">
                        <X className="size-3" aria-hidden />
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <Input
                  value={topicQuery}
                  onChange={(event) => setTopicQuery(event.target.value)}
                  placeholder="搜索话题"
                  className="pl-8"
                  aria-label="搜索话题"
                />
              </div>
              {topicQuery.trim() ? (
                <TopicList
                  loading={topicSearching}
                  topics={topicResults}
                  selected={selectedTopicNames}
                  onAdd={addTopic}
                  empty="没有找到相关话题"
                />
              ) : (
                <TopicList
                  loading={topicsLoading}
                  topics={recommended}
                  selected={selectedTopicNames}
                  onAdd={addTopic}
                  empty="没有推荐话题"
                />
              )}
            </section>

            <section className="grid gap-3">
              <SectionTitle icon={<MapPin className="size-3.5" aria-hidden />} hint="选填 · 每篇一个地点">
                地点
              </SectionTitle>
              {location ? (
                <div className="flex items-start justify-between gap-2 rounded-md border px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-ui-sm font-medium">{location.name}</p>
                    {location.subname ? <p className="mt-0.5 truncate text-label-sm text-muted-foreground">{location.subname}</p> : null}
                  </div>
                  <Button type="button" size="icon-xs" variant="ghost" aria-label="移除地点" onClick={() => setLocation(undefined)}>
                    <X aria-hidden />
                  </Button>
                </div>
              ) : null}
              <div className="flex gap-2">
                <Input
                  value={locationQuery}
                  onChange={(event) => setLocationQuery(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void searchLocation() } }}
                  placeholder="搜索地点"
                />
                <Button type="button" variant="outline" disabled={locationLoading || !locationQuery.trim()} onClick={() => void searchLocation()}>
                  {locationLoading ? <Loader2 className="animate-spin" aria-hidden /> : <Search aria-hidden />}
                  搜索
                </Button>
              </div>
              {locationResults.length > 0 ? (
                <div className="max-h-56 overflow-y-auto rounded-md border">
                  {locationResults.map((poi) => (
                    <button
                      key={poi.poiId || poi.name + poi.fullAddress}
                      type="button"
                      onClick={() => selectLocation(poi)}
                      className="flex w-full flex-col items-start gap-0.5 border-b border-border/60 px-3 py-2 text-left last:border-b-0 hover:bg-muted/60"
                    >
                      <span className="text-ui-sm">{poi.name}</span>
                      <span className="text-label-sm text-muted-foreground">{poi.subname || poi.fullAddress || poi.address}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </section>

            <section className="grid gap-3">
              <SectionTitle icon={<FolderPlus className="size-3.5" aria-hidden />} hint="选填 · 每篇一个合集">
                合集
              </SectionTitle>
              {collection ? (
                <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-ui-sm font-medium">{collection.name}</p>
                    <p className="mt-0.5 text-label-sm text-muted-foreground">{collection.id ? '加入已有合集' : '填入时创建并加入'}</p>
                  </div>
                  <Button type="button" size="icon-xs" variant="ghost" aria-label="移除合集" onClick={() => setCollection(undefined)}>
                    <X aria-hidden />
                  </Button>
                </div>
              ) : null}
              {collectionsLoading ? (
                <p className="flex items-center gap-2 text-label-sm text-muted-foreground"><Loader2 className="size-3.5 animate-spin" aria-hidden />加载合集…</p>
              ) : collections.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {collections.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => selectCollection(item)}
                      className={cn(
                        'rounded-full border px-2.5 py-1 text-label transition-colors',
                        collection?.id === item.id ? 'border-primary/60 bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:bg-muted/60',
                      )}
                    >
                      {item.name}
                      {item.noteNum ? <span className="ml-1 opacity-60">{item.noteNum}</span> : null}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-label-sm text-muted-foreground">这个账号还没有合集。</p>
              )}
              {showNewCollection ? (
                <div className="grid gap-2 rounded-md border p-3">
                  <Input value={newCollectionName} onChange={(event) => setNewCollectionName(event.target.value)} placeholder="好的合集名称能吸引更多用户" maxLength={20} />
                  <Textarea value={newCollectionDesc} onChange={(event) => setNewCollectionDesc(event.target.value)} rows={2} maxLength={50} placeholder="简单介绍你的合集" />
                  <div className="flex justify-end gap-2">
                    <Button type="button" size="sm" variant="ghost" onClick={() => setShowNewCollection(false)}>取消</Button>
                    <Button type="button" size="sm" onClick={saveNewCollection}>使用这个合集</Button>
                  </div>
                  <p className="text-label-sm text-muted-foreground">保存资料时不会立即创建；下一次「填入草稿 / 发布」会在创作页里新建并加入。</p>
                </div>
              ) : (
                <Button type="button" size="sm" variant="outline" className="w-fit gap-1.5" onClick={() => setShowNewCollection(true)}>
                  <Plus aria-hidden />
                  新建合集
                </Button>
              )}
            </section>

            <section className="grid gap-3">
              <SectionTitle icon={<CalendarDays className="size-3.5" aria-hidden />} hint="选填 · 每篇一个活动">
                官方活动
              </SectionTitle>
              <p className="text-label-sm leading-relaxed text-muted-foreground">
                创作页通常只展示前 2 个活动的「关联活动」入口；其余活动可先在窗口里手动确认。
              </p>
              {activitiesLoading ? (
                <p className="flex items-center gap-2 text-label-sm text-muted-foreground"><Loader2 className="size-3.5 animate-spin" aria-hidden />加载活动…</p>
              ) : activities.length === 0 ? (
                <p className="text-label-sm text-muted-foreground">当前没有可参与的活动。</p>
              ) : (
                <div className="grid gap-2">
                  {activities.map((item, index) => {
                    const selected = activity?.activityId === item.activityId
                    const supported = index < 2
                    return (
                      <button
                        key={item.activityId}
                        type="button"
                        disabled={!supported}
                        onClick={() => setActivity(selected ? undefined : { activityId: item.activityId, activityName: item.activityName })}
                        className={cn(
                          'flex items-start gap-3 rounded-md border p-2.5 text-left transition-colors',
                          selected ? 'border-primary/60 bg-primary/5' : 'border-border hover:bg-muted/60',
                          !supported && 'cursor-not-allowed opacity-55 hover:bg-transparent',
                        )}
                      >
                        {item.pictureLink ? <img src={item.pictureLink} alt="" className="size-12 shrink-0 rounded object-cover" referrerPolicy="no-referrer" /> : null}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-ui-sm font-medium">{item.activityName}</span>
                          {item.activityReward ? <span className="mt-0.5 block truncate text-label-sm text-muted-foreground">{item.activityReward}</span> : null}
                          {item.topicInfos && item.topicInfos.length > 0 ? (
                            <span className="mt-1 flex flex-wrap gap-1">
                              {item.topicInfos.map((topic) => (
                                <span key={topic.id || topic.name} className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">#{topic.name}</span>
                              ))}
                            </span>
                          ) : null}
                        </span>
                        <span className={cn('mt-1 shrink-0 text-label', selected ? 'text-primary' : 'text-muted-foreground')}>
                          {selected ? '已选择' : supported ? '关联' : '暂不支持'}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        </ScrollArea>
        <DialogFooter className="border-t px-5 py-3">
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>取消</Button>
          <Button type="button" disabled={saving} onClick={() => void submit()}>{saving ? '保存中…' : '保存资料'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function TopicList({
  loading,
  topics,
  selected,
  onAdd,
  empty,
}: {
  loading: boolean
  topics: xhsTopicOption[]
  selected: Set<string>
  onAdd: (topic: { id?: string; name: string; link?: string }) => void
  empty: string
}) {
  if (loading) {
    return <p className="flex items-center gap-2 text-label-sm text-muted-foreground"><Loader2 className="size-3.5 animate-spin" aria-hidden />加载话题…</p>
  }
  if (topics.length === 0) {
    return <p className="text-label-sm text-muted-foreground">{empty}</p>
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {topics.map((topic) => {
        const active = selected.has(topic.name)
        return (
          <button
            key={topic.id || topic.name}
            type="button"
            disabled={active}
            onClick={() => onAdd(topic)}
            className={cn(
              'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-label transition-colors',
              active ? 'border-primary/50 bg-primary/10 text-foreground' : 'border-border hover:bg-muted/60',
            )}
            title={topic.discussNumDesc || undefined}
          >
            <span>#{topic.name}</span>
            {topic.discussNumDesc ? <span className="text-[11px] text-muted-foreground">{topic.discussNumDesc}</span> : null}
          </button>
        )
      })}
    </div>
  )
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
