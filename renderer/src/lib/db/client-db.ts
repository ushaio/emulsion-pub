import * as App from '@/../bindings/mo-gallery-desktop/app'
import { isWailsRuntimeAvailable } from '@/lib/desktop/wails-runtime'
import type { ArticleContentDto, EditorType, TiptapJsonContent } from '@/lib/api/types';
import type { RemoteRefs, RemotePhotoIds } from '@/lib/article-sync/types';
import type { WritingAction, WritingEvent } from '@/lib/article-sync/writing-history'
import { broadcastDataRevision } from '@/lib/cache/data-revision'
import { currentLocalAssetPreviewUrl } from '@/lib/editor/local-asset-preview'

// ============ Story Draft Types ============
export interface StoryDraftData extends ArticleContentDto {
  id: string;
  title: string;
  tiptapContent: string;
  selectedAlbumIds: string[];
  savedAt: number;
  cloudSynced?: boolean;
  files: DraftFileEntry[];
  /** 每目标远端基线（article-sync 写入；经 Extra 原样往返）。 */
  remoteRefs?: RemoteRefs;
  /** 每目标的本地素材 → 远端照片 id 映射。 */
  remotePhotoIds?: RemotePhotoIds;
}

// ============ Story Editor Draft Types (for StoriesTab) ============
export interface StoryEditorDraftData extends ArticleContentDto {
  writingHistory?: WritingEvent[] | null;
  id: string; // 'story_editor_<storyId>' for existing stories, or 'story_editor_<draftId>' for new stories
  storyId?: string;
  title: string;
  tiptapContent: string;
  tiptapContentJson?: TiptapJsonContent | null;
  milkContent?: string | null;
  isPublished: boolean;
  createdAt: string;
  /**
   * 叙事日期（ISO 字符串）。编辑器里可以单独填一个更早的拍摄日，与创建日期不同；
   * 老草稿没有这个字段，读取时回落到 `createdAt`。
   */
  storyDate?: string;
  coverPhotoId?: string | null;
  coverCrop?: { x: number; y: number; width: number; height: number } | null;
  pendingCoverId?: string | null; // Cover ID for pending (not yet uploaded) images
  photoIds: string[];
  savedAt: number;
  cloudSynced?: boolean;
  files: DraftFileEntry[];
  /** 每目标远端基线（article-sync 写入；经 Extra 原样往返）。 */
  remoteRefs?: RemoteRefs;
  /** 每目标的本地素材 → 远端照片 id 映射。 */
  remotePhotoIds?: RemotePhotoIds;
}

// ============ Blog Draft Types ============
export interface BlogDraftData extends ArticleContentDto {
  writingHistory?: WritingEvent[] | null;
  createdAt?: string;
  id: string; // 'blog_draft_new' for new drafts, or 'blog_draft_<blogId>' for existing blogs
  blogId?: string; // Original blog ID if editing an existing blog
  title: string;
  tiptapContent: string;
  tiptapContentJson?: TiptapJsonContent | null;
  milkContent?: string | null;
  category: string;
  tags: string;
  isPublished: boolean;
  /** 当前博客素材库关联的照片；与正文引用区分，允许先选材再插入。 */
  photoIds?: string[];
  /** 关联照片的轻量 DTO 快照，供离线素材与草稿恢复时显示预览。 */
  photos?: Array<{
    id: string
    title: string
    url: string | null
    thumbnailUrl?: string | null
    width?: number
    height?: number
    tags?: string
    takenAt?: string
    photoType?: string
    isFeatured: boolean
    createdAt: string
  }>;
  savedAt: number;
  cloudSynced?: boolean;
  /** 文章素材（本地文件 / 资源库项）：字节在文章文件夹，记录里只带指针。 */
  files?: DraftFileEntry[];
  /** 每目标远端基线（article-sync 写入；经 Extra 原样往返）。 */
  remoteRefs?: RemoteRefs;
  /** 每目标的本地素材 → 远端照片 id 映射。 */
  remotePhotoIds?: RemotePhotoIds;
}

// ============ Constants ============
const DB_NAME = 'mo-gallery-drafts';
const STORE_NAME = 'drafts';
const STORY_DRAFT_KEY = 'quick_story_draft';
const BLOG_DRAFT_PREFIX = 'blog_draft_';
const DB_VERSION = 1;
const NATIVE_MIGRATION_KEY = 'mo-gallery-drafts-sqlite-migration-v1';

interface NativeDraftBridge {
  SaveLocalDraft?: (key: string, data: string) => Promise<void>;
  GetLocalDraft?: (key: string) => Promise<string>;
  ListLocalDrafts?: () => Promise<string[]>;
  DeleteLocalDraft?: (key: string) => Promise<void>;
  MarkLocalDraftSynced?: (key: string, expectedSavedAt: number) => Promise<void>;
  RekeyLocalDraft?: (oldKey: string, newKey: string, documentId: string) => Promise<void>;
  /** 把一份本地文件字节写进该文章文件夹的 assets/，返回落盘文件名。 */
  PutDraftAsset?: (key: string, entryId: string, fileName: string, dataUrl: string) => Promise<string>;
  DeleteDraftAsset?: (key: string, localName: string) => Promise<void>;
  /** 记下某条素材对应的云端照片 ID（文章侧 links.json + 索引侧各记一份）。 */
  SetDraftAssetCloudLink?: (key: string, entryId: string, cloudPhotoId: string) => Promise<void>;
  /** 读取一篇文章的素材关联（资源库 / 本地文件 / 云端 / 站外）。 */
  ListDraftLinks?: (key: string) => Promise<unknown[]>;
}

