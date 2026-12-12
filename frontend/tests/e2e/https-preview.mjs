import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { preview } from 'vite'

const args = process.argv.slice(2)
let port = 5273
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--port' && args[i + 1]) {
    port = Number(args[i + 1])
    i += 1
  }
}

const here = path.dirname(fileURLToPath(import.meta.url))
const frontendDir = path.resolve(here, '../..')
const defaultTlsDir = path.resolve(
  frontendDir,
  '../.superpowers/sdd/2026-12-04-contas-pwa-flashcards-plan/runtime/e2e-tls',
)
const certPath = process.env.KAIRYAQUEST_E2E_TLS_CERT || path.join(defaultTlsDir, 'e2e-cert.pem')
const keyPath = process.env.KAIRYAQUEST_E2E_TLS_KEY || path.join(defaultTlsDir, 'e2e-key.pem')

const server = await preview({
  configFile: path.join(frontendDir, 'vite.config.ts'),
  preview: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    https: {
      cert: fs.readFileSync(certPath),
      key: fs.readFileSync(keyPath),
    },
  },
})

/** Override em memoria exclusivo do E2E para simular nova versao de `/sw.js` em preview HTTPS real. */
let swOverride = null
server.middlewares.stack.unshift({
  route: '',
  handle(req, res, next) {
    const pathname = (req.url || '/').split('?', 1)[0]
    if (pathname === '/_e2e/sw-override' && req.method === 'PUT') {
      const chunks = []
      req.on('data', (chunk) => chunks.push(chunk))
      req.on('end', () => {
        swOverride = Buffer.concat(chunks).toString('utf8')
        res.statusCode = 204
        res.end()
      })
      return
    }
    if (pathname === '/_e2e/sw-override' && req.method === 'DELETE') {
      swOverride = null
      res.statusCode = 204
      res.end()
      return
    }
    if (pathname === '/sw.js' && req.method === 'GET' && swOverride !== null) {
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      res.end(swOverride)
      return
    }
    next()
  },
})

/**
 * Quem fecha a pagina encerra o pedido ate a API, como no Nginx de producao. Sob
 * HTTP/2, o Node da por terminada (`writableFinished`) a resposta que o navegador
 * cancelou, e o proxy do Vite deixaria o stream aberto na API.
 */
server.middlewares.stack.unshift({
  route: '',
  handle(_req, res, next) {
    res.on('unpipe', (origem) => {
      if (!origem.readableEnded) origem.destroy()
    })
    next()
  },
})

const shutdown = () => {
  server.httpServer.close(() => {
    process.exit(0)
  })
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
