import express, { type ErrorRequestHandler } from 'express'
import { randomUUID, randomBytes, createHash, timingSafeEqual } from 'node:crypto'
import type { DB, Queryable } from '../database.js'
import { transaction, uuid } from '../transaction.js'
import { deleteMovement, lockDebt } from '../debts.js'
import { calendarDay } from '../../shared/debts.js'
import { prepare, type Action } from './actions.js'
import { localModels, commandSchema, type Models } from './models.js'

import { tables } from './schema.js'
import { agentProgressType, type AgentProgressEvent, type AgentPreview, type DiagnosticSink, type DiagnosticEntry } from '../../shared/agent-progress.js'

import { report, errorDetail } from './diagnostics.js'

function publicError(error: unknown) {
  const e = error as { code?: string; type?: string; status?: number; message?: string }
  if (e?.code === '23505') return { status: 409, error: 'Уже записано. Проверь журнал.' }
  if (e?.type || e?.code || error instanceof TypeError) return {
    status: e.status === 413 ? 413 : e.code ? 503 : 400,
    error: e.code ? 'Не удалось сохранить данные. Проверь журнал и подключение.'
      : 'Проверь формат и размер запроса.'
  }
  return { status: 400, error: e?.message || 'Не удалось обработать запрос.' }
}

async function undo(c: Queryable, id: string) {
  const row = (await c.query('SELECT * FROM agent_actions WHERE id=$1 FOR UPDATE', [uuid(id)]))
    .rows[0]
  if (!row || row.undone_at || !tables.includes(row.target))
    throw new Error('Действие уже отменено или не найдено.')
  const record = uuid(row.record_id)
  if (row.target === 'debt_payments') await lockDebt(c, row.parent_id)
  const target = await c.query(`SELECT id FROM ${row.target} WHERE id=$1 FOR UPDATE`, [record])
  const latest = (
    await c.query(
      `SELECT action FROM activity_log WHERE table_name=$1 AND record_key=$2::jsonb ORDER BY id DESC LIMIT 1`,
      [row.target, JSON.stringify({ id: record })]
    )
  ).rows[0]
  if (!target.rows.length || latest?.action !== 'create')
    throw new Error('Запись уже изменена или удалена. Проверь её в исходном разделе.')
  if (
    row.target === 'expenses' &&
    (await c.query('SELECT id FROM supply_purchases WHERE operation_id=$1', [record])).rows.length
  )
    throw new Error('Операция связана с покупкой в запасах.')
  if (row.target === 'debts') await deleteMovement(c, record)
  else if (row.target === 'debt_payments') await deleteMovement(c, row.parent_id, record)
  else await c.query(`DELETE FROM ${row.target} WHERE id=$1`, [record])
  await c.query('UPDATE agent_actions SET undone_at=now() WHERE id=$1', [id])
}
function validWav(b: Buffer) {
  return (
    Buffer.isBuffer(b) &&
    b.length > 44 &&
    b.length % 2 === 0 &&
    b.toString('ascii', 0, 4) === 'RIFF' &&
    b.readUInt32LE(4) === b.length - 8 &&
    b.toString('ascii', 8, 16) === 'WAVEfmt ' &&
    b.readUInt32LE(16) === 16 &&
    b.readUInt16LE(20) === 1 &&
    b.readUInt16LE(22) === 1 &&
    b.readUInt32LE(24) === 16000 &&
    b.readUInt32LE(28) === 32000 &&
    b.readUInt16LE(32) === 2 &&
    b.readUInt16LE(34) === 16 &&
    b.toString('ascii', 36, 40) === 'data' &&
    b.readUInt32LE(40) === b.length - 44
  )
}
type Selection = { position: number; action: Action }
type Preview = { key: string; expires: number; actions: Selection[] }
export function agentApi(
  db: DB,
  models: Models = localModels(),
  secret = process.env.TRELLIS_AGENT_TOKEN,
  serviceDiagnostics?: () => DiagnosticEntry[]
) {
  const router = express.Router()
  const token = randomBytes(32).toString('base64url')
  const pending = new Map<string, Preview>()
  const prune = () => {
    for (const [id, p] of pending) if (p.expires <= Date.now()) pending.delete(id)
  }

  let interpreting = false
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') ||
      !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.headers.host ?? '') ||
      (req.headers.origin && req.headers.origin !== req.protocol + '://' + req.headers.host) ||
      (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')
    ) {
      res.status(403).json({ error: 'Агент доступен только на этом компьютере.' })
      return
    }
    next()
  })
  router.post('/session', (req, res) => {
    if (
      req.get('X-Trellis-Agent') !== 'browser' ||
      req.get('Origin') !== req.protocol + '://' + req.headers.host
    ) {
      res.status(403).json({ error: 'Открой Trellis по локальному адресу.' })
      return
    }
    res.json({ token })
  })
  router.use((req, res, next) => {
    const auth = Buffer.from(req.get('Authorization') ?? '')
    const valid = [token, ...(secret && secret.length >= 32 ? [secret] : [])].some((value) => {
      const expected = Buffer.from('Bearer ' + value)
      return auth.length === expected.length && timingSafeEqual(auth, expected)
    })
    if (!valid) {
      res.status(401).json({ error: 'Подключись к агенту заново.' })
      return
    }
    next()
  })
  router.use(express.json({ limit: '64kb', inflate: false }))
  router.get('/schema', (_, res) => res.json(commandSchema))
  router.get('/history', async (_, res) =>
    res.json(
      (
        await db.query(
          'SELECT id,summary,created_at,undone_at FROM agent_actions ORDER BY created_at DESC,position LIMIT 100'
        )
      ).rows
    )
  )
  router.delete('/preview/:id', (req, res) => {
    pending.delete(uuid(req.params.id))
    res.status(204).end()
  })
  router.post(
    '/preview',
    express.raw({ type: 'audio/wav', limit: 32000 * 180 + 44, inflate: false }),
    async (req, res) => {
      if (interpreting) {
        res.status(429).json({ error: 'Подожди завершения текущего разбора.' })
        return
      }
      interpreting = true
      const streaming = req.get('Accept') === agentProgressType
      const controller = new AbortController()
      const signal = controller.signal
      const disconnect = () => { if (!res.writableEnded) controller.abort() }
      res.once('close', disconnect)
      const emit = (event: AgentProgressEvent) => {
        if (streaming && !signal.aborted && !res.destroyed) res.write(JSON.stringify(event) + '\n')
      }
      const diagnostics = streaming && req.get('X-Trellis-Diagnostics') === '1'
      let diagnosticSize = 0
      const log: DiagnosticSink | undefined = diagnostics ? (entry) => {
        const size = JSON.stringify(entry).length
        if (diagnosticSize + size > 160000) {
          if (diagnosticSize <= 160000) {
            emit({ type: 'log', entry: { at: new Date().toISOString(), source: 'trellis', level: 'warn',
              message: 'Достигнут лимит журнала; дальнейшие подробности сокращены.' } })
          }
          diagnosticSize = 160001
          return
        }
        diagnosticSize += size
        emit({ type: 'log', entry })
      } : undefined
      try {
        const today = calendarDay()
        const audio = req.is('audio/wav')
        if (audio && !validWav(req.body)) throw new Error('Нужен WAV PCM 16 бит, моно, 16 кГц.')
        if (streaming) {
          res.type(agentProgressType)
          res.set('X-Accel-Buffering', 'no')
          res.flushHeaders()
        }
        report(log, 'trellis', 'Разбор начат', 'Дата: ' + today + ' · ' + (audio ? 'голос' : 'текст'))
        if (audio) emit({ type: 'stage', stage: 'transcribing' })
        const text = audio ? await models.transcribe(req.body, signal, log) : req.body?.text
        if (signal.aborted) return
        if (typeof text !== 'string' || !text.trim() || text.length > 5000)
          throw new Error('Введи до 5000 символов.')
        report(log, audio ? 'whisper' : 'trellis', audio ? 'Распознанный текст' : 'Исходный текст', text)
        emit({ type: 'stage', stage: 'interpreting', ...(audio ? { text } : {}) })
        const parsed = (await models.interpret(text, today, signal, log)) as { actions: unknown[] }
        if (signal.aborted) return
        emit({ type: 'stage', stage: 'preparing' })
        if (
          !parsed ||
          !Array.isArray(parsed.actions) ||
          !parsed.actions.length ||
          parsed.actions.length > 24 ||
          Object.keys(parsed).length !== 1
        )
          throw new Error('Нужно от 1 до 24 действий. Попробуй переформулировать.')
        report(log, 'trellis', 'Проверка команд модели', parsed.actions.length + ' действий')
        const source = req.get('Idempotency-Key')
        const identity =
          source !== undefined
            ? 'client:' + uuid(source)
            : today + '|' + text.trim().toLowerCase().replace(/\s+/gu, ' ')
        const key = createHash('sha256').update(identity).digest('hex')
        const actions: Selection[] = []
        const issues: string[] = []
        const prior = (
          await db.query('SELECT position,summary FROM agent_actions WHERE message_key=$1', [key])
        ).rows
        for (const [position, raw] of parsed.actions.entries()) {
          if (signal.aborted) return
          if (prior.some((p) => p.position === position)) {
            issues.push('№' + (position + 1) + ' · уже обработано. Для исправления измени запрос.')
            continue
          }
          try {
            const action = await prepare(db, raw, today)
            if (
              prior.some((p) => p.summary === action.summary) ||
              actions.some((a) => a.action.summary === action.summary)
            )
              throw new Error('Повтор действия. Уточни его отдельно.')
            actions.push({ position, action })
          } catch (e) {
            if ((e as { code?: string }).code) throw e
            const item = raw && typeof raw === 'object' && 'kind' in raw && raw.kind === 'meal' &&
              'name' in raw && typeof raw.name === 'string' ? raw.name.trim().slice(0, 100) : ''
            issues.push('№' + (position + 1) + ' · ' + (item ? item + ' · ' : '') + (e as Error).message)
          }
        }
        if (signal.aborted) return
        prune()
        const id = randomUUID()
        if (pending.size >= 32) pending.delete(pending.keys().next().value!)
        if (actions.length) {
          pending.set(id, { key, actions, expires: Date.now() + 600000 })
          setTimeout(() => pending.delete(id), 600000).unref()
        }
        const result: AgentPreview = {
          id, text, issues,
          actions: actions.map(({ position, action }) => ({ position, summary: action.summary }))
        }
        report(log, 'trellis', 'Предпросмотр готов',
          JSON.stringify({ actions: result.actions, issues: result.issues }, null, 2), issues.length ? 'warn' : 'info')
        if (streaming) {
          emit({ type: 'result', preview: result })
          res.end()
        } else res.json(result)
      } catch (error) {
        if (signal.aborted) return
        if (!streaming || !res.headersSent) throw error
        report(log, 'trellis', 'Разбор завершился ошибкой', errorDetail(error), 'error')
        if (log && serviceDiagnostics) {
          for (const entry of serviceDiagnostics()) log(entry)
        }
        emit({ type: 'error', error: publicError(error).error })
        res.end()
      } finally {
        res.off('close', disconnect)
        interpreting = false
      }
    }
  )
  router.post('/confirm', async (req, res) => {
    const { id, positions, confirmed } = req.body ?? {}
    prune()
    const preview = pending.get(uuid(id))
    if (
      !preview ||
      confirmed !== true ||
      !Array.isArray(positions) ||
      !positions.length ||
      positions.length > 24 ||
      new Set(positions).size !== positions.length
    )
      throw new Error('Нужно актуальное подтверждение выбранных действий.')
    const selected = preview.actions.filter((a) => positions.includes(a.position))
    if (selected.length !== positions.length) throw new Error('Неверные номера действий.')
    const saved = await transaction(db, async (c) => {
      const results = []
      for (const { position, action } of selected) {
        const id = randomUUID()
        const record = await action.apply(c)
        await c.query(
          `INSERT INTO agent_actions(id,message_key,position,target,record_id,parent_id,summary)
          VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [id, preview.key, position, action.table, record, action.parent ?? null, action.summary]
        )
        results.push({ id, record, summary: action.summary })
      }
      return results
    })
    pending.delete(id)
    res.status(201).json(saved)
  })
  router.post('/:id/undo', async (req, res) => {
    if (req.body?.confirmed !== true) throw new Error('Подтверди отмену.')
    await transaction(db, (c) => undo(c, req.params.id))
    res.status(204).end()
  })
  const errors: ErrorRequestHandler = (e, _, res, _next) => {
    const { status, error } = publicError(e)
    res.status(status).json({ error })
  }
  router.use(errors)
  return router
}
