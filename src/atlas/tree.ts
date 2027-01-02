import { plainText, schema } from '../../shared/atlas-document'
import type { AtlasItem, AtlasSort } from '../../shared/atlas'

const names = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' })

export function atlasTree(items: AtlasItem[], sort: AtlasSort) {
  const byId = new Map(items.map(item => [item.id, item]))
  const children = new Map<string | null, AtlasItem[]>()
  function parents(item: AtlasItem) {
    const path: AtlasItem[] = []
    let parent = item.parentId && byId.get(item.parentId)
    while (parent) {
      path.push(parent)
      parent = parent.parentId && byId.get(parent.parentId)
    }
    return path.reverse()
  }
  function compare(a: AtlasItem, b: AtlasItem) {
    if (sort === 'title') return names.compare(a.title, b.title)
    if (sort === 'created') return b.createdAt.localeCompare(a.createdAt)
    if (sort === 'updated') return b.updatedAt.localeCompare(a.updatedAt)
    return a.position - b.position
  }
  const ordered = [...items].sort(compare)
  for (const item of ordered) {
    if (!children.has(item.parentId)) children.set(item.parentId, [])
    children.get(item.parentId)!.push(item)
  }
  return { byId, children, parents, ordered }
}

export type AtlasTree = ReturnType<typeof atlasTree>

export type DocumentMatch = [number, number] | { taskId: string }
export type BoardMatch = { cardId: string; match?: DocumentMatch } | { edgeId: string }
export type AtlasMatch = DocumentMatch | BoardMatch

type Hit = {
  item: AtlasItem
  key: string
  titleIndex: number
  index: number
  target?: AtlasMatch
  excerpt: { before: string; match: string; after: string } | null
}

export function findMatches(items: AtlasItem[], query: string) {
  const term = query.trim().toLowerCase()
  if (!term) return []
  const hits: Hit[] = []
  for (const item of items) {
    function add(content: string, part?: { cardId: string } | { edgeId: string }) {
      const titleIndex = part ? -1 : item.title.toLowerCase().indexOf(term)
      const index = content.toLowerCase().indexOf(term)
      if (titleIndex < 0 && index < 0) return
      const start = Math.max(0, index - 36)
      const end = index + term.length + 56
      const excerpt = index < 0 ? null : {
        before: (start ? '…' : '') + content.slice(start, index),
        match: content.slice(index, index + term.length),
        after: content.slice(index + term.length, end) + (end < content.length ? '…' : '')
      }
      const match: DocumentMatch | undefined = index >= 0 ? [index, index + term.length] : undefined
      const target = !part ? match : 'edgeId' in part ? part : { ...part, match }
      const key = item.id + (part ? 'edgeId' in part ? part.edgeId : part.cardId : '')
      hits.push({ item, titleIndex, index, excerpt, target, key })
    }
    add(item.content)
    if (!item.board) continue
    for (const card of item.board.cards) {
      if (card.kind === 'text') add(plainText(schema.nodeFromJSON(card.document.body)), { cardId: card.id })
      if (card.kind === 'image') add(card.name, { cardId: card.id })
    }
    for (const edge of item.board.edges) add(edge.label, { edgeId: edge.id })
  }
  return hits
}
