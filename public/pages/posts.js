import { component, onMount, signal, store } from '/static/abyssal.js'
import { ago, api } from '../api.js'
import { session } from '../session.js'

component('k-composer', {
  template: `
    <form class="card composer" @submit.prevent="submit($event)">
      <div class="row">
        <k-avatar :user="session"></k-avatar>
        <textarea a-model="text" rows="2" maxlength="5000" :placeholder="'What\\'s on your mind, ' + session.name.split(' ')[0] + '?'" aria-label="Write a post"></textarea>
      </div>
      <img class="preview" a-if="preview" :src="preview" alt="Selected photo">
      <p class="error" a-if="error" role="alert">{{ error }}</p>
      <div class="row between">
        <label class="file">📷 Photo <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" @change="pick($event)"></label>
        <select a-model="audience" aria-label="Audience"><option value="friends">Friends</option><option value="public">Public</option></select>
        <button class="primary" :disabled="busy || (!text.trim() && !file)">{{ busy ? 'Posting…' : 'Post' }}</button>
      </div>
    </form>`,
  setup(props, ctx) {
    const text = signal(''), audience = signal('friends'), file = signal(null), preview = signal(''), error = signal(''), busy = signal(false)
    function pick(e) {
      const f = e.target.files[0] || null
      if (preview()) URL.revokeObjectURL(preview())
      file.set(f); preview.set(f ? URL.createObjectURL(f) : '')
    }
    async function submit(e) {
      const form = e.target
      error.set(''); busy.set(true)
      try {
        const data = new FormData()
        data.set('body', text()); data.set('visibility', audience())
        if (file()) data.set('image', file())
        const post = await api('POST', '/posts', data)
        text.set(''); pick({ target: { files: [] } }); form.reset()
        ctx.emit('posted', post)
      } catch (err) { error.set(err.message) } finally { busy.set(false) }
    }
    return { session, text, audience, file, preview, error, busy, pick, submit }
  },
})

component('k-post', {
  props: ['post'],
  template: `
    <article class="card post">
      <header class="row">
        <k-avatar :user="post.author"></k-avatar>
        <div class="grow">
          <a class="name" :href="'/u/' + post.author.id">{{ post.author.name }}</a>
          <div class="muted small">{{ ago(post.createdAt) }} · {{ post.visibility === 'public' ? 'Public' : 'Friends' }}</div>
        </div>
        <button class="link danger" a-if="post.mine" @click="remove()">Delete</button>
      </header>
      <p class="body" a-if="post.body">{{ post.body }}</p>
      <img class="photo" a-if="post.image" :src="post.image" alt="Photo posted by {{ post.author.name }}" loading="lazy">
      <div class="stats muted small" a-if="post.likeCount || post.commentCount">
        <span a-if="post.likeCount">👍 {{ post.likeCount }}</span>
        <button class="link" a-if="post.commentCount" @click="toggle()">{{ post.commentCount }} comment{{ post.commentCount === 1 ? '' : 's' }}</button>
      </div>
      <div class="bar">
        <button :class="{ on: post.liked }" @click="like()">👍 {{ post.liked ? 'Liked' : 'Like' }}</button>
        <button @click="toggle()">💬 Comment</button>
      </div>
      <p class="error" a-if="error" role="alert">{{ error }}</p>
      <section class="comments" a-if="open">
        <div class="comment row" a-for="c in comments" a-key="c.id">
          <k-avatar :user="c.author" size="s"></k-avatar>
          <div class="bubble"><a class="name" :href="'/u/' + c.author.id">{{ c.author.name }}</a><span>{{ c.body }}</span></div>
          <button class="link danger small" a-if="c.mine" @click="removeComment(c.id)" aria-label="Delete comment">✕</button>
        </div>
        <form class="row" @submit.prevent="addComment()">
          <input a-model="draft" maxlength="1000" placeholder="Write a comment…" aria-label="Write a comment">
          <button class="primary" :disabled="!draft.trim()">Send</button>
        </form>
      </section>
    </article>`,
  setup(props, ctx) {
    const comments = store([]), open = signal(false), draft = signal(''), error = signal('')
    const p = () => props.post() // a store proxy: writes update the page
    async function guard(fn) { error.set(''); try { await fn() } catch (e) { error.set(e.message) } }
    async function loadComments() {
      const r = await api('GET', `/posts/${p().id}/comments`)
      comments.splice(0, comments.length, ...r.data)
    }
    return {
      comments, open, draft, error, ago,
      like: () => guard(async () => {
        const r = await api(p().liked ? 'DELETE' : 'POST', `/posts/${p().id}/like`)
        p().liked = r.liked; p().likeCount = r.likeCount
      }),
      toggle: () => guard(async () => {
        if (!open()) await loadComments()
        open.set(!open())
      }),
      addComment: () => guard(async () => {
        const c = await api('POST', `/posts/${p().id}/comments`, { body: draft() })
        comments.push(c); p().commentCount = comments.length; draft.set('')
      }),
      removeComment: (id) => guard(async () => {
        await api('DELETE', `/comments/${id}`)
        const i = comments.findIndex((c) => c.id === id)
        if (i >= 0) comments.splice(i, 1)
        p().commentCount = comments.length
      }),
      remove: () => guard(async () => {
        if (!confirm('Delete this post?')) return
        await api('DELETE', `/posts/${p().id}`)
        ctx.emit('deleted', p().id)
      }),
    }
  },
})

/** A cursor-paged list of posts. `path` is the API path, e.g. "/posts/feed". */
component('k-timeline', {
  props: ['path', 'composer', 'empty'],
  template: `
    <k-composer a-if="composer" @posted="add($event)"></k-composer>
    <k-post a-for="p in posts" a-key="p.id" :post="p" @deleted="drop($event)"></k-post>
    <p class="card muted" a-if="loaded && !posts.length">{{ empty || 'Nothing here yet.' }}</p>
    <p class="error" a-if="error" role="alert">{{ error }}</p>
    <p class="center"><button a-if="cursor" :disabled="loading" @click="more()">{{ loading ? 'Loading…' : 'Load more' }}</button></p>`,
  setup(props) {
    const posts = store([]), cursor = signal(null), loading = signal(false), loaded = signal(false), error = signal('')
    async function more() {
      loading.set(true); error.set('')
      try {
        const sep = props.path().includes('?') ? '&' : '?'
        const r = await api('GET', `${props.path()}${sep}limit=10${cursor() ? '&before=' + cursor() : ''}`)
        for (const p of r.data) posts.push(p)
        cursor.set(r.nextCursor); loaded.set(true)
      } catch (e) { error.set(e.message) } finally { loading.set(false) }
    }
    onMount(more)
    return {
      posts, cursor, loading, loaded, error, more,
      add: (post) => posts.unshift(post),
      drop: (id) => { const i = posts.findIndex((p) => p.id === id); if (i >= 0) posts.splice(i, 1) },
    }
  },
})

component('k-feed', {
  template: `<k-timeline path="/posts/feed" :composer="true" empty="Your feed is empty. Post something, or find friends with the search box."></k-timeline>`,
})
