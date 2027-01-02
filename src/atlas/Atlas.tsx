import { Transfer } from './Transfer'
import { useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import type { Ref } from 'react'
import type { AtlasAction, AtlasItem, AtlasState } from '../../shared/atlas'
import { Download, ListChecks } from 'lucide-react'
import { plainText } from '../../shared/atlas-document'
import { setCardDocument } from '../../shared/atlas-board'
import Board from './Board'
import { AllTasks } from './AllTasks'
import { indexTasks, noFilters, toggleFromSummary } from './tasks'
import type { TaskRow } from './tasks'
import DocumentEditor from './Document'
import AtlasDialog from './AtlasDialog'
import type { Editor } from './AtlasDialog'
import AtlasSidebar from './AtlasSidebar'
import { AtlasLogo, Icon, PageIcon } from './Icons'
import { atlasTree, type AtlasMatch } from './tree'
import { useAtlas } from './useAtlas'
import { remember, restoreTabs, summary } from './session'
import './atlas.css'
import './tasks.css'

export type AtlasHandle = { leave: () => Promise<boolean> }

export default function Atlas({ ref }: { ref: Ref<AtlasHandle> }) {
  const store = useAtlas()
  useImperativeHandle(ref, () => ({ leave: store.leave }))
  const { data } = store
  if (!data) return <main>
    {store.loadError
      ? <p role="alert">Не удалось открыть Atlas. {store.loadError} <button className="secondary" onClick={store.reload}>Повторить</button></p>
      : <p className="muted">Открываем Atlas…</p>}
  </main>

  return <Workspace store={store} data={data} />
}

function Workspace({ store, data }: { store: ReturnType<typeof useAtlas>; data: AtlasState }) {
  const tree = useMemo(() => atlasTree(data.items, data.sort), [data])
  const [initial] = useState(() => restoreTabs(tree))
  const [collapsed, setCollapsed] = useState(initial.collapsed)
  const [focus, setFocus] = useState(initial.focus)
  const [expanded, setExpanded] = useState(initial.expanded)
  const [tabs, setTabs] = useState(initial.tabs)
  const [activeId, setActiveId] = useState(initial.activeId)
  useEffect(() => {
    remember('tabs', { tabs, activeId, collapsed, focus, expanded: [...expanded] })
  }, [tabs, activeId, collapsed, focus, expanded])
  const [transfer, setTransfer] = useState<'import' | 'export'>()
  const [editor, setEditor] = useState<Editor>()
  const [selection, setSelection] = useState<AtlasMatch>()
  const [filter, setFilter] = useState(noFilters)
  const activeTab = useRef<HTMLDivElement>(null)
  const { failure, saveError, busy, dirty } = store
  const tasks = useMemo(() => indexTasks(tree), [tree])
  const active = activeId && tree.byId.get(activeId)

  useEffect(() => {
    activeTab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeId, selection, focus])

  function toggle(id: string) {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function reveal(ids: string[]) {
    setExpanded(prev => new Set([...prev, ...ids]))
  }

  function activate(id: string) {
    setSelection(undefined)
    setTabs(prev => prev.includes(id) ? prev : [...prev, id])
    setActiveId(id)
  }

  async function startTransfer(mode: 'import' | 'export') {
    if (await store.leave()) {
      setTransfer(mode)
      store.dismissError()
    }
  }

  async function importVault(body: string) {
    const result = await store.importVault(body)
    const next = atlasTree(result.items, result.sort)
    keepTabs(tabs.filter(id => id === summary || next.byId.has(id)))
    reveal([result.createdId])
    setCollapsed(false)
  }

  async function openTasks() {
    if (await store.leave()) activate(summary)
  }

  function toggleTask(row: TaskRow) {
    if (busy || dirty || saveError) return
    const node = toggleFromSummary(row)
    const document = { ...row.document, body: node.toJSON() }
    if (row.cardId) store.editBoard(row.item, setCardDocument(row.item.board!, row.cardId, document))
    else store.edit(row.item, plainText(node), document)
    void store.flush()
  }

  async function open(item: AtlasItem, match?: AtlasMatch) {
    const path = tree.parents(item).map(row => row.id)
    if (item.kind === 'folder') {
      reveal([...path, item.id])
      requestAnimationFrame(() => document.getElementById('atlas-row-' + item.id)?.focus())
      return
    }
    if (!(await store.leave())) return
    reveal(path)
    activate(item.id)
    setSelection(match)
  }

  function keepTabs(ids: string[]) {
    setTabs(ids)
    if (!ids.length) setFocus(false)
    if (activeId && !ids.includes(activeId)) {
      setSelection(undefined)
      setActiveId(ids[Math.min(tabs.indexOf(activeId), ids.length - 1)])
    }
  }

  async function closeTab(id: string) {
    if (busy || (id === activeId && !(await store.leave()))) return
    keepTabs(tabs.filter(key => key !== id))
  }

  async function change(action: AtlasAction) {
    const result = await store.change(action)
    if (!result) return
    setEditor(undefined)
    // A folder deletion can affect several tabs, including changes made in another window.
    const next = atlasTree(result.items, result.sort)
    keepTabs(tabs.filter(id => id === summary || next.byId.has(id)))
    if (filter.folder && !next.byId.has(filter.folder)) setFilter({ ...filter, folder: '' })
    setExpanded(prev => new Set([...prev].filter(id => next.byId.has(id))))
    if (result.createdId || action.type === 'move') {
      const id = action.type === 'move' ? action.id : result.createdId!
      const item = next.byId.get(id)!
      reveal(next.parents(item).map(row => row.id))
      if (item.kind === 'folder' && result.createdId) {
        reveal([id])
        setCollapsed(false)
      } else if (result.createdId) activate(id)
    }
  }

  function edit(value?: Editor) {
    if (busy) return
    store.dismissError()
    setEditor(value)
  }

  const status = <span className={saveError || failure ? 'negative' : ''}>
    {saveError || failure ? 'Не сохранено' : dirty || busy ? 'Сохранение…' : <><Icon name="check" />Сохранено</>}
  </span>
  function pageTitle(page: AtlasItem, reading = false) {
    return <div className="atlas-title">
      <h2>{reading ? page.title : <button className="mini" title="Переименовать" onClick={() => edit({ type: 'rename', item: page })}>
        {page.title} <Icon name="edit" />
      </button>}</h2>
      <button className={`icon-button ${page.pinned ? 'atlas-pinned' : ''}`} aria-pressed={page.pinned}
        title={page.pinned ? 'Открепить' : 'Закрепить'} aria-label={page.pinned ? 'Открепить' : 'Закрепить'}
        onClick={() => change({ type: 'pin', id: page.id, pinned: !page.pinned })}>
        <Icon name="star" filled={page.pinned} />
      </button>
    </div>
  }

  return <main className={`atlas ${focus ? 'atlas-focus' : ''}`} aria-label="Atlas">
    {!collapsed && !focus && <AtlasSidebar tree={tree} activeId={activeId} expanded={expanded}
      sort={data.sort} busy={busy} progress={tasks.progress} onTransfer={startTransfer} onTasks={openTasks} tasksActive={activeId === summary}
      onToggle={toggle} onOpen={open} onChange={change}
      onEdit={edit} onCollapse={() => setCollapsed(true)} />}
    <section className="atlas-space card">
      <div className="atlas-toolbar">
        {collapsed && !focus && <button className="icon-button" title="Открыть панель Atlas" aria-label="Открыть панель Atlas"
          onClick={() => setCollapsed(false)}><Icon name="panel" /></button>}
        {!focus && <div className="atlas-tabs" aria-label="Открытые страницы">
          {tabs.map(id => {
            const item = tree.byId.get(id)
            const label = item?.title ?? 'Все задачи'
            return <div key={id} className={`atlas-tab ${activeId === id ? 'current' : ''}`} ref={activeId === id ? activeTab : null}>
              <button className="mini" onClick={() => item ? open(item) : openTasks()} aria-current={activeId === id ? 'page' : undefined} title={label}>
                {item ? <PageIcon item={item} /> : <ListChecks size={16} />}<span>{label}</span>
              </button>
              <button className="icon-button" onClick={() => closeTab(id)} aria-label={`Закрыть «${label}»`} title="Закрыть">
                <Icon name="close" />
              </button>
            </div>
          })}
        </div>}
        {active && collapsed && !focus && <button className="mini" onClick={() => startTransfer('export')}>
          <Download size={15} />Экспорт
        </button>}
        {activeId && <button className="mini atlas-mode" onClick={() => setFocus(!focus)}>
          <Icon name={focus ? 'exit' : 'focus'} />{focus ? 'Выйти из режима концентрации' : 'Концентрация'}
        </button>}
      </div>
      {(saveError || failure) && <div role="alert" className="message error atlas-error">
        <span>Не удалось сохранить. {saveError || failure?.message}</span>
        <button className="secondary" disabled={busy} onClick={() => saveError ? store.flush() : change(failure!.action)}>Повторить</button>
        {!saveError && <button className="icon-button" aria-label="Скрыть ошибку" onClick={store.dismissError}><Icon name="close" /></button>}
      </div>}
      {activeId === summary ? <AllTasks tree={tree} rows={tasks.rows} status={status}
        filter={filter} setFilter={setFilter} busy={busy || dirty || !!saveError}
        toggle={toggleTask} open={({ item, task, cardId }) => {
          const match = { taskId: task.id }
          return open(item, cardId ? { cardId, match } : match)
        }} />
      : !active ? <div className="atlas-welcome">
        <AtlasLogo />
        <h2>Atlas</h2>
        <button onClick={() => edit({ type: 'create', kind: 'document', parentId: null })}>
          <Icon name="document" />Создать документ<Icon name="plus" />
        </button>
        <button className="secondary" onClick={() => edit({ type: 'create', kind: 'board', parentId: null })}>
          <Icon name="board" />Создать доску<Icon name="plus" />
        </button>
        <button className="mini" onClick={() => startTransfer('import')}><Icon name="import" />Импортировать<small>Obsidian</small></button>
      </div> : active.kind === 'document' ?
        <DocumentEditor key={active.id} item={active} tree={tree}
          match={selection && ('taskId' in selection || Array.isArray(selection)) ? selection : undefined}
          status={status} title={reading => pageTitle(active, reading)} busy={busy} onOpen={open}
          onEdit={store.edit} onHold={store.hold} flush={store.flush} />
      : <Board key={active.id} item={active} tree={tree} title={pageTitle(active)} status={status} busy={busy}
          target={selection && ('cardId' in selection || 'edgeId' in selection) ? selection : undefined}
          onEdit={store.edit} onBoard={store.editBoard} onHold={store.hold} onOpen={open} />}
    </section>
    {transfer && <Transfer mode={transfer} tree={tree} active={active || undefined}
      onImport={importVault} onClose={() => setTransfer(undefined)} />}
    {editor && <AtlasDialog editor={editor} tree={tree} busy={busy} error={saveError || failure?.message}
      onSubmit={change} onClose={() => edit()} />}
  </main>
}
