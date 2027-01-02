import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { NodeViewConstructor } from 'prosemirror-view'
import { schema } from '../../shared/atlas-document'
import { flattenTasks, moveTask } from '../../shared/atlas-tasks'
import type { Checklist, TaskDrop } from '../../shared/atlas-tasks'
import { ChecklistBlock } from './Checklist'
import { useToday } from './TaskParts'

type Mount = {
  list: Checklist
  update: (patch: Partial<Checklist>) => void
  remove: () => void
  drag: (id: string) => void
  drop: (to: TaskDrop) => void
}

// A checklist is one immutable editor block. Keep its DOM stable while the
// properties change, so editing a task does not reset focus or the caret.
export function useChecklistViews(editable = false, target?: { taskId: string }) {
  const [mounts, setMounts] = useState(new Map<HTMLElement, Mount>())
  const day = useToday()
  const nodeView = useMemo(() => {
    let source: { id: string; pos: number } | undefined
    const create: NodeViewConstructor = (node, view, getPos) => {
      const dom = document.createElement('div')
      dom.className = 'doc-checklist'
      dom.contentEditable = 'false'
      const actions = {
        update(patch: Partial<Checklist>) {
          const pos = getPos()
          if (!view.editable || pos === undefined) return
          const block = view.state.doc.nodeAt(pos)!
          view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...block.attrs, ...patch }))
        },
        remove() {
          const pos = getPos()
          if (view.editable && pos !== undefined) view.dispatch(view.state.tr.delete(pos, pos + 1))
        },
        drag(id: string) {
          const pos = getPos()
          if (pos !== undefined) source = { pos, id }
        },
        drop(to: TaskDrop) {
          const pos = getPos()
          if (!view.editable || pos === undefined || !source) return
          const from = source
          source = undefined
          const origin = view.state.doc.nodeAt(from.pos)
          const block = view.state.doc.nodeAt(pos)!
          if (origin?.type !== schema.nodes.checklist) return
          const moved = moveTask(origin.attrs.items, block.attrs.items, from.id, to)
          if (!moved) return
          const tr = view.state.tr
          if (from.pos !== pos) tr.setNodeMarkup(from.pos, undefined, { ...origin.attrs, items: moved.source })
          view.dispatch(tr.setNodeMarkup(pos, undefined, { ...block.attrs, items: moved.target }))
        }
      }
      function mount(list: Checklist) {
        setMounts(prev => new Map(prev).set(dom, { ...actions, list }))
      }
      mount(node.attrs as Checklist)
      return {
        dom,
        update(next) {
          if (next.type !== node.type) return false
          mount(next.attrs as Checklist)
          return true
        },
        stopEvent: e => !(e instanceof DragEvent && e.dataTransfer?.types.includes('application/x-atlas-block')),
        ignoreMutation: () => true,
        destroy() {
          setMounts(prev => {
            const next = new Map(prev)
            next.delete(dom)
            return next
          })
        }
      }
    }
    return create
  }, [])

  const portals = Array.from(mounts, ([dom, props]) => {
    const match = target && flattenTasks(props.list.items).some(({ task }) => task.id === target.taskId)
    return createPortal(<ChecklistBlock {...props} editable={editable} day={day} target={match ? target : undefined} />, dom)
  })
  return { nodeView, portals }
}
