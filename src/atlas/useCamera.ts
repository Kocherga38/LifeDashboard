import { useEffect, useRef, useState } from 'react'
import { origin, zoomAt } from './geometry'
import type { Point } from '../../shared/atlas-board'

type Gesture = Event & { scale: number; clientX: number; clientY: number }

export function useCamera() {
  const stage = useRef<HTMLDivElement>(null)
  const [camera, setCamera] = useState(origin)

  function local(event?: { clientX: number; clientY: number }): Point {
    const box = stage.current!.getBoundingClientRect()
    return event && Number.isFinite(event.clientX)
      ? { x: event.clientX - box.left, y: event.clientY - box.top }
      : { x: box.width / 2, y: box.height / 2 }
  }

  useEffect(() => {
    const element = stage.current!
    let scale = 0
    function wheel(event: WheelEvent) {
      if ((event.target as Element).closest('dialog,[popover]')) return
      const { deltaX, deltaY, ctrlKey, metaKey } = event
      if (ctrlKey || metaKey) {
        event.preventDefault()
        const point = local(event)
        if (!scale) setCamera(c => zoomAt(c, point, c.zoom * Math.exp(-deltaY * .01)))
        return
      }
      // Leave vertical scrolling to long documents until their scroll boundary.
      const scroll = (event.target as Element).closest('.doc-scroll,textarea')
      if (scroll && Math.abs(deltaY) > Math.abs(deltaX) &&
          (deltaY < 0 ? scroll.scrollTop > 0 : scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 1)) return
      event.preventDefault()
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1
      setCamera(c => ({ ...c, x: c.x - deltaX * unit, y: c.y - deltaY * unit }))
    }
    // Safari sends GestureEvents for trackpad pinch instead of ctrl+wheel.
    function pinch(event: Event) {
      event.preventDefault()
      const gesture = event as Gesture
      if (event.type === 'gesturestart') scale = 1
      else if (event.type === 'gestureend') scale = 0
      else if (scale && gesture.scale > 0) {
        const factor = gesture.scale / scale
        scale = gesture.scale
        const point = local(gesture)
        setCamera(c => zoomAt(c, point, c.zoom * factor))
      }
    }
    const names = ['gesturestart', 'gesturechange', 'gestureend']
    for (const name of names) element.addEventListener(name, pinch, { passive: false })
    element.addEventListener('wheel', wheel, { passive: false })
    return () => {
      for (const name of names) element.removeEventListener(name, pinch)
      element.removeEventListener('wheel', wheel)
    }
  }, [])

  return { stage, camera, setCamera, local }
}
