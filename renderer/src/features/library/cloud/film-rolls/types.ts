import type { FilmFormat } from '@/lib/photo/film-presets'

export type ViewMode = 'grid' | 'list'
export type DetailTab = 'overview' | 'photos'
export type PhotoTypeFilter = 'all' | 'digital' | 'film'

export interface PhotoDTO {
  id: string
  title: string
  url: string
  thumbnailUrl?: string
  tags?: string
  photoType?: 'digital' | 'film'
  filmRollId?: string | null
}

export interface FilmPhotoDTO {
  id: string
  filmRollId: string
  photoId: string
  frameNumber: number
  createdAt?: string
  photo?: PhotoDTO
}

export interface FilmRollDTO {
  id: string
  name: string
  brand: string
  format?: FilmFormat
  iso: number
  frameCount: number
  notes?: string | null
  shootDate?: string | null
  endDate?: string | null
  createdAt: string
  updatedAt: string
  photoCount?: number
  filmPhotos?: FilmPhotoDTO[]
}

export interface FilmRollPayload {
  name: string
  brand: string
  format: FilmFormat
  iso: number
  frameCount: number
  notes?: string | null
  shootDate?: string | null
  endDate?: string | null
}
