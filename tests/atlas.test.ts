import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { createApi } from '../server/api.js'
import { migrate } from '../server/database.js'
import type { AtlasAction, AtlasItem, AtlasKind, AtlasSort } from '../shared/atlas.js'
import { testDatabase } from './db.js'
import { atlasTree, findMatches } from '../src/atlas/tree.js'

test('Atlas сохраняет дерево, документы и избранное отдельно от старых записей Trellis', async t => {
  const db = await testDatabase()
  t.after(() => db.end())
  await migrate(db)
  const server = createApi(db).listen(0, '127.0.0.1')
  t.after(() => { server.close() })
  await once(server, 'listening')
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`
  async function request(path: string, method = 'GET', data?: unknown, expected = 200) {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data) })
    const body = res.status === 204 ? null : await res.json()
    assert.equal(res.status, expected, JSON.stringify(body))
    return body
  }
  const action = (data: AtlasAction, status = 200) => request('atlas', 'POST', data, status)
  const create = async (kind: AtlasKind, title: string, parentId: string | null = null): Promise<string> =>
    (await action({ type: 'create', kind, title, parentId })).createdId
  const items = async (): Promise<AtlasItem[]> => (await request('atlas')).items
  const note = (await db.query(`INSERT INTO notes(id,title,content)
    VALUES(gen_random_uuid(),'Цели','Старые заметки') RETURNING *`)).rows[0]
  await db.query(`INSERT INTO app_settings(key,value) VALUES('sidebar-order','["notes","today"]')`)
  await migrate(db)
  assert.deepEqual(await request('atlas'), { items: [], sort: 'manual' })
  const { order } = await request('sidebar-order')
  assert.deepEqual(order.slice(0, 2), ['notes', 'today'])
  assert.equal(order.filter((key: string) => key === 'atlas').length, 1)
  await request('activity', 'POST', { action: 'navigate', section: 'atlas' }, 204)

  const year = await create('folder', '2027')
  const month = await create('folder', 'Январь', year)
  const child = await create('folder', 'Неделя', month)
  const doc = await create('document', ' Цели ', year)
  const board = await create('board', 'Доска', month)
  const text = '  Первая цель\nСделать план на год.  '
  const save = (content: string, revision: number, status = 200) =>
    request('atlas/' + doc, 'PATCH', { content, revision }, status)
  assert.equal((await save(text, 0)).revision, 1)
  assert.equal((await save(text, 0)).revision, 1) // retry after a lost response
  await save('Правка из другой вкладки', 0, 409)
  await request('atlas/' + board, 'PATCH', { content: 'Текст', revision: 0 }, 409)
  await action({ type: 'move', id: doc, parentId: month, beforeId: board })
  await action({ type: 'move', id: board, parentId: month, beforeId: child })
  await action({ type: 'rename', id: board, title: 'План' })
  await action({ type: 'pin', id: doc, pinned: true })
  await action({ type: 'pin', id: board, pinned: true })
  await action({ type: 'pin', id: board, pinned: false })
  await action({ type: 'sort', sort: 'updated' })
  await migrate(db)
  assert.equal((await request('atlas')).sort, 'updated')
  const saved = (await items()).filter(row => row.parentId === month)
  assert.deepEqual(saved.map(row => row.title), ['План', 'Неделя', 'Цели'])
  assert.equal(saved[2].content, text)
  assert.deepEqual(saved.filter(row => row.pinned).map(row => row.id), [doc])
  await action({ type: 'sort', sort: 'manual' })

  const before = await items()
  for (const parentId of [year, child, doc, board])
    await action({ type: 'move', id: year, parentId, beforeId: null }, 400)
  await action({ type: 'move', id: board, parentId: month, beforeId: year }, 400)
  await action({ type: 'create', parentId: doc, kind: 'folder', title: 'Нельзя' }, 400)
  await action({ type: 'rename', id: doc, title: '  ' }, 400)
  await action({ type: 'pin', id: year, pinned: true }, 400)
  assert.deepEqual(await items(), before)

  const copy = (await action({ type: 'duplicate', id: year })).createdId
  const copies = (await items()).filter(row => !before.some(old => old.id === row.id))
  assert.equal(copies.length, before.length)
  assert.equal(copies.find(row => row.id === copy)?.title, '2027 (копия)')
  const copiedMonth = copies.find(row => row.parentId === copy)!
  const copiedDoc = copies.find(row => row.kind === 'document')!
  assert.equal(copiedDoc.content, text)
  assert.equal(copiedDoc.parentId, copiedMonth.id)
  assert.ok(copies.every(row => !row.pinned))
  await action({ type: 'move', id: copiedDoc.id, parentId: null, beforeId: year })
  await action({ type: 'delete', id: copy })
  assert.deepEqual((await items()).filter(row => !row.parentId).map(row => row.id), [copiedDoc.id, year])
  await action({ type: 'delete', id: copiedDoc.id })
  const backup = await request('export')
  assert.equal(backup.atlas_items.length, before.length)
  assert.ok(backup.activity_log.some((entry: any) => entry.action === 'delete' &&
    entry.table_name === 'atlas_items' && entry.before_data.id === copiedMonth.id))
  assert.equal((await items()).find(row => row.id === doc)?.content, text)
  assert.deepEqual((await db.query('SELECT * FROM notes WHERE id=$1', [note.id])).rows, [note])
})

test('Atlas сортирует внутри каждой папки, не меняя ручной порядок', () => {
  const { root, doc, board } = fixtures()
  const rows = [doc, root, board]
  const order = (sort: AtlasSort) => atlasTree(rows, sort).children.get(root.id)?.map(row => row.id)
  assert.deepEqual(order('created'), [board.id, doc.id])
  assert.deepEqual(order('updated'), [doc.id, board.id])
  assert.deepEqual(order('title'), [board.id, doc.id])
  assert.deepEqual(order('manual'), [doc.id, board.id])
  assert.deepEqual(atlasTree(rows, 'manual').parents(board), [root])
  assert.deepEqual(rows, [doc, root, board])
})

test('Поиск Atlas находит папки, доски и фразы в документе с позицией и контекстом', () => {
  const { root, doc, board } = fixtures()
  const rows = [root, doc, board]
  assert.deepEqual(findMatches(rows, '  '), [])
  assert.deepEqual(findMatches(rows, '2027').map(hit => hit.item), [root])
  assert.deepEqual(findMatches(rows, 'план 2').map(hit => hit.item), [board])
  const [hit] = findMatches(rows, '  Цель на ГОД ')
  assert.equal(hit.item, doc)
  assert.equal(doc.content.slice(hit.index, hit.index + 11), 'цель на год')
  assert.equal(hit.excerpt?.match, 'цель на год')
  assert.ok(hit.excerpt?.before.startsWith('…'))
  assert.ok(hit.excerpt?.after.endsWith('…'))
})

function fixtures() {
  const root: AtlasItem = {
    id: 'a', title: '2027', parentId: null, kind: 'folder', pinned: false, position: 0,
    revision: 0, content: '', createdAt: '2027-01-01', updatedAt: '2027-01-01'
  }
  const doc: AtlasItem = {
    ...root, id: 'b', title: 'План 10', parentId: root.id, kind: 'document', updatedAt: '2027-01-05',
    content: 'Пример текста. '.repeat(30) + 'цель на год' + ' Подробности.'.repeat(30)
  }
  const board: AtlasItem = {
    ...root, id: 'c', title: 'План 2', parentId: root.id, kind: 'board', createdAt: '2027-01-02',
    updatedAt: '2027-01-02', position: 1
  }
  return { root, doc, board }
}
