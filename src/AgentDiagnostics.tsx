import React from 'react'
import type { DiagnosticEntry } from '../shared/agent-progress'

const sources: Record<DiagnosticEntry['source'], string> = {
  browser: 'Браузер', trellis: 'Trellis', whisper: 'Whisper', llm: 'Модель', services: 'Сервисы'
}
const levels = { info: 'INFO', warn: 'WARN', error: 'ERROR' }
export function formatDiagnostics(entries: DiagnosticEntry[]) {
  return entries.map(e => `[${e.at}] [${levels[e.level]}] [${sources[e.source]}] ${e.message}` +
    (e.detail ? '\n' + e.detail : '')).join('\n\n')
}
export function AgentDiagnostics({ entries, open, onOpenChange, onClear, busy }: {
  entries: DiagnosticEntry[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onClear: () => void
  busy: boolean
}) {
  const [copyStatus, setCopyStatus] = React.useState('')
  const errors = entries.filter(e => e.level === 'error').length
  const warnings = entries.filter(e => e.level === 'warn').length
  const log = formatDiagnostics(entries)
  return <section className="agent-diagnostics" aria-label="Журнал диагностики последнего разбора">
    <button type="button" className="agent-diagnostics-toggle secondary" aria-expanded={open}
      onClick={() => { onOpenChange(!open); setCopyStatus('') }}>
      <span>{open ? '▾' : '▸'} Журнал диагностики</span>
      <span className={errors ? 'agent-diagnostics-errors' : 'muted'}>
        {errors ? 'Ошибки: ' + errors : warnings ? 'Предупреждения: ' + warnings : 'События: ' + entries.length}
      </span>
    </button>
    {open && <div className="agent-diagnostics-body">
      <small>Технический журнал последнего разбора. Может содержать личное сообщение и ответ модели.
        Не сохраняется в базе; длинные ответы и вывод серверов ограничены.</small>
      <pre className="agent-diagnostics-log" tabIndex={0} aria-label="Текст технического журнала">{log}</pre>
      <div className="agent-activity-actions">
        <span role="status" className="muted">{copyStatus}</span>
        <button type="button" className="secondary" disabled={busy} onClick={onClear}>Очистить</button>
        <button type="button" className="secondary" onClick={async () => {
          try { await navigator.clipboard.writeText(log); setCopyStatus('Журнал скопирован.') }
          catch { setCopyStatus('Не удалось скопировать. Выдели текст журнала вручную.') }
        }}>Скопировать журнал</button>
      </div>
    </div>}
  </section>
}
