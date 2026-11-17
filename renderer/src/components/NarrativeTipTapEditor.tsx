/**
 * TipTap 编辑器的 desktop 端包装层。
 *
 * 编辑器实现位于 packages/tiptap-editor（与 web 端共用同一份源码）；
 * 本文件只负责注入 desktop 应用自身的 i18n、主题与后端接口，对调用方
 * 保持原有的 props / 导出形态不变。web 端有对应的包装层。
 */

import { forwardRef, useCallback, useEffect, useMemo, useState } from 'react'
import NarrativeTipTapEditorCore from '@mo-gallery/tiptap-editor'
import { getEditorContent } from '@mo-gallery/api-client/editor-content'
import type {
  NarrativeTipTapEditorHandle,
  NarrativeTipTapEditorProps as CoreEditorProps,
  NarrativeEditorRuntime,
} from '@mo-gallery/tiptap-editor'
import { useLanguage } from '@/contexts/LanguageContext'
import { useSettings } from '@/contexts/SettingsContext'
import { useTheme } from '@/contexts/ThemeContext'
import { getAdminStory } from '@/lib/api/stories'
import { copyStoryAsWechatArticle } from '@/lib/content/wechat-article'
import type { PhotoDto } from '@/lib/api/types'
// 编辑器 AI 走本地链路：共享 ai-agent 编排 + 本地 Go 代理 + 本地会话库，
// 不依赖远程 web 服务器（离线可用）
import { editorAiLocal, getLocalEndpoint } from '@/lib/api/editor-ai-local'
import { createTipTapAdapter, registerEditorTarget } from '@/lib/editor/targets'

const editorAi: NarrativeEditorRuntime['ai'] = editorAiLocal

async function getEditorStory(token: string, storyId: string): Promise<EditorStory> {
  const story = await getAdminStory(token, storyId)
  return {
    id: story.id,
    title: story.title,
    content: getEditorContent(story),
    coverPhotoId: story.coverPhotoId,
    isPublished: story.isPublished,
    storyDate: story.storyDate,
    createdAt: story.createdAt,
    photos: story.photos.map((photo) => ({
      id: photo.id,
      url: photo.url ?? photo.path ?? '',
      thumbnailUrl: photo.thumbnailUrl ?? undefined,
    })),
  }
}

// Agent 模式端点：本地 Go 代理（密钥在 Go 侧注入）
const getAgentEndpoint: NarrativeEditorRuntime['getAgentEndpoint'] = async () => await getLocalEndpoint()

type WithoutRuntime<T> = T extends unknown ? Omit<T, 'runtime'> : never
type EditorStory = { id: string; title: string; content: string; coverPhotoId?: string; isPublished: boolean; storyDate: string; createdAt: string; photos: Array<{ id: string; url: string; thumbnailUrl?: string }> }

export type NarrativeTipTapEditorProps = WithoutRuntime<CoreEditorProps>
export type { NarrativeTipTapEditorHandle }

export const NarrativeTipTapEditor = forwardRef<NarrativeTipTapEditorHandle, NarrativeTipTapEditorProps>(
  (props, ref) => {
    const { t } = useLanguage()
    const { resolvedTheme } = useTheme()
    const { settings } = useSettings()
    const [editorHandle, setEditorHandle] = useState<NarrativeTipTapEditorHandle | null>(null)

    const mergeEditorRef = useCallback((handle: NarrativeTipTapEditorHandle | null) => {
      setEditorHandle(handle)
      if (typeof ref === 'function') {
        ref(handle)
      } else if (ref) {
        ref.current = handle
      }
    }, [ref])

    useEffect(() => {
      if (!editorHandle || !props.documentId || (props.documentKind !== 'story' && props.documentKind !== 'blog')) return
      // TipTap 现在只服务历史内容，但它仍以同一个 adapter 契约接入 —— 换编辑器不改
      // 调用方，这正是 targets.ts 存在的理由。
      return registerEditorTarget(props.documentId, props.documentKind, createTipTapAdapter(editorHandle))
    }, [editorHandle, props.documentId, props.documentKind])

    // 复制为公众号文章：与 web 端包装层同一口径 —— 注入公众号内联样式后写 HTML 到剪贴板
    // （纯文本粘过去会丢掉全部排版）。故事正文里的图片按 photoId 反查已上传照片解析成可抓取地址，
    // 所以先按 documentId 取一次故事；取不到也要能复制当前编辑器里的内容。
    const copyToWechat = useCallback<NonNullable<NarrativeEditorRuntime['copyToWechat']>>(async (input) => {
      let photos: PhotoDto[] = []
      if (input.documentKind === 'story' && input.documentId && input.token) {
        try {
          photos = (await getAdminStory(input.token, input.documentId)).photos
        } catch {
          // 忽略：正文本身已经拿到，缺照片最多让图片退回原地址
        }
      }
      await copyStoryAsWechatArticle({ title: input.title || '', content: input.html, photos }, settings?.cdn_domain)
    }, [settings?.cdn_domain])

    const runtime = useMemo<NarrativeEditorRuntime>(
      () => ({ t, resolvedTheme, getAdminStory: getEditorStory, ai: editorAi, getAgentEndpoint, copyToWechat }),
      [t, resolvedTheme, copyToWechat],
    )

    if (props.aiOptions?.enabled === true) {
      return <NarrativeTipTapEditorCore {...props} runtime={runtime} ref={mergeEditorRef} />
    }

    return <NarrativeTipTapEditorCore {...props} runtime={runtime} ref={mergeEditorRef} />
  },
)

NarrativeTipTapEditor.displayName = 'NarrativeTipTapEditor'

export default NarrativeTipTapEditor
