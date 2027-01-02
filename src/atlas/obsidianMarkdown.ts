import MarkdownIt from 'markdown-it'
import type { Node } from 'prosemirror-model'
import { fromText, schema, safeLink } from '../../shared/atlas-document'
import { newTask, type AtlasTask } from '../../shared/atlas-tasks'
import type { Asset } from './assets'
import { markdownParser } from './markdown'

type Context = {
  resolve: (path: string) => { id: string; asset?: Asset } | undefined
  warn: (message: string) => void
  modified: string
}

const md = new MarkdownIt('commonmark', { html: false }).enable(['strikethrough', 'table'])
// Let markdown-it protect fenced code, inline code and escaped brackets.
md.inline.ruler.before('image', 'wikilink', (state, silent) => {
  if (!['[', '!'].includes(state.src[state.pos])) return false
  const match = /^(!?)\[\[([^\]\n]+)\]\]/.exec(state.src.slice(state.pos))
  if (!match) return false
  if (!silent) {
    const token = state.push('wiki', '', 0)
    token.content = match[0]
  }
  state.pos += match[0].length
  return true
})
md.core.ruler.after('inline', 'obsidian', state => {
  const { resolve, warn, assets } = state.env as Context & { assets: Map<string, Asset> }
  for (const block of state.tokens) {
    if (block.type === 'heading_open' && +block.tag.slice(1) > 3) {
      warn('Заголовки глубже третьего уровня перенесены как H3.')
      block.tag = 'h3'
    }
    if (!block.children) continue
    const children = block.children
    const result = []
    for (let i = 0; i < children.length; i++) {
      const t = children[i]
      if (t.type === 'softbreak') t.type = 'hardbreak'
      const wiki = t.type === 'wiki'
      const image = t.type === 'image'
      if (!wiki && !image && t.type !== 'link_open') {
        result.push(t)
        continue
      }
      const [path, alias] = wiki ? t.content.replace(/^!?\[\[|\]\]$/g, '').split('|') :
        [String(t.attrGet(image ? 'src' : 'href')), t.content]
      if (!image && !wiki && safeLink(path) && !path.startsWith('atlas:')) {
        result.push(t)
        continue
      }
      const target = resolve(path)
      if (!wiki && !image && target && !target.asset) {
        t.attrSet('href', 'atlas:' + target.id)
        result.push(t)
        continue
      }
      let label = alias || path
      if (!image && !wiki) {
        label = ''
        while (children[i + 1] && children[++i].type !== 'link_close') label += children[i].content
      }
      const text = new state.Token('text', '', 0)
      if (!target) {
        text.content = wiki ? t.content : (image ? '!' : '') + '[' + label + '](' + path + ')'
        result.push(text)
      } else {
        const open = new state.Token('link_open', 'a', 1)
        open.attrSet('href', 'atlas:' + target.id)
        text.content = label || path
        if (target.asset) assets.set(target.id, target.asset)
        else if (image || t.content.startsWith('!')) warn('Встроенная заметка «' + path + '» перенесена ссылкой.')
        result.push(open, text, new state.Token('link_close', 'a', -1))
      }
    }
    block.children = result
  }
})
const parser = markdownParser(md)

function asTask(row: Node, context: Context): AtlasTask | undefined {
  const [first, ...rest] = row.content.content
  const match = /^\[([ xX])\](?:\s+|$)(.*)$/s.exec(first.textBetween(0, first.content.size, '\n', '\n'))
  if (!match) return
  const [title, ...description] = match[2].split('\n')
  const task = newTask(title)
  task.description = description.join('\n')
  const day = (icon: string) => {
    const date = new RegExp(icon + '\\s*(\\d{4}-\\d{2}-\\d{2})').exec(task.title)?.[1]
    if (date && !date.startsWith('0000') && Number.isFinite(Date.parse(date)) &&
        new Date(date).toISOString().startsWith(date)) {
      task.title = task.title.replace(new RegExp(icon + '\\s*' + date), '').trim()
      return date
    }
  }
  task.due = day('📅') ?? null
  if (match[1] !== ' ') {
    const done = day('✅')
    task.completedAt = done ? new Date(done).toISOString() : context.modified
  }
  const priority = task.title.match(/⏫|🔺|🔼|🔽|⏬/)?.[0]
  if (priority) {
    task.priority = priority === '🔼' ? 'medium' : ['🔽', '⏬'].includes(priority) ? 'low' : 'high'
    task.title = task.title.replace(priority, '').trim()
  }
  if (first.content.content.some(node => node.marks.length))
    context.warn('Оформление и ссылки в названиях задач сохранены обычным текстом.')
  for (const part of rest) {
    if (part.type.name === 'checklist') task.children.push(...part.attrs.items)
    else if (part.isTextblock) task.description += (task.description ? '\n' : '') + part.textContent
    else return
  }
  if (task.children.length && !!task.completedAt !== task.children.every(child => child.completedAt)) {
    task.completedAt = task.completedAt ? null : context.modified
    context.warn('Статус родительской задачи определён по подзадачам.')
  }
  return task
}

export function obsidianBlocks(source: string, context: Context) {
  const assets = new Map<string, Asset>()
  function convert(node: Node): Node[] {
    if (node.isLeaf || node.type.name === 'code_block') return [node]
    if (node.isTextblock) {
      const parts: Node[] = []
      let inline: Node[] = []
      node.forEach(child => {
        const link = schema.marks.link.isInSet(child.marks)
        const asset = link && assets.get(link.attrs.href.slice(6))
        if (!asset) inline.push(child)
        else {
          if (inline.length) parts.push(node.type.create(node.attrs, inline))
          parts.push(schema.node('asset', asset))
          inline = []
        }
      })
      if (inline.length || !parts.length) parts.push(node.type.create(node.attrs, inline))
      return parts
    }
    const children = node.content.content.flatMap(convert)
    if (node.type.name === 'list_item' && children[0].type !== schema.nodes.paragraph)
      children.unshift(schema.node('paragraph'))
    if (node.type.name !== 'bullet_list' && node.type.name !== 'ordered_list')
      return [node.type.createChecked(node.attrs, children)]
    const blocks: Node[] = []
    let rows: Node[] = [], items: AtlasTask[] = []
    function flush() {
      if (rows.length) blocks.push(node.type.create(node.attrs, rows))
      if (items.length) blocks.push(schema.node('checklist', { items }))
      rows = []
      items = []
    }
    for (const row of children) {
      const task = asTask(row, context)
      if ((task && rows.length) || (!task && items.length)) flush()
      if (task) items.push(task)
      else rows.push(row)
    }
    flush()
    return blocks
  }
  if (/^\s*(?:```(?:dataview|dataviewjs|mermaid)|>\s*\[!|[-*+] \[[^ xX\]])/mi.test(source))
    context.warn('Специальные блоки или статусы Obsidian сохраняются без функций плагинов.')
  try {
    const doc = parser.parse(source, { ...context, assets })
    const [converted] = convert(doc)
    converted.check()
    return [...converted.content.content]
  } catch {
    context.warn('Не удалось разобрать Markdown. Исходная разметка сохранена как текст.')
    return [...fromText(source).content.content]
  }
}
