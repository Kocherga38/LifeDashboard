import type { NodeViewConstructor } from 'prosemirror-view'
import { api } from '../api'

export type Asset = { id: string; name: string; kind: 'pdf' | 'image' | 'file' }
export const fileUrl = (id: string) => '/api/atlas/files/' + encodeURIComponent(id)

export function upload(file: File, image: boolean) {
  return api<Asset>('/api/atlas/files?name=' + encodeURIComponent(file.name) + (image ? '&image=1' : ''), {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file
  })
}

export function assetView(preview: (asset: Asset) => void): NodeViewConstructor {
  return (node, view, getPos) => {
    const asset = node.attrs as Asset
    const dom = document.createElement('div')
    dom.className = 'doc-asset'
    dom.contentEditable = 'false'
    function button(label: string, style: string) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'mini ' + style
      b.title = label
      b.setAttribute('aria-label', label)
      dom.append(b)
      return b
    }
    if (asset.kind === 'image') {
      dom.classList.add('doc-image')
      dom.style.width = node.attrs.width + '%'
      const image = new Image()
      image.src = fileUrl(asset.id)
      image.alt = asset.name
      image.draggable = false
      const zoom = button('Открыть изображение', 'doc-zoom')
      zoom.append(image)
      zoom.onclick = () => preview(asset)
      const resize = button('Изменить размер', 'doc-resize doc-edit-only')
      resize.onpointerdown = event => {
        if (!view.editable) return
        event.preventDefault()
        resize.setPointerCapture(event.pointerId)
        const left = dom.getBoundingClientRect().left
        const width = dom.parentElement!.getBoundingClientRect().width
        const original = dom.style.width
        let percent = node.attrs.width
        resize.onpointermove = move => {
          percent = Math.max(10, Math.min(100, Math.round(100 * (move.clientX - left) / width)))
          dom.style.width = percent + '%'
        }
        resize.onpointercancel = () => { resize.onpointermove = null; dom.style.width = original }
        resize.onpointerup = () => {
          resize.onpointermove = null
          const pos = getPos()
          if (pos !== undefined) view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, width: percent }))
        }
      }
    } else {
      const label = document.createElement('span')
      label.textContent = asset.name
      dom.append(label)
      if (asset.kind === 'pdf') {
        const pdf = button('Открыть PDF', 'doc-pdf')
        pdf.textContent = 'Смотреть PDF'
        pdf.onclick = () => preview(asset)
      }
      const download = document.createElement('a')
      download.href = fileUrl(asset.id) + '?download=1'
      download.download = asset.name
      download.textContent = 'Скачать'
      dom.append(download)
    }
    const remove = button('Убрать вложение', 'doc-remove doc-edit-only')
    remove.textContent = '×'
    remove.onclick = () => {
      const pos = getPos()
      if (view.editable && pos !== undefined) view.dispatch(view.state.tr.delete(pos, pos + node.nodeSize))
    }
    return { dom, stopEvent: () => true, ignoreMutation: () => true }
  }
}

export const foldView: NodeViewConstructor = (node, view, getPos) => {
  const dom = document.createElement('details')
  dom.open = true
  const summary = document.createElement('summary')
  summary.contentEditable = 'false'
  summary.textContent = node.attrs.title
  const edit = document.createElement('button')
  edit.className = 'mini doc-edit-only'
  edit.textContent = '✎'
  edit.title = 'Изменить подпись'
  edit.onclick = event => {
    event.preventDefault()
    const title = window.prompt('Подпись блока', node.attrs.title)?.trim()
    const pos = getPos()
    if (title && pos !== undefined) view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { title }))
  }
  summary.append(edit)
  const contentDOM = document.createElement('div')
  contentDOM.className = 'doc-fold-body'
  dom.append(summary, contentDOM)
  return {
    dom, contentDOM,
    stopEvent: event => summary.contains(event.target as globalThis.Node),
    ignoreMutation: mutation => mutation.target === dom && mutation.type === 'attributes'
  }
}
