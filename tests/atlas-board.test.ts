import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { createApi } from '../server/api.js'
import { migrate } from '../server/database.js'
import type { AtlasAction, AtlasItem, AtlasState } from '../shared/atlas.js'
import { emptyBoard, removeCard, setCardDocument, validateBoard } from '../shared/atlas-board.js'
import type { AtlasBoard, BoardCard } from '../shared/atlas-board.js'
import { defaults, fromText, schema } from '../shared/atlas-document.js'
import { newTask } from '../shared/atlas-tasks.js'
import { arrow, fit, toWorld, zoomAt } from '../src/atlas/geometry.js'
import { indexTasks, toggleFromSummary } from '../src/atlas/tasks.js'
import { atlasTree, findMatches } from '../src/atlas/tree.js'
import { testDatabase } from './db.js'

const box = { width: 410, height: 240, x: -220, y: 120 }

function sample(documentId: string): AtlasBoard {
  const task = { ...newTask('Подготовить урок'), description: 'Пробный набор' }
  const doc = schema.node('doc', null, [
    fromText('Курс для начинающих').firstChild!, schema.node('checklist', { items: [task] })
  ])
  const text: BoardCard = { ...box, id: randomUUID(), kind: 'text',
    document: { version: 1, body: doc.toJSON(), appearance: defaults } }
  const link: BoardCard = { ...box, x: 360, id: randomUUID(), kind: 'link', documentId }
  return { version: 1, cards: [text, link, { ...box, y: -300, width: 240, kind: 'rect', id: randomUUID() }],
    edges: [{ id: randomUUID(), from: text.id, to: link.id, label: 'Программа' }] }
}

test('Масштабирование сохраняет точку под курсором, границы и стрелки учитывают размер и положение', () => {
  const a = { ...box, x: -800, y: -700 }
  const b = { ...box, x: 1400, y: 2000 }
  const camera = fit([a, b], 800, 640)
  assert.ok(a.x * camera.zoom + camera.x > 0 && a.y * camera.zoom + camera.y > 0)
  assert.ok((b.x + b.width) * camera.zoom + camera.x < 800)
  assert.ok((b.y + b.height) * camera.zoom + camera.y < 640)
  const point = { x: 34, y: 176 }
  const before = toWorld(camera, point)
  for (const zoom of [.01, .5, 1, 2, 20]) {
    const after = toWorld(zoomAt(camera, point, zoom), point)
    assert.ok(Math.hypot(before.x - after.x, before.y - after.y) < 1e-8)
  }
  assert.equal(arrow(box, { ...box, x: 400 }).path, 'M190 240 L397 240')
  assert.ok(arrow(box, box).label.y < box.y)
  assert.ok(arrow(box, { ...box, y: 350 }).label.x > box.x + box.width)
})

test('Доска не принимает повторы, неверные стрелки, повреждённые задачи и копии текста в связанных карточках', () => {
  const board = sample(randomUUID())
  const [text, link] = board.cards
  const [edge] = board.edges
  assert.doesNotThrow(() => validateBoard(board))
  for (const edges of [[edge, edge], [{ ...edge, to: edge.from }], [{ ...edge, from: randomUUID() }]])
    assert.throws(() => validateBoard({ ...board, edges }))
  assert.throws(() => validateBoard({ ...board, cards: [...board.cards, link] }))
  assert.throws(() => validateBoard({ ...board, cards: [{ ...text, x: NaN }, link] }))
  assert.throws(() => validateBoard({ ...board, cards: [{ ...text, width: 0 }, link] }))
  if (text.kind !== 'text') assert.fail()
  const bad = structuredClone(board)
  if (bad.cards[0].kind !== 'text') assert.fail()
  bad.cards[0].document.body.content[1].attrs.items[0].due = '2027-02-31'
  assert.throws(() => validateBoard(bad))
  assert.throws(() => validateBoard({ ...board, cards: [text, { ...link, document: text.document } as BoardCard] }))
  assert.deepEqual(removeCard(board, link.id).edges, [])
  assert.equal(board.edges.length, 1)
})