/** 一条草稿素材记录的落盘形状（写入与恢复共用）。 */
interface StoredDraftFile {
  id: string;
  name: string;
  type: string;
  lastModified: number;
  takenAt?: string;
  /** 来自本地资源库时的资源 ID，用于上传后建立本地资源库与云端照片的关联 */
  assetId?: string;
  /**
   * 本地资源库项导入时解析出的磁盘绝对路径。
   * 它**不是**上传时的读盘依据（UploadLocalAsset 按 assetId 现取），
   * 而是上传队列里 hashes/exifs 两张表的键 —— 缺了会让多个待传项都落在空串上互相覆盖。
   */
  filePath?: string;
  fileSize?: number;
  hash?: string;
  /** 导入时一并解析出的 EXIF，省去恢复后再读一遍原图。 */
  exif?: Record<string, unknown>;
  /**
   * 资源库来源的缩略图 URL（库维度、长期有效）⇒ 可随草稿落盘。
   * 本地文件来源的缩略图改由 articleAssetUrl() 现算（见下），不再落盘。
   */
  previewUrl?: string;
  /**
   * 本地文件来源在这篇文章文件夹里的文件名（`assets/<storedName>`）。
   *
   * 字节由 `PutDraftAsset` 一次性写进工作区，草稿里只留这个指针 ——
   * 不再像旧版那样把整张原图 base64 塞进 SQLite（几千张图会把草稿撑爆）。
   * 预览与上传都按它现读：`/__articles/<key>/<storedName>`。
   */
  storedName?: string;
  /**
   * 该素材上传到云端后拿到的照片 ID（文章文件夹 `links.json` 里的 `cloudPhotoId`）。
   *
   * 本地优先的核心关联：文章文件夹是真相，这个字段说明「这张本地素材对应云端哪张
   * 照片」。自动保存每次都会带上它，Go 侧按 `entryId` 继承已有值，所以关联不会被
   * 后续保存冲掉。
   */
  cloudPhotoId?: string;
  /**
   * 本地文件来源的 base64 内容。**只在没有原生存储时使用**（浏览器里的
   * IndexedDB 回退路径）：那时没有 Go 侧可写文件，只能把字节留在记录里。
   */
  data?: string;
}

/**
 * 文章素材的读取地址（Go 侧 `services/article_assets.go` 的 `/__articles/*` 只读路由）。
 * 文件名与 key 都在写盘时清洗过，这里仍做一次 URL 转义，避免键里出现特殊字符。
 */
export function articleAssetUrl(key: string, storedName: string): string {
  return `/__articles/${encodeURIComponent(key)}/${encodeURIComponent(storedName)}`;
}

function nativeDraftBridge() {
  return isWailsRuntimeAvailable() ? App : null;
}

function hasNativeDraftStorage(): boolean {
  const bridge = nativeDraftBridge();
  return typeof bridge?.SaveLocalDraft === 'function' && typeof bridge.GetLocalDraft === 'function';
}

/** 一篇文章的素材关联（links.json 的读取形状，字段名沿用 Go 侧导出名）。 */
export interface DraftLinkRecord {
  DraftKey: string;
  EntryID: string;
  Role: string;
  Source: string;
  AssetID: string;
  LibraryID: string;
  RelPath: string;
  FilePath: string;
  FileName: string;
  MimeType: string;
  ByteSize: number;
  ModifiedMS: number;
  Hash: string;
  LocalName: string;
  PreviewURL: string;
  CloudPhotoID: string;
  Status: string;
  UpdatedAt: number;
}

/** 把一份素材字节写进文章文件夹 assets/，返回落盘文件名（无原生存储时返回 undefined）。 */
export async function putDraftAsset(key: string, entryId: string, fileName: string, dataUrl: string): Promise<string | undefined> {
  const bridge = nativeDraftBridge();
  if (!bridge?.PutDraftAsset) return undefined;
  return bridge.PutDraftAsset(key, entryId, fileName, dataUrl);
}

/** 记下某条素材对应的云端照片 ID（文章侧与索引侧各记一份）。 */
export async function setDraftAssetCloudLink(key: string, entryId: string, cloudPhotoId: string): Promise<void> {
  const bridge = nativeDraftBridge();
  if (!bridge?.SetDraftAssetCloudLink) return;
  await bridge.SetDraftAssetCloudLink(key, entryId, cloudPhotoId);
}

/** 读取一篇文章的素材关联（资源库 / 本地文件 / 云端 / 站外）。 */
export async function listDraftLinks(key: string): Promise<DraftLinkRecord[]> {
  const bridge = nativeDraftBridge();
  if (!bridge?.ListDraftLinks) return [];
  return bridge.ListDraftLinks(key) as unknown as Promise<DraftLinkRecord[]>;
}

