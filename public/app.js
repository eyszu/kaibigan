import { mount, router, signal } from '/static/abyssal.js'
import { api } from './api.js'
import { refreshSession, session } from './session.js'
import './pages/auth.js'
import './pages/people.js'
import './pages/posts.js'
import './pages/profile.js'

await refreshSession().catch(() => {})

const r = router(
  [
    { path: '/', component: 'k-feed', meta: { auth: true }, title: 'Home' },
    { path: '/login', component: 'k-login', meta: { guest: true }, title: 'Log in' },
    { path: '/register', component: 'k-register', meta: { guest: true }, title: 'Sign up' },
    { path: '/verify', component: 'k-verify', title: 'Verify email' },
    { path: '/u/:id', component: 'k-profile', meta: { auth: true }, title: 'Profile' },
    { path: '/friends', component: 'k-friends', meta: { auth: true }, title: 'Friends' },
    { path: '/search', component: 'k-search', meta: { auth: true }, title: 'Search' },
    { path: '*', component: 'k-notfound', title: 'Not found' },
  ],
  {
    title: (t) => `${t} · Kaibigan`,
    guard(to) {
      if (to.meta.auth && !session()) return '/login'
      if (to.meta.guest && session()) return '/'
    },
  },
)

mount('#app', () => {
  const q = signal('')
  const notice = signal('')
  const sending = signal(false)
  return {
    session, q, notice, sending,
    get path() { return r.route().path },
    search() {
      const text = q().trim()
      if (text) r.navigate('/search?q=' + encodeURIComponent(text))
    },
    async logout() {
      await api('POST', '/auth/logout').catch(() => {})
      session.set(null)
      r.navigate('/login')
    },
    async resend() {
      sending.set(true)
      notice.set('')
      try { notice.set((await api('POST', '/auth/resend-verification')).message) } catch (e) { notice.set(e.message) } finally { sending.set(false) }
    },
  }
})