test('Canvas сохраняется в Atlas, сводке, поиске и резервной копии. Связанные представления не дублируют задачи', async t => {
  const db = await testDatabase()
  t.after(() => db.end())
  await migrate(db)
  const server = createApi(db).listen(0, '127.0.0.1')
  t.after(() => { server.close() })
  await once(server, 'listening')
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`
  async function request(path: string, method = 'GET', body?: unknown, expected = 200) {
    const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) })
    const data = await response.json()
    assert.equal(response.status, expected, JSON.stringify(data))
    return data
  }
  const action = (body: AtlasAction) => request('atlas', 'POST', body)
  const create = async (kind: AtlasItem['kind'], title: string, parentId: string | null = null) =>
    (await action({ type: 'create', kind, title, parentId })).createdId as string
  const folder = await create('folder', 'План')
  const documentId = await create('document', 'Цели', folder)
  const boardId = await create('board', 'Репетиторство', folder)
  const board = sample(documentId)
  const [text, link] = board.cards
  if (text.kind !== 'text') assert.fail()
  const original = { ...text.document, body: schema.node('doc', null, [
    schema.node('checklist', { items: [newTask('Собрать группу')] })
  ]).toJSON() }
  await request('atlas/' + documentId, 'PATCH', { revision: 0, document: original })
  const image = await fetch(base + 'atlas/files?name=plan.png&image=1', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: Buffer.from('89504e470d0a1a0a', 'hex')
  })
  const file = await image.json()
  board.cards.push({ ...box, id: randomUUID(), kind: 'image', fileId: file.id, name: file.name })
  board.cards.push({ ...link, id: randomUUID(), y: -900 })
  const save = (revision: number, board: AtlasBoard, status = 200) =>
    request('atlas/' + boardId, 'PATCH', { revision, board }, status)
  await save(0, sample(folder), 400)
  await save(0, sample(boardId), 400)
  await save(0, { ...board, cards: board.cards.slice(1) }, 400)
  await save(0, { ...emptyBoard, cards: [{ ...box, kind: 'image', id: randomUUID(), fileId: randomUUID(), name: 'x' }] }, 400)
  await request('atlas/' + documentId, 'PATCH', { revision: 1, board: emptyBoard }, 409)
  assert.equal((await save(0, board)).revision, 1)
  assert.equal((await save(0, board)).revision, 1)
  await save(0, emptyBoard, 409)
  await migrate(db)
  const state: AtlasState = await request('atlas')
  const tree = atlasTree(state.items, state.sort)
  assert.deepEqual(tree.byId.get(boardId)?.board, JSON.parse(JSON.stringify(board)))
  const { rows, progress } = indexTasks(tree)
  assert.equal(rows.length, 2)
  assert.deepEqual(progress.get(folder), { done: 0, total: 2 })
  const local = rows.find(row => row.cardId === text.id)!
  const changed = setCardDocument(board, text.id, { ...local.document, body: toggleFromSummary(local).toJSON() })
  assert.equal((await save(1, changed)).revision, 2)
  const linked = rows.find(row => row.item.id === documentId)!
  const updated = { ...original, body: toggleFromSummary(linked).toJSON() }
  await request('atlas/' + documentId, 'PATCH', { revision: 1, document: updated })
  const after: AtlasState = await action({ type: 'rename', id: documentId, title: 'Планы' })
  assert.deepEqual(indexTasks(atlasTree(after.items, after.sort)).progress.get(folder), { done: 2, total: 2 })
  assert.deepEqual(findMatches(after.items, 'набор')[0].target, { cardId: text.id, match: [45, 50] })
  assert.equal(findMatches(after.items, 'группу').length, 1)
  assert.deepEqual(findMatches(after.items, 'программа')[0].target, { edgeId: board.edges[0].id })
  assert.equal(findMatches(after.items, 'plan.png')[0].item.id, boardId)
  const backup = await request('export')
  assert.deepEqual(backup.atlas_items.find((row: AtlasItem) => row.id === boardId).board, JSON.parse(JSON.stringify(changed)))
  assert.equal(backup.atlas_files[0].id, file.id)
  const copy = await action({ type: 'duplicate', id: boardId })
  assert.deepEqual(copy.items.find((row: AtlasItem) => row.id === copy.createdId).board, JSON.parse(JSON.stringify(changed)))
  await save(2, removeCard(changed, link.id))
  const remaining: AtlasState = await action({ type: 'delete', id: copy.createdId })
  assert.deepEqual(remaining.items.find(row => row.id === documentId)?.document, JSON.parse(JSON.stringify(updated)))
  await action({ type: 'delete', id: documentId })
  await save(3, removeCard(changed, link.id))
  await save(3, emptyBoard)
})
