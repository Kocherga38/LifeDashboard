import { spawn, type ChildProcess } from 'node:child_process'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { localEndpoint } from './models.js'
import { redactDiagnostic, report as reportDiagnostic } from './diagnostics.js'
import type { DiagnosticEntry } from '../../shared/agent-progress.js'

type Kind = 'ollama' | 'whisper'
type Owned = { child: ChildProcess; done: Promise<void>; exited: boolean; ready: boolean }
type Options = {
  env?: NodeJS.ProcessEnv
  home?: string
  root?: string
  timeoutMs?: number
  pollMs?: number
  log?: (message: string) => void
  warn?: (message: string) => void
}

const title = { ollama: 'Ollama', whisper: 'Whisper' }
const rootDir = fileURLToPath(new URL('../..', import.meta.url))
const host = (url: URL) => url.hostname.replace(/^\[|\]$/g, '')
const port = (url: URL) => Number(url.port || 80)

function absolute(value: string, home: string, root: string) {
  return path.resolve(root, value.startsWith('~/') ? path.join(home, value.slice(2)) : value)
}

async function firstFile(paths: string[], mode: number) {
  for (const candidate of paths) {
    try {
      if (!(await stat(candidate)).isFile()) continue
      await access(candidate, mode)
      return candidate
    } catch { /* Continue with the next known location. */ }
  }
}

async function responseText(response: Response, limit = 256 * 1024) {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const pieces: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.length
      if (length > limit) throw new Error('Ответ проверки слишком большой.')
      pieces.push(value)
    }
    return Buffer.concat(pieces).toString('utf8')
  } finally { await reader.cancel().catch(() => {}) }
}

type Probe = { models?: string[] }
async function probe(kind: Kind, url: URL, signal: AbortSignal): Promise<Probe | null> {
  try {
    const response = await fetch(new URL(kind === 'ollama' ? '/api/tags' : '/', url), {
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(1000)])
    })
    if (!response.ok) {
      await response.body?.cancel()
      return null
    }
    const body = await responseText(response)
    if (kind === 'whisper') {
      return /whisper\.cpp/i.test(response.headers.get('server') ?? '') ||
        /<title>\s*whisper\.cpp server\s*<\/title>/i.test(body) ? {} : null
    }
    const parsed: unknown = JSON.parse(body)
    if (!parsed || typeof parsed !== 'object' || !('models' in parsed) || !Array.isArray(parsed.models))
      return null
    return {
      models: parsed.models.flatMap((m: { name?: unknown; model?: unknown } | null) => {
        const name = m?.name ?? m?.model
        return typeof name === 'string' ? [name] : []
      })
    }
  } catch { return null }
}

// Never start a second server on an occupied port, even if it is not our service.
function occupied(url: URL, signal: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    if (signal.aborted) { resolve(true); return }
    const socket = connect({ host: host(url), port: port(url) })
    let done = false
    const finish = (result: boolean) => {
      if (done) return
      done = true
      signal.removeEventListener('abort', abort)
      socket.destroy()
      resolve(result)
    }
    const abort = () => finish(true)
    signal.addEventListener('abort', abort, { once: true })
    socket.setTimeout(500, () => finish(true))
    socket.once('connect', () => finish(true))
    socket.once('error', (e: NodeJS.ErrnoException) => finish(e.code !== 'ECONNREFUSED'))
  })
}

function signalChild(owned: Owned, signal: NodeJS.Signals) {
  if (owned.exited || !owned.child.pid) return
  try {
    // Each service has its own process group on macOS/Linux, including its model runners.
    if (process.platform !== 'win32') process.kill(-owned.child.pid, signal)
    else owned.child.kill(signal)
  } catch { /* The process may already have exited. */ }
}

async function stopChild(owned: Owned) {
  if (owned.exited) return
  signalChild(owned, 'SIGTERM')
  await Promise.race([owned.done, sleep(2500, undefined, { ref: false })])
  if (!owned.exited) {
    signalChild(owned, 'SIGKILL')
    await Promise.race([owned.done, sleep(1000, undefined, { ref: false })])
  }
}

function modelAvailable(models: string[], name: string) {
  const fullName = name.includes(':') ? name : name + ':latest'
  return models.some((m) => m === name || m === fullName)
}

