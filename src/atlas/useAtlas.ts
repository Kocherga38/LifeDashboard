import { importType } from '../../shared/atlas-import'
import { useEffect, useRef, useState } from 'react'
import type { AtlasAction, AtlasItem, AtlasState } from '../../shared/atlas'
import type { AtlasBoard } from '../../shared/atlas-board'
import type { AtlasDocument } from '../../shared/atlas-document'
import { api } from '../api'

type Draft = Pick<AtlasItem, 'id' | 'revision' | 'document' | 'board'>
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
  const drafts = useRef(new Map<string, Draft>())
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
      if (held.current || drafts.current.size || writing.current) {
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

  // A board and its linked documents can all be edited before the next flush.
  // Coalesce by page and only advance that page's revision after a response.
  async function saveDraft() {
    setSaveError('')
    try {
      while (drafts.current.size) {
        const sent = drafts.current.values().next().value!
        const result = await send<SaveResult>('/api/atlas/' + sent.id, 'PATCH', sent)
        const current = drafts.current.get(sent.id)!
        if (current === sent) drafts.current.delete(sent.id)
        else current.revision = result.revision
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
    if (!drafts.current.size) return Promise.resolve(true)
    return saving.current ??= saveDraft()
  }

  function edit(item: AtlasItem, content: string, document: AtlasDocument) {
    queue(item, { document }, { content, document })
  }

  function editBoard(item: AtlasItem, board: AtlasBoard) {
    queue(item, { board }, { board })
  }

  function queue(item: AtlasItem, value: Pick<Draft, 'document' | 'board'>, patch: Partial<AtlasItem>) {
    const revision = drafts.current.get(item.id)?.revision ?? item.revision
    drafts.current.set(item.id, { id: item.id, revision, ...value })
    setData(prev => ({
      ...prev!,
      items: prev!.items.map(row => row.id === item.id ? { ...row, ...patch } : row)
    }))
    setDirty(true)
    window.clearTimeout(timer.current)
    if (!saving.current) timer.current = window.setTimeout(flush, 450)
  }

  async function importVault(body: string) {
    if (held.current || writing.current || !(await flush())) throw new Error('Сначала сохрани текущие правки.')
    writing.current = true
    setBusy(true)
    try {
      const result = await api<AtlasState & { createdId: string }>('/api/atlas/import', {
        method: 'POST', headers: { 'Content-Type': importType }, body
      })
      setData(result)
      return result
    } finally {
      writing.current = false
      setBusy(false)
    }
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
    edit, editBoard, change, importVault, flush, leave: async () => !held.current && !writing.current && await flush() && !held.current
  }
}
