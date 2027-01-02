export const priorities = { low: 'Низкий', medium: 'Средний', high: 'Высокий' }

export type AtlasTask = {
  id: string
  title: string
  description: string
  priority: keyof typeof priorities | null
  due: string | null
  completedAt: string | null
  children: AtlasTask[]
}

export type Checklist = {
  items: AtlasTask[]
  hideDone: boolean
  hideProgress: boolean
}

export function newTask(title: string): AtlasTask {
  // getRandomValues is also available on local HTTP connections.
  const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('')
  return { id, title, description: '', priority: null, due: null, completedAt: null, children: [] }
}

function validDay(day: string) {
  return typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day) && !day.startsWith('0000') &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day
}

// Task IDs are scoped to a document. Duplicating a document creates an independent set.
export function checkTasks(items: AtlasTask[], ids: Set<string>) {
  if (!Array.isArray(items)) throw new Error('Проверь список задач.')
  for (const task of items) {
    if (!task || typeof task.id !== 'string' || !/^[a-f0-9]{32}$/.test(task.id) || ids.has(task.id) ||
        typeof task.title !== 'string' || typeof task.description !== 'string' ||
        !(task.priority === null || (typeof task.priority === 'string' && Object.hasOwn(priorities, task.priority))) ||
        !(task.due === null || validDay(task.due)) ||
        !(task.completedAt === null || (typeof task.completedAt === 'string' &&
          Number.isFinite(Date.parse(task.completedAt)) && new Date(task.completedAt).toISOString() === task.completedAt)))
      throw new Error('Проверь свойства задачи.')
    ids.add(task.id)
    checkTasks(task.children, ids)
    if (task.children.length && !!task.completedAt !== task.children.every(child => child.completedAt))
      throw new Error('Статус задачи не совпадает с подзадачами.')
  }
}

export function flattenTasks(items: AtlasTask[]) {
  const rows: { task: AtlasTask; depth: number }[] = []
  function visit(tasks: AtlasTask[], depth: number) {
    for (const task of tasks) {
      rows.push({ task, depth })
      visit(task.children, depth + 1)
    }
  }
  visit(items, 0)
  return rows
}

export const taskText = (task: AtlasTask) => [task.title, task.description].filter(Boolean).join('\n')
export const checklistText = (items: AtlasTask[]) => flattenTasks(items).map(({ task }) => taskText(task)).join('\n')

export type Progress = { done: number; total: number }

export function taskProgress(items: AtlasTask[]): Progress {
  const result = { done: 0, total: 0 }
  for (const { task } of flattenTasks(items)) {
    if (task.children.length) continue
    result.total++
    if (task.completedAt) result.done++
  }
  return result
}

export const percent = ({ done, total }: Progress) => total ? Math.round(done * 100 / total) : 0

// Reconcile from the leaves up after every structural or status change. Keep an
// existing completion time when a different branch changes or a row is moved.
function reconcile(items: AtlasTask[], now: string): AtlasTask[] {
  return items.map(task => {
    if (!task.children.length) return task
    const children = reconcile(task.children, now)
    const completedAt = children.every(child => child.completedAt) ? task.completedAt ?? now : null
    return { ...task, children, completedAt }
  })
}

export function editTask(items: AtlasTask[], id: string, update: (task: AtlasTask) => AtlasTask | null,
  now = new Date().toISOString()) {
  function edit(tasks: AtlasTask[]): AtlasTask[] {
    return tasks.flatMap(task => {
      if (task.id === id) return update(task) ?? []
      return task.children.length ? { ...task, children: edit(task.children) } : task
    })
  }
  return reconcile(edit(items), now)
}

export function toggleTask(items: AtlasTask[], id: string, now = new Date().toISOString()) {
  function mark(task: AtlasTask, done: boolean): AtlasTask {
    return { ...task, completedAt: done ? task.completedAt ?? now : null,
      children: task.children.map(child => mark(child, done)) }
  }
  return editTask(items, id, task => mark(task, !task.completedAt), now)
}

export type TaskDrop = { id: string; where: 'before' | 'after' | 'inside' } | { where: 'end' }

// Move the entire subtree. Resolve the destination after removing the source, so
// dropping onto a descendant (or a missing target) cannot create a cycle or lose data.
export function moveTask(source: AtlasTask[], target: AtlasTask[], id: string, drop: TaskDrop) {
  const moving = flattenTasks(source).find(row => row.task.id === id)?.task
  if (!moving) return
  const rest = editTask(source, id, () => null)
  const destination = source === target ? rest : target
  let inserted = false
  function insert(tasks: AtlasTask[]): AtlasTask[] {
    if (drop.where === 'end') {
      inserted = true
      return [...tasks, moving!]
    }
    return tasks.flatMap(task => {
      if (task.id !== drop.id) return { ...task, children: insert(task.children) }
      inserted = true
      if (drop.where === 'inside') return { ...task, children: [...task.children, moving!] }
      return drop.where === 'before' ? [moving!, task] : [task, moving!]
    })
  }
  const next = insert(destination)
  if (inserted) return { source: rest, target: reconcile(next, new Date().toISOString()) }
}
