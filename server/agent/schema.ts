import type { Queryable } from '../database.js'

export const tables = [
  'journal_entries',
  'meal_notes',
  'sleep_entries',
  'expenses',
  'debts',
  'debt_payments'
]
export async function migrateAgent(db: Queryable) {
  await db.query(`CREATE TABLE IF NOT EXISTS agent_actions(
    id UUID PRIMARY KEY, message_key TEXT NOT NULL, position INTEGER NOT NULL,
    target TEXT NOT NULL CHECK(target IN ('${tables.join("','")}')), record_id UUID NOT NULL,
    parent_id UUID, summary TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    undone_at TIMESTAMPTZ, UNIQUE(message_key,position))`)
  await db.query('CREATE INDEX IF NOT EXISTS agent_recent ON agent_actions(created_at DESC)')
}
