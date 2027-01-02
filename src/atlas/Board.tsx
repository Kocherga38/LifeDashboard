import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { DragEvent, PointerEvent, ReactNode } from 'react'
import {
  ArrowUpRight, Check, FileText, GripHorizontal, ImagePlus, Link2, Maximize, Minus, Move,
  MoveRight, Plus, RectangleHorizontal, Square, SquarePen, Trash2, X
} from 'lucide-react'
import { defaults, fromText } from '../../shared/atlas-document'
import type { AtlasDocument } from '../../shared/atlas-document'
import type { AtlasItem } from '../../shared/atlas'
import { emptyBoard, removeCard, setCardDocument } from '../../shared/atlas-board'
import type { AtlasBoard, BoardCard, BoardEdge, Box, Point } from '../../shared/atlas-board'
import type { AtlasTree, BoardMatch, DocumentMatch } from './tree'
import { fileUrl, upload } from './assets'
import DocumentEditor from './Document'
import { arrow, fit, toWorld, zoomAt } from './geometry'
import { useCamera } from './useCamera'
import './board.css'

type Props = {
  item: AtlasItem
  tree: AtlasTree
  title: ReactNode
  status: ReactNode
  busy: boolean
  target?: BoardMatch
  onBoard: (item: AtlasItem, value: AtlasBoard) => void
  onEdit: (item: AtlasItem, content: string, value: AtlasDocument) => void
  onOpen: (item: AtlasItem) => void
  onHold: (value: boolean) => void
}

type Drag = Point & { pointer: number } & (
  | { kind: 'pan'; offset: Point }
  | { kind: 'move' | 'resize'; card: BoardCard }
)

const treeDrag = 'application/x-trellis-atlas'
const isEditor = (card: BoardCard) => card.kind === 'text' || card.kind === 'link'

function makeId() {
  // randomUUID is restricted to secure contexts, but Trellis also runs on a LAN.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  return Array.from(bytes, (b, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + b.toString(16).padStart(2, '0')).join('')
}

// Pan and zoom change the surrounding transform, not the editor state.
// Keep the ProseMirror trees out of pointer-move and wheel renders.
const CardEditor = memo(function CardEditor({ card, item, tree, busy, onEdit, onOpen, onHold, onCard, tools, match }:
  Pick<Props, 'item' | 'tree' | 'busy' | 'onEdit' | 'onOpen' | 'onHold'> & {
    card: BoardCard
    onCard: (id: string, value: AtlasDocument) => void
    tools: HTMLElement | null
    match?: DocumentMatch
  }) {
  const page = card.kind === 'link' ? tree.byId.get(card.documentId) :
    card.kind === 'text' ? { ...item, id: card.id, kind: 'document' as const, document: card.document } : undefined
  if (!page) return <p className="muted">Оригинал больше недоступен. Можно убрать эту карточку.</p>
  return <DocumentEditor item={page} tree={tree} busy={busy} onHold={onHold} onOpen={onOpen}
    match={match} canvas={{ tools, focus: !!tools && card.kind === 'text' }}
    onEdit={card.kind === 'link' ? onEdit : (_, _text, value) => onCard(card.id, value)} />
})

function Connections({ cards, edges, selected, select }: {
  cards: BoardCard[]; edges: BoardEdge[]; selected?: string; select: (id: string) => void
}) {
  const byId = new Map(cards.map(card => [card.id, card]))
  const lines = edges.map(edge => ({ id: edge.id, text: edge.label, ...arrow(byId.get(edge.from)!, byId.get(edge.to)!) }))
  return <>
    <svg className="canvas-lines" width="1" height="1" aria-hidden="true">
      <defs>
        <marker id="atlas-arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 L2 5 Z" fill="var(--accent)" />
        </marker>
      </defs>
      {lines.map(({ id, path }) => <g key={id} onClick={() => select(id)} data-selected={id === selected}>
        <path className="canvas-edge-hit" d={path} />
        <path className="canvas-edge" d={path} markerEnd="url(#atlas-arrow)" />
      </g>)}
    </svg>
    {lines.map(({ id, label, text }) =>
      <button key={id} className="mini canvas-caption" style={{ left: label.x, top: label.y }}
        title={text || 'Подписать стрелку'} aria-label={text ? 'Стрелка · ' + text : 'Подписать стрелку'}
        data-selected={id === selected} onClick={() => select(id)}>{text || <Plus />}</button>
    )}
  </>
}

