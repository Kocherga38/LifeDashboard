import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { createApi } from '../server/api.js'
import { migrate } from '../server/database.js'
import { testDatabase } from './db.js'
import type { AtlasItem } from '../shared/atlas.js'
import { importType, type ImportBatch } from '../shared/atlas-import.js'
import { defaults, schema, validateDocument } from '../shared/atlas-document.js'
import { previewVault, readVault } from '../src/atlas/obsidian.js'
import { atlasTree } from '../src/atlas/tree.js'
import { collection, markdown, pages } from '../src/atlas/export.js'
import { restoreCamera, restoreTabs } from '../src/atlas/session.js'

function file(path: string, text: string | Buffer) {
  const value = new File([text], path.split('/').at(-1)!, { lastModified: Date.parse('2026-12-24') })
  Object.defineProperty(value, 'webkitRelativePath', { value: 'План/' + path })
  return value
}
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const canvas = JSON.stringify({ nodes: [
  { id: 'a', type: 'text', text: 'Задача на доске\n\n- [x] Согласовать', x: -250, y: 1, width: 333, height: 190 },
  { id: 'b', type: 'file', file: 'Планы/Ссылка.md', x: 25, y: 14, width: 285, height: 197 },
  { id: 'c', type: 'file', file: 'Фото/Ёж.png', x: 65, y: 230, width: 120, height: 80 },
  { id: 'd', type: 'widget', x: 40, y: 82, width: 50, height: 20 }
], edges: [
  { id: 'arrow', fromNode: 'a', toNode: 'b', label: 'Дальше' },
  { id: 'missing', fromNode: 'd', toNode: 'c' }
] })

test('Выбор в Obsidian сохраняет пути, даты, задачи, ссылки и бинарные вложения одной транзакцией', async t => {
  const db = await testDatabase()
  t.after(() => db.end())
  await migrate(db)
  const server = createApi(db).listen(0, '127.0.0.1')
  t.after(() => { server.close() })
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/atlas'
  const post = (batch: ImportBatch) => fetch(base + '/import', {
    method: 'POST', headers: { 'Content-Type': importType }, body: JSON.stringify(batch)
  })
  const note = file('Планы/Цели.md', [
    '---', 'created: 2026-11-02', 'tags: [год]', '---', '## Начало', '**Вперёд** [[Ссылка|план]]',
    '[Доска](../Моя%20доска.canvas)', '[[Нет]] и [[Секрет]]', '', '- [ ] Сделать', '  - [x] Выбрать',
    '  - [ ] Подготовить 📅 2027-01-08', '', '![[Ёж.png]]', '', '[Файл](../Книга.pdf)', '',
    '| А | Б |', '| --- | --- |', '| два | три |', '', '`[[Код]]`'
  ].join('\n'))
  const before = await note.text()
  const vault = await readVault([note, file('Планы/Ссылка.md', 'Не экспортировать по ссылке'),
    file('Моя доска.canvas', canvas), file('Фото/Ёж.png', png), file('Книга.pdf', '%PDF-1.6'),
    file('.obsidian/settings.json', '{}'), file('Секрет.md', 'Скрытый текст'), file('Ошибка.canvas', '{')])
  const picked = new Set(vault.materials.filter(f => f.title !== 'Секрет').map(f => f.id))
  const preview = previewVault(vault, picked)
  const report = preview.warnings.join('\n')
  for (const phrase of ['Секрет', 'Нет', 'widget', 'missing', '.obsidian', 'Ошибка.canvas']) assert.ok(report.includes(phrase), report)
  assert.ok(!report.includes('Код'))
  assert.equal((await (await fetch(base)).json()).items.length, 0)
  const batch: ImportBatch = { entries: preview.entries, files: [] }
  for (const { asset, file } of preview.attachments) batch.files.push({
    id: asset!.id, name: asset!.name, data: Buffer.from(await file!.arrayBuffer()).toString('base64')
  })
  const bad = structuredClone(batch)
  bad.entries.at(-1)!.parentId = bad.entries.at(-1)!.id
  assert.equal((await post(bad)).status, 400)
  for (const name of ['atlas_files', 'atlas_items'])
    assert.equal((await db.query('SELECT * FROM ' + name)).rows.length, 0)
  const response = await post(batch)
  const result = await response.json()
  assert.equal(response.status, 200, result.error)
  assert.equal(await note.text(), before)
  const tree = atlasTree(result.items, 'manual')
  const items = pages(tree)
  const find = (title: string) => items.find(i => i.title === title)!
  assert.equal(find('Секрет'), undefined)
  const item = find('Цели')
  assert.deepEqual(tree.parents(item).map(row => row.title), ['План', 'Планы'])
  assert.match(item.createdAt, /^2026-11-02/)
  assert.match(item.updatedAt, /^2026-12-24/)
  const { body, files } = validateDocument(item.document!)
  assert.equal(files.length, 2)
  assert.match(item.content, /\[\[Нет\]\]/)
  const json = JSON.stringify(item.document)
  for (const phrase of ['atlas:' + find('Ссылка').id, 'atlas:' + find('Моя доска').id,
    'table_row', 'strong', 'tags: [год]']) assert.ok(json.includes(phrase), phrase)
  const checklist = body.content.content.find(n => n.type.name === 'checklist')!.attrs.items[0]
  assert.equal(checklist.children[1].due, '2027-01-08')
  assert.ok(checklist.children[0].completedAt)
  assert.equal(checklist.completedAt, null)
  const board = find('Моя доска').board!
  assert.equal(board.cards[0].x, -250)
  assert.equal(board.cards[0].width, 333)
  assert.equal(board.cards[1].kind === 'link' && board.cards[1].documentId, find('Ссылка').id)
  assert.equal(board.edges.length, 1)
  assert.equal(board.edges[0].from, board.cards[0].id)
  assert.equal(board.edges[0].to, board.cards[1].id)
  assert.equal(board.cards[2].kind, 'image')
  const image = await fetch(base + '/files/' + files[0])
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png)
  const txt = collection(tree, new Set([item.id, find('Моя доска').id]))
  for (const part of ['# Цели', 'План/Планы/Цели', '2026-12-24', '[x] Выбрать', '[ ] Сделать',
    'Задача на доске', '1 → 2 · Дальше', 'Ссылка на документ · План/Планы/Ссылка']) assert.ok(txt.includes(part), part)
  assert.doesNotMatch(txt, /Не экспортировать|Скрытый текст|# Ссылка|atlas:/)
})

