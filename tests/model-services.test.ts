import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createLocalModelServices } from '../server/agent/services.js'

async function listen(handler: Parameters<typeof createServer>[0]) {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  return {
    port,
    url: 'http://127.0.0.1:' + port,
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

async function freeUrl() {
  const server = await listen((_req, res) => res.end())
  await server.close()
  return server.url
}

const fakeExecutable = `#!/usr/bin/env node
const http = require('node:http')
const fs = require('node:fs')
const args = process.argv.slice(2)
const ollama = args[0] === 'serve'
const host = ollama ? process.env.OLLAMA_HOST.split(':')[0] : args[args.indexOf('--host')+1]
const port = ollama ? Number(process.env.OLLAMA_HOST.split(':')[1]) : Number(args[args.indexOf('--port')+1])
fs.appendFileSync(process.env.TEST_EVENTS, JSON.stringify({
  pid:process.pid, ollama, args, host, port, noCloud:process.env.OLLAMA_NO_CLOUD,
  hasSecrets: !!(process.env.PGPASSWORD || process.env.DATABASE_URL || process.env.TRELLIS_AGENT_TOKEN)
})+'\\n')
console.error((ollama ? 'ollama' : 'whisper') + ' diagnostic stderr ready');
console.log('diagnostic stdout ready');
if(process.env.TEST_SLOW === '1') {
  setInterval(()=>{},1000)
} else {
  http.createServer((req,res) => {
    if(ollama) {
      res.setHeader('content-type','application/json')
      res.end(JSON.stringify({models:[{name:'qwen3:8b'}]}))
    } else {
      res.setHeader('Server','whisper.cpp')
      res.end('<title>Whisper.cpp Server</title>')
    }
  }).listen(port,host)
}
`

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'trellis-models-'))
  const home = path.join(root, 'home')
  const bin = path.join(root, 'bin')
  const modelPath = path.join(home, 'whisper-models', 'ggml-small.bin')
  await mkdir(bin, { recursive: true })
  await mkdir(path.dirname(modelPath), { recursive: true })
  await writeFile(modelPath, 'fake-model')
  await writeFile(path.join(bin, 'ollama'), fakeExecutable, { mode: 0o755 })
  await writeFile(path.join(bin, 'whisper-server'), fakeExecutable, { mode: 0o755 })
  const logPath = path.join(root, 'events.ndjson')
  const logs: string[] = []
  const warnings: string[] = []
  const env = {
    PATH: bin + path.delimiter + path.dirname(process.execPath),
    TEST_EVENTS: logPath,
    TRELLIS_LLM_URL: await freeUrl(),
    TRELLIS_WHISPER_URL: await freeUrl(),
    PGPASSWORD: 'fake-db-secret',
    DATABASE_URL: 'fake-db-url',
    TRELLIS_AGENT_TOKEN: 'fake-agent-secret'
  }
  const manager = (overrides: NodeJS.ProcessEnv = {}, timeoutMs = 3000) =>
    createLocalModelServices({ env: { ...env, ...overrides }, root, home,
      timeoutMs, pollMs: 50, log: (m) => logs.push(m), warn: (m) => warnings.push(m) })
  async function events() {
    const raw = await readFile(logPath, 'utf8').catch(() => '')
    return raw.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  }
  return { root, home, modelPath, env, manager, events, logs, warnings,
    cleanup: () => rm(root, { recursive: true, force: true }) }
}

test('Starts the installed Ollama and Whisper from PATH, reuses startup, isolates secrets, and stops only its children', async () => {
  const f = await fixture()
  const services = f.manager()
  try {
    await Promise.all([services.start(), services.start()])
    const events = await f.events()
    assert.equal(events.length, 2)
    const ollama = events.find(x => x.ollama)
    const whisper = events.find(x => !x.ollama)
    assert.equal(ollama.noCloud, '1')
    assert.deepEqual(ollama.args, ['serve'])
    assert.equal(ollama.host, '127.0.0.1')
    assert.equal(ollama.port, Number(new URL(f.env.TRELLIS_LLM_URL).port))
    assert.deepEqual(whisper.args, ['-m', f.modelPath, '-l', 'ru', '--host', '127.0.0.1',
      '--port', new URL(f.env.TRELLIS_WHISPER_URL).port])
    assert.equal(events.some(x => x.hasSecrets), false)
    assert.match(f.logs.join('\n'), /qwen3:8b доступна/)
    assert.match(f.logs.join('\n'), /распознавание речи доступно/)
    assert.deepEqual(f.warnings, [])
    assert.match(JSON.stringify(services.diagnostics()), /ollama diagnostic stderr ready/)
    assert.match(JSON.stringify(services.diagnostics()), /whisper diagnostic stderr ready/)
    assert.match(JSON.stringify(services.diagnostics()), /diagnostic stdout ready/)
    await Promise.all([services.stop(), services.stop()])
    for (const event of events) assert.throws(() => process.kill(event.pid, 0), /ESRCH/)
  } finally { await services.stop(); await f.cleanup() }
})

