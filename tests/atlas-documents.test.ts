import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { randomUUID } from 'node:crypto'
import { EditorState } from 'prosemirror-state'
import { schema, fromText, defaults, plainText, validateDocument } from '../shared/atlas-document.js'
import { markdownSource } from '../src/atlas/markdown.js'
import { columns, moveBlock } from '../src/atlas/blocks.js'
import { createApi } from '../server/api.js'
import { migrate } from '../server/database.js'
import { testDatabase } from './db.js'

const parse = (text: string) => markdownSource(fromText('')).read(text)
const paragraph = (text: string) => fromText(text).firstChild!

test('Редактор открывает старый текст буквально. Markdown сохраняет оформление и структуру', () => {
  const legacy = '## Не заголовок\n\n**Не выделение**\n'
  assert.equal(plainText(fromText(legacy)), legacy)
  const target = randomUUID()
  const styled = parse('***<u>~~<ink #aa2288><highlight #667788>Мысль</highlight></ink>~~</u>***')
  const layout = schema.node('columns', null, [
    schema.node('column', null, [paragraph('Первый')]),
    schema.node('column', null, [schema.node('fold', { title: 'Показать' }, [paragraph('Второй')])])
  ])
  const asset = schema.node('asset', { id: randomUUID(), kind: 'pdf', name: 'План.pdf', width: 70 })
  const doc = schema.node('doc', null, [
    ...parse('# План\n\nНачало\n\n1. Первый\n2. Второй\n\n> Цитата\n\n---').children,
    styled.firstChild!, layout, asset,
    parse('| Срок | Проект |\n|---|---|\n| Март | Атлас |').firstChild!,
    parse('[Ссылка](atlas:' + target + ')').firstChild!,
    paragraph('После колонок')
  ])
  const source = markdownSource(doc)
  assert.ok(source.protected)
  assert.ok(source.read(source.text).eq(doc))
  const changed = source.read(source.text.replace('Начало', 'Итоги').replace('Второй\n\n<!--', 'Другой\n\n<!--'))
  assert.match(plainText(changed), /Итоги/)
  assert.match(plainText(changed), /Другой/)
  assert.ok(changed.child(5).eq(styled.firstChild!))
  assert.ok(changed.child(7).eq(asset))
  assert.equal(changed.lastChild!.textContent, 'После колонок')
  assert.throws(() => source.read(source.text.replace(/<!-- atlas:\d+ План.pdf -->/, '')), /Atlas/)
  assert.throws(() => source.read(source.text.replace('atlas:' + target, 'https://example.com')), /ссылку/)
  assert.throws(() => source.read(source.text.replace('| Март |', '| Март | Лишняя ячейка |')), /ячеек/)
  assert.throws(() => source.read(source.text.replace('<ink #aa2288>', '')), /оформление/)
})

test('Перенос между колонками сохраняет целые блоки и оставляет место для ввода', () => {
  const doc = schema.node('doc', null, [paragraph('Цель'), columns(2), paragraph('В конце')])
  const state = EditorState.create({ doc })
  const start = doc.child(0).nodeSize
  assert.equal(moveBlock(state, start, start + 2), undefined)
  const moved = state.apply(moveBlock(state, 0, start + 2)!)
  moved.doc.check()
  const cols = moved.doc.child(0)
  assert.equal(cols.child(0).textContent, 'Цель')
  const second = 2 + cols.firstChild!.nodeSize
  const right = moved.apply(moveBlock(moved, 2, second)!)
  assert.equal(right.doc.child(0).child(0).childCount, 1)
  assert.equal(right.doc.child(0).child(0).textContent, '')
  assert.equal(right.doc.child(0).child(1).textContent, 'Цель')
  assert.equal(right.doc.child(1).textContent, 'В конце')
})

test('Проверка документа запрещает некорректные ссылки, разметку и оформление', () => {
  const body = fromText('Текст').toJSON()
  const input = { version: 1 as const, appearance: defaults, body }
  for (const width of [9,101,NaN]) {
    assert.throws(() => validateDocument({ ...input, appearance: { ...defaults, width } }))
  }
  body.content[0].content[0].marks = [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]
  assert.throws(() => validateDocument(input))
  assert.throws(() => validateDocument({ ...input, body: { type: 'unknown' } }))
})

test('Atlas сохраняет версии документа, оформление и файлы, защищает от устаревшей записи и копирует вложения', async t => {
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
  const action = (body: unknown) => request('atlas', 'POST', body)
  const id = (await action({ type: 'create', kind: 'document', title: 'Цели', parentId: null })).createdId
  const path = 'atlas/' + id
  await request(path, 'PATCH', { content: 'Старый текст', revision: 0 })
  const file = async (name: string, bytes: Buffer, image = false) => {
    const response = await fetch(base + 'atlas/files?name=' + encodeURIComponent(name) + (image ? '&image=1' : ''), {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes
    })
    assert.equal(response.status, 201)
    return response.json()
  }
  const cover = await file('Фон.png', Buffer.from('89504e470d0a1a0a', 'hex'), true)
  const pdf = await file('План.pdf', Buffer.from('%PDF-1.6'))
  const raw = Buffer.from('<html>Тест</html>')
  const other = await file('документ.html', raw)
  const download = (id: string) => fetch(base + 'atlas/files/' + id)
  assert.equal((await download(pdf.id)).headers.get('content-type'), 'application/pdf')
  const response = await download(other.id)
  assert.match(response.headers.get('content-disposition')!, /attachment/)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), raw)
  const doc = {
    version: 1, appearance: { ...defaults, width: 70, emoji: '🌱', cover: cover.id, position: 75 },
    body: schema.node('doc', null, [paragraph('Цель на год'), schema.node('asset', pdf)]).toJSON()
  }
  const save = (revision: number, document: unknown, status = 200) =>
    request(path, 'PATCH', { revision, document }, status)
  assert.equal((await save(1, doc)).revision, 2)
  assert.equal((await save(1, doc)).revision, 2)
  await request(path, 'PATCH', { content: 'Старая вкладка', revision: 2 }, 409)
  await save(1, { ...doc, appearance: defaults }, 409)
  await save(2, { ...doc, appearance: { ...defaults, cover: randomUUID() } }, 400)
  const next = { ...doc, appearance: { ...defaults, font: 'serif' } }
  assert.equal((await save(2, next)).revision, 3)
  await action({ type: 'rename', id, title: 'Цели 2027' })
  const versions = await request(path + '/versions')
  assert.deepEqual(versions.map((v: { revision: string }) => v.revision), ['3','2','1','0'])
  const saved = (await request('activity/' + versions[1].id)).after_data.document
  assert.deepEqual(saved, JSON.parse(JSON.stringify(doc)))
  assert.equal((await save(3, saved)).revision, 4)
  const copy = (await action({ type: 'duplicate', id })).createdId
  await action({ type: 'delete', id })
  await migrate(db)
  const [item] = (await request('atlas')).items
  assert.equal(item.id, copy)
  assert.equal(item.content, 'Цель на год\nПлан.pdf')
  assert.deepEqual(item.document, saved)
  const backup = await request('export')
  assert.ok(backup.atlas_files.some((row: { id: string }) => row.id === pdf.id))
  assert.deepEqual(backup.atlas_items[0].document, saved)
})
