import { validDate } from './journals.js'

export const currencies = [
  'RUB',
  'EUR',
  'USD',
  'GBP',
  'CNY',
  'KZT',
  'BYN',
  'GEL',
  'TRY',
  'AMD',
  'UAH'
] as const
export type Currency = (typeof currencies)[number]
export type Movement = { amount: number; date: string; note: string }
export type Loan = Movement & {
  direction: 'borrow' | 'lend'
  person: string
  currency: Currency
  due: string
}
export type Payment = Movement & { id: string }
export type Debt = Loan & { id: string; payments: Payment[] }

export function calendarDay(now = new Date()) {
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}
export function cents(amount: number) {
  if (
    typeof amount !== 'number' ||
    !(amount > 0 && amount <= 999999999.99) ||
    Number(amount.toFixed(2)) !== amount
  )
    throw new Error('Сумма должна быть положительной, до двух знаков после запятой.')
  return Math.round(amount * 100)
}
export function movement(raw: unknown, today = calendarDay()): Movement {
  const { amount, date, note = '' } = (raw ?? {}) as Movement
  cents(amount)
  if (!validDate(date) || date > today || typeof note !== 'string' || note.length > 2000)
    throw new Error('Проверь дату операции (не позднее сегодня) и комментарий.')
  return { amount, date, note: note.trim() }
}
export function loan(raw: unknown, today = calendarDay()): Loan {
  const { direction, person, currency, due = '' } = (raw ?? {}) as Loan
  const base = movement(raw, today)
  if (
    !['borrow', 'lend'].includes(direction) ||
    !currencies.includes(currency) ||
    typeof person !== 'string' ||
    !person.trim() ||
    person.length > 100
  )
    throw new Error('Проверь направление, валюту и имя.')
  if (due !== '' && (!validDate(due) || due < base.date))
    throw new Error('Срок возврата раньше начала займа.')
  return { ...base, direction, person: person.trim(), currency, due }
}
export function remaining(d: Loan, payments: Movement[]) {
  let balance = cents(d.amount)
  for (const p of payments) {
    if (p.date < d.date) throw new Error('Погашение раньше получения займа.')
    balance -= cents(p.amount)
    if (balance < 0) throw new Error('Сумма погашений больше займа.')
  }
  return balance
}
export function debtState(d: Debt, day: string) {
  const left = remaining(d, d.payments)
  return {
    left,
    status: !left
      ? 'Закрыт'
      : d.due && d.due < day
        ? 'Просрочен'
        : d.payments.length
          ? 'Частично погашен'
          : 'Открыт'
  }
}
export function debtTotals(debts: Debt[]) {
  const groups = new Map<Currency, { borrow: number; lend: number }>()
  for (const debt of debts) {
    const value = remaining(debt, debt.payments)
    if (!value) continue
    const row = groups.get(debt.currency) ?? { borrow: 0, lend: 0 }
    row[debt.direction] += value
    groups.set(debt.currency, row)
  }
  return [...groups]
}
export function principalFlows(debts: Debt[]) {
  return debts.flatMap((d) => {
    const sign = d.direction === 'borrow' ? 1 : -1
    return [d, ...d.payments].map((p, i) => ({
      id: p.id,
      debtId: d.id,
      person: d.person,
      currency: d.currency,
      date: p.date,
      note: p.note,
      description: i ? 'Погашение' : sign === 1 ? 'Получен заём' : 'Выдан заём',
      delta: cents(p.amount) * (i ? -sign : sign)
    }))
  })
}
