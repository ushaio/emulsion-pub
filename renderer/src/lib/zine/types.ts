import type { CSSProperties } from 'react'

export type ZinePageSize = 'a4' | 'a5' | 'b5' | 'letter' | 'square' | 'custom'
export type ZinePageOrientation = 'portrait' | 'landscape'
export type ZineGeometryVersion = 1 | 2
export type ZinePageSide = 'left' | 'right'
export type ZineSpreadRole = 'cover' | 'content'
export type ZinePageNumberPosition = 'bottom-center' | 'bottom-outer'
/** 快捷模式面向「选照片 → 选风格 → 自动成书」；专业模式保留完整画布编辑器。 */
export type ZineEditorMode = 'quick' | 'pro'
/** 快捷成书的三种节奏：留白影集 / 旅行叙事 / 满版视觉。 */
export type ZineQuickBookStyle = 'airy' | 'journey' | 'bleed'
/** 快捷模式下「当前页版式」的四种选择。 */
export type ZineQuickSpreadLayout = 'pair' | 'hero' | 'full' | 'grid'
export type SlotKind = 'image' | 'text'
export type ZineAssetSource = 'library' | 'local'
export type ZineAssetOrigin = 'local-file' | 'cloud-library' | 'local-library'

export interface ZinePageNumberSettings { enabled: boolean; position: ZinePageNumberPosition }
export interface ZineCustomSizeMm { width: number; height: number }
export interface ZineImageTransform { scale: number; offsetX: number; offsetY: number; rotation: number }
export interface ZineProject { id: string; title: string; pageSize: ZinePageSize; pageOrientation: ZinePageOrientation; geometryVersion?: ZineGeometryVersion; customSizeMm?: ZineCustomSizeMm; bleedMm?: number; pageNumbers?: ZinePageNumberSettings; /** 缺省 = 专业模式：旧作品从未写过该字段。 */ mode?: ZineEditorMode; /** 最近一次快捷成书使用的风格，只用于快捷面板回显。 */ quickStyle?: ZineQuickBookStyle; createdBy: string; createdAt: number; updatedAt: number; spreads: Spread[]; assets: ZineAsset[] }
export interface Spread { id: string; templateId: string; role?: ZineSpreadRole; slots: Slot[] }
export interface SlotBase { id: string; kind: SlotKind; locked?: boolean; page: ZinePageSide; x: number; y: number; w: number; h: number; rotation: number; zIndex: number }
export interface ImageSlot extends SlotBase {
  kind: 'image'
  assetId: string | null
  imageTransform: ZineImageTransform
  /** Legacy projects omit this and retain the original bound resize behavior. */
  imageFrameBinding?: boolean
}
export type ZineTextVerticalAlign = 'top' | 'center' | 'bottom'
export interface TextSlot extends SlotBase { kind: 'text'; content: string; align: 'left' | 'center' | 'right'; verticalAlign?: ZineTextVerticalAlign; fontSize: number; lineHeight: number; color: string; fontFamily: string }
export type Slot = ImageSlot | TextSlot
export interface ZineAsset { id: string; source: ZineAssetSource; origin?: ZineAssetOrigin; libraryPhotoId?: string; blobId?: string; fileName: string; width: number; height: number; dpi?: number; previewUrl: string; fullUrl: string; createdAt: number }
export interface ZinePageSizeDef { id: ZinePageSize; label: string; widthMm: number; heightMm: number }
export interface TemplateDef { id: string; nameKey: string; pageLayout: 'single' | 'two-up' | 'text-photo' | 'cover'; buildSlots: (pageW: number, pageH: number, bleedMm?: number) => Slot[] }
export interface RenderedSlot { htmlStyle: CSSProperties; pdfStyle: Record<string, string | number>; imageInner?: { src: string; htmlStyle: CSSProperties; imageStyle: CSSProperties; pdfStyle: Record<string, string | number> }; text?: { content: string; htmlStyle: CSSProperties; pdfStyle: Record<string, string | number> } }
