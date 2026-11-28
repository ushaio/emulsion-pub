'use client'

import { forwardRef, useCallback, useEffect, useMemo, useRef } from 'react'
import { MilkdownEditor } from '@mo-gallery/milkdown'
import type { MilkdownAiPolish, MilkdownEditorHandle, MilkdownEditorProps } from '@mo-gallery/milkdown'
import type { MediaDialogSelectProps } from '@mo-gallery/milkdown'
import type { MediaLinkPreviewResolver } from '@mo-gallery/milkdown/media'
import { FetchURLMetadata } from '@/../bindings/mo-gallery-desktop/app'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { uploadPhoto } from '@/lib/api/photos'
import { resolveAssetUrl } from '@/lib/api/core'
import type { PhotoDto } from '@/lib/api/types'
import { createMilkdownAdapter, registerEditorTarget } from '@/lib/editor/targets'
import { createMilkdownAiProvider } from '@/lib/editor/milkdown-ai'
import { createDesktopImageEdit } from '@/lib/editor/image-edit'
import { usePreferences } from '@/store/preferences'
import { EditorAiDiffFrame } from '@/components/ai/EditorAiDiffFrame'

export type NarrativeMilkdownEditorHandle = MilkdownEditorHandle

function renderMediaDialogSelect(props: MediaDialogSelectProps) {
  return <SelectDropdown {...props} size="md" onChange={(value) => props.onChange(String(value))} />
}

/**
 * 桌面端默认开启「AI 润色」：指令用 @mo-gallery/milkdown 的内置文案（按语言取），
 * 口吻与要求来自系统设置里的提示词，由 provider 在点击时现读，见 `lib/editor/milkdown-ai.ts`。
 * 用常量而不是每次渲染新对象，免得下游 `aiPolish` 身份变化带来多余的重建判断。
 */
const DEFAULT_AI_POLISH: MilkdownAiPolish = {}

interface NarrativeMilkdownEditorProps extends MilkdownEditorProps {
  token?: string | null
  photos?: PhotoDto[]
  cdnDomain?: string
  onPhotoUploaded?: (photo: PhotoDto) => void
  /**
   * 待传项 id → 本地预览图（blob: / 本地资源库缩略图）。
   * 用于让正文里的占位卡插入后**立刻回显这张图**（不落进文档，理由见下）。
   */
  pendingPreviews?: Map<string, string>
  /**
   * 这一屏打开的是哪篇稿子。提供后编辑器会把自己注册成自动化 / editor MCP 的目标。
   *
   * 为什么不从共享包的 props 里取：`documentId` 是**宿主**概念（素材库、草稿库、
   * 自动化协议都按它定位），共享编辑器包不认识它。宿主壳声明它，包装层负责注册。
   */
  target?: { documentId: string; documentKind: 'story' | 'blog' }
}

