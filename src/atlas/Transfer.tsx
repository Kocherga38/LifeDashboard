import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, Download, FileText, FolderOpen, Upload, X } from 'lucide-react'
import type { AtlasItem } from '../../shared/atlas'
import type { AtlasTree } from './tree'
import { encodeBatch, previewVault, readVault, type Vault } from './obsidian'
import { collection, download, markdown, pages } from './export'
import { PageIcon } from './Icons'
import './transfer.css'

type Props = {
  mode: 'import' | 'export'
  tree: AtlasTree
  active?: AtlasItem
  onClose: () => void
  onImport: (body: string) => Promise<void>
}

function Choices({ selection, setSelection, rows, disabled }: {
  selection: Set<string>; setSelection: (value: Set<string>) => void
  rows: { id: string; label: string; kind?: string; item?: AtlasItem; depth?: number; children?: string[] }[]
  disabled: boolean
}) {
  const all = rows.filter(row => !row.children).map(row => row.id)
  return <>
    <div className="transfer-line">
      <strong>Выбрано {selection.size} из {all.length}</strong>
      <button className="mini" disabled={disabled} onClick={() =>
        setSelection(new Set(selection.size === all.length ? [] : all))}>
        {selection.size === all.length ? 'Снять выбор' : 'Выбрать всё'}
      </button>
    </div>
    <div className="transfer-list">
      {rows.map(row => {
        const ids = row.children ?? [row.id]
        const count = ids.filter(id => selection.has(id)).length
        return <label key={row.id} style={{ paddingLeft: 12 + Math.min(row.depth ?? 0, 10) * 18 }}>
          <input type="checkbox" disabled={disabled || !ids.length} aria-label={row.label}
            checked={!!count && count === ids.length} ref={el => { if (el) el.indeterminate = !!count && count !== ids.length }}
            onChange={event => {
              const next = new Set(selection)
              for (const id of ids) {
                if (event.target.checked) next.add(id)
                else next.delete(id)
              }
              setSelection(next)
            }} />
          {row.item && <PageIcon item={row.item} />}
          <span>{row.label}</span>
          {row.kind && <small>{row.kind}</small>}
        </label>
      })}
    </div>
  </>
}

