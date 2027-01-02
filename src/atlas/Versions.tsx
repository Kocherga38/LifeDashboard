import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { defaults, fromText, schema } from '../../shared/atlas-document'
import type { AtlasDocument } from '../../shared/atlas-document'
import type { Asset } from './assets'
import { fileUrl } from './assets'
import { useChecklistViews } from './checklistViews'
import { previewView } from './EditorView'

type Version = { id: string; recordedAt: string; revision: string; excerpt: string }
type Snapshot = { content: string; document: AtlasDocument | null }

export function Versions({ id, close, restore, preview }: {
  id: string; close: () => void; restore: (doc: AtlasDocument) => void; preview: (asset: Asset) => void
}) {
  const [versions, setVersions] = useState<Version[]>([])
  const [more, setMore] = useState(false)
  const [selected, setSelected] = useState<string>()
  const [snapshot, setSnapshot] = useState<AtlasDocument>()
  const [error, setError] = useState('')
  const checklists = useChecklistViews()
  const host = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)

  async function load(before?: string) {
    setMore(false)
    try {
      const rows = await api<Version[]>('/api/atlas/' + id + '/versions' + (before ? '?before=' + before : ''))
      setVersions(prev => before ? [...prev, ...rows] : rows)
      setMore(rows.length === 30)
    } catch (e) { setError((e as Error).message) }
  }
  useEffect(() => {
    dialog.current!.showModal()
    void load()
  }, [])
  useEffect(() => {
    if (!selected) return
    const controller = new AbortController()
    setSnapshot(undefined)
    setError('')
    api<{ after_data: Snapshot }>('/api/activity/' + selected, { signal: controller.signal }).then(({ after_data: row }) => {
      setSnapshot(row.document ?? { version: 1, body: fromText(row.content).toJSON(), appearance: defaults })
    }).catch(e => { if (!controller.signal.aborted) setError(e.message) })
    return () => controller.abort()
  }, [selected])

  useEffect(() => {
    if (!snapshot) return
    const view = previewView(host.current!, schema.nodeFromJSON(snapshot.body), preview, checklists.nodeView)
    return () => view.destroy()
  }, [snapshot, preview])

  return <dialog className="atlas-dialog doc-versions" ref={dialog} onCancel={close}>
    <h2>История версий</h2>
    <div className="doc-history-body">
      <div>
        {versions.map((row, i) => <button key={row.id} className="mini" aria-pressed={selected === row.id}
          onClick={() => setSelected(row.id)}>
          <strong>{i === 0 ? 'Текущая' : 'Версия ' + row.revision}</strong>
          <small>{new Date(row.recordedAt).toLocaleString('ru-RU')}</small>
          <span>{row.excerpt || 'Пустой документ'}</span>
        </button>)}
        {more && <button className="secondary" onClick={() => load(versions.at(-1)?.id)}>Ещё</button>}
      </div>
      <div className="doc-preview" data-font={snapshot?.appearance.font}>
        {!snapshot && <p className="muted">{error || (selected ? 'Загрузка…' : 'Выбери версию для просмотра.')}</p>}
        {snapshot?.appearance.cover && <img className="doc-cover" src={fileUrl(snapshot.appearance.cover)}
          style={{ objectPosition: 'center ' + snapshot.appearance.position + '%' }} alt="" />}
        {snapshot && <small>{snapshot.appearance.emoji} {snapshot.appearance.width}%</small>}
        {checklists.portals}
        <div ref={host} style={{ width: (snapshot?.appearance.width ?? 100) + '%' }} />
      </div>
    </div>
    <div className="form-actions">
      <button className="secondary" onClick={close}>Закрыть</button>
      <button disabled={!snapshot || selected === versions[0]?.id} onClick={() => {
        if (snapshot && confirm('Восстановить текст и оформление? Текущая версия останется в истории.')) restore(snapshot)
      }}>Восстановить</button>
    </div>
  </dialog>
}
