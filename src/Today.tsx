import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CalendarDays, ArrowUpRight, ArrowRight, RefreshCw, ListChecks, CircleCheckBig, Wallet,
  Moon, Scale, Layers, Dumbbell, BookOpen, BriefcaseBusiness, Plus, Sparkles, Check, X,
  ClipboardCheck, CalendarCheck, type LucideIcon
} from 'lucide-react'
import { api, money, today } from './api'
import GoalSpotlight from './GoalSpotlight'
import QuickAdd, { type QuickKind } from './QuickAdd'
import type { MonthlyGoal, PersonalGoal } from './goalTypes'
import './overview.css'

type Task = { id: string; title: string; date: string; occurrenceDate?: string; completed: boolean; failed: boolean; color: string }
type Habit = { id: string; name: string }
type Mark = { habitId: string; date: string }
type Flashcard = { id: string; dueDate: string }
type Expense = { id: string; amount: number; type: 'expense' | 'income'; date: string }
type Entry = Record<string, any> & { id: string; date?: string }
type Diary = { id: string; date: string; title: string; content: string }
type Nav = 'weekly' | 'agent' | 'sleep' | 'calendar' | 'habits' | 'flashcards' | 'diary' | 'operations' | 'shifts' | 'weights' | 'workouts' | 'goals'

function Completion({ done, total }: { done: number; total: number }) {
  if (!total) return null
  const percent = Math.round(done / total * 100) + '%'
  return <div className="day-completion"><span><span style={{ width: percent }}/></span>{percent}</div>
}

