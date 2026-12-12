import mortred, { HttpError } from 'mortred'
import { IN_FEED, POST_SELECT, postPage, postView, VISIBLE } from '../queries.js'
import { imageUrl, isUuid, removeImage, saveImage } from '../util.js'

export function postRoutes({ sql, auth, config, limit }) {
  const r = mortred.Router()
  const upload = mortred.multipart({ limit: '6mb', maxFileSize: '5mb', maxFiles: 1, maxFieldSize: '30kb' }).single('image')
  r.use(auth.requireUser)

  const one = async (viewerId, id) => {
    if (!isUuid(id)) return null
    const [row] = await sql.unsafe(`${POST_SELECT} where p.id = $2::uuid and ${VISIBLE}`, [viewerId, id])
    return row ?? null
  }
  const visiblePost = async (req) => {
    const row = await one(req.user.id, req.params.id)
    if (!row) throw new HttpError(404, 'Post not found')
    return row
  }

  r.get('/feed', async (req, res) => res.json(await postPage(sql, req.user.id, IN_FEED, [], req.query)))

  r.post('/', auth.requireVerified, limit('post', 30, 3600_000), upload, async (req, res) => {
    const body = typeof req.body?.body === 'string' ? req.body.body.trim() : ''
    const visibility = req.body?.visibility ?? 'friends'
    if (!['public', 'friends'].includes(visibility)) throw new HttpError(422, 'Audience must be "public" or "friends"')
    if (body.length > 5000) throw new HttpError(422, 'Post is too long (5000 characters max)', { details: { field: 'body' } })
    if (!body && !req.file) throw new HttpError(422, 'Write something or add a photo')
    const image = req.file ? await saveImage(req.file, config.uploadDir) : null
    try {
      const [row] = await sql`insert into posts (author_id, body, image, visibility) values (${req.user.id}, ${body}, ${image}, ${visibility}) returning id`
      res.status(201).json(postView(await one(req.user.id, row.id), req.user.id))
    } catch (error) {
      await removeImage(config.uploadDir, image)
      throw error
    }
  })

  r.get('/:id', async (req, res) => res.json(postView(await visiblePost(req), req.user.id)))

  r.delete('/:id', async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'Post not found')
    const [row] = await sql`delete from posts where id = ${req.params.id} and author_id = ${req.user.id} returning image`
    if (!row) throw new HttpError(404, 'Post not found')
    await removeImage(config.uploadDir, row.image)
    res.status(204).end()
  })

  const likeState = async (id, userId) => {
    const [row] = await sql`select (select count(*)::int from post_likes where post_id = ${id}) as count,
      exists(select 1 from post_likes where post_id = ${id} and user_id = ${userId}) as liked`
    return { liked: row.liked, likeCount: row.count }
  }
  r.post('/:id/like', auth.requireVerified, limit('like', 300, 3600_000), async (req, res) => {
    const post = await visiblePost(req)
    await sql`insert into post_likes (post_id, user_id) values (${post.id}, ${req.user.id}) on conflict do nothing`
    res.json(await likeState(post.id, req.user.id))
  })
  r.delete('/:id/like', async (req, res) => {
    const post = await visiblePost(req)
    await sql`delete from post_likes where post_id = ${post.id} and user_id = ${req.user.id}`
    res.json(await likeState(post.id, req.user.id))
  })

  const commentView = (c, viewerId, postAuthorId) => ({
    id: c.id, body: c.body, createdAt: c.created_at.toISOString(),
    author: { id: c.author_id, name: c.name, avatar: imageUrl(c.avatar) },
    mine: c.author_id === viewerId || postAuthorId === viewerId, // may delete
  })
  r.get('/:id/comments', async (req, res) => {
    const post = await visiblePost(req)
    const rows = await sql`select c.id, c.body, c.created_at, c.author_id, u.name, u.avatar from comments c join users u on u.id = c.author_id
      where c.post_id = ${post.id} order by c.seq limit 200`
    res.json({ data: rows.map((c) => commentView(c, req.user.id, post.author_id)) })
  })
  r.post('/:id/comments', auth.requireVerified, limit('comment', 60, 3600_000), mortred.json({ limit: '8kb' }), async (req, res) => {
    const post = await visiblePost(req)
    const body = typeof req.body?.body === 'string' ? req.body.body.trim() : ''
    if (!body || body.length > 1000) throw new HttpError(422, 'Comment must be 1 to 1000 characters', { details: { field: 'body' } })
    const [c] = await sql`insert into comments (post_id, author_id, body) values (${post.id}, ${req.user.id}, ${body}) returning id, body, created_at, author_id`
    res.status(201).json(commentView({ ...c, name: req.user.name, avatar: req.user.avatar }, req.user.id, post.author_id))
  })
  return r
}

export function commentRoutes({ sql, auth }) {
  const r = mortred.Router()
  r.use(auth.requireUser)
  r.delete('/:id', async (req, res) => {
    if (!isUuid(req.params.id)) throw new HttpError(404, 'Comment not found')
    const rows = await sql`delete from comments c using posts p where c.id = ${req.params.id} and p.id = c.post_id
      and (c.author_id = ${req.user.id} or p.author_id = ${req.user.id}) returning c.id`
    if (!rows.length) throw new HttpError(404, 'Comment not found')
    res.status(204).end()
  })
  return r
}
