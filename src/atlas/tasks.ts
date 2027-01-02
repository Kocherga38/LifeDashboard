import { EditorState } from 'prosemirror-state'
import type { AtlasItem } from '../../shared/atlas'
import { schema } from '../../shared/atlas-document'
import type { AtlasDocument } from '../../shared/atlas-document'
import { flattenTasks, taskProgress, toggleTask } from '../../shared/atlas-tasks'
import type { AtlasTask, Progress } from '../../shared/atlas-tasks'
import type { AtlasTree } from './tree'

export type TaskRow = { item: AtlasItem; pos: number; task: AtlasTask; depth: number }
export type TaskFilter = { folder: string; status: string; due: string }
export const noFilters: TaskFilter = { folder: '', status: '', due: '' }

function collect(document: AtlasDocument) {
  const rows: Omit<TaskRow, 'item'>[] = []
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
  for (const item of tree.ordered) {
    if (item.kind !== 'document' || !item.document) continue
    const entry = cached.get(item.document) ?? collect(item.document)
    cached.set(item.document, entry)
    if (!entry.progress.total) continue
    for (const row of entry.rows) rows.push({ ...row, item })
    for (const ancestor of [...tree.parents(item), item]) {
      const current = progress.get(ancestor.id) ?? { done: 0, total: 0 }
      current.done += entry.progress.done
      current.total += entry.progress.total
      progress.set(ancestor.id, current)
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

export function toggleFromSummary({ item, task, pos }: TaskRow) {
  const doc = schema.nodeFromJSON(item.document!.body)
  const list = doc.nodeAt(pos)!
  const items = toggleTask(list.attrs.items, task.id)
  return EditorState.create({ doc }).tr.setNodeMarkup(pos, undefined, { ...list.attrs, items }).doc
}