function readMigrationState(): boolean {
  try { return localStorage.getItem(NATIVE_MIGRATION_KEY) === 'complete'; } catch { return false; }
}

function markMigrationComplete(): void {
  try { localStorage.setItem(NATIVE_MIGRATION_KEY, 'complete'); } catch { /* SQLite remains authoritative. */ }
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return reject(new Error('Failed to encode draft file'));
      const comma = reader.result.indexOf(',');
      resolve(comma >= 0 ? reader.result.slice(comma + 1) : reader.result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read draft file'));
    reader.readAsDataURL(file);
  });
}

function base64ToFile(file: StoredDraftFile): File {
  const binary = atob(file.data ?? '');
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new File([bytes], file.name, { type: file.type, lastModified: file.lastModified });
}

/**
 * 草稿里一条待传源（写入与恢复共用同一形状）。
 * 两类来源靠 `file`（本地文件，走 HTTP 直传）与 `assetId`（本地资源库，走 UploadLocalAsset）区分。
 */
export interface DraftFileEntry {
  id: string;
  /** 仅「本地文件」来源存在：字节写进文章文件夹的 assets/，恢复时按 `storedName` 现取。 */
  file?: File;
  /** 展示用文件名（本地文件来源等于 file.name）。 */
  fileName?: string;
  takenAt?: string;
  assetId?: string;
  filePath?: string;
  fileSize?: number;
  hash?: string;
  exif?: Record<string, unknown>;
  /**
   * 资源库来源的缩略图 URL（库维度、长期有效）⇒ 可随草稿落盘。
   * 本地文件来源不落盘：它的预览由 `storedName` 现算成 `/__articles/...`。
   */
  previewUrl?: string;
  /** 本地文件来源在文章文件夹 assets/ 里的文件名（恢复时据此读回字节）。 */
  storedName?: string;
  /** 已上传到云端的照片 ID：Go 侧按 entryId 继承，自动保存不会冲掉这层关联。 */
  cloudPhotoId?: string;
}

/**
 * 本会话里已经写进文章文件夹的素材：缓存键 → `assets/` 里的文件名。
 *
 * 自动保存每 2 秒跑一次，而拖进来的图片要等上传成功才会从待传列表里移除：
 * 少了这层记忆，每次自动保存都会把整张原图重新 base64 编码、再经一次 IPC 传过去
 * （Go 侧同名同内容会跳过写盘，但编码与传输的代价白付，几 MB 的图尤其明显）。
 * 键里带上文件名/mtime/大小：同一个待传项换了文件仍会老老实实重写一次。
 */
const draftAssetNames = new Map<string, string>()

const DRAFT_ASSET_CACHE_LIMIT = 2048

function draftAssetCacheKey(key: string, entry: DraftFileEntry): string {
  const file = entry.file
  return `${key}\u0000${entry.id}\u0000${file?.name ?? ''}\u0000${file?.lastModified ?? 0}\u0000${file?.size ?? 0}`
}

function rememberDraftAssetName(cacheKey: string, storedName: string): void {
  // 上限只为防长会话里无限增长；清空最多让素材多写一次盘，不影响正确性。
  if (draftAssetNames.size >= DRAFT_ASSET_CACHE_LIMIT) draftAssetNames.clear()
  draftAssetNames.set(cacheKey, storedName)
}

