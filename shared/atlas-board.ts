import { uuid, validateDocument } from './atlas-document.js'
import type { AtlasDocument } from './atlas-document.js'

export type Point = { x: number; y: number }
export type Box = Point & { width: number; height: number }
export type BoardCard = Box & { id: string } & (
  | { kind: 'text'; document: AtlasDocument }
  | { kind: 'link'; documentId: string }
  | { kind: 'image'; fileId: string; name: string }
  | { kind: 'rect' }
)
export type BoardEdge = { id: string; from: string; to: string; label: string }
export type AtlasBoard = { version: 1; cards: BoardCard[]; edges: BoardEdge[] }
export const emptyBoard: AtlasBoard = { version: 1, cards: [], edges: [] }

export function setCardDocument(board: AtlasBoard, id: string, document: AtlasDocument): AtlasBoard {
  return { ...board, cards: board.cards.map(card =>
    card.id === id && card.kind === 'text' ? { ...card, document } : card) }
}

export function removeCard(board: AtlasBoard, id: string): AtlasBoard {
  return {
    ...board, cards: board.cards.filter(card => card.id !== id),
    edges: board.edges.filter(edge => edge.from !== id && edge.to !== id)
  }
}

export function validateBoard(board: AtlasBoard) {
  if (board?.version !== 1 || !Array.isArray(board.cards) || !Array.isArray(board.edges))
    throw new Error('Проверь структуру доски.')
  const cards = new Set<string>()
  const edges = new Set<string>()
  const files = new Set<string>()
  const images = new Set<string>()
  const links = new Set<string>()
  const validId = (id: string) => typeof id === 'string' && uuid.test(id)
  for (const card of board.cards) {
    if (!card || !validId(card.id) || cards.has(card.id) ||
        ![card.x, card.y, card.width, card.height].every(Number.isFinite) ||
        card.width < 1 || card.height < 1 ||
        (card.kind !== 'text' && 'document' in card))
      throw new Error('Проверь карточки и их размеры.')
    cards.add(card.id)
    switch (card.kind) {
      case 'text':
        for (const file of validateDocument(card.document).files) files.add(file)
        break
      case 'link':
        if (!validId(card.documentId)) throw new Error('Проверь ссылку на документ.')
        links.add(card.documentId)
        break
      case 'image':
        if (!validId(card.fileId) || typeof card.name !== 'string' || !card.name.trim())
          throw new Error('Проверь изображение на доске.')
        files.add(card.fileId)
        images.add(card.fileId)
        break
      case 'rect': break
      default: throw new Error('Неизвестный тип карточки.')
    }
  }
  for (const edge of board.edges) {
    if (!edge || !validId(edge.id) || edges.has(edge.id) || cards.has(edge.id) ||
        !cards.has(edge.from) || !cards.has(edge.to) || edge.from === edge.to || typeof edge.label !== 'string')
      throw new Error('Проверь стрелки на доске.')
    edges.add(edge.id)
  }
  return { files: [...files], images, links: [...links] }
}
