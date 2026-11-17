export function filterPersistableEditorAiImageReferences(images: readonly string[]): string[] {
  return images.flatMap((image) => {
    const normalized = image.trim()
    if (!normalized || normalized.toLowerCase().startsWith('data:image/')) return []
    return [normalized]
  })
}
