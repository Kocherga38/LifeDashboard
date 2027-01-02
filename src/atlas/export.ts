import { defaultMarkdownSerializer, MarkdownSerializer } from 'prosemirror-markdown'
import type { Node } from 'prosemirror-model'
import type { AtlasItem } from '../../shared/atlas'
import { fromText, schema } from '../../shared/atlas-document'
import { flattenTasks, priorities, type AtlasTask } from '../../shared/atlas-tasks'
import type { AtlasTree } from './tree'
import { fileUrl } from './assets'
import { dataUrl } from './obsidian'

export function pages(tree: AtlasTree, parent: string | null = null): AtlasItem[] {
  return (tree.children.get(parent) ?? []).flatMap(item =>
    item.kind === 'folder' ? [item, ...pages(tree, item.id)] : [item])
}

export function body(item: AtlasItem): Node {
  return item.document ? schema.nodeFromJSON(item.document.body) : fromText(item.content)
}

export function taskDetails(task: AtlasTask, short = false) {
  return [task.due && 'Срок ' + task.due, task.priority && 'Приоритет ' + priorities[task.priority].toLowerCase(),
    task.completedAt && 'Выполнено ' + (short ? task.completedAt.slice(0, 10) : task.completedAt)].filter(Boolean).join(' · ')
}

function path(tree: AtlasTree, item: AtlasItem) {
  return [...tree.parents(item), item].map(row => row.title).join('/')
}

// Portable Markdown and the readable text bundle share a traversal. No editor
// placeholders or internal file URLs are useful outside Trellis.
function render(tree: AtlasTree, doc: Node, files?: Map<string, string>) {
  const serializer = new MarkdownSerializer({
    ...defaultMarkdownSerializer.nodes,
    checklist(state, node) {
      for (const { task, depth } of flattenTasks(node.attrs.items)) {
        const indent = '    '.repeat(depth)
        state.write(indent + (task.completedAt ? '- [x] ' : '- [ ] '))
        state.text(task.title.replaceAll('\n', ' '))
        state.write('\n')
        for (const line of [taskDetails(task), ...task.description.split('\n')]) {
          if (line) {
            state.write(indent + '    ')
            state.text(line)
            state.write('\n')
          }
        }
      }
      state.closeBlock(node)
    },
    table(state, table) {
      table.forEach((row, _, index) => {
        const cells = row.content.content.map(cell =>
          serializer.serialize(cell).replaceAll('|', '\\|').replaceAll('\n', '<br>'))
        state.write('| ' + cells.join(' | ') + ' |\n')
        if (!index) state.write('|' + ' --- |'.repeat(cells.length) + '\n')
      })
      state.closeBlock(table)
    },
    asset(state, node) {
      const { id, name, kind } = node.attrs
      const ref = files?.get(id)
      if (ref) {
        state.write(kind === 'image' ? '![' : '[')
        state.text(name)
        state.write('][' + ref + ']')
      } else {
        state.write(kind === 'image' ? 'Изображение · ' : 'Вложение · ')
        state.text(name)
      }
      state.closeBlock(node)
    },
    fold(state, node) {
      state.write('**')
      state.text(node.attrs.title)
      state.write('**\n\n')
      state.renderContent(node)
    },
    columns(state, node) { state.renderContent(node) },
    column(state, node) { state.renderContent(node) }
  }, {
    ...defaultMarkdownSerializer.marks,
    underline: { open: '<u>', close: '</u>' },
    strike: { open: '~~', close: '~~' },
    ink: { open: '', close: '' }, highlight: { open: '', close: '' },
    link: { open: '[', close(_, mark) {
      const href = mark.attrs.href as string
      if (!href.startsWith('atlas:')) return '](' + href.replace(/[()]/g, encodeParen) + ')'
      const item = tree.byId.get(href.slice(6))
      if (!item) return '] (страница удалена)'
      const name = path(tree, item) + (item.kind === 'board' ? '.canvas' : '.md')
      return files ? '](' + name.split('/').map(encodeURIComponent).join('/').replace(/[()]/g, encodeParen) + ')' :
        '] (' + name + ')'
    } }
  })
  return serializer.serialize(doc)
}

function encodeParen(char: string) { return char === '(' ? '%28' : '%29' }

export function collection(tree: AtlasTree, selected: Set<string>) {
  return pages(tree).filter(item => item.kind !== 'folder' && selected.has(item.id)).map(item => {
    const lines = ['# ' + item.title, 'Путь · ' + path(tree, item),
      'Создано · ' + item.createdAt, 'Изменено · ' + item.updatedAt, '']
    if (item.kind === 'document') lines.push(render(tree, body(item)))
    else if (item.board) {
      const indexes = new Map<string, number>()
      item.board.cards.forEach((card, i) => {
        indexes.set(card.id, i + 1)
        lines.push('## Карточка ' + (i + 1) + ' · ' + card.x + ', ' + card.y + ' · ' + card.width + ' × ' + card.height)
        if (card.kind === 'text') lines.push(render(tree, schema.nodeFromJSON(card.document.body)))
        if (card.kind === 'rect') lines.push('Прямоугольник')
        if (card.kind === 'image') lines.push('Изображение · ' + card.name)
        if (card.kind === 'link') {
          const linked = tree.byId.get(card.documentId)
          lines.push('Ссылка на документ · ' + (linked ? path(tree, linked) : 'недоступен'))
        }
        lines.push('')
      })
      if (item.board.edges.length) lines.push('## Связи')
      for (const edge of item.board.edges)
        lines.push(indexes.get(edge.from) + ' → ' + indexes.get(edge.to) + (edge.label ? ' · ' + edge.label : ''))
    }
    return lines.join('\n')
  }).join('\n\n---\n\n') + '\n'
}

export async function markdown(tree: AtlasTree, item: AtlasItem) {
  const doc = body(item)
  const refs = new Map<string, string>()
  const cover = item.document?.appearance.cover
  if (cover) refs.set(cover, 'cover')
  doc.descendants(node => {
    if (node.type.name === 'asset' && !refs.has(node.attrs.id)) refs.set(node.attrs.id, 'file-' + (refs.size + 1))
  })
  const parts: string[] = []
  const last = doc.lastChild
  const meta = last?.type.name === 'fold' && last.attrs.title === 'Свойства Obsidian' &&
    last.childCount === 1 && last.firstChild?.attrs.params === 'yaml'
  if (meta) parts.push('---\n' + last.textContent + '\n---')
  if (cover) parts.push('![Обложка][cover]')
  parts.push('# ' + item.title, render(tree, meta ? doc.cut(0, doc.content.size - last.nodeSize) : doc, refs))
  for (const [id, ref] of refs) {
    const response = await fetch(fileUrl(id))
    if (!response.ok) throw new Error('Вложение недоступно. Проверь документ.')
    parts.push('[' + ref + ']: ' + await dataUrl(await response.blob()))
  }
  return parts.join('\n\n') + '\n'
}

export function download(name: string, file: Blob | string) {
  const link = document.createElement('a')
  link.download = name.replace(/[\\/:*?"<>|]/g, '_')
  link.href = URL.createObjectURL(typeof file === 'string'
    ? new Blob([file], { type: 'text/plain;charset=utf-8' }) : file)
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(link.href), 60000)
}
