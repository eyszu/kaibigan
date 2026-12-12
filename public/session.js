import { signal } from '/static/abyssal.js'
import { api } from './api.js'

/** The signed-in user ({id, email, name, avatar, verified}) or null. */
export const session = signal(null, { name: 'session' })

export async function refreshSession() {
  const { user } = await api('GET', '/auth/me')
  session.set(user)
  return user
}
