import type { AtlasBoard } from './atlas-board.js'
import type { AtlasDocument } from './atlas-document.js'
export const atlasKinds = ['folder', 'document', 'board'] as const
export const atlasSorts = ['manual', 'title', 'created', 'updated'] as const
export type AtlasKind = (typeof atlasKinds)[number]
export type AtlasSort = (typeof atlasSorts)[number]

export type AtlasItem = {
  id: string
  parentId: string | null
  kind: AtlasKind
  title: string
  content: string
  document?: AtlasDocument | null
  board?: AtlasBoard | null
  pinned: boolean
  position: number
  createdAt: string
  updatedAt: string
  revision: number
}

export type AtlasState = { items: AtlasItem[]; sort: AtlasSort }
export type AtlasAction =
  | { type: 'create'; kind: AtlasKind; parentId: string | null; title: string }
  | { type: 'rename'; id: string; title: string }
  | { type: 'duplicate' | 'delete'; id: string }
  | { type: 'pin'; id: string; pinned: boolean }
  | { type: 'move'; id: string; parentId: string | null; beforeId: string | null }
  | { type: 'sort'; sort: AtlasSort }
