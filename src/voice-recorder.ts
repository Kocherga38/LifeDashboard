export const recordingLimitMs = 179000
export const waveformBars = 48

// Actual microphone amplitude, not a decorative or simulated animation.
export function microphoneLevel(samples: Uint8Array) {
  if (!samples.length) return 0
  let sum = 0
  for (const sample of samples) {
    const centered = (sample - 128) / 128
    sum += centered * centered
  }
  return Math.min(1, Math.sqrt(sum / samples.length) * 5)
}

// Create/resume before awaiting microphone authorization, while the click still
// has user activation (especially important for Safari's audio policy).
export function createVoiceAudioContext() {
  try {
    const Audio = window.AudioContext ??
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Audio) return undefined
    const context = new Audio()
    void context.resume().catch(() => {})
    return context
  } catch { return undefined }
}

export function startVoiceRecording(stream: MediaStream, callbacks: {
  onSample: (elapsed: number, level: number | null) => void
  onFinish: (audio?: Blob, error?: string) => void
}, initialContext?: AudioContext) {
  const recorder = new MediaRecorder(stream)
  const parts: Blob[] = []
  const context = initialContext ?? createVoiceAudioContext()
  let analyser: AnalyserNode | undefined
  let samples: Uint8Array<ArrayBuffer> | undefined
  let interval: number | undefined
  let timeout: number | undefined
  let finished = false
  let sending = false
  const stopTracks = () => stream.getTracks().forEach((track) => track.stop())

  function cleanup() {
    window.clearInterval(interval)
    window.clearTimeout(timeout)
    recorder.ondataavailable = null
    recorder.onstop = null
    recorder.onerror = null
    stopTracks()
    void context?.close().catch(() => {})
  }
  function finish(audio?: Blob, error?: string) {
    if (finished) return
    finished = true
    cleanup()
    callbacks.onFinish(audio, error)
  }
  function cancel() {
    if (finished) return
    try { if (recorder.state !== 'inactive') recorder.stop() } catch { /* Already stopped. */ }
    finish()
  }
  function send() {
    if (finished || sending) return
    sending = true
    window.clearInterval(interval)
    window.clearTimeout(timeout)
    try { if (recorder.state !== 'inactive') recorder.stop() }
    catch { finish(undefined, 'Не удалось завершить запись.') }
  }

  recorder.ondataavailable = (event) => {
    if (event.data.size) parts.push(event.data)
  }
  recorder.onstop = () => {
    const audio = new Blob(parts, { type: recorder.mimeType })
    if (!audio.size) finish(undefined, 'Запись пустая. Попробуй ещё раз.')
    else finish(audio)
  }
  recorder.onerror = () => {
    try { if (recorder.state !== 'inactive') recorder.stop() } catch { /* Already stopped. */ }
    finish(undefined, 'Микрофон прервал запись. Попробуй ещё раз.')
  }

  try {
    try {
      if (context) {
        analyser = context.createAnalyser()
        analyser.fftSize = 512
        samples = new Uint8Array(analyser.fftSize)
        // Do not connect microphone input to speakers.
        context.createMediaStreamSource(stream).connect(analyser)
        void context.resume().catch(() => {})
      }
    } catch { analyser = undefined }
    recorder.start()
    const started = performance.now()
    const sample = () => {
      let level: number | null = null
      if (analyser && samples && context?.state === 'running') {
        try {
          analyser.getByteTimeDomainData(samples)
          level = microphoneLevel(samples)
        } catch { /* Keep recording even if metering is unavailable. */ }
      }
      callbacks.onSample(performance.now() - started, level)
    }
    interval = window.setInterval(sample, 80)
    timeout = window.setTimeout(send, recordingLimitMs)
    sample()
    return { send, cancel }
  } catch (error) {
    cleanup()
    throw error
  }
}
