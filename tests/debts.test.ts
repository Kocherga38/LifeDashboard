import test from 'node:test'
import assert from 'node:assert/strict'
import { testDatabase } from './db.js'
import { migrate } from '../server/database.js'
import { createApi } from '../server/api.js'
import { debtState, debtTotals, loan } from '../shared/debts.js'
import { bookBalance } from '../src/bookBalance.js'
import { buildOperationStatement } from '../src/operationStatement.js'

const base = {
  person: 'А',
  direction: 'borrow',
  amount: 100.3,
  currency: 'RUB',
  date: '2020-01-03',
  due: '2020-02-01'
}
test('Loan currency, precision and dates', () => {
  for (const bad of [
    { currency: 'XYZ' },
    { direction: 'income' },
    { amount: 1.002 },
    { amount: '1' },
    { amount: 0 },
    { due: '2020-01-01' },
    { date: '2099-01-01' }
  ])
    assert.throws(() => loan({ ...base, ...bad }, '2021-01-01'))
})
test('Principal, partial payments, corrections and reopening survive migration without changing earnings', async (t) => {
  const db = await testDatabase()
  await migrate(db)
  const server = createApi(db).listen(0, '127.0.0.1')
  await new Promise<void>((ok) => server.once('listening', ok))
  t.after(async () => {
    server.close()
    await db.end()
  })
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api/'
  async function req(path = 'debts', method = 'GET', body?: unknown, status = 200) {
    const r = await fetch(url + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    const data = r.status === 204 ? null : await r.json()
    assert.equal(r.status, status, JSON.stringify(data))
    return data
  }
  const { id } = await req('debts', 'POST', base, 201)
  await req('debts', 'POST', { ...base, currency: 'EUR', direction: 'lend' }, 201)
  await req('debts', 'POST', { ...base, direction: 'lend', amount: 1 }, 201)
  const path = 'debts/' + id,
    payments = path + '/payments'
  const payment = { amount: 0.1, date: '2020-01-04' }
  const p = payments + '/' + (await req(payments, 'POST', payment, 201)).id
  await req(payments, 'POST', { ...payment, date: '2020-01-01' }, 400)
  await req(payments, 'POST', { ...payment, amount: 101 }, 400)
  await req(path, 'PUT', { ...base, currency: 'USD' }, 400)
  await req(path, 'PUT', { ...base, amount: 0.01 }, 400)
  await req(path, 'DELETE', undefined, 400)
  await req(p, 'PUT', { ...payment, amount: 0.3 })
  await migrate(db)
  const debts = await req()
  assert.equal(bookBalance([], '2020-01-03', debts), 99.3)
  assert.equal(bookBalance([], '2020-01-04', debts), 99)
  assert.deepEqual(new Map(debtTotals(debts)).get('RUB'), { borrow: 10000, lend: 100 })
  assert.deepEqual(await req('expenses'), [])
  assert.match(buildOperationStatement([], '', '', new Date(), debts).text, /Погашение/)
  const state = async () =>
    debtState(
      (await req()).find((d: any) => d.id === id),
      '2020-03-01'
    )
  assert.equal((await state()).status, 'Просрочен')
  const last = await req(payments, 'POST', { ...payment, amount: 100 }, 201)
  assert.equal((await state()).status, 'Закрыт')
  await req(payments + '/' + last.id, 'DELETE', undefined, 204)
  assert.equal((await state()).left, 10000)
  await req(p, 'DELETE', undefined, 204)
  await req(path, 'DELETE', undefined, 204)
  const backup = await req('export')
  assert.equal(backup.debt_payments.length, 0)
  assert.ok(
    backup.activity_log.some((r: any) => r.table_name === 'debt_payments' && r.action === 'delete')
  )
})
