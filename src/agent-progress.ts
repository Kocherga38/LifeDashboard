import { agentProgressType, type AgentPreview, type AgentProgressEvent, type AgentStage, type DiagnosticSink } from '../shared/agent-progress'

export async function readAgentPreview(
  response: Response,
  onStage: (stage: AgentStage, text?: string) => void,
  onLog?: DiagnosticSink
): Promise<AgentPreview> {
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new Error(data?.error || 'Ошибка запроса: ' + response.status)
  }
  if (!response.headers.get('content-type')?.includes(agentProgressType))
    return response.json() as Promise<AgentPreview>
  if (!response.body) throw new Error('Сервер не передал результат разбора.')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let result: AgentPreview | undefined
  function line(raw: string) {
    if (!raw.trim()) return
    const event: AgentProgressEvent = JSON.parse(raw)
    if (event.type === 'stage') onStage(event.stage, event.text)
    else if (event.type === 'log') onLog?.(event.entry)
    else if (event.type === 'error') throw new Error(event.error)
    else if (event.type === 'result') result = event.preview
  }
  try {
    for (;;) {
      const { value, done } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      let newline: number
      while ((newline = buffer.indexOf('\n')) >= 0) {
        line(buffer.slice(0, newline))
        buffer = buffer.slice(newline + 1)
      }
      if (buffer.length > 256 * 1024) throw new Error('Слишком большой ответ ассистента.')
      if (done) break
    }
    line(buffer)
    if (!result) throw new Error('Соединение прервалось до завершения разбора. Повтори запрос.')
    return result
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
}

export type Step = 'audio' | 'sending' | AgentStage
export type RunProgress = {
  audio: boolean
  stage: Step
  started: number
  entered: number
  completed: Partial<Record<Step, number>>
  transcript?: string
  finished?: number
  outcome?: 'done' | 'error' | 'cancelled'
}
export const stepsFor = (audio: boolean): Step[] =>
  audio ? ['audio', 'sending', 'transcribing', 'interpreting', 'preparing']
    : ['sending', 'interpreting', 'preparing']

export function beginProgress(audio: boolean, now = Date.now()): RunProgress {
  return { audio, stage: audio ? 'audio' : 'sending', started: now, entered: now, completed: {} }
}
export function advanceProgress(p: RunProgress, stage: Step, transcript?: string, now = Date.now()): RunProgress {
  const steps = stepsFor(p.audio)
  if (p.finished !== undefined || steps.indexOf(stage) <= steps.indexOf(p.stage)) return p
  return { ...p, stage, entered: now, completed: { ...p.completed, [p.stage]: Math.max(0, now - p.entered) },
    ...(transcript !== undefined ? { transcript } : {}) }
}
export function finishProgress(p: RunProgress, outcome: NonNullable<RunProgress['outcome']>, now = Date.now()): RunProgress {
  if (p.finished !== undefined) return p
  return { ...p, finished: now, outcome, completed: { ...p.completed, [p.stage]: Math.max(0, now - p.entered) } }
}
export function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0')
}
