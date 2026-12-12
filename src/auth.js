import { HttpError } from 'mortred'

const COOKIE = 'sid'
const hash = (token) => new Bun.CryptoHasher('sha256').update(token).digest('hex')
const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')

export const normalizeEmail = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '')
export const validEmail = (value) => value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)

export function createAuth(sql) {
  return {
    newToken: random,

    async startSession(req, res, userId) {
      const token = random()
      await sql`insert into sessions (token_hash, user_id, expires_at) values (${hash(token)}, ${userId}, now() + interval '14 days')`
      res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: 14 * 24 * 3600_000 })
    },

    async endSession(req, res) {
      if (req.cookies[COOKIE]) await sql`delete from sessions where token_hash = ${hash(req.cookies[COOKIE])}`
      res.clearCookie(COOKIE)
    },

    async load(req, res, next) {
      const token = req.cookies[COOKIE]
      if (token) {
        const [user] = await sql`
          select u.id, u.email, u.name, u.avatar, u.email_verified_at is not null as verified
          from sessions s join users u on u.id = s.user_id
          where s.token_hash = ${hash(token)} and s.expires_at > now()`
        req.user = user
      }
      return next()
    },

    requireUser(req, res, next) {
      if (!req.user) throw new HttpError(401, 'Sign in first', { code: 'ERR_UNAUTHENTICATED' })
      return next()
    },

    requireVerified(req, res, next) {
      if (!req.user) throw new HttpError(401, 'Sign in first', { code: 'ERR_UNAUTHENTICATED' })
      if (!req.user.verified) throw new HttpError(403, 'Verify your email address first. Check your inbox or the server log.', { code: 'ERR_EMAIL_UNVERIFIED' })
      return next()
    },
  }
}

/** Blocks cross-site form posts. Cookies are also SameSite=Lax. */
export function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next()
  const site = req.get('sec-fetch-site')
  const origin = req.get('origin')
  let ok = site ? site === 'same-origin' || site === 'none' : true
  if (ok && origin) {
    try { ok = new URL(origin).host === req.host } catch { ok = false }
  }
  if (!ok) throw new HttpError(403, 'Cross-site request blocked', { code: 'ERR_CROSS_ORIGIN', hint: 'Behind a proxy, pass Host through and set TRUST_PROXY.' })
  return next()
}
