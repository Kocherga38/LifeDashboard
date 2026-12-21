import test from 'node:test'
import assert from 'node:assert/strict'
import { agentProgressType } from '../shared/agent-progress.js'
import { readAgentPreview, beginProgress, advanceProgress, finishProgress, duration } from '../src/agent-progress.js'
import { microphoneLevel } from '../src/voice-recorder.js'

test('Progress parser handles split UTF-8 and multiple events, and rejects truncated and failed streams', async () => {
  const transcript = 'Вес 73,4 кг'
  const preview = { id: 'preview', text: transcript, issues: [], actions: [] }
  const bytes = new TextEncoder().encode([
    { type: 'stage', stage: 'transcribing' },
    { type: 'stage', stage: 'interpreting', text: transcript },
    { type: 'stage', stage: 'preparing' },
    { type: 'result', preview }
  ].map(event => JSON.stringify(event)).join('\n'))
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.slice(i, i + 3))
      controller.close()
    }
  })
  const steps: string[] = []
  const actual = await readAgentPreview(new Response(stream, { headers: { 'Content-Type': agentProgressType } }),
    (stage, text) => { steps.push(stage); if (text) assert.equal(text, transcript) })
  assert.deepEqual(actual, preview)
  assert.deepEqual(steps, ['transcribing', 'interpreting', 'preparing'])
  await assert.rejects(readAgentPreview(new Response('{"type":"stage","stage":"interpreting"}\n', {
    headers: { 'Content-Type': agentProgressType }
  }), () => {}), /Соединение прервалось/)
  await assert.rejects(readAgentPreview(new Response('{"type":"error","error":"Нет ответа Whisper"}\n', {
    headers: { 'Content-Type': agentProgressType }
  }), () => {}), /Нет ответа Whisper/)
  await assert.rejects(readAgentPreview(new Response('{"error":"Подожди"}', { status: 429 }), () => {}), /Подожди/)
  assert.deepEqual(await readAgentPreview(Response.json(preview), () => assert.fail()), preview)
})

test('Recording amplitude comes from actual PCM samples, and elapsed stages do not invent durations', () => {
  assert.equal(microphoneLevel(new Uint8Array(512).fill(128)), 0)
  assert.ok(microphoneLevel(Uint8Array.from([140, 116, 140, 116])) > 0)
  assert.equal(microphoneLevel(Uint8Array.from([255, 0, 255, 0])), 1)
  let progress = beginProgress(true, 1000)
  progress = advanceProgress(progress, 'sending', undefined, 1200)
  progress = advanceProgress(progress, 'transcribing', undefined, 1500)
  progress = advanceProgress(progress, 'interpreting', 'Речь', 4500)
  assert.equal(progress.completed.transcribing, 3000)
  assert.equal(progress.transcript, 'Речь')
  assert.equal(progress.stage, 'interpreting')
  progress = finishProgress(progress, 'cancelled', 5000)
  assert.equal(progress.completed.interpreting, 500)
  assert.equal(progress.completed.preparing, undefined)
  assert.equal(progress.outcome, 'cancelled')
  assert.equal(advanceProgress(progress, 'preparing', undefined, 6000), progress)
  assert.equal(duration(179000), '02:59')
})

