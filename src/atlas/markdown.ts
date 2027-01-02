import MarkdownIt from 'markdown-it'
import type { Node } from 'prosemirror-model'
import { defaultMarkdownParser, defaultMarkdownSerializer, MarkdownParser, MarkdownSerializer } from 'prosemirror-markdown'
import { schema } from '../../shared/atlas-document'

const md = new MarkdownIt('commonmark', { html: false }).enable(['strikethrough', 'table'])
// Only these inline formatting tags are understood. No HTML is rendered.
md.inline.ruler.before('autolink', 'atlas-style', (state, silent) => {
  if (state.src[state.pos] !== '<') return false
  const match = /^<(\/?)(u|ink|highlight)(?: (#[a-fA-F\d]{6}))?>/.exec(state.src.slice(state.pos))
  if (!match) return false
  const [, close, tag, color] = match
  if (!close && tag !== 'u' && !color) return false
  if (!silent) {
    const token = state.push(tag + (close ? '_close' : '_open'), tag, close ? -1 : 1)
    if (color) token.attrSet('color', color)
  }
  state.pos += match[0].length
  return true
})
export function markdownParser(md: InstanceType<typeof MarkdownIt>) {
  md.core.ruler.after('inline', 'cell-paragraphs', state => {
    // GFM drops surplus cells. Refuse the edit instead of losing the rightmost text.
    const lines = state.src.split('\n')
    for (const token of state.tokens) {
      if (token.type !== 'table_open' || !token.map) continue
      const [start, end] = token.map
      const count = (line: string) => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).length
      const width = count(lines[start])
      for (let i = start + 2; i < end; i++) {
        if (count(lines[i]) > width) throw new Error('В таблице больше ячеек, чем заголовков.')
      }
    }
    state.tokens = state.tokens.flatMap(token => {
      if (/^t[hd]_open$/.test(token.type)) return [token, new state.Token('paragraph_open', 'p', 1)]
      if (/^t[hd]_close$/.test(token.type)) return [new state.Token('paragraph_close', 'p', -1), token]
      return [token]
    })
  })
  return new MarkdownParser(schema, md, {
    ...defaultMarkdownParser.tokens,
    image: { node: 'asset', getAttrs() { throw new Error('Вставляй изображения через Editor.') } },
    s: { mark: 'strike' }, u: { mark: 'underline' },
    ink: { mark: 'ink', getAttrs: token => ({ color: token.attrGet('color') }) },
    highlight: { mark: 'highlight', getAttrs: token => ({ color: token.attrGet('color') }) },
    table: { block: 'table' }, thead: { ignore: true }, tbody: { ignore: true },
    tr: { block: 'table_row' }, th: { block: 'table_header' }, td: { block: 'table_cell' }
  })
}
const parser = markdownParser(md)
const serializer = new MarkdownSerializer({
  ...defaultMarkdownSerializer.nodes,
  table(state, table) {
    table.forEach((row, _, index) => {
      const cells: string[] = []
      row.forEach(cell => cells.push(serializer.serialize(cell).replaceAll('|', '\\|')))
      state.write('| ' + cells.join(' | ') + ' |\n')
      if (!index) state.write('|' + ' --- |'.repeat(cells.length) + '\n')
    })
    state.closeBlock(table)
  }
}, {
  ...defaultMarkdownSerializer.marks,
  underline: { open: '<u>', close: '</u>' },
  strike: { open: '~~', close: '~~' },
  ink: { open: (_, mark) => '<ink ' + mark.attrs.color + '>', close: '</ink>' },
  highlight: { open: (_, mark) => '<highlight ' + mark.attrs.color + '>', close: '</highlight>' }
})

function parse(source: string) {
  // Reject unmatched colour tags before markdown-it changes its delimiter stack.
  const tags: string[] = []
  for (const [, close, tag] of source.matchAll(/<(\/?)(u|highlight|ink)(?: #[a-fA-F\d]{6})?>/g)) {
    if (!close) tags.push(tag)
    else if (tags.pop() !== tag) throw new Error('Проверь оформление и закрывающие теги.')
  }
  if (tags.length) throw new Error('Проверь оформление и закрывающие теги.')
  const doc = parser.parse(source)
  doc.check()
  return doc
}

// Protected boundaries reference actual nodes in the current document. They carry
// no JSON, file bytes or user-controlled HTML. Text inside columns stays editable.
type Boundary = { line: string; node: Node; role: 'start' | 'end' | 'keep' }
export function markdownSource(doc: Node) {
  const boundaries: Boundary[] = []
  const parts: string[] = []
  const expected = protectedParts(doc)
  function boundary(node: Node, role: Boundary['role'], name: string) {
    const line = '<!-- atlas:' + (boundaries.length + 1) + ' ' + name.replace(/[\r\n]/g, ' ') + ' -->'
    boundaries.push({ line, node, role })
    parts.push(line)
  }
  function emit(node: Node) {
    const name = node.type.name
    if (name === 'checklist') {
      boundary(node, 'keep', 'Чек-лист · ' + (node.attrs.items[0]?.title.slice(0, 60) || 'Задачи'))
      return
    }
    if (name === 'columns' || name === 'column' || name === 'fold') {
      boundary(node, 'start', name === 'fold' ? 'fold · ' + node.attrs.title : name)
      node.forEach(emit)
      boundary(node, 'end', '/' + name)
      return
    }
    const block = schema.node('doc', null, [node])
    try {
      const value = serializer.serialize(block).trimEnd()
      if (value && !value.includes('<!-- atlas:') && parse(value).eq(block)) {
        parts.push(value)
        return
      }
    } catch { /* Non-CommonMark nodes stay in the original document. */ }
    boundary(node, 'keep', name === 'asset' ? node.attrs.name :
      (node.textContent ? name + ' · ' + node.textContent.slice(0, 60) : name))
  }
  if (doc.childCount !== 1 || doc.firstChild!.content.size || doc.firstChild!.type !== schema.nodes.paragraph)
    doc.forEach(emit)

  function read(source: string) {
    const stack: Node[][] = [[]]
    let cursor = 0
    const lines: string[] = []
    function flush() {
      const value = lines.splice(0).join('\n')
      if (value.trim()) parse(value).forEach(node => stack.at(-1)!.push(node))
    }
    for (const line of source.split('\n')) {
      if (!line.startsWith('<!-- atlas:')) {
        lines.push(line)
        continue
      }
      const part = boundaries[cursor++]
      if (!part || part.line !== line) throw new Error('Восстанови служебные строки Atlas и их порядок.')
      flush()
      if (part.role === 'start') stack.push([])
      if (part.role === 'keep') stack.at(-1)!.push(part.node)
      if (part.role === 'end') {
        const children = stack.pop()!
        stack.at(-1)!.push(part.node.type.createChecked(part.node.attrs, children))
      }
    }
    if (cursor !== boundaries.length) throw new Error('Пропущена служебная строка Atlas.')
    flush()
    const result = schema.node('doc', null, stack[0].length ? stack[0] : [schema.node('paragraph')])
    result.check()
    // Refuse ambiguous loss of rich formatting, links or table cells.
    const actual = protectedParts(result)
    for (const [part, count] of expected) {
      if ((actual.get(part) ?? 0) < count)
        throw new Error('Изменение затронет оформление, таблицу или ссылку. Для удаления используй Editor.')
    }
    return result
  }
  const text = parts.join('\n\n')
  // Adjacent lists or other Markdown constructs can merge when concatenated.
  // Never apply such a conversion implicitly.
  if (!read(text).eq(doc)) throw new Error('Разметка неоднозначна. Продолжи редактирование в Editor.')
  return { text, read, protected: !!boundaries.length }
}

function protectedParts(doc: Node) {
  const parts = new Map<string, number>()
  doc.descendants(node => {
    if (['table_cell', 'table_header'].includes(node.type.name))
      parts.set('cells', (parts.get('cells') ?? 0) + 1)
    for (const mark of node.marks) {
      if (!['link', 'ink', 'highlight', 'underline'].includes(mark.type.name)) continue
      const key = JSON.stringify(mark.toJSON())
      parts.set(key, (parts.get(key) ?? 0) + 1)
    }
  })
  return parts
}
