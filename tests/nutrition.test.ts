import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import {
  analyze,
  dailyIndex,
  dayOffset,
  defaults,
  measures,
  preferences,
  portion
} from '../shared/nutrition.js'
import { catalog } from '../shared/catalog.js'
import { validateEntry } from '../shared/journals.js'
import { createMealTemplatesApi } from '../server/meal-templates.js'
import { createApi } from '../server/api.js'
import { migrate } from '../server/database.js'
import { testDatabase } from './db.js'

const date = '2024-03-01'
const vitamin = measures.find((m) => m.key === 'd')!
const prefs = preferences({ ...defaults, profile: 'male', windows: { d: 3 } })
test('Rolling dates span leap day, daily UL remains visible below the average target ceiling', () => {
  const rows = dailyIndex([
    { date, d: 0, grams: 50 },
    { date: '2024-02-29', d: 200, grams: 55 },
    { date: '2024-02-28', d: 1, grams: 100 },
    { date: '2024-02-27', d: 10000, grams: 100 }
  ])
  const result = analyze(rows, date, vitamin, prefs)
  assert.equal(result.average, 37)
  assert.equal(result.total, 111)
  assert.equal(result.complete, true)
  assert.equal(result.high.length, 1)
  assert.equal(result.high[0].date, '2024-02-29')
  assert.equal(result.target, 15)
  assert.equal(analyze(rows, dayOffset(date, 3), vitamin, prefs).average, null)
  assert.equal(dayOffset('2026-01-01', -1), '2025-12-31')
})
test('Incomplete days, known zeros, partial manual meals and profile bounds stay distinct', () => {
  const product = validateEntry('meals', {
    date,
    name: 'Тест',
    meal: 'Обед',
    grams: 50,
    d: 200,
    kcal: 100
  })
  assert.equal(portion(product, 'd'), 100)
  assert.equal(portion(product, 'fiber'), null)
  assert.equal(portion({ mode: 'manual', kcal: 50 }, 'kcal'), 50)
  const result = analyze(dailyIndex([product, { date }]), date, vitamin, prefs)
  assert.equal(result.complete, false)
  assert.equal(result.observed, 1)
  assert.equal(result.high.length, 0)
  assert.equal(result.average, 100)
  assert.equal(result.history[2].known, 1)
  assert.equal(result.history[2].total, 2)
  assert.equal(analyze(dailyIndex([]), date, vitamin, defaults).percent, null)
  for (const bad of [
    { days: 0 },
    { profile: 'x' },
    { windows: { d: 2.5 } },
    { targets: { d: -1 } },
    { targets: { fake: 1 } }
  ])
    assert.throws(() => preferences({ ...prefs, ...bad }))
  for (const d of [-1, NaN, '15', Infinity])
    assert.throws(() => validateEntry('products', { name: 'X', d }))
  for (const food of catalog) assert.ok(validateEntry('products', food).source)
})
test('Templates preserve composition snapshots and user preferences survive migrations', async (t) => {
  const db = await testDatabase()
  await migrate(db)
  const server = express().use(createMealTemplatesApi(db)).use(createApi(db)).listen(0, '127.0.0.1')
  await new Promise<void>((ok) => server.once('listening', ok))
  t.after(async () => {
    server.close()
    await db.end()
  })
  async function send(path: string, method = 'GET', body?: unknown) {
    const res = await fetch(
      'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api/' + path,
      { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    )
    assert.ok(res.ok)
    return res.json()
  }
  await send('nutrition', 'PUT', prefs)
  const name = 'X'
  const product = await send('journal/products', 'POST', { name, ca: 20, source: 'Этикетка' })
  const tpl = await send('meal-templates', 'POST', {
    title: 'Тест',
    items: [
      { name, grams: 250 },
      { name: catalog[0].name, grams: 50 }
    ]
  })
  await send('meal-templates/' + tpl.id + '/use', 'POST', { date, meal: 'Обед' })
  await send('journal/products/' + product.id, 'PUT', { name, ca: 700 })
  await migrate(db)
  assert.deepEqual(await send('nutrition'), prefs)
  const rows = await send('journal/meals')
  const item = rows.find((x: any) => x.name === name)
  assert.equal(portion(item, 'ca'), 50)
  assert.equal(item.source, 'Этикетка')
  assert.equal(item.kcal, null)
  assert.ok(rows.some((x: any) => x.source.includes('170685')))
})

test('Whole-dish fibre and micros do not get scaled by portion weight', () => {
  const entry = validateEntry('meals', {
    date,
    name: 'Блюдо',
    meal: 'Ужин',
    mode: 'manual',
    kcal: 120,
    protein: 7,
    fat: 3,
    carbs: 15,
    fiber: 2.5,
    fe: 1.2
  })
  assert.equal(portion(entry, 'fiber'), 2.5)
  assert.equal(portion(entry, 'fe'), 1.2)
  assert.equal(portion(entry, 'd'), null)
})
