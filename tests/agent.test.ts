import { test } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { randomBytes } from 'node:crypto'
import { testDatabase } from './db.js'
import { migrate } from '../server/database.js'
import { agentApi } from '../server/agent/api.js'
import { localModels } from '../server/agent/models.js'
import { prepare } from '../server/agent/actions.js'
import { wav } from '../src/audio.js'
import { exportData } from '../server/activity-log.js'

const weight = { kind: 'weight', date: 'today', value: 73400, unit: 'g' }
const expense = {
  kind: 'expense',
  date: 'today',
  title: 'Магазин',
  category: 'Продукты',
  amount: 600,
  currency: 'RUB'
}
const debt = {
  kind: 'debt',
  date: 'today',
  direction: 'borrow',
  person: 'Тест',
  currency: 'EUR',
  amount: 123.45
}
const actions = [
  weight,
  { kind: 'sleep', date: 'today', start: '01:30', end: '09:00' },
  { kind: 'meal', name: 'Каша с рыбой', meal: 'Завтрак', date: 'today' },
  { kind: 'meal', name: 'Рис с рыбой', meal: 'Обед', date: 'today' },
  expense,
  { ...expense, title: 'Билет', category: 'Транспорт', amount: 150 },
  debt,
  { kind: 'meal', name: 'Гречка, варёная', meal: 'Ужин', date: 'today', grams: 200 },
  { kind: 'clarify', question: 'Уточни массу.' },
  { ...expense, currency: 'USD' },
  { kind: 'delete' },
  { ...weight, sql: 'invalid' }
]
test('Strict command types, overnight sleep, validation of currency and relative dates', async () => {
  const db = await testDatabase()
  try {
    const today = '2024-03-01'
    assert.match(
      (await prepare(db, { kind: 'sleep', date: 'yesterday', start: '23:00', end: '07:30' }, today))
        .summary,
      /2024-02-28 23:00 — 2024-02-29 07:30/
    )
    assert.match((await prepare(db, weight, today)).summary, /73.4/)
    for (const invalid of [
      { ...weight, unit: 'liters' },
      { ...weight, date: '2024-02-30' },
      { ...weight, value: 1e10 },
      { ...expense, currency: 'USD' },
      { ...expense, amount: 0.123 },
      { ...expense, amount: '1' },
      { ...debt, person: '' },
      { ...weight, table: 'expenses' },
      null,
      [],
      { kind: 'sleep', start: '25:00', end: '09:00', date: 'today' }
    ])
      await assert.rejects(prepare(db, invalid, today))
  } finally {
    await db.end()
  }
})
async function apiServer(app: express.Express) {
  const server = app.listen(0, '127.0.0.1')
  await new Promise<void>((resolve) => server.once('listening', resolve))
  return {
    url: 'http://127.0.0.1:' + (server.address() as { port: number }).port,
    close: () => server.close()
  }
}
test('Loopback model HTTP adapters: multipart WAV, structured outputs, alternative API, no redirects', async (t) => {
  const fake = express()
  let audio = '',
    schema = false
  fake.post('/inference', express.raw({ type: () => true }), (req, res) => {
    audio = req.body.toString('latin1')
    res.json({ text: 'тест' })
  })
  fake.use(express.json())
  fake.post('/api/chat', (req, res) => {
    const commands = req.body.format.properties.actions.items.oneOf
    const meal = commands.find((c: any) => c.properties.kind.const === 'meal')
    schema = commands.length === 8 && meal.required.includes('meal') &&
      meal.properties.milliliters.type === 'number' && meal.properties.quantity.type === 'string'
    assert.match(req.body.messages[0].content, /Не заменяй мл граммами/)
    assert.match(req.body.messages[0].content, /Никогда не ставь 0 или null/)
    res.json({ message: { content: JSON.stringify({ actions: [weight] }) } })
  })
  fake.post('/v1/chat/completions', (req, res) =>
    res.json({ choices: [{ message: { content: JSON.stringify({ actions: [expense] }) } }] })
  )
  const { url, close } = await apiServer(fake)
  t.after(() => {
    close()
  })
  const redirect = await apiServer(
    express().post('/inference', (_, res) => res.redirect(307, url + '/inference'))
  )
  t.after(() => {
    redirect.close()
  })
  await assert.rejects(
    localModels({ TRELLIS_WHISPER_URL: redirect.url }).transcribe(Buffer.from('test'))
  )
  const env = { TRELLIS_LLM_URL: url, TRELLIS_WHISPER_URL: url }
  const models = localModels(env)
  assert.equal(
    await models.transcribe(Buffer.from(await wav(new Float32Array(20)).arrayBuffer())),
    'тест'
  )
  assert.match(audio, /name="file"; filename="voice.wav"/)
  assert.match(audio, /RIFF/)
  assert.deepEqual(await models.interpret('тест', '2024-03-01'), { actions: [weight] })
  assert.ok(schema)
  assert.deepEqual(
    await localModels({ ...env, TRELLIS_LLM_API: 'openai' }).interpret('тест', '2024-03-01'),
    { actions: [expense] }
  )
  for (const endpoint of [
    'https://example.com',
    'http://localhost:3000',
    'http://user@127.0.0.1:8080',
    'http://127.0.0.1:8080/a'
  ])
    await assert.rejects(localModels({ TRELLIS_LLM_URL: endpoint }).interpret('тест', '2024-03-01'))
})
test('Voice preview, explicit confirmation, atomic writes, duplicate protection and guarded undo', async (t) => {
  const db = await testDatabase()
  await migrate(db)
  const secret = randomBytes(32).toString('hex')
  const transcript = 'Приватная тестовая фраза'
  let proposed = actions
  const app = express().use(
    '/api/agent',
    agentApi(
      db,
      {
        transcribe: async () => transcript,
        interpret: async () => ({ actions: proposed })
      },
      secret
    )
  )
  const { url, close } = await apiServer(app)
  t.after(async () => {
    close()
    await db.end()
  })
  const base = url + '/api/agent/'
  async function send(path: string, body?: unknown, status = 200) {
    const audio = body instanceof Blob
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + secret,
        'Content-Type': audio ? 'audio/wav' : 'application/json'
      },
      body: audio ? body : JSON.stringify(body)
    })
    const data = response.status === 204 ? null : await response.json()
    assert.equal(response.status, status, JSON.stringify(data))
    return data
  }
  assert.equal((await fetch(base + 'history')).status, 401)
  assert.equal(
    (
      await fetch(base + 'session', {
        method: 'POST',
        headers: { Origin: 'https://example.com', 'X-Trellis-Agent': 'browser' }
      })
    ).status,
    403
  )
  assert.equal(
    (
      await fetch(base + 'session', {
        method: 'POST',
        headers: { Origin: url, 'X-Trellis-Agent': 'browser' }
      })
    ).status,
    200
  )
  await send('preview', new Blob(['junk']), 400)
  const cancelled = await send('preview', { text: 'Не сохранять' })
  assert.equal(
    (
      await fetch(base + 'preview/' + cancelled.id, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer ' + secret }
      })
    ).status,
    204
  )
  await send('confirm', { id: cancelled.id, confirmed: true, positions: [0] }, 400)
  const preview = await send('preview', wav(new Float32Array(800)))
  assert.equal(preview.text, transcript)
  assert.equal(preview.issues.length, 4)
  assert.equal(preview.actions.length, 8)
  const duplicate = await send('preview', { text: transcript })
  const payload = { id: preview.id, positions: [0, 1, 2, 3, 4, 5, 6, 7], confirmed: true }
  await send('confirm', { ...payload, confirmed: false }, 400)
  await send('confirm', { ...payload, positions: [0, 8] }, 400)
  assert.deepEqual(await send('history'), [])
  assert.equal((await db.query('SELECT * FROM expenses')).rows.length, 0)
  await db.query(`CREATE FUNCTION refuse_agent_test() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'injected database error'; END; $$ LANGUAGE plpgsql`)
  await db.query(
    'CREATE TRIGGER refuse_agent BEFORE INSERT ON debts FOR EACH ROW EXECUTE FUNCTION refuse_agent_test()'
  )
  await send('confirm', payload, 503)
  assert.deepEqual(await send('history'), [])
  assert.equal((await db.query('SELECT * FROM expenses')).rows.length, 0)
  assert.equal((await db.query('SELECT * FROM journal_entries')).rows.length, 0)
  await db.query('DROP TRIGGER refuse_agent ON debts')
  const saved = await send('confirm', payload, 201)
  await send('confirm', payload, 400)
  await send('confirm', { ...payload, id: duplicate.id }, 409)
  assert.equal((await send('preview', { text: transcript })).actions.length, 0)
  const backup = (await exportData(db)) as any
  assert.ok(!JSON.stringify(backup).includes(transcript))
  assert.equal(backup.expenses.length, 2)
  assert.equal(
    backup.expenses.reduce((s: number, r: any) => s + Number(r.amount), 0),
    750
  )
  assert.equal(backup.meal_notes.length, 2)
  assert.equal(backup.sleep_entries.length, 1)
  assert.equal(backup.journal_entries.find((r: any) => r.kind === 'weights').data.weight, 73.4)
  assert.equal(backup.journal_entries.find((r: any) => r.kind === 'meals').data.kcal, 92)
  assert.equal(backup.agent_actions.length, 8)
  await migrate(db)
  await db.query('UPDATE expenses SET amount=601 WHERE id=$1', [saved[4].record])
  await send(saved[4].id + '/undo', { confirmed: true }, 400)
  await send(saved[5].id + '/undo', { confirmed: true }, 204)
  await send(saved[5].id + '/undo', { confirmed: true }, 400)
  proposed = [{ ...debt, kind: 'repay', amount: 50 }]
  const repay = await send('preview', { text: 'Вернул часть' })
  const [payment] = await send('confirm', { id: repay.id, confirmed: true, positions: [0] }, 201)
  await send(saved[6].id + '/undo', { confirmed: true }, 400)
  await send(payment.id + '/undo', { confirmed: true }, 204)
  await send(saved[6].id + '/undo', { confirmed: true }, 204)
  assert.equal((await db.query('SELECT * FROM debts')).rows.length, 0)
  assert.equal((await send('history')).filter((h: any) => h.undone_at).length, 3)
})

