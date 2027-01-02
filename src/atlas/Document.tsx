import { useScroll } from './session'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ReactNode } from 'react'
import type { Node } from 'prosemirror-model'
import { EditorView } from 'prosemirror-view'
import { BookOpen, Code2, History, PencilLine, SlidersHorizontal, X } from 'lucide-react'
import type { AtlasItem } from '../../shared/atlas'
import { defaults, fromText, plainText, schema } from '../../shared/atlas-document'
import type { Appearance, AtlasDocument } from '../../shared/atlas-document'
import type { AtlasTree, DocumentMatch } from './tree'
import { assetView, fileUrl, foldView, upload } from './assets'
import type { Asset } from './assets'
import { DocTools, Popover } from './DocTools'
import { editorState, showMatch } from './EditorView'
import { useChecklistViews } from './checklistViews'
import { insertBlock } from './blocks'
import { markdownSource } from './markdown'
import { Versions } from './Versions'
import 'prosemirror-view/style/prosemirror.css'
import 'prosemirror-tables/style/tables.css'
import 'prosemirror-gapcursor/style/gapcursor.css'
import './document.css'

type Mode = 'Editor' | 'Markdown' | 'Reading'
type Purpose = 'cover' | 'image' | 'file'
type Props = {
  item: AtlasItem
  tree: AtlasTree
  busy: boolean
  match?: DocumentMatch
  onOpen: (item: AtlasItem) => void
  onEdit: (item: AtlasItem, content: string, value: AtlasDocument) => void
  onHold: (value: boolean) => void
} & (
  | { canvas: { tools: HTMLElement | null; focus: boolean } }
  | { canvas?: undefined; status: ReactNode; title: (reading: boolean) => ReactNode; flush: () => Promise<boolean> }
)

const modes = { Editor: PencilLine, Markdown: Code2, Reading: BookOpen }

function Preview({ asset, close }: { asset: Asset; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current!.showModal() }, [])
  return <dialog ref={ref} className="doc-fullscreen" onCancel={close}>
    <div>
      <span>{asset.name}</span>
      <a href={fileUrl(asset.id) + '?download=1'} download={asset.name}>Скачать</a>
      <button className="icon-button" aria-label="Закрыть просмотр" onClick={close}><X /></button>
    </div>
    {asset.kind === 'pdf'
      ? <iframe title={asset.name} src={fileUrl(asset.id)} />
      : <img alt={asset.name} src={fileUrl(asset.id)} onClick={close} />}
  </dialog>
}

function AppearancePanel({ value: a, update, cover }: {
  value: Appearance; update: (patch: Partial<Appearance>) => void; cover: () => void
}) {
  return <div className="doc-settings">
    <strong>Оформление страницы</strong>
    <div className="doc-setting-line">
      <label>Эмодзи<input maxLength={32} placeholder="＋" value={a.emoji}
        onChange={event => update({ emoji: event.target.value })} /></label>
      <label>Шрифт<select value={a.font} onChange={event => update({ font: event.target.value as Appearance['font'] })}>
        <option value="system">Системный</option>
        <option value="serif">С засечками</option>
        <option value="mono">Моноширинный</option>
      </select></label>
    </div>
    <label>Ширина · {a.width}%
      <input type="range" min="10" max="100" aria-label="Ширина документа" value={a.width}
        onChange={event => update({ width: event.target.valueAsNumber })} />
    </label>
    <div className="doc-setting-line">
      <button className="secondary" onClick={() => update({ width: defaults.width })}>Обычная</button>
      <button className="secondary" onClick={() => update({ width: 100 })}>Полная</button>
    </div>
    <button className="secondary" onClick={cover}>{a.cover ? 'Заменить обложку' : 'Добавить обложку'}</button>
    {a.cover && <>
      <label>Положение обложки
        <input type="range" min="0" max="100" value={a.position} onChange={event => update({ position: event.target.valueAsNumber })} />
      </label>
      <button className="mini" onClick={() => update({ cover: null, position: 50 })}>Убрать обложку</button>
    </>}
  </div>
}

