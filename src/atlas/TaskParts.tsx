import { useEffect, useState } from 'react'
import { CalendarDays, Check, Flag } from 'lucide-react'
import { priorities } from '../../shared/atlas-tasks'
import type { AtlasTask } from '../../shared/atlas-tasks'
import { today } from '../api'

export function useToday() {
  const [day, setDay] = useState(today)
  useEffect(() => {
    function refresh() { setDay(today()) }
    const timer = window.setInterval(refresh, 30000)
    window.addEventListener('focus', refresh)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [])
  return day
}

export function TaskCheck({ task, toggle, disabled }: { task: AtlasTask; toggle: () => void; disabled?: boolean }) {
  const label = task.children.length
    ? task.completedAt ? 'Снять отметки со всех подзадач' : 'Выполнить все подзадачи'
    : task.completedAt ? 'Снять отметку' : 'Отметить выполненной'
  const time = task.completedAt ? ' · Выполнено ' + new Date(task.completedAt).toLocaleString('ru-RU') : ''
  return <button className="icon-button atlas-check" role="checkbox" aria-checked={!!task.completedAt}
    aria-label={task.title || 'Без названия'} title={label + time}
    disabled={disabled} onClick={toggle}><Check /></button>
}

export function TaskMeta({ task, day }: { task: AtlasTask; day: string }) {
  const date = task.due?.split('-').reverse().join('.')
  return <>
    {task.priority && <span className="atlas-priority" data-priority={task.priority} title="Приоритет">
      <Flag />{priorities[task.priority]}
    </span>}
    {task.due && <time dateTime={task.due} title={date}>
      <CalendarDays />{day === task.due ? 'Сегодня' : date}
    </time>}
  </>
}
