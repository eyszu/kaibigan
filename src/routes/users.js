import mortred, { HttpError } from 'mortred'
import { postPage, VISIBLE } from '../queries.js'
import { imageUrl, isUuid, removeImage, saveImage } from '../util.js'

const FRIENDSHIP = `case when u.id = $1::uuid then 'self'
  when f.status = 'accepted' then 'friends'
  when f.status = 'pending' and f.requested_by = $1::uuid then 'outgoing'
  when f.status = 'pending' then 'incoming' else 'none' end`
const JOIN = `left join friendships f on f.user_a = least(u.id, $1::uuid) and f.user_b = greatest(u.id, $1::uuid)`

export function userRoutes({ sql, auth, config, limit }) {
  const r = mortred.Router()
  const upload = mortred.multipart({ limit: '6mb', maxFileSize: '5mb', maxFiles: 1, maxFieldSize: '10kb' }).single('avatar')
  r.use(auth.requireUser)

  r.get('/search', limit('search', 60, 60_000), async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 60) : ''
    if (q.length < 2) return res.json({ data: [] })
    const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`
    const rows = await sql.unsafe(
      `select u.id, u.name, u.avatar, ${FRIENDSHIP} as friendship from users u ${JOIN}
       where u.email_verified_at is not null and u.id <> $1::uuid and u.name ilike $2 order by u.name limit 20`,
      [req.user.id, pattern],
    )
    res.json({ data: rows.map((u) => ({ id: u.id, name: u.name, avatar: imageUrl(u.avatar), friendship: u.friendship })) })
  })

  r.patch('/me', limit('profile', 30, 3600_000), upload, async (req, res) => {
    const name = req.body?.name === undefined ? req.user.name : String(req.body.name).trim().replace(/\s+/g, ' ')
    const bio = req.body?.bio === undefined ? null : String(req.body.bio).trim()
    if (!name || name.length > 60) throw new HttpError(422, 'Name is required (60 characters max)', { details: { field: 'name' } })
    if (bio !== null && bio.length > 300) throw new HttpError(422, 'Bio is too long (300 characters max)', { details: { field: 'bio' } })
    const avatar = req.file ? await saveImage(req.file, config.uploadDir) : null
    try {
      const [old] = await sql`select avatar from users where id = ${req.user.id}`
      await sql`update users set name = ${name}, bio = coalesce(${bio}, bio), avatar = coalesce(${avatar}, avatar) where id = ${req.user.id}`
      if (avatar) await removeImage(config.uploadDir, old?.avatar)
    } catch (error) {
      await removeImage(config.uploadDir, avatar)
      throw error
    }
    res.json({ message: 'Profile saved.' })
  })

  r.get('/:id', async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'User not found')
    const [u] = await sql.unsafe(
      `select u.id, u.name, u.bio, u.avatar, u.created_at, ${FRIENDSHIP} as friendship,
        (select count(*)::int from friendships x where x.status = 'accepted' and (x.user_a = u.id or x.user_b = u.id)) as friend_count,
        (select count(*)::int from posts p where p.author_id = u.id and ${VISIBLE}) as post_count
       from users u ${JOIN}
       where u.id = $2::uuid and (u.email_verified_at is not null or u.id = $1::uuid)`,
      [req.user.id, req.params.id],
    )
    if (!u) throw new HttpError(404, 'User not found')
    res.json({
      id: u.id, name: u.name, bio: u.bio, avatar: imageUrl(u.avatar), friendship: u.friendship,
      friendCount: u.friend_count, postCount: u.post_count, joinedAt: u.created_at.toISOString(),
    })
  })

  r.get('/:id/posts', async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'User not found')
    res.json(await postPage(sql, req.user.id, `p.author_id = $3::uuid and ${VISIBLE}`, [req.params.id], req.query))
  })
  return r
}
