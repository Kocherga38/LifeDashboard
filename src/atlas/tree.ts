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

export function findMatches(items: AtlasItem[], query: string) {
  const term = query.trim().toLowerCase()
  if (!term) return []
  return items.flatMap(item => {
    const titleIndex = item.title.toLowerCase().indexOf(term)
    const index = item.content.toLowerCase().indexOf(term)
    if (titleIndex < 0 && index < 0) return []
    const start = Math.max(0, index - 36)
    const end = index + term.length + 56
    const excerpt = index < 0 ? null : {
      before: (start ? '…' : '') + item.content.slice(start, index),
      match: item.content.slice(index, index + term.length),
      after: item.content.slice(index + term.length, end) + (end < item.content.length ? '…' : '')
    }
    return [{ item, titleIndex, index, excerpt }]
  })
}
