import Nutrition from './Nutrition'
import { extras } from '../shared/nutrition'
import { catalog, uniqueProducts } from '../shared/catalog'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend
} from 'recharts'
import { journals, nutrients, nutrientLabels, validateEntry, manualMealFields, mealNutrientTotal } from '../shared/journals'
import type { Kind, Entry, Field } from '../shared/journals'
import { api, today, money, num } from './api'
import MealNotes, {type Note} from './MealNotes'
import MealTemplates from './MealTemplates'

const detailKeys = [...extras.map(m=>m.key),'source']
const detailValues = (r: Record<string,unknown>)=>Object.fromEntries(detailKeys.map(key=>[key,String(r[key]??'')]))
const value = (entry: Entry, key: string) => Number(entry[key] ?? 0)
const sets = (entry: Entry) => (Array.isArray(entry.sets) ? (entry.sets as number[]) : [])
const reps = (entry: Entry) => sets(entry).reduce((a, b) => a + b, 0)
const shiftNet = (entry: Entry) => value(entry, 'pay') - value(entry, 'cost') - value(entry, 'tax')
const shiftHours = (entry: Entry) =>
  value(entry, 'hours') + value(entry, 'travelOut') + value(entry, 'travelBack')
const completeShift = (entry: Entry) =>
  entry.pay !== null && entry.pay !== undefined && entry.pay !== '' &&
  Number.isFinite(value(entry, 'pay')) &&
  Number.isFinite(shiftHours(entry)) && shiftHours(entry) > 0

