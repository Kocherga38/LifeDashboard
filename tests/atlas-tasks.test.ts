import test from 'node:test'
import assert from 'node:assert/strict'
import type { AtlasItem } from '../shared/atlas.js'
import { defaults, fromText, plainText, schema, validateDocument } from '../shared/atlas-document.js'
import { editTask, moveTask, newTask, percent, taskProgress, toggleTask } from '../shared/atlas-tasks.js'
import type { AtlasTask } from '../shared/atlas-tasks.js'
import { filterTasks, indexTasks, noFilters, toggleFromSummary } from '../src/atlas/tasks.js'
import { atlasTree, findMatches } from '../src/atlas/tree.js'
import { markdownSource } from '../src/atlas/markdown.js'

const now = '2027-01-03T22:15:00.000Z'
const later = '2027-01-04T20:45:00.000Z'
const list = (items: AtlasTask[]) => schema.node('checklist', { items, hideDone: true, hideProgress: true })
const document = (...nodes: ReturnType<typeof list>[]) => ({
  version: 1 as const, body: schema.node('doc', null, nodes).toJSON(), appearance: defaults
})

function item(id: string, parentId: string | null, doc?: ReturnType<typeof document>): AtlasItem {
  return { id, title: id, parentId, kind: doc ? 'document' : 'folder', document: doc,
    content: doc ? plainText(validateDocument(doc).body) : '',
    position: 0, pinned: false, revision: 1, createdAt: now, updatedAt: now }
}

test('Прогресс папки учитывает только конечные задачи всех списков и подпапок · 10 из 20', () => {
  function sample(done: number, total: number) {
    return list(Array.from({ length: total }, (_, i) =>
      ({ ...newTask('Задача ' + i), completedAt: i < done ? now : null })))
  }
  const folder = item('2027', null)
  const nested = item('Весна', folder.id)
  const a = item('Работа', folder.id, document(sample(3, 5), sample(2, 5)))
  const b = item('Учёба', nested.id, document(schema.node('fold', null, [sample(5, 10)])))
  const empty = item('Пусто', folder.id, document(list([])))
  const tree = atlasTree([folder, nested, a, b, empty], 'manual')
  const { rows, progress } = indexTasks(tree)
  assert.equal(rows.length, 20)
  assert.deepEqual(progress.get(folder.id), { done: 10, total: 20 })
  assert.equal(percent(progress.get(folder.id)!), 50)
  assert.deepEqual(progress.get(a.id), { done: 5, total: 10 })
  assert.deepEqual(progress.get(nested.id), { done: 5, total: 10 })
  assert.ok(!progress.has(empty.id))
  const moved = atlasTree([folder, nested, a, { ...b, parentId: null }], 'title')
  assert.deepEqual(indexTasks(moved).progress.get(folder.id), { done: 5, total: 10 })
  assert.deepEqual(indexTasks(moved).progress.get(nested.id), undefined)
})

test('Последняя галочка и повторное открытие пересчитывают всю цепочку и сохраняют время других задач', () => {
  const first = { ...newTask('Тема'), completedAt: now }
  const second = newTask('Практика')
  const middle = { ...newTask('Урок'), children: [first, second] }
  const root = { ...newTask('Курс'), children: [middle] }
  assert.deepEqual(taskProgress([root]), { done: 1, total: 2 })
  const done = toggleTask([root], second.id, later)
  assert.equal(done[0].completedAt, later)
  assert.equal(done[0].children[0].completedAt, later)
  assert.equal(done[0].children[0].children[0].completedAt, now)
  assert.deepEqual(taskProgress(done), { done: 2, total: 2 })
  assert.deepEqual(toggleTask(done, second.id), [root])
  assert.deepEqual(toggleTask([root], root.id, later), done)
  assert.deepEqual(taskProgress(toggleTask(done, root.id)), { done: 0, total: 2 })
  assert.equal(editTask(done, first.id, () => null)[0].completedAt, later)
  assert.equal(editTask([root], second.id, () => null, later)[0].completedAt, later)
  assert.equal(root.completedAt, null)
})

test('Переносит поддерево, меняет вложенность, запрещает циклы и пересчитывает оба списка', () => {
  const a = newTask('Первая')
  const b = newTask('Вторая')
  const parent = { ...newTask('Группа'), children: [b] }
  const c = { ...newTask('Готово'), completedAt: now }
  const items = [a, parent, c]
  assert.equal(moveTask(items, items, parent.id, { id: b.id, where: 'inside' }), undefined)
  assert.equal(moveTask(items, items, b.id, { id: 'нет', where: 'before' }), undefined)
  assert.deepEqual(moveTask(items, items, parent.id, { id: a.id, where: 'before' })!.target, [parent, a, c])
  assert.deepEqual(moveTask(items, items, parent.id, { where: 'end' })!.target, [a, c, parent])
  const grouped = moveTask(items, items, b.id, { id: c.id, where: 'inside' })!.target
  assert.deepEqual(grouped[2].children, [b])
  assert.equal(grouped[2].completedAt, null)
  const other = moveTask(items, [newTask('Другой')], parent.id, { where: 'end' })!
  assert.deepEqual(other.source, [a, c])
  assert.deepEqual(other.target[1], parent)
  assert.deepEqual(items, [a, parent, c])
})

