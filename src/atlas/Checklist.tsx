import { useLayoutEffect, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { ChevronRight, Eye, EyeOff, GripVertical, ListChecks, Plus, Trash2, X } from 'lucide-react'
import { editTask, newTask, percent, priorities, taskProgress, toggleTask } from '../../shared/atlas-tasks'
import type { AtlasTask, Checklist, TaskDrop } from '../../shared/atlas-tasks'
import { TaskCheck, TaskMeta } from './TaskParts'
import { overdue } from './tasks'

type Props = {
  list: Checklist
  day: string
  editable: boolean
  target?: { taskId: string }
  update: (patch: Partial<Checklist>) => void
  remove: () => void
  drag: (id: string) => void
  drop: (to: TaskDrop) => void
}

const dragType = 'application/x-atlas-task'

function AddTask({ nested, add, close }: {
  nested?: boolean; add: (title: string) => void; close?: () => void
}) {
  const name = nested ? 'Добавить подзадачу' : 'Добавить задачу'
  const input = useRef<HTMLInputElement>(null)
  function submit() {
    const field = input.current!
    const title = field.value.trim()
    field.value = ''
    if (title) add(title)
  }
  return <form className="atlas-task-add" onSubmit={e => {
    e.preventDefault()
    submit()
    input.current?.focus()
  }}>
    <button className="icon-button" title={name} aria-label={name} onMouseDown={e => e.preventDefault()}><Plus /></button>
    <input ref={input} autoFocus={nested} aria-label={name} placeholder={name} onBlur={submit}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.currentTarget.value = ''
          e.currentTarget.blur()
          close?.()
        }
      }} />
    <small>Enter</small>
    {close && <button className="icon-button" type="button" aria-label="Закрыть ввод подзадач" onClick={close}><X /></button>}
  </form>
}

