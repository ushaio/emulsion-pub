/**
 * What each local library schema version brings, keyed by the database
 * structure version the entry belongs to.
 *
 * The upgrade dialog lists the entries between the library's own version and the
 * version being upgraded to, so the user sees what the upgrade is for rather
 * than a bare version number — including the versions they skipped by jumping
 * from an old build.
 *
 * Write these for the person clicking 开始升级, not for whoever maintains the
 * migration: one short line per user-visible change, in the terms the UI
 * already uses. No table or column names, no status values.
 *
 * Add an entry for every `currentSchemaVersion` bump in
 * local_library/store.go. Use the schema version as the key, not the app
 * version: the dialog compares the schema version, and app releases that do not
 * touch the database must not appear here.
 */
export const localLibraryReleaseNotes: Record<number, string[]> = {
  16: ['支持把 BMP 识别为图片文件'],
  17: ['支持把 3FR 识别为图片文件'],
  18: ['修复大尺寸 RAW 照片无法显示预览的问题'],
  23: ['语义检索所用的编码器（模型）安装记录开始随资源库保存'],
  24: ['语义检索的向量开始存入资源库，同一张照片可以同时保留多套模型的结果'],
  25: ['图片、视频与音频改为按文件后缀识别：装好预览插件后，3FR 这类格式也能直接显示缩略图'],
  26: ['照片的拍摄地点可以直接显示地名，同一个坐标只会查询一次'],
  27: [
    '色彩分析改为按画面自身的色彩丰富度生成 3–7 个色块，不再固定 5 个',
    '已有照片会在升级后重新分析一次色卡，照片原文件不受影响',
  ],
}

/** Notes for the version being upgraded to, or an empty list when there are none. */
export function releaseNotesFor(version: number): string[] {
  return localLibraryReleaseNotes[version] ?? []
}

/**
 * Notes for every version the library is jumping over, oldest first. A user
 * coming from an old build skipped the intermediate versions' notes, so those
 * belong in the dialog too — that is the whole story of what they are getting.
 */
export function releaseNotesBetween(current: number, target: number): string[] {
  const notes: string[] = []
  for (let version = current + 1; version <= target; version += 1) {
    notes.push(...releaseNotesFor(version))
  }
  return notes
}
