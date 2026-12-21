export function wav(samples: Float32Array) {
  const bytes = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(bytes)
  const write = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i))
  }
  write(0, 'RIFF')
  view.setUint32(4, bytes.byteLength - 8, true)
  write(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 16000, true)
  view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  write(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  samples.forEach((value, i) =>
    view.setInt16(44 + 2 * i, Math.round(32767 * Math.max(-1, Math.min(1, value))), true)
  )
  return new Blob([bytes], { type: 'audio/wav' })
}
export async function voiceFile(file: Blob) {
  if (file.size > 24 * 1024 * 1024) throw new Error('Для загрузки выбери аудио до 24 МиБ.')
  const context = new OfflineAudioContext(1, 1, 16000)
  const decoded = await context.decodeAudioData(await file.arrayBuffer()).catch(() => {
    throw new Error('Браузер не распознал звук. Попробуй WAV.')
  })
  if (decoded.duration > 180) throw new Error('Максимальная длительность — 3 минуты.')
  const mono = new Float32Array(decoded.length)
  for (let i = 0; i < decoded.numberOfChannels; i++) {
    const channel = decoded.getChannelData(i)
    for (let n = 0; n < mono.length; n++) mono[n] += channel[n] / decoded.numberOfChannels
  }
  return wav(mono)
}
