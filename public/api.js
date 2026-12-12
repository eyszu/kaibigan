// Thin fetch wrapper for the REST API. Errors carry .status, .code and .details.
export async function api(method, path, body) {
  const init = { method, headers: {}, credentials: 'same-origin' }
  if (body instanceof FormData) init.body = body
  else if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body) }
  let res
  try {
    res = await fetch('/api' + path, init)
  } catch {
    throw Object.assign(new Error('Cannot reach the server. Check your connection.'), { status: 0 })
  }
  if (res.status === 204) return null
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    const e = (data && data.error) || {}
    throw Object.assign(new Error(e.message || `Request failed (${res.status})`), { status: res.status, code: e.code, details: e.details })
  }
  return data
}

export function ago(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return Math.floor(s / 60) + 'm'
  if (s < 86400) return Math.floor(s / 3600) + 'h'
  if (s < 7 * 86400) return Math.floor(s / 86400) + 'd'
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}