async function encodeDraft(key: string, data: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!Array.isArray(data.files)) return data;
  // 原生存储时字节写进文章文件夹（一次写盘，草稿只留指针）；
  // 浏览器 IndexedDB 回退路径没有 Go 侧可写，仍把 base64 留在记录里。
  const putAsset = hasNativeDraftStorage() ? nativeDraftBridge()?.PutDraftAsset : undefined;
  const files = await Promise.all((data.files as DraftFileEntry[]).map(async (entry) => {
    // 本地资源库项没有 File：只存元数据（assetId + 导入时已解析出的路径/哈希/EXIF），
    // 恢复时无需再读一遍原图。
    if (!entry.file) {
      return {
        id: entry.id,
        name: entry.fileName ?? '',
        type: '',
        lastModified: 0,
        ...(entry.takenAt ? { takenAt: entry.takenAt } : {}),
        ...(entry.assetId ? { assetId: entry.assetId } : {}),
        ...(entry.filePath ? { filePath: entry.filePath } : {}),
        ...(entry.fileSize ? { fileSize: entry.fileSize } : {}),
        ...(entry.hash ? { hash: entry.hash } : {}),
        ...(entry.exif ? { exif: entry.exif } : {}),
        // 预览 URL 只对资源库来源落盘：它是库维度引用，跨重启仍然有效
        ...(entry.previewUrl ? { previewUrl: entry.previewUrl } : {}),
        // 恢复出来的本地文件项：字节已在 assets/ 里，带上指针就够（不重复写盘）
        ...(entry.storedName ? { storedName: entry.storedName } : {}),
        // 云端关联随每次保存带上：Go 侧按 entryId 继承，不会被自动保存抹掉
        ...(entry.cloudPhotoId ? { cloudPhotoId: entry.cloudPhotoId } : {}),
      };
    }
    const base = {
      id: entry.id,
      name: entry.file.name,
      type: entry.file.type,
      lastModified: entry.file.lastModified,
      ...(entry.takenAt ? { takenAt: entry.takenAt } : {}),
      ...(entry.assetId ? { assetId: entry.assetId } : {}),
      ...(entry.cloudPhotoId ? { cloudPhotoId: entry.cloudPhotoId } : {}),
    };
    // 字节已经在文章文件夹里了（本次恢复出来的项，或本会话早先保存过的项）：
    // 只带指针，绝不重复写盘 —— 自动保存每几秒跑一次，把整张原图重编码成
    // base64 再写一遍是纯粹的浪费。条目 id 每次导入都是新的，同一 id 的字节不会变。
    const cacheKey = typeof key === 'string' && key ? draftAssetCacheKey(key, entry) : ''
    const storedName = entry.storedName || (cacheKey ? draftAssetNames.get(cacheKey) : undefined)
    if (storedName && putAsset) {
      return { ...base, storedName };
    }
    if (putAsset && typeof key === 'string' && key) {
      // 原生存储可用时字节必须落进文章文件夹。不要退回把整张原图塞进 JSON：
      // 那会走同一个（刚刚失败的）磁盘，必然再失败一次，还白等一轮 base64。
      const dataUrl = `data:${entry.file.type || 'application/octet-stream'};base64,${await fileToBase64(entry.file)}`;
      const writtenName = await putAsset(key, entry.id, entry.file.name, dataUrl);
      if (writtenName) {
        if (cacheKey) rememberDraftAssetName(cacheKey, writtenName);
        return { ...base, storedName: writtenName };
      }
    }
    // 没有原生存储（浏览器/IndexedDB 回退）：字节只能留在记录里。
    return { ...base, data: await fileToBase64(entry.file) };
  }));
  return { ...data, files };
}

function normalizeStoredDraft<T>(data: T): T {
  if (!data || typeof data !== 'object' || !('id' in data)) return data;
  const draft = data as T & {
    id: unknown; editorType?: EditorType; contentEditorTypes?: EditorType[];
    tiptapContent?: string; tiptapContentJson?: TiptapJsonContent | null;
    content?: string; contentJson?: TiptapJsonContent | null; milkContent?: string | null;
  };
  if (typeof draft.id !== 'string' || !(draft.id === STORY_DRAFT_KEY || draft.id.startsWith(BLOG_DRAFT_PREFIX) || draft.id.startsWith(STORY_EDITOR_DRAFT_PREFIX))) return data;
  const editorType = draft.editorType === 'milkdown' || draft.editorType === 'tiptap'
    ? draft.editorType : typeof draft.milkContent === 'string' ? 'milkdown' : 'tiptap';
  const { content: legacyContent, contentJson: legacyJson, ...rest } = draft;
  return {
    ...rest,
    editorType,
    contentEditorTypes: Array.isArray(draft.contentEditorTypes) ? draft.contentEditorTypes : [editorType],
    tiptapContent: draft.tiptapContent ?? legacyContent ?? '',
    tiptapContentJson: Object.hasOwn(draft, 'tiptapContentJson') ? draft.tiptapContentJson : legacyJson ?? null,
  } as T;
}

/**
 * 通用草稿写入：把任意草稿 JSON（含 `remoteRefs` 等扩展字段）交给同一套原生存储。
 *
 * 与具体草稿类型的 save*ToDB 共用 `saveNativeDraft`（内部 `encodeDraft` 负责落
 * `assets/` 与指针化），因此扩展字段经 Go 侧 `articles.Meta.Extra` 原样往返，
 * 不会被类型化的 save*ToDB 丢弃。
 */
export async function saveDraftRecord(key: string, record: Record<string, unknown>, writingAction?: WritingAction): Promise<void> {
  const data = { ...record, id: key }
  if (await saveNativeDraft(data, writingAction)) return
  // 浏览器 / IndexedDB 回退：字节由调用方决定是否内联，这里原样写记录。
  try {
    const db = await openDB()
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite')
      const request = transaction.objectStore(STORE_NAME).put(data)
      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
    })
  } catch (error) {
    console.error('Failed to save draft record:', error)
    throw error
  }
}

/**
 * 通用草稿读取：返回原始草稿记录（含 `remoteRefs` 等扩展字段）；不存在返回 undefined。
 */
export async function getDraftRecord(key: string): Promise<Record<string, unknown> | undefined> {
  const native = await getNativeDraft<Record<string, unknown>>(key)
  if (native.available) return native.data
  try {
    const db = await openDB()
    return new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(key)
      request.onsuccess = () => resolve(normalizeStoredDraft(request.result) as Record<string, unknown> | undefined)
      request.onerror = () => reject(request.error)
    })
  } catch (error) {
    console.error('Failed to get draft record:', error)
    return undefined
  }
}

/**
 * 草稿记录 → 前端形状。
 *
 * 本地文件来源的字节不在记录里（只有 `storedName` 指针），这里**不同步读盘**：
 * 列表页会一次解码上百份草稿，把每张原图都拉回来只为显示缩略图是不可接受的。
 * 预览用 `/__articles/<key>/<storedName>`，真正要字节（上传）时再按需取
 * （见 editor-pending-import.ts 的 `materializePendingFile`）。
 */