test('Reuses existing model services, reports absent LLM and preserves external processes', async () => {
  const f = await fixture()
  const ollama = await listen((_req, res) => res.end(JSON.stringify({ models: [{ name: 'other:latest' }] })))
  const whisper = await listen((_req, res) => {
    res.setHeader('Server', 'whisper.cpp')
    res.end('ready')
  })
  const services = f.manager({ TRELLIS_LLM_URL: ollama.url, TRELLIS_WHISPER_URL: whisper.url })
  try {
    await services.start()
    assert.deepEqual(await f.events(), [])
    assert.match(f.warnings.join('\n'), /модели qwen3:8b нет/)
    assert.match(f.logs.join('\n'), /Whisper уже запущен/)
    assert.match(JSON.stringify(services.diagnostics()), /stdout\/stderr недоступны/)
    await services.stop()
    assert.equal((await fetch(ollama.url)).status, 200)
    assert.equal((await fetch(whisper.url)).status, 200)
  } finally { await services.stop(); await ollama.close(); await whisper.close(); await f.cleanup() }
})

test('Does not launch against a foreign listener, and missing model is nonfatal', async () => {
  const f = await fixture()
  const other = await listen((_req, res) => res.end('not a model server'))
  const services = f.manager({ TRELLIS_LLM_URL: other.url, TRELLIS_WHISPER_MODEL: '~/missing.bin' })
  try {
    await services.start()
    assert.deepEqual(await f.events(), [])
    assert.match(f.warnings.join('\n'), /порт .* занят/)
    assert.match(f.warnings.join('\n'), /Не найдена модель Whisper/)
    await services.stop()
    assert.equal((await fetch(other.url)).status, 200)
  } finally { await services.stop(); await other.close(); await f.cleanup() }
})

test('Autostart can be disabled; custom OpenAI server is not started; invalid URL is rejected', async () => {
  const f = await fixture()
  const disabled = f.manager({ TRELLIS_AUTOSTART_MODELS: '0' })
  const custom = f.manager({ TRELLIS_LLM_API: 'openai', TRELLIS_WHISPER_URL: 'https://example.com' })
  try {
    await disabled.start()
    assert.deepEqual(await f.events(), [])
    await disabled.stop()
    await custom.start()
    assert.deepEqual(await f.events(), [])
    assert.match(f.logs.join('\n'), /OpenAI-совместимый/)
    assert.match(f.warnings.join('\n'), /локальный HTTP-адрес/)
  } finally { await disabled.stop(); await custom.stop(); await f.cleanup() }
})

test('Cancellation during startup terminates owned children without waiting for readiness', async () => {
  const f = await fixture()
  const services = f.manager({ TEST_SLOW: '1' }, 45000)
  try {
    const pending = services.start()
    for (let i = 0; i < 80 && (await f.events()).length !== 2; i++) await sleep(50)
    const events = await f.events()
    assert.equal(events.length, 2)
    await services.stop()
    await pending
    for (const event of events) assert.throws(() => process.kill(event.pid, 0), /ESRCH/)
    assert.deepEqual(f.warnings, [])
    assert.match(JSON.stringify(services.diagnostics()), /ollama diagnostic stderr ready/)
    assert.match(JSON.stringify(services.diagnostics()), /whisper diagnostic stderr ready/)
    assert.match(JSON.stringify(services.diagnostics()), /diagnostic stdout ready/)
  } finally { await services.stop(); await f.cleanup() }
})

test('A startup timeout stops a failed child and allows Trellis to continue', async () => {
  const f = await fixture()
  const services = f.manager({ TEST_SLOW: '1', TRELLIS_LLM_API: 'openai' }, 450)
  try {
    await services.start()
    const events = await f.events()
    assert.equal(events.length, 1)
    assert.match(f.warnings.join('\n'), /Whisper не запустился или не ответил вовремя/)
    assert.throws(() => process.kill(events[0].pid, 0), /ESRCH/)
  } finally { await services.stop(); await f.cleanup() }
})
