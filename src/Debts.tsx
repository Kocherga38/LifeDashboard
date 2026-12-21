import { useState } from 'react'
import type { Debt, Payment } from '../shared/debts'
import { currencies, debtTotals, debtState } from '../shared/debts'
import { api, today } from './api'

const cash = (amount: number, currency: string) =>
  amount.toLocaleString('ru-RU', { style: 'currency', currency })
type Draft = { debt?: Debt; pay?: boolean; payment?: Payment }

export default function Debts({
  debts,
  onChange
}: {
  debts: Debt[]
  onChange: (items: Debt[]) => void
}) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [closed, setClosed] = useState(false)
  const [search, setSearch] = useState('')
  const totals = debtTotals(debts)
  const visible = debts.filter(
    (d) =>
      (closed || debtState(d, today()).left > 0) &&
      d.person.toLowerCase().includes(search.trim().toLowerCase())
  )
  function edit(item: Draft) {
    setError('')
    setNotice('')
    setDraft(item)
    requestAnimationFrame(() =>
      document.querySelector('#debt-form')?.scrollIntoView({ block: 'center' })
    )
  }
  async function write({ debt, pay, payment }: Draft, form?: FormData) {
    if (
      busy ||
      (!form &&
        !confirm(
          payment
            ? 'Удалить это погашение? Остаток увеличится.'
            : 'Удалить заём и его движение денег?'
        ))
    )
      return
    const path =
      '/api/debts' +
      (debt ? '/' + debt.id : '') +
      (pay ? '/payments' : '') +
      (payment ? '/' + payment.id : '')
    setBusy(true)
    setError('')
    setNotice('')
    let saved = false
    try {
      await api(path, {
        method: !form ? 'DELETE' : (pay ? payment : debt) ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: form
          ? JSON.stringify({ ...Object.fromEntries(form), amount: Number(form.get('amount')) })
          : undefined
      })
      saved = true
      setDraft(null)
      const latest = await api<Debt[]>('/api/debts')
      onChange(latest)
      const current = latest.find((d) => d.id === debt?.id)
      setNotice(
        !form
          ? 'Операция удалена.'
          : pay && current && !debtState(current, today()).left
            ? 'Долг погашен. История доступна в закрытых.'
            : 'Сохранено.'
      )
    } catch (e) {
      setError(
        saved ? 'Изменения записаны. Обнови страницу для сверки остатка.' : (e as Error).message
      )
    } finally {
      setBusy(false)
    }
  }
  const d = draft?.debt
  const flow = draft?.pay ? draft.payment : d
  return (
    <section className="card feature-panel">
      <div className="feature-row">
        <h2>Долги</h2>
        <button disabled={busy} onClick={() => edit({})}>
          Добавить долг
        </button>
      </div>
      {totals.length ? (
        totals.map(([code, t]) => (
          <div key={code} className="feature-row">
            <span>
              Я должен <b className="forecast-obligation">{cash(t.borrow / 100, code)}</b>
            </span>
            <span>
              Мне должны <b className="positive">{cash(t.lend / 100, code)}</b>
            </span>
          </div>
        ))
      ) : (
        <p className="muted">Открытых долгов нет.</p>
      )}
      <small>В остатке учитываются займы в рублях. Доходы и расходы считаются отдельно.</small>
      {notice && (
        <p role="status" className="positive">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="message error">
          {error}
        </p>
      )}
      {draft && (
        <form
          id="debt-form"
          key={[d?.id, draft.pay, draft.payment?.id].join('/')}
          onSubmit={(e) => {
            e.preventDefault()
            void write(draft, new FormData(e.currentTarget))
          }}
        >
          <h3>{draft.pay ? 'Погашение · ' + d?.person : d ? 'Изменить заём' : 'Новый заём'}</h3>
          <div className="feature-grid">
            {!draft.pay && (
              <>
                <label>
                  Направление
                  <select name="direction" defaultValue={d?.direction}>
                    <option value="borrow">Я взял в долг</option>
                    <option value="lend">Я дал в долг</option>
                  </select>
                </label>
                <label>
                  С кем
                  <input name="person" required maxLength={100} defaultValue={d?.person} />
                </label>
                <label>
                  Валюта
                  <select name="currency" defaultValue={d?.currency}>
                    {currencies.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Срок возврата · по желанию
                  <input name="due" type="date" defaultValue={d?.due} />
                </label>
              </>
            )}
            <label>
              Сумма {draft.pay && d?.currency}
              <input
                name="amount"
                type="number"
                step=".01"
                min=".01"
                max="999999999.99"
                required
                defaultValue={
                  flow?.amount ?? (draft.pay && d ? debtState(d, today()).left / 100 : '')
                }
              />
            </label>
            <label>
              Дата операции
              <input
                name="date"
                type="date"
                required
                max={today()}
                defaultValue={flow?.date ?? today()}
              />
            </label>
            <label>
              Комментарий
              <input name="note" maxLength={2000} defaultValue={flow?.note} />
            </label>
          </div>
          <div className="form-actions">
            <button disabled={busy}>Сохранить</button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => setDraft(null)}
            >
              Отмена
            </button>
          </div>
        </form>
      )}
      {debts.length > 0 && (
        <>
          <div className="feature-row">
            <input
              type="search"
              aria-label="Поиск по имени"
              placeholder="Поиск по имени"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button className="secondary" aria-pressed={closed} onClick={() => setClosed(!closed)}>
              {closed ? 'Скрыть закрытые' : 'Показать закрытые'}
            </button>
          </div>
          {visible.map((item) => {
            const { left, status } = debtState(item, today())
            const show = (a: number) => cash(a, item.currency)
            return (
              <details key={item.id}>
                <summary>
                  <b>{item.person}</b> · {item.direction === 'borrow' ? 'Я должен' : 'Мне должны'}{' '}
                  {show(left / 100)} из {show(item.amount)} ·{' '}
                  <span className={status === 'Просрочен' ? 'negative' : 'positive'}>{status}</span>
                  {item.due && ' · до ' + item.due}
                </summary>
                <p>
                  {item.date} · {item.direction === 'borrow' ? 'Получено' : 'Выдано'}{' '}
                  {show(item.amount)}
                  {item.note && ' · ' + item.note}
                </p>
                <div className="form-actions">
                  {!!left && (
                    <button disabled={busy} onClick={() => edit({ debt: item, pay: true })}>
                      Погасить
                    </button>
                  )}
                  <button
                    disabled={busy}
                    className="secondary"
                    onClick={() => edit({ debt: item })}
                  >
                    Изменить заём
                  </button>
                  {!item.payments.length && (
                    <button
                      disabled={busy}
                      className="secondary"
                      onClick={() => void write({ debt: item })}
                    >
                      Удалить заём
                    </button>
                  )}
                </div>
                {item.payments.map((payment) => {
                  const selection = { debt: item, pay: true, payment }
                  return (
                    <div className="feature-row" key={payment.id}>
                      <span>
                        {payment.date} · Возврат {show(payment.amount)}
                        {payment.note && ' · ' + payment.note}
                      </span>
                      <div className="form-actions">
                        <button
                          disabled={busy}
                          className="secondary"
                          onClick={() => edit(selection)}
                        >
                          Изменить
                        </button>
                        <button
                          disabled={busy}
                          className="secondary"
                          onClick={() => void write(selection)}
                        >
                          Удалить
                        </button>
                      </div>
                    </div>
                  )
                })}
              </details>
            )
          })}
        </>
      )}
    </section>
  )
}
