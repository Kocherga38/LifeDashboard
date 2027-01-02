import { useScroll } from './session'
import { useRef, useState } from 'react'
import type { DragEvent, ReactNode } from 'react'
import type { AtlasAction, AtlasItem, AtlasSort } from '../../shared/atlas'
import { Download, ListChecks, Upload } from 'lucide-react'
import { percent, type Progress } from '../../shared/atlas-tasks'
import { Icon, PageIcon } from './Icons'
import type { Editor } from './AtlasDialog'
import { findMatches } from './tree'
import type { AtlasMatch, AtlasTree } from './tree'

type Props = {
  tree: AtlasTree
  activeId?: string
  expanded: Set<string>
  sort: AtlasSort
  busy: boolean
  progress: Map<string, Progress>
  tasksActive: boolean
  onTransfer: (mode: 'import' | 'export') => void
  onTasks: () => void
  onCollapse: () => void
  onToggle: (id: string) => void
  onOpen: (item: AtlasItem, match?: AtlasMatch) => void
  onChange: (action: AtlasAction) => void
  onEdit: (editor: Editor) => void
}

type Drop = { target: string | null; where: 'before' | 'after' | 'inside' }

function Actions({ item, onChange, onEdit }: Pick<Props, 'onChange' | 'onEdit'> & { item: AtlasItem }) {
  const menu = useRef<HTMLDivElement>(null)
  return <>
    <button className="icon-button" aria-label={`Действия · ${item.title}`} title="Действия" onClick={event => {
      const box = event.currentTarget.getBoundingClientRect()
      const element = menu.current!
      element.showPopover()
      element.style.left = Math.min(box.left, window.innerWidth - element.offsetWidth - 12) + 'px'
      element.style.top = Math.min(box.bottom + 4, window.innerHeight - element.offsetHeight - 12) + 'px'
    }}><Icon name="more" /></button>
    <div popover="auto" ref={menu} className="atlas-menu" onClick={() => menu.current?.hidePopover()}>
      {item.kind === 'folder'
        ? <button className="mini" onClick={() => onEdit({ type: 'create', kind: 'document', parentId: item.id })}>
            <Icon name="plus" />Создать внутри
          </button>
        : <button className="mini" onClick={() => onChange({ type: 'pin', id: item.id, pinned: !item.pinned })}>
            <Icon name="star" />{item.pinned ? 'Открепить' : 'Закрепить'}
          </button>}
      <button className="mini" onClick={() => onEdit({ type: 'rename', item })}><Icon name="edit" />Переименовать</button>
      <button className="mini" onClick={() => onChange({ type: 'duplicate', id: item.id })}><Icon name="duplicate" />Дублировать</button>
      <button className="mini negative" onClick={() => onEdit({ type: 'delete', item })}><Icon name="delete" />Удалить</button>
    </div>
  </>
}

