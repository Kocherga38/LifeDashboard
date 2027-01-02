import type { Box, Point } from '../../shared/atlas-board'

export type Camera = Point & { zoom: number }
export const origin: Camera = { x: 0, y: 0, zoom: 1 }

export function toWorld(camera: Camera, point: Point): Point {
  return { x: (point.x - camera.x) / camera.zoom, y: (point.y - camera.y) / camera.zoom }
}

export function zoomAt(camera: Camera, point: Point, value: number): Camera {
  const zoom = Math.min(3, Math.max(.05, value))
  const world = toWorld(camera, point)
  return { x: point.x - world.x * zoom, y: point.y - world.y * zoom, zoom }
}

export function center(box: Box) {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

export function fit(boxes: Box[], width: number, height: number): Camera {
  if (!boxes.length) return origin
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const box of boxes) {
    left = Math.min(left, box.x)
    top = Math.min(top, box.y)
    right = Math.max(right, box.x + box.width)
    bottom = Math.max(bottom, box.y + box.height)
  }
  const zoom = Math.max(.05, Math.min(1, (width - 72) / (right - left), (height - 92) / (bottom - top)))
  return { zoom, x: (width - (right + left) * zoom) / 2, y: (height - 32 - (bottom + top) * zoom) / 2 }
}

// Intersect the line between centres with each perimeter. For overlapping
// objects use an arc above both, so a connection remains reachable.
export function arrow(from: Box, to: Box) {
  const a = center(from), b = center(to)
  const dx = b.x - a.x, dy = b.y - a.y
  function radius(box: Box) {
    return .5 / Math.max(Math.abs(dx) / box.width, Math.abs(dy) / box.height)
  }
  const start = radius(from), end = radius(to)
  if (!Number.isFinite(start) || (1 - start - end) * Math.hypot(dx, dy) < 88) {
    if (Math.abs(dx) < Math.abs(dy)) {
      const right = Math.max(from.x + from.width, to.x + to.width) + 108
      const x = from.x + from.width, u = to.x + to.width + 3
      return {
        path: `M${x} ${a.y} C${right} ${a.y} ${right} ${b.y} ${u} ${b.y}`,
        label: { x: (x + u) / 8 + right * .75, y: (a.y + b.y) / 2 }
      }
    }
    const sign = dx < 0 ? -1 : 1
    const x = a.x - sign * from.width / 6, u = b.x + sign * to.width / 6
    const top = Math.min(from.y, to.y) - 78
    return {
      path: `M${x} ${from.y} C${x} ${top} ${u} ${top} ${u} ${to.y - 3}`,
      label: { x: (x + u) / 2, y: (from.y + to.y - 3) / 8 + top * .75 }
    }
  }
  const x = a.x + dx * start, y = a.y + dy * start
  const gap = 3 / Math.hypot(dx, dy)
  const u = b.x - dx * (end + gap), v = b.y - dy * (end + gap)
  return { path: `M${x} ${y} L${u} ${v}`, label: { x: (x + u) / 2, y: (y + v) / 2 } }
}
