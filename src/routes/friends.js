import mortred, { HttpError } from 'mortred'
import { imageUrl, isUuid } from '../util.js'

const OTHER = `case when f.user_a = $1::uuid then f.user_b else f.user_a end`
const PAIR = `user_a = least($1::uuid, $2::uuid) and user_b = greatest($1::uuid, $2::uuid)`

export function friendRoutes({ sql, auth, limit }) {
  const r = mortred.Router()
  r.use(auth.requireUser)

  const person = (u, friendship) => ({ id: u.id, name: u.name, avatar: imageUrl(u.avatar), friendship })

  async function friendshipWith(me, other) {
    const [f] = await sql.unsafe(`select status, requested_by from friendships where ${PAIR}`, [me, other])
    if (!f) return 'none'
    return f.status === 'accepted' ? 'friends' : f.requested_by === me ? 'outgoing' : 'incoming'
  }

  async function target(req) {
    const id = req.params.userId
    if (!isUuid(id)) throw new HttpError(404, 'User not found')
    if (id === req.user.id) throw new HttpError(422, 'You cannot befriend yourself')
    const [u] = await sql`select id from users where id = ${id} and email_verified_at is not null`
    if (!u) throw new HttpError(404, 'User not found')
    return id
  }

  r.get('/', async (req, res) => {
    const rows = await sql.unsafe(
      `select u.id, u.name, u.avatar from friendships f join users u on u.id = ${OTHER}
       where f.status = 'accepted' and (f.user_a = $1::uuid or f.user_b = $1::uuid) order by u.name`,
      [req.user.id],
    )
    res.json({ data: rows.map((u) => person(u, 'friends')) })
  })

  r.get('/requests', async (req, res) => {
    const rows = await sql.unsafe(
      `select u.id, u.name, u.avatar, (f.requested_by = $1::uuid) as outgoing
       from friendships f join users u on u.id = ${OTHER}
       where f.status = 'pending' and (f.user_a = $1::uuid or f.user_b = $1::uuid) order by f.created_at desc`,
      [req.user.id],
    )
    res.json({
      incoming: rows.filter((u) => !u.outgoing).map((u) => person(u, 'incoming')),
      outgoing: rows.filter((u) => u.outgoing).map((u) => person(u, 'outgoing')),
    })
  })

  // Asking someone who already asked you accepts their request.
  r.post('/:userId', auth.requireVerified, limit('friend', 60, 3600_000), async (req, res) => {
    const id = await target(req)
    await sql.unsafe(
      `insert into friendships (user_a, user_b, requested_by) values (least($1::uuid, $2::uuid), greatest($1::uuid, $2::uuid), $1::uuid)
       on conflict (user_a, user_b) do update set status = 'accepted'
       where friendships.status = 'pending' and friendships.requested_by <> $1::uuid`,
      [req.user.id, id],
    )
    res.status(201).json({ friendship: await friendshipWith(req.user.id, id) })
  })

  r.post('/:userId/accept', auth.requireVerified, async (req, res) => {
    if (!isUuid(req.params.userId)) throw new HttpError(404, 'No such request')
    const rows = await sql.unsafe(
      `update friendships set status = 'accepted' where ${PAIR} and status = 'pending' and requested_by <> $1::uuid returning 1`,
      [req.user.id, req.params.userId],
    )
    if (!rows.length) throw new HttpError(404, 'No such request')
    res.json({ friendship: 'friends' })
  })

  // Cancel a request, decline one, or unfriend: all remove the pair.
  r.delete('/:userId', async (req, res) => {
    if (!isUuid(req.params.userId)) throw new HttpError(404, 'User not found')
    await sql.unsafe(`delete from friendships where ${PAIR}`, [req.user.id, req.params.userId])
    res.status(204).end()
  })
  return r
}
