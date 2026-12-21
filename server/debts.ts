import express from 'express'
import { randomUUID } from 'node:crypto'
import { currencies, loan, movement, remaining } from '../shared/debts.js'
import type { Debt, Payment, Loan, Movement } from '../shared/debts.js'
import type { DB, Queryable } from './database.js'
import { transaction, uuid } from './transaction.js'

export async function migrateDebts(db: Queryable) {
  await db.query(`CREATE TABLE IF NOT EXISTS debts(
    id UUID PRIMARY KEY, direction TEXT NOT NULL CHECK(direction IN ('borrow','lend')),
    person VARCHAR(100) NOT NULL CHECK(trim(person)<>''),currency TEXT NOT NULL CHECK(currency IN ('${currencies.join("','")}')),
    amount NUMERIC(12,2) NOT NULL CHECK(amount>0), start_date DATE NOT NULL,
    due DATE CHECK(due>=start_date),note VARCHAR(2000) NOT NULL DEFAULT '',created_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
  await db.query(`CREATE TABLE IF NOT EXISTS debt_payments(
    id UUID PRIMARY KEY,debt_id UUID NOT NULL REFERENCES debts(id) ON DELETE RESTRICT,
    amount NUMERIC(12,2) NOT NULL CHECK(amount>0), paid_on DATE NOT NULL,
    note VARCHAR(2000) NOT NULL DEFAULT '',created_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
  await db.query('CREATE INDEX IF NOT EXISTS debt_history ON debt_payments(debt_id,paid_on)')
}

const fields = `id,direction,person,currency,amount::float8,to_char(start_date,'YYYY-MM-DD') AS date,COALESCE(to_char(due,'YYYY-MM-DD'),'') AS due,note`
const payFields = `id,amount::float8,to_char(paid_on,'YYYY-MM-DD') AS date,note`
export async function listDebts(db: Queryable): Promise<Debt[]> {
  const { rows } = await db.query(`SELECT ${fields},COALESCE((SELECT json_agg(p) FROM
    (SELECT ${payFields} FROM debt_payments WHERE debt_id=d.id ORDER BY paid_on,created_at,id) p),'[]') AS payments
    FROM debts d ORDER BY start_date DESC,created_at DESC`)
  return rows as Debt[]
}
// Every writer locks the same parent first. Read its children in a fresh READ COMMITTED statement.
export async function lockDebt(db: Queryable, id: string) {
  const row = (await db.query(`SELECT ${fields} FROM debts WHERE id=$1 FOR UPDATE`, [uuid(id)]))
    .rows[0]
  if (!row) throw new Error('Долг не найден. Обнови список.')
  const payments = (await db.query(`SELECT ${payFields} FROM debt_payments WHERE debt_id=$1`, [id]))
    .rows as Payment[]
  return { ...row, payments } as Debt
}
export async function saveDebt(db: Queryable, input: Loan, id?: string) {
  const d = loan(input)
  const values = [
    id ?? randomUUID(),
    d.direction,
    d.person,
    d.currency,
    d.amount.toFixed(2),
    d.date,
    d.due || null,
    d.note
  ]
  if (id) {
    const old = await lockDebt(db, id)
    if (old.payments.length && (old.direction !== d.direction || old.currency !== d.currency))
      throw new Error('Нельзя изменить валюту или направление займа с погашениями.')
    remaining(d, old.payments)
    await db.query(
      'UPDATE debts SET direction=$2,person=$3,currency=$4,amount=$5,start_date=$6,due=$7,note=$8 WHERE id=$1',
      values
    )
  } else
    await db.query(
      'INSERT INTO debts(id,direction,person,currency,amount,start_date,due,note) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      values
    )
  return String(values[0])
}
export async function savePayment(db: Queryable, debtId: string, input: Movement, id?: string) {
  const d = await lockDebt(db, debtId)
  if (id && !d.payments.some((p) => p.id === uuid(id))) throw new Error('Погашение не найдено.')
  const p = movement(input)
  remaining(d, [...d.payments.filter((x) => x.id !== id), p])
  const key = id ?? randomUUID()
  await db.query(
    id
      ? 'UPDATE debt_payments SET amount=$3,paid_on=$4,note=$5 WHERE id=$1 AND debt_id=$2'
      : 'INSERT INTO debt_payments(id,debt_id,amount,paid_on,note) VALUES($1,$2,$3,$4,$5)',
    [key, debtId, p.amount.toFixed(2), p.date, p.note]
  )
  return key
}
export async function deleteMovement(db: Queryable, id: string, payment?: string) {
  const d = await lockDebt(db, id)
  if (!payment && d.payments.length) throw new Error('Сначала удали связанные погашения.')
  if (payment) {
    if (!d.payments.some((p) => p.id === uuid(payment))) throw new Error('Погашение уже удалено.')
    await db.query('DELETE FROM debt_payments WHERE id=$1 AND debt_id=$2', [payment, id])
  } else await db.query('DELETE FROM debts WHERE id=$1', [id])
}
export function debtApi(db: DB) {
  const router = express.Router()
  router.get('/', async (_, res) => res.json(await listDebts(db)))
  router.post('/', async (req, res) =>
    res.status(201).json({ id: await transaction(db, (c) => saveDebt(c, req.body)) })
  )
  router.put('/:id', async (req, res) =>
    res.json({ id: await transaction(db, (c) => saveDebt(c, req.body, req.params.id)) })
  )
  router.post('/:id/payments', async (req, res) =>
    res
      .status(201)
      .json({ id: await transaction(db, (c) => savePayment(c, req.params.id, req.body)) })
  )
  router.put('/:id/payments/:payment', async (req, res) =>
    res.json({
      id: await transaction(db, (c) => savePayment(c, req.params.id, req.body, req.params.payment))
    })
  )
  router.delete('/:id{/:segment/:payment}', async (req, res) => {
    if (req.params.segment && req.params.segment !== 'payments')
      throw new Error('Неизвестная операция.')
    await transaction(db, (c) => deleteMovement(c, req.params.id, req.params.payment))
    res.status(204).end()
  })
  return router
}
