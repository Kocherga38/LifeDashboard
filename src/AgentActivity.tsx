import React from 'react'
import { duration, stepsFor, type RunProgress, type Step } from './agent-progress'

export type CaptureState = {
  elapsed: number
  levels: number[]
  available: boolean
  sending?: boolean
}

export function RecordingPanel({ capture, onSend, onCancel }: {
  capture: CaptureState
  onSend: () => void
  onCancel: () => void
}) {
  return (
    <section className="agent-recording" aria-label="Запись голосового сообщения">
      <div className="agent-activity-head">
        <span className="agent-recording-label" role="status">
          <span className="agent-record-dot" aria-hidden="true" />
          {capture.sending ? 'Завершаю запись…' : 'Идёт запись'}
        </span>
        <span className="agent-record-time"><b>{duration(capture.elapsed)}</b><small> / 03:00</small></span>
      </div>
      <div className="agent-waveform" aria-hidden="true">
        {capture.levels.map((level, i) => <span key={i} style={{ height: (7 + level * 93) + '%' }} />)}
      </div>
      {!capture.available && <small>Запись работает. Визуализация микрофона недоступна или ещё запускается.</small>}
      <div className="agent-activity-actions">
        <button className="secondary" onClick={onCancel}>Отменить запись</button>
        <button onClick={onSend} disabled={capture.sending}>
          <span className="agent-stop-icon" aria-hidden="true" /> Остановить и разобрать
        </button>
      </div>
    </section>
  )
}

const labels: Record<Step, [string, string]> = {
  audio: ['Подготовка аудио', 'Преобразую звук в формат для распознавания.'],
  sending: ['Передача запроса', 'Отправляю запрос на локальный сервер Trellis.'],
  transcribing: ['Распознавание речи · Whisper', 'Перевожу голосовое сообщение в текст.'],
  interpreting: ['Разбор запроса · ИИ', 'Локальная модель извлекает команды, даты и значения.'],
  preparing: ['Проверка записей', 'Сверяю данные со справочниками и готовлю предпросмотр.']
}

export function ProgressPanel({ progress, onCancel }: { progress: RunProgress; onCancel: () => void }) {
  const [now, setNow] = React.useState(Date.now)
  React.useEffect(() => {
    if (progress.finished !== undefined) return
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(id)
  }, [progress.finished])
  const stamps = stepsFor(progress.audio)
  const index = stamps.indexOf(progress.stage)
  const finished = progress.finished !== undefined
  const done = progress.outcome === 'done'
  const title = done ? 'Разбор завершён' : progress.outcome === 'error' ? 'Разбор прерван'
    : progress.outcome === 'cancelled' ? 'Разбор отменён' : 'Ассистент обрабатывает запрос'
  return (
    <section className="agent-progress" aria-label="Ход обработки запроса">
      <div className="agent-activity-head">
        <div className="agent-progress-title">
          <span className={'agent-status-icon' + (!finished ? ' spinning' : done ? ' complete' : ' stopped')}
            aria-hidden="true">{finished ? done ? '✓' : '—' : ''}</span>
          <div>
            <h2>{title}</h2>
            <small role="status">{finished ? done ? 'Проверь подготовленные записи' : labels[progress.stage][0]
              : 'Этап ' + (index + 1) + ' из ' + stamps.length + ' · ' + labels[progress.stage][0]}</small>
          </div>
        </div>
        <span className="agent-progress-time"><small>Всего</small><b>{duration((progress.finished ?? now) - progress.started)}</b></span>
      </div>
      <div className="agent-stage-track" aria-hidden="true">
        {stamps.map((step, i) =>
          <span key={step} data-state={done || i < index ? 'done' : i === index ? finished ? 'stopped' : 'active' : 'waiting'} />)}
      </div>
      <ol className="agent-stages">
        {stamps.map((step, i) => {
          const state = done || i < index ? 'done' : i === index ? finished ? 'stopped' : 'active' : 'waiting'
          const elapsed = progress.completed[step] ?? (state === 'active' ? now - progress.entered : undefined)
          return <li key={step} data-state={state} aria-current={state === 'active' ? 'step' : undefined}>
            <span className="agent-stage-mark" aria-hidden="true">{state === 'done' ? '✓' : state === 'stopped' ? '–' : i + 1}</span>
            <div className="agent-stage-copy">
              <strong>{labels[step][0]}</strong>
              {state === 'active' && <small>{labels[step][1]}</small>}
            </div>
            {elapsed !== undefined && <span className="agent-stage-time">{duration(elapsed)}</span>}
            {state === 'waiting' && <small className="agent-stage-time">Ожидает</small>}
          </li>
        })}
      </ol>
      {!finished && (
        <div className="agent-progress-footer">
          <small>Время зависит от модели и длины сообщения. Точного прогноза пока нет.</small>
          <button className="secondary" onClick={onCancel}>Отменить разбор</button>
        </div>
      )}
    </section>
  )
}
