import type { AtlasItem } from './atlas.js'

export type Entry = Pick<AtlasItem, 'id' | 'parentId' | 'kind' | 'title' | 'document' | 'board'> &
  Partial<Pick<AtlasItem, 'createdAt' | 'updatedAt'>>
export type ImportBatch = {
  entries: Entry[]
  files: { id: string; name: string; data: string }[]
}

export const importType = 'application/vnd.trellis.atlas+json'
export const batchLimit = 128 * 1024 * 1024

// Inspect signatures both during local preview and at the server boundary.
// Arbitrary HTML and SVG are downloads, never inline pages.
export function detect(bytes: Uint8Array) {
  const head = String.fromCharCode(...bytes.subarray(0, 12))
  if (head.startsWith('%PDF-')) return 'application/pdf'
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (/^GIF8[79]a/.test(head)) return 'image/gif'
  if (head.startsWith('RIFF') && head.endsWith('WEBP')) return 'image/webp'
  if (head.slice(4) === 'ftypavif') return 'image/avif'
  return 'application/octet-stream'
}

export function assetKind(mime: string) {
  return mime.startsWith('image/') ? 'image' : mime === 'application/pdf' ? 'pdf' : 'file'
}
