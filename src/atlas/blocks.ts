import { Fragment } from 'prosemirror-model'
import type { Node } from 'prosemirror-model'
import { Plugin, TextSelection } from 'prosemirror-state'
import type { EditorState, Transaction } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import type { EditorView } from 'prosemirror-view'
import { schema } from '../../shared/atlas-document'

const n = schema.nodes
export const paragraph = () => n.paragraph.create()

export function table() {
  const row = (header: boolean) => n.table_row.create(null, Array.from({ length: 3 }, () =>
    (header ? n.table_header : n.table_cell).create(null, paragraph())))
  return n.table.create(null, [row(true), row(false), row(false)])
}

export function columns(count: number) {
  return n.columns.create(null, Array.from({ length: count }, () => n.column.create(null, paragraph())))
}

function container(node: Node) {
  return node.type === n.doc || node.type === n.column || node.type === n.fold
}

export function insertBlock(view: EditorView, block: Node) {
  const { $from } = view.state.selection
  let depth = $from.depth
  while (depth && !container($from.node(depth))) depth--
  const parent = $from.node(depth)
  const index = $from.index(depth)
  const current = parent.maybeChild(index)
  const replace = current?.type === n.paragraph && !current.content.size
  const pos = $from.posAtIndex(index + (current && !replace ? 1 : 0), depth)
  const trailing = index >= parent.childCount - 1
  const tr = view.state.tr.replaceWith(pos, pos + (replace ? current.nodeSize : 0),
    trailing ? [block, paragraph()] : [block])
  const cursor = block.isLeaf ? pos + block.nodeSize : pos
  tr.setSelection(TextSelection.near(tr.doc.resolve(cursor), 1))
  view.dispatch(tr.scrollIntoView())
  view.focus()
  if (block.type === n.checklist) {
    // The task input is rendered by React after the editor transaction.
    const host = view.nodeDOM(pos)
    requestAnimationFrame(() => {
      if (host instanceof HTMLElement && host.isConnected)
        host.querySelector<HTMLInputElement>('.atlas-task-add input')?.focus()
    })
  }
}

export function unwrap(view: EditorView, name: 'columns' | 'fold') {
  const { $from } = view.state.selection
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d)
    if (node.type.name !== name) continue
    let content = node.content
    if (name === 'columns') {
      content = Fragment.empty
      node.forEach(column => { content = content.append(column.content) })
    }
    view.dispatch(view.state.tr.replaceWith($from.before(d), $from.after(d), content))
    view.focus()
    return
  }
}

export function moveBlock(state: EditorState, from: number, to: number): Transaction | undefined {
  const block = state.doc.nodeAt(from)
  if (!block || (to >= from && to <= from + block.nodeSize)) return
  const origin = state.doc.resolve(from)
  const target = state.doc.resolve(to)
  if (!container(origin.parent) || !container(target.parent)) return
  const tr = state.tr
  if (origin.parent.childCount === 1) tr.replaceWith(from, from + block.nodeSize, paragraph())
  else tr.delete(from, from + block.nodeSize)
  const pos = tr.mapping.map(to)
  const empty = target.parent.childCount === 1 && target.parent.firstChild!.eq(paragraph())
  if (empty) {
    const start = tr.mapping.map(target.start())
    tr.replaceWith(start, start + target.parent.content.size, block)
  } else tr.insert(pos, block)
  return tr
}

const dragType = 'application/x-atlas-block'

// Widget positions follow transactions. Only whole blocks directly inside the
// page, a column or a disclosure are draggable, never individual table cells.
export function blockHandles() {
  let source: number | undefined
  let indicator: HTMLElement | undefined
  function reset() {
    source = undefined
    indicator?.remove()
  }
  function destination(view: EditorView, event: DragEvent) {
    if (source === undefined || !event.dataTransfer?.types.includes(dragType)) return
    const parent = (event.target as Element).closest<HTMLElement>('.doc-column, .doc-fold-body, .ProseMirror')
    if (!parent || !view.dom.contains(parent)) return
    const blocks = Array.from(parent.children).filter(el => !el.classList.contains('ProseMirror-widget'))
    const next = blocks.find(el => {
      const rect = el.getBoundingClientRect()
      return event.clientY < rect.top + rect.height / 2
    })
    const last = blocks.at(-1)
    if (!last) return
    const index = next ? Array.from(parent.children).indexOf(next) : parent.children.length
    const to = view.posAtDOM(parent, index)
    const rect = (next ?? last).getBoundingClientRect()
    indicator ??= document.createElement('div')
    indicator.className = 'doc-drop-line'
    indicator.style.cssText = `top:${next ? rect.top : rect.bottom}px;left:${rect.left}px;width:${rect.width}px`
    document.body.append(indicator)
    return to
  }
  return new Plugin({
    props: {
      decorations(state) {
        const widgets: Decoration[] = []
        state.doc.descendants((node, pos, parent) => {
          if (parent && container(parent)) {
            widgets.push(Decoration.widget(pos, (_view, getPos) => {
              const handle = document.createElement('button')
              handle.type = 'button'
              handle.className = 'icon-button doc-grip'
              handle.title = 'Перетащи блок'
              handle.setAttribute('aria-label', handle.title)
              handle.draggable = true
              handle.ondragstart = event => {
                source = getPos()
                event.dataTransfer!.effectAllowed = 'move'
                event.dataTransfer!.setData(dragType, String(source))
                event.stopPropagation()
              }
              handle.ondragend = reset
              return handle
            }, { side: -1, key: 'atlas-grip', stopEvent: () => true }))
          }
          return !node.isTextblock && node.type !== n.table
        })
        return DecorationSet.create(state.doc, widgets)
      },
      handleDOMEvents: {
        dragover(view, event) {
          if (destination(view, event) === undefined) return false
          event.preventDefault()
          return true
        },
        drop(view, event) {
          const from = source
          const to = destination(view, event)
          reset()
          if (from === undefined || to === undefined) return false
          event.preventDefault()
          const tr = moveBlock(view.state, from, to)
          if (tr) view.dispatch(tr)
          return true
        }
      }
    },
    view: () => ({ destroy: reset })
  })
}