export function Transfer({ mode, tree, active, onClose, onImport }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const importing = mode === 'import'
  const [vault, setVault] = useState<Vault>()
  const [done, setDone] = useState(false)
  const [selection, setSelection] = useState(() => new Set(!importing && active ? [active.id] : []))
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const busy = !!status
  const preview = useMemo(() => vault && previewVault(vault, selection), [vault, selection])
  const entries = useMemo(() => importing ? [] : pages(tree).map(item => ({
    item, id: item.id, label: item.title, depth: tree.parents(item).length,
    children: item.kind === 'folder' ? pages(tree, item.id).filter(i => i.kind !== 'folder').map(i => i.id) : undefined
  })), [tree, importing])
  const selected = selection.size === 1 ? tree.byId.get([...selection][0]) : undefined
  const single = selected?.kind === 'document' ? selected : undefined

  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  async function run(label: string, work: () => Promise<void>) {
    setStatus(label)
    setError('')
    try { await work() }
    catch (error) { setError((error as Error).message) }
    finally { setStatus('') }
  }

  return <dialog className="atlas-dialog atlas-transfer" ref={dialog} aria-labelledby="transfer-title"
    onCancel={e => { e.preventDefault(); if (!busy) onClose() }}>
    <div className="transfer-line">
      <h2 id="transfer-title">{importing ? done ? 'Импорт завершён' : 'Импорт из Obsidian' : 'Экспорт из Atlas'}</h2>
      <button className="icon-button" disabled={busy} aria-label="Закрыть" onClick={onClose}><X size={20} /></button>
    </div>
    {importing ? <>
      {!done && <>
        <p>Выбери папку хранилища. Atlas создаст отдельную копию выбранных материалов. Исходные файлы останутся без изменений.</p>
        <input hidden ref={el => { input.current = el; el?.setAttribute('webkitdirectory', '') }} type="file" multiple
          onChange={e => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = ''
            if (files.length) void run('Читаю папку…', async () => {
              const next = await readVault(files)
              setVault(next)
              setSelection(new Set(next.materials.map(item => item.id)))
            })
          }} />
        <button className={vault ? 'secondary' : ''} disabled={busy} onClick={() => input.current?.click()}>
          <FolderOpen size={17} />{vault ? 'Сменить папку' : 'Выбрать папку'}
        </button>
      </>}
      {vault && preview && <>
        <div className="transfer-total">
          <strong>{done && <CheckCircle2 size={17} />} {vault.name}</strong>
          <span>Заметки · {preview.entries.filter(e => e.document).length - preview.attachments.length}</span>
          <span>Доски · {preview.entries.filter(e => e.board).length}</span>
          <span>Вложения · {preview.attachments.length}</span>
        </div>
        {!done && <>
          <Choices selection={selection} setSelection={setSelection} disabled={busy} rows={vault.materials.map(item => ({
            id: item.id, label: item.path, kind: item.canvas ? 'Canvas' : item.asset ? 'Вложение' : 'Markdown'
          }))} />
          <p>Вложения сохранятся отдельными страницами и в местах вставки. Если у выполненной задачи нет даты, Atlas возьмёт дату изменения файла. Лимит пакета с кодированием — 128 МБ.</p>
        </>}
        {done && <p>Папка «{vault.name}» добавлена в «Все записи». Перенесено файлов — {selection.size}.</p>}
        {preview.tooLarge && <p className="negative">Пакет больше 128 МБ. Выбери меньше файлов.</p>}
        <div className="transfer-report">
          <strong>Пропуски и особенности · {preview.warnings.length}</strong>
          {!!preview.warnings.length && <ul>{preview.warnings.map(value => <li key={value}>{value}</li>)}</ul>}
          {done && selection.size < vault.materials.length && <details>
            <summary>Не выбрано · {vault.materials.length - selection.size}</summary>
            {vault.materials.filter(item => !selection.has(item.id)).map(item => <p key={item.id}>{item.path}</p>)}
          </details>}
        </div>
        <div className="transfer-actions">
          {done ? <button onClick={onClose}>Готово</button> : <button disabled={busy || !selection.size || preview.tooLarge}
            onClick={() => run('Сохраняю материалы…', async () => {
              await onImport(await encodeBatch(preview))
              setDone(true)
            })}><Upload size={16} />Импортировать ({selection.size})</button>}
        </div>
      </>}
    </> : <>
      <p>Выбери один документ для Markdown или PDF. Отметь записи или целую папку для общего текстового файла.</p>
      <Choices selection={selection} setSelection={setSelection} disabled={busy} rows={entries} />
      {single && <p>Markdown сохраняет задачи и таблицы. Колонки и свёрнутые блоки идут подряд, без цветов и точной вёрстки. Вложения встроены в файл. Некоторые программы скрывают их. Ссылки на другие страницы сохраняются как пути.</p>}
      <div className="transfer-actions">
        <button className="secondary" disabled={busy || !single} onClick={() => single && run('Готовлю Markdown…', async () =>
          download(single.title + '.md', await markdown(tree, single)))}><FileText size={16} />Markdown</button>
        <button className="secondary" disabled={busy || !single} onClick={() => single && run('Готовлю PDF…', async () =>
          download(single.title + '.pdf', await (await import('./pdf')).pdf(single)))}><FileText size={16} />PDF</button>
        <button disabled={busy || !selection.size} onClick={() => run('Собираю текст…', async () =>
          download('Atlas.txt', collection(tree, selection)))}><Download size={16} />Собрать TXT</button>
      </div>
      <p>В TXT попадут только выбранные записи. Для остальных останутся названия ссылок. Файл скачивается на компьютер.</p>
    </>}
    {status && <p role="status">{status}</p>}
    {error && <p role="alert" className="negative">{error}</p>}
  </dialog>
}
