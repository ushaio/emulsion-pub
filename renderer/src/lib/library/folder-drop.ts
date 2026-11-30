import type { DragEvent } from 'react'

export function canMoveFolderTo(source: string, destinationParent: string) {
  const currentParent = source.includes('/') ? source.slice(0, source.lastIndexOf('/')) : ''
  return source !== '' && destinationParent !== source
    && !destinationParent.startsWith(`${source}/`)
    && destinationParent !== currentParent
}

export function folderDropHandlers(destination: string, options: {
  folderType: string
  allowed: () => boolean
  sourceFolder: string | null
  highlight: (kind: 'assets' | 'folder', path: string | null) => void
  moveAssets: (ids: string[], destination: string) => void
  moveFolder: (source: string, destination: string) => void
  clear: () => void
}) {
  const assetsType = 'application/x-mo-gallery-asset-ids'
  const kind = (event: DragEvent) => event.dataTransfer.types.includes(assetsType) ? 'assets'
    : event.dataTransfer.types.includes(options.folderType) ? 'folder' : null
  const valid = (type: ReturnType<typeof kind>) => options.allowed() && (type === 'assets'
    || (type === 'folder' && options.sourceFolder !== null && canMoveFolderTo(options.sourceFolder, destination)))
  return {
    onDragEnter: (event: DragEvent) => {
      const type = kind(event)
      if (!type) return
      event.stopPropagation()
      options.highlight(type, valid(type) ? destination : null)
    },
    onDragOver: (event: DragEvent) => {
      const type = kind(event)
      if (!type) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = valid(type) ? 'move' : 'none'
      options.highlight(type, valid(type) ? destination : null)
    },
    onDragLeave: (event: DragEvent) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
      const type = kind(event)
      if (type) options.highlight(type, null)
    },
    onDrop: (event: DragEvent) => {
      const type = kind(event)
      if (!type) return
      event.preventDefault()
      event.stopPropagation()
      options.clear()
      if (!valid(type)) return
      if (type === 'folder') {
        const source = event.dataTransfer.getData(options.folderType)
        if (source === options.sourceFolder && canMoveFolderTo(source, destination)) options.moveFolder(source, destination)
        return
      }
      let ids: unknown
      try { ids = JSON.parse(event.dataTransfer.getData(assetsType)) } catch { return }
      if (Array.isArray(ids) && ids.length > 0 && ids.every(id => typeof id === 'string' && id !== '')) options.moveAssets([...new Set(ids)], destination)
    },
  }
}