export default function Board({ item, tree, title, status, busy, target, onBoard, onEdit, onOpen, onHold }: Props) {
  const board = item.board ?? emptyBoard
  const latest = useRef(board)
  const { camera, setCamera, stage, local } = useCamera()
  const file = useRef<HTMLInputElement>(null)
  const [tools, setTools] = useState<HTMLDivElement | null>(null)
  const [selected, setSelected] = useState<string>()
  const [linking, setLinking] = useState<{ from?: string }>()
  const [drag, setDrag] = useState<Drag>()
  const [preview, setPreview] = useState<Box>()
  const [uploading, setUploading] = useState(false)
  const [warning, setWarning] = useState('')
  const [retry, setRetry] = useState<{ file: File; point?: Point }>()
  const locked = uploading || busy
  const edge = board.edges.find(e => e.id === selected)
  const cards = drag && drag.kind !== 'pan' && preview
    ? board.cards.map(card => card.id === drag.card.id ? { ...card, ...preview } : card)
    : board.cards
  const active = cards.find(card => card.id === selected)
  const editable = active && (active.kind === 'text' || (active.kind === 'link' && tree.byId.has(active.documentId)))

  useLayoutEffect(() => { latest.current = board }, [board])

  function show(boxes: BoardCard[]) {
    const el = stage.current!
    const byId = new Map(boxes.map(box => [box.id, box]))
    const bounds: Box[] = [...boxes]
    for (const edge of latest.current.edges) {
      const from = byId.get(edge.from), to = byId.get(edge.to)
      if (!from || !to) continue
      const { label } = arrow(from, to)
      bounds.push({ x: label.x - 98, y: label.y - 28, width: 196, height: 56 })
    }
    setCamera(fit(bounds, el.clientWidth, el.clientHeight))
  }

  useLayoutEffect(() => { show(board.cards) }, [])
  useLayoutEffect(() => {
    if (!target) return
    const id = 'cardId' in target ? target.cardId : target.edgeId
    const line = board.edges.find(e => e.id === id)
    show(board.cards.filter(card => line ? card.id === line.from || card.id === line.to : card.id === id))
    select(id)
  }, [target])

  const hold = useCallback((value: boolean) => {
    setUploading(value)
    onHold(value)
  }, [onHold])

  const change = useCallback((next: AtlasBoard) => {
    latest.current = next
    onBoard(item, next)
  }, [item, onBoard])

  const editCard = useCallback((id: string, value: AtlasDocument) => {
    change(setCardDocument(latest.current, id, value))
  }, [change])

  function select(id?: string) {
    setLinking(undefined)
    setSelected(id)
  }

  function add(card: BoardCard, autoPlace: boolean) {
    const current = latest.current
    if (autoPlace && current.cards.length) {
      // A toolbar insertion goes beside the selection. Explicit drop and
      // double-click positions stay exactly where the user placed them.
      const last = active ?? current.cards.at(-1)!
      let x = last.x + last.width + 112
      for (const other of [...current.cards].sort((a, b) => a.x - b.x)) {
        if (other.y < last.y + card.height && other.y + other.height > last.y &&
            other.x < x + card.width && other.x + other.width > x) x = other.x + other.width + 112
      }
      card = { ...card, x, y: last.y }
      show([last, card])
    }
    change({ ...current, cards: [...current.cards, card] })
    select(card.id)
    setWarning('')
  }

  function box(width: number, height: number, point = toWorld(camera, local())) {
    return { id: makeId(), x: point.x - width / 2, y: point.y - height / 2, width, height }
  }

  function textCard(point?: Point) {
    add({ ...box(420, 290, point), kind: 'text',
      document: { version: 1, body: fromText('').toJSON(), appearance: defaults } }, !point)
  }

  async function imageCard(data: File, point?: Point) {
    if (locked) return
    hold(true)
    setWarning('')
    setRetry(undefined)
    try {
      const asset = await upload(data, true)
      add({ ...box(340, 250, point), kind: 'image', fileId: asset.id, name: asset.name }, !point)
    } catch (error) {
      setWarning((error as Error).message)
      setRetry({ file: data, point })
    } finally { hold(false) }
  }

  function drop(event: DragEvent) {
    const data = event.dataTransfer
    if (!data.types.includes(treeDrag) && !data.files.length) return
    event.preventDefault()
    event.stopPropagation()
    if (locked) return
    const point = toWorld(camera, local(event))
    const page = tree.byId.get(data.getData(treeDrag))
    if (page?.kind === 'document') {
      add({ ...box(450, 340, point), kind: 'link', documentId: page.id }, false)
    } else if (data.files[0]) void imageCard(data.files[0], point)
    else setWarning('Перетащи на доску документ из дерева Atlas.')
  }

  function connect(id: string) {
    const from = linking?.from
    if (!from) {
      setLinking({ from: id })
      return
    }
    if (from === id) return
    const line = { id: makeId(), from, to: id, label: '' }
    const current = latest.current
    change({ ...current, edges: [...current.edges, line] })
    select(line.id)
  }

  function remove(card: BoardCard) {
    if (locked) return
    const message = card.kind === 'link' ? 'Убрать документ с доски? Оригинал останется в Atlas.' :
      card.kind === 'text' ? 'Удалить карточку с содержимым и её стрелками?' : 'Убрать объект и его стрелки с доски?'
    if (confirm(message)) {
      change(removeCard(latest.current, card.id))
      select()
    }
  }

  function begin(event: PointerEvent, card?: BoardCard, resize = false) {
    if (locked || linking || event.button !== 0 || drag) return
    event.preventDefault()
    event.stopPropagation()
    const focused = document.activeElement
    if (focused instanceof HTMLElement && stage.current!.contains(focused)) focused.blur()
    stage.current!.setPointerCapture(event.pointerId)
    const start = { x: event.clientX, y: event.clientY, pointer: event.pointerId }
    select(card?.id)
    setDrag(card ? { ...start, kind: resize ? 'resize' : 'move', card } : { ...start, kind: 'pan', offset: camera })
  }

  function move(event: PointerEvent) {
    if (!drag || drag.pointer !== event.pointerId) return
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y
    if (drag.kind === 'pan') {
      setCamera({ ...camera, x: drag.offset.x + dx, y: drag.offset.y + dy })
      return
    }
    const { card } = drag
    const x = dx / camera.zoom, y = dy / camera.zoom
    if (drag.kind === 'move') {
      setPreview({ x: card.x + x, y: card.y + y, width: card.width, height: card.height })
    } else {
      const width = Math.max(isEditor(card) ? 265 : 54, card.width + x)
      const height = Math.max(isEditor(card) ? 155 : 54, card.height + y)
      const square = card.kind === 'rect' && event.shiftKey
      setPreview({ x: card.x, y: card.y, width, height: square ? width : height })
    }
  }

  function release(event: PointerEvent, cancel = false) {
    if (!drag || drag.pointer !== event.pointerId) return
    if (drag.kind !== 'pan' && preview && !cancel && !locked) {
      const current = latest.current
      change({ ...current, cards: current.cards.map(card => card.id === drag.card.id ? { ...card, ...preview } : card) })
    }
    setDrag(undefined)
    setPreview(undefined)
  }

  function renderCard(card: BoardCard) {
    const link = card.kind === 'link'
    const page = link ? tree.byId.get(card.documentId) : undefined
    const current = selected === card.id
    const label = link ? page?.title ?? 'Документ удалён' : card.kind === 'image' ? card.name :
      card.kind === 'text' ? 'Карточка' : 'Прямоугольник'
    const removeLabel = link ? 'Убрать с доски' : 'Удалить объект'
    return <div key={card.id} className="canvas-card" data-kind={card.kind} data-selected={current}
      data-source={linking?.from === card.id} data-card={card.id}
      style={{ left: card.x, top: card.y, width: card.width, height: card.height }}
      onPointerDownCapture={e => {
        if (!linking && !locked && e.currentTarget.contains(e.target as Node)) setSelected(card.id)
      }}
      onFocusCapture={e => {
        if (!linking && !locked && e.currentTarget.contains(e.target as Node)) setSelected(card.id)
      }}>
      {isEditor(card) && <div className="canvas-handle" onPointerDown={e => begin(e, card)} title="Перетащи карточку">
        <GripHorizontal />{link ? <Link2 /> : <FileText />}<span>{label}</span>
      </div>}
      <div className="canvas-card-actions">
        {link && page && <button className="icon-button" title="Открыть оригинал" aria-label="Открыть оригинал"
          onClick={() => onOpen(page)}><ArrowUpRight /></button>}
        <button className="icon-button" title={removeLabel} aria-label={removeLabel} onClick={() => remove(card)}><X /></button>
      </div>
      {isEditor(card) ? <CardEditor card={card} item={item} tree={tree} busy={locked} onHold={hold} onOpen={onOpen}
        match={target && 'cardId' in target && target.cardId === card.id ? target.match : undefined}
        tools={current ? tools : null} onEdit={onEdit} onCard={editCard} />
        : <div className="canvas-object" onPointerDown={e => begin(e, card)}>
          {card.kind === 'image' && <img alt={card.name} draggable={false} src={fileUrl(card.fileId)} />}
        </div>}
      <button className="icon-button canvas-resize" title="Изменить размер" aria-label="Изменить размер"
        onPointerDown={e => begin(e, card, true)} />
      {linking && <button className="mini canvas-connect" aria-label={'Соединить · ' + label} onClick={() => connect(card.id)} />}
    </div>
  }

  function zoom(factor: number) {
    setCamera(zoomAt(camera, local(), camera.zoom * factor))
  }

  const grid = 24 * camera.zoom * (camera.zoom < .12 ? 8 : camera.zoom < .45 ? 4 : 1)
  return <div className="atlas-canvas">
    <div className="canvas-top">
      {title}
      <div className="canvas-buttons" inert={locked}>
        <button className="mini" onClick={() => textCard()}><SquarePen />Карточка</button>
        <button className="mini" onClick={() => file.current?.click()}><ImagePlus />Изображение</button>
        <button className="mini" onClick={() => add({ ...box(270, 160), kind: 'rect' }, true)}>
          <RectangleHorizontal />Прямоугольник
        </button>
        <button className="mini" title="Квадрат" aria-label="Квадрат" onClick={() => add({ ...box(200, 200), kind: 'rect' }, true)}>
          <Square />
        </button>
        <button className="mini" aria-pressed={!!linking} onClick={() => {
          setSelected(undefined)
          setLinking(linking ? undefined : {})
        }}><MoveRight />Стрелка</button>
      </div>
      <span className="doc-state" role="status">{uploading ? 'Загрузка…' : status}</span>
    </div>
    <div className="canvas-context" inert={locked}>
      <div ref={setTools} hidden={!editable} />
      {linking ? <div className="canvas-instructions"><MoveRight />
        {linking.from ? 'Нажми на второй объект' : 'Нажми на первый объект, затем на второй'}
        <button className="mini" onClick={() => select()}>Отмена</button>
      </div> : edge ? <div className="canvas-instructions">
        <MoveRight />
        <input key={edge.id} autoFocus aria-label="Подпись стрелки" placeholder="Подпись стрелки"
          value={edge.label} onChange={e => change({ ...board, edges: board.edges.map(line =>
            line === edge ? { ...line, label: e.target.value } : line) })}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') select() }} />
        <button className="mini" onClick={() => select()}><Check />Готово</button>
        <button className="icon-button" title="Удалить стрелку" aria-label="Удалить стрелку" onClick={() => {
          change({ ...board, edges: board.edges.filter(line => line !== edge) })
          select()
        }}><Trash2 /></button>
      </div> : !editable && <div className="canvas-instructions"><Move />
        {active ? 'Потяни за объект, чтобы переместить его, или за нижний правый угол, чтобы изменить размер.'
          : 'Двойной щелчок создаёт карточку. Перетащи документ из дерева, чтобы связать его с доской.'}
      </div>}
    </div>
    {warning && <div role="alert" className="doc-warning">
      <span>{warning}</span>
      {retry && <button className="secondary" onClick={() => imageCard(retry.file, retry.point)}>Повторить</button>}
      <button className="icon-button" aria-label="Закрыть" onClick={() => setWarning('')}><X /></button>
    </div>}
    <div className="atlas-board" ref={stage} role="region" aria-label="Полотно доски"
      data-drag={drag?.kind} data-linking={!!linking} inert={locked}
      style={{ backgroundSize: grid + 'px ' + grid + 'px',
        backgroundPosition: camera.x + 'px ' + camera.y + 'px' }}
      onDragOverCapture={e => {
        if (e.dataTransfer.types.includes(treeDrag) || e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          e.stopPropagation()
        }
      }} onDropCapture={drop}
      onPointerDown={e => {
        if (e.target !== e.currentTarget) return
        if (linking) select()
        else begin(e)
      }}
      onPointerMove={move} onPointerUp={e => release(e)} onPointerCancel={e => release(e, true)}
      onDoubleClick={e => { if (e.target === e.currentTarget && !locked && !linking) textCard(toWorld(camera, local(e))) }}>
      <div className="canvas-world" style={{ transform: `translate(${camera.x}px,${camera.y}px) scale(${camera.zoom})` }}>
        {cards.map(renderCard)}
        <Connections cards={cards} edges={board.edges} selected={selected} select={select} />
      </div>
      {!cards.length && <div className="canvas-empty">
        <SquarePen /><strong>Начни с двойного щелчка</strong>
        <span>Или перетащи сюда документ из Atlas</span>
      </div>}
      <div className="canvas-zoom">
        <button className="icon-button" aria-label="Уменьшить" onClick={() => zoom(1 / 1.2)}><Minus /></button>
        <button className="mini" title="Вернуть 100%" onClick={() => zoom(1 / camera.zoom)}>{Math.round(camera.zoom * 100)}%</button>
        <button className="icon-button" aria-label="Увеличить" onClick={() => zoom(1.2)}><Plus /></button>
        <button className="icon-button" aria-label="Показать всё" title="Показать всё" onClick={() => show(board.cards)}><Maximize /></button>
      </div>
    </div>
    <input type="file" ref={file} hidden accept="image/png,image/jpeg,image/gif,image/webp,image/avif" onChange={e => {
      const data = e.target.files?.[0]
      if (data) void imageCard(data)
      e.target.value = ''
    }} />
  </div>
}
