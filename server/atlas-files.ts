import { randomUUID } from 'node:crypto'
import express from 'express'
import { uuid } from '../shared/atlas-document.js'
import type { DB } from './database.js'

// Only known binary formats may render inline. Never serve arbitrary HTML or SVG as a page.
function detect(bytes: Buffer) {
  const head = bytes.subarray(0, 12).toString('latin1')
  if (head.startsWith('%PDF-')) return 'application/pdf'
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (/^GIF8[79]a/.test(head)) return 'image/gif'
  if (head.startsWith('RIFF') && head.endsWith('WEBP')) return 'image/webp'
  if (head.slice(4) === 'ftypavif') return 'image/avif'
  return 'application/octet-stream'
}

export function atlasFiles(db: DB) {
  const router = express.Router()
  router.post('/api/atlas/files', express.raw({ type: 'application/octet-stream', limit: Number.MAX_SAFE_INTEGER }), async (req, res) => {
    const { name, image } = req.query
    if (!Buffer.isBuffer(req.body) || typeof name !== 'string' || !name.trim() || /[\0\r\n]/.test(name))
      throw new Error('Проверь файл и его имя.')
    const mime = detect(req.body)
    const kind = mime.startsWith('image/') ? 'image' : mime === 'application/pdf' ? 'pdf' : 'file'
    if (image && kind !== 'image') throw new Error('Выбери изображение PNG, JPEG, GIF, WebP или AVIF.')
    const id = randomUUID()
    await db.query('INSERT INTO atlas_files(id,name,mime,data) VALUES($1,$2,$3,$4)',
      [id, name, mime, req.body.toString('base64')])
    res.status(201).json({ id, name, kind })
  })
  router.get('/api/atlas/files/:id', async (req, res) => {
    const { id } = req.params
    const file = uuid.test(id) && (await db.query('SELECT * FROM atlas_files WHERE id=$1', [id])).rows[0]
    if (!file) { res.status(404).end(); return }
    res.set('X-Content-Type-Options', 'nosniff')
    res.set('Cross-Origin-Resource-Policy', 'same-origin')
    if (file.mime === 'application/octet-stream' || req.query.download) res.attachment(file.name)
    res.type(file.mime).send(Buffer.from(file.data, 'base64'))
  })
  return router
}