function decodeDraft<T>(key: string, value: T): T {
  const data = normalizeStoredDraft(value);
  if (!data || typeof data !== 'object' || !('files' in data)) return data;
  const draft = data as T & { files?: StoredDraftFile[] };
  if (!Array.isArray(draft.files)) return data;
  return {
    ...draft,
    files: draft.files.map((entry) => (entry.data
      // 无原生存储时写的记录：base64 还原成 File
      ? {
          id: entry.id,
          file: base64ToFile(entry),
          ...(entry.name ? { fileName: entry.name } : {}),
          ...(entry.takenAt ? { takenAt: entry.takenAt } : {}),
          ...(entry.assetId ? { assetId: entry.assetId } : {}),
          ...(entry.cloudPhotoId ? { cloudPhotoId: entry.cloudPhotoId } : {}),
        }
      // 本地文件来源（字节在文章文件夹里）：只给指针与预览地址
      : {
          id: entry.id,
          ...(entry.name ? { fileName: entry.name } : {}),
          ...(entry.takenAt ? { takenAt: entry.takenAt } : {}),
          ...(entry.assetId ? { assetId: entry.assetId } : {}),
          ...(entry.cloudPhotoId ? { cloudPhotoId: entry.cloudPhotoId } : {}),
          ...(entry.filePath ? { filePath: entry.filePath } : {}),
          ...(entry.fileSize ? { fileSize: entry.fileSize } : {}),
          ...(entry.hash ? { hash: entry.hash } : {}),
          ...(entry.exif ? { exif: entry.exif } : {}),
          ...(entry.previewUrl ? { previewUrl: entry.assetId ? currentLocalAssetPreviewUrl(entry.assetId, entry.previewUrl) : entry.previewUrl } : {}),
          ...(entry.storedName
            ? { storedName: entry.storedName, previewUrl: articleAssetUrl(key, entry.storedName) }
            : {}),
        })),
  } as T;
}

let nativeMigrationPromise: Promise<void> | null = null;

async function migrateIndexedDraftsToNative(): Promise<void> {
  if (!hasNativeDraftStorage() || readMigrationState()) return;
  const bridge = nativeDraftBridge();
  if (!bridge?.SaveLocalDraft || !bridge.GetLocalDraft) return;
  const records = await getAllIndexedDraftRecords();
  for (const record of records) {
    const existing = await bridge.GetLocalDraft(record.id);
    if (!existing) {
      // 先在内存里解码（把旧的 base64 还原成 File），再交给 encodeDraft 写进文章文件夹：
      // 直接编码原始记录的话，本地文件来源的字节会在这趟迁移里被丢掉。
      const decoded = decodeDraft(record.id, record as unknown as Record<string, unknown>);
      await bridge.SaveLocalDraft(record.id, JSON.stringify(await encodeDraft(record.id, decoded)));
    }
    const verified = await bridge.GetLocalDraft(record.id);
    if (!verified) throw new Error(`Failed to verify migrated draft: ${record.id}`);
  }
  for (const record of records) await deleteIndexedDraft(record.id);
  markMigrationComplete();
}

async function ensureNativeDraftMigration(): Promise<void> {
  if (!hasNativeDraftStorage() || readMigrationState()) return;
  if (!nativeMigrationPromise) nativeMigrationPromise = migrateIndexedDraftsToNative();
  await nativeMigrationPromise;
}

async function saveNativeDraft(data: Record<string, unknown>, writingAction?: WritingAction): Promise<boolean> {
  const bridge = nativeDraftBridge();
  if (!bridge?.SaveLocalDraft) return false;
  await ensureNativeDraftMigration();
  await bridge.SaveLocalDraft(String(data.id), JSON.stringify({ ...await encodeDraft(String(data.id), data), writingAction }));
  broadcastDataRevision('writing-history')
  return true;
}

async function getNativeDraft<T>(key: string): Promise<{ available: boolean; data?: T }> {
  const bridge = nativeDraftBridge();
  if (!bridge?.GetLocalDraft) return { available: false };
  await ensureNativeDraftMigration();
  const raw = await bridge.GetLocalDraft(key);
  return { available: true, data: raw ? decodeDraft(key, JSON.parse(raw) as T) : undefined };
}

async function deleteNativeDraft(key: string): Promise<boolean> {
  const bridge = nativeDraftBridge();
  if (!bridge?.DeleteLocalDraft) return false;
  await ensureNativeDraftMigration();
  await bridge.DeleteLocalDraft(key);
  return true;
}

async function listNativeDrafts<T>(prefix: string): Promise<{ available: boolean; data: T[] }> {
  const bridge = nativeDraftBridge();
  if (!bridge?.ListLocalDrafts || !bridge.GetLocalDraft) return { available: false, data: [] };
  await ensureNativeDraftMigration();
  const keys = (await bridge.ListLocalDrafts()).filter((key) => key.startsWith(prefix));
  const records = await Promise.all(keys.map(async (key) => {
    const raw = await bridge.GetLocalDraft!(key);
    return raw ? decodeDraft(key, JSON.parse(raw) as T) : null;
  }));
  return { available: true, data: records.filter((record) => record !== null) as T[] };
}

