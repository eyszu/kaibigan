// Post queries use positional parameters. $1 is ALWAYS the signed-in viewer.
import { imageUrl, userView } from './util.js'

const FRIEND = (author) => `exists(select 1 from friendships f where f.status = 'accepted'
  and f.user_a = least(${author}, $1::uuid) and f.user_b = greatest(${author}, $1::uuid))`

/** Public posts, the viewer's own posts, and friends-only posts of the viewer's friends. */
export const VISIBLE = `(p.author_id = $1::uuid or p.visibility = 'public' or ${FRIEND('p.author_id')})`

/** The feed: own posts and friends' posts. */
export const IN_FEED = `(p.author_id = $1::uuid or ${FRIEND('p.author_id')})`

export const POST_SELECT = `select p.seq::text as seq, p.id, p.body, p.image, p.visibility, p.created_at,
  u.id as author_id, u.name as author_name, u.avatar as author_avatar,
  (select count(*)::int from post_likes l where l.post_id = p.id) as like_count,
  (select count(*)::int from comments c where c.post_id = p.id) as comment_count,
  exists(select 1 from post_likes l where l.post_id = p.id and l.user_id = $1::uuid) as liked
  from posts p join users u on u.id = p.author_id`

export const postView = (r, viewerId) => ({
  id: r.id,
  body: r.body,
  image: imageUrl(r.image),
  visibility: r.visibility,
  createdAt: r.created_at.toISOString(),
  author: userView(r.author_id, r.author_name, r.author_avatar),
  likeCount: r.like_count,
  commentCount: r.comment_count,
  liked: r.liked,
  mine: r.author_id === viewerId,
})

export const parseCursor = (value) => (/^\d{1,18}$/.test(String(value ?? '')) ? String(value) : null)
export const pageSize = (value) => Math.min(30, Math.max(1, Math.floor(Number(value)) || 10))

/** Runs a "newest first" page query and shapes the response. */
export async function postPage(sql, viewerId, where, params, query) {
  const size = pageSize(query.limit)
  const rows = await sql.unsafe(
    `${POST_SELECT} where ${where} and ($2::bigint is null or p.seq < $2::bigint) order by p.seq desc limit ${size + 1}`,
    [viewerId, parseCursor(query.before), ...params],
  )
  const page = rows.slice(0, size)
  return { data: page.map((r) => postView(r, viewerId)), nextCursor: rows.length > size ? page.at(-1).seq : null }
}
