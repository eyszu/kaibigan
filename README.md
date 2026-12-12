# Kaibigan

A small social app built on JAMP Stack: JavaScript, [Abyssal](https://github.com/eyszu/abyssal) (front end) and [Mortred](https://github.com/eyszu/mortred) (REST API, Bun), and PostgreSQL.

Features: sign up with email + password, email verification, log in/out, profiles with avatar and bio, people search, friend requests (send, accept, cancel, unfriend), posts with an optional photo and a **Friends / Public** audience, a cursor-paged feed, likes, comments.

## Run

```sh
bun install
cp .env.example .env        # edit DATABASE_URL etc.
bun run migrate             # applies migrations/*.sql (safe to re-run; `bun run migrate:status` lists them)
bun run start               # http://127.0.0.1:3000
```

`WORKERS=4 bun run start` runs a Mortred cluster. Bun does not read `.env` from a different directory, so run from the project root.

## Email verification

On registration (and on "Resend link") the server:
1. **logs** the link: `[verify] user@example.com: http://127.0.0.1:3000/verify?token=...`
2. **saves** it in `email_verifications` (`url`, `token`, `expires_at`, `used_at`)
3. emails it with nodemailer when `SMTP_URL` is set. Without it nothing is sent, so use the log line or the table. A mail failure never fails the request.

Links last 24 hours and work once. Posting, commenting, liking and friend requests need a verified email.

## API (all under `/api`, JSON, cookie session)

| | |
|---|---|
| `POST /auth/register` `/auth/verify` `/auth/login` `/auth/logout` `/auth/resend-verification`, `GET /auth/me` | accounts |
| `GET /users/search?q=`, `GET /users/:id`, `GET /users/:id/posts`, `PATCH /users/me` (multipart: name, bio, avatar) | people |
| `GET /friends`, `GET /friends/requests`, `POST /friends/:id`, `POST /friends/:id/accept`, `DELETE /friends/:id` | friends |
| `GET /posts/feed`, `POST /posts` (multipart: body, image, visibility), `GET/DELETE /posts/:id` | posts |
| `POST/DELETE /posts/:id/like`, `GET/POST /posts/:id/comments`, `DELETE /comments/:id` | likes, comments |

Lists return `{ data, nextCursor }`; pass `?before=<nextCursor>&limit=10`. Errors are `{ error: { status, code, message, details } }`.

## Layout

- `migrations/` plain SQL, applied once each in name order, under an advisory lock
- `src/` Mortred app: `app.js`, `routes/*`, `auth.js`, `queries.js`
- `public/` the SPA: `abyssal.js`, `app.js` (routes), `pages/*.js` (components), `style.css`
- `test/api.test.js` runs against a `kaibigan_test` database (`bun test`)

## Abyssal changes

`public/abyssal.js` has one addition, the **Router** section: `router(routes, { guard, title })`, a `<router-view>` element, same-origin `<a href>` links handled without reload, back/forward, redirects from `guard`, and `ctx.router` inside components. Nothing else was changed. The server returns `index.html` for every non-API page.

## Notes

- Abyssal compiles template expressions with `new Function`, so the page CSP needs `'unsafe-eval'` (set in `src/app.js`).
- Rate limits use Mortred's in-memory store, so they are **per process**; with `WORKERS>1` each worker counts separately.
- Behind nginx: set `TRUST_PROXY=loopback`, pass `Host` and `X-Forwarded-*`, and use an https `BASE_URL`.
- Not included: chat, notifications, post editing, password reset, real SMTP testing.

---
<img width="1672" height="941" alt="JAMP STACK Tech Poster" src="https://github.com/user-attachments/assets/66210843-3de4-4d73-99fc-cd8ebea87fb3" />

