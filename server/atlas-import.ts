import { validateBoard } from '../shared/atlas-board.js'
import { plainText, uuid, validateDocument } from '../shared/atlas-document.js'
import { detect, type ImportBatch } from '../shared/atlas-import.js'
import { atlasKinds } from '../shared/atlas.js'
import type { Queryable } from './database.js'

// The caller owns the transaction. Only create a new tree, never attach
// imported children or file references to pre-existing user records.
export async function insertBatch(db: Queryable, batch: ImportBatch) {
  if (!Array.isArray(batch?.entries) || !Array.isArray(batch.files) || batch.entries.length < 2 ||
      batch.entries[0].kind !== 'folder') throw new Error('В импорте нет материалов.')
  const files = new Map<string, string>()
  const folders = new Map<string, number>()
  const documents = new Set(batch.entries.filter(e => e.kind === 'document').map(e => e.id))
  for (const { id, name, data } of batch.files) {
    if (!uuid.test(id) || typeof name !== 'string' || !name.trim() || /[\0\r\n]/.test(name) ||
        typeof data !== 'string' || Buffer.from(data, 'base64').toString('base64') !== data)
      throw new Error('Повреждено вложение при импорте.')
    const mime = detect(Buffer.from(data.slice(0, 16), 'base64'))
    files.set(id, mime)
    await db.query('INSERT INTO atlas_files(id,name,mime,data) VALUES($1,$2,$3,$4)', [id, name, mime, data])
  }
  await db.query('LOCK TABLE atlas_items IN SHARE ROW EXCLUSIVE MODE')
  const root = (await db.query('SELECT COALESCE(max(position),-1)+1 AS n FROM atlas_items WHERE parent_id IS NULL')).rows[0].n
  for (const [index, entry] of batch.entries.entries()) {
    const { id, parentId, kind, title, createdAt, updatedAt, document, board } = entry
    if (!uuid.test(id) || !atlasKinds.includes(kind) || typeof title !== 'string' || !title.trim() ||
        title.length > 200 || (index === 0 ? parentId !== null : !parentId || !folders.has(parentId)) ||
        (kind !== 'document' && document != null) || (kind !== 'board' && board != null))
      throw new Error('Проверь структуру импортируемой папки.')
    const position = parentId ? folders.get(parentId)! : root
    if (parentId) folders.set(parentId, position + 1)
    let content = ''
    if (kind === 'folder') folders.set(id, 0)
    if (kind === 'document') {
      const result = validateDocument(document!)
      if (result.files.some(file => !files.has(file))) throw new Error('Не хватает вложения в «' + title + '».')
      content = plainText(result.body)
    }
    if (kind === 'board') {
      const result = validateBoard(board!)
      if (result.files.some(file => !files.has(file) || (result.images.has(file) && !files.get(file)!.startsWith('image/'))) ||
          result.links.some(link => !documents.has(link))) throw new Error('Проверь ссылки на доске «' + title + '».')
    }
    await db.query(`INSERT INTO atlas_items(id,parent_id,kind,title,position,content,document,board,created_at,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9::timestamptz,now()),COALESCE($10::timestamptz,now()))`,
      [id, parentId, kind, title.trim(), position, content, document, board, createdAt, updatedAt])
  }
  return batch.entries[0].id
}