test('Weighed meals without a meal label use the food diary, aliases and trusted nutrient snapshots', async () => {
  const db = await testDatabase()
  try {
    await migrate(db)
    const today = '2026-12-21'
    const meal = { kind: 'meal', date: 'today', grams: 200 }
    const buckwheat = await prepare(db, { ...meal, name: 'гречка' }, today)
    assert.equal(buckwheat.table, 'journal_entries')
    assert.match(buckwheat.summary, /Не указан.*≈ Гречка, варёная.*184 ккал/)
    await buckwheat.apply(db)
    const dry = await prepare(db, { ...meal, name: 'сухая гречка', meal: 'Завтрак' }, today)
    assert.match(dry.summary, /692 ккал/)
    await dry.apply(db)
    const fish = await prepare(db, { ...meal, name: 'рыба', grams: 150, meal: 'Завтрак' }, today)
    assert.match(fish.summary, /состав неизвестен/)
    await fish.apply(db)
    const note = await prepare(db, { kind: 'meal', date: today, name: 'гречка' }, today)
    assert.equal(note.table, 'meal_notes')
    await note.apply(db)
    const mixed = await prepare(db, { ...meal, name: 'гречка с маслом' }, today)
    assert.match(mixed.summary, /состав неизвестен/)
    const exact = await prepare(db, { ...meal, name: '  ГРЕЧКА ВАРЕНАЯ  ' }, today)
    assert.match(exact.summary, /184 ккал/)
    assert.doesNotMatch(exact.summary, /≈/)
    const rows = (await db.query("SELECT data FROM journal_entries WHERE kind='meals'")).rows.map(r => r.data)
    const cooked = rows.find(r => r.name === 'Гречка, варёная')
    assert.equal(cooked.meal, 'Не указан')
    assert.equal(cooked.kcal, 92)
    assert.equal(cooked.mg, 51)
    assert.match(cooked.source, /FDC 170686/)
    assert.match(cooked.note, /Приблизительное сопоставление/)
    const unknown = rows.find(r => r.name === 'рыба')
    assert.equal(unknown.grams, 150)
    assert.equal(unknown.kcal, null)
    assert.equal(unknown.protein, null)
    assert.equal(unknown.mg, undefined)
    assert.equal((await db.query('SELECT * FROM meal_notes')).rows.length, 1)
    await db.query("INSERT INTO journal_entries(id,kind,data) VALUES(gen_random_uuid(),'products',$1::jsonb)", [
      JSON.stringify({ name: 'Гречка', kcal: 111, protein: 4, source: 'Этикетка' })
    ])
    const custom = await prepare(db, { ...meal, name: 'гречка' }, today)
    assert.match(custom.summary, /222 ккал.*Этикетка/)
    assert.doesNotMatch(custom.summary, /≈/)
    await db.query("INSERT INTO journal_entries(id,kind,data) VALUES(gen_random_uuid(),'products',$1::jsonb)", [
      JSON.stringify({ name: 'ГРЕЧКА', kcal: 114 })
    ])
    await assert.rejects(prepare(db, { ...meal, name: 'гречка' }, today), /Несколько продуктов/)
  } finally {
    await db.end()
  }
})

