import { EditorState } from 'prosemirror-state'
import type { AtlasItem } from '../../shared/atlas'
import { schema } from '../../shared/atlas-document'
import type { AtlasDocument } from '../../shared/atlas-document'
import { flattenTasks, taskProgress, toggleTask } from '../../shared/atlas-tasks'
import type { AtlasTask, Progress } from '../../shared/atlas-tasks'
import type { AtlasTree } from './tree'

type Entry = { pos: number; task: AtlasTask; depth: number }
export type TaskRow = Entry & { item: AtlasItem; document: AtlasDocument; cardId?: string }
export type TaskFilter = { folder: string; status: string; due: string }
export const noFilters: TaskFilter = { folder: '', status: '', due: '' }

function collect(document: AtlasDocument) {
  const rows: Entry[] = []
  const progress = { done: 0, total: 0 }
  schema.nodeFromJSON(document.body).descendants((node, pos) => {
    if (node.type !== schema.nodes.checklist) return
    const items: AtlasTask[] = node.attrs.items
    for (const row of flattenTasks(items)) rows.push({ ...row, pos })
    const count = taskProgress(items)
    progress.done += count.done
    progress.total += count.total
  })
  return { rows, progress }
}

// Typing in one page should not reparse the bodies of all other pages.
const cached = new WeakMap<AtlasDocument, ReturnType<typeof collect>>()
export function indexTasks(tree: AtlasTree) {
  const rows: TaskRow[] = []
  const progress = new Map<string, Progress>()
  function add(item: AtlasItem, document: AtlasDocument, cardId?: string) {
    const entry = cached.get(document) ?? collect(document)
    cached.set(document, entry)
    if (!entry.progress.total) return
    for (const row of entry.rows) rows.push({ ...row, item, document, cardId })
    for (const ancestor of [...tree.parents(item), item]) {
      const current = progress.get(ancestor.id) ?? { done: 0, total: 0 }
      current.done += entry.progress.done
      current.total += entry.progress.total
      progress.set(ancestor.id, current)
    }
  }
  for (const item of tree.ordered) {
    if (item.kind === 'document' && item.document) add(item, item.document)
    // Linked views have no tasks of their own. Count each source only in its folder.
    if (item.kind === 'board') for (const card of item.board?.cards ?? []) {
      if (card.kind === 'text') add(item, card.document, card.id)
    }
  }
  return { rows, progress }
}

export function overdue(task: AtlasTask, today: string) {
  return !task.completedAt && !!task.due && task.due < today
}

export function filterTasks(rows: TaskRow[], tree: AtlasTree, filter: TaskFilter, today: string) {
  return rows.filter(({ task, item }) => {
    if (filter.folder && !tree.parents(item).some(folder => folder.id === filter.folder)) return false
    if (filter.status && (filter.status === 'done') !== !!task.completedAt) return false
    switch (filter.due) {
      case 'today': return task.due === today
      case 'upcoming': return !!task.due && task.due > today
      case 'overdue': return overdue(task, today)
      case 'none': return !task.due
      default: return true
    }
  })
}

export function toggleFromSummary({ document, task, pos }: TaskRow) {
  const doc = schema.nodeFromJSON(document.body)
  const list = doc.nodeAt(pos)!
  const items = toggleTask(list.attrs.items, task.id)
  return EditorState.create({ doc }).tr.setNodeMarkup(pos, undefined, { ...list.attrs, items }).doc
}
