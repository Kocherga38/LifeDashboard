import type { Node } from 'prosemirror-model'
import { defaults, safeLink, schema, type AtlasDocument } from '../../shared/atlas-document'
import { assetKind, batchLimit, detect, type Entry, type ImportBatch } from '../../shared/atlas-import'
import { validateBoard, type AtlasBoard, type BoardCard } from '../../shared/atlas-board'
import type { Asset } from './assets'
import { makeId } from './id'
import { obsidianBlocks } from './obsidianMarkdown'

type Canvas = { nodes: Record<string, unknown>[]; edges: Record<string, unknown>[] }
type Material = {
  path: string; id: string; title: string; modified: string
  asset?: Asset; file?: File; source?: string; canvas?: Canvas
}
export type Vault = { name: string; materials: Material[]; skipped: string[] }

const basename = (path: string) => path.split('/').at(-1)!
function normal(path: string) {
  const parts: string[] = []
  for (const part of path.normalize().split('/')) {
    if (part === '..') {
      if (!parts.pop()) return ''
    } else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}

export async function readVault(files: File[]): Promise<Vault> {
  const name = files[0]?.webkitRelativePath?.split('/')[0] || 'Obsidian'
  const skipped: string[] = []
  async function read(file: File): Promise<Material | undefined> {
    const path = (file.webkitRelativePath?.split('/').slice(1).join('/') || file.name).normalize()
    try {
      if (path.split('/').some(part => part.startsWith('.')) || path.startsWith('__MACOSX/'))
        throw new Error('Скрытый или служебный файл')
      if (file.size > batchLimit) throw new Error('Файл больше 128 МБ')
      const title = basename(path).replace(/\.(md|canvas)$/i, '') || file.name
      const base = { path, title, id: makeId(), modified: new Date(file.lastModified).toISOString() }
      if (/\.(md|canvas)$/i.test(path)) {
        const source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()).replace(/\r\n?/g, '\n')
        if (source.includes('\0')) throw new Error('Двоичные данные в тексте')
        if (/\.md$/i.test(path)) return { ...base, source }
        let canvas
        try { canvas = JSON.parse(source) } catch { throw new Error('Повреждён JSON Canvas') }
        if (source.includes('\\u0000')) throw new Error('В Canvas найден нулевой символ')
        if (!Array.isArray(canvas?.nodes) || !Array.isArray(canvas.edges ?? []))
          throw new Error('Неверная структура Canvas')
        return { ...base, canvas: { nodes: canvas.nodes, edges: canvas.edges ?? [] } }
      }
      const kind = assetKind(detect(new Uint8Array(await file.slice(0, 12).arrayBuffer())))
      return { ...base, file, asset: { id: makeId(), name: file.name, kind } }
    } catch (error) { skipped.push(path + ' — ' + (error as Error).message) }
  }
  const materials: Material[] = []
  for (let i = 0; i < files.length; i += 12)
    for (const item of await Promise.all(files.slice(i, i + 12).map(read))) if (item) materials.push(item)
  materials.sort((a, b) => a.path.localeCompare(b.path, 'ru'))
  return { name, materials, skipped }
}

function lookup(materials: Material[]) {
  // Index the entire vault so deselecting a target never reroutes a link
  // to a different file with the same basename.
  const exact = new Map<string, Material>()
  const suffix = new Map<string, Material | null>()
  for (const item of materials) {
    exact.set(item.path, item)
    const parts = item.path.toLowerCase().split('/')
    for (let i = 0; i < parts.length; i++) {
      const key = parts.slice(i).join('/')
      suffix.set(key, suffix.has(key) ? null : item)
    }
  }
  return (source: Material, path: string) => {
    const dir = source.path.slice(0, source.path.lastIndexOf('/') + 1)
    const names = [path, path + '.md', path + '.canvas']
    for (const name of names) {
      const match = (!name.startsWith('/') && exact.get(normal(dir + name))) || exact.get(normal(name))
      if (match) return match
    }
    for (const name of names) {
      const match = suffix.get(normal(name).toLowerCase())
      if (match !== undefined) return match
    }
  }
}