test('Progress stream reports real stage boundaries, transcript, errors and cancellation without writes', async (t) => {
  const db = await testDatabase()
  await migrate(db)
  const secret = randomBytes(32).toString('hex')
  const transcript = 'Сегодня вес 73,4 кг'
  let releaseSpeech!: () => void
  let releaseModel!: () => void
  const speechGate = new Promise<void>(resolve => { releaseSpeech = resolve })
  const modelGate = new Promise<void>(resolve => { releaseModel = resolve })
  let mode: 'gated' | 'error' | 'cancel' | 'normal' = 'gated'
  let cancelled!: () => void
  const aborted = new Promise<void>(resolve => { cancelled = resolve })
  const app = express().use('/api/agent', agentApi(db, {
    transcribe: async () => { if (mode === 'gated') await speechGate; return transcript },
    interpret: async (_text, _today, signal) => {
      if (mode === 'gated') await modelGate
      if (mode === 'error') throw new Error('Модель недоступна.')
      if (mode === 'cancel') await new Promise<void>((_, reject) => {
        signal!.addEventListener('abort', () => { cancelled(); reject(new Error('cancelled')) }, { once: true })
      })
      return { actions: [weight] }
    }
  }, secret, () => [{ at: new Date().toISOString(), source: 'services', level: 'warn', message: 'Тестовый вывод сервиса' }]))
  const { url, close } = await apiServer(app)
  t.after(async () => { releaseSpeech(); releaseModel(); close(); await db.end() })
  const { readAgentPreview } = await import('../src/agent-progress.js')
  const { agentProgressType } = await import('../shared/agent-progress.js')
  async function send(body: Blob | string, signal?: AbortSignal, logs = false) {
    return fetch(url + '/api/agent/preview', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + secret, Accept: agentProgressType,
        ...(logs ? { 'X-Trellis-Diagnostics': '1' } : {}),
        'Content-Type': typeof body === 'string' ? 'application/json' : 'audio/wav' },
      body, signal
    })
  }
  const stages: string[] = []
  const voice = await send(wav(new Float32Array(800)))
  assert.match(voice.headers.get('content-type')!, /application\/x-ndjson/)
  const preview = await readAgentPreview(voice, (stage, text) => {
    stages.push(stage)
    if (stage === 'transcribing') releaseSpeech()
    if (stage === 'interpreting') {
      assert.equal(text, transcript)
      releaseModel()
    }
  })
  assert.deepEqual(stages, ['transcribing', 'interpreting', 'preparing'])
  assert.equal(preview.text, transcript)
  assert.equal(preview.actions.length, 1)
  assert.equal((await db.query('SELECT * FROM journal_entries')).rows.length, 0)
  mode = 'error'
  const failed = await send(JSON.stringify({ text: 'Тест ошибки' }), undefined, true)
  const logEntries: import('../shared/agent-progress.js').DiagnosticEntry[] = []
  const errorStages: string[] = []
  await assert.rejects(readAgentPreview(failed, stage => errorStages.push(stage), entry => logEntries.push(entry)), /Модель недоступна/)
  assert.deepEqual(errorStages, ['interpreting'])
  assert.match(JSON.stringify(logEntries), /Тест ошибки/)
  assert.match(JSON.stringify(logEntries), /Модель недоступна/)
  assert.match(JSON.stringify(logEntries), /Тестовый вывод сервиса/)
  const legacyFailure = await send(JSON.stringify({ text: 'Без диагностики' }))
  assert.doesNotMatch(await legacyFailure.text(), /"type":"log"/)
  mode = 'cancel'
  const controller = new AbortController()
  const pending = await send(JSON.stringify({ text: 'Тест отмены' }), controller.signal)
  await assert.rejects(readAgentPreview(pending, stage => {
    if (stage === 'interpreting') controller.abort()
  }))
  await aborted
  mode = 'normal'
  // Client disconnect releases the single interpreter lock without creating a draft or writing data.
  let retry: Response | undefined
  for (let i = 0; i < 20; i++) {
    retry = await send(JSON.stringify({ text: 'Тест повтора' }))
    if (retry.status !== 429) break
    await retry.text()
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  const later = await readAgentPreview(retry!, () => {})
  assert.equal(later.actions.length, 1)
  assert.equal((await db.query('SELECT * FROM agent_actions')).rows.length, 0)
})