function makeForm(kind: Kind) {
  return Object.fromEntries(
    journals[kind].fields.map((f) => [
      f.key,
      f.type === 'date' && !f.optional ? today() : (f.options?.[0] ?? '')
    ])
  )
}
export default function Journal({ kind }: { kind: Kind }) {
  const meta = journals[kind]
  const [notes,setNotes]=useState<Note[]>([])
  const [duplicates,setDuplicates]=useState(false)
  const [rows, setRows] = useState<Entry[]>([]),
    [products, setProducts] = useState<Entry[]>([])
  const [form, setForm] = useState<Record<string, string>>(() => makeForm(kind))
  const [editId, setEditId] = useState<string | null>(null),
    [month, setMonth] = useState(''),
    [day, setDay] = useState(today())
  const [exercise, setExercise] = useState(''),
    [goals, setGoals] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true),
    [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false)
  const [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [reload, setReload] = useState(0)
  const lock = useRef(false),
    editor = useRef<HTMLDivElement>(null)
  const [mealDetails, setMealDetails] = useState(false)
  const [mealMode, setMealMode] = useState<'product' | 'manual'>('product')
  const [portions, setPortions] = useState<Record<string, { label: string; grams: number }[]>>(() => {
    try { return JSON.parse(localStorage.getItem('trellis-product-portions-v1') || '{}') } catch { return {} }
  })
  const [portionName, setPortionName] = useState('')
  const [portionGrams, setPortionGrams] = useState('')
  const [selectedPortion, setSelectedPortion] = useState('')
  const [portionCount, setPortionCount] = useState('1')
  const selectedProductName = String(form.name ?? '')
  const eggPortions = /яйц|яйцо|яйца/i.test(selectedProductName)
    ? [{ label: '1 шт. C2', grams: 43 }, { label: '1 шт. C1', grams: 52 }, { label: '1 шт. C0', grams: 60 }]
    : []
  const availablePortions = [...eggPortions, ...(portions[selectedProductName] ?? [])]
  useEffect(() => {
    try { localStorage.setItem('trellis-product-portions-v1', JSON.stringify(portions)) } catch { /* storage unavailable */ }
  }, [portions])
  function applyPortion(label: string, countRaw: string) {
    setSelectedPortion(label)
    setPortionCount(countRaw)
    const portion = availablePortions.find(p => p.label === label)
    const count = Number(countRaw.replace(',', '.'))
    if (portion && Number.isFinite(count) && count > 0) setForm(current => ({ ...current, grams: String(Math.round(portion.grams * count * 100) / 100) }))
  }
  function addPortion() {
    const label = portionName.trim()
    const grams = Number(portionGrams.replace(',', '.'))
    if (!selectedProductName || !products.some(p => p.name === selectedProductName) || !label || label.length > 60 || !Number.isFinite(grams) || grams <= 0 || grams > 100000 || availablePortions.some(p => p.label === label)) return
    setPortions(current => ({ ...current, [selectedProductName]: [...(current[selectedProductName] ?? []), { label, grams }] }))
    setPortionName('')
    setPortionGrams('')
    change('grams', String(grams))
    setSelectedPortion(label)
    setPortionCount('1')
  }
  const [extraMeasurements, setExtraMeasurements] = useState<Record<string, string>>({})
  const [newMeasurementName, setNewMeasurementName] = useState('')
  const savedMeasurementNames = Array.from(new Set(rows.flatMap((r) => Object.keys((r.extras && typeof r.extras === 'object' && !Array.isArray(r.extras) ? r.extras : {}) as Record<string, unknown>))))
  useEffect(() => {
    const c = new AbortController()
    setLoading(true)
    setReady(false)
    setError('')
    Promise.all([
      api<Entry[]>(`/api/journal/${kind}`, { signal: c.signal }),
      kind === 'meals'
        ? api<Entry[]>('/api/journal/products', { signal: c.signal })
        : Promise.resolve([]),
      kind === 'meals'
        ? api<Record<string, number>>('/api/goals', { signal: c.signal })
        : Promise.resolve({}),
      kind === 'meals'
        ? api<Note[]>('/api/meal-notes', {signal:c.signal})
        : Promise.resolve([])
    ])
      .then(([data, p, g, descriptions]) => {
        if (c.signal.aborted) return
        setRows(data)
        if(kind==='meals'){
          setProducts(uniqueProducts(p))
          setDuplicates(new Set(p.map(x=>x.name)).size!==p.length)
        }
        setNotes(descriptions)
        setGoals(g)
        setReady(true)
        if (kind === 'workouts') setExercise(String(data[0]?.name ?? ''))
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message)
      })
      .finally(() => {
        if (!c.signal.aborted) setLoading(false)
      })
    return () => c.abort()
  }, [kind, reload])
  const disabled = !ready || busy
  const selected = rows.filter(
    (r) =>
      (!month || String(r.date ?? '').startsWith(month)) &&
      (kind !== 'workouts' || !exercise || r.name === exercise)
  )
  const chronological = [...selected].sort((a, b) => String(a.date).localeCompare(String(b.date)))
  const dailyMeals = rows.filter((r) => r.date === day)
  const mealTotals = Object.fromEntries(
    nutrients.map((n) => [
      n,
      dailyMeals.some(r=>r[n]!=null)
        ? (dailyMeals.some(r=>r[n]==null)||notes.some(r=>r.date===day)?'≥ ':'')+
          num(dailyMeals.reduce((s, r) => s + (mealNutrientTotal(r, n)??0), 0)) : '—'
    ])
  )
  const complete = selected.filter(completeShift)
  const exerciseNames = Array.from(new Set(rows.map((r) => String(r.name ?? '')))).filter(Boolean)
  let cards: { label: string; text: string }[] = []
  if (kind === 'shifts')
    cards = [
      { label: 'Оплата смен', text: money(selected.reduce((s, r) => s + value(r, 'pay'), 0)) },
      {
        label: 'Чистыми · полные записи',
        text: money(complete.reduce((s, r) => s + shiftNet(r), 0))
      },
      {
        label: 'Чистая ставка с дорогой',
        text: complete.length
          ? `${money(complete.reduce((s, r) => s + shiftNet(r), 0) / complete.reduce((s, r) => s + shiftHours(r), 0))}/ч`
          : 'Нет полных записей'
      }
    ]
  if (kind === 'weights')
    cards = [
      {
        label: 'Последний вес',
        text: chronological.length ? `${num(value(chronological.at(-1)!, 'weight'))} кг` : '—'
      },
      {
        label: 'Изменение за период',
        text:
          chronological.length > 1
            ? `${num(value(chronological.at(-1)!, 'weight') - value(chronological[0], 'weight'))} кг`
            : '—'
      },
      { label: 'Взвешиваний', text: String(selected.length) }
    ]
  if (kind === 'workouts')
    cards = [
      { label: 'Тренировок упражнения', text: String(selected.length) },
      { label: 'Всего повторений', text: String(selected.reduce((s, r) => s + reps(r), 0)) },
      { label: 'Лучший подход', text: String(Math.max(0, ...selected.flatMap(sets))) }
    ]
  const chart = chronological.map((r) => {
    const base = {
      date: r.date,
      value:
        kind === 'weights'
          ? value(r, 'weight')
          : kind === 'workouts'
            ? reps(r)
            : kind === 'shifts'
              ? completeShift(r)
                ? shiftNet(r) / shiftHours(r)
                : null
              : value(r, 'waist')
    }
    if (kind !== 'weights') return base
    const ts = Date.parse(String(r.date))
    const last7 = rows.filter(
      (v) => Date.parse(String(v.date)) <= ts && Date.parse(String(v.date)) > ts - 7 * 86400000
    )
    return { ...base, average: last7.reduce((s, v) => s + value(v, 'weight'), 0) / last7.length }
  })
  function change(key: string, v: string) {
    if (kind === 'meals' && mealMode==='product' && key === 'name') { setSelectedPortion(''); setPortionCount('1') }
    if (kind === 'meals' && key === 'grams') setSelectedPortion('')
    setForm((current) => {
      const next = { ...current, [key]: v }
      if (kind === 'meals' && mealMode==='product' && key === 'name') {
        const product = products.find((p) => p.name === v)
        if (product) {
          Object.assign(next,detailValues(product))
          for (const n of nutrients) next[n] = String(product[n]??'')
        } else if (current.source || products.some((p) => p.name === current.name)) {
          Object.assign(next,detailValues({}))
          for (const n of nutrients) next[n] = ''
        }
      }
      return next
    })
  }
  function switchMealMode(mode: 'product' | 'manual') {
    setMealMode(mode)
    setError('')
    setMealDetails(false)
    setSelectedPortion('')
    setPortionCount('1')
    setForm((current) => ({
      ...current, ...detailValues({}), name: '', grams: '', kcal: '', protein: '', fat: '', carbs: '', fiber: '', note: ''
    }))
  }
  function reset() {
    setEditId(null)
    setForm(makeForm(kind))
    setMealDetails(false)
    setSelectedPortion('')
    setPortionCount('1')
    setExtraMeasurements({})
  }
  function fill(row: Entry, repeat = false) {
    if (kind === 'meals') setMealMode(row.mode === 'manual' ? 'manual' : 'product')
    setEditId(repeat ? null : row.id)
    setSelectedPortion('')
    setPortionCount('1')
    setError('')
    setNotice('')
    setExtraMeasurements(Object.fromEntries(Object.entries((row.extras && typeof row.extras === 'object' && !Array.isArray(row.extras) ? row.extras : {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)])))
    setForm({ ...detailValues(row),
      ...Object.fromEntries(
        (kind === 'meals' && row.mode === 'manual' ? manualMealFields : meta.fields).map((f) => [
          f.key,
          repeat && f.key === 'date'
            ? today()
            : Array.isArray(row[f.key])
              ? (row[f.key] as number[]).join(' ')
              : String(row[f.key] ?? '')
        ])
      )
    })
    editor.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  async function save(e: FormEvent) {
    e.preventDefault()
    if (disabled || lock.current) return
    let data: Record<string, unknown>
    try {
      data = validateEntry(
        kind,
        { ...Object.fromEntries(
          (kind === 'meals' && mealMode === 'manual' ? manualMealFields : meta.fields).map((f) => [
            f.key,
            f.type === 'number'
              ? form[f.key] === ''
                ? null
                : Number(form[f.key].replace(',', '.'))
              : f.type === 'sets'
                ? form[f.key]
                    .trim()
                    .split(/[\s,;]+/)
                    .map(Number)
                : form[f.key]
          ])
        ), ...(kind === 'meals' && mealMode === 'manual' ? { mode: 'manual' } : {}),
          ...((kind==='products'||kind==='meals')?{
            source:form.source??'',...Object.fromEntries(extras.filter(m=>form[m.key]?.trim()).map(m=>[m.key,Number(form[m.key].replace(',','.'))]))
          }:{}),
          extras: kind === 'measurements' ? Object.fromEntries(Object.entries(extraMeasurements).filter(([, cm]) => cm.trim()).map(([name, cm]) => [name, Number(cm.replace(',', '.'))])) : undefined }
      )
      if (kind === 'measurements') {
        const extras: Record<string, number> = {}
        for (const [name, raw] of Object.entries(extraMeasurements)) {
          if (!raw.trim()) continue
          const n = Number(raw.replace(',', '.'))
          extras[name] = n
        }
        data = validateEntry(kind, { ...data, extras })
      }
    } catch (e) {
      setError((e as Error).message)
      if (kind === 'meals' && mealMode === 'product') setMealDetails(true)
      return
    }
    lock.current = true
    setBusy(true)
    setError('')
    try {
      const saved = await api<Entry>(`/api/journal/${kind}${editId ? `/${editId}` : ''}`, {
        method: editId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      })
      setRows((current) =>
        editId ? current.map((r) => (r.id === editId ? saved : r)) : [saved, ...current]
      )
      reset()
      setNotice('Запись сохранена.')
      if (saved.date) {
        setDay(saved.date)
        if (month && !saved.date.startsWith(month)) setMonth(saved.date.slice(0, 7))
      }
      if (kind === 'workouts') setExercise(String(saved.name))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  async function remove(row: Entry) {
    if (disabled || lock.current || !confirm('Удалить эту запись?')) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      await api(`/api/journal/${kind}/${row.id}`, { method: 'DELETE' })
      setRows((c) => c.filter((r) => r.id !== row.id))
      if (editId === row.id) reset()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  async function saveGoals() {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try {
      await api('/api/goals', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(nutrients.map((n) => [n, Number(goals[n] ?? 0)])))
      })
      setNotice('Цели сохранены.')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  function renderField(f: Field) {
    return (
      <label key={f.key} className={f.type === 'textarea' ? 'journal-long-text' : undefined}>
        {f.label}
        {f.optional ? ' · необязательно' : ''}
        {f.options ? (
          <select
            value={form[f.key]}
            disabled={disabled}
            onChange={(e) => change(f.key, e.target.value)}
          >
            {f.options.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        ) : f.type === 'textarea' ? (
          <textarea
            rows={6}
            value={form[f.key] ?? ''}
            maxLength={f.maxLength}
            placeholder="Вставь состав с упаковки или сайта целиком, включая информацию об аллергенах."
            required={!f.optional}
            disabled={disabled}
            onChange={(e) => change(f.key, e.target.value)}
          />
        ) : (
          <input
            type={f.type === 'sets' ? 'text' : (f.type ?? 'text')}
            list={kind === 'meals' && mealMode==='product' && f.key === 'name' ? 'food-products' : undefined}
            value={form[f.key] ?? ''}
            min={f.type === 'date' ? '1900-01-01' : (f.min ?? 0)}
            max={f.type === 'date' ? '2100-12-31' : f.max}
            step={f.type === 'number' ? 'any' : undefined}
            required={!f.optional}
            disabled={disabled}
            onChange={(e) => change(f.key, e.target.value)}
          />
        )}
      </label>
    )
  }
  return (
    <main>
      <header>
        <div>
          <p className="eyebrow">TRELLIS / ЛИЧНЫЙ ЖУРНАЛ</p>
          <h1>{meta.title}</h1>
          <p className="muted">{meta.description}</p>
        </div>
        <div className="period">
          {kind !== 'products' && (
            <label>
              Период
              <input
                type="month"
                value={month}
                min="1900-01"
                max="2100-12"
                onChange={(e) => setMonth(e.target.value)}
              />
            </label>
          )}
          <button className="secondary" onClick={() => setMonth('')}>
            Всё время
          </button>
          <button
            className="secondary"
            disabled={busy || loading}
            onClick={() => setReload((n) => n + 1)}
          >
            Обновить
          </button>
        </div>
      </header>
      {error && (
        <p role="alert" className="message error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="message success">
          {notice}
        </p>
      )}
      {loading && <p>Загружаем записи…</p>}
      {kind === 'workouts' && (
        <label className="exercise-filter">
          Упражнение
          <select value={exercise} onChange={(e) => setExercise(e.target.value)}>
            <option value="">Все упражнения</option>
            {exerciseNames.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
      )}
      {ready && cards.length > 0 && (
        <section className="summary">
          {cards.map((c) => (
            <article className="card" key={c.label}>
              <p className="muted">{c.label}</p>
              <div className="big-number">{c.text}</div>
            </article>
          ))}
        </section>
      )}
      {ready && kind === 'shifts' && (
        <p className="muted journal-hint">
          Смены не добавляются повторно в денежные операции.{' '}
          {selected.length - complete.length > 0
            ? `${selected.length - complete.length} записей без оплаты или положительного количества часов исключены из расчёта чистой ставки.`
            : ''}
        </p>
      )}
      {ready && kind === 'meals' && (
        <section className="card meal-summary">
          <div className="section-heading">
            <h2>Питание за день</h2>
            <input
              aria-label="День питания"
              type="date"
              value={day}
              onChange={(e) => setDay(e.target.value)}
            />
          </div>
          <div className="nutrient-grid">
            {nutrients.map((n, i) => (
              <div key={n}>
                <p className="muted">{nutrientLabels[i]}</p>
                <strong>{mealTotals[n]}</strong>
                <small>Своя цель · {goals[n] ? num(goals[n]) : 'не задана'}</small>
              </div>
            ))}
          </div>
          <details>
            <summary>Изменить свои цели</summary>
            <div className="nutrient-grid">
              {nutrients.map((n, i) => (
                <label key={n}>
                  {nutrientLabels[i]}
                  <input
                    type="number"
                    min="0"
                    max="100000"
                    step="any"
                    value={goals[n] ?? ''}
                    onChange={(e) => setGoals((g) => ({ ...g, [n]: Number(e.target.value) }))}
                  />
                </label>
              ))}
            </div>
            <button disabled={busy} onClick={() => void saveGoals()}>
              Сохранить цели
            </button>
          </details>
        </section>
      )}
      {ready && kind==='meals' && duplicates && <p className="message error">Есть продукты с одинаковым именем. Уточни их названия в справочнике для автоподстановки.</p>}
      {ready && kind==='meals' && <Nutrition rows={rows} notes={notes} goals={goals} day={day}/>}
      {ready && kind === 'meals' && <MealTemplates products={products} meals={rows} onAdded={(entries) => { setRows(current => [...entries,...current]); setDay(String(entries[0]?.date ?? today())); setNotice('Приём пищи добавлен из шаблона.') }} />}
      <section ref={editor} className={`card form-card ${editId ? 'editing' : ''}`}>
        <h2>{editId ? 'Редактировать запись' : 'Добавить запись'}</h2>
        {kind === 'meals' && (
          <div className="meal-mode-switch" role="group" aria-label="Способ записи питания">
            <button type="button" className={mealMode === 'product' ? 'active' : 'secondary'}
              disabled={disabled} onClick={() => switchMealMode('product')}>Из продукта</button>
            <button type="button" className={mealMode === 'manual' ? 'active' : 'secondary'}
              disabled={disabled} onClick={() => switchMealMode('manual')}>КБЖУ вручную</button>
          </div>
        )}
        {kind==='products'&&!editId&&<label>Взять за основу из USDA
          <select value="" onChange={e=>{const entry=catalog.find(c=>c.id===e.target.value);if(entry)fill(entry,true)}}>
            <option value="">Выбери продукт для заполнения</option>{catalog.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
          </select></label>}
        <form onSubmit={save} noValidate>
          <div className="journal-form">
            {(kind === 'meals' && mealMode === 'manual'
              ? manualMealFields
              : meta.fields.filter((f) => kind !== 'meals' || ['date', 'meal', 'name', 'grams'].includes(f.key)))
              .map(renderField)}
          </div>
          {kind === 'meals' && mealMode === 'manual' && (
            <p className="muted meal-manual-hint">
              Введи КБЖУ всего блюда или приёма пищи. Граммы и продукты из справочника не нужны.
              Укажи клетчатку, если она известна. Остальные нутриенты тоже вводятся за всё блюдо.
            </p>
          )}
          {kind === 'measurements' && (
            <div className="journal-custom-measurements">
              <h3>Дополнительные замеры</h3>
              {Object.entries(extraMeasurements).map(([name, cm]) => (
                <div key={name} className="form-actions">
                  <label style={{ flex: 1 }}>
                    {name}, см
                    <input type="number" min="1" max="400" step="any" value={cm}
                      disabled={disabled} onChange={(e) => setExtraMeasurements((prev) => ({ ...prev, [name]: e.target.value }))} />
                  </label>
                  <button type="button" className="secondary" disabled={disabled}
                    onClick={() => setExtraMeasurements((prev) => { const next = { ...prev }; delete next[name]; return next })}>
                    Убрать
                  </button>
                </div>
              ))}
              <div className="form-actions">
                <input aria-label="Название нового замера" placeholder="Например, плечи"
                  maxLength={60} value={newMeasurementName} disabled={disabled}
                  onChange={(e) => setNewMeasurementName(e.target.value)} />
                <button type="button" className="secondary" disabled={disabled}
                  onClick={() => {
                    const name = newMeasurementName.trim()
                    if (!name || Object.keys(extraMeasurements).length >= 30) return
                    setExtraMeasurements((prev) => ({ ...prev, [name]: prev[name] ?? '' }))
                    setNewMeasurementName('')
                  }}>+ Замер</button>
              </div>
              {savedMeasurementNames.filter((name) => !(name in extraMeasurements)).length > 0 && (
                <div className="form-actions">
                  {savedMeasurementNames.filter((name) => !(name in extraMeasurements)).map((name) => (
                    <button type="button" className="secondary" key={name} disabled={disabled}
                      onClick={() => setExtraMeasurements((prev) => ({ ...prev, [name]: '' }))}>+ {name}</button>
                  ))}
                </div>
              )}
            </div>
          )}
          {kind === 'meals' && mealMode === 'product' && (
            <>
              {products.some(p => p.name === selectedProductName) && (
                <div className="product-portions">
                  <h3>Порции продукта</h3>
                  <div className="portion-picker">
                    <label>Порция
                      <select value={selectedPortion} disabled={disabled} onChange={e => applyPortion(e.target.value, portionCount)}>
                        <option value="">Ввести массу вручную</option>
                        {availablePortions.map(p => <option key={p.label} value={p.label}>{p.label} · {p.grams} г</option>)}
                      </select>
                    </label>
                    {selectedPortion && <label>Количество порций
                      <input type="number" min="0.01" max="1000" step="any" value={portionCount} disabled={disabled}
                        onChange={e => applyPortion(selectedPortion, e.target.value)} />
                    </label>}
                  </div>
                  <div className="portion-create">
                    <input aria-label="Название порции" placeholder="Например, 1 штука" maxLength={60} value={portionName} disabled={disabled} onChange={e => setPortionName(e.target.value)} />
                    <input aria-label="Масса порции в граммах" placeholder="Граммы" type="number" min="0.01" step="any" value={portionGrams} disabled={disabled} onChange={e => setPortionGrams(e.target.value)} />
                    <button type="button" className="secondary" disabled={disabled || !portionName.trim() || Number(portionGrams) <= 0} onClick={addPortion}>+ Порция</button>
                  </div>
                  {(portions[selectedProductName] ?? []).length > 0 && <div className="portion-saved">
                    {(portions[selectedProductName] ?? []).map(p => <button type="button" className="secondary" key={p.label} disabled={disabled}
                      title="Удалить свою порцию" onClick={() => { setPortions(current => ({ ...current, [selectedProductName]: (current[selectedProductName] ?? []).filter(x => x.label !== p.label) })); if (selectedPortion === p.label) setSelectedPortion('') }}>× {p.label}</button>)}
                  </div>}
                  <small>Граммы считаются без скорлупы. Свои порции сохраняются в этом браузере.</small>
                </div>
              )}
              <div className="meal-preview">
                {nutrients.map((n, i) => (
                  <span key={n}>
                    {nutrientLabels[i]} в порции:{' '}
                    <strong>
                      {form[n] !== '' && form.grams !== ''
                        ? num((Number(form[n]) * Number(form.grams)) / 100)
                        : '—'}
                    </strong>
                  </span>
                ))}
              </div>
              <details open={mealDetails} onToggle={(e) => setMealDetails(e.currentTarget.open)}>
                <summary>Время, комментарий и пищевая ценность на 100 г</summary>
                <div className="journal-form detail-fields">
                  {meta.fields
                    .filter((f) => !['date', 'meal', 'name', 'grams'].includes(f.key))
                    .map(renderField)}
                </div>
              </details>
            </>
          )}
          {(kind==='products'||kind==='meals')&&<details className="composition-details">
            <summary>Витамины, минералы и жирные кислоты {kind==='meals'&&mealMode==='manual'?'во всём блюде':'на 100 г'}</summary>
            <p className="muted">Оставь неизвестные поля пустыми. Ноль означает подтверждённое отсутствие.</p>
            <label>Источник<input maxLength={500} value={form.source??''} onChange={e=>change('source',e.target.value)}/></label>
            <div className="feature-grid">{extras.map(m=><label key={m.key}>{m.label}, {m.unit}<input type="number" step="any" min="0" value={form[m.key]??''} onChange={e=>change(m.key,e.target.value)}/></label>)}</div>
          </details>}
          <datalist id="food-products">
            {products.map((p) => (
              <option key={p.id} value={String(p.name)} />
            ))}
          </datalist>
          <div className="form-actions">
            <button disabled={disabled}>
              {busy ? 'Сохраняем…' : editId ? 'Сохранить изменения' : 'Добавить'}
            </button>
            {editId && (
              <button type="button" className="secondary" disabled={busy} onClick={reset}>
                Отмена
              </button>
            )}
          </div>
        </form>
        {kind === 'meals' && mealMode === 'product' && (
          <small>
            В подсказках есть твои продукты и справочные значения USDA. Выбирай точное название и способ приготовления. Нутриенты указаны на 100 г. Их значения сохраняются с приёмом пищи: изменение
            справочника не перепишет историю.
          </small>
        )}
      </section>
      {ready && chart.length > 0 && ['weights', 'shifts', 'workouts'].includes(kind) && (
        <section className="card journal-chart">
          <h2>
            {kind === 'weights'
              ? 'Вес и среднее за 7 дней'
              : kind === 'shifts'
                ? 'Чистая ставка с дорогой, ₽/ч'
                : 'Повторения за тренировку'}
          </h2>
          {kind === 'workouts' && !exercise ? (
            <p className="muted">Выбери упражнение, чтобы сравнить его тренировки.</p>
          ) : (
            <div className="chart-box">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chart}>
                  <CartesianGrid stroke="#3a4a3e" strokeDasharray="3 3" />
                  <XAxis
                    dataKey="date"
                    stroke="#a5b5a6"
                    tickFormatter={(d) => String(d).slice(5).split('-').reverse().join('.')}
                  />
                  <YAxis
                    stroke="#a5b5a6"
                    domain={kind === 'weights' ? ['auto', 'auto'] : [0, 'auto']}
                  />
                  <Tooltip
                    contentStyle={{
                      background: '#203027',
                      border: '1px solid #465a48',
                      color: '#e8f0e9',
                      borderRadius: 12
                    }}
                    formatter={(v) => (v === null ? 'Не заполнено' : num(Number(v)))}
                  />
                  <Line
                    animationDuration={300}
                    dataKey="value"
                    name={kind === 'weights' ? 'Вес, кг' : kind === 'shifts' ? '₽/ч' : 'Повторения'}
                    stroke="#a5cf87"
                    strokeWidth={2}
                    dot={{ r: 4 }}
                    connectNulls={false}
                  />
                  {kind === 'weights' && (
                    <Line
                      animationDuration={300}
                      dataKey="average"
                      name="Среднее за 7 дней"
                      stroke="#b599d4"
                      strokeWidth={2}
                    />
                  )}
                  <Legend />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>
      )}
      {ready && kind === 'meals' && <MealNotes month={month} items={notes} setItems={setNotes} />}
      {ready && (
        <section className="card journal-table">
          <h2>История · {selected.length}</h2>
          {kind === 'meals' && <p className="muted">КБЖУ в таблице показано за всю порцию. Ручные записи отмечены отдельно.</p>}
          {selected.length === 0 ? (
            <p className="muted">
              Записей пока нет. Добавь первую запись выше.
            </p>
          ) : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    {meta.fields.map((f) => (
                      <th key={f.key}>{kind === 'meals' && f.key === 'name' ? 'Блюдо / продукт' :
                        kind === 'meals' && nutrients.some((n) => n === f.key)
                          ? f.label.replace(' / 100 г', '')
                          : f.label.split(':')[0]}</th>
                    ))}
                    {kind === 'measurements' && <th>Другие замеры, см</th>}
                    {kind === 'shifts' && <th>Чистыми</th>}
                    {kind === 'workouts' && <th>Всего</th>}
                    <th>Действия</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.map((r) => (
                    <tr key={r.id}>
                      {meta.fields.map((f) => (
                        <td
                          key={f.key}
                          className={f.type === 'textarea' ? 'composition-cell' : f.key === 'note' ? 'note-cell' : ''}
                        >
                          {kind === 'meals' && nutrients.some((n) => n === f.key)
                            ? (r[f.key] === null || r[f.key] === undefined ? '—' : num(mealNutrientTotal(r, f.key as (typeof nutrients)[number])!))
                            : kind === 'meals' && f.key === 'name' && r.mode === 'manual'
                              ? `${String(r.name)} · вручную`
                              : r[f.key] === null || r[f.key] === undefined || r[f.key] === ''
                                ? '—'
                            : f.type === 'textarea'
                              ? (
                                <details>
                                  <summary>Показать состав</summary>
                                  <div className="product-composition">{String(r[f.key])}</div>
                                </details>
                              )
                              : Array.isArray(r[f.key])
                                ? (r[f.key] as number[]).join(' / ')
                                : typeof r[f.key] === 'number'
                                  ? num(r[f.key] as number)
                                  : String(r[f.key])}
                        </td>
                      ))}
                      {kind === 'measurements' && (
                        <td>{Object.entries((r.extras && typeof r.extras === 'object' && !Array.isArray(r.extras) ? r.extras : {}) as Record<string, unknown>).map(([name, cm]) => `${name}: ${num(Number(cm))}`).join(', ') || '—'}</td>
                      )}
                      {kind === 'shifts' && (
                        <td>{completeShift(r) ? money(shiftNet(r)) : 'Не все затраты'}</td>
                      )}
                      {kind === 'workouts' && <td>{reps(r)}</td>}
                      <td>
                        <div className="row-actions">
                          <button
                            className="icon-button"
                            aria-label="Редактировать запись"
                            disabled={busy}
                            onClick={() => fill(r)}
                          >
                            ✎
                          </button>
                          <button
                            className="icon-button"
                            title="Повторить сегодня"
                            aria-label="Повторить запись"
                            disabled={busy}
                            onClick={() => fill(r, true)}
                          >
                            ＋
                          </button>
                          <button
                            className="icon-button delete"
                            aria-label="Удалить запись"
                            disabled={busy}
                            onClick={() => void remove(r)}
                          >
                            ×
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      {kind === 'shifts' && <ShiftSimulator />}
    </main>
  )
}

function ShiftSimulator() {
  const [pay, setPay] = useState(5000),
    [hours, setHours] = useState(12),
    [road, setRoad] = useState(3),
    [cost, setCost] = useState(200),
    [tax, setTax] = useState(0),
    [count, setCount] = useState(15)
  const net = pay - cost - tax
  return (
    <section className="card journal-chart">
      <h2>Симулятор месяца</h2>
      <p className="muted">Сценарий для сравнения вариантов работы. Не добавляет записи в учёт.</p>
      <div className="journal-form">
        {[
          { label: 'Оплата смены, ₽', value: pay, set: setPay },
          { label: 'Часы смены', value: hours, set: setHours },
          { label: 'Дорога туда-обратно, ч', value: road, set: setRoad },
          { label: 'Расходы на смену, ₽', value: cost, set: setCost },
          { label: 'Налог за смену, ₽', value: tax, set: setTax },
          { label: 'Количество смен', value: count, set: setCount }
        ].map((f) => (
          <label key={f.label}>
            {f.label}
            <input
              type="number"
              min="0"
              value={f.value}
              onChange={(e) => f.set(Math.max(0, Number(e.target.value)))}
            />
          </label>
        ))}
      </div>
      <div className="sim-result">
        <strong>{money(net * count)} чистыми</strong>
        <span>{num((hours + road) * count)} часов с дорогой</span>
        <span>{hours + road > 0 ? money(net / (hours + road)) : '—'} / ч</span>
      </div>
    </section>
  )
}