export default function AtlasSidebar({
  tree, activeId, expanded, sort, busy, progress, onTransfer, onTasks, tasksActive, onCollapse, onToggle, onOpen, onChange, onEdit
}: Props) {
  const [query, setQuery] = useState('')
  const [dragged, setDragged] = useState<string>()
  const [drop, setDrop] = useState<Drop>()
  const term = query.trim()
  const scroll = useScroll(term ? undefined : 'tree')
  const results = findMatches(tree.ordered, term)
  const favorites = tree.ordered.filter(item => item.pinned)

  function destination(event: DragEvent, row: AtlasItem): Drop | undefined {
    if (!dragged || dragged === row.id || tree.parents(row).some(parent => parent.id === dragged)) return
    const box = event.currentTarget.getBoundingClientRect()
    const offset = (event.clientY - box.top) / box.height
    if (row.kind === 'folder' && (sort !== 'manual' || (offset >= .25 && offset <= .75)))
      return { target: row.id, where: 'inside' }
    if (sort === 'manual') return { target: row.id, where: offset < .5 ? 'before' : 'after' }
  }

  function endDrag() {
    setDragged(undefined)
    setDrop(undefined)
  }

  function move(event: DragEvent, target?: Drop) {
    event.preventDefault()
    endDrag()
    if (!dragged || !target) return
    let parentId = target.target
    let beforeId = null
    if (target.where !== 'inside') {
      const row = tree.byId.get(target.target!)!
      parentId = row.parentId
      const siblings = tree.children.get(parentId)!
      beforeId = target.where === 'before' ? row.id : siblings[siblings.indexOf(row) + 1]?.id ?? null
    }
    if (beforeId !== dragged) onChange({ type: 'move', id: dragged, parentId, beforeId })
  }

  function level(parentId: string | null, depth = 0): ReactNode {
    return tree.children.get(parentId)?.map(item => {
      const folder = item.kind === 'folder'
      const open = expanded.has(item.id)
      const count = progress.get(item.id)
      return <div key={item.id}>
        <div className={`atlas-row ${activeId === item.id ? 'current' : ''} ${dragged === item.id ? 'dragging' : ''}`}
          style={{ paddingLeft: 4 + Math.min(depth, 7) * 13 }} data-drop={drop?.target === item.id ? drop.where : undefined}
          draggable={!busy}
          onDragStart={event => {
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData('application/x-trellis-atlas', item.id)
            setDragged(item.id)
          }}
          onDragOver={event => {
            const target = destination(event, item)
            if (target) event.preventDefault()
            setDrop(target)
          }}
          onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDrop(undefined) }}
          onDrop={event => move(event, destination(event, item))}
          onDragEnd={endDrag}>
          <button className="mini atlas-open" id={"atlas-row-" + item.id} title={item.title}
            aria-expanded={folder ? open : undefined} aria-current={activeId === item.id ? 'page' : undefined}
            onClick={() => folder ? onToggle(item.id) : onOpen(item)}>
            {folder && <Icon name="right" />}
            <PageIcon item={item} /><span>{item.title}</span>
          </button>
          {count && <span className="atlas-tree-progress" title={count.done + ' из ' + count.total}>
            {percent(count)}%
          </span>}
          {folder && <button className="icon-button atlas-add" title="Создать внутри" aria-label={`Создать в «${item.title}»`}
            onClick={() => onEdit({ type: 'create', kind: 'document', parentId: item.id })}><Icon name="plus" /></button>}
          <Actions item={item} onChange={onChange} onEdit={onEdit} />
        </div>
        {folder && open && level(item.id, depth + 1)}
      </div>
    })
  }

  const rootDrop: Drop = { target: null, where: 'inside' }
  return <aside className="atlas-sidebar card" aria-label="Навигация Atlas">
    <div className="atlas-side-heading">
      <h1>Atlas</h1>
      <button className="icon-button" title="Свернуть панель Atlas" aria-label="Свернуть панель Atlas" onClick={onCollapse}>
        <Icon name="panel" />
      </button>
    </div>
    <div className="atlas-search">
      <Icon name="search" />
      <input type="search" placeholder="Поиск по Atlas" aria-label="Поиск по Atlas" value={query} onChange={event => setQuery(event.target.value)} />
    </div>
    {term ? <div className="atlas-scroll">
      <h2 className="eyebrow">Результаты · {results.length}</h2>
      {!results.length && <p className="muted">Ничего не найдено</p>}
      {results.map(({ item, titleIndex, target, key, excerpt }) => <button key={key} className="mini atlas-result" onClick={() => {
        setQuery('')
        onOpen(item, target)
      }}>
        <strong><PageIcon item={item} /><span>{titleIndex < 0 ? item.title : <>
          {item.title.slice(0, titleIndex)}<mark>{item.title.slice(titleIndex, titleIndex + term.length)}</mark>
          {item.title.slice(titleIndex + term.length)}
        </>}</span></strong>
        <small>{['Atlas', ...tree.parents(item).map(row => row.title)].join(' / ')}</small>
        {excerpt && <span>{excerpt.before}<mark>{excerpt.match}</mark>{excerpt.after}</span>}
      </button>)}
    </div> : <>
      <button className="atlas-create" onClick={() => onEdit({ type: 'create', kind: 'document', parentId: null })}>
        <Icon name="plus" />Создать
      </button>
      <div className="atlas-transfers">
        <button className="mini" disabled={busy} onClick={() => onTransfer('import')}><Upload size={15} />Импорт</button>
        <button className="mini" disabled={busy} onClick={() => onTransfer('export')}><Download size={15} />Экспорт</button>
      </div>
      <button className="mini atlas-tasks-link" aria-current={tasksActive ? 'page' : undefined} onClick={onTasks}>
        <ListChecks size={18} />Все задачи
      </button>
      <div ref={scroll} className="atlas-scroll">
        <h2 className="eyebrow"><Icon name="star" />Избранное</h2>
        {!favorites.length && <p className="muted">Здесь появятся закреплённые документы и доски.</p>}
        {favorites.map(item => <div key={item.id} className={`atlas-row ${activeId === item.id ? 'current' : ''}`}>
          <button className="mini atlas-open" title={item.title} onClick={() => onOpen(item)}>
            <PageIcon item={item} /><span>{item.title}</span>
          </button>
          <button className="icon-button atlas-pinned" title="Открепить" aria-label={`Открепить «${item.title}»`}
            onClick={() => onChange({ type: 'pin', id: item.id, pinned: false })}><Icon name="star" filled /></button>
        </div>)}
        <div className="atlas-tree-head" data-drop={drop?.target === null ? 'inside' : undefined}
          onDragOver={event => { if (dragged) { event.preventDefault(); setDrop(rootDrop) } }}
          onDragLeave={() => setDrop(undefined)} onDrop={event => move(event, rootDrop)}>
          <h2 className="eyebrow">{dragged ? 'В корень Atlas' : 'Все записи'}</h2>
          {!dragged && <label title="Сортировка">
            <Icon name="sort" />
            <select aria-label="Сортировка" value={sort} disabled={busy}
              onChange={event => onChange({ type: 'sort', sort: event.target.value as AtlasSort })}>
              <option value="manual">Вручную</option>
              <option value="title">По названию</option>
              <option value="created">По дате создания</option>
              <option value="updated">По дате изменения</option>
            </select>
          </label>}
        </div>
        {!tree.ordered.length && <button className="mini atlas-empty-tree" onClick={() => onEdit({ type: 'create', kind: 'folder', parentId: null })}>
          <Icon name="folder" />Создать папку<Icon name="plus" />
        </button>}
        {level(null)}
      </div>
    </>}
  </aside>
}