function documentWith(blocks: Node[]): AtlasDocument {
  return { version: 1, body: schema.node('doc', null, blocks.length ? blocks : [schema.node('paragraph')]).toJSON(),
    appearance: { ...defaults } }
}

function convertCanvas(canvas: Canvas, parse: (source: string) => AtlasDocument,
  resolve: (path: string) => Material | undefined, warn: (message: string) => void) {
  const board: AtlasBoard = { version: 1, cards: [], edges: [] }
  const ids = new Map<string, string>()
  for (const node of canvas.nodes) {
    const { id, x, y, width, height, type, text, file, url, label } = node ?? {}
    if (typeof id !== 'string' || ids.has(id) || typeof x !== 'number' || typeof y !== 'number' ||
        typeof width !== 'number' || typeof height !== 'number' || width < 1 || height < 1 ||
        ![x, y, width, height].every(Number.isFinite)) {
      warn('Пропущена карточка с неверным ID или размером · ' + id)
      continue
    }
    const box = { id: makeId(), x, y, width, height }
    let card: BoardCard | undefined
    if (type === 'text' && typeof text === 'string') card = { ...box, kind: 'text', document: parse(text) }
    if (type === 'link' && safeLink(url) && !url.startsWith('atlas:'))
      card = { ...box, kind: 'text', document: parse('<' + url + '>') }
    if (type === 'group') {
      card = typeof label === 'string' && label ? { ...box, kind: 'text', document: parse(label) } : { ...box, kind: 'rect' }
      warn('Группа «' + (label || id) + '» перенесена отдельной карточкой без группировки.')
    }
    if (type === 'file' && typeof file === 'string') {
      const target = resolve(file)
      if (target?.asset?.kind === 'image')
        card = { ...box, kind: 'image', fileId: target.asset.id, name: target.asset.name }
      else if (target?.asset)
        card = { ...box, kind: 'text', document: documentWith([schema.node('asset', target.asset)]) }
      else if (target?.source !== undefined) card = { ...box, kind: 'link', documentId: target.id }
      else card = { ...box, kind: 'text', document: parse('[[' + file + ']]') }
      if (node.subpath) warn('Для «' + file + '» сохранена ссылка на весь файл.')
    }
    if (!card) {
      warn('Пропущена неподдерживаемая карточка ' + id + ' · ' + type)
      continue
    }
    if (node.color || node.background) warn('Цвета и фон карточек не переносятся.')
    ids.set(id, card.id)
    board.cards.push(card)
  }
  for (const edge of canvas.edges) {
    const from = ids.get(String(edge?.fromNode)), to = ids.get(String(edge?.toNode))
    if (!from || !to || from === to) {
      warn('Пропущена связь без двух доступных карточек · ' + edge?.id)
      continue
    }
    const reverse = edge.fromEnd === 'arrow' && edge.toEnd === 'none'
    if (edge.fromSide || edge.toSide || edge.color || (edge.fromEnd === 'arrow') !== (edge.toEnd === 'none'))
      warn('Оформление и точки крепления связей заменены стандартными стрелками Atlas.')
    board.edges.push({ id: makeId(), from: reverse ? to : from, to: reverse ? from : to,
      label: typeof edge.label === 'string' ? edge.label : '' })
  }
  validateBoard(board)
  return board
}

