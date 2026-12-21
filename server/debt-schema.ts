import { currencies } from '../shared/debts.js'
import type { Queryable } from './database.js'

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
