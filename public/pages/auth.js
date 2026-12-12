import { component, onMount, signal } from '/static/abyssal.js'
import { api } from '../api.js'
import { refreshSession, session } from '../session.js'

component('k-login', {
  template: `
    <section class="card narrow">
      <h1>Log in to Kaibigan</h1>
      <form @submit.prevent="submit()">
        <label>Email <input type="email" a-model="email" autocomplete="email" required></label>
        <label>Password <input type="password" a-model="password" autocomplete="current-password" required></label>
        <p class="error" a-if="error" role="alert">{{ error }}</p>
        <button class="primary" :disabled="busy">{{ busy ? 'Logging in…' : 'Log in' }}</button>
      </form>
      <p class="muted">New here? <a href="/register">Create an account</a></p>
    </section>`,
  setup(props, ctx) {
    const email = signal(''), password = signal(''), error = signal(''), busy = signal(false)
    async function submit() {
      error.set(''); busy.set(true)
      try {
        session.set(await api('POST', '/auth/login', { email: email(), password: password() }))
        ctx.router.navigate('/')
      } catch (e) { error.set(e.message) } finally { busy.set(false) }
    }
    return { email, password, error, busy, submit }
  },
})

component('k-register', {
  template: `
    <section class="card narrow">
      <h1>Create your account</h1>
      <div a-if="done" class="ok" role="status">
        <p>{{ done }}</p>
        <p class="muted">Open the link in the email, then <a href="/login">log in</a>.</p>
      </div>
      <form a-if="!done" @submit.prevent="submit()">
        <label>Name <input a-model="name" autocomplete="name" maxlength="60" required></label>
        <label>Email <input type="email" a-model="email" autocomplete="email" required></label>
        <label>Password <input type="password" a-model="password" autocomplete="new-password" minlength="8" required>
          <small class="muted">At least 8 characters.</small></label>
        <p class="error" a-if="error" role="alert">{{ error }}</p>
        <button class="primary" :disabled="busy">{{ busy ? 'Creating…' : 'Sign up' }}</button>
      </form>
      <p class="muted">Already have an account? <a href="/login">Log in</a></p>
    </section>`,
  setup() {
    const name = signal(''), email = signal(''), password = signal(''), error = signal(''), busy = signal(false), done = signal('')
    async function submit() {
      error.set(''); busy.set(true)
      try {
        done.set((await api('POST', '/auth/register', { name: name(), email: email(), password: password() })).message)
      } catch (e) { error.set(e.message) } finally { busy.set(false) }
    }
    return { name, email, password, error, busy, done, submit }
  },
})

component('k-verify', {
  template: `
    <section class="card narrow">
      <h1>Email verification</h1>
      <p a-if="status === 'working'">Checking your link…</p>
      <div a-if="status === 'ok'" class="ok" role="status">
        <p>Your email is verified.</p>
        <p><a :href="session ? '/' : '/login'">{{ session ? 'Go to your feed' : 'Log in' }}</a></p>
      </div>
      <div a-if="status === 'error'" class="error" role="alert">
        <p>{{ message }}</p>
        <p class="muted">Log in and use “Resend link” to get a new one.</p>
      </div>
    </section>`,
  setup(props, ctx) {
    const status = signal('working'), message = signal('')
    onMount(async () => {
      try {
        await api('POST', '/auth/verify', { token: ctx.router.route().query.token })
        if (session()) await refreshSession()
        status.set('ok')
      } catch (e) { message.set(e.message); status.set('error') }
    })
    return { status, message, session }
  },
})

component('k-notfound', {
  template: `<section class="card narrow"><h1>Page not found</h1><p><a href="/">Back to Kaibigan</a></p></section>`,
})
