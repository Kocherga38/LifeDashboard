import { EditorState, NodeSelection, TextSelection } from 'prosemirror-state'
import { checklistText, flattenTasks, taskText } from '../../shared/atlas-tasks'
import { EditorView, type NodeViewConstructor } from 'prosemirror-view'
import { baseKeymap, chainCommands, toggleMark } from 'prosemirror-commands'
import { keymap } from 'prosemirror-keymap'
import { undo, redo, history } from 'prosemirror-history'
import { sinkListItem, liftListItem, splitListItem } from 'prosemirror-schema-list'
import { goToNextCell, tableEditing } from 'prosemirror-tables'
import { gapCursor } from 'prosemirror-gapcursor'
import { dropCursor } from 'prosemirror-dropcursor'
import type { Node } from 'prosemirror-model'
import { schema } from '../../shared/atlas-document'
import { blockHandles } from './blocks'
import { assetView, foldView } from './assets'
import type { Asset } from './assets'

export function editorState(doc: Node) {
  const item = schema.nodes.list_item
  return EditorState.create({ doc, plugins: [
    history(),
    keymap({
      'Mod-z': undo, 'Mod-Shift-z': redo, 'Mod-y': redo,
      'Mod-b': toggleMark(schema.marks.strong), 'Mod-i': toggleMark(schema.marks.em),
      'Mod-u': toggleMark(schema.marks.underline),
      Enter: splitListItem(item),
      Tab: chainCommands(goToNextCell(1), sinkListItem(item)),
      'Shift-Tab': chainCommands(goToNextCell(-1), liftListItem(item)),
      'Shift-Enter': (state, dispatch) => {
        if (!state.selection.$from.parent.inlineContent) return false
        dispatch?.(state.tr.replaceSelectionWith(schema.nodes.hard_break.create()).scrollIntoView())
        return true
      }
    }),
    keymap(baseKeymap), gapCursor(), blockHandles(), dropCursor({ color: '#b8d98d' }), tableEditing()
  ] })
}

export function previewView(host: HTMLElement, doc: Node, preview: (asset: Asset) => void, checklist: NodeViewConstructor) {
  return new EditorView(host, {
    state: EditorState.create({ doc }), editable: () => false,
    nodeViews: { asset: assetView(preview), fold: foldView, checklist },
    handleDOMEvents: { click: (_, event) => {
      if (!(event.target as Element).closest('a[href^="atlas:"]')) return false
      event.preventDefault()
      return true
    } }
  })
}

// plainText uses one newline per textblock and the filename for an attachment.
// Translate its search offset into a ProseMirror selection, including nested nodes.
export function showMatch(view: EditorView, [start, end]: [number, number]) {
  const { doc } = view.state
  let offset = 0, first = true
  let taskId: string | undefined
  let from: number | undefined, to: number | undefined, asset: number | undefined
  doc.descendants((node, pos) => {
    const file = node.type === schema.nodes.asset
    const tasks = node.type === schema.nodes.checklist ? checklistText(node.attrs.items) : ''
    if (node.isTextblock || file || tasks) {
      if (!first) offset++
      first = false
    }
    if (tasks && offset <= start && start < offset + tasks.length) {
      let at = offset
      for (const { task } of flattenTasks(node.attrs.items)) {
        at += taskText(task).length + 1
        if (start < at) {
          taskId = task.id
          break
        }
      }
    }
    const length = tasks.length || (node.isText ? node.nodeSize : file ? node.attrs.name.length :
      node.type === schema.nodes.hard_break ? 1 : 0)
    if (file && offset <= start && start < offset + length) asset = pos
    if (node.isText) {
      if (offset <= start && start < offset + length) from = pos + start - offset
      if (offset < end && end <= offset + length) to = pos + end - offset
    }
    offset += length
  })
  if (taskId) return { taskId }
  const selection = asset !== undefined ? NodeSelection.create(doc, asset) :
    from !== undefined && to !== undefined ? TextSelection.create(doc, from, to) : null
  if (!selection) return
  const dom = view.domAtPos(selection.from).node
  for (let el = dom.parentElement; el && el !== view.dom; el = el.parentElement) {
    if (el instanceof HTMLDetailsElement) el.open = true
  }
  view.dispatch(view.state.tr.setSelection(selection).scrollIntoView())
  view.focus()
}