test('Сводка изменяет только документ-источник. Поиск находит описание, а Markdown сохраняет свойства', () => {
  const child = { ...newTask('Записаться'), description: 'Вечерняя группа', priority: 'high' as const, due: '2027-01-05' }
  const parent = { ...newTask('Плавание'), children: [child] }
  const content = document(fromText('План').firstChild!, schema.node('columns', null, [
    schema.node('column', null, [list([parent])]), schema.node('column', null, [fromText('Текст').firstChild!])
  ]))
  const page = item('Цели', null, content)
  const copy = item('Копия', null, content)
  const tree = atlasTree([page, copy], 'manual')
  const { rows, progress } = indexTasks(tree)
  assert.deepEqual(progress.get(page.id), { done: 0, total: 1 })
  assert.equal(rows.length, 4)
  assert.equal(findMatches([page], 'вечерняя')[0].excerpt?.match, 'Вечерняя')
  assert.equal(findMatches([page], 'записаться')[0].excerpt?.match, 'Записаться')
  const changed = toggleFromSummary(rows[1])
  const source = markdownSource(changed)
  assert.ok(source.protected)
  const result = source.read(source.text.replace('План', 'Итоги'))
  assert.throws(() => source.read(source.text.replace('Чек-лист', 'Список')), /Atlas/)
  const next = item('Цели', null, { ...content, body: result.toJSON() })
  const index = indexTasks(atlasTree([next, copy], 'manual'))
  assert.deepEqual(index.progress.get(page.id), { done: 1, total: 1 })
  assert.deepEqual(index.progress.get(copy.id), { done: 0, total: 1 })
  assert.ok(index.rows[0].task.completedAt)
  assert.equal(index.rows[0].task.completedAt, index.rows[1].task.completedAt)
  assert.deepEqual(index.rows[1].task, { ...child, completedAt: index.rows[0].task.completedAt })
  const saved = result.nodeAt(index.rows[1].pos)!
  assert.equal(saved.attrs.hideDone, true)
  assert.equal(saved.attrs.hideProgress, true)
})

test('Фильтры сводки пересекаются и сравнивают календарные дни без часового пояса', () => {
  const day = '2027-01-03'
  const root = item('Год', null)
  const sub = item('Январь', root.id)
  const a = item('Дом', sub.id, document(list([
    { ...newTask('Вчера'), due: '2027-01-02' }, { ...newTask('Сегодня'), due: day },
    { ...newTask('Завтра'), due: '2027-01-04' }, newTask('Позже'),
    { ...newTask('Сдано'), due: '2027-01-01', completedAt: now }
  ])))
  const b = item('Разное', null, document(list([newTask('Отдельно')])))
  const tree = atlasTree([root, sub, a, b], 'manual')
  const { rows } = indexTasks(tree)
  function names(due: string, status = '', folder = '') {
    return filterTasks(rows, tree, { ...noFilters, folder, status, due }, day).map(row => row.task.title)
  }
  assert.deepEqual(names('today'), ['Сегодня'])
  assert.deepEqual(names('upcoming'), ['Завтра'])
  assert.deepEqual(names('overdue'), ['Вчера'])
  assert.deepEqual(names('overdue', 'done'), [])
  assert.deepEqual(names('', 'done'), ['Сдано'])
  assert.deepEqual(names('none'), ['Позже', 'Отдельно'])
  assert.deepEqual(names('none', 'open', root.id), ['Позже'])
})

test('Проверка данных на сервере отклоняет неоднозначные ID, неверные даты, поля и статусы', () => {
  const task = newTask('Проверка')
  for (const patch of [
    { id: 'bad' }, { due: '2027-02-29' }, { due: '01.03.2027' }, { completedAt: '2027-01-01' },
    { priority: 'urgent' }, { description: 2 }, { children: null }, { title: {} },
    { completedAt: now, children: [newTask('Ещё не выполнено')] }
  ]) {
    assert.throws(() => validateDocument(document(list([{ ...task, ...patch } as AtlasTask]))))
  }
  assert.throws(() => validateDocument(document(list([task]), list([task]))))
  assert.doesNotThrow(() => validateDocument(document(list([{ ...task, due: '2028-02-29' }]))))
})