async function markDraftCloudSynced(key: string, expectedSavedAt?: number): Promise<void> {
  const native = await getNativeDraft<Record<string, unknown>>(key);
  if (native.available) {
    const savedAt = expectedSavedAt ?? native.data?.savedAt;
    if (native.data && typeof savedAt === 'number' && native.data.savedAt === savedAt) {
      // Native storage compares the timestamp atomically without rewriting a newer body.
      await nativeDraftBridge()?.MarkLocalDraftSynced?.(key, savedAt);
    }
    return;
  }

  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(key);
    request.onsuccess = () => {
      const draft = request.result as Record<string, unknown> | undefined;
      if (!draft || (expectedSavedAt !== undefined && draft.savedAt !== expectedSavedAt)) {
        db.close();
        resolve();
        return;
      }
      const update = store.put({ ...draft, cloudSynced: true });
      update.onsuccess = () => { db.close(); resolve(); };
      update.onerror = () => { db.close(); reject(update.error); };
    };
    request.onerror = () => { db.close(); reject(request.error); };
  });
}

async function rekeyDraft(oldKey: string, newKey: string, documentId: string, identityField: 'blogId' | 'storyId'): Promise<void> {
  if (oldKey === newKey) return;
  if (hasNativeDraftStorage()) {
    await ensureNativeDraftMigration();
    const rekey = nativeDraftBridge()?.RekeyLocalDraft;
    if (!rekey) throw new Error('Restart the desktop app to update draft storage.');
    await rekey(oldKey, newKey, documentId);
    return;
  }

  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    transaction.oncomplete = () => { db.close(); resolve(); };
    transaction.onerror = () => { db.close(); reject(transaction.error); };
    transaction.onabort = () => { db.close(); reject(transaction.error); };
    const sourceRequest = store.get(oldKey);
    sourceRequest.onsuccess = () => {
      const source = sourceRequest.result as Record<string, unknown> | undefined;
      if (!source) return;
      const targetRequest = store.get(newKey);
      targetRequest.onsuccess = () => {
        const target = targetRequest.result as Record<string, unknown> | undefined;
        const latest = target && Number(target.savedAt) >= Number(source.savedAt) ? target : source;
        store.put({ ...normalizeStoredDraft(latest), id: newKey, [identityField]: documentId });
        store.delete(oldKey);
      };
    };
  });
}

// ============ Database Helper ============
function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(normalizeStoredDraft(request.result));

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
  });
}

// ============ Story Draft Functions ============
export async function saveDraftToDB(data: {
  title: string;
  tiptapContent: string;
  editorType?: EditorType;
  contentEditorTypes?: EditorType[];
  selectedAlbumIds: string[];
  files: { id: string; file: File }[];
  /** 写入时直接记录的同步状态（默认 false；保存到云端后补齐本地记录时传 true） */
  cloudSynced?: boolean;
}): Promise<void> {
  const draftData: StoryDraftData = { id: STORY_DRAFT_KEY, ...data, editorType: data.editorType ?? 'tiptap', contentEditorTypes: data.contentEditorTypes ?? [data.editorType ?? 'tiptap'], savedAt: Date.now(), cloudSynced: data.cloudSynced ?? false };
  if (await saveNativeDraft(draftData as unknown as Record<string, unknown>)) return;
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      
      const request = store.put(draftData);

      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error('Failed to save draft to IndexedDB:', error);
    throw error;
  }
}

export async function getDraftFromDB(): Promise<StoryDraftData | undefined> {
  const native = await getNativeDraft<StoryDraftData>(STORY_DRAFT_KEY);
  if (native.available) return native.data;
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(STORY_DRAFT_KEY);

      request.onsuccess = () => resolve(normalizeStoredDraft(request.result));
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error('Failed to get draft from IndexedDB:', error);
    return undefined;
  }
}

export async function clearDraftFromDB(): Promise<void> {
  if (await deleteNativeDraft(STORY_DRAFT_KEY)) return;
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.delete(STORY_DRAFT_KEY);

      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error('Failed to clear draft from IndexedDB:', error);
  }
}

// ============ Blog Draft Functions ============

/**
 * Get the draft key for a blog
 * @param blogId - The original blog ID, or undefined for new blog
 */
function getBlogDraftKey(blogId?: string): string {
  return blogId ? `${BLOG_DRAFT_PREFIX}${blogId}` : `${BLOG_DRAFT_PREFIX}new`;
}

export function markBlogDraftSynced(blogId?: string, expectedSavedAt?: number): Promise<void> {
  return markDraftCloudSynced(getBlogDraftKey(blogId), expectedSavedAt);
}

export function rekeyBlogDraft(previousBlogId: string | undefined, blogId: string): Promise<void> {
  return rekeyDraft(getBlogDraftKey(previousBlogId), getBlogDraftKey(blogId), blogId, 'blogId');
}

/**
 * Save a blog draft to IndexedDB
 */
