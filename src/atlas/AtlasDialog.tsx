import { useEffect, useRef, useState } from 'react'
import { atlasKinds } from '../../shared/atlas'
import type { AtlasAction, AtlasItem, AtlasKind } from '../../shared/atlas'
import type { AtlasTree } from './tree'
import { Icon } from './Icons'

export type Editor =
  | { type: 'create'; kind: AtlasKind; parentId: string | null }
  | { type: 'rename' | 'delete'; item: AtlasItem }

const labels = { folder: 'Папка', document: 'Документ', board: 'Доска' }
const objects = { folder: 'папку', document: 'документ', board: 'доску' }

type Props = {
  editor: Editor
  tree: AtlasTree
  onSubmit: (action: AtlasAction) => void
  onClose: () => void
  busy: boolean
  error?: string
}

export default function AtlasDialog({ editor, tree, onSubmit, onClose, busy, error }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [kind, setKind] = useState(editor.type === 'create' ? editor.kind : editor.item.kind)
  const [parent, setParent] = useState(editor.type === 'create' ? editor.parentId : null)
  const [title, setTitle] = useState(editor.type === 'create' ? '' : editor.item.title)
  const deleting = editor.type === 'delete'
  const button = deleting ? 'Удалить' : editor.type === 'create' ? 'Создать' : 'Переименовать'

  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    input.current?.select()
    return () => element.close()
  }, [])

  function submit() {
    if (busy) return
    if (deleting) onSubmit({ type: 'delete', id: editor.item.id })
    else if (editor.type === 'rename') onSubmit({ type: 'rename', id: editor.item.id, title })
    else onSubmit({ type: 'create', kind, title, parentId: parent })
  }

  return <dialog className="atlas-dialog" ref={dialog} aria-labelledby="atlas-dialog-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
    <form onSubmit={event => { event.preventDefault(); submit() }}>
      <h2 id="atlas-dialog-title">{button} {objects[kind]}{deleting && '?'}</h2>
      {deleting ? <p>
        Удалить «{title}»{kind === 'folder' && ' и всё содержимое папки'}? Отменить удаление нельзя.
      </p> : <>
        {editor.type === 'create' && <div className="type-switch">
          {atlasKinds.map(key => <button type="button" key={key} className={kind === key ? 'active' : ''}
            aria-pressed={kind === key} onClick={() => { setKind(key); input.current?.focus() }}>
            <Icon name={key} />{labels[key]}
          </button>)}
        </div>}
        <label>Название
          <input required ref={input} value={title} onChange={event => setTitle(event.target.value)} maxLength={200} />
        </label>
        {editor.type === 'create' && <label>Расположение
          <select value={parent ?? ''} onChange={event => setParent(event.target.value || null)}>
            <option value="">Atlas</option>
            {tree.ordered.filter(item => item.kind === 'folder').map(item =>
              <option key={item.id} value={item.id}>{[...tree.parents(item), item].map(row => row.title).join(' / ')}</option>)}
          </select>
        </label>}
      </>}
      {error && <p className="negative" role="alert">{error}</p>}
      <div className="form-actions">
        <button type="button" className="secondary" onClick={onClose} disabled={busy}>Отмена</button>
        <button type="submit" className={deleting ? 'secondary atlas-danger' : ''} disabled={busy || !title.trim()}>{button}</button>
      </div>
    </form>
  </dialog>
}