/** Desktop supplies storage and photo URLs; all editing belongs to Milkdown. */
const NarrativeMilkdownEditor = forwardRef<MilkdownEditorHandle, NarrativeMilkdownEditorProps>(function NarrativeMilkdownEditor({ token, photos, cdnDomain, onPhotoUploaded, pendingPreviews, target, ...props }, ref) {
  const language = usePreferences((state) => state.language)
  /**
   * 预览表放进 ref 而不是直接闭包：宿主每次待传项变化都会重建 Map，
   * 若闭包捕获它，`resolveUploadPreview` 的身份就会跟着变、连锁触发编辑器的重渲染 effect。
   * 读取时取最新值即可（编辑器会在预览就绪时通过 refreshUploadPreviews 主动通知）。
   */
  const previewsRef = useRef(pendingPreviews)
  previewsRef.current = pendingPreviews
  const resolveUploadPreview = useCallback((uploadId: string) => previewsRef.current?.get(uploadId), [])
  const resolveMediaUrl = useCallback((src: string, photoId?: string) => {
    const photo = photoId ? photos?.find((entry) => entry.id === photoId) : undefined
    return resolveAssetUrl(photo?.url || src, cdnDomain)
  }, [cdnDomain, photos])
  const onUpload = useCallback(async (file: File) => {
    if (!token) throw new Error(language === 'zh' ? '请先连接站点，再上传图片。' : 'Connect to your site before uploading images.')
    const photo = await uploadPhoto({ token, file, title: file.name, tags: [], origin_flag: 'desktop' })
    if (!photo.url) throw new Error(language === 'zh' ? '图片地址不可用。' : 'The image URL is unavailable.')
    onPhotoUploaded?.(photo)
    return photo.url
  }, [language, onPhotoUploaded, token])
  /**
   * 链接卡的元信息走 Go 侧的 FetchURLMetadata（同一个函数友链表单早就在用）：
   * 浏览器直连第三方页面会被 CORS 挡住，本地由 Go 抓取既没有跨域问题，
   * 也不用在编辑器里塞一层 Node 运行时。抓不到就返回 null，卡片回落为纯地址卡。
   */
  const resolveLinkPreview = useCallback<MediaLinkPreviewResolver>(async (url) => {
    try {
      const info = await FetchURLMetadata(url)
      if (!info) return null
      return {
        url,
        title: info.title || undefined,
        description: info.description || undefined,
        siteName: info.siteName || undefined,
        image: info.image || undefined,
        // avatar 是历史字段（favicon 与 og:image 中先出现的那个），老站点只有它可用。
        icon: info.icon || info.avatar || undefined,
      }
    } catch {
      return null
    }
  }, [])

  /**
   * 悬浮工具栏的 AI 润色走本地模型：provider 每次运行才去取端点、模型与提示词，
   * 所以这里建一次就够，设置改了也不用重建编辑器。
   */
  const localAiProvider = useMemo(() => createMilkdownAiProvider(), [])

  /**
   * 单图 AI 改图：走 Go 侧 `/ai/edit-image`（不落会话），产物是站点相册里的一张新照片。
   *
   * 没连站点就不提供 —— 产物要落进相册，没登录无处可落，与其让人等十几秒再失败，
   * 不如连按钮都不出现。
   */
  const imageEdit = useMemo(
    () => createDesktopImageEdit(Boolean(token), language, (src) => resolveMediaUrl(src)),
    [language, resolveMediaUrl, token],
  )

  /**
   * 把编辑器注册成自动化 / editor MCP 的目标。
   *
   * 为什么注册放在**包装层**而不是 `@mo-gallery/milkdown` 里：共享包不知道自己跑在
   * 哪个宿主里，也不知道 `documentId` 这类宿主概念。宿主壳最清楚「这一屏打开的是哪篇
   * 稿子」，所以注册与注销都在这里完成 —— 这也正是这一层要解决的「不同编辑器统一接入」
   * 问题：换编辑器只换一个 adapter，注册契约不变。
   */
  const hostRef = useRef<MilkdownEditorHandle | null>(null)
  const targetRef = useRef(target)
  targetRef.current = target
  const unregisterTargetRef = useRef<(() => void) | null>(null)
  const registerHostTarget = useCallback((handle: MilkdownEditorHandle | null) => {
    unregisterTargetRef.current?.()
    unregisterTargetRef.current = null
    if (handle && targetRef.current?.documentId) {
      unregisterTargetRef.current = registerEditorTarget(
        targetRef.current.documentId,
        targetRef.current.documentKind,
        createMilkdownAdapter(handle),
      )
    }
  }, [])
  const mergedRef = useCallback((handle: MilkdownEditorHandle | null) => {
    hostRef.current = handle
    registerHostTarget(handle)
    if (typeof ref === 'function') ref(handle)
    else if (ref) (ref as { current: MilkdownEditorHandle | null }).current = handle
  }, [ref, registerHostTarget])
  useEffect(() => {
    registerHostTarget(hostRef.current)
    return () => {
      unregisterTargetRef.current?.()
      unregisterTargetRef.current = null
    }
  }, [target?.documentId, target?.documentKind, registerHostTarget])

  return <MilkdownEditor {...props} ref={mergedRef} polishDialogFrame={EditorAiDiffFrame} renderMediaDialogSelect={renderMediaDialogSelect} language={language} resolveMediaUrl={resolveMediaUrl} resolveUploadPreview={resolveUploadPreview} resolveLinkPreview={resolveLinkPreview} onUpload={onUpload} aiProvider={props.aiProvider ?? localAiProvider} aiPolish={props.aiPolish ?? DEFAULT_AI_POLISH} imageEdit={props.imageEdit ?? imageEdit} showInlineError={props.showInlineError ?? false} />
})

export default NarrativeMilkdownEditor