test('Одинаковые имена и снятая галочка не перенаправляют ссылки на чужие заметки', async () => {
  const vault = await readVault([file('А/Отчёт.md', 'А'), file('Б/Отчёт.md', 'Б'),
    file('План.md', '[[Отчёт]] и [[А/Отчёт]]')])
  const result = previewVault(vault, new Set(vault.materials.filter(m => !m.path.startsWith('А/')).map(m => m.id)))
  assert.match(result.warnings.join(' '), /Неоднозначная ссылка/)
  assert.match(result.warnings.join(' '), /Файл не выбран/)
  assert.doesNotMatch(JSON.stringify(result.entries), /atlas:/)
})

test('Markdown раскрывает колонки и свёрнутый текст, не оставляет служебных строк', async () => {
  const p = (text: string) => schema.node('paragraph', null, schema.text(text))
  const doc = schema.node('doc', null, [
    schema.node('columns', null, ['Слева', 'Справа'].map(text => schema.node('column', null, p(text)))),
    schema.node('fold', { title: 'Итог' }, p('Результат'))
  ])
  const item = { title: 'Год', document: { version: 1, body: doc.toJSON(), appearance: defaults } } as AtlasItem
  const result = await markdown(atlasTree([], 'manual'), item)
  assert.match(result, /# Год[\s\S]*Слева[\s\S]*Справа[\s\S]*Итог[\s\S]*Результат/)
  assert.doesNotMatch(result, /<!-- atlas:/)
})

test('Восстановление пропускает удалённые вкладки и повреждённые настройки', t => {
  const data = new Map<string, string>()
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => data.get(key) } })
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  const tree = atlasTree([{ id: 'one', kind: 'document' }, { id: 'dir', kind: 'folder' }] as AtlasItem[], 'manual')
  const key = 'trellis.atlas.v1.tabs'
  data.set(key, JSON.stringify({ tabs: ['one', 'one', 'dir', 'gone'], activeId: 'gone', expanded: ['dir', 'one'], collapsed: true }))
  const state = restoreTabs(tree)
  assert.deepEqual(state.tabs, ['one'])
  assert.equal(state.activeId, 'one')
  assert.deepEqual([...state.expanded], ['dir'])
  assert.ok(state.collapsed)
  data.set(key, '{')
  assert.deepEqual(restoreTabs(tree).tabs, [])
  data.set('trellis.atlas.v1.board.a', '{"zoom":2,"x":1,"y":-80}')
  data.set('trellis.atlas.v1.board.b', '{"zoom":-3,"x":3,"y":8}')
  assert.deepEqual(restoreCamera('a'), { zoom: 2, x: 1, y: -80 })
  assert.equal(restoreCamera('b'), undefined)
})
