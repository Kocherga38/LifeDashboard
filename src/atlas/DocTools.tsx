import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Bold, Italic, Underline, Strikethrough, List, ListOrdered, TextQuote, Link2,
  Rows3, ListChecks, Table2, Columns2, Columns3, Minus, ImagePlus, Paperclip, ChevronDown, Plus,
  Highlighter, Baseline, PanelTopClose, Undo2, Redo2, Pilcrow } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { lift, setBlockType, toggleMark, wrapIn } from 'prosemirror-commands'
import { liftListItem, wrapInList } from 'prosemirror-schema-list'
import { undo, redo } from 'prosemirror-history'
import { addRowAfter, addColumnAfter, deleteRow, deleteColumn, deleteTable, isInTable } from 'prosemirror-tables'
import { Selection, type Command } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { safeLink, schema } from '../../shared/atlas-document'
import type { AtlasTree } from './tree'
import { columns, insertBlock, paragraph, table, unwrap } from './blocks'

export function Popover({ title, icon: Icon, children, label = false }: {
  title: string; icon: LucideIcon; children: ReactNode; label?: boolean
}) {
  const panel = useRef<HTMLDivElement>(null)
  return <>
    <button className="icon-button" type="button" title={title} aria-label={title} onMouseDown={e => e.preventDefault()}
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect()
        const popup = panel.current!
        popup.showPopover()
        popup.style.left = Math.max(8, Math.min(rect.right - popup.offsetWidth, innerWidth - popup.offsetWidth - 8)) + 'px'
        popup.style.top = Math.max(8, Math.min(rect.bottom + 5, innerHeight - popup.offsetHeight - 8)) + 'px'
      }}><Icon />{label && <>{title}<ChevronDown /></>}</button>
    <div popover="auto" className="doc-popover" ref={panel}>{children}</div>
  </>
}

function LinkDialog({ view, tree, close }: { view: EditorView; tree: AtlasTree; close: () => void }) {
  const { from, to, $from } = view.state.selection
  const link = schema.marks.link.isInSet($from.marks())
  const existing = link?.attrs.href ?? ''
  const [internal, setInternal] = useState(!existing || existing.startsWith('atlas:'))
  const [page, setPage] = useState(existing.startsWith('atlas:') ? existing.slice(6) : '')
  const [url, setUrl] = useState(internal ? '' : existing)
  const [label, setLabel] = useState(view.state.doc.textBetween(from, to, ' '))
  const href = internal ? 'atlas:' + page : url.trim()
  const fallback = internal ? tree.byId.get(page)?.title ?? '' : url
  function save(remove: boolean) {
    const { tr } = view.state
    let start = from, end = to
    if (link && start === end) {
      $from.parent.forEach((node, offset) => {
        if (link.isInSet(node.marks)) {
          const left = $from.start() + offset
          if (left <= end && left + node.nodeSize >= start) {
            start = Math.min(start, left)
            end = Math.max(end, left + node.nodeSize)
          }
        }
      })
    }
    tr.removeMark(start, end, schema.marks.link)
    if (!remove) {
      const text = label.trim() || fallback
      if (start === end || (label.trim() && text !== tr.doc.textBetween(start, end, ' '))) {
        tr.insertText(text, start, end)
        end = start + text.length
      }
      tr.addMark(start, end, schema.marks.link.create({ href }))
    }
    view.dispatch(tr)
    close()
    view.focus()
  }
  return <dialog className="atlas-dialog" ref={el => { if (el && !el.open) el.showModal() }} onCancel={close}>
    <form onSubmit={e => { e.preventDefault(); save(false) }}>
      <h2>Ссылка</h2>
      <div className="type-switch">
        <button type="button" className={internal ? 'active' : ''} onClick={() => setInternal(true)}>Страница Atlas</button>
        <button type="button" className={!internal ? 'active' : ''} onClick={() => setInternal(false)}>Веб-адрес</button>
      </div>
      {internal ? <label>Документ или доска
        <select value={page} onChange={e => setPage(e.target.value)}>
          <option value="">Выбери страницу</option>
          {tree.ordered.filter(item => item.kind !== 'folder').map(item =>
            <option key={item.id} value={item.id}>{[...tree.parents(item), item].map(row => row.title).join(' / ')}</option>)}
        </select>
      </label> : <label>Адрес<input placeholder="https://" value={url} onChange={e => setUrl(e.target.value)} /></label>}
      <label>Текст ссылки<input placeholder={fallback} value={label} onChange={e => setLabel(e.target.value)} /></label>
      <div className="form-actions">
        {(link || view.state.doc.rangeHasMark(from, to, schema.marks.link)) &&
          <button type="button" className="secondary" onClick={() => save(true)}>Убрать</button>}
        <button type="button" className="secondary" onClick={close}>Отмена</button>
        <button disabled={!safeLink(href)}>Применить</button>
      </div>
    </form>
  </dialog>
}

