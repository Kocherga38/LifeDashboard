export const agentProgressType = 'application/x-ndjson'
export type AgentStage = 'transcribing' | 'interpreting' | 'preparing'
export type AgentPreview = {
  id: string
  text: string
  issues: string[]
  actions: { position: number; summary: string }[]
}
export type AgentProgressEvent =
  | { type: 'stage'; stage: AgentStage; text?: string }
  | { type: 'result'; preview: AgentPreview }
  | { type: 'error'; error: string }
