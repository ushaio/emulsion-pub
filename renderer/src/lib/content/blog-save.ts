import type { BlogDto } from '@/lib/api/types'

export type DesktopBlogSaveData = Pick<BlogDto, 'title' | 'editorType' | 'milkContent' | 'category' | 'tags' | 'isPublished'>

export interface DesktopBlogSaveApi {
  UpdateBlog: (id: string, data: DesktopBlogSaveData) => Promise<BlogDto>
  CreateBlog: (data: DesktopBlogSaveData) => Promise<BlogDto>
}

interface PersistDesktopBlogOptions {
  api: DesktopBlogSaveApi
  blogId?: string
  data: DesktopBlogSaveData
}

export async function persistDesktopBlog({
  api,
  blogId,
  data,
}: PersistDesktopBlogOptions) {
  if (blogId) {
    return api.UpdateBlog(blogId, data)
  }

  return api.CreateBlog(data)
}
