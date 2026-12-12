import { component, onMount, signal } from '/static/abyssal.js'
import { api } from '../api.js'
import { refreshSession } from '../session.js'

component('k-profile', {
  template: `
    <p class="card error" a-if="error" role="alert">{{ error }}</p>
    <div a-if="profile">
      <section class="card profile">
        <div class="row">
          <k-avatar :user="profile" size="l"></k-avatar>
          <div class="grow">
            <h1>{{ profile.name }}</h1>
            <p class="muted">{{ profile.friendCount }} friend{{ profile.friendCount === 1 ? '' : 's' }} · {{ profile.postCount }} post{{ profile.postCount === 1 ? '' : 's' }}</p>
          </div>
          <k-friend-button :user-id="profile.id" :state="profile.friendship" @changed="reload()"></k-friend-button>
          <button a-if="profile.friendship === 'self' && !editing" @click="edit()">Edit profile</button>
        </div>
        <p class="bio" a-if="profile.bio && !editing">{{ profile.bio }}</p>
        <form a-if="editing" @submit.prevent="save()">
          <label>Name <input a-model="name" maxlength="60" required></label>
          <label>Bio <textarea a-model="bio" rows="3" maxlength="300"></textarea></label>
          <label>Profile photo <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" @change="pick($event)"></label>
          <p class="error" a-if="saveError" role="alert">{{ saveError }}</p>
          <div class="row"><button class="primary" :disabled="saving">Save</button><button type="button" @click="editing = false">Cancel</button></div>
        </form>
      </section>
      <k-timeline :path="'/users/' + profile.id + '/posts'" :composer="profile.friendship === 'self'" empty="No posts to show."></k-timeline>
    </div>`,
  setup(props, ctx) {
    const id = ctx.router.route().params.id
    const profile = signal(null), error = signal(''), editing = signal(false)
    const name = signal(''), bio = signal(''), avatar = signal(null), saving = signal(false), saveError = signal('')
    async function reload() {
      try { profile.set(await api('GET', `/users/${id}`)) } catch (e) { error.set(e.status === 404 ? 'This profile is not available.' : e.message) }
    }
    onMount(reload)
    return {
      profile, error, editing, name, bio, saving, saveError, reload,
      edit() { name.set(profile().name); bio.set(profile().bio); avatar.set(null); saveError.set(''); editing.set(true) },
      pick(e) { avatar.set(e.target.files[0] || null) },
      async save() {
        saving.set(true); saveError.set('')
        try {
          const data = new FormData()
          data.set('name', name()); data.set('bio', bio())
          if (avatar()) data.set('avatar', avatar())
          await api('PATCH', '/users/me', data)
          await Promise.all([reload(), refreshSession()])
          editing.set(false)
        } catch (e) { saveError.set(e.message) } finally { saving.set(false) }
      },
    }
  },
})