export async function saveBlogDraftToDB(data: {
  blogId?: string;
  title: string;
  editorType: EditorType;
  contentEditorTypes: EditorType[];
  tiptapContent: string;
  tiptapContentJson?: TiptapJsonContent | null;
  milkContent?: string | null;
  category: string;
  tags: string;
  isPublished: boolean;
  photoIds?: string[];
  photos?: BlogDraftData['photos'];
  /** 写入时直接记录的同步状态（默认 false；保存到云端后补齐本地记录时传 true） */
  cloudSynced?: boolean;
  /** 文章素材：字节已在文章文件夹里，这里只带指针（storedName）。 */
  files?: DraftFileEntry[];
}, writingAction?: WritingAction): Promise<void> {
  const draftData: BlogDraftData = {
    id: getBlogDraftKey(data.blogId), blogId: data.blogId, title: data.title, tiptapContent: data.tiptapContent,
    editorType: data.editorType, contentEditorTypes: data.contentEditorTypes,
    milkContent: data.milkContent,
    tiptapContentJson: data.tiptapContentJson, category: data.category, tags: data.tags, isPublished: data.isPublished, photoIds: data.photoIds, photos: data.photos, savedAt: Date.now(), cloudSynced: data.cloudSynced ?? false,
    ...(data.files ? { files: data.files } : {}),
  };
  if (await saveNativeDraft(draftData as unknown as Record<string, unknown>, writingAction)) return;
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      
      const request = store.put(draftData);

      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error('Failed to save blog draft to IndexedDB:', error);
    throw error;
  }
}

/**
 * Get a specific blog draft from IndexedDB
 */
export async function getBlogDraftFromDB(blogId?: string): Promise<BlogDraftData | undefined> {
  const native = await getNativeDraft<BlogDraftData>(getBlogDraftKey(blogId));
  if (native.available) return native.data;
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(getBlogDraftKey(blogId));

      request.onsuccess = () => resolve(normalizeStoredDraft(request.result));
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error('Failed to get blog draft from IndexedDB:', error);
    return undefined;
  }
}

/**
 * Get all blog drafts from IndexedDB
 */
export async function getAllBlogDraftsFromDB(): Promise<BlogDraftData[]> {
  const native = await listNativeDrafts<BlogDraftData>(BLOG_DRAFT_PREFIX);
  if (native.available) return native.data;
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.getAll();

      request.onsuccess = () => {
        const allDrafts = request.result as (StoryDraftData | BlogDraftData)[];
        // Filter only blog drafts (those with id starting with BLOG_DRAFT_PREFIX)
        const blogDrafts = allDrafts.filter(
          (d): d is BlogDraftData => d.id.startsWith(BLOG_DRAFT_PREFIX)
        );
        resolve(blogDrafts.map(normalizeStoredDraft));
      };
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error('Failed to get all blog drafts from IndexedDB:', error);
    return [];
  }
}

/**
 * Clear a specific blog draft from IndexedDB
 */
export async function clearBlogDraftFromDB(blogId?: string): Promise<void> {
  if (await deleteNativeDraft(getBlogDraftKey(blogId))) return;
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.delete(getBlogDraftKey(blogId));

      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error('Failed to clear blog draft from IndexedDB:', error);
  }
}

/**
 * Clear all blog drafts from IndexedDB
 */
export async function clearAllBlogDraftsFromDB(): Promise<void> {
  try {
    const drafts = await getAllBlogDraftsFromDB();
    for (const draft of drafts) {
      await clearBlogDraftFromDB(draft.blogId);
    }
  } catch (error) {
    console.error('Failed to clear all blog drafts from IndexedDB:', error);
  }
}

// ============ Story Editor Draft Functions (for StoriesTab) ============
export const STORY_EDITOR_DRAFT_PREFIX = 'story_editor_';

function getStoryEditorDraftKey(storyIdOrDraftId?: string): string {
  if (!storyIdOrDraftId) return `${STORY_EDITOR_DRAFT_PREFIX}new`;
  return storyIdOrDraftId.startsWith(STORY_EDITOR_DRAFT_PREFIX)
    ? storyIdOrDraftId
    : `${STORY_EDITOR_DRAFT_PREFIX}${storyIdOrDraftId}`;
}

export function markStoryEditorDraftSynced(storyIdOrDraftId?: string, expectedSavedAt?: number): Promise<void> {
  return markDraftCloudSynced(getStoryEditorDraftKey(storyIdOrDraftId), expectedSavedAt);
}

export function rekeyStoryEditorDraft(previousId: string | undefined, storyId: string): Promise<void> {
  return rekeyDraft(getStoryEditorDraftKey(previousId), getStoryEditorDraftKey(storyId), storyId, 'storyId');
}

async function getAllIndexedDraftRecords(): Promise<Array<StoryDraftData | StoryEditorDraftData | BlogDraftData>> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAll();
    request.onsuccess = () => { db.close(); resolve(request.result as Array<StoryDraftData | StoryEditorDraftData | BlogDraftData>); };
    request.onerror = () => { db.close(); reject(request.error); };
  });
}

async function deleteIndexedDraft(id: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).delete(id);
    request.onsuccess = () => { db.close(); resolve(); };
    request.onerror = () => { db.close(); reject(request.error); };
  });
}

