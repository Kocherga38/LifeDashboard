import { useEffect, useRef, useState } from 'react'
import type { AtlasAction, AtlasItem, AtlasState } from '../../shared/atlas'
import type { AtlasDocument } from '../../shared/atlas-document'
import { api } from '../api'

type Draft = Pick<AtlasItem, 'id' | 'revision' | 'document'>
type SaveResult = Pick<AtlasItem, 'revision' | 'updatedAt'>

function send<T>(path: string, method: string, body: unknown) {
  return api<T>(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

export function useAtlas() {
  const [data, setData] = useState<AtlasState>()
  const [attempt, setAttempt] = useState(0)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [failure, setFailure] = useState<{ message: string; action: AtlasAction }>()
  const held = useRef(false)
  const writing = useRef(false)
  const draft = useRef<Draft | null>(null)
  const saving = useRef<Promise<boolean> | null>(null)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => {
    const controller = new AbortController()
    setLoadError('')
    api<AtlasState>('/api/atlas', { signal: controller.signal }).then(setData).catch(error => {
      if (!controller.signal.aborted) setLoadError(error.message)
    })
    return () => controller.abort()
  }, [attempt])

  useEffect(() => {
    function warn(event: BeforeUnloadEvent) {
      if (held.current || draft.current || writing.current) {
        event.preventDefault()
        event.returnValue = true
      }
    }
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('beforeunload', warn)
      window.clearTimeout(timer.current)
    }
  }, [])

  // Only one document can be active. A switch, close or structural change waits for
  // all its edits, including text typed while the previous request was in flight.
  async function saveDraft() {
    setSaveError('')
    try {
      while (draft.current) {
        const sent = draft.current
        const result = await send<SaveResult>('/api/atlas/' + sent.id, 'PATCH', sent)
        if (draft.current === sent) draft.current = null
        else draft.current.revision = result.revision
        setData(prev => ({
          ...prev!,
          items: prev!.items.map(item => item.id === sent.id ? { ...item, ...result } : item)
        }))
      }
      setDirty(false)
      return true
    } catch (error) {
      setSaveError((error as Error).message)
      return false
    } finally { saving.current = null }
  }

  function flush() {
    window.clearTimeout(timer.current)
    if (!draft.current) return Promise.resolve(true)
    return saving.current ??= saveDraft()
  }

  function edit(item: AtlasItem, content: string, document: AtlasDocument) {
    draft.current = { id: item.id, revision: draft.current?.revision ?? item.revision, document }
    setData(prev => ({
      ...prev!,
      items: prev!.items.map(row => row.id === item.id ? { ...row, content, document } : row)
    }))
    setDirty(true)
    window.clearTimeout(timer.current)
    if (!saving.current) timer.current = window.setTimeout(flush, 450)
  }

  async function change(action: AtlasAction) {
    if (held.current || writing.current) return
    writing.current = true
    setBusy(true)
    setFailure(undefined)
    try {
      if (!(await flush())) return
      const result = await send<AtlasState & { createdId?: string }>('/api/atlas', 'POST', action)
      setData(result)
      return result
    } catch (error) {
      setFailure({ message: (error as Error).message, action })
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  return {
    data, loadError, reload: () => setAttempt(n => n + 1),
    busy, dirty, saveError, failure, dismissError: () => setFailure(undefined),
    hold: (value: boolean) => { held.current = value },
    edit, change, flush, leave: async () => !held.current && !writing.current && await flush() && !held.current
  }
}
