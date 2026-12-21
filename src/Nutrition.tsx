import { useEffect, useMemo, useState, memo } from 'react'
import {
  analyze,
  dailyIndex,
  dayOffset,
  extras,
  measures,
  preferences,
  type Preferences
} from '../shared/nutrition'
import type { Entry } from '../shared/journals'
import { validDate } from '../shared/journals'
import { api } from './api'
const fmt = (n: number | null) =>
  n === null ? '—' : n.toLocaleString('ru-RU', { maximumSignificantDigits: 5 })
type Props = {
  rows: Entry[]
  notes: { date: string }[]
  goals: Record<string, number>
  day: string
}
function Nutrition({ rows, notes, goals, day }: Props) {
  const [settings, setSettings] = useState<Preferences>()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [selected, select] = useState('kcal')
  const index = useMemo(() => dailyIndex([...rows, ...notes]), [rows, notes])
  useEffect(() => {
    void api<Preferences>('/api/nutrition')
      .then(setSettings)
      .catch((e) => setNotice(e.message))
  }, [])
  if (!settings) return <p role="status">{notice || 'Загружаем настройки питания…'}</p>
  if (!validDate(day)) return <p>Выбери день питания для анализа.</p>
  const results = measures.map((m) => ({ m, ...analyze(index, day, m, settings, goals) }))
  const current = results.find((v) => v.m.key === selected)!
  const previous = analyze(
    index,
    dayOffset(day, -current.history.length),
    current.m,
    settings,
    goals
  )
  const alerts = results.filter((v) => v.high.length)
  async function save(form: FormData) {
    setBusy(true)
    setNotice('')
    const record = (prefix: string) =>
      Object.fromEntries(
        measures
          .filter((m) => form.get(prefix + m.key))
          .map((m) => [m.key, Number(form.get(prefix + m.key))])
      )
    try {
      const data = preferences({
        days: Number(form.get('days')),
        profile: form.get('profile'),
        windows: record('window-'),
        targets: record('target-')
      })
      setSettings(
        await api('/api/nutrition', {
          method: 'PUT',
          body: JSON.stringify(data),
          headers: { 'Content-Type': 'application/json' }
        })
      )
      setNotice('Настройки сохранены.')
    } catch (e) {
      setNotice((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="card feature-panel">
      <div className="feature-row">
        <h2>Баланс питания</h2>
        <span className="badge">
          По {day} включительно · {settings.days} дн.
        </span>
      </div>
      <p className="muted">
        Сравниваем записанное количество с ориентиром за весь период. Пропущенные дни и неполный
        состав отмечены отдельно. По дневнику нельзя диагностировать дефицит.
      </p>
      <details open={settings.profile === 'manual' && !Object.keys(settings.targets).length}>
        <summary>
          Период и ориентиры ·{' '}
          {settings.profile === 'manual' ? 'Свои значения, UL выключены' : 'DRI 19–30 лет'}
        </summary>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void save(new FormData(e.currentTarget))
          }}
        >
          <div className="feature-grid">
            <label>
              Дней в окне
              <input
                required
                type="number"
                min="1"
                max="366"
                name="days"
                defaultValue={settings.days}
              />
            </label>
            <label>
              Справочная группа
              <select name="profile" defaultValue={settings.profile}>
                <option value="manual">Только свои цели</option>
                <option value="male">Мужчины 19–30 лет</option>
                <option value="female">Женщины 19–30 лет</option>
              </select>
            </label>
          </div>
          <small>
            Для здоровых взрослых вне беременности и лактации.{' '}
            <a
              href="https://www.canada.ca/en/health-canada/services/food-nutrition/healthy-eating/dietary-reference-intakes/tables.html"
              target="_blank"
              rel="noreferrer"
            >
              Health Canada DRI
            </a>{' '}
            · RDA — рекомендуемое потребление, AI — адекватное, UL — верхний допустимый уровень для
            длительного потребления. Суточный выход за UL — повод сверить записи. Для отдельных форм
            веществ предел может отличаться.
          </small>
          <details>
            <summary>Индивидуальные значения и периоды</summary>
            <small>
              КБЖУ и клетчатка задаются выше в целях дня. Свои значения заменяют RDA или AI. Пустое
              поле оставляет общий период или справочный ориентир.
            </small>
            {measures.map((m) => (
              <div className="feature-grid nutrient-edit" key={m.key}>
                <span>
                  {m.label} · {m.unit}
                </span>
                {extras.includes(m) ? (
                  <label>
                    В день
                    <input
                      type="number"
                      min="0.000001"
                      step="any"
                      name={'target-' + m.key}
                      defaultValue={settings.targets[m.key]}
                    />
                  </label>
                ) : (
                  <span />
                )}
                <label>
                  Дней
                  <input
                    type="number"
                    min="1"
                    max="366"
                    name={'window-' + m.key}
                    defaultValue={settings.windows[m.key]}
                  />
                </label>
              </div>
            ))}
          </details>
          <div>
            <button disabled={busy}>Применить настройки</button>
          </div>
        </form>
      </details>
      {notice && <p role="status">{notice}</p>}
      {alerts.map((r) => (
        <p className="negative" key={r.m.key}>
          Выше UL · {r.m.label} ({r.ul} {r.m.unit} в сутки) ·{' '}
          {r.high.map((h) => h.date + ' — ' + fmt(h.sum)).join(', ')}
        </p>
      ))}
      <details>
        <summary>
          Чек-лист ·{' '}
          {results.filter((r) => r.complete && r.percent !== null && r.percent >= 100).length} целей
          достигнуто по полным данным · {results.filter((r) => r.average === null).length} без
          данных
        </summary>
        <small>
          Среднее учитывает дни с известными значениями. Процент показывает долю цели за весь
          период. При пропусках видна только нижняя граница (≥). Нажми на строку для истории.
        </small>
        {results.map((r) => (
          <button
            type="button"
            className="secondary nutrient-line"
            key={r.m.key}
            aria-pressed={selected === r.m.key}
            onClick={() => {
              select(r.m.key)
              const history = document.querySelector<HTMLDetailsElement>('#intake-history')
              if (history) {
                history.open = true
                requestAnimationFrame(() => history.scrollIntoView({ block: 'center' }))
              }
            }}
          >
            <span>
              <b>{r.m.label}</b>
              <small>
                {r.observed} из {r.history.length} дн. ·{' '}
                {r.average === null ? 'нет данных' : r.complete ? 'все записи' : 'частично'}
              </small>
            </span>
            <span>
              {fmt(r.average)} {r.m.unit}/дн.
              <small>
                {r.target ? r.basis + ' ' + r.target : 'Без цели'} {r.ul ? '· UL ' + r.ul : ''}
              </small>
            </span>
            <span>
              {r.percent === null
                ? '—'
                : (r.complete ? (r.percent >= 100 ? '✓ ' : '') : '≥ ') +
                  r.percent.toLocaleString('ru-RU', { maximumFractionDigits: 1 }) +
                  '%'}
              {r.percent !== null && <progress value={Math.min(100, r.percent)} max="100" />}
            </span>
          </button>
        ))}
      </details>
      <details id="intake-history">
        <summary>
          Динамика · {current.m.label} · {current.history[0].date} — {day}
        </summary>
        <select
          aria-label="История нутриента"
          value={selected}
          onChange={(e) => select(e.target.value)}
        >
          {measures.map((m) => (
            <option key={m.key} value={m.key}>
              {m.label}
            </option>
          ))}
        </select>
        <p>
          За окно · {fmt(current.total)} {current.m.unit}{' '}
          {current.target ? 'из ' + fmt(current.target * current.history.length) : ''}
          <br />
          Среднее по известным дням · {fmt(current.average)} {current.m.unit} · предыдущее окно{' '}
          {fmt(previous.average)} ({previous.observed} дн.)
        </p>
        <div className="intake-history">
          {current.history
            .slice()
            .reverse()
            .map((h) => (
              <div className="feature-row" key={h.date}>
                <span>{h.date}</span>
                <small>{h.total ? h.known + ' из ' + h.total + ' записей' : 'Нет записей'}</small>
                <b className={h.high ? 'negative' : ''}>
                  {!h.complete && h.sum !== null ? '≥ ' : ''}
                  {fmt(h.sum)} {current.m.unit}
                  {h.high ? ' · выше UL' : ''}
                </b>
              </div>
            ))}
        </div>
      </details>
    </section>
  )
}

export default memo(Nutrition)