test('Voice recorder stops microphone and metering on send and cancel, and returns captured audio only on send', async () => {
  const { startVoiceRecording } = await import('../src/voice-recorder.js')
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalRecorder = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder')
  class FakeRecorder {
    state = 'inactive'
    mimeType = 'audio/webm'
    ondataavailable: ((event: { data: Blob }) => void) | null = null
    onstop: (() => void) | null = null
    onerror: (() => void) | null = null
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob(['recorded audio']) })
        this.onstop?.()
      })
    }
  }
  Object.defineProperty(globalThis, 'window', {
    configurable: true, value: { setTimeout, clearTimeout, setInterval, clearInterval }
  })
  Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: FakeRecorder })
  function fixture() {
    let tracksStopped = 0, closed = 0
    const stream = { getTracks: () => [{ stop: () => { tracksStopped++ } }] }
    const audio = { state: 'running', createAnalyser: () => ({
      fftSize: 512, getByteTimeDomainData: (array: Uint8Array) =>
        array.set(Array.from({ length: array.length }, (_, i) => i % 2 ? 110 : 146))
    }), createMediaStreamSource: () => ({ connect() {} }), resume: async () => {},
      close: async () => { closed++ } }
    return { stream, audio, counts: () => [tracksStopped, closed] }
  }
  try {
    for (const send of [true, false]) {
      const f = fixture()
      let complete!: (value?: Blob) => void
      const result = new Promise<Blob | undefined>(resolve => { complete = resolve })
      const levels: (number | null)[] = []
      const controller = startVoiceRecording(f.stream as unknown as MediaStream, {
        onSample: (_elapsed, level) => levels.push(level),
        onFinish: (audio, error) => { assert.equal(error, undefined); complete(audio) }
      }, f.audio as unknown as AudioContext)
      assert.ok(levels[0]! > 0)
      if (send) controller.send()
      else controller.cancel()
      const audio = await result
      assert.equal(audio ? await audio.text() : undefined, send ? 'recorded audio' : undefined)
      assert.deepEqual(f.counts(), [1, 1])
      controller.cancel()
      assert.deepEqual(f.counts(), [1, 1])
    }
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (originalRecorder) Object.defineProperty(globalThis, 'MediaRecorder', originalRecorder)
    else Reflect.deleteProperty(globalThis, 'MediaRecorder')
  }
})

test('Recording and current processing stage render accessible, distinct controls', async () => {
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { RecordingPanel, ProgressPanel } = await import('../src/AgentActivity.js')
  const recording = renderToStaticMarkup(createElement(RecordingPanel, {
    capture: { elapsed: 2300, levels: [0, 0.2, 0.9], available: true },
    onSend() {}, onCancel() {}
  }))
  assert.match(recording, /Идёт запись/)
  assert.match(recording, /00:02/)
  assert.equal((recording.match(/style="height:/g) ?? []).length, 3)
  assert.match(recording, /Отменить запись/)
  let progress = beginProgress(true, 1000)
  progress = advanceProgress(progress, 'sending', undefined, 1200)
  progress = advanceProgress(progress, 'transcribing', undefined, 1500)
  progress = advanceProgress(progress, 'interpreting', 'Текст', 2000)
  const markup = renderToStaticMarkup(createElement(ProgressPanel, { progress, onCancel() {} }))
  assert.match(markup, /Этап 4 из 5/)
  assert.match(markup, /aria-current="step"/)
  assert.match(markup, /Отменить разбор/)
  assert.equal((markup.match(/<li[^>]*data-state="done"/g) ?? []).length, 3)
})

test('Diagnostic events remain available after an error and the expandable log displays escaped plain text', async () => {
  const entry = { at: '2026-12-21T10:00:00Z', source: 'llm', level: 'error',
    message: 'HTTP 404', detail: '<script>private model log</script>' } as const
  const received: unknown[] = []
  await assert.rejects(readAgentPreview(new Response(
    JSON.stringify({ type: 'log', entry }) + '\n' +
    JSON.stringify({ type: 'error', error: 'Модель не найдена' }) + '\n',
    { headers: { 'Content-Type': agentProgressType } }),
    () => {}, e => received.push(e)), /Модель не найдена/)
  assert.deepEqual(received, [entry])
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { AgentDiagnostics, formatDiagnostics } = await import('../src/AgentDiagnostics.js')
  assert.match(formatDiagnostics([entry]), /\[ERROR\].*HTTP 404/)
  const markup = renderToStaticMarkup(createElement(AgentDiagnostics, {
    entries: [entry], open: true, onOpenChange() {}, onClear() {}, busy: false
  }))
  assert.match(markup, /Журнал диагностики/)
  assert.match(markup, /Скопировать журнал/)
  assert.match(markup, /&lt;script&gt;/)
  assert.doesNotMatch(markup, /<script>/)
})