export function DocTools({ view, tree, pick }: {
  view: EditorView; tree: AtlasTree; pick: (kind: 'image' | 'file') => void
}) {
  const [linkOpen, setLinkOpen] = useState(false)
  const { state } = view
  const { $from, from, to, empty } = state.selection
  const nodes = schema.nodes
  const parents = Array.from({ length: $from.depth }, (_, i) => $from.node(i + 1).type.name)
  const block = $from.parent.type === nodes.heading ? String($from.parent.attrs.level) : 'p'
  function run(command: Command) {
    command(view.state, view.dispatch, view)
    view.focus()
  }
  function tool(title: string, Icon: LucideIcon, command: Command, active?: boolean) {
    return <button type="button" className="icon-button" title={title} aria-label={title} aria-pressed={active}
      onMouseDown={e => e.preventDefault()} onClick={() => run(command)}><Icon /></button>
  }
  function style(name: string, title: string, Icon: LucideIcon) {
    const mark = schema.marks[name]
    return tool(title, Icon, toggleMark(mark), empty
      ? !!mark.isInSet(state.storedMarks ?? $from.marks()) : state.doc.rangeHasMark(from, to, mark))
  }
  function color(name: string, title: string, Icon: LucideIcon) {
    function apply(value?: string) {
      const { tr, selection } = view.state
      const type = schema.marks[name]
      if (selection.empty) {
        tr.removeStoredMark(type)
        if (value) tr.addStoredMark(type.create({ color: value }))
      } else {
        tr.removeMark(selection.from, selection.to, type)
        if (value) tr.addMark(selection.from, selection.to, type.create({ color: value }))
      }
      view.dispatch(tr)
      view.focus()
    }
    const colors = name === 'ink'
      ? ['#e7efdc','#ceec83','#ffbc82','#ff9797','#d6aeff','#80bfff','#71d2cb']
      : ['#485749','#456026','#75511f','#7d373e','#593872','#225276','#206359']
    return <Popover title={title} icon={Icon}>
      <div className="doc-colors" onClick={e => e.currentTarget.parentElement?.hidePopover()}>
        {colors.map(c => <button key={c} className="mini" title={c} aria-label={c}
          style={{ background: c }} onClick={() => apply(c)} />)}
        <button className="mini" onClick={() => apply()}>Сбросить</button>
      </div>
    </Popover>
  }
  function list(type: 'ordered_list' | 'bullet_list'): Command {
    const depth = parents.findLastIndex(name => name === 'ordered_list' || name === 'bullet_list')
    if (depth < 0) return wrapInList(nodes[type], { tight: true })
    if (parents[depth] === type) return liftListItem(nodes.list_item)
    return (state, dispatch) => {
      dispatch?.(state.tr.setNodeMarkup($from.before(depth + 1), nodes[type], { tight: true }))
      return true
    }
  }
  const inColumns = parents.includes('columns')
  const inFold = parents.includes('fold')
  const inTable = isInTable(state)
  const options: [string, LucideIcon, () => void][] = [
    ['Чек-лист', ListChecks, () => insertBlock(view, nodes.checklist.create())],
    ['Таблица', Table2, () => insertBlock(view, table())],
    ['Две колонки', Columns2, () => insertBlock(view, columns(2))],
    ['Три колонки', Columns3, () => insertBlock(view, columns(3))],
    ['Сворачиваемый блок', PanelTopClose, () => insertBlock(view, nodes.fold.create(null, paragraph()))],
    ['Разделитель', Minus, () => insertBlock(view, nodes.horizontal_rule.create())],
    ['Изображение', ImagePlus, () => pick('image')],
    ['Прикрепить файл', Paperclip, () => pick('file')]
  ]
  return <>
    <div className="doc-tools" role="toolbar" aria-label="Форматирование">
      <select value={block} aria-label="Стиль блока" onChange={e => run(e.target.value === 'p'
        ? setBlockType(nodes.paragraph) : setBlockType(nodes.heading, { level: Number(e.target.value) }))}>
        <option value="p">Абзац</option>
        {[1,2,3].map(n => <option value={n} key={n}>Заголовок {n}</option>)}
      </select>
      <span className="doc-divider" />
      {style('strong','Жирный',Bold)}
      {style('em','Курсив',Italic)}
      {style('underline','Подчёркнутый',Underline)}
      {style('strike','Зачёркнутый',Strikethrough)}
      {color('ink','Цвет текста',Baseline)}
      {color('highlight','Цвет выделения',Highlighter)}
      <span className="doc-divider" />
      {tool('Маркированный список', List, list('bullet_list'), parents.includes('bullet_list'))}
      {tool('Нумерованный список', ListOrdered, list('ordered_list'), parents.includes('ordered_list'))}
      {tool('Цитата', TextQuote, parents.includes('blockquote') ? lift : wrapIn(nodes.blockquote), parents.includes('blockquote'))}
      {tool('Ссылка', Link2, () => { setLinkOpen(true); return true })}
      <span className="doc-divider" />
      <Popover title="Вставить" icon={Plus} label>
        <div className="doc-insert">
          {options.map(([name, Icon, action]) => <button key={name} className="mini" onClick={e => {
            e.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover()
            action()
          }}><Icon />{name}</button>)}
        </div>
      </Popover>
      {tool('Отменить', Undo2, undo)}
      {tool('Повторить изменение', Redo2, redo)}
    </div>
    {(inTable || inColumns || inFold) && <div className="doc-tools doc-context">
      {inTable && <>
        <Rows3 />
        <button className="mini" onClick={() => run(addRowAfter)}>+ Строка</button>
        <button className="mini" onClick={() => run(addColumnAfter)}>+ Столбец</button>
        <button className="mini" onClick={() => run(deleteRow)}>− Строка</button>
        <button className="mini" onClick={() => run(deleteColumn)}>− Столбец</button>
        <button className="mini" onClick={() => run(deleteTable)}>Удалить таблицу</button>
      </>}
      {inColumns && <button className="mini" onClick={() => unwrap(view, 'columns')}>Убрать колонки</button>}
      {inFold && <button className="mini" onClick={() => unwrap(view, 'fold')}>Развернуть в текст</button>}
      <button className="mini" onClick={() => {
        const pos = $from.after(1)
        const tr = state.tr.insert(pos, paragraph())
        tr.setSelection(Selection.near(tr.doc.resolve(pos + 1)))
        view.dispatch(tr.scrollIntoView())
        view.focus()
      }}><Pilcrow />Абзац после блока</button>
    </div>}
    {linkOpen && <LinkDialog view={view} tree={tree} close={() => setLinkOpen(false)} />}
  </>
}
