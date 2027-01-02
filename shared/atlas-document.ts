import { checkTasks, checklistText } from './atlas-tasks.js'
import { Schema } from 'prosemirror-model'
import type { MarkSpec, Node, NodeSpec } from 'prosemirror-model'
import { schema as common } from 'prosemirror-markdown'
import { tableNodes } from 'prosemirror-tables'

export const fonts = ['system', 'serif', 'mono'] as const
export type Appearance = {
  font: typeof fonts[number]
  width: number
  emoji: string
  cover: string | null
  position: number
}
export type AtlasDocument = {
  version: 1
  body: ReturnType<Node['toJSON']>
  appearance: Appearance
}
export const defaults: Appearance = { font: 'system', width: 85, emoji: '', cover: null, position: 50 }
export const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
export function safeLink(href: unknown): href is string {
  return typeof href === 'string' && (/^(https?:\/\/|mailto:)[^\s]+$/i.test(href) ||
    (href.startsWith('atlas:') && uuid.test(href.slice(6))) )
}

function colorMark(property: string): MarkSpec {
  return {
    attrs: { color: { validate(value) {
      if (!/^#[a-f0-9]{6}$/i.test(value)) throw new Error('Проверь цвет.')
    } } },
    toDOM(mark) { return ['span', { style: property + ':' + mark.attrs.color }, 0] }
  }
}

const extra: Record<string, NodeSpec> = {
  ...tableNodes({ tableGroup: 'block', cellContent: 'block+', cellAttributes: {} }),
  columns: {
    group: 'block', content: 'column{2,3}', isolating: true,
    toDOM: () => ['div', { class: 'doc-columns' }, 0]
  },
  column: {
    content: 'block+', isolating: true,
    toDOM: () => ['div', { class: 'doc-column' }, 0]
  },
  fold: {
    group: 'block', content: 'block+', defining: true, isolating: true,
    attrs: { title: { default: 'Подробнее', validate: 'string' } },
    toDOM: node => ['details', ['summary', node.attrs.title], ['div', 0]]
  },
  checklist: {
    group: 'block', atom: true, selectable: true,
    attrs: {
      items: { default: [] }, hideDone: { default: false, validate: 'boolean' },
      hideProgress: { default: false, validate: 'boolean' }
    },
    leafText: node => checklistText(node.attrs.items),
    toDOM: node => ['div', { class: 'doc-checklist' }, checklistText(node.attrs.items)]
  },
  asset: {
    group: 'block', atom: true, selectable: true,
    attrs: {
      id: { validate: 'string' }, name: { validate: 'string' }, kind: { validate: 'string' },
      width: { default: 100, validate: 'number' }
    },
    toDOM: node => ['div', { 'data-file': node.attrs.id }, node.attrs.name]
  }
}

export const schema = new Schema({
  nodes: common.spec.nodes.remove('image').update('heading', {
    ...common.nodes.heading.spec, content: 'inline*',
    attrs: { level: { default: 1, validate(value) {
      if (![1, 2, 3].includes(value)) throw new Error('Используй заголовки от первого до третьего уровня.')
    } } },
    parseDOM: [1, 2, 3].map(level => ({ tag: 'h' + level, attrs: { level } }))
  }).append(extra),
  marks: common.spec.marks.update('link', {
    ...common.marks.link.spec,
    attrs: { href: { validate(value) {
      if (!safeLink(value)) throw new Error('Недопустимый адрес ссылки.')
    } }, title: { default: null, validate: 'string|null' } },
    parseDOM: [{ tag: 'a[href]', getAttrs(element) {
      const href = element.getAttribute('href')
      return safeLink(href) ? { href } : false
    } }],
    toDOM(mark) {
      const { href, title } = mark.attrs
      return ['a', { href: safeLink(href) ? href : '#', title, target: '_blank', rel: 'noopener noreferrer' }, 0]
    }
  }).append({
    underline: { parseDOM: [{ tag: 'u' }], toDOM: () => ['u', 0] },
    strike: { parseDOM: [{ tag: 's' }, { tag: 'del' }], toDOM: () => ['s', 0] },
    ink: colorMark('color'), highlight: colorMark('background-color')
  })
})

// Stage 1 stored literal text. Never interpret its punctuation as Markdown on upgrade.
export function fromText(text: string) {
  return schema.node('doc', null, text.split(/\r?\n/).map(line =>
    schema.node('paragraph', null, line ? schema.text(line) : undefined)))
}

export function plainText(doc: Node) {
  return doc.textBetween(0, doc.content.size, '\n', node =>
    node.type.name === 'checklist' ? checklistText(node.attrs.items) :
    node.type.name === 'asset' ? node.attrs.name : node.type.name === 'hard_break' ? '\n' : '')
}

export function validateDocument(input: AtlasDocument) {
  const a = input?.appearance
  const percent = (n: number) => Number.isInteger(n) && n >= 0 && n <= 100
  if (input?.version !== 1 || !a || !fonts.includes(a.font) || !percent(a.width) || a.width < 10 ||
      typeof a.emoji !== 'string' || a.emoji.length > 32 || !percent(a.position) ||
      !(a.cover === null || (typeof a.cover === 'string' && uuid.test(a.cover))))
    throw new Error('Проверь оформление документа.')
  const body = schema.nodeFromJSON(input.body)
  if (body.type !== schema.nodes.doc) throw new Error('Повреждён документ.')
  body.check()
  const files = new Set<string>()
  if (a.cover) files.add(a.cover)
  const taskIds = new Set<string>()
  body.descendants(node => {
    if (node.type === schema.nodes.checklist) checkTasks(node.attrs.items, taskIds)
    if (node.type !== schema.nodes.asset) return
    const { id, name, kind, width } = node.attrs
    if (!uuid.test(id) || !name || !['image','pdf','file'].includes(kind) || !percent(width) || width < 10)
      throw new Error('Проверь вложение.')
    files.add(id)
  })
  return { body, files: [...files] }
}
