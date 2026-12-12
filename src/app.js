import mortred, { HttpError } from 'mortred'
import { createAuth, sameOrigin } from './auth.js'
import { createMailer } from './mail.js'
import { migrate } from './migrate.js'
import { authRoutes } from './routes/auth.js'
import { friendRoutes } from './routes/friends.js'
import { commentRoutes, postRoutes } from './routes/posts.js'
import { userRoutes } from './routes/users.js'

const PUBLIC = new URL('../public/', import.meta.url).pathname

// 'unsafe-eval' is required by Abyssal, which compiles template expressions with new Function().
const PAGE_CSP = "default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"

export async function createApp(config, { log = console, mailer = createMailer(config, { log }), autoMigrate = false, limits = true } = {}) {
  const sql = new Bun.SQL(config.databaseUrl, { max: 10 })
  if (autoMigrate) await migrate(sql, { log: () => {} })
  const auth = createAuth(sql)
  const limit = (name, max, windowMs) => (limits ? mortred.rateLimit({ name, max, windowMs }) : (req, res, next) => next())
  const ctx = { sql, auth, mailer, config, log, limit }
  const index = await Bun.file(PUBLIC + 'index.html').text()

  const app = mortred({ trustProxy: config.trustProxy, debug: !config.production, logger: log, maxRequestBodySize: '8mb' })
  app.use((req, res, next) => {
    res.set({ 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'x-frame-options': 'SAMEORIGIN' })
    return next()
  })
  app.use(sameOrigin)
  app.get('/healthz', async (req, res) => { await sql`select 1`; res.text('ok') })

  app.use('/static', mortred.static(PUBLIC, { index: false }))
  app.use('/uploads', mortred.static(config.uploadDir, { maxAge: 31_536_000_000, immutable: true, dotfiles: 'deny', index: false }))

  const api = mortred.Router()
  api.use(auth.load)
  api.use('/auth', authRoutes(ctx))
  api.use('/users', userRoutes(ctx))
  api.use('/friends', friendRoutes(ctx))
  api.use('/posts', postRoutes(ctx))
  api.use('/comments', commentRoutes(ctx))
  api.use((req, res, next) => next(new HttpError(404, `Cannot ${req.method} /api${req.path}`)))
  app.use('/api', api)

  // Every other page is the single-page app; Abyssal's router picks the view.
  app.get('/*', (req, res) => res.set('content-security-policy', PAGE_CSP).html(index))

  app.onShutdown(() => sql.end())
  return { app, sql }
}
