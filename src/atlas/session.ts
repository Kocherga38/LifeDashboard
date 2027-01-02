import { useLayoutEffect, useRef } from 'react'
import type { AtlasTree } from './tree'
import type { Camera } from './geometry'

const prefix = 'trellis.atlas.v1.'
export const summary = 'all-tasks'

// A private browser or a full storage quota must never block editing.
export function remember(key: string, value: unknown) {
  try { localStorage.setItem(prefix + key, JSON.stringify(value)) } catch { /* optional */ }
}

function read(key: string) {
  try { return JSON.parse(localStorage.getItem(prefix + key) ?? 'null') } catch { return null }
}

export function resumeAtlas() {
  return read('open') === true
}

export function restoreTabs(tree: AtlasTree) {
  const saved = read('tabs')
  const ids = (list: unknown): string[] => Array.isArray(list) ? [...new Set(list)] : []
  const tabs = ids(saved?.tabs).filter(id => id === summary ||
    (tree.byId.has(id) && tree.byId.get(id)!.kind !== 'folder'))
  const expanded = new Set(ids(saved?.expanded).filter(id => tree.byId.get(id)?.kind === 'folder'))
  return {
    tabs, expanded, collapsed: saved?.collapsed === true, focus: !!tabs.length && saved?.focus === true,
    activeId: tabs.includes(saved?.activeId) ? saved.activeId as string : tabs.at(-1)
  }
}

export function restoreCamera(id: string): Camera | undefined {
  const camera = read('board.' + id)
  if (camera && [camera.x, camera.y, camera.zoom].every(Number.isFinite) &&
      camera.zoom >= .05 && camera.zoom <= 3) return camera
}

export function useScroll(id?: string, targeting = false) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element || !id) return
    const key = 'scroll.' + id
    const top = read(key)
    let pending = !targeting && Number.isFinite(top) && top > 0
    // Images and checklist portals may change the document height after mount.
    function restore() {
      if (pending) element!.scrollTop = top
    }
    function stop() { pending = false }
    function save() { remember(key, element!.scrollTop) }
    const frame = requestAnimationFrame(restore)
    element.addEventListener('load', restore, true)
    element.addEventListener('scroll', save)
    const inputs = ['wheel', 'pointerdown', 'keydown', 'touchstart']
    inputs.forEach(name => element.addEventListener(name, stop))
    return () => {
      cancelAnimationFrame(frame)
      element.removeEventListener('load', restore, true)
      element.removeEventListener('scroll', save)
      inputs.forEach(name => element.removeEventListener(name, stop))
    }
  }, [id, targeting])
  return ref
}
