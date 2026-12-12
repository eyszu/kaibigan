import mortred, { HttpError } from 'mortred'
import { normalizeEmail, validEmail } from '../auth.js'

const DUMMY_HASH = await Bun.password.hash('not-a-real-password')

export async function verifyToken(sql, token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) throw new HttpError(400, 'Invalid verification link')
  const user = await sql.begin(async (tx) => {
    const [row] = await tx`update email_verifications set used_at = now()
      where token = ${token} and used_at is null and expires_at > now() returning user_id`
    if (!row) return null
    const [u] = await tx`update users set email_verified_at = coalesce(email_verified_at, now()) where id = ${row.user_id} returning email`
    return u
  })
  if (!user) throw new HttpError(400, 'This verification link is invalid, expired or already used', { code: 'ERR_BAD_VERIFICATION' })
  return { verified: true, email: user.email }
}

const meView = (u) => ({ id: u.id, email: u.email, name: u.name, avatar: u.avatar ? `/uploads/${u.avatar}` : null, verified: u.verified })

export function authRoutes({ sql, auth, mailer, config, log, limit }) {
  const r = mortred.Router()
  const json = mortred.json({ limit: '16kb' })

  /** Logs the link, stores it, and emails it. A mail outage never fails the request. */
  async function issueVerification(userId, email) {
    const token = auth.newToken()
    const url = `${config.baseUrl}/verify?token=${token}`
    await sql`insert into email_verifications (user_id, token, url, expires_at) values (${userId}, ${token}, ${url}, now() + interval '24 hours')`
    log.info(`[verify] ${email}: ${url}`)
    mailer.sendVerification(email, url).catch((error) => log.error(`[mail] could not send to ${email}: ${error.message}`))
  }

  r.post('/register', limit('register', 10, 3600_000), json, async (req, res) => {
    const email = normalizeEmail(req.body?.email)
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().replace(/\s+/g, ' ') : ''
    const password = req.body?.password
    if (!name || name.length > 60) throw new HttpError(422, 'Enter your name (60 characters max)', { details: { field: 'name' } })
    if (!validEmail(email)) throw new HttpError(422, 'Enter a valid email address', { details: { field: 'email' } })
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
      throw new HttpError(422, 'Password must be 8 to 200 characters', { details: { field: 'password' } })
    }
    let user
    try {
      [user] = await sql`insert into users (email, password_hash, name) values (${email}, ${await Bun.password.hash(password)}, ${name}) returning id, email`
    } catch (error) {
      if (error.errno === '23505') throw new HttpError(409, 'That email is already registered', { code: 'ERR_EMAIL_TAKEN' })
      throw error
    }
    await issueVerification(user.id, user.email)
    res.status(201).json({ message: 'Account created. Check your email for the verification link.' })
  })

  r.post('/verify', limit('verify', 20, 600_000), json, async (req, res) => res.json(await verifyToken(sql, req.body?.token)))

  r.post('/resend-verification', auth.requireUser, limit('resend', 3, 3600_000), async (req, res) => {
    if (req.user.verified) throw new HttpError(409, 'Already verified')
    await issueVerification(req.user.id, req.user.email)
    res.json({ message: 'Verification link sent.' })
  })

  r.post('/login', limit('login', 10, 15 * 60_000), json, async (req, res) => {
    const email = normalizeEmail(req.body?.email)
    const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, 200) : ''
    const [user] = await sql`select id, email, name, avatar, password_hash, email_verified_at is not null as verified from users where email = ${email}`
    // Always compare against a hash so timing does not reveal which emails exist.
    const ok = await Bun.password.verify(password || ' ', user?.password_hash ?? DUMMY_HASH)
    if (!user || !ok) throw new HttpError(401, 'Wrong email or password')
    await auth.startSession(req, res, user.id)
    res.json(meView(user))
  })

  r.post('/logout', async (req, res) => { await auth.endSession(req, res); res.status(204).end() })
  r.get('/me', (req, res) => res.json({ user: req.user ? meView(req.user) : null }))
  return r
}