export async function saveStoryEditorDraftToDB(data: {
  storyId?: string;
  draftId?: string;
  title: string;
  editorType: EditorType;
  contentEditorTypes: EditorType[];
  tiptapContent: string;
  tiptapContentJson?: TiptapJsonContent | null;
  milkContent?: string | null;
  isPublished: boolean;
  createdAt: string;
  /** 叙事日期（ISO）；缺省表示这篇老草稿还没有独立叙事日期，按 createdAt 处理。 */
  storyDate?: string;
  coverPhotoId?: string | null;
  coverCrop?: { x: number; y: number; width: number; height: number } | null;
  pendingCoverId?: string | null;
  photoIds: string[];
  files: DraftFileEntry[];
  /** 写入时直接记录的同步状态（默认 false；保存到云端后补齐本地记录时传 true） */
  cloudSynced?: boolean;
}, writingAction?: WritingAction): Promise<void> {
  const draftData: StoryEditorDraftData = {
    id: getStoryEditorDraftKey(data.storyId || data.draftId), storyId: data.storyId, title: data.title, tiptapContent: data.tiptapContent,
    editorType: data.editorType, contentEditorTypes: data.contentEditorTypes,
    milkContent: data.milkContent,
    tiptapContentJson: data.tiptapContentJson, isPublished: data.isPublished, createdAt: data.createdAt, storyDate: data.storyDate, coverPhotoId: data.coverPhotoId,
    coverCrop: data.coverCrop, pendingCoverId: data.pendingCoverId, photoIds: data.photoIds, savedAt: Date.now(), cloudSynced: data.cloudSynced ?? false, files: data.files,
  };
  if (await saveNativeDraft(draftData as unknown as Record<string, unknown>, writingAction)) return;
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      
      const request = store.put(draftData);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error('Failed to save story editor draft:', error);
    throw error;
  }
}

export async function getStoryEditorDraftFromDB(storyId?: string): Promise<StoryEditorDraftData | undefined> {
  const native = await getNativeDraft<StoryEditorDraftData>(getStoryEditorDraftKey(storyId));
  if (native.available) return native.data;
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(getStoryEditorDraftKey(storyId));

      request.onsuccess = () => resolve(normalizeStoredDraft(request.result));
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error('Failed to get story editor draft:', error);
    return undefined;
  }
}

export async function clearStoryEditorDraftFromDB(storyIdOrDraftId?: string): Promise<void> {
  if (await deleteNativeDraft(getStoryEditorDraftKey(storyIdOrDraftId))) return;
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.delete(getStoryEditorDraftKey(storyIdOrDraftId));

      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error('Failed to clear story editor draft:', error);
  }
}

/**
 * Get all story editor drafts from IndexedDB
 */
export async function getAllStoryEditorDraftsFromDB(): Promise<StoryEditorDraftData[]> {
  const native = await listNativeDrafts<StoryEditorDraftData>(STORY_EDITOR_DRAFT_PREFIX);
  if (native.available) return native.data;
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.getAll();

      request.onsuccess = () => {
        const allDrafts = request.result;
        const storyEditorDrafts = allDrafts.filter(
          (d): d is StoryEditorDraftData => d.id?.startsWith(STORY_EDITOR_DRAFT_PREFIX)
        );
        resolve(storyEditorDrafts.map(normalizeStoredDraft));
      };
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    console.error('Failed to get all story editor drafts:', error);
    return [];
  }
}

/**
 * Clear all story editor drafts from IndexedDB
 */
export async function clearAllStoryEditorDraftsFromDB(): Promise<void> {
  try {
    const drafts = await getAllStoryEditorDraftsFromDB();
    for (const draft of drafts) {
      await clearStoryEditorDraftFromDB(draft.id);
    }
  } catch (error) {
    console.error('Failed to clear all story editor drafts:', error);
  }
}

/**
 * Clear all drafts from IndexedDB
 */
export async function clearAllDraftsFromDB(): Promise<void> {
  await Promise.all([
    clearDraftFromDB(),
    clearAllBlogDraftsFromDB(),
    clearAllStoryEditorDraftsFromDB()
  ]);
}

// ============ Get All Drafts (for admin/logs display) ============

export interface AllDraftsData {
  storyDraft: StoryDraftData | null;
  blogDrafts: BlogDraftData[];
  storyEditorDrafts: StoryEditorDraftData[];
}

/**
 * Get all drafts (story + blog + story editor) for display in admin/logs
 */
export async function getAllDraftsFromDB(): Promise<AllDraftsData> {
  try {
    const [storyDraft, blogDrafts, storyEditorDrafts] = await Promise.all([
      getDraftFromDB(),
      getAllBlogDraftsFromDB(),
      getAllStoryEditorDraftsFromDB()
    ]);
    
    return {
      storyDraft: storyDraft || null,
      blogDrafts,
      storyEditorDrafts
    };
  } catch (error) {
    console.error('Failed to get all drafts from IndexedDB:', error);
    return {
      storyDraft: null,
      blogDrafts: [],
      storyEditorDrafts: []
    };
  }
}