function dateProperty(yaml: string, names: string) {
  const key = new RegExp('^(?:' + names + ')\\s*:\\s*(.+)$', 'im')
  const value = yaml.match(key)?.[1].trim().replace(/^['"]|['"]$/g, '')
  if (value && /^\d{4}-\d\d-\d\d/.test(value) && Number.isFinite(Date.parse(value)))
    return new Date(value).toISOString()
}

export function previewVault(vault: Vault, selection: Set<string>) {
  const warnings = new Set(vault.skipped)
  const find = lookup(vault.materials)
  const entries: Entry[] = []
  const attachments: Material[] = []
  const folders = new Map<string, string>()
  function title(name: string) {
    if (name.length > 200) warnings.add('Сокращено длинное название «' + name + '».')
    return name.trim().slice(0, 200).replace(/[\uD800-\uDBFF]$/, '') || 'Без названия'
  }
  function folder(path: string): string {
    if (!folders.has(path)) {
      const parentId = path ? folder(path.split('/').slice(0, -1).join('/')) : null
      const id = makeId()
      folders.set(path, id)
      entries.push({ id, parentId, kind: 'folder', title: title(path ? basename(path) : vault.name) })
    }
    return folders.get(path)!
  }
  for (const item of vault.materials) {
    if (!selection.has(item.id)) continue
    const warn = (message: string) => warnings.add(item.path + ' — ' + message)
    const resolve = (raw: string) => {
      if (/^https?:\/\//i.test(raw)) {
        warn('Внешнее изображение сохранено текстом без загрузки.')
        return
      }
      let path = raw.split('#')[0].trim()
      try { path = decodeURIComponent(path) } catch { /* a literal percent in a filename */ }
      const target = path ? find(item, path) : item
      if (!target || !selection.has(target.id)) {
        warn((target === null ? 'Неоднозначная ссылка' : target ? 'Файл не выбран' : 'Не найдена ссылка') + ' «' + raw + '».')
        return
      }
      if (raw.includes('#')) warn('Ссылка «' + raw + '» ведёт на всю страницу.')
      return target
    }
    const base = { id: item.id, title: title(item.title), updatedAt: item.modified,
      parentId: folder(item.path.split('/').slice(0, -1).join('/')) }
    const blocks = (text: string) => obsidianBlocks(text, { modified: base.updatedAt, resolve, warn })
    if (item.canvas) {
      const board = convertCanvas(item.canvas, text => documentWith(blocks(text)), resolve, warn)
      entries.push({ ...base, kind: 'board', board })
    } else if (item.asset) {
      attachments.push(item)
      if (item.asset.kind === 'file') warn('Сохранится вложением без встроенного просмотра.')
      entries.push({ ...base, kind: 'document', document: documentWith([schema.node('asset', item.asset)]) })
    } else {
      const text = item.source!
      const front = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text)
      const yaml = front?.[1] ?? ''
      base.updatedAt = dateProperty(yaml, 'modified|updated|updated_at|изменено|дата изменения') ?? item.modified
      const body = blocks(text.slice(front?.[0].length ?? 0))
      if (yaml) body.push(schema.node('fold', { title: 'Свойства Obsidian' }, [
        schema.node('code_block', { params: 'yaml' }, schema.text(yaml))
      ]))
      entries.push({ ...base, kind: 'document', document: documentWith(body),
        createdAt: dateProperty(yaml, 'created|created_at|date|создано|дата создания') })
    }
  }
  const size = attachments.reduce((sum, item) => sum + 4 * Math.ceil(item.file!.size / 3), 0)
  return { entries, attachments, warnings: [...warnings], tooLarge: size > batchLimit }
}

export function dataUrl(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Не удалось прочитать вложение.'))
    reader.onload = () => resolve(String(reader.result))
    reader.readAsDataURL(file)
  })
}

export async function encodeBatch(preview: ReturnType<typeof previewVault>) {
  const batch: ImportBatch = { entries: preview.entries, files: [] }
  for (const item of preview.attachments) {
    const { id, name } = item.asset!
    batch.files.push({ id, name, data: (await dataUrl(item.file!)).split(',')[1] })
  }
  const body = JSON.stringify(batch)
  if (new Blob([body]).size > batchLimit) throw new Error('Пакет больше 128 МБ. Выбери меньше файлов.')
  return body
}
