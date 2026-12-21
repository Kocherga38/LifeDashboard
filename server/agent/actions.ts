import { catalog } from '../../shared/catalog.js'
import { cents, loan, movement, remaining, type Debt } from '../../shared/debts.js'
import { validateEntry, validDate } from '../../shared/journals.js'
import { dayOffset } from '../../shared/nutrition.js'
import type { Queryable } from '../database.js'
import { listDebts, lockDebt, saveDebt, savePayment } from '../debts.js'
import { insertPlan } from '../planning-api.js'
import {
  insertEntry,
  insertOperation,
  insertSleep,
  operationInput,
  sleepInput
} from '../records.js'
import { commandSchema } from './models.js'

export type Action = {
  summary: string
  table: 'expenses' | 'journal_entries' | 'sleep_entries' | 'meal_notes' | 'debts' | 'debt_payments'
  apply: (db: Queryable) => Promise<string>
  parent?: string
}
function asDate(value: string, today: string) {
  const result =
    value === 'today'
      ? today
      : value === 'yesterday'
        ? dayOffset(today, -1)
        : value === 'dayBeforeYesterday'
          ? dayOffset(today, -2)
          : value
  if (!validDate(result)) throw new Error('Уточни дату.')
  return result
}
function fields(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error('Команда не распознана.')
  const record = raw as Record<string, unknown>
  const schema = commandSchema.properties.actions.items.oneOf.find(
    (s) => s.properties.kind.const === record.kind
  )
  if (!schema || schema.required.some((k) => !Object.hasOwn(record, k)))
    throw new Error('Не хватает полей или неизвестный вид команды.')
  for (const [key, value] of Object.entries(record)) {
    if (!Object.hasOwn(schema.properties, key)) throw new Error('Лишнее поле команды.')
    if (key === 'kind') continue
    const rule = (
      schema.properties as Record<string, { type?: string; enum?: readonly unknown[] }>
    )[key]
    if (
      rule.enum
        ? !rule.enum.includes(value)
        : rule.type === 'number'
          ? typeof value !== 'number' || !(value > 0 && Number.isFinite(value))
          : typeof value !== 'string' || !value.trim() || value.length > 200 || value.includes('\0')
    )
      throw new Error('Проверь поле ' + key + '.')
  }
  return record
}
async function matchFood(db: Queryable, name: string) {
  const rows = (
    await db.query(
      "SELECT data FROM journal_entries WHERE kind='products' AND lower(data->>'name')=lower($1) LIMIT 2",
      [name]
    )
  ).rows
  if (rows.length > 1) throw new Error('Несколько продуктов с таким именем. Уточни название.')
  return rows[0]?.data ?? catalog.find((c) => c.name?.toLowerCase() === name.toLowerCase())
}
function sameLoan(d: Debt) {
  return JSON.stringify([
    d.person,
    d.amount,
    d.date,
    d.currency,
    d.direction,
    remaining(d, d.payments)
  ])
}
// Only server-constructed closures can be confirmed. Model output never supplies a table or ID.
export async function prepare(db: Queryable, raw: unknown, today: string): Promise<Action> {
  const r = fields(raw)
  if (r.kind === 'clarify') throw new Error(String(r.question))
  const date = asDate(String(r.date), today)
  if (date > today) throw new Error('Будущая дата. Уточни, когда это произошло.')
  const label = (title: string) => date + ' · ' + title
  if (r.kind === 'weight') {
    const weight = Number(
      (Number(r.value) * (r.unit === 'g' ? 0.001 : r.unit === 'lb' ? 0.45359237 : 1)).toFixed(4)
    )
    const entry = validateEntry('weights', { date, weight })
    return {
      table: 'journal_entries',
      summary: label('Вес · ' + weight + ' кг'),
      apply: async (c) => (await insertEntry(c, 'weights', entry)).id
    }
  }
  if (r.kind === 'sleep') {
    const startDate = r.startDate
      ? asDate(String(r.startDate), today)
      : String(r.start) > String(r.end)
        ? dayOffset(date, -1)
        : date
    const entry = sleepInput({ sleptAt: startDate + 'T' + r.start, wokeAt: date + 'T' + r.end })
    return {
      table: 'sleep_entries',
      summary: 'Сон · ' + entry.sleptAt.replace('T', ' ') + ' — ' + entry.wokeAt.replace('T', ' '),
      apply: async (c) => (await insertSleep(c, entry)).id
    }
  }
  if (r.kind === 'meal') {
    const name = String(r.name).trim(),
      meal = String(r.meal ?? '')
    if (r.grams !== undefined && Number(r.grams) > 100000) throw new Error('Уточни массу.')
    if (!r.grams || !meal) {
      const description = name + (r.grams ? ' · ' + r.grams + ' г' : '')
      return {
        table: 'meal_notes',
        summary: label((meal || 'Еда') + ' · ' + description + ' · заметка без расчёта'),
        apply: async (c) => (await insertPlan(c, 'meal-notes', { date, meal, description })).id
      }
    }
    const product = await matchFood(db, name)
    const entry = validateEntry('meals', { ...product, name, date, meal, grams: r.grams })
    return {
      table: 'journal_entries',
      summary: label(
        meal +
          ' · ' +
          name +
          ' · ' +
          r.grams +
          ' г · ' +
          (product?.source || (product ? 'свой справочник' : 'состав неизвестен'))
      ),
      apply: async (c) => (await insertEntry(c, 'meals', entry)).id
    }
  }
  const amount = Number(r.amount)
  cents(amount)
  const cash = amount + ' ' + r.currency
  if (r.kind === 'expense' || r.kind === 'income') {
    if (r.currency !== 'RUB')
      throw new Error('Обычные операции ведутся только в RUB. Уточни сумму в рублях.')
    const entry = operationInput({ ...r, type: r.kind, date })
    return {
      table: 'expenses',
      summary: label(
        (r.kind === 'expense' ? 'Расход' : 'Доход') +
          ' · ' +
          cash +
          ' · ' +
          entry.category +
          ' · ' +
          entry.title
      ),
      apply: async (c) => (await insertOperation(c, entry)).id
    }
  }
  if (r.kind === 'debt') {
    const entry = loan({ ...r, date, due: r.due ? asDate(String(r.due), today) : '' }, today)
    return {
      table: 'debts',
      summary: label(
        (entry.direction === 'borrow' ? 'Взял у ' : 'Дал в долг · ') +
          entry.person +
          ' · ' +
          cash +
          (entry.due ? ' до ' + entry.due : '') +
          (entry.note ? ' · ' + entry.note : '')
      ),
      apply: (c) => saveDebt(c, entry)
    }
  }
  if (r.kind === 'repay') {
    const matches = (await listDebts(db)).filter(
      (d) =>
        d.direction === r.direction &&
        d.person.toLowerCase() === String(r.person).trim().toLowerCase() &&
        d.currency === r.currency &&
        remaining(d, d.payments) > 0
    )
    if (matches.length !== 1)
      throw new Error(
        'Нужен один открытый заём с этим именем, направлением и валютой. Проверь «Операции».'
      )
    const debt = matches[0]
    const entry = movement({ date, amount }, today)
    const next = remaining(debt, [...debt.payments, entry])
    return {
      table: 'debt_payments',
      parent: debt.id,
      summary: label(
        (debt.direction === 'borrow' ? 'Я вернул' : 'Мне вернули') +
          ' · ' +
          debt.person +
          ' · ' +
          cash +
          ' · останется ' +
          next / 100 +
          ' ' +
          debt.currency
      ),
      apply: async (c) => {
        if (sameLoan(await lockDebt(c, debt.id)) !== sameLoan(debt))
          throw new Error('Долг изменился. Повтори разбор.')
        return savePayment(c, debt.id, entry)
      }
    }
  }
  throw new Error('Команда не поддерживается.')
}
