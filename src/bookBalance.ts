import { principalFlows, type Debt } from '../shared/debts'
type MoneyOperation = { type: 'income' | 'expense'; amount: number; date: string }

// Future-dated entries have not changed today's available money yet.
export function bookBalance(operations: MoneyOperation[], asOf: string, debts: Debt[] = []): number {
  const transfers = principalFlows(debts).reduce((sum, p) =>
    p.currency === 'RUB' && p.date <= asOf ? sum + p.delta : sum, 0)
  return operations
    .filter((operation) => operation.date <= asOf)
    .reduce((cents, operation) => cents + Math.round(operation.amount * 100) *
      (operation.type === 'income' ? 1 : -1), transfers) / 100
}
