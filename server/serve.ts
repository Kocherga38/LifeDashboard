import { agentApi } from './agent/api.js'
import type { DiagnosticEntry } from '../shared/agent-progress.js'
import express from 'express'
import { createServer } from 'node:http'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { networkInterfaces } from 'node:os'
import { createApi } from './api.js'
import { createPersonalApi } from './personal-api.js'
import { createMealTemplatesApi } from './meal-templates.js'
import { createPlanningApi } from './planning-api.js'
import type { DB } from './database.js'

function openBrowser(url: string) {
  if (process.platform !== 'darwin') return
  const child = spawn('open', [url], { stdio: 'ignore' })
  child.on('error', () => {})
  child.unref()
}
export function lanUrls(port: number, interfaces?: ReturnType<typeof networkInterfaces>) {
  // Interface discovery can be unavailable in restricted environments; listening still works.
  if (!interfaces) {
    try { interfaces = networkInterfaces() } catch { return [] }
  }
  const addresses = Object.values(interfaces).flatMap((entries) => entries ?? [])
    .filter((entry) => entry.family === 'IPv4' && !entry.internal).map((entry) => entry.address)
  return [...new Set(addresses)].map((address) => `http://${address}:${port}`)
}
function printAddresses(port: number, lan: boolean) {
  if (!lan) return
  const addresses = lanUrls(port)
  console.log(`Доступ с телефона (та же Wi-Fi сеть):\n${addresses.length ? addresses.join('\n') : `http://<IP компьютера>:${port}`}\n`)
}
export async function startServer(
  db: DB & { end?: () => Promise<void> },
  options: {
    dev: boolean; open?: boolean; port?: number; lan?: boolean; lanPassword?: string
    onStart?: () => Promise<void>; onClose?: () => Promise<void>
    serviceDiagnostics?: () => DiagnosticEntry[]
  }
) {
  const lan = options.lan ?? process.env.TRELLIS_LAN === '1'
  const host = lan ? '0.0.0.0' : '127.0.0.1'
  const root = await realpath(fileURLToPath(new URL('..', import.meta.url)))
  const identity = createHash('sha256')
    .update(
      root +
        '|' +
        (process.env.PGDATABASE || 'life_dashboard') +
        '|' +
        (process.env.DATABASE_URL || '')
    )
    .digest('hex')
    .slice(0, 20)
  const preferred = options.port ?? Number(process.env.PORT || 5180)
  if (!Number.isInteger(preferred) || preferred < 1024 || preferred > 65000)
    throw new Error('PORT должен быть от 1024 до 65000.')
  const app = express()
  const server = createServer(app)
  const lanPassword = options.lanPassword || randomBytes(12).toString('base64url')
  const auth = Buffer.from('Basic ' + Buffer.from('trellis:' + lanPassword).toString('base64'))
  app.use((req, res, next) => {
    res.set('X-Frame-Options', 'DENY')
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store')
    const local = req.socket.remoteAddress === '127.0.0.1'
    if (local && !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.headers.host || '')) {
      res.sendStatus(403)
      return
    }
    if (!local && lan) {
      const provided = Buffer.from(req.headers.authorization || '')
      if (provided.length !== auth.length || !timingSafeEqual(auth, provided)) {
        res.set('WWW-Authenticate', 'Basic realm="Trellis"').sendStatus(401)
        return
      }
    }
    next()
  })
  app.use((req, res, next) => {
    if (req.path === '/api/health') {
      res.json({ app: 'trellis', identity, version: '1.0.0', lan })
      return
    }
    next()
  })
  // This must cover all routers, including diary and calendar writes.
  app.use((req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin &&
      req.headers.origin !== `${req.protocol}://${req.headers.host}`) {
      res.status(403).json({ error: 'Запрос с другого сайта отклонён.' })
      return
    }
    next()
  })
  app.use('/api/agent', agentApi(db, undefined, undefined, options.serviceDiagnostics))
  app.use(createPersonalApi(db))
  app.use(createPlanningApi(db))
  app.use(createMealTemplatesApi(db))
  app.use(createApi(db))
  let port = preferred
  for (; port < preferred + 20; port++) {
    type Health = { app?: string; identity?: string; lan?: boolean }
    let existing: Health | null = null
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(350)
      })
      existing = await r.json().catch(() => null) as Health | null
    } catch {
      /* Проверяем порт фактическим listen. */
    }
    if (existing?.app === 'trellis' && existing.identity === identity) {
      // Never claim LAN access while reusing a loopback-only process (or vice versa).
      if (!!existing.lan !== lan) {
        await db.end?.()
        throw new Error(`Trellis уже запущен ${existing.lan ? 'с доступом по сети' : 'только на этом Mac'}. Останови его через Control + C и запусти заново${lan ? ' командой npm start -- --lan' : ' командой npm start'}.`)
      }
      const url = `http://localhost:${port}`
      console.log(`Trellis уже работает: ${url}`)
      printAddresses(port, lan)
      if (options.open) openBrowser(url)
      await db.end?.()
      return null
    }
    const listening = await new Promise<boolean>((resolve, reject) => {
      const onError = (e: NodeJS.ErrnoException) => {
        server.off('listening', onListen)
        e.code === 'EADDRINUSE' ? resolve(false) : reject(e)
      }
      const onListen = () => {
        server.off('error', onError)
        resolve(true)
      }
      server.once('error', onError)
      server.once('listening', onListen)
      server.listen(port, host)
    })
    if (listening) break
  }
  if (port === preferred + 20) throw new Error('Не найден свободный порт в диапазоне запуска.')
  let closeVite: (() => Promise<void>) | undefined
  if (options.dev) {
    const { createServer: createViteServer } = await import('vite')
    const vite = await createViteServer({
      root,
      configFile: path.join(root, 'vite.config.ts'),
      server: { host, middlewareMode: true, ws: lan ? false : { server }, hmr: lan ? false : undefined },
      appType: 'custom'
    })
    closeVite = () => vite.close()
    app.use(vite.middlewares)
    app.use(async (req, res, next) => {
      if (req.method !== 'GET') return next()
      try {
        const html = await vite.transformIndexHtml(
          req.originalUrl,
          await readFile(path.join(root, 'index.html'), 'utf8')
        )
        res.type('html').send(html)
      } catch (e) {
        next(e)
      }
    })
  } else {
    app.use(express.static(path.join(root, 'dist')))
    app.use((_req, res) => res.sendFile(path.join(root, 'dist/index.html')))
  }
  const url = `http://localhost:${port}`
  console.log(`\nTrellis запущен: ${url}\nИнтерфейс и API работают вместе. Остановка: Control + C.\n`)
  printAddresses(port, lan)
  if (lan && !options.lanPassword) console.log('Вход по Wi-Fi · trellis · пароль на этот запуск', lanPassword)
  // Keep the shutdown listeners active during startup and asynchronous cleanup.
  // Terminal Ctrl+C can reach both the launcher and server; all stop calls share one promise.
  let closing: Promise<void> | undefined
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  const close = () => {
    if (!closing) closing = (async () => {
      const httpClosed = new Promise<void>((r) => server.close(() => r()))
      server.closeAllConnections()
      try {
        await options.onClose?.()
      } finally {
        try {
          await closeVite?.()
          await httpClosed
        } finally { await db.end?.() }
      }
    })().finally(() => {
      for (const signal of signals) process.removeListener(signal, stop)
    })
    return closing
  }
  const stop = () => void close().then(() => process.exit(0), (error) => {
    console.error('Ошибка остановки Trellis:', error.message)
    process.exit(1)
  })
  for (const signal of signals) process.on(signal, stop)
  try {
    await options.onStart?.()
  } catch (error) {
    console.warn('Дополнительные сервисы недоступны:', (error as Error).message)
  }
  if (options.open && !closing) openBrowser(url)
  return { url, lanUrls: lan ? lanUrls(port) : [], server, close }
}