test('Model diagnostics distinguish HTTP, transport and parse errors without exposing thinking or credentials', async (t) => {
  const { redactDiagnostic } = await import('../server/agent/diagnostics.js')
  const entries: import('../shared/agent-progress.js').DiagnosticEntry[] = []
  let mode = 'http'
  const fake = express().post('/api/chat', (_, res) => {
    if (mode === 'http') res.status(404).json({ error: 'model not found; Bearer abc-secret' })
    else if (mode === 'invalid-http') res.type('json').send('not JSON')
    else if (mode === 'invalid-content') res.json({ message: { content: 'not commands', thinking: 'PRIVATE_THINKING' } })
    else res.json({ message: { content: JSON.stringify({ actions: [weight] }), thinking: 'PRIVATE_THINKING' },
      eval_count: 100, total_duration: 123000000 })
  })
  const { url, close } = await apiServer(fake)
  t.after(close)
  const model = localModels({ TRELLIS_LLM_URL: url })
  const run = () => model.interpret('тест', '2024-03-01', undefined, entry => entries.push(entry))
  await assert.rejects(run(), /HTTP 404/)
  assert.match(JSON.stringify(entries), /model not found/)
  assert.doesNotMatch(JSON.stringify(entries), /abc-secret/)
  mode = 'invalid-http'
  await assert.rejects(run(), /некорректный JSON/)
  mode = 'invalid-content'
  await assert.rejects(run(), /некорректный ответ/)
  assert.match(JSON.stringify(entries), /not commands/)
  mode = 'success'
  assert.deepEqual(await run(), { actions: [weight] })
  assert.match(JSON.stringify(entries), /eval_count/)
  assert.match(JSON.stringify(entries), /POST http:\/\/127\.0\.0\.1/)
  assert.doesNotMatch(JSON.stringify(entries), /PRIVATE_THINKING|Ты извлекаешь факты/)
  assert.equal(redactDiagnostic('value: my-secret', { TRELLIS_AGENT_TOKEN: 'my-secret' }), 'value: [скрыто]')
  const closed = await apiServer(express())
  closed.close()
  await assert.rejects(localModels({ TRELLIS_LLM_URL: closed.url }).interpret('test', '2024-03-01', undefined, e => entries.push(e)))
  assert.match(JSON.stringify(entries), /ECONNREFUSED|fetch failed/)
})

