'use client'

import type { PhotoDto, StoryDto } from '@/lib/api/types'
import { hasEditorContent } from '@mo-gallery/api-client'
import { STORY_PHOTO_ORDER_KEY } from './constants'

export function createEmptyStory(): StoryDto {
  const now = new Date().toISOString()
  return {
    id: crypto.randomUUID(),
    title: '',
    editorType: 'milkdown',
    contentEditorTypes: ['milkdown'],
    tiptapContent: '',
    tiptapContentJson: null,
    milkContent: '',
    isPublished: false,
    storyDate: now,
    createdAt: now,
    updatedAt: now,
    photos: [],
    coverCrop: null,
  }
}

export function isStoryEditorReady(story: StoryDto | null): boolean {
  if (!story) return false
  if (story.editorType === 'milkdown') return hasEditorContent(story, 'milkdown')
  if (story.editorType === 'mo-editor') return hasEditorContent(story, 'mo-editor') || story.moContent != null
  if (story.editorType === 'tiptap') {
    return hasEditorContent(story, 'tiptap') || Boolean((story.tiptapContent ?? '').trim()) || story.tiptapContentJson != null
  }
  return false
}

/** 兼容旧调用点：等价于当前编辑器就绪（Milkdown / mo-editor）。 */
export function isMilkdownStoryReady(story: StoryDto | null): boolean {
  return isStoryEditorReady(story)
}

export function getSavedPhotoOrder(): Record<string, string[]> {
  if (typeof window === 'undefined') return {}

  try {
    const stored = window.localStorage.getItem(STORY_PHOTO_ORDER_KEY)
    return stored ? (JSON.parse(stored) as Record<string, string[]>) : {}
  } catch {
    return {}
  }
}

export function savePhotoOrder(storyId: string, photoIds: string[]) {
  if (typeof window === 'undefined') return

  try {
    const all = getSavedPhotoOrder()
    all[storyId] = photoIds
    window.localStorage.setItem(STORY_PHOTO_ORDER_KEY, JSON.stringify(all))
  } catch (error) {
    console.error('Failed to save photo order:', error)
  }
}

export function applySavedOrder(stories: StoryDto[]): StoryDto[] {
  const photoOrders = getSavedPhotoOrder()

  return stories.map((story) => {
    const order = photoOrders[story.id]
    if (!order || !story.photos) {
      return story
    }

    const photoMap = new Map(story.photos.map((photo) => [photo.id, photo]))
    const sortedPhotos = order
      .map((id) => photoMap.get(id))
      .filter((photo): photo is PhotoDto => Boolean(photo))

    if (sortedPhotos.length !== story.photos.length) {
      return story
    }

    return {
      ...story,
      photos: sortedPhotos,
    }
  })
}
