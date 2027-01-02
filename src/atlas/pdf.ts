import pdfMake from 'pdfmake/build/pdfmake'
import fonts from 'pdfmake/build/vfs_fonts'
import type { Content, ContentText, TableCell } from 'pdfmake/interfaces'
import type { Node } from 'prosemirror-model'
import type { AtlasItem } from '../../shared/atlas'
import { flattenTasks } from '../../shared/atlas-tasks'
import { body, taskDetails } from './export'
import { fileUrl } from './assets'

pdfMake.addVirtualFileSystem(fonts)
const green = '#23593e'
const muted = '#536b60'

async function picture(id: string) {
  const img = new Image()
  img.src = fileUrl(id)
  try { await img.decode() } catch { throw new Error('Не удалось прочитать изображение для PDF.') }
  // Rasterize local files to support WebP, GIF and AVIF as well as JPEG and PNG.
  const scale = Math.min(1, 1800 / Math.max(img.naturalWidth, img.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
  canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL()
}

function inline(node: Node) {
  const result: ContentText = { text: node.text ?? '\n' }
  for (const mark of node.marks) {
    switch (mark.type.name) {
      case 'strong': result.bold = true; break
      case 'em': result.italics = true; break
      case 'strike': result.decoration = 'lineThrough'; break
      case 'underline': result.decoration = 'underline'; break
      case 'highlight': result.background = mark.attrs.color; break
      case 'ink': result.color = mark.attrs.color; break
      case 'link':
        result.color = green
        result.decoration = 'underline'
        if (!mark.attrs.href.startsWith('atlas:')) result.link = mark.attrs.href
        break
    }
  }
  return result
}

function block(node: Node, width: number): Content {
  const children = node.content.content
  const stack = (size = width) => children.map(child => block(child, size))
  switch (node.type.name) {
    case 'heading':
      return { text: children.map(inline), fontSize: [0, 19, 16, 13][node.attrs.level],
        bold: true, color: green, margin: [0, 9, 0, 6] }
    case 'paragraph':
    case 'code_block':
      return { text: children.length ? children.map(inline) : ' ', margin: [0, 0, 0, 7] }
    case 'horizontal_rule':
      return { canvas: [{ type: 'line', x1: 0, y1: 0, x2: width, y2: 0, lineColor: '#b7cfc0' }], margin: [0, 6, 0, 10] }
    case 'asset':
      return node.attrs.kind === 'image'
        ? { image: node.attrs.id, fit: [width * node.attrs.width / 100, 440], margin: [0, 4, 0, 12] }
        : { text: 'Вложение · ' + node.attrs.name, color: muted, margin: [0, 4, 0, 8] }
    case 'checklist':
      return flattenTasks(node.attrs.items).map(({ task, depth }): Content => {
        const details = [task.description, taskDetails(task, true)].filter(Boolean).join('\n')
        const left = Math.min(width / 3, 16 * depth)
        return { stack: [
          { text: [{ text: task.completedAt ? '[x]   ' : '[ ]   ', bold: true, color: green }, task.title] },
          ...(details ? [{ text: details, fontSize: 9, color: muted, marginLeft: 21 }] : [])
        ], margin: [left, 2, 0, 6] }
      })
    case 'fold':
      return { stack: [{ text: node.attrs.title, color: green, bold: true, marginBottom: 5 }, ...stack()] }
    case 'blockquote':
      return { stack: stack(width - 14), marginLeft: 14, color: muted, italics: true }
    case 'bullet_list': return { ul: stack(width - 20) }
    case 'ordered_list': return { ol: stack(width - 24), start: node.attrs.order }
    case 'table': {
      const count = node.firstChild!.childCount
      const rows = children.map(row => row.content.content.map((cell): TableCell =>
        ({ stack: [block(cell, Math.max(10, width / count - 10))], bold: cell.type.name === 'table_header' })))
      return { table: { body: rows, widths: Array(count).fill('*') }, layout: 'lightHorizontalLines', marginBottom: 10 }
    }
    default: return { stack: stack() }
  }
}

export async function pdf(item: AtlasItem) {
  const doc = body(item)
  const cover = item.document?.appearance.cover
  const ids = new Set<string>()
  if (cover) ids.add(cover)
  doc.descendants(node => {
    if (node.type.name === 'asset' && node.attrs.kind === 'image') ids.add(node.attrs.id)
  })
  const images: Record<string, string> = {}
  for (const id of ids) images[id] = await picture(id)
  const content: Content[] = []
  if (cover) content.push({ image: cover, fit: [499, 156], marginBottom: 16 })
  content.push({ text: item.title, bold: true, fontSize: 26, color: green, marginBottom: 16 }, block(doc, 499))
  return pdfMake.createPdf({
    info: { title: item.title, creator: 'Trellis Atlas' }, pageSize: 'A4', pageMargins: [48, 48, 48, 54],
    defaultStyle: { font: 'Roboto', fontSize: 11, lineHeight: 1.28, color: '#162b21' },
    footer: (n, total) => ({ text: 'Atlas      ' + n + ' / ' + total, alignment: 'right', marginRight: 48, color: muted, fontSize: 9 }),
    content, images
  }).getBlob()
}
