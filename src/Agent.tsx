import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import { voiceFile } from './audio'

type Preview = {
  id: string
  text: string
  issues: string[]
  actions: { position: number; summary: string }[]
}
type RecordRow = { id: string; summary: string; created_at: string; undone_at: string | null }
export default function Agent() {
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<Preview>()
  const [selected, setSelected] = useState<number[]>([])
  const [history, setHistory] = useState<RecordRow[]>([])
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [recording, setRecording] = useState(false)
  const recorder = useRef<MediaRecorder | null>(null)
  const mounted = useRef(false)
  const token = useRef('')
  async function request<T>(path: string, data?: unknown): Promise<T> {
    if (!token.current)
      token.current = (
        await api<{ token: string }>('/api/agent/session', {
          method: 'POST',
          headers: { 'X-Trellis-Agent': 'browser' }
        })
      ).token
    const audio = data instanceof Blob
    return api<T>('/api/agent/' + path, {
      method: data ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + token.current,
        ...(data ? { 'Content-Type': audio ? 'audio/wav' : 'application/json' } : {})
      },
      body: audio ? data : JSON.stringify(data)
    })
  }
  const refresh = async () => setHistory(await request<RecordRow[]>('history'))
  useEffect(() => {
    mounted.current = true
    void refresh().catch((e) => setError(e.message))
    return () => {
      mounted.current = false
      const mic = recorder.current
      if (mic) {
        mic.onstop = null
        if (mic.state !== 'inactive') mic.stop()
        mic.stream.getTracks().forEach((t) => t.stop())
      }
    }
  }, [])
  async function run(work: () => Promise<void>) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await work()
    } catch (e) {
      token.current = ''
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  function discard() {
    if (preview)
      void api('/api/agent/preview/' + preview.id, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer ' + token.current }
      }).catch(() => {})
    setPreview(undefined)
  }
  function analyze(audio?: Blob) {
    void run(async () => {
      discard()
      const result = await request<Preview>('preview', audio ? await voiceFile(audio) : { text })
      setPreview(result)
      setText(result.text)
      setSelected(result.actions.map((a) => a.position))
    })
  }
  function record() {
    if (recording) {
      recorder.current?.stop()
      return
    }
    void run(async () => {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
        throw new Error('Микрофон недоступен. Выбери аудиофайл.')
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const stop = () => stream.getTracks().forEach((t) => t.stop())
      if (!mounted.current) {
        stop()
        return
      }
      try {
        const mic = new MediaRecorder(stream)
        recorder.current = mic
        const parts: Blob[] = []
        mic.ondataavailable = (e) => parts.push(e.data)
        mic.onstop = () => {
          stop()
          setRecording(false)
          if (mounted.current) analyze(new Blob(parts, { type: mic.mimeType }))
        }
        mic.start()
        setRecording(true)
        discard()
        window.setTimeout(() => {
          if (mic.state === 'recording') mic.stop()
        }, 179000)
      } catch (e) {
        stop()
        throw e
      }
    })
  }
  function confirmActions() {
    if (
      !preview ||
      !selected.length ||
      !confirm('Записать выбранные действия в Trellis? Проверь суммы и даты.')
    )
      return
    void run(async () => {
      const saved = await request<RecordRow[]>('confirm', {
        id: preview.id,
        positions: selected,
        confirmed: true
      })
      setNotice('Записано · ' + saved.length + '\n' + saved.map((s) => s.summary).join('\n'))
      setPreview(undefined)
      setText('')
      await refresh()
    })
  }
  function undo(row: RecordRow) {
    if (!confirm('Отменить действие?\n' + row.summary)) return
    void run(async () => {
      await request(row.id + '/undo', { confirmed: true })
      setNotice('Отменено · ' + row.summary)
      await refresh()
    })
  }
  return (
    <main>
      <header>
        <div>
          <p className="eyebrow">ЛОКАЛЬНЫЙ ВВОД</p>
          <h1>Ассистент</h1>
          <p className="muted">Расскажи о дне. Перед записью проверь каждое действие.</p>
        </div>
      </header>
      <section className="card feature-panel">
        <label>
          Сообщение
          <textarea
            rows={5}
            maxLength={5000}
            disabled={busy || recording}
            value={text}
            placeholder="Сегодня вешу 73,4 кг. Потратил 600 рублей на продукты…"
            onChange={(e) => {
              setText(e.target.value)
              discard()
            }}
          />
        </label>
        <div className="form-actions">
          <button disabled={busy || recording || !text.trim()} onClick={() => analyze()}>
            Разобрать текст
          </button>
          <button className="secondary" disabled={busy} onClick={record}>
            {recording ? 'Остановить и разобрать' : 'Записать голос'}
          </button>
        </div>
        <label>
          Или выбери аудио до 3 минут
          <input
            type="file"
            accept="audio/*"
            disabled={busy || recording}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) analyze(file)
            }}
          />
        </label>
        <small>
          Нужна локальная модель, для голоса также Whisper. Аудио и текст запроса Trellis не
          сохраняет в базе. Подтверждённые записи попадают в историю и резервную копию.
        </small>
        {busy && <p role="status">Обрабатываю…</p>}
        {error && (
          <p className="message error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="positive" role="status" style={{ whiteSpace: 'pre-line' }}>
            {notice}
          </p>
        )}
        {preview && (
          <>
            <h2>Проверь перед записью</h2>
            {preview.issues.map((issue, i) => (
              <p key={i} className="forecast-obligation">
                {issue}
              </p>
            ))}
            {preview.actions.map(({ position, summary }) => (
              <label key={position} className="agent-choice">
                <input
                  type="checkbox"
                  checked={selected.includes(position)}
                  disabled={busy}
                  onChange={(e) =>
                    setSelected(
                      e.target.checked
                        ? [...selected, position]
                        : selected.filter((i) => i !== position)
                    )
                  }
                />
                {summary}
              </label>
            ))}
            <small>
              Сними лишние галочки или поправь сообщение и повтори разбор. Предпросмотр действует 10
              минут.
            </small>
            <div className="form-actions">
              <button disabled={busy || !selected.length} onClick={confirmActions}>
                Подтвердить · {selected.length}
              </button>
              <button className="secondary" disabled={busy} onClick={discard}>
                Отмена
              </button>
            </div>
          </>
        )}
      </section>
      <section className="card feature-panel">
        <h2>Последние действия</h2>
        <small>
          Правки доступны в соответствующем разделе. Отменять здесь можно только неизменённые
          записи.
        </small>
        {!history.length && <p className="muted">Сохранённых действий пока нет.</p>}
        {history.map((h) => (
          <div className="feature-row" key={h.id}>
            <span>
              {h.summary}
              <br />
              <small>{new Date(h.created_at).toLocaleString('ru-RU')}</small>
            </span>
            {h.undone_at ? (
              <small>Отменено</small>
            ) : (
              <button className="secondary" disabled={busy || recording} onClick={() => undo(h)}>
                Отменить
              </button>
            )}
          </div>
        ))}
      </section>
    </main>
  )
}
