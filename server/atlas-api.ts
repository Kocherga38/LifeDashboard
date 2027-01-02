import { batchLimit, importType } from '../shared/atlas-import.js'
import { insertBatch } from './atlas-import.js'
import { validateBoard } from '../shared/atlas-board.js'
import { plainText, uuid, validateDocument } from '../shared/atlas-document.js'
import { atlasFiles } from './atlas-files.js'
import { randomUUID } from 'node:crypto'
import express from 'express'
import { atlasKinds, atlasSorts } from '../shared/atlas.js'
import type { AtlasAction } from '../shared/atlas.js'
import type { DB, Queryable } from './database.js'

async function readAtlas(db: Queryable) {
  const { rows } = await db.query(`SELECT id, parent_id AS "parentId", kind, title, content, document, board,
    pinned, position, revision, created_at AS "createdAt", updated_at AS "updatedAt"
    FROM atlas_items ORDER BY position, id`)
  const sort = (await db.query("SELECT value FROM app_settings WHERE key='atlas-sort'")).rows[0]?.value
  return { items: rows, sort: atlasSorts.includes(sort) ? sort : 'manual' }
}

function title(value: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200)
    throw new Error('Введи название от 1 до 200 символов.')
  return value.trim()
}

async function changeTree(db: Queryable, action: AtlasAction) {
  if (action?.type === 'sort') {
    if (!atlasSorts.includes(action.sort)) throw new Error('Неизвестный порядок сортировки.')
    await db.query(`INSERT INTO app_settings(key,value) VALUES('atlas-sort',$1::jsonb)
      ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`, [JSON.stringify(action.sort)])
    return
  }
  // Serialize structural writes so two simultaneous moves cannot create a cycle.
  await db.query('LOCK TABLE atlas_items IN SHARE ROW EXCLUSIVE MODE')
  const { rows } = await db.query('SELECT id,parent_id,kind,position FROM atlas_items ORDER BY position,id')
  const byId = new Map(rows.map(row => [row.id, row]))
  function nextPosition(parentId: string | null) {
    return (rows.filter(row => row.parent_id === parentId).at(-1)?.position ?? -1) + 1
  }

  if (action?.type === 'create' || action?.type === 'move') {
    if (action.parentId !== null && byId.get(action.parentId)?.kind !== 'folder')
      throw new Error('Выбери существующую папку.')
  }
  if (action?.type === 'create') {
    if (!atlasKinds.includes(action.kind)) throw new Error('Неизвестный тип записи.')
    const id = randomUUID()
    await db.query('INSERT INTO atlas_items(id,parent_id,kind,title,position) VALUES($1,$2,$3,$4,$5)',
      [id, action.parentId, action.kind, title(action.title), nextPosition(action.parentId)])
    return id
  }

  const item = byId.get(action?.id)
  if (!item) throw new Error('Запись Atlas не найдена. Обнови страницу.')
  switch (action.type) {
    case 'rename':
      await db.query('UPDATE atlas_items SET title=$2, updated_at=now() WHERE id=$1', [item.id, title(action.title)])
      break
    case 'pin':
      if (item.kind === 'folder' || typeof action.pinned !== 'boolean')
        throw new Error('Закрепить можно документ или доску.')
      await db.query('UPDATE atlas_items SET pinned=$2 WHERE id=$1', [item.id, action.pinned])
      break
    case 'move': {
      const { parentId, beforeId } = action
      for (let id = parentId; id !== null; id = byId.get(id)!.parent_id) {
        if (id === item.id) throw new Error('Нельзя перенести папку в себя или в её подпапку.')
      }
      const siblings = rows.filter(row => row.parent_id === parentId && row.id !== item.id)
      const index = beforeId === null ? siblings.length : siblings.findIndex(row => row.id === beforeId)
      if (index < 0) throw new Error('Место переноса изменилось. Обнови страницу.')
      siblings.splice(index, 0, item)
      // Only renumber changed rows. Neighbours keep their last edit dates.
      await db.query(`UPDATE atlas_items a SET parent_id=$1, position=s.n-1,
        updated_at=CASE WHEN a.id=$3 THEN now() ELSE a.updated_at END
        FROM unnest($2::uuid[]) WITH ORDINALITY AS s(id,n)
        WHERE a.id=s.id AND (a.parent_id IS DISTINCT FROM $1 OR a.position<>s.n-1)`,
        [parentId, siblings.map(row => row.id), item.id])
      break
    }
    case 'duplicate': {
      const id = randomUUID()
      // Map every child to its new parent, keeping the copy independent and unpinned.
      await db.query(`WITH RECURSIVE copies AS (
        SELECT id, $2::uuid AS new_id, parent_id AS new_parent FROM atlas_items WHERE id=$1
        UNION ALL
        SELECT child.id, gen_random_uuid(), copies.new_id
        FROM atlas_items child JOIN copies ON child.parent_id=copies.id
      )
      INSERT INTO atlas_items(id,parent_id,kind,title,content,document,board,position)
        SELECT c.new_id, c.new_parent, a.kind,
          CASE WHEN a.id=$1 THEN left(a.title,191) || ' (копия)' ELSE a.title END,
          a.content, a.document, a.board, CASE WHEN a.id=$1 THEN $3 ELSE a.position END
        FROM copies c JOIN atlas_items a ON a.id=c.id`, [item.id, id, nextPosition(item.parent_id)])
      return id
    }
    case 'delete':
      await db.query('DELETE FROM atlas_items WHERE id=$1', [item.id])
      break
    default:
      throw new Error('Неизвестное действие Atlas.')
  }
}

