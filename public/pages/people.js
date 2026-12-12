import { component, effect, onMount, signal, store } from '/static/abyssal.js'
import { api } from '../api.js'

component('k-avatar', {
  props: ['user', 'size'],
  template: `
    <span class="avatar" :class="'s-' + (size || 'm')">
      <img a-if="user && user.avatar" :src="user.avatar" alt="">
      <b a-if="!(user && user.avatar)" aria-hidden="true">{{ ((user && user.name) || '?').charAt(0).toUpperCase() }}</b>
    </span>`,
})

/** Shows the right button for the friendship state. Emits "changed" with the new state. */
component('k-friend-button', {
  props: ['userId', 'state'],
  template: `
    <span class="actions" a-if="state !== 'self'">
      <button class="primary" a-if="state === 'none'" :disabled="busy" @click="call('POST', 'outgoing')">Add friend</button>
      <button a-if="state === 'outgoing'" :disabled="busy" @click="call('DELETE', 'none')">Cancel request</button>
      <button class="primary" a-if="state === 'incoming'" :disabled="busy" @click="accept()">Confirm</button>
      <button a-if="state === 'incoming'" :disabled="busy" @click="call('DELETE', 'none')">Delete</button>
      <button a-if="state === 'friends'" :disabled="busy" @click="unfriend()">Friends ✓</button>
      <small class="error" a-if="error">{{ error }}</small>
    </span>`,
  setup(props, ctx) {
    const state = signal(props.state() || 'none'), busy = signal(false), error = signal('')
    async function run(fn, next) {
      busy.set(true); error.set('')
      try { await fn(); state.set(next); ctx.emit('changed', next) } catch (e) { error.set(e.message) } finally { busy.set(false) }
    }
    const id = () => props.userId()
    return {
      state, busy, error,
      call: (method, next) => run(async () => {
        const r = await api(method, `/friends/${id()}`)
        if (r && r.friendship) next = r.friendship
        state.set(next)
      }, next),
      accept: () => run(() => api('POST', `/friends/${id()}/accept`), 'friends'),
      unfriend: () => { if (confirm('Remove this friend?')) return run(() => api('DELETE', `/friends/${id()}`), 'none') },
    }
  },
})

component('k-friends', {
  template: `
    <section class="card">
      <h2>Friend requests</h2>
      <p class="muted" a-if="loaded && !incoming.length">No pending requests.</p>
      <ul class="people">
        <li a-for="u in incoming" a-key="u.id">
          <k-avatar :user="u"></k-avatar><a class="name" :href="'/u/' + u.id">{{ u.name }}</a>
          <k-friend-button :user-id="u.id" state="incoming" @changed="load()"></k-friend-button>
        </li>
      </ul>
    </section>
    <section class="card" a-if="outgoing.length">
      <h2>Sent requests</h2>
      <ul class="people">
        <li a-for="u in outgoing" a-key="u.id">
          <k-avatar :user="u"></k-avatar><a class="name" :href="'/u/' + u.id">{{ u.name }}</a>
          <k-friend-button :user-id="u.id" state="outgoing" @changed="load()"></k-friend-button>
        </li>
      </ul>
    </section>
    <section class="card">
      <h2>Your friends <span class="muted">{{ friends.length }}</span></h2>
      <p class="muted" a-if="loaded && !friends.length">No friends yet. Use the search box to find people.</p>
      <ul class="people">
        <li a-for="u in friends" a-key="u.id">
          <k-avatar :user="u"></k-avatar><a class="name" :href="'/u/' + u.id">{{ u.name }}</a>
          <k-friend-button :user-id="u.id" state="friends" @changed="load()"></k-friend-button>
        </li>
      </ul>
    </section>
    <p class="error" a-if="error" role="alert">{{ error }}</p>`,
  setup() {
    const incoming = store([]), outgoing = store([]), friends = store([])
    const loaded = signal(false), error = signal('')
    async function load() {
      try {
        const [req, list] = await Promise.all([api('GET', '/friends/requests'), api('GET', '/friends')])
        incoming.splice(0, incoming.length, ...req.incoming)
        outgoing.splice(0, outgoing.length, ...req.outgoing)
        friends.splice(0, friends.length, ...list.data)
        loaded.set(true)
      } catch (e) { error.set(e.message) }
    }
    onMount(load)
    return { incoming, outgoing, friends, loaded, error, load }
  },
})

component('k-search', {
  template: `
    <section class="card">
      <h2>People matching “{{ term }}”</h2>
      <p class="muted" a-if="term.length < 2">Type at least 2 characters.</p>
      <p class="muted" a-if="done && !results.length && term.length >= 2">Nobody found.</p>
      <ul class="people">
        <li a-for="u in results" a-key="u.id">
          <k-avatar :user="u"></k-avatar><a class="name" :href="'/u/' + u.id">{{ u.name }}</a>
          <k-friend-button :user-id="u.id" :state="u.friendship"></k-friend-button>
        </li>
      </ul>
      <p class="error" a-if="error" role="alert">{{ error }}</p>
    </section>`,
  setup(props, ctx) {
    const results = store([]), term = signal(''), done = signal(false), error = signal('')
    let seq = 0
    // The router keeps this page mounted when only ?q= changes, so follow the query here.
    effect(() => {
      const q = String(ctx.router.route().query.q || '').trim()
      term.set(q)
      const mine = ++seq
      done.set(false); error.set('')
      if (q.length < 2) { results.splice(0, results.length); return }
      api('GET', '/users/search?q=' + encodeURIComponent(q)).then((r) => {
        if (mine !== seq) return // a newer search superseded this one
        results.splice(0, results.length, ...r.data)
        done.set(true)
      }).catch((e) => { if (mine === seq) error.set(e.message) })
    })
    return { results, term, done, error }
  },
})
