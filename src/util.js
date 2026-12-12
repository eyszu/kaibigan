import { unlink } from 'node:fs/promises'
import { HttpError } from 'mortred'

export const isUuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)

/** The file's own bytes decide the type; the client's Content-Type and file name are not trusted. */
export function imageExtension(bytes) {
  const hex = Buffer.from(bytes.subarray(0, 12)).toString('hex')
  if (hex.startsWith('89504e470d0a1a0a')) return 'png'
  if (hex.startsWith('ffd8ff')) return 'jpg'
  if (hex.startsWith('474946383761') || hex.startsWith('474946383961')) return 'gif'
  if (hex.startsWith('52494646') && hex.slice(16) === '57454250') return 'webp'
  return null
}

/** Saves an uploaded image under a random name; returns the stored file name. */
export async function saveImage(file, dir) {
  const extension = imageExtension(await file.bytes())
  if (!extension) throw new HttpError(415, 'Image must be a PNG, JPEG, GIF or WebP file')
  const path = await file.save(dir, { filename: `${crypto.randomUUID()}.${extension}` })
  return path.split('/').pop()
}

export const removeImage = (dir, name) => (name ? unlink(`${dir}/${name}`).catch(() => {}) : Promise.resolve())
export const imageUrl = (name) => (name ? `/uploads/${name}` : null)
export const userView = (id, name, avatar) => ({ id, name, avatar: imageUrl(avatar) })
