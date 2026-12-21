import { randomUUID } from 'node:crypto'
import type { Queryable } from './database.js'
import { validDate, validateEntry, type Kind } from '../shared/journals.js'
export const operationFields = `id,title,amount,category,type,subcategory,counterparty,note,to_char(operation_date,'YYYY-MM-DD') AS date`
export const serial = (r: Record<string, unknown>) => ({ ...r, amount: Number(r.amount) })
export const textValid = (s: unknown, max = 100): s is string =>
  typeof s === 'string' && !!s.trim() && s.length <= max
export const amountValid = (n: unknown): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= 0.01 && n <= 999999999.99
export function operationInput(raw: unknown) {
  const b = raw as Record<string, unknown> | null
  if (
    !b ||
    !textValid(b.title) ||
    !textValid(b.category) ||
    !amountValid(b.amount) ||
    !validDate(b.date) ||
    !['expense', 'income'].includes(String(b.type))
  )
    throw new Error('Проверь название, сумму, категорию, тип и дату.')
  for (const key of ['note', 'counterparty', 'subcategory'])
    if (b[key] !== undefined && (typeof b[key] !== 'string' || (b[key] as string).length > 5000))
      throw new Error('Слишком длинный комментарий или реквизиты.')
  return {
    title: b.title.trim(),
    category: b.category.trim(),
    amount: b.amount,
    date: b.date,
    type: String(b.type),
    note: String(b.note ?? ''),
    subcategory: String(b.subcategory ?? ''),
    counterparty: String(b.counterparty ?? '')
  }
}
export async function insertOperation(db: Queryable, raw: unknown) {
  const b = operationInput(raw)
  const r = await db.query(
    `INSERT INTO expenses(id,title,amount,category,type,operation_date,subcategory,counterparty,note) VALUES($1,$2,$3,$4,$5,$6::date,$7,$8,$9) RETURNING ${operationFields}`,
    [
      randomUUID(),
      b.title,
      b.amount.toFixed(2),
      b.category,
      b.type,
      b.date,
      b.subcategory,
      b.counterparty,
      b.note
    ]
  )
  return { ...serial(r.rows[0]), id: String(r.rows[0].id) }
}
export async function insertEntry(db: Queryable, kind: Kind, raw: unknown) {
  const data = validateEntry(kind, raw)
  const id = randomUUID()
  await db.query(`INSERT INTO journal_entries(id,kind,data) VALUES($1,$2,$3::jsonb)`, [
    id,
    kind,
    JSON.stringify(data)
  ])
  return { ...data, id }
}
export const sleepFields = `id,to_char(slept_at,'YYYY-MM-DD"T"HH24:MI') AS "sleptAt",
    to_char(woke_at,'YYYY-MM-DD"T"HH24:MI') AS "wokeAt",note,dream,
    (EXTRACT(EPOCH FROM (woke_at - slept_at)) / 60)::integer AS "durationMinutes"`
export const sleepInput = (body: Record<string, unknown> | undefined) => {
  const { sleptAt, wokeAt, note = '', dream = '' } = body ?? {}
  const minutes = (value: unknown) => {
    if (
      typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(value) ||
      !validDate(value.slice(0, 10))
    )
      return null
    const [year, month, day, hour, minute] = value.match(/\d+/g)!.map(Number)
    return Date.UTC(year, month - 1, day, hour, minute) / 60000
  }
  const start = minutes(sleptAt),
    end = minutes(wokeAt)
  if (start === null || end === null || end <= start || end - start > 36 * 60)
    throw new Error(
      'Проверь время сна и пробуждения: пробуждение должно быть позже, длительность — не больше 36 часов.'
    )
  if (
    typeof note !== 'string' ||
    note.length > 5000 ||
    typeof dream !== 'string' ||
    dream.length > 10000
  )
    throw new Error('Комментарий или описание сновидения слишком длинное.')
  return {
    sleptAt: sleptAt as string,
    wokeAt: wokeAt as string,
    note: note.trim(),
    dream: dream.trim()
  }
}

export async function insertSleep(db: Queryable, raw: Record<string, unknown>) {
  const entry = sleepInput(raw)
  const row = (
    await db.query(
      `INSERT INTO sleep_entries(id,slept_at,woke_at,note,dream) VALUES($1,$2::timestamp,$3::timestamp,$4,$5) RETURNING ${sleepFields}`,
      [randomUUID(), entry.sleptAt, entry.wokeAt, entry.note, entry.dream]
    )
  ).rows[0]
  return row
}