export default function Today({ onNavigate }: { onNavigate: (tab: Nav) => void }) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const clock = window.setInterval(() => setNow(new Date()), 60000)
    return () => window.clearInterval(clock)
  }, [])
  const date = today()
  const [quick, setQuick] = useState<QuickKind>()
  const [loading, setLoading] = useState(true)
  const [sleep, setSleep] = useState<{ wokeAt: string; durationMinutes: number }[]>([])
  const [habitName, setHabitName] = useState('')
  const [addingHabit, setAddingHabit] = useState(false)
  const [habitBusy, setHabitBusy] = useState(false)
  const [tasks, setTasks] = useState<Task[]>([])
  const statusLocks = useRef(new Set<string>())
  const [updatingTasks, setUpdatingTasks] = useState(new Set<string>())
  const [habits, setHabits] = useState<Habit[]>([])
  const [marks, setMarks] = useState<Mark[]>([])
  const [cards, setCards] = useState<Flashcard[]>([])
  const [expenses, setExpenses] = useState<Expense[]>([])
  const [shifts, setShifts] = useState<Entry[]>([])
  const [weights, setWeights] = useState<Entry[]>([])
  const [workouts, setWorkouts] = useState<Entry[]>([])
  const [diary, setDiary] = useState<Diary[]>([])
  const [goals, setGoals] = useState<PersonalGoal[]>([])
  const [monthlyGoals, setMonthlyGoals] = useState<MonthlyGoal[]>([])
  const [goalsLoaded, setGoalsLoaded] = useState(false)
  const [error, setError] = useState('')

  const load = async () => {
    setError('')
    setLoading(true)
    try {
      const [t, h, m, c, e, s, w, wo, d, g, mg, nights] = await Promise.all([
        api<Task[]>(`/api/tasks?from=${date}&to=${date}`),
        api<Habit[]>('/api/habits'),
        api<Mark[]>(`/api/habit-marks?from=${date}&to=${date}`),
        api<Flashcard[]>('/api/flashcards'),
        api<Expense[]>('/api/expenses'),
        api<Entry[]>('/api/journal/shifts'),
        api<Entry[]>('/api/journal/weights'),
        api<Entry[]>('/api/journal/workouts'),
        api<Diary[]>('/api/diary'),
        api<PersonalGoal[]>('/api/personal-goals'),
        api<MonthlyGoal[]>(`/api/monthly-goals?month=${date.slice(0, 7)}`),
        api<{ wokeAt: string; durationMinutes: number }[]>('/api/sleep')
      ])
      setTasks(t); setHabits(h); setMarks(m); setCards(c); setExpenses(e); setShifts(s); setWeights(w); setWorkouts(wo); setDiary(d); setGoals(g); setMonthlyGoals(mg); setSleep(nights)
    } catch (e) { setError((e as Error).message) }
    finally { setGoalsLoaded(true); setLoading(false) }
  }

  useEffect(() => { load() }, [date])

  const marked = useMemo(() => new Set(marks.map((m) => m.habitId)), [marks])
  const completedTasks = tasks.filter((t) => t.completed).length
  const failedTasks = tasks.filter((t) => t.failed).length
  const dueCards = cards.filter((c) => c.dueDate <= date).length
  const todayOps = expenses.filter((x) => x.date === date)
  const spent = todayOps.filter((x) => x.type === 'expense').reduce((s, x) => s + Number(x.amount), 0)
  const earned = todayOps.filter((x) => x.type === 'income').reduce((s, x) => s + Number(x.amount), 0)
  const todayShift = shifts.filter((x) => x.date === date)
  const todayWorkout = workouts.filter((x) => x.date === date)
  const todayWeight = weights.find((x) => x.date === date)
  const todayDiary = diary.filter((x) => x.date === date)

  const taskKey = (task: Task) => `${task.id}:${task.occurrenceDate ?? task.date}`
  const setOutcome = async (task: Task, completed: boolean, failed: boolean) => {
    const key = taskKey(task)
    if (statusLocks.current.has(key)) return
    statusLocks.current.add(key)
    setUpdatingTasks(new Set(statusLocks.current))
    setError('')
    setTasks((xs) => xs.map((x) => taskKey(x) === key ? { ...x, completed, failed } : x))
    try {
      const saved = await api<Task>(`/api/tasks/${task.id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ completed, failed, date: task.date, occurrenceDate: task.occurrenceDate })
      })
      setTasks((xs) => xs.map((x) => taskKey(x) === key ? saved : x))
    } catch (e) {
      setTasks((xs) => xs.map((x) => taskKey(x) === key ? task : x))
      setError((e as Error).message)
    } finally {
      statusLocks.current.delete(key)
      setUpdatingTasks(new Set(statusLocks.current))
    }
  }

  const toggleHabit = async (habit: Habit) => {
    if (habitBusy) return
    setHabitBusy(true)
    try {
      await api(`/api/habits/${habit.id}/toggle`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date })
      })
      setMarks((xs) => marked.has(habit.id) ? xs.filter((x) => x.habitId !== habit.id) : [...xs, { habitId: habit.id, date }])
    } catch (e) { setError((e as Error).message) }
    finally { setHabitBusy(false) }
  }

  async function createHabit() {
    if (!habitName.trim() || habitBusy) return
    setHabitBusy(true)
    try {
      await api('/api/habits', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: habitName.trim() }) })
      setHabitName('')
      setAddingHabit(false)
      await load()
    } catch (e) { setError((e as Error).message) }
    finally { setHabitBusy(false) }
  }

  const hour = now.getHours()
  const greeting = hour < 5 ? 'Доброй ночи' : hour < 12 ? 'Доброе утро' : hour < 18 ? 'Добрый день' : 'Добрый вечер'
  const dateLabel = now.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' })
  const minutes = sleep.filter(x => x.wokeAt.startsWith(date)).reduce((sum, x) => sum + x.durationMinutes, 0)
  const metrics: { target: Nav; label: string; icon: LucideIcon; tone: string; value: string | number; unit?: string }[] = [
    { target: 'calendar', label: 'Задачи', icon: ListChecks, tone: 'mint', value: completedTasks, unit: '/ ' + tasks.length },
    { target: 'habits', label: 'Трекер', icon: CircleCheckBig, tone: 'blue', value: marked.size, unit: '/ ' + habits.length },
    { target: 'operations', label: 'Расходы', icon: Wallet, tone: 'peach', value: spent.toLocaleString('ru-RU', { maximumFractionDigits: 2 }), unit: '₽' },
    { target: 'sleep', label: 'Сон', icon: Moon, tone: 'lilac', value: minutes ? Math.floor(minutes / 60) + ' ч ' + minutes % 60 : '—', unit: minutes ? 'мин' : '' }
  ]
  const extras: {target: Nav; title: string; icon: LucideIcon; value: string}[] = [
    {target: 'weights', title: 'Вес', icon: Scale, value: todayWeight ? Number(todayWeight.weight).toLocaleString('ru-RU') + ' кг' : '—'},
    {target: 'workouts', title: 'Упражнения', icon: Dumbbell, value: String(todayWorkout.length)},
    {target: 'shifts', title: todayShift.map(x => x.name).filter(Boolean).join(', ') || 'Смены', icon: BriefcaseBusiness, value: todayShift.length ? todayShift.reduce((s, x) => s + Number(x.hours || 0), 0).toLocaleString('ru-RU') + ' ч' : '—'},
    {target: 'operations', title: 'Доходы', icon: Wallet, value: money(earned)},
    {target: 'flashcards', title: 'К повторению', icon: Layers, value: String(dueCards)},
    {target: 'diary', title: 'Записи в дневнике', icon: BookOpen, value: String(todayDiary.length)}
  ]

  return <main className="overview-page">
    <section className="landscape" aria-labelledby="today-title">
      <time dateTime={date}><CalendarDays size={17}/><span>{dateLabel}</span></time>
      <h1 id="today-title">{greeting}!</h1>
      <div className="day-actions">
        <button onClick={() => setQuick('expense')}><Plus size={19}/>Быстрая запись</button>
        <button className="secondary" onClick={() => onNavigate('agent')}><Sparkles size={17}/>Ассистент</button>
      </div>
    </section>
    {quick && <QuickAdd initialKind={quick} onSaved={() => void load()} onClose={() => setQuick(undefined)}/>}
    {error && <div className="message error" role="alert">{error}</div>}
    <div className="day-heading">
      <h2>Сводка за день</h2>
      <button className="icon-button reload-day" onClick={load} title="Обновить данные" aria-label="Обновить данные" disabled={loading}>
        <RefreshCw size={16}/>
      </button>
      <button className="link-button" onClick={() => onNavigate('weekly')}>Обзор недели <ArrowRight size={16}/></button>
    </div>
    <div className="day-metrics">
      {metrics.map(({target, label, value, icon: Icon, tone, unit}) =>
        <button key={target} className={'secondary day-stat ' + tone} onClick={() => onNavigate(target)}>
          <span className="stat-label"><span className="stat-symbol"><Icon size={19}/></span>{label}</span>
          <ArrowUpRight size={16} className="stat-arrow"/>
          <strong>{goalsLoaded ? value : '…'} {goalsLoaded && <small>{unit}</small>}</strong>
        </button>)}
    </div>
    <div className="day-panels">
      <article className="card day-panel mint">
        <div className="day-panel-head"><ListChecks/><h2>Задачи на сегодня</h2>
          <button className="icon-button" title="Открыть календарь" aria-label="Открыть календарь" onClick={() => onNavigate('calendar')}><ArrowUpRight/></button></div>
        <Completion done={completedTasks} total={tasks.length}/>
        {failedTasks > 0 && <p className="task-outcome">Не выполнено · {failedTasks}</p>}
        {tasks.length ? <div className="day-list">{tasks.map(task =>
          <div className={`today-task color-${task.color ?? 'default'} ${task.completed ? 'done' : task.failed ? 'failed' : ''}`} key={taskKey(task)}>
            <label className="today-task-check"><input type="checkbox" checked={task.completed} disabled={updatingTasks.has(taskKey(task))} onChange={() => void setOutcome(task, !task.completed, false)} />
              <span className="today-task-copy"><span>{task.title}</span>{task.failed && <small className="task-outcome">Не выполнена</small>}</span>
            </label>
            <button className="task-fail" disabled={updatingTasks.has(taskKey(task))} aria-pressed={task.failed} onClick={() => void setOutcome(task, false, !task.failed)} aria-label={`${task.failed ? 'Вернуть в план' : 'Отметить как не выполненную'}: ${task.title}`} title={task.failed ? 'Вернуть в план' : 'Не выполнена'}><X size={15}/></button>
          </div>)}</div> : <div className="day-empty">
            <span><ClipboardCheck size={32}/></span>На сегодня задач нет
          </div>}
        <button className="link-button day-add" onClick={() => setQuick('task')}><Plus size={17}/>Добавить задачу</button>
      </article>
      <article className="card day-panel blue">
        <div className="day-panel-head"><CircleCheckBig/><h2>Трекер</h2>
          <button className="icon-button" title="Весь трекер" aria-label="Весь трекер" onClick={() => onNavigate('habits')}><ArrowUpRight/></button></div>
        <Completion done={marked.size} total={habits.length}/>
        {habits.length ? <div className="day-list">{habits.map(h =>
          <button key={h.id} className="secondary day-habit" aria-pressed={marked.has(h.id)} disabled={habitBusy} onClick={() => toggleHabit(h)}>
            <span>{marked.has(h.id) && <Check size={15}/>}</span>{h.name}</button>)}</div>
          : !addingHabit && <div className="day-empty"><span><CalendarCheck size={31}/></span>Пока нет привычек</div>}
        {addingHabit ? <form className="day-new-habit" onSubmit={event => { event.preventDefault(); void createHabit() }}>
          <input autoFocus aria-label="Новое действие" placeholder="Например, чтение" required value={habitName} onChange={event => setHabitName(event.target.value)} />
          <button aria-label="Сохранить действие" disabled={habitBusy || !habitName.trim()}><Check size={18}/></button>
          <button type="button" className="icon-button" aria-label="Отменить" onClick={() => setAddingHabit(false)}><X size={18}/></button>
        </form> : <button className="link-button day-add" onClick={() => setAddingHabit(true)}><Plus size={17}/>Добавить привычку</button>}
      </article>
    </div>
    {goalsLoaded && <GoalSpotlight goals={goals} monthlyGoals={monthlyGoals} month={date.slice(0, 7)} reference={date} onNavigate={() => onNavigate('goals')} />}
    <div className="day-extras">
      {extras.map(({target, title, icon: Icon, value}) =>
        <button key={target} className="secondary day-extra" onClick={() => onNavigate(target)}><Icon size={18}/><span>{title}</span><b>{value}</b></button>)}
    </div>
  </main>
}
