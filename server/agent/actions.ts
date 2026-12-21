import { matchFood } from './food.js'
import { cents, loan, movement, remaining, type Debt } from '../../shared/debts.js'
import { validateEntry, validDate } from '../../shared/journals.js'
import { dayOffset, portion } from '../../shared/nutrition.js'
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
  const record = { ...(raw as Record<string, unknown>) }
  // Some local models fill optional numeric fields with zero/null, even when
  // the user never provided a quantity. Only for food, preserve it as a note.
  // Never apply this fallback to body weight, monetary amounts or other fields.
  if (record.kind === 'meal') {
    for (const key of ['grams', 'milliliters']) {
      if (record[key] === 0 || record[key] === null) delete record[key]
    }
    if (record.quantity === null || record.quantity === '') delete record.quantity
    if (record.meal === undefined || record.meal === null || record.meal === '') record.meal = 'Не указан'
  }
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
      throw new Error(key === 'grams' ? 'Масса должна быть положительным числом в граммах.'
        : key === 'milliliters' ? 'Объём должен быть положительным числом в миллилитрах.'
        : key === 'quantity' ? 'Уточни количество продукта словами.'
        : key === 'meal' ? 'Уточни приём пищи.' : 'Проверь поле ' + key + '.')
  }
  return record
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
      meal = String(r.meal ?? 'Не указан')
    if (r.grams !== undefined && Number(r.grams) > 100000) throw new Error('Уточни массу.')
    if (r.milliliters !== undefined && Number(r.milliliters) > 100000) throw new Error('Уточни объём.')
    if ([r.grams, r.milliliters, r.quantity].filter(value => value !== undefined).length > 1)
      throw new Error('Указано несколько разных количеств. Уточни массу, объём или описание количества.')
    if (r.grams === undefined) {
      const quantity = r.milliliters !== undefined ? Number(r.milliliters).toLocaleString('ru-RU', { useGrouping: false, maximumFractionDigits: 10 }) + ' мл' :
        r.quantity !== undefined ? String(r.quantity).trim() : ''
      const description = name + (quantity ? ' · ' + quantity : '')
      return {
        table: 'meal_notes',
        summary: label(meal + ' · ' + description + ' · заметка без массы и расчёта'),
        apply: async (c) => (await insertPlan(c, 'meal-notes', { date, meal, description })).id
      }
    }
    const match = await matchFood(db, name)
    const product = match?.product
    const source = product?.source || (product ? 'Свой справочник' : undefined)
    const note = match?.approximate
      ? 'Приблизительное сопоставление: «' + name + '» → «' + product?.name + '». Проверь вид и приготовление.'
      : !product ? 'Состав неизвестен. Уточни вид продукта и приготовление.' : ''
    const entry = validateEntry('meals', {
      ...product, name: product?.name ?? name, date, meal, grams: r.grams,
      ...(source ? { source } : {}), note
    })
    const fmt = (n: number) => Number(n.toFixed(2)).toLocaleString('ru-RU')
    const measures = [['kcal', 'ккал'], ['protein', 'Б'], ['fat', 'Ж'], ['carbs', 'У'], ['fiber', 'клетчатка']]
      .flatMap(([key, unit]) => {
        const n = portion(entry, key)
        return n === null ? [] : [key === 'kcal' ? fmt(n) + ' ккал' : unit + ' ' + fmt(n) + ' г']
      })
    return {
      table: 'journal_entries',
      summary: label(meal + ' · ' + name + ' · ' + r.grams + ' г · ' +
        (match?.approximate ? '≈ ' + product?.name + ' · ' : '') +
        (measures.length ? measures.join(', ') : 'состав неизвестен') +
        (source ? ' · ' + source : ' · уточни продукт и приготовление')),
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
