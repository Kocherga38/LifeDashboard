import { Fragment, lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import {
  Sun, Sparkles, ChartNoAxesColumn, Target, Wallet, ChartPie, CalendarDays, StickyNote,
  BookOpen, Layers, CircleCheckBig, WashingMachine, Package, BriefcaseBusiness, Scale,
  Moon, Ruler, Utensils, Apple, Dumbbell, Database, LockKeyhole, Search, SlidersHorizontal,
  Menu, X, PanelLeftClose, PanelLeftOpen, GripVertical, Check, ChevronRight, ArrowUp, ArrowDown,
  type LucideIcon
} from 'lucide-react'
import Operations from './Operations'
import DataPage from './DataPage'
import Calendar from './Calendar'
import Notes from './Notes'
import Diary from './Diary'
import PrivateVault from './PrivateVault'
import Flashcards from './Flashcards'
import Habits from './Habits'
import Laundry from './Laundry'
import Supplies from './Supplies'
import Sleep from './Sleep'
import Today from './Today'
import WeeklyReview from './WeeklyReview'
import Goals from './Goals'
import ErrorBoundary from './ErrorBoundary'
import { api, today } from './api'
import type { Kind } from '../shared/journals'
import './analytics.css'
import './private-vault.css'
import './journals.css'
const Agent = lazy(() => import('./Agent'))
const Analytics = lazy(() => import('./Analytics'))
const Journal = lazy(() => import('./Journal'))
type Tab = 'agent' | 'today' | 'weekly' | 'goals' | 'operations' | 'analytics' | 'calendar' | 'notes' | 'diary' | 'flashcards' | 'habits' | 'laundry' | 'supplies' | 'sleep' | 'data' | 'private' | Kind
type TabItem = { key: Tab; label: string; icon: LucideIcon; group?: string }
const tabs: TabItem[] = [
  { key: 'today', label: 'Сегодня', icon: Sun, group: 'Главное' },
  { key: 'agent', label: 'Ассистент', icon: Sparkles },
  { key: 'calendar', label: 'Календарь', icon: CalendarDays },
  { key: 'weekly', label: 'Обзор недели', icon: ChartNoAxesColumn },
  { key: 'goals', label: 'Цели', icon: Target },
  { key: 'habits', label: 'Трекер', icon: CircleCheckBig },
  { key: 'notes', label: 'Заметки', icon: StickyNote, group: 'Личное' },
  { key: 'diary', label: 'Дневник', icon: BookOpen },
  { key: 'flashcards', label: 'Карточки', icon: Layers },
  { key: 'operations', label: 'Операции', icon: Wallet, group: 'Финансы и работа' },
  { key: 'analytics', label: 'Аналитика', icon: ChartPie },
  { key: 'shifts', label: 'Смены', icon: BriefcaseBusiness },
  { key: 'sleep', label: 'Сон', icon: Moon, group: 'Здоровье' },
  { key: 'weights', label: 'Вес', icon: Scale },
  { key: 'measurements', label: 'Замеры', icon: Ruler },
  { key: 'meals', label: 'Питание', icon: Utensils },
  { key: 'products', label: 'Продукты', icon: Apple },
  { key: 'workouts', label: 'Тренировки', icon: Dumbbell },
  { key: 'laundry', label: 'Стирка', icon: WashingMachine, group: 'Дом' },
  { key: 'supplies', label: 'Запасы', icon: Package },
  { key: 'data', label: 'Данные', icon: Database, group: 'Система' },
  { key: 'private', label: 'Приватное', icon: LockKeyhole }
]

function tabsInOrder(order: string[], custom: boolean) {
  if (!custom) return tabs
  const byKey = new Map<Tab, TabItem>(tabs.map((item) => [item.key, item]))
  const ordered: TabItem[] = []
  for (const key of order) {
    const item = byKey.get(key as Tab)
    if (!item || ordered.some((entry) => entry.key === item.key)) continue
    ordered.push(item)
  }
  for (const item of tabs) if (!ordered.some((entry) => entry.key === item.key)) ordered.push(item)
  if (!order.includes('agent')) {
    const assistant = ordered.splice(ordered.findIndex(item => item.key === 'agent'), 1)[0]
    ordered.splice(1, 0, assistant)
  }
  return ordered
}

export default function App() {
  const [tab, setTab] = useState<Tab>('today')
  const [goalMonth, setGoalMonth] = useState(() => today().slice(0, 7))
  const [orderedTabs, setOrderedTabs] = useState(tabs)
  const [ordering, setOrdering] = useState(false)
  const [rail, setRail] = useState(false)
  const [query, setQuery] = useState('')
  const [saving, setSaving] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  const menu = useRef<HTMLElement>(null)
  const [navigationOpen, setNavigationOpen] = useState(false)
  const [draggedTab, setDraggedTab] = useState<Tab | null>(null)
  const [orderError, setOrderError] = useState('')
  const matches = orderedTabs.filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase()))
  const grouped = !ordering && !query && orderedTabs.every((item, index) => item.key === tabs[index].key)
  function navigate(next: Tab) {
    if (next === 'goals') setGoalMonth(today().slice(0, 7))
    setTab(next)
    setNavigationOpen(false)
    setQuery('')
  }
  useEffect(() => {
    window.scrollTo(0, 0)
    menu.current?.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'})
  }, [tab, navigationOpen])
  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if (document.querySelector('dialog[open]')) return
      if ((event.metaKey || event.ctrlKey) && event.code === 'KeyK') {
        event.preventDefault()
        setRail(false)
        setNavigationOpen(true)
        setOrdering(false)
        requestAnimationFrame(() => { search.current?.focus(); search.current?.select() })
      } else if (event.key === 'Escape') {
        if (query) setQuery('')
        else { setNavigationOpen(false); setOrdering(false); search.current?.blur() }
      }
    }
    window.addEventListener('keydown', shortcuts)
    return () => window.removeEventListener('keydown', shortcuts)
  }, [query])
  const lastRecordedTab = useRef<Tab | null>(null)

  useEffect(() => {
    if (tab === 'private' || lastRecordedTab.current === tab) return
    lastRecordedTab.current = tab
    void api('/api/activity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'navigate', section: tab })
    }).catch((error) => console.error('Не удалось записать открытие раздела:', error))
  }, [tab])

  useEffect(() => {
    let alive = true
    api<{ order: string[]; custom?: boolean }>('/api/sidebar-order')
      .then(({ order, custom }) => alive && setOrderedTabs(tabsInOrder(order, custom ?? true)))
      .catch((error) => alive && setOrderError(error.message))
    return () => { alive = false }
  }, [])

  async function dropTab(event: DragEvent, target: Tab) {
    event.preventDefault()
    if (draggedTab) await moveTab(draggedTab, target)
  }
  async function moveTab(source: Tab, target: Tab) {
    if (saving || source === target) return
    const before = orderedTabs
    const next = [...orderedTabs]
    const fromIndex = next.findIndex((item) => item.key === source)
    const targetIndex = next.findIndex((item) => item.key === target)
    if (fromIndex < 0 || targetIndex < 0) return
    const [moved] = next.splice(fromIndex, 1)
    next.splice(targetIndex, 0, moved)
    setSaving(true)
    setOrderedTabs(next)
    setDraggedTab(null)
    setOrderError('')
    try {
      await api('/api/sidebar-order', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order: next.map((item) => item.key) })
      })
    } catch (error) {
      setOrderedTabs(before)
      setOrderError((error as Error).message)
    } finally { setSaving(false) }
  }

  return (
    <div className={`app-shell ${rail ? 'rail' : ''}`}>
      <aside className={`sidebar ${navigationOpen ? 'navigation-open' : ''}`}>
        <div className="brand">
          <img width="34" height="34" src="/favicon.svg" alt="" />
          <strong>Trellis</strong>
          <button className="rail-button" title={rail ? 'Развернуть меню' : 'Свернуть меню'}
            onClick={() => { setRail(!rail); setOrdering(false); setQuery('') }}>
            {rail ? <PanelLeftOpen /> : <PanelLeftClose />}
          </button>
        </div>
        <button className="sidebar-menu-toggle" aria-expanded={navigationOpen} aria-controls="app-navigation"
          onClick={() => { setNavigationOpen(!navigationOpen); setQuery('') }}>
          {navigationOpen ? <X /> : <Menu />} {navigationOpen ? 'Закрыть' : 'Разделы'}
        </button>
        <div className="nav-search">
          <Search size={17} />
          <input type="text" aria-label="Поиск по разделам" placeholder="Поиск" ref={search} value={query}
            onChange={event => { setQuery(event.target.value); setOrdering(false) }}
            onKeyDown={event => { if (event.key === 'Enter' && matches.length) navigate(matches[0].key) }} />
          {query ? <button aria-label="Очистить поиск" onClick={() => { setQuery(''); search.current?.focus() }}><X size={15}/></button>
            : <kbd>{/Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>}
        </div>
        <nav ref={menu} id="app-navigation" aria-label="Разделы" className={ordering ? 'ordering' : ''}>
          {!matches.length && <small className="nav-empty">Раздел не найден</small>}
          {matches.map((item, i) => <Fragment key={item.key}>
            {grouped && item.group && <div className="nav-group">{item.group}</div>}
            <div className={`sidebar-nav-item ${draggedTab === item.key ? 'dragging' : ''}`}
              draggable={ordering && !saving}
              onDragStart={(event) => {
                setDraggedTab(item.key)
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', item.key)
              }}
              onDragOver={(event) => {
                if (ordering && draggedTab) event.preventDefault()
              }}
              onDrop={(event) => void dropTab(event, item.key)}
              onDragEnd={() => setDraggedTab(null)}
            >
              <button
                className={tab === item.key ? 'selected' : ''}
                aria-current={tab === item.key ? 'page' : undefined}
                title={item.label} aria-label={item.label} onClick={() => navigate(item.key)}>
                <item.icon size={18}/><span>{item.label}</span>
                {tab === item.key && !ordering && <ChevronRight className="current-marker" size={15}/>}
              </button>
              {ordering && <div className="nav-reorder">
                <button aria-label={item.label + ' выше'} disabled={saving || !i}
                  onClick={() => moveTab(item.key, matches[i-1].key)}><ArrowUp size={15}/></button>
                <button aria-label={item.label + ' ниже'} disabled={saving || i === matches.length - 1}
                  onClick={() => moveTab(item.key, matches[i+1].key)}><ArrowDown size={15}/></button>
                <GripVertical size={15}/>
              </div>}
            </div>
          </Fragment>)}
        </nav>
        {orderError && <small className="sidebar-order-error" title={orderError}>Порядок не сохранился</small>}
        <button className={`sidebar-order-toggle ${ordering ? 'active' : ''}`}
          title="Настроить меню" aria-label={ordering ? 'Готово' : 'Настроить меню'}
          onClick={() => { setRail(false); setQuery(''); setOrdering(!ordering); setDraggedTab(null) }}>
          {ordering ? <Check size={18}/> : <SlidersHorizontal size={18}/>}
          <span>{ordering ? 'Готово' : 'Настроить меню'}</span>
        </button>
      </aside>
      <div className="workspace">
        <ErrorBoundary key={tab}>
          <Suspense
            fallback={
              <main>
                <p className="muted">Открываем раздел…</p>
              </main>
            }
          >
            {tab === 'today' ? (
              <Today onNavigate={navigate} />
            ) : tab === 'agent' ? (
              <Agent />
            ) : tab === 'weekly' ? (
              <WeeklyReview onNavigate={(month) => { setGoalMonth(month); setTab('goals') }} />
            ) : tab === 'goals' ? (
              <Goals initialMonth={goalMonth} />
            ) : tab === 'operations' ? (
              <Operations />
            ) : tab === 'analytics' ? (
              <Analytics />
            ) : tab === 'calendar' ? (
              <Calendar />
            ) : tab === 'notes' ? (
              <Notes />
            ) : tab === 'diary' ? (
              <Diary />
            ) : tab === 'flashcards' ? (
              <Flashcards />
            ) : tab === 'habits' ? (
              <Habits />
            ) : tab === 'laundry' ? (
              <Laundry />
            ) : tab === 'supplies' ? (
              <Supplies />
            ) : tab === 'sleep' ? (
              <Sleep />
            ) : tab === 'private' ? (
              <PrivateVault />
            ) : tab === 'data' ? (
              <DataPage />
            ) : (
              <Journal key={tab} kind={tab} />
            )}
          </Suspense>
        </ErrorBoundary>
      </div>
    </div>
  )
}
