export const agentProgressType = 'application/x-ndjson'
export type AgentStage = 'transcribing' | 'interpreting' | 'preparing'
export type AgentPreview = {
  id: string
  text: string
  issues: string[]
  actions: { position: number; summary: string }[]
}
export type DiagnosticEntry = {
  at: string
  source: 'browser' | 'trellis' | 'whisper' | 'llm' | 'services'
  level: 'info' | 'warn' | 'error'
  message: string
  detail?: string
}
export type DiagnosticSink = (entry: DiagnosticEntry) => void
export type AgentProgressEvent =
  | { type: 'stage'; stage: AgentStage; text?: string }
  | { type: 'log'; entry: DiagnosticEntry }
  | { type: 'result'; preview: AgentPreview }
  | { type: 'error'; error: string }