test('Food quantities with unknown mass survive preview and confirmation; units remain truthful', async (t) => {
  const db = await testDatabase()
  await migrate(db)
  const secret = randomBytes(32).toString('hex')
  const food = (name: string, fields: Record<string, unknown> = {}) => ({ kind: 'meal', date: 'today', name, ...fields })
  // Simulate a model filling optional grams with zero instead of omitting it.
  // Synthetic products/quantities; no real user transcript is stored in this fixture.
  let proposed = [
    food('гречка', { grams: 100 }),
    ...['молоко', 'сахар', 'соль', 'рис', 'тунец', 'кукуруза', 'соус', 'капуста'].map(name => food(name, { grams: 0 })),
    food('банан', { grams: 80 }),
    food('яблоко', { grams: 150 })
  ]
  const { url, close } = await apiServer(express().use('/api/agent', agentApi(db, {
    transcribe: async () => 'Тестовая речь',
    interpret: async () => ({ actions: proposed })
  }, secret)))
  t.after(async () => { close(); await db.end() })
  const send = async (path: string, body: unknown, status = 200) => {
    const response = await fetch(url + '/api/agent/' + path, { method: 'POST',
      headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
      body: JSON.stringify(body) })
    const data = await response.json()
    assert.equal(response.status, status, JSON.stringify(data))
    return data
  }
  const old = await send('preview', { text: 'Тест старой модели' })
  assert.equal(old.actions.length, 11)
  assert.deepEqual(old.issues, [])
  assert.equal(old.actions.filter((a: any) => a.summary.includes('заметка без массы и расчёта')).length, 8)
  assert.match(old.actions[1].summary, /Не указан.*молоко.*заметка без массы/)
  assert.equal((await db.query('SELECT * FROM meal_notes')).rows.length, 0)
  await send('confirm', { id: old.id, positions: old.actions.map((a: any) => a.position), confirmed: true }, 201)
  assert.equal((await db.query('SELECT * FROM meal_notes')).rows.length, 8)
  assert.equal((await db.query("SELECT * FROM journal_entries WHERE kind='meals'")).rows.length, 3)

  proposed = [
    food('молоко', { meal: 'Завтрак', quantity: '40–60 мл', grams: 0 }),
    food('сахар', { meal: 'Завтрак', quantity: 'немного', grams: null }),
    food('рис', { meal: 'Обед' }),
    food('кефир 3,2%', { meal: 'Ужин', milliliters: 250, grams: 0 }),
    food('гречка варёная', { meal: 'Завтрак', grams: 200 }),
    food('соль', { meal: 'Обед', grams: -2 }),
    food('яблоко', { meal: 'Перекус', grams: 100, milliliters: 100 })
  ]
  const revised = await send('preview', { text: 'Тест новой модели' })
  assert.equal(revised.actions.length, 5)
  assert.deepEqual(revised.issues, [
    '№6 · соль · Масса должна быть положительным числом в граммах.',
    '№7 · яблоко · Указано несколько разных количеств. Уточни массу, объём или описание количества.'
  ])
  assert.match(revised.actions[0].summary, /Завтрак.*молоко.*40–60 мл.*заметка/)
  assert.match(revised.actions[1].summary, /Завтрак.*сахар.*немного/)
  assert.match(revised.actions[2].summary, /Обед.*рис.*заметка/)
  assert.match(revised.actions[3].summary, /Ужин.*кефир 3,2%.*250 мл.*заметка/)
  assert.doesNotMatch(revised.actions[3].summary, /250 г/)
  assert.match(revised.actions[4].summary, /Завтрак.*184 ккал/)
  await send('confirm', { id: revised.id, positions: revised.actions.map((a: any) => a.position), confirmed: true }, 201)
  const notes = (await db.query('SELECT meal,description FROM meal_notes')).rows
  assert.ok(notes.some(r => r.meal === 'Ужин' && r.description === 'кефир 3,2% · 250 мл'))
  assert.ok(notes.some(r => r.meal === 'Завтрак' && r.description === 'молоко · 40–60 мл'))
  assert.ok(notes.some(r => r.meal === 'Завтрак' && r.description === 'сахар · немного'))
  assert.equal((await db.query("SELECT * FROM journal_entries WHERE kind='meals'")).rows.length, 4)
  // The forgiving food-only fallback must never allow invalid weight or finance.
  for (const invalid of [{ ...weight, value: 0 }, { ...expense, amount: 0 }, food('рыба', { grams: '100' }),
    food('рыба', { milliliters: -1 }), food('рыба', { grams: 100, kcal: 50 })]) {
    await assert.rejects(prepare(db, invalid, '2026-12-21'))
  }
})
