import type { DiagnosticEntry, DiagnosticSink } from '../../shared/agent-progress.js'

// Only diagnostic text is exported, never request headers, audio or the model's thinking field.
export function redactDiagnostic(value: string, env: NodeJS.ProcessEnv = process.env) {
  let text = value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
  for (const [key, secret] of Object.entries(env)) {
    if (secret && secret.length >= 4 &&
      /(?:TOKEN|PASSWORD|PASSWD|SECRET|API_KEY|PRIVATE_KEY|DATABASE_URL|PGPASSWORD)/i.test(key))
      text = text.split(secret).join('[скрыто]')
  }
  return text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/=:-]+/gi, '$1 [скрыто]')
    .replace(/((?:api[_-]?key|password|token|secret)\s*["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi, '$1[скрыто]')
}
export function diagnosticText(value: unknown, limit = 16000) {
  const text = redactDiagnostic(typeof value === 'string' ? value : String(value))
  return text.length > limit ? text.slice(0, limit) + '\n… [сокращено]' : text
}
export function errorDetail(error: unknown): string {
  if (!(error instanceof Error)) return diagnosticText(error)
  const parts: string[] = []
  let current: unknown = error
  for (let i = 0; i < 4 && current instanceof Error; i++) {
    const code = (current as NodeJS.ErrnoException).code
    parts.push(current.name + (code ? ' (' + code + ')' : '') + ': ' + current.message)
    current = current.cause
  }
  return diagnosticText(parts.join('\nПричина: '))
}
export function report(
  sink: DiagnosticSink | undefined, source: DiagnosticEntry['source'],
  message: string, detail?: unknown, level: DiagnosticEntry['level'] = 'info'
) {
  if (!sink) return
  sink({ at: new Date().toISOString(), source, level, message: diagnosticText(message, 500),
    ...(detail !== undefined ? { detail: diagnosticText(detail) } : {}) })
}
