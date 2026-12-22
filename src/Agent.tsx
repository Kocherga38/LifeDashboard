import { Mic, Send, Paperclip, ShieldCheck } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import { voiceFile } from './audio'

import { agentProgressType, type AgentPreview, type AgentStage, type DiagnosticEntry } from '../shared/agent-progress'
import { beginProgress, advanceProgress, finishProgress, readAgentPreview, type RunProgress, type Step } from './agent-progress'
import { AgentDiagnostics } from './AgentDiagnostics'
import { RecordingPanel, ProgressPanel, type CaptureState } from './AgentActivity'
import { createVoiceAudioContext, startVoiceRecording, waveformBars } from './voice-recorder'
import './agent.css'

type RecordRow = { id: string; summary: string; created_at: string; undone_at: string | null }
export default function Agent() {
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<AgentPreview>()
  const [selected, setSelected] = useState<number[]>([])
  const [history, setHistory] = useState<RecordRow[]>([])
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [capture, setCapture] = useState<CaptureState>()
  const [openingMic, setOpeningMic] = useState(false)
  const [progress, setProgress] = useState<RunProgress>()
  const [diagnostics, setDiagnostics] = useState<DiagnosticEntry[]>([])
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
  const busyRef = useRef(false)
  const recorder = useRef<ReturnType<typeof startVoiceRecording> | null>(null)
  const pendingMeter = useRef<AudioContext | undefined>(undefined)
  const processing = useRef<AbortController | null>(null)
  const mounted = useRef(false)
  const token = useRef('')
  const recording = capture !== undefined
  async function getToken() {
    if (!token.current)
      token.current = (
        await api<{ token: string }>('/api/agent/session', {
          method: 'POST',
          headers: { 'X-Trellis-Agent': 'browser' }
        })
      ).token
    return token.current
  }
  async function request<T>(path: string, data?: unknown): Promise<T> {
    return api<T>('/api/agent/' + path, {
      method: data ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + await getToken(),
        ...(data ? { 'Content-Type': 'application/json' } : {})
      },
      body: JSON.stringify(data)
    })
  }
  const refresh = async () => setHistory(await request<RecordRow[]>('history'))
  useEffect(() => {
    mounted.current = true
    void refresh().catch((e) => setError(e.message))
    return () => {
      mounted.current = false
      recorder.current?.cancel()
      void pendingMeter.current?.close().catch(() => {})
      pendingMeter.current = undefined
      processing.current?.abort()
    }
  }, [])
  async function run(work: () => Promise<void>) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await work()
    } catch (e) {
      token.current = ''
      if (mounted.current) setError((e as Error).message)
    } finally {
      busyRef.current = false
      if (mounted.current) setBusy(false)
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
      const controller = new AbortController()
      processing.current = controller
      const { signal } = controller
      setProgress(beginProgress(!!audio))
      setDiagnostics([])
      setDiagnosticsOpen(false)
      const append = (entry: DiagnosticEntry) => {
        if (mounted.current) setDiagnostics(previous => [...previous, entry].slice(-150))
      }
      const browserLog = (message: string, detail?: string, level: DiagnosticEntry['level'] = 'info') =>
        append({ at: new Date().toISOString(), source: 'browser', level, message, detail })
      const started = Date.now()
      browserLog(audio ? 'Получено аудио' : 'Начат текстовый разбор',
        audio ? (audio.type || 'неизвестный формат') + ' · ' + audio.size + ' байт' : text.length + ' символов')
      const advance = (stage: Step, transcript?: string) => {
        if (!mounted.current || signal.aborted) return
        setProgress(p => p ? advanceProgress(p, stage, transcript) : p)
        if (transcript !== undefined) setText(transcript)
      }
      try {
        const body = audio ? await voiceFile(audio) : JSON.stringify({ text })
        if (audio && body instanceof Blob) browserLog('Аудио преобразовано в WAV', body.size + ' байт')
        signal.throwIfAborted()
        advance('sending')
        browserLog('Подключение к локальному Trellis')
        const authorization = await getToken()
        signal.throwIfAborted()
        const response = await fetch('/api/agent/preview', {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + authorization,
            Accept: agentProgressType,
            'X-Trellis-Diagnostics': '1',
            'Content-Type': audio ? 'audio/wav' : 'application/json'
          },
          body,
          signal
        })
        browserLog('Trellis: HTTP ' + response.status, undefined, response.ok ? 'info' : 'error')
        const result = await readAgentPreview(response, (stage: AgentStage, transcript) => advance(stage, transcript), append)
        signal.throwIfAborted()
        if (!mounted.current) return
        setPreview(result)
        setText(result.text)
        setSelected(result.actions.map((a) => a.position))
        browserLog('Результат получен', 'Всего: ' + ((Date.now() - started) / 1000).toFixed(2) + ' с')
        if (result.issues.length) setDiagnosticsOpen(true)
        setProgress(p => p ? finishProgress(p, 'done') : p)
      } catch (error) {
        if (!mounted.current) return
        const outcome = signal.aborted ? 'cancelled' : 'error'
        browserLog(signal.aborted ? 'Разбор отменён' : 'Разбор прерван',
          error instanceof Error ? error.name + ': ' + error.message : String(error), signal.aborted ? 'warn' : 'error')
        if (!signal.aborted) setDiagnosticsOpen(true)
        setProgress(p => p ? finishProgress(p, outcome) : p)
        if (!signal.aborted) throw error
      } finally {
        if (processing.current === controller) processing.current = null
      }
    })
  }
  function record() {
    if (recorder.current || busyRef.current) return
    void run(async () => {
      setOpeningMic(true)
      const meter = createVoiceAudioContext()
      pendingMeter.current = meter
      try {
        if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
          throw new Error('Микрофон недоступен. Выбери аудиофайл.')
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        if (!mounted.current) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        try {
          setProgress(undefined)
          discard()
          recorder.current = startVoiceRecording(stream, {
            onSample: (elapsed, level) => setCapture(previous => ({
              elapsed,
              available: level !== null,
              levels: [...(previous?.levels ?? Array<number>(waveformBars).fill(0)).slice(1), level ?? 0]
            })),
            onFinish: (audio, error) => {
              recorder.current = null
              if (!mounted.current) return
              setCapture(undefined)
              if (error) setError(error)
              if (audio) analyze(audio)
            }
          }, meter)
          pendingMeter.current = undefined
        } catch (error) {
          stream.getTracks().forEach((t) => t.stop())
          throw error
        }
      } finally {
        if (pendingMeter.current === meter) {
          void meter?.close().catch(() => {})
          pendingMeter.current = undefined
        }
        if (mounted.current) setOpeningMic(false)
      }
    })
  }
  function cancelAnalysis() {
    processing.current?.abort()
    setProgress(p => p ? finishProgress(p, 'cancelled') : p)
  }
  function finishVoice() {
    setCapture(p => p ? { ...p, sending: true } : p)
    recorder.current?.send()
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
      setProgress(undefined)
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
    <main className="assistant-view">
      <header>
        <div>
          <p className="eyebrow">ЛОКАЛЬНЫЙ ВВОД</p>
          <h1>Ассистент</h1>
          <p className="muted">Расскажи о дне. Перед записью проверь каждое действие.</p>
        </div>
      </header>
      <section className="card feature-panel assistant-input">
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
              setProgress(undefined)
              discard()
            }}
          />
        </label>
        {capture ? (
          <RecordingPanel capture={capture} onSend={finishVoice} onCancel={() => recorder.current?.cancel()} />
        ) : (
          <div className="form-actions assistant-controls">
            <button disabled={busy || !text.trim()} onClick={() => analyze()}>
              <Send size={16}/>Разобрать текст
            </button>
            <button className="secondary" disabled={busy} onClick={record}>
              <Mic size={17}/>{openingMic ? 'Ожидаю микрофон…' : 'Записать голос'}
            </button>
            <label className="attach-audio">
              <Paperclip size={16}/>Аудио до 3 минут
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
          </div>
        )}
        {openingMic && <p role="status">Разреши доступ к микрофону в браузере.</p>}
        {progress && <ProgressPanel progress={progress} onCancel={cancelAnalysis} />}
        <small className="assistant-privacy"><ShieldCheck size={16}/>Разбор на этом компьютере. В историю и резервную копию попадают только подтверждённые записи.</small>
        {busy && !openingMic && !progress && <p role="status">Выполняю действие…</p>}
        {error && (
          <p className="message error" role="alert">
            {error}
          </p>
        )}
        {!!diagnostics.length && <AgentDiagnostics entries={diagnostics} open={diagnosticsOpen}
          onOpenChange={setDiagnosticsOpen} onClear={() => { setDiagnostics([]); setDiagnosticsOpen(false) }}
          busy={busy} />}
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
              <button className="secondary" disabled={busy} onClick={() => { discard(); setProgress(undefined) }}>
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