function Details({ task, change, remove }: {
  task: AtlasTask; change: (patch: Partial<AtlasTask>) => void; remove: () => void
}) {
  return <div className="atlas-details">
    <label>Описание<textarea rows={2} placeholder="Подробнее о задаче" value={task.description}
      onChange={e => change({ description: e.target.value })} /></label>
    <label>Приоритет<select aria-label="Приоритет" value={task.priority ?? ''}
      onChange={e => change({ priority: (e.target.value || null) as AtlasTask['priority'] })}>
      <option value="">Без приоритета</option>
      {Object.entries(priorities).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select></label>
    <label>Срок<input type="date" aria-label="Срок" min="0001-01-01" max="9999-12-31" value={task.due ?? ''}
      onChange={e => { if (e.target.validity.valid) change({ due: e.target.value || null }) }} /></label>
    <button className="icon-button negative" title="Удалить задачу" aria-label="Удалить задачу" onClick={remove}>
      <Trash2 />
    </button>
    {task.completedAt && <small>Выполнено {new Date(task.completedAt).toLocaleString('ru-RU')}</small>}
  </div>
}

export function ChecklistBlock({ list, day, editable, update, remove, target, drag, drop }: Props) {
  const { items, hideDone, hideProgress } = list
  const [detail, setDetail] = useState<string>()
  const [adding, setAdding] = useState<string>()
  const [destination, setDestination] = useState<TaskDrop>()
  const [revealed, setRevealed] = useState(false)
  const host = useRef<HTMLDivElement>(null)
  const count = taskProgress(items)
  const complete = count.total > 0 && count.done === count.total
  const hidden = hideDone && !revealed

  useLayoutEffect(() => {
    setRevealed(!!target)
    if (!target) return
    const frame = requestAnimationFrame(() => {
      const row = host.current?.querySelector<HTMLElement>('[data-task-id="' + target.taskId + '"]')
      if (!row) return
      for (let el = row.parentElement; el; el = el.parentElement) {
        if (el instanceof HTMLDetailsElement) el.open = true
      }
      row.focus({ preventScroll: true })
      row.scrollIntoView({ block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
  }, [target])

  function dropZone(id?: string) {
    function place(e: DragEvent): TaskDrop {
      if (!id) return { where: 'end' }
      const rect = e.currentTarget.getBoundingClientRect()
      const part = (e.clientY - rect.top) / rect.height
      return { id, where: part < .32 ? 'before' : part > .68 ? 'after' : 'inside' }
    }
    return {
      'data-drop': (destination && ('id' in destination ? destination.id : undefined) === id) ? destination.where : undefined,
      onDragOver(e: DragEvent) {
        if (!editable || !e.dataTransfer.types.includes(dragType)) return
        e.preventDefault()
        setDestination(place(e))
      },
      onDragLeave() { setDestination(undefined) },
      onDrop(e: DragEvent) {
        if (!editable || !e.dataTransfer.types.includes(dragType)) return
        e.preventDefault()
        setDestination(undefined)
        drop(place(e))
      }
    }
  }

  function renderTasks(tasks: AtlasTask[]) {
    return tasks.map(task => {
      const { id, title, children, completedAt } = task
      if (hidden && completedAt) return null
      const expanded = editable && detail === id
      function change(patch: Partial<AtlasTask>) {
        update({ items: editTask(items, id, row => ({ ...row, ...patch })) })
      }
      return <div key={id} className="atlas-task-branch">
        <div className="atlas-task-line" tabIndex={-1} data-task-id={id} data-done={!!completedAt}
          data-overdue={overdue(task, day)} {...dropZone(id)}>
          {editable && <span className="atlas-task-grip" draggable title="Перетащи задачу за точки"
            onDragStart={e => {
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData(dragType, id)
              drag(id)
            }} onDragEnd={() => setDestination(undefined)}><GripVertical /></span>}
          <TaskCheck task={task} disabled={!editable} toggle={() => update({ items: toggleTask(items, id) })} />
          <div className="atlas-task-body">
            {editable ? <div className="atlas-task-title" data-value={title + ' '}>
              <textarea rows={1} aria-label="Название задачи" placeholder="Название задачи" value={title}
                onChange={e => change({ title: e.target.value })}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    e.currentTarget.blur()
                  }
                }} />
            </div> : <span className="atlas-task-title">{title || 'Без названия'}</span>}
            {!expanded && task.description && <small>{task.description}</small>}
          </div>
          {!expanded && <TaskMeta task={task} day={day} />}
          {editable && <>
            <button className="icon-button" aria-label="Добавить подзадачу" title="Добавить подзадачу"
              onClick={() => setAdding(adding === id ? undefined : id)}><Plus /></button>
            <button className="icon-button" aria-label="Описание, приоритет и срок" title="Описание, приоритет и срок"
              aria-expanded={expanded} onClick={() => setDetail(expanded ? undefined : id)}><ChevronRight /></button>
          </>}
        </div>
        {expanded && <Details task={task} change={change} remove={() => {
          if (confirm(children.length ? 'Удалить задачу и все её подзадачи?' : 'Удалить задачу?'))
            update({ items: editTask(items, id, () => null) })
        }} />}
        {(children.length > 0 || (editable && adding === id)) && <div className="atlas-subtasks">
          {renderTasks(children)}
          {editable && adding === id && <AddTask nested close={() => setAdding(undefined)}
            add={text => change({ children: [...children, newTask(text)] })} />}
        </div>}
      </div>
    })
  }

  return <div ref={host} className="atlas-checklist" data-complete={complete}>
    <div className="atlas-list-head">
      <strong><ListChecks />Чек-лист</strong>
      {!hideProgress && count.total > 0 && <span>{count.done} из {count.total} · {percent(count)}%</span>}
      <div>
        {editable && <>
          <button className="mini" onClick={() => update({ hideProgress: !hideProgress })}>
            {hideProgress ? 'Показать прогресс' : 'Скрыть прогресс'}
          </button>
          <button className="mini" onClick={() => {
            setRevealed(false)
            update({ hideDone: !hidden })
          }}>{hidden ? <Eye /> : <EyeOff />}{hidden ? 'Показать выполненные' : 'Скрыть выполненные'}</button>
          <button className="icon-button" aria-label="Удалить чек-лист" title="Удалить чек-лист"
            onClick={() => { if (!items.length || confirm('Удалить чек-лист со всеми задачами?')) remove() }}><Trash2 /></button>
        </>}
      </div>
    </div>
    {!hideProgress && count.total > 0 && <div className="atlas-task-track" role="progressbar"
      aria-label="Прогресс списка" aria-valuenow={percent(count)}>
      <div style={{ width: percent(count) + '%' }} />
    </div>}
    {editable && !items.length && <small className="atlas-task-tip">Введи задачу и нажми Enter. Кнопка «+» справа от задачи добавит подзадачу.</small>}
    {renderTasks(items)}
    {hidden && complete && <small>Все задачи выполнены</small>}
    {editable && <div {...dropZone()}><AddTask add={title => update({ items: [...items, newTask(title)] })} /></div>}
  </div>
}
