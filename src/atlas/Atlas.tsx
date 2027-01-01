import { useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import type { Ref } from 'react'
import type { AtlasAction, AtlasItem } from '../../shared/atlas'
import AtlasDialog from './AtlasDialog'
import type { Editor } from './AtlasDialog'
import AtlasSidebar from './AtlasSidebar'
import { AtlasLogo, Icon } from './Icons'
import { atlasTree } from './tree'
import { useAtlas } from './useAtlas'
import './atlas.css'

export type AtlasHandle = { leave: () => Promise<boolean> }

function showMatch(field: HTMLTextAreaElement, range: [number, number]) {
  field.focus()
  field.setSelectionRange(...range)
  if (field.scrollHeight <= field.clientHeight) return
  // Measuring the prefix at the same width includes soft line breaks.
  const prefix = field.cloneNode(false) as HTMLTextAreaElement
  prefix.style.cssText = `position:absolute; visibility:hidden; height:0; min-height:0; width:${field.clientWidth}px; overflow:hidden`
  prefix.value = field.value.slice(0, range[0]) + '\u200b'
  field.after(prefix)
  field.scrollTop = prefix.scrollHeight - field.clientHeight / 2
  prefix.remove()
}

export default function Atlas({ ref }: { ref: Ref<AtlasHandle> }) {
  const store = useAtlas()
  useImperativeHandle(ref, () => ({ leave: store.leave }))
  const [collapsed, setCollapsed] = useState(false)
  const [focus, setFocus] = useState(false)
  const [expanded, setExpanded] = useState(new Set<string>())
  const [tabs, setTabs] = useState<string[]>([])
  const [activeId, setActiveId] = useState<string>()
  const [editor, setEditor] = useState<Editor>()
  const [selection, setSelection] = useState<[number, number]>()
  const textarea = useRef<HTMLTextAreaElement>(null)
  const activeTab = useRef<HTMLDivElement>(null)
  const { data, failure, saveError, busy, dirty } = store
  const tree = useMemo(() => atlasTree(data?.items ?? [], data?.sort ?? 'manual'), [data])
  const active = activeId && tree.byId.get(activeId)

  useEffect(() => {
    activeTab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    if (textarea.current && selection) {
      showMatch(textarea.current, selection)
      setSelection(undefined)
    }
  }, [activeId, selection, focus])

  if (!data) return <main>
    {store.loadError
      ? <p role="alert">Не удалось открыть Atlas. {store.loadError} <button className="secondary" onClick={store.reload}>Повторить</button></p>
      : <p className="muted">Открываем Atlas…</p>}
  </main>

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
    setTabs(prev => prev.includes(id) ? prev : [...prev, id])
    setActiveId(id)
  }

  async function open(item: AtlasItem, match?: [number, number]) {
    const path = tree.parents(item).map(row => row.id)
    if (item.kind === 'folder') {
      reveal([...path, item.id])
      requestAnimationFrame(() => document.getElementById('atlas-row-' + item.id)?.focus())
      return
    }
    if (item.id !== activeId && !(await store.leave())) return
    reveal(path)
    activate(item.id)
    setSelection(match)
  }

  function keepTabs(ids: string[]) {
    setTabs(ids)
    if (!ids.length) setFocus(false)
    if (activeId && !ids.includes(activeId)) {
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
    keepTabs(tabs.filter(id => next.byId.has(id)))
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

  return <main className={`atlas ${focus ? 'atlas-focus' : ''}`} aria-label="Atlas">
    {!collapsed && !focus && <AtlasSidebar tree={tree} activeId={activeId} expanded={expanded}
      sort={data.sort} busy={busy} onToggle={toggle} onOpen={open} onChange={change}
      onEdit={edit} onCollapse={() => setCollapsed(true)} />}
    <section className="atlas-space card">
      <div className="atlas-toolbar">
        {collapsed && !focus && <button className="icon-button" title="Открыть панель Atlas" aria-label="Открыть панель Atlas"
          onClick={() => setCollapsed(false)}><Icon name="panel" /></button>}
        {!focus && <div className="atlas-tabs" aria-label="Открытые страницы">
          {tabs.map(id => {
            const item = tree.byId.get(id)!
            return <div key={id} className={`atlas-tab ${activeId === id ? 'current' : ''}`} ref={activeId === id ? activeTab : null}>
              <button className="mini" onClick={() => open(item)} aria-current={activeId === id ? 'page' : undefined} title={item.title}>
                <Icon name={item.kind} /><span>{item.title}</span>
              </button>
              <button className="icon-button" onClick={() => closeTab(id)} aria-label={`Закрыть «${item.title}»`} title="Закрыть">
                <Icon name="close" />
              </button>
            </div>
          })}
        </div>}
        {active && <button className="mini atlas-mode" onClick={() => setFocus(!focus)}>
          <Icon name={focus ? 'exit' : 'focus'} />{focus ? 'Выйти из режима концентрации' : 'Концентрация'}
        </button>}
      </div>
      {(saveError || failure) && <div role="alert" className="message error atlas-error">
        <span>Не удалось сохранить. {saveError || failure?.message}</span>
        <button className="secondary" disabled={busy} onClick={() => saveError ? store.flush() : change(failure!.action)}>Повторить</button>
        {!saveError && <button className="icon-button" aria-label="Скрыть ошибку" onClick={store.dismissError}><Icon name="close" /></button>}
      </div>}
      {!active ? <div className="atlas-welcome">
        <AtlasLogo />
        <h2>Atlas</h2>
        <button onClick={() => edit({ type: 'create', kind: 'document', parentId: null })}>
          <Icon name="document" />Создать документ<Icon name="plus" />
        </button>
        <button className="secondary" onClick={() => edit({ type: 'create', kind: 'board', parentId: null })}>
          <Icon name="board" />Создать доску<Icon name="plus" />
        </button>
        <button className="mini" disabled><Icon name="import" />Импортировать<small>Недоступно</small></button>
      </div> : <div className="atlas-page">
        <div className="atlas-meta">
          <span>{['Atlas', ...tree.parents(active).map(row => row.title)].join(' / ')}</span>
          <span role="status" className={saveError || failure ? 'negative' : ''}>
            {saveError || failure ? 'Не сохранено' : dirty || busy ? 'Сохранение…' : <><Icon name="check" />Сохранено</>}
          </span>
        </div>
        <div className="atlas-title">
          <h2><button className="mini" title="Переименовать" onClick={() => edit({ type: 'rename', item: active })}>
            {active.title} <Icon name="edit" />
          </button></h2>
          <button className={`icon-button ${active.pinned ? 'atlas-pinned' : ''}`} aria-pressed={active.pinned}
            title={active.pinned ? 'Открепить' : 'Закрепить'} aria-label={active.pinned ? 'Открепить' : 'Закрепить'}
            onClick={() => change({ type: 'pin', id: active.id, pinned: !active.pinned })}>
            <Icon name="star" filled={active.pinned} />
          </button>
        </div>
        {active.kind === 'document'
          ? <textarea key={active.id} ref={textarea} readOnly={busy} aria-label="Текст документа" placeholder="Начни писать…"
              value={active.content} onChange={event => store.edit(active, event.target.value)} />
          : <div className="atlas-board" role="region" aria-label="Пустая доска" />}
      </div>}
    </section>
    {editor && <AtlasDialog editor={editor} tree={tree} busy={busy} error={saveError || failure?.message}
      onSubmit={change} onClose={() => edit()} />}
  </main>
}