export default function DocumentEditor(props: Props) {
  const { item, busy, tree, onHold, match, canvas } = props
  const scroll = useScroll(canvas ? undefined : item.id, !!match)
  const host = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const purpose = useRef<Purpose>('file')
  const [view, setView] = useState<EditorView>()
  const [, refreshTools] = useState(0)
  const [mode, setMode] = useState<Mode>('Editor')
  const [source, setSource] = useState('')
  const conversion = useRef<ReturnType<typeof markdownSource> | null>(null)
  const [warning, setWarning] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [retry, setRetry] = useState<{ file: File; kind: Purpose }>()
  const [asset, setAsset] = useState<Asset>()
  const [historyOpen, setHistoryOpen] = useState(false)
  const appearance = item.document?.appearance ?? defaults
  const locked = busy || uploading
  const [taskTarget, setTaskTarget] = useState<{ taskId: string }>()
  const checklists = useChecklistViews(mode === 'Editor', taskTarget)
  const sentBody = useRef<AtlasDocument['body']>(null)
  const latest = useRef({ props, attach, save })
  latest.current = { props, attach, save }

  function save(node: Node, patch?: Partial<Appearance>) {
    const { item, onEdit } = latest.current.props
    const body = node.toJSON()
    // Skip rebuilding the editor for our own keystrokes, but load external changes and restores.
    if (view?.state.doc === node) sentBody.current = body
    onEdit(item, plainText(node), { version: 1, body,
      appearance: { ...(item.document?.appearance ?? defaults), ...patch } })
  }

  useLayoutEffect(() => {
    const doc = item.document ? schema.nodeFromJSON(item.document.body) : fromText(item.content)
    const editor = new EditorView(host.current!, {
      state: editorState(doc),
      attributes: { role: 'textbox', 'aria-label': 'Текст документа', 'aria-multiline': 'true' },
      nodeViews: { asset: assetView(setAsset), fold: foldView, checklist: checklists.nodeView },
      dispatchTransaction(tr) {
        const next = editor.state.apply(tr)
        editor.updateState(next)
        if (tr.docChanged) latest.current.save(next.doc)
        if (tr.docChanged || tr.selectionSet || tr.storedMarksSet) refreshTools(n => n + 1)
      },
      handlePaste(view, event) {
        const file = event.clipboardData?.files[0]
        if (!view.editable || !file) return false
        void latest.current.attach(file, file.type.startsWith('image/') ? 'image' : 'file')
        return true
      },
      handleDOMEvents: { click: (_, e) => {
        const link = (e.target as Element).closest('a')?.getAttribute('href')
        if (!link?.startsWith('atlas:')) return false
        e.preventDefault()
        const { tree, onOpen } = latest.current.props
        const page = tree.byId.get(link.slice(6))
        if (page && page.kind !== 'folder') onOpen(page)
        else setWarning('Связанная страница удалена или недоступна.')
        return true
      } }
    })
    setView(editor)
    if (canvas?.focus) editor.focus()
    return () => {
      editor.destroy()
      if (!canvas) onHold(false)
    }
  }, [])

  useLayoutEffect(() => {
    if (!view) return
    view.setProps({ editable: () => mode === 'Editor' && !locked })
  }, [view, mode, locked])

  useLayoutEffect(() => {
    if (!view || !item.document || sentBody.current === item.document.body) return
    const node = schema.nodeFromJSON(item.document.body)
    if (!node.eq(view.state.doc)) view.updateState(editorState(node))
  }, [item.document, view])

  useEffect(() => {
    if (!match || !view || invalid) {
      setTaskTarget(undefined)
      return
    }
    if (mode === 'Markdown') setMode('Editor')
    const frame = requestAnimationFrame(() => {
      setTaskTarget(Array.isArray(match) ? showMatch(view, match) : match)
    })
    return () => cancelAnimationFrame(frame)
  }, [view, match])

  function switchMode(next: Mode) {
    if (!view || locked || invalid || next === mode) return
    setWarning('')
    if (next === 'Markdown') {
      try {
        conversion.current = markdownSource(view.state.doc)
        setSource(conversion.current.text)
      } catch {
        setWarning('Этот документ нельзя преобразовать в Markdown без потерь. Оригинал сохранён.')
        return
      }
    }
    setMode(next)
  }

  function applyMarkdown(value: string) {
    setSource(value)
    try {
      const doc = conversion.current!.read(value)
      save(doc)
      setWarning('')
      setInvalid(false)
      onHold(false)
    } catch (e) {
      setInvalid(true)
      onHold(true)
      setWarning('Правка не применена. ' + (e instanceof RangeError || e instanceof TypeError ? 'Проверь структуру разметки.' : (e as Error).message))
    }
  }

  function pick(kind: Purpose) {
    if (locked) return
    purpose.current = kind
    const input = fileInput.current!
    input.accept = kind === 'file' ? '' : 'image/png,image/jpeg,image/gif,image/webp,image/avif'
    input.click()
  }

  async function attach(file: File, kind: Purpose) {
    if (!view || locked || mode !== 'Editor') return
    setUploading(true)
    onHold(true)
    setWarning('')
    setRetry(undefined)
    try {
      const asset = await upload(file, kind !== 'file')
      if (kind === 'cover') save(view.state.doc, { cover: asset.id, position: 50 })
      else insertBlock(view, schema.node('asset', asset))
    } catch (e) {
      setWarning((e as Error).message)
      setRetry({ file, kind })
    } finally {
      setUploading(false)
      onHold(false)
    }
  }

  const tools = view && mode === 'Editor' && <div inert={locked}>
    <DocTools view={view} tree={tree} pick={pick} />
  </div>
  return <div className="atlas-document" data-mode={mode}>
    {!canvas && <div className="doc-bar">
      <div className="type-switch">
        {(Object.keys(modes) as Mode[]).map(name => {
          const Icon = modes[name]
          return <button key={name} disabled={invalid || locked} aria-pressed={mode === name}
            className={mode === name ? 'active' : ''} onClick={() => switchMode(name)}><Icon />{name}</button>
        })}
      </div>
      <div className="doc-state" role="status">{invalid ? 'Не применено' : uploading ? 'Загрузка…' : props.status}</div>
      {mode === 'Editor' && view && <>
        <button className="icon-button" title="История версий" aria-label="История версий" disabled={locked}
          onClick={async () => { if (await props.flush()) setHistoryOpen(true) }}><History /></button>
        <Popover icon={SlidersHorizontal} title="Оформление">
          <AppearancePanel value={appearance} cover={() => pick('cover')} update={patch => {
            if (!locked) save(view.state.doc, patch)
          }} />
        </Popover>
      </>}
    </div>}
    {canvas ? canvas.tools && createPortal(tools, canvas.tools) : tools}
    {warning && <div role="alert" className="doc-warning">
      <span>{warning}</span>
      {invalid ? <button className="secondary" onClick={() => {
        if (confirm('Отменить правки с момента открытия Markdown?')) applyMarkdown(conversion.current!.text)
      }}>Вернуть исходный текст</button> : <>
        {retry && <button className="secondary" onClick={() => attach(retry.file, retry.kind)}>Повторить</button>}
        <button className="icon-button" aria-label="Скрыть" onClick={() => { setWarning(''); setRetry(undefined) }}><X /></button>
      </>}
    </div>}
    <div ref={scroll} className="doc-scroll">
      {appearance.cover && <img className="doc-cover" src={fileUrl(appearance.cover)}
        style={{ objectPosition: 'center ' + appearance.position + '%' }} alt="Обложка" />}
      <div className="doc-sheet" style={{ width: canvas ? '100%' : appearance.width + '%' }} data-font={appearance.font}>
        {!canvas && <>
          <div className="atlas-meta"><span>{['Atlas', ...tree.parents(item).map(row => row.title)].join(' / ')}</span></div>
          {appearance.emoji && <div className="doc-emoji">{appearance.emoji}</div>}
          {props.title(mode === 'Reading')}
        </>}
        {checklists.portals}
        <div inert={locked} hidden={mode === 'Markdown'} ref={host} className="doc-host"
          data-empty={view?.state.doc.childCount === 1 && view.state.doc.firstChild?.type === schema.nodes.paragraph && !view.state.doc.firstChild.content.size} />
        {mode === 'Markdown' && <>
          {conversion.current?.protected && <p className="doc-hint">Строки «atlas» сохраняют сложные блоки. Изменяй их в Editor.</p>}
          <textarea aria-label="Исходный Markdown" className="doc-source" spellCheck={false} readOnly={busy}
            value={source} onChange={e => applyMarkdown(e.target.value)} />
        </>}
      </div>
    </div>
    <input hidden ref={fileInput} type="file" onChange={e => {
      const file = e.target.files?.[0]
      if (file) void attach(file, purpose.current)
      e.target.value = ''
    }} />
    {historyOpen && <Versions id={item.id} preview={setAsset} close={() => setHistoryOpen(false)}
      restore={doc => {
        const body = schema.nodeFromJSON(doc.body)
        save(body, doc.appearance)
        setHistoryOpen(false)
      }} />}
    {asset && <Preview asset={asset} close={() => setAsset(undefined)} />}
  </div>
}
