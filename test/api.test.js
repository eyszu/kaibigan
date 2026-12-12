import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'

const DB = 'postgres://kaibigan:kaibigan@127.0.0.1:5432/kaibigan_test'
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))

let app, sql, dir
const logs = []
const sent = []

beforeAll(async () => {
  dir = await mkdtemp(tmpdir() + '/kaibigan-')
  const config = { ...loadConfig({ DATABASE_URL: DB, BASE_URL: 'http://kaibigan.test' }), uploadDir: dir }
  const log = { info: (m) => logs.push(m), error: (m) => logs.push('ERR ' + m), warn() {}, debug() {} }
  const mailer = { sendVerification: async (to, url) => { sent.push({ to, url }) } }
  ;({ app, sql } = await createApp(config, { log, mailer, autoMigrate: true, limits: false }))
  await sql`truncate users cascade`
})
afterAll(() => sql.end())

class Client {
  cookie = ''
  async req(method, path, body, headers = {}) {
    const init = { method, headers: { cookie: this.cookie, ...headers } }
    if (body instanceof FormData) init.body = body
    else if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json' }
    const res = await app.fetch(new Request('http://kaibigan.test' + path, init))
    const set = res.headers.get('set-cookie')
    if (set) this.cookie = set.split(';')[0]
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch {}
    return { status: res.status, json, text, headers: res.headers }
  }
  get = (p) => this.req('GET', p)
  post = (p, b) => this.req('POST', p, b)
  del = (p) => this.req('DELETE', p)
}

async function signup(name, { verify = true } = {}) {
  const c = new Client()
  const email = `${name.toLowerCase()}@example.com`
  const r = await c.post('/api/auth/register', { name, email, password: 'password123' })
  expect(r.status).toBe(201)
  if (verify) {
    const token = new URL(sent.findLast((m) => m.to === email).url).searchParams.get('token')
    expect((await c.post('/api/auth/verify', { token })).status).toBe(200)
  }
  expect((await c.post('/api/auth/login', { email, password: 'password123' })).status).toBe(200)
  c.id = (await c.get('/api/auth/me')).json.user.id
  return c
}

const form = (fields, file) => {
  const f = new FormData()
  for (const [k, v] of Object.entries(fields)) f.set(k, v)
  if (file) f.set(file.field, new File([file.bytes], file.name, { type: file.type }))
  return f
}

describe('registration and verification', () => {
  test('the link is logged, saved in the db and emailed', async () => {
    const c = new Client()
    const r = await c.post('/api/auth/register', { name: 'Ana', email: 'Ana@Example.com', password: 'password123' })
    expect(r.status).toBe(201)
    const [row] = await sql`select v.url, v.token from email_verifications v join users u on u.id = v.user_id where u.email = 'ana@example.com'`
    expect(row.url).toStartWith('http://kaibigan.test/verify?token=')
    expect(logs.some((l) => l.includes(row.url))).toBe(true)
    expect(sent.at(-1)).toEqual({ to: 'ana@example.com', url: row.url })
  })

  test('duplicate email, weak password and bad email are rejected', async () => {
    const c = new Client()
    expect((await c.post('/api/auth/register', { name: 'X', email: 'ana@example.com', password: 'password123' })).status).toBe(409)
    expect((await c.post('/api/auth/register', { name: 'X', email: 'x@example.com', password: 'short' })).status).toBe(422)
    expect((await c.post('/api/auth/register', { name: 'X', email: 'nope', password: 'password123' })).status).toBe(422)
  })

  test('a token works once, a wrong login fails, unverified users cannot write', async () => {
    const c = await signup('Ben', { verify: false })
    expect((await c.get('/api/auth/me')).json.user.verified).toBe(false)
    const w = await c.post('/api/posts', form({ body: 'hi' }))
    expect(w.status).toBe(403)
    expect(w.json.error?.code ?? w.json.code).toBe('ERR_EMAIL_UNVERIFIED')
    const token = new URL(sent.findLast((m) => m.to === 'ben@example.com').url).searchParams.get('token')
    expect((await c.post('/api/auth/verify', { token })).status).toBe(200)
    expect((await c.post('/api/auth/verify', { token })).status).toBe(400)
    expect((await c.get('/api/auth/me')).json.user.verified).toBe(true)
    expect((await new Client().post('/api/auth/login', { email: 'ben@example.com', password: 'wrongwrong' })).status).toBe(401)
  })

  test('resend creates a new logged link; logout ends the session', async () => {
    const c = await signup('Cy', { verify: false })
    const before = logs.length
    expect((await c.post('/api/auth/resend-verification')).status).toBe(200)
    expect(logs.slice(before).some((l) => l.includes('/verify?token='))).toBe(true)
    await c.post('/api/auth/logout')
    c.cookie = ''
    expect((await c.get('/api/posts/feed')).status).toBe(401)
  })
})