export function createLocalModelServices(options: Options = {}) {
  const env = options.env ?? process.env
  const home = options.home ?? homedir()
  const root = options.root ?? rootDir
  const lifecycle: DiagnosticEntry[] = []
  const output: Record<Kind, string> = { ollama: '', whisper: '' }
  const launched = new Set<Kind>()
  const remember = (message: string, level: 'info' | 'warn') => {
    reportDiagnostic(entry => { lifecycle.push(entry); if (lifecycle.length > 30) lifecycle.shift() },
      'services', redactDiagnostic(message, env), undefined, level)
  }
  const log = (message: string) => { remember(message, 'info'); (options.log ?? console.log)(message) }
  const warn = (message: string) => { remember(message, 'warn'); (options.warn ?? console.warn)(message) }
  const capture = (kind: Kind, chunk: string) => {
    // Drain both streams and keep only a bounded recent tail in RAM.
    output[kind] = (output[kind] + chunk).slice(-12000)
  }
  function diagnostics() {
    const entries = [...lifecycle]
    for (const kind of ['ollama', 'whisper'] as const) {
      reportDiagnostic(entry => entries.push(entry), 'services', title[kind] + ' · недавний вывод процесса',
        launched.has(kind)
          ? redactDiagnostic(output[kind], env) || 'Процесс пока не выводил сообщений.'
          : 'Trellis не запускал процесс; его stdout/stderr недоступны.')
    }
    return entries
  }
  const timeoutMs = options.timeoutMs ?? 45000
  const pollMs = options.pollMs ?? 350
  const controller = new AbortController()
  const { signal } = controller
  const owned = new Set<Owned>()
  let starting: Promise<void> | undefined
  let stopping: Promise<void> | undefined
  const emergencyStop = () => {
    for (const item of owned) signalChild(item, 'SIGTERM')
  }

  async function executable(kind: Kind) {
    const override = kind === 'ollama' ? env.TRELLIS_OLLAMA_BIN : env.TRELLIS_WHISPER_BIN
    if (override) return firstFile([absolute(override, home, root)], constants.X_OK)
    const name = kind === 'ollama' ? 'ollama' : 'whisper-server'
    const pathDirs = (env.PATH ?? '').split(path.delimiter).filter(Boolean)
    const candidates = [...pathDirs, '/opt/homebrew/bin', '/usr/local/bin'].map((dir) =>
      path.join(dir, name)
    )
    if (kind === 'ollama') {
      candidates.push('/Applications/Ollama.app/Contents/Resources/ollama',
        path.join(home, 'Applications/Ollama.app/Contents/Resources/ollama'))
    } else {
      candidates.push(path.join(home, 'whisper.cpp/build/bin/whisper-server'),
        path.join(root, '../whisper.cpp/build/bin/whisper-server'))
    }
    return firstFile(candidates, constants.X_OK)
  }

  async function whisperModel() {
    const override = env.TRELLIS_WHISPER_MODEL
    return firstFile(override ? [absolute(override, home, root)] : [
      path.join(home, 'whisper-models/ggml-small.bin'),
      path.join(home, 'whisper.cpp/models/ggml-small.bin'),
      path.join(root, '../whisper.cpp/models/ggml-small.bin')
    ], constants.R_OK)
  }

  function launch(kind: Kind, command: string, args: string[], serviceEnv: NodeJS.ProcessEnv) {
    const child = spawn(command, args, {
      cwd: root,
      // Do not hand DB credentials or agent tokens to model subprocesses.
      env: serviceEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      shell: false
    })
    launched.add(kind)
    output[kind] = ''
    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding('utf8')
      stream?.on('data', (chunk: string) => capture(kind, chunk))
    }
    let finish!: () => void
    const done = new Promise<void>((resolve) => { finish = resolve })
    const item: Owned = { child, done, exited: false, ready: false }
    owned.add(item)
    const exited = () => {
      if (item.exited) return
      item.exited = true
      owned.delete(item)
      finish()
      if (item.ready && !signal.aborted)
        warn(`[ИИ] ${title[kind]} остановлен. Перезапусти Trellis или запусти сервис вручную.`)
    }
    child.once('error', (error) => { capture(kind, '\nОшибка запуска: ' + error.message + '\n'); exited() })
    child.once('exit', (code, signal) => {
      capture(kind, '\nПроцесс завершился: ' + (signal ?? code) + '\n')
      exited()
    })
    return item
  }

  function report(kind: Kind, result: Probe, alreadyRunning: boolean) {
    const source = alreadyRunning ? 'уже запущен' : 'запущен'
    if (kind === 'ollama') {
      const model = env.TRELLIS_MODEL || 'qwen3:8b'
      if (!modelAvailable(result.models ?? [], model)) {
        warn(`[ИИ] Ollama ${source}, но модели ${model} нет. Установи её один раз: ollama pull ${model}`)
        return
      }
      log(`[ИИ] Ollama ${source} · ${model} доступна.`)
    } else log(`[ИИ] Whisper ${source} · распознавание речи доступно.`)
  }

  async function startOne(kind: Kind) {
    if (kind === 'ollama' && env.TRELLIS_LLM_API === 'openai') {
      log('[ИИ] Используется внешний локальный OpenAI-совместимый сервер; его запуск не изменяю.')
      return
    }
    const base = kind === 'ollama'
      ? env.TRELLIS_LLM_URL || 'http://127.0.0.1:11434'
      : env.TRELLIS_WHISPER_URL || 'http://127.0.0.1:8080'
    const url = localEndpoint(base, '/')
    if (signal.aborted) return
    const existing = await probe(kind, url, signal)
    if (signal.aborted) return
    if (existing) { report(kind, existing, true); return }
    if (await occupied(url, signal)) {
      if (!signal.aborted) warn(`[ИИ] ${title[kind]}: порт ${port(url)} занят другим или ещё не готовым сервисом. Не запускаю второй экземпляр.`)
      return
    }
    if (port(url) < 1024) throw new Error('Для автоматического запуска нужен локальный порт от 1024.')
    const command = await executable(kind)
    if (!command) throw new Error(kind === 'ollama'
      ? 'Не найден ollama. Установи Ollama или укажи TRELLIS_OLLAMA_BIN в .env.'
      : 'Не найден whisper-server. Установи whisper.cpp или укажи TRELLIS_WHISPER_BIN в .env.')
    let args: string[]
    const serviceEnv = Object.fromEntries(Object.entries(env).filter(([key]) =>
      key !== 'DATABASE_URL' && !key.startsWith('PG') && !key.startsWith('TRELLIS_')
    ))
    if (kind === 'ollama') {
      args = ['serve']
      serviceEnv.OLLAMA_NO_CLOUD = '1'
      serviceEnv.OLLAMA_HOST = url.host
    } else {
      const model = await whisperModel()
      if (!model) throw new Error('Не найдена модель Whisper. Укажи TRELLIS_WHISPER_MODEL в .env (обычно ~/whisper-models/ggml-small.bin).')
      args = ['-m', model, '-l', 'ru', '--host', host(url), '--port', String(port(url))]
    }
    if (signal.aborted) return
    // Recheck after locating executables, in case another launcher has started the service.
    if (await occupied(url, signal)) {
      const concurrent = await probe(kind, url, signal)
      if (!signal.aborted) {
        if (concurrent) report(kind, concurrent, true)
        else warn(`[ИИ] ${title[kind]}: порт ${port(url)} уже занят. Не запускаю второй экземпляр.`)
      }
      return
    }
    if (signal.aborted) return
    log(`[ИИ] Запускаю ${title[kind]}…`)
    const item = launch(kind, command, args, serviceEnv)
    const deadline = Date.now() + timeoutMs
    while (!signal.aborted && Date.now() < deadline) {
      const result = await probe(kind, url, signal)
      if (signal.aborted) return
      if (result) {
        item.ready = !item.exited
        report(kind, result, item.exited)
        return
      }
      if (item.exited) break
      await sleep(pollMs, undefined, { signal }).catch(() => {})
    }
    if (signal.aborted) return
    await stopChild(item)
    if (!signal.aborted)
      warn(`[ИИ] ${title[kind]} не запустился или не ответил вовремя. Trellis работает без этого сервиса; проверь установку и настройки.`)
  }

  function start() {
    if (starting) return starting
    starting = (async () => {
      if (signal.aborted) return
      if (env.TRELLIS_AUTOSTART_MODELS === '0') {
        remember('Автоматический запуск моделей отключён.', 'info')
        return
      }
      process.once('exit', emergencyStop)
      await Promise.all((['ollama', 'whisper'] as const).map(async (kind) => {
        try { await startOne(kind) }
        catch (error) {
          if (!signal.aborted)
            warn(`[ИИ] ${title[kind]}: ${(error as Error).message} Остальные разделы Trellis доступны.`)
        }
      }))
    })()
    return starting
  }

  function stop() {
    if (stopping) return stopping
    controller.abort()
    stopping = (async () => {
      // No new child can be spawned once cancellation is signalled.
      await Promise.all([...owned].map(stopChild))
      await starting
      process.removeListener('exit', emergencyStop)
    })()
    return stopping
  }

  return { start, stop, diagnostics }
}