export function createAtlasApi(db: DB) {
  const app = express.Router()
  app.use(atlasFiles(db))
  app.get('/api/atlas/:id/versions', async (req, res) => {
    const { id } = req.params
    const before = req.query.before ?? '9223372036854775807'
    if (!uuid.test(id) || typeof before !== 'string' || !/^\d{1,19}$/.test(before))
      throw new Error('Проверь параметры истории.')
    const { rows } = await db.query(`SELECT id, recorded_at AS "recordedAt", after_data->>'revision' AS revision,
      left(after_data->>'content', 120) AS excerpt FROM activity_log
      WHERE table_name='atlas_items' AND record_key=jsonb_build_object('id',$1::text)
        AND id<$2 AND after_data->>'kind'='document'
        AND (action IN ('create','snapshot') OR before_data->'revision' IS DISTINCT FROM after_data->'revision')
      ORDER BY id DESC LIMIT 30`, [id, before])
    res.json(rows)
  })
  app.get('/api/atlas', async (_req, res) => {
    res.json(await readAtlas(db))
  })
  const transaction = (apply: typeof changeTree | typeof insertBatch): express.RequestHandler => async (req, res) => {
    const client = await db.connect()
    try {
      await client.query('BEGIN')
      const createdId = await apply(client, req.body)
      const state = await readAtlas(client)
      await client.query('COMMIT')
      res.json({ ...state, createdId })
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally { client.release() }
  }
  app.post('/api/atlas', transaction(changeTree))
  app.post('/api/atlas/import', express.json({ type: importType, limit: batchLimit }), transaction(insertBatch))

  // Each board or document has its own revision, including documents edited on a board.
  app.patch('/api/atlas/:id', async (req, res) => {
    const { revision, document = null } = req.body ?? {}
    if (!uuid.test(req.params.id) || !Number.isSafeInteger(revision) || revision < 0)
      throw new Error('Проверь документ и номер версии.')
    if (req.body.board !== undefined) {
      const { board } = req.body
      if (document !== null || req.body.content !== undefined) throw new Error('Проверь данные доски.')
      const { files, images, links } = validateBoard(board)
      if (files.length) {
        const found = await db.query('SELECT id,mime FROM atlas_files WHERE id=ANY($1::uuid[])', [files])
        if (found.rows.length !== files.length || found.rows.some(row => images.has(row.id) && !row.mime.startsWith('image/')))
          throw new Error('Проверь изображения и вложения доски.')
      }
      if (links.length) {
        // A deleted source may leave a placeholder. Allow keeping or removing
        // existing placeholders, never creating links to folders or boards.
        const found = await db.query(`SELECT id::text AS id FROM atlas_items WHERE kind='document' AND id=ANY($1::uuid[])
          UNION SELECT card->>'documentId' FROM atlas_items a, jsonb_array_elements(a.board->'cards') card
          WHERE a.id=$2 AND card->>'kind'='link'`, [links, req.params.id])
        const allowed = new Set(found.rows.map(row => row.id))
        if (links.some(id => !allowed.has(id))) throw new Error('Один из документов недоступен. Убери его с доски.')
      }
      const { rows } = await db.query(`UPDATE atlas_items SET board=$2::jsonb,
        revision=CASE WHEN board=$2::jsonb THEN revision ELSE revision+1 END,
        updated_at=CASE WHEN board=$2::jsonb THEN updated_at ELSE now() END
        WHERE id=$1 AND kind='board' AND (revision=$3 OR board=$2::jsonb)
        RETURNING revision, updated_at AS "updatedAt"`, [req.params.id, board, revision])
      if (!rows.length) {
        res.status(409).json({ error: 'Доска изменена или удалена в другом окне. Проверь изменения перед обновлением страницы.' })
        return
      }
      res.json(rows[0])
      return
    }
    let content = req.body?.content
    if (document !== null) {
      const { body, files } = validateDocument(document)
      content = plainText(body)
      if (files.length) {
        const found = await db.query('SELECT id FROM atlas_files WHERE id=ANY($1::uuid[])', [files])
        if (found.rows.length !== files.length) throw new Error('Одно из вложений недоступно.')
      }
    }
    if (typeof content !== 'string') throw new Error('Проверь текст документа.')
    // A stage 1 tab may still send text. Never let it wipe a structured document.
    const { rows } = await db.query(`UPDATE atlas_items SET content=$2, document=$4::jsonb,
      revision=CASE WHEN content=$2 AND document IS NOT DISTINCT FROM $4::jsonb THEN revision ELSE revision+1 END,
      updated_at=CASE WHEN content=$2 AND document IS NOT DISTINCT FROM $4::jsonb THEN updated_at ELSE now() END
      WHERE id=$1 AND kind='document' AND (document IS NULL OR $4::jsonb IS NOT NULL)
        AND (revision=$3 OR (content=$2 AND document IS NOT DISTINCT FROM $4::jsonb))
      RETURNING revision, updated_at AS "updatedAt"`, [req.params.id, content, revision, document])
    if (!rows.length) {
      res.status(409).json({ error: 'Документ изменён или удалён в другом окне. Скопируй текст перед обновлением страницы.' })
      return
    }
    res.json(rows[0])
  })
  return app
}