describe('friends, posts and visibility', () => {
  let a, b, c
  beforeAll(async () => { a = await signup('Alice'); b = await signup('Bob'); c = await signup('Carla') })

  test('search finds verified users with their friendship state', async () => {
    const r = await a.get('/api/users/search?q=bo')
    expect(r.json.data.map((u) => u.name)).toEqual(['Bob'])
    expect(r.json.data[0].friendship).toBe('none')
  })

  test('friend request, accept, and mutual request auto-accept', async () => {
    expect((await a.post(`/api/friends/${b.id}`)).json.friendship).toBe('outgoing')
    expect((await b.get('/api/friends/requests')).json.incoming.map((u) => u.name)).toEqual(['Alice'])
    expect((await a.post(`/api/friends/${a.id}`)).status).toBe(422)
    expect((await a.post(`/api/friends/${b.id}/accept`)).status).toBe(404) // the asker cannot accept
    expect((await b.post(`/api/friends/${a.id}/accept`)).json.friendship).toBe('friends')
    expect((await a.get('/api/friends')).json.data.map((u) => u.name)).toEqual(['Bob'])
    expect((await b.get(`/api/users/${a.id}`)).json.friendship).toBe('friends')
    // Carla asks Alice, Alice asks Carla back: becomes friends
    await c.post(`/api/friends/${a.id}`)
    expect((await a.post(`/api/friends/${c.id}`)).json.friendship).toBe('friends')
    await a.del(`/api/friends/${c.id}`)
    expect((await a.get(`/api/users/${c.id}`)).json.friendship).toBe('none')
  })

  let friendsPost, publicPost
  test('posting with an image; the file is sniffed and stored under a random name', async () => {
    const r = await a.post('/api/posts', form({ body: 'friends only', visibility: 'friends' }, { field: 'image', name: 'x.png', type: 'image/png', bytes: PNG }))
    expect(r.status).toBe(201)
    friendsPost = r.json
    expect(friendsPost.image).toMatch(/^\/uploads\/[0-9a-f-]{36}\.png$/)
    expect((await readdir(dir)).length).toBe(1)
    const file = await app.fetch(new Request('http://kaibigan.test' + friendsPost.image))
    expect(file.status).toBe(200)
    publicPost = (await a.post('/api/posts', form({ body: 'for everyone', visibility: 'public' }))).json
    const fake = await a.post('/api/posts', form({ body: 'x' }, { field: 'image', name: 'x.png', type: 'image/png', bytes: new TextEncoder().encode('<script>alert(1)</script>') }))
    expect(fake.status).toBe(415)
    expect((await a.post('/api/posts', form({ body: '' }))).status).toBe(422)
    expect((await a.post('/api/posts', form({ body: 'x', visibility: 'secret' }))).status).toBe(422)
  })

  test('friends see friends-only posts; strangers only public ones', async () => {
    expect((await b.get('/api/posts/feed')).json.data.map((p) => p.body)).toEqual(['for everyone', 'friends only'])
    expect((await c.get('/api/posts/feed')).json.data).toEqual([])
    expect((await c.get(`/api/posts/${friendsPost.id}`)).status).toBe(404)
    expect((await c.get(`/api/posts/${publicPost.id}`)).status).toBe(200)
    expect((await c.get(`/api/users/${a.id}/posts`)).json.data.map((p) => p.body)).toEqual(['for everyone'])
    expect((await b.get(`/api/users/${a.id}/posts`)).json.data.length).toBe(2)
    expect((await c.post(`/api/posts/${friendsPost.id}/like`)).status).toBe(404)
    expect((await c.post(`/api/posts/${friendsPost.id}/comments`, { body: 'hello' })).status).toBe(404)
  })

  test('likes are idempotent and counted', async () => {
    expect((await b.post(`/api/posts/${friendsPost.id}/like`)).json).toEqual({ liked: true, likeCount: 1 })
    expect((await b.post(`/api/posts/${friendsPost.id}/like`)).json).toEqual({ liked: true, likeCount: 1 })
    expect((await a.get(`/api/posts/${friendsPost.id}`)).json.likeCount).toBe(1)
    expect((await b.del(`/api/posts/${friendsPost.id}/like`)).json).toEqual({ liked: false, likeCount: 0 })
  })

  test('comments: add, list, delete by commenter or post author only', async () => {
    const mine = (await b.post(`/api/posts/${friendsPost.id}/comments`, { body: 'nice!' })).json
    expect(mine.author.name).toBe('Bob')
    expect((await b.post(`/api/posts/${friendsPost.id}/comments`, { body: '   ' })).status).toBe(422)
    expect((await a.get(`/api/posts/${friendsPost.id}/comments`)).json.data[0]).toMatchObject({ body: 'nice!', mine: true })
    expect((await c.del(`/api/comments/${mine.id}`)).status).toBe(404)
    expect((await a.del(`/api/comments/${mine.id}`)).status).toBe(204)
    expect((await a.get(`/api/posts/${friendsPost.id}`)).json.commentCount).toBe(0)
  })

  test('cursor paging walks every post exactly once', async () => {
    for (let i = 0; i < 5; i++) await a.post('/api/posts', form({ body: `p${i}` }))
    const seen = []
    let before = ''
    for (let guard = 0; guard < 10; guard++) {
      const r = await a.get(`/api/posts/feed?limit=3${before}`)
      seen.push(...r.json.data.map((p) => p.id))
      if (!r.json.nextCursor) break
      before = `&before=${r.json.nextCursor}`
    }
    expect(seen.length).toBe(7)
    expect(new Set(seen).size).toBe(7)
  })

  test('only the author deletes a post, and the image goes with it', async () => {
    expect((await b.del(`/api/posts/${friendsPost.id}`)).status).toBe(404)
    expect((await a.del(`/api/posts/${friendsPost.id}`)).status).toBe(204)
    expect((await readdir(dir)).length).toBe(0)
  })

  test('profile edit with avatar', async () => {
    const r = await a.req('PATCH', '/api/users/me', form({ name: 'Alice K', bio: 'hello' }, { field: 'avatar', name: 'a.png', type: 'image/png', bytes: PNG }))
    expect(r.status).toBe(200)
    const p = (await b.get(`/api/users/${a.id}`)).json
    expect(p).toMatchObject({ name: 'Alice K', bio: 'hello' })
    expect(p.avatar).toMatch(/^\/uploads\//)
  })
})

describe('web layer', () => {
  test('cross-site writes are blocked', async () => {
    const res = await app.fetch(new Request('http://kaibigan.test/api/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://evil.test', 'sec-fetch-site': 'cross-site' }, body: '{}',
    }))
    expect(res.status).toBe(403)
  })
  test('unknown api routes are JSON 404; pages fall back to the SPA with CSP', async () => {
    const api = await app.fetch(new Request('http://kaibigan.test/api/nope'))
    expect(api.status).toBe(404)
    const page = await app.fetch(new Request('http://kaibigan.test/u/123'))
    expect(page.status).toBe(200)
    expect(page.headers.get('content-security-policy')).toContain("'unsafe-eval'")
    expect((await app.fetch(new Request('http://kaibigan.test/static/abyssal.js'))).status).toBe(200)
  })
})
