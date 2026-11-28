export function currentLocalAssetPreviewUrl(assetId: string, previewUrl: string): string {
  const url = new URL(previewUrl, 'http://local-library')
  const match = url.pathname.match(/^\/__local-library\/(thumbnail|preview)(?:-current)?\/([^/]+)$/)
  const libraryId = url.searchParams.get('library')
  if (!previewUrl.startsWith('/__local-library/') || !match || decodeURIComponent(match[2]) !== assetId || !libraryId) {
    throw new Error('本地素材预览缺少有效的资源库或资产标识')
  }
  return `/__local-library/${match[1]}-current/${encodeURIComponent(assetId)}?library=${encodeURIComponent(libraryId)}`
}
