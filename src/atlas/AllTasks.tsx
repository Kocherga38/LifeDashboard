import { useScroll } from './session'
import { Fragment } from 'react'
import type { ReactNode } from 'react'
import { ArrowUpRight, ListChecks } from 'lucide-react'
import { PageIcon } from './Icons'
import type { AtlasTree } from './tree'
import { filterTasks, noFilters, overdue } from './tasks'
import type { TaskFilter, TaskRow } from './tasks'
import { TaskCheck, TaskMeta, useToday } from './TaskParts'

export function AllTasks({ rows, tree, filter, setFilter, toggle, open, busy, status }: {
  rows: TaskRow[]
  tree: AtlasTree
  filter: TaskFilter
  setFilter: (filter: TaskFilter) => void
  toggle: (row: TaskRow) => void
  open: (row: TaskRow) => void
  busy: boolean
  status: ReactNode
}) {
  const day = useToday()
  const scroll = useScroll('all-tasks')
  const matches = filterTasks(rows, tree, filter, day)
  const path = (row: TaskRow['item']) => [...tree.parents(row), row].map(item => item.title).join(' / ')
  const filtered = filter.folder || filter.status || filter.due
  return <div ref={scroll} className="atlas-page atlas-all-tasks">
    <div className="atlas-meta"><span>Atlas</span><span role="status">{status}</span></div>
    <div className="atlas-title"><h2>Все задачи</h2></div>
    <div className="atlas-filters">
      <label>Папка<select aria-label="Папка" value={filter.folder} onChange={e => setFilter({ ...filter, folder: e.target.value })}>
        <option value="">Все папки</option>
        {tree.ordered.filter(item => item.kind === 'folder').map(item =>
          <option value={item.id} key={item.id}>{path(item)}</option>)}
      </select></label>
      <label>Статус<select aria-label="Статус" value={filter.status} onChange={e => setFilter({ ...filter, status: e.target.value })}>
        <option value="">Все статусы</option>
        <option value="open">Невыполненные</option>
        <option value="done">Выполненные</option>
      </select></label>
      <label>Срок<select aria-label="Срок" value={filter.due} onChange={e => setFilter({ ...filter, due: e.target.value })}>
        <option value="">Любой срок</option>
        <option value="today">Сегодня</option>
        <option value="upcoming">Предстоящие</option>
        <option value="overdue">Просроченные</option>
        <option value="none">Без срока</option>
      </select></label>
      {filtered && <button className="mini" onClick={() => setFilter(noFilters)}>Сбросить</button>}
    </div>
    {!matches.length && <div className="atlas-task-empty"><ListChecks />
      {!rows.length ? <>
        <strong>Здесь появятся задачи из документов и досок</strong>
        <span>В документе или карточке выбери «Вставить» → «Чек-лист».</span>
      </> : <strong>Нет задач с такими фильтрами</strong>}
    </div>}
    {matches.map((row, i) => {
      const { item, task, depth } = row
      return <Fragment key={item.id + (row.cardId ?? '') + task.id}>
        {matches[i - 1]?.item !== item && <button className="mini atlas-task-path" onClick={() => open(row)}>
          <PageIcon item={item} />{path(item)}<ArrowUpRight />
        </button>}
        <div className="atlas-summary-row" data-done={!!task.completedAt} data-overdue={overdue(task, day)}
          style={{ paddingLeft: 8 + Math.min(depth, 8) * 20 }}>
          <TaskCheck task={task} disabled={busy} toggle={() => toggle(row)} />
          <button className="mini atlas-source" onClick={() => open(row)} title="Перейти к задаче в документе">
            <span className="atlas-summary-label"><span>{task.title || 'Без названия'}</span>
              {task.description && <small>{task.description}</small>}
            </span>
            <TaskMeta task={task} day={day} />
            <ArrowUpRight />
          </button>
        </div>
      </Fragment>
    })}
  </div>
}
