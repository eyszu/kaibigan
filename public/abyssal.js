/*! Abyssal 0.1.0 — template-first UI with fine-grained signals. MIT */
/* Modified for Kaibigan: adds router() and <router-view> (see the Router section). Everything else is unchanged. */

const VERSION = '0.1.0';
const KIND = Symbol('abyssal.kind');
const META = Symbol('abyssal.meta');
const ITER = Symbol('abyssal.iter');
const SCOPE = Symbol('abyssal.scope');

const state = { observer: null, owner: null, batch: 0, flushing: false, queue: new Set(), debug: false };
let uid = 0;
let errorHandler = null;
const warned = new Set();
const customDirectives = new Map();
const registry = new Map();
const compiled = new WeakSet();
const exprCache = new Map();

/* ───────────────────────── Debug plumbing ───────────────────────── */

const live = [];
const history = [];

function note(type, data) {
  if (!state.debug) return;
  history.push({ at: Date.now(), type, ...data });
  if (history.length > 500) history.shift();
}
function register(o) {
  if (typeof WeakRef !== 'undefined') live.push(new WeakRef(o));
}
function warnOnce(key, ...args) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(...args);
}
function describe(o) {
  return {
    kind: o.kind,
    name: o.name,
    subscribers: o.subs ? o.subs.size : '',
    dependencies: o.sources ? o.sources.size : '',
    runs: o.runs ?? '',
  };
}
function flash(el) {
  if (el && el.animate) {
    try {
      el.animate([{ outline: '2px solid #22d3ee', outlineOffset: '1px' }, { outline: '2px solid transparent', outlineOffset: '1px' }], { duration: 700 });
    } catch (_) { /* ignore */ }
  }
}
function logWrite(meta, prev, next) {
  note('write', { name: meta.name, prev, next });
  console.log('%c⟳ %s', 'color:#8b5cf6;font-weight:600', meta.name, prev, '→', next);
}
function snapshot(rec) {
  const chain = [];
  for (let s = rec; s; s = s.parent) chain.unshift(s);
  const out = {};
  for (const s of chain) {
    for (const k of Object.keys(s.locals)) {
      const v = s.locals[k];
      out[k] = typeof v === 'function' && v[KIND] ? v.peek() : v;
    }
  }
  return out;
}
function availableNames(rec) {
  return Object.keys(snapshot(rec)).join(', ') || '(empty)';
}
function fail(err, info = {}) {
  if (errorHandler) {
    try { errorHandler(err, info); } catch (_) { /* ignore */ }
    return;
  }
  const where = [
    info.dir && `${info.dir}${info.expr != null && info.expr !== '' ? `="${info.expr}"` : ''}`,
    info.el && info.el.localName && `on <${info.el.localName}>`,
  ].filter(Boolean).join(' ');
  const msg = `[Abyssal] ${where ? where + ': ' : ''}${(err && err.message) || err}`;
  if (info.el) console.error(msg, info.el, err);
  else console.error(msg, err);
}

/* ───────────────────────── Reactive core ───────────────────────── */

class Owner {
  constructor(name) {
    this.name = name;
    this.parent = state.owner;
    this.children = new Set();
    this.cleanups = [];
    this.disposed = false;
    if (this.parent) this.parent.children.add(this);
  }
  reset() {
    for (const c of [...this.children]) c.dispose();
    this.children.clear();
    const fns = this.cleanups;
    this.cleanups = [];
    for (let i = fns.length - 1; i >= 0; i--) {
      try { fns[i](); } catch (e) { fail(e, { dir: `cleanup in ${this.name}` }); }
    }
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.reset();
    if (this.parent) this.parent.children.delete(this);
  }
}

class Effect extends Owner {
  constructor(fn, name, el) {
    super(name);
    this.fn = fn;
    this.el = el;
    this.kind = 'effect';
    this.sources = new Set();
    this.runs = 0;
    if (state.debug) register(this);
  }
  notify() {
    if (this.disposed) return;
    state.queue.add(this);
    if (!state.batch) flush();
  }
  dispose() {
    unsubscribe(this);
    super.dispose();
  }
  run() {
    if (this.disposed) return;
    unsubscribe(this);
    this.reset();
    const po = state.owner, pb = state.observer;
    state.owner = this;
    state.observer = this;
    this.runs++;
    if (state.debug && this.runs > 1) {
      note('effect', { name: this.name, run: this.runs });
      console.debug('%c↻ %s %c(run #%d)', 'color:#06b6d4', this.name, 'color:gray', this.runs);
    }
    try {
      this.fn();
    } catch (err) {
      fail(err, { el: this.el, dir: this.name });
    } finally {
      state.owner = po;
      state.observer = pb;
    }
  }
}

class Computed {
  constructor(fn, name) {
    this.fn = fn;
    this.sources = new Set();
    this.subs = new Set();
    this.dirty = true;
    this.computing = false;
    this.value = undefined;
    this.meta = { id: ++uid, kind: 'computed', name: name || `computed#${uid}`, subs: this.subs, auto: !name };
  }
  notify() {
    if (!this.dirty) {
      this.dirty = true;
      notifyAll(this.subs);
    }
  }
  get() {
    track(this.subs);
    if (this.dirty) {
      if (this.computing) throw new Error(`Circular dependency in computed "${this.meta.name}"`);
      this.compute();
    }
    return this.value;
  }
  compute() {
    unsubscribe(this);
    const prev = state.observer;
    state.observer = this;
    this.computing = true;
    try {
      this.value = this.fn();
      this.dirty = false;
    } finally {
      state.observer = prev;
      this.computing = false;
    }
  }
}

function track(subs) {
  const o = state.observer;
  if (o) {
    subs.add(o);
    o.sources.add(subs);
  }
}
function unsubscribe(o) {
  for (const s of o.sources) s.delete(o);
  o.sources.clear();
}
function notifyAll(subs) {
  state.batch++;
  try {
    for (const o of [...subs]) o.notify();
  } finally {
    state.batch--;
    if (!state.batch) flush();
  }
}
function flush() {
  if (state.flushing) return;
  state.flushing = true;
  let passes = 0;
  try {
    while (state.queue.size) {
      if (++passes > 1000) {
        const names = [...state.queue].map((e) => e.name).slice(0, 5).join(' | ');
        state.queue.clear();
        throw new Error(`[Abyssal] Infinite update loop: effects still pending after 1000 passes (${names}). An effect probably writes a signal that it also reads.`);
      }
      const list = [...state.queue];
      state.queue.clear();
      for (const e of list) e.run();
    }
  } finally {
    state.flushing = false;
  }
}

const kindOf = (v) => (typeof v === 'function' ? v[KIND] : undefined);
export const isSignal = (v) => kindOf(v) === 'signal' || kindOf(v) === 'computed';

export function signal(initial, opts = {}) {
  const meta = { id: ++uid, kind: 'signal', name: opts.name || `signal#${uid}`, subs: new Set(), auto: !opts.name };
  const equals = opts.equals === undefined ? Object.is : opts.equals;
  let value = initial;
  const read = () => { track(meta.subs); return value; };
  read.peek = () => value;
  read.set = (next) => {
    if (equals !== false && equals(value, next)) return next;
    if (state.debug && state.observer instanceof Computed) {
      warnOnce('cw:' + meta.name, `[Abyssal] Writing "${meta.name}" inside a computed. Computeds must be pure — use effect() or an event handler for side effects.`);
    }
    const prev = value;
    value = next;
    if (state.debug) logWrite(meta, prev, next);
    notifyAll(meta.subs);
    return next;
  };
  read.update = (fn) => read.set(fn(value));
  read.toJSON = () => value;
  read[KIND] = 'signal';
  read[META] = meta;
  if (state.debug) register(meta);
  return read;
}

export function computed(fn, opts = {}) {
  const c = new Computed(fn, opts.name);
  const read = () => c.get();
  read.peek = () => untrack(() => c.get());
  read.toJSON = () => untrack(() => c.get());
  read[KIND] = 'computed';
  read[META] = c.meta;
  if (state.owner) state.owner.cleanups.push(() => unsubscribe(c));
  if (state.debug) register(c.meta);
  return read;
}

function createEffect(fn, name, el) {
  const e = new Effect(fn, name, el);
  e.run();
  return e;
}
export function effect(fn, opts) {
  const name = typeof opts === 'string' ? opts : (opts && opts.name) || `effect#${++uid}`;
  const e = createEffect(fn, name);
  return () => e.dispose();
}

export function batch(fn) {
  state.batch++;
  try {
    return fn();
  } finally {
    state.batch--;
    if (!state.batch) flush();
  }
}
export function untrack(fn) {
  const p = state.observer;
  state.observer = null;
  try { return fn(); } finally { state.observer = p; }
}
export function createRoot(fn) {
  const prev = state.owner;
  state.owner = null;
  const o = new Owner('root');
  state.owner = o;
  try { fn(() => o.dispose()); } finally { state.owner = prev; }
  return o;
}
export function onCleanup(fn) {
  if (state.owner) state.owner.cleanups.push(fn);
  else if (state.debug) warnOnce('oc', '[Abyssal] onCleanup() called outside of a component, effect or root — it will never run.');
}
export function onMount(fn) {
  const o = state.owner;
  queueMicrotask(() => {
    const r = untrack(fn);
    if (typeof r === 'function' && o) o.cleanups.push(r);
  });
}
export function watch(source, cb, opts = {}) {
  let first = true, prev;
  return effect(() => {
    const v = source();
    untrack(() => {
      if (first && !opts.immediate) { first = false; prev = v; return; }
      first = false;
      const p = prev;
      prev = v;
      cb(v, p);
    });
  }, opts.name || 'watch');
}

/* Deep reactive object/array. Reads are tracked per key, writes notify per key. */
export function store(init, opts = {}) {
  const cache = new WeakMap();
  function wrap(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    const hit = cache.get(obj);
    if (hit) return hit;
    const keySubs = new Map();
    const subsFor = (k) => { let s = keySubs.get(k); if (!s) keySubs.set(k, (s = new Set())); return s; };
    const ping = (k) => { const s = keySubs.get(k); if (s) notifyAll(s); };
    const label = opts.name || 'store';
    const p = new Proxy(obj, {
      get(t, k, r) {
        if (typeof k === 'symbol') return Reflect.get(t, k, r);
        track(subsFor(k));
        return wrap(t[k]);
      },
      has(t, k) { if (typeof k !== 'symbol') track(subsFor(k)); return k in t; },
      ownKeys(t) { track(subsFor(ITER)); return Reflect.ownKeys(t); },
      set(t, k, v) {
        if (typeof k === 'symbol') { t[k] = v; return true; }
        const had = Object.prototype.hasOwnProperty.call(t, k);
        const prev = t[k];
        if (had && Object.is(prev, v)) return true;
        t[k] = v;
        if (state.debug) logWrite({ name: `${label}.${String(k)}` }, prev, v);
        batch(() => {
          ping(k);
          if (!had) { ping(ITER); if (Array.isArray(t)) ping('length'); }
          if (Array.isArray(t) && k === 'length') ping(ITER);
        });
        return true;
      },
      deleteProperty(t, k) {
        const had = Object.prototype.hasOwnProperty.call(t, k);
        const ok = delete t[k];
        if (had) batch(() => { ping(k); ping(ITER); if (Array.isArray(t)) ping('length'); });
        return ok;
      },
    });
    cache.set(obj, p);
    return p;
  }
  return wrap(init);
}

/* Async data. Works with ANY promise source — axios, fetch, your own client.
   The fetcher gets { signal } (an AbortSignal) so stale requests are cancelled. */
export function resource(fetcher, opts = {}) {
  const name = opts.name || `resource#${++uid}`;
  const data = signal(opts.initial, { name: `${name}.data` });
  const loading = signal(false, { name: `${name}.loading` });
  const error = signal(undefined, { name: `${name}.error` });
  const tick = signal(0, { name: `${name}.tick` });
  let run = 0;
  const stop = effect(() => {
    tick();
    const id = ++run;
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    onCleanup(() => ctl && ctl.abort());
    let p;
    try { p = Promise.resolve(fetcher({ signal: ctl && ctl.signal })); } catch (e) { p = Promise.reject(e); }
    untrack(() => batch(() => { loading.set(true); error.set(undefined); }));
    p.then(
      (v) => { if (id === run) batch(() => { data.set(v); loading.set(false); }); },
      (e) => {
        if (id !== run) return;
        batch(() => { error.set(e); loading.set(false); });
        if (state.debug) console.warn(`[Abyssal] ${name} failed:`, e);
      },
    );
  }, name);
  return {
    get data() { return data(); },
    get loading() { return loading(); },
    get error() { return error(); },
    refetch: () => tick.update((n) => n + 1),
    mutate: (v) => data.set(v),
    stop,
  };
}

/* ───────────────────────── Scopes & expressions ───────────────────────── */

function findOwner(rec, k) {
  for (let s = rec; s; s = s.parent) if (Object.prototype.hasOwnProperty.call(s.locals, k)) return s;
  return null;
}

function createScope(parent, locals, name) {
  const rec = { parent, locals, name };
  rec.proxy = new Proxy(locals, {
    has(t, k) {
      if (typeof k !== 'string' || k === '$event') return false;
      return findOwner(rec, k) !== null || !(k in globalThis);
    },
    get(t, k) {
      if (typeof k === 'symbol') return k === SCOPE ? rec : undefined;
      const o = findOwner(rec, k);
      if (!o) {
        if (state.debug) warnOnce(`id:${rec.name}:${k}`, `[Abyssal] "${k}" is not defined in scope "${rec.name}". Available: ${availableNames(rec)}`);
        return undefined;
      }
      const v = o.locals[k];
      return typeof v === 'function' && v[KIND] ? v() : v;
    },
    set(t, k, v) {
      if (typeof k === 'symbol') return true;
      const o = findOwner(rec, k);
      if (!o) {
        locals[k] = v;
        if (state.debug) warnOnce(`as:${rec.name}:${k}`, `[Abyssal] Assigned to undeclared "${k}" in scope "${rec.name}". Created a plain (non-reactive) value — return signal() from setup() to make it reactive.`);
        return true;
      }
      const cur = o.locals[k];
      const kind = kindOf(cur);
      if (kind === 'signal') cur.set(v);
      else if (kind === 'computed') console.warn(`[Abyssal] "${k}" is a computed and is read-only.`);
      else {
        o.locals[k] = v;
        if (state.debug && (v === null || typeof v !== 'object')) {
          warnOnce(`nr:${rec.name}:${k}`, `[Abyssal] "${k}" is a plain value, so changing it will not update the view. Make it a signal() or put it inside a store().`);
        }
      }
      return true;
    },
  });
  return rec;
}

function nameLocals(locals, prefix) {
  for (const k of Object.keys(locals)) {
    const v = locals[k];
    if (isSignal(v) && v[META].auto) { v[META].name = `${prefix}.${k}`; v[META].auto = false; }
  }
}

function compileExpr(src, kind, info) {
  const key = kind + '\u0000' + src;
  let fn = exprCache.get(key);
  if (fn) return fn;
  const body =
    kind === 'value' ? `with($s){return (${src}\n)}`
      : kind === 'assign' ? `with($s){${src} = $event}`
        : `with($s){${src}\n}`;
  try {
    fn = new Function('$s', '$event', body);
  } catch (err) {
    fail(new SyntaxError(`Cannot parse expression: ${err.message}`), { ...info, expr: src });
    fn = () => undefined;
  }
  fn.kind = kind;
  exprCache.set(key, fn);
  return fn;
}

function evalExpr(fn, scope, info, $event) {
  try {
    return fn(scope.proxy, $event);
  } catch (err) {
    // Angular-1 style forgiveness for `a.b.c` on undefined — but loud in debug mode.
    if (fn.kind === 'value' && err instanceof TypeError && /undefined|null/.test(err.message)) {
      if (state.debug) warnOnce(`tf:${info.dir}:${info.expr}`, `[Abyssal] ${info.dir}="${info.expr}" evaluated to undefined because: ${err.message}`, info.el || '');
      return undefined;
    }
    fail(err, info);
    return undefined;
  }
}

const fmt = (v) => {
  if (v == null) return '';
  if (typeof v === 'object') { try { return JSON.stringify(v); } catch (_) { return String(v); } }
  return String(v);
};

/* ───────────────────────── Compiler ───────────────────────── */

const INTERP = /\{\{([\s\S]+?)\}\}/g;
function parseInterp(str) {
  if (!str.includes('{{')) return null;
  const parts = [];
  let last = 0, m;
  INTERP.lastIndex = 0;
  while ((m = INTERP.exec(str))) {
    if (m.index > last) parts.push(str.slice(last, m.index));
    parts.push({ expr: m[1].trim() });
    last = m.index + m[0].length;
  }
  if (last < str.length) parts.push(str.slice(last));
  return parts;
}
function compileInterp(parts, scope, el, dir) {
  const fns = parts.map((p) => (typeof p === 'string' ? p : { fn: compileExpr(p.expr, 'value', { el, dir }), src: p.expr }));
  return () => fns.map((p) => (typeof p === 'string' ? p : fmt(evalExpr(p.fn, scope, { el, dir, expr: p.src })))).join('');
}

function trace(el, scope, dir, expr) {
  if (!el || el.nodeType !== 1) return;
  let t = el.__abyssal;
  if (!t) {
    t = { scope: scope.proxy, bindings: [], get state() { return snapshot(scope); } };
    Object.defineProperty(el, '__abyssal', { value: t, configurable: true });
  }
  t.bindings.push(expr == null || expr === '' ? dir : `${dir}="${expr}"`);
}

function listen(el, evt, handler, opts) {
  el.addEventListener(evt, handler, opts);
  onCleanup(() => el.removeEventListener(evt, handler, opts));
}

function compileNode(node, scope) {
  if (compiled.has(node)) return;
  compiled.add(node);
  if (node.nodeType === 3) {
    const parts = parseInterp(node.data);
    if (!parts) return;
    const el = node.parentNode;
    const get = compileInterp(parts, scope, el, '{{ }}');
    if (el) trace(el, scope, '{{ }}', node.data.trim());
    createEffect(() => {
      const s = get();
      if (node.data !== s) node.data = s;
      if (state.debug) flash(node.parentNode);
    }, `{{ ${parts.filter((p) => typeof p !== 'string').map((p) => p.expr).join(' , ')} }}`, el);
    return;
  }
  if (node.nodeType === 1) compileElement(node, scope);
}
function compileChildren(parent, scope) {
  for (const c of Array.from(parent.childNodes)) compileNode(c, scope);
}

function compileElement(el, scope) {
  if (el.hasAttribute('a-ignore')) return;
  const tag = el.localName;
  if (tag === 'router-view') return directiveView(el, scope);
  if (tag === 'script' || tag === 'style' || tag === 'template') return;
  let v;
  if ((v = el.getAttribute('a-for')) != null) return directiveFor(el, scope, v);
  if ((v = el.getAttribute('a-if')) != null) return directiveIf(el, scope, v);
  const comp = registry.get(tag);
  for (const a of Array.from(el.attributes)) compileAttr(el, a, scope, comp);
  el.removeAttribute('a-cloak');
  if (comp) {
    mountComponent(el, comp, scope);
  } else {
    if (state.debug && tag.includes('-') && !(typeof customElements !== 'undefined' && customElements.get(tag))) {
      warnOnce('tag:' + tag, `[Abyssal] <${tag}> looks like a component but none is registered. Did you call component("${tag}", …) before mount()?`, el);
    }
    compileChildren(el, scope);
  }
}

const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const propNames = (def) => (Array.isArray(def.props) ? def.props : Object.keys(def.props || {}));
const isProp = (def, name) => !!def && propNames(def).includes(camel(name));

function bindValue(el, scope, dir, expr, apply) {
  const fn = compileExpr(expr, 'value', { el, dir });
  const info = { el, dir, expr };
  trace(el, scope, dir, expr);
  createEffect(() => {
    apply(evalExpr(fn, scope, info));
    if (state.debug) flash(el);
  }, `${dir}="${expr}"`, el);
}

function toClassList(v) {
  if (!v) return [];
  if (typeof v === 'string') return v.split(/\s+/).filter(Boolean);
  if (Array.isArray(v)) return v.flatMap(toClassList);
  return Object.keys(v).filter((k) => v[k]).flatMap((k) => k.split(/\s+/)).filter(Boolean);
}
function classApplier(el) {
  let prev = [];
  return (v) => {
    const next = toClassList(v);
    for (const c of prev) if (!next.includes(c)) el.classList.remove(c);
    for (const c of next) el.classList.add(c);
    prev = next;
  };
}
function styleApplier(el) {
  let prev = [];
  const set = (k, val) => (k.includes('-') ? el.style.setProperty(k, val) : (el.style[k] = val));
  return (v) => {
    const obj = v && typeof v === 'object' ? v : {};
    for (const k of prev) if (!(k in obj)) set(k, '');
    for (const k of Object.keys(obj)) set(k, obj[k] == null ? '' : obj[k]);
    prev = Object.keys(obj);
  };
}

const PROP_ATTRS = new Set(['value', 'checked', 'selected', 'disabled', 'indeterminate', 'hidden']);
const KEYS = { enter: 'Enter', esc: 'Escape', space: ' ', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', tab: 'Tab' };

function compileAttr(el, attr, scope, comp) {
  let name = attr.name;
  const value = attr.value;
  if (name[0] === '@') name = 'a-on:' + name.slice(1);
  else if (name[0] === ':') name = 'a-bind:' + name.slice(1);

  if (!name.startsWith('a-')) {
    const parts = parseInterp(value);
    if (!parts) return;
    if (comp && isProp(comp, name)) return;
    trace(el, scope, name, value);
    const get = compileInterp(parts, scope, el, name);
    createEffect(() => {
      const s = get();
      if (el.getAttribute(name) !== s) el.setAttribute(name, s);
      if (state.debug) flash(el);
    }, `${name}="${value}"`, el);
    return;
  }

  const [head, ...mods] = name.slice(2).split('.');
  const ci = head.indexOf(':');
  const dir = ci < 0 ? head : head.slice(0, ci);
  const arg = ci < 0 ? '' : head.slice(ci + 1);

  switch (dir) {
    case 'text':
      return bindValue(el, scope, 'a-text', value, (v) => { const s = fmt(v); if (el.textContent !== s) el.textContent = s; });
    case 'html':
      return bindValue(el, scope, 'a-html', value, (v) => { el.innerHTML = v == null ? '' : String(v); });
    case 'show':
      return bindValue(el, scope, 'a-show', value, (v) => { el.style.display = v ? '' : 'none'; });
    case 'class':
      return bindValue(el, scope, 'a-class', value, classApplier(el));
    case 'style':
      return bindValue(el, scope, 'a-style', value, styleApplier(el));
    case 'bind': {
      if (comp && isProp(comp, arg)) return;
      if (arg === 'class') return bindValue(el, scope, 'a-bind:class', value, classApplier(el));
      if (arg === 'style') return bindValue(el, scope, 'a-bind:style', value, styleApplier(el));
      return bindValue(el, scope, `a-bind:${arg}`, value, (v) => {
        if (PROP_ATTRS.has(arg) && arg in el) el[arg] = arg === 'value' ? (v == null ? '' : v) : !!v;
        else if (v === false || v == null) el.removeAttribute(arg);
        else el.setAttribute(arg, v === true ? '' : String(v));
      });
    }
    case 'on':
      return directiveOn(el, scope, arg, value, mods);
    case 'model':
      return directiveModel(el, scope, value, mods);
    case 'ref':
      scope.locals[value.trim()] = el;
      trace(el, scope, 'a-ref', value);
      return;
    case 'for': case 'if': case 'key': case 'cloak': case 'ignore': case 'slot':
      return;
    default: {
      const cd = customDirectives.get(dir);
      if (!cd) {
        if (state.debug) warnOnce(`ud:${dir}`, `[Abyssal] Unknown directive "a-${dir}" on <${el.localName}>. Built-ins: text html show class style bind on model ref if for key. Register custom ones with Abyssal.directive().`, el);
        return;
      }
      const fn = compileExpr(value || 'undefined', 'value', { el, dir: 'a-' + dir });
      const info = { el, dir: 'a-' + dir, expr: value };
      trace(el, scope, 'a-' + dir, value);
      try {
        cd({
          el, expr: value, arg, mods, scope: scope.proxy,
          get: () => evalExpr(fn, scope, info),
          effect: (f) => createEffect(f, `a-${dir}="${value}"`, el),
          onCleanup,
        });
      } catch (err) { fail(err, info); }
    }
  }
}

function directiveOn(el, scope, evt, expr, mods) {
  const info = { el, dir: `a-on:${evt}`, expr };
  const fn = compileExpr(expr, 'stmt', info);
  trace(el, scope, `a-on:${evt}`, expr);
  if (state.debug && /^[\w$.]+$/.test(expr.trim())) {
    warnOnce(`bare:${expr}`, `[Abyssal] a-on:${evt}="${expr}" only references "${expr}" — did you mean "${expr}()"?`, el);
  }
  const keys = mods.filter((m) => KEYS[m]);
  listen(el, evt, (e) => {
    if (mods.includes('self') && e.target !== el) return;
    if (keys.length && !keys.some((m) => e.key === KEYS[m])) return;
    if (mods.includes('prevent')) e.preventDefault();
    if (mods.includes('stop')) e.stopPropagation();
    note('event', { event: evt, expr });
    batch(() => evalExpr(fn, scope, info, e.__abyssal ? e.detail : e));
  }, { once: mods.includes('once') });
}

function directiveModel(el, scope, expr, mods) {
  const info = { el, dir: 'a-model', expr };
  const get = compileExpr(expr, 'value', info);
  const set = compileExpr(expr, 'assign', info);
  const tag = el.localName;
  const type = (el.type || '').toLowerCase();
  const isCheck = type === 'checkbox', isRadio = type === 'radio';
  const isNum = type === 'number' || type === 'range' || mods.includes('number');
  const evt = mods.includes('lazy') || tag === 'select' || isCheck || isRadio ? 'change' : 'input';
  trace(el, scope, 'a-model', expr);
  const apply = (v) => {
    if (isCheck) el.checked = !!v;
    else if (isRadio) el.checked = String(v) === el.value;
    else {
      const s = v == null ? '' : String(v);
      if (el.value !== s) el.value = s;
    }
  };
  createEffect(() => { apply(evalExpr(get, scope, info)); if (state.debug) flash(el); }, `a-model="${expr}"`, el);
  if (tag === 'select') queueMicrotask(() => apply(untrack(() => evalExpr(get, scope, info)))); // options may render after us
  listen(el, evt, () => {
    let v;
    if (isCheck) v = el.checked;
    else if (isRadio) { if (!el.checked) return; v = el.value; }
    else if (isNum) v = el.value === '' ? null : Number(el.value);
    else v = el.value;
    note('model', { expr, value: v });
    batch(() => evalExpr(set, scope, info, v));
  });
}

function directiveIf(el, scope, expr) {
  const info = { el, dir: 'a-if', expr };
  const tpl = el.cloneNode(true);
  tpl.removeAttribute('a-if');
  const anchor = document.createComment(` a-if: ${expr} `);
  el.replaceWith(anchor);
  const fn = compileExpr(expr, 'value', info);
  let node = null, root = null;
  const outer = state.owner;
  if (outer) outer.cleanups.push(() => { if (root) root.dispose(); });
  createEffect(() => {
    const ok = !!evalExpr(fn, scope, info);
    untrack(() => {
      if (ok && !node) {
        node = tpl.cloneNode(true);
        anchor.parentNode.insertBefore(node, anchor.nextSibling);
        root = createRoot(() => compileNode(node, scope));
      } else if (!ok && node) {
        root.dispose();
        node.remove();
        node = root = null;
      }
    });
  }, `a-if="${expr}"`, anchor);
}

function rangeNodes(e) {
  const nodes = [];
  for (let n = e.start; n; n = n.nextSibling) { nodes.push(n); if (n === e.end) break; }
  return nodes;
}

function directiveFor(el, scope, expr) {
  const info = { el, dir: 'a-for', expr };
  const m = /^\s*(?:\(\s*)?([\w$]+)\s*(?:,\s*([\w$]+)\s*)?\)?\s+in\s+([\s\S]+?)\s*$/.exec(expr);
  if (!m) {
    fail(new Error('Invalid a-for. Use "item in items" or "item, index in items".'), info);
    el.remove();
    return;
  }
  const [, itemName, idxName, listSrc] = m;
  const keySrc = el.getAttribute('a-key');
  const tpl = el.cloneNode(true);
  tpl.removeAttribute('a-for');
  tpl.removeAttribute('a-key');
  const anchor = document.createComment(` a-for: ${expr} `);
  el.replaceWith(anchor);
  const listFn = compileExpr(listSrc, 'value', info);
  const keyFn = keySrc ? compileExpr(keySrc, 'value', { el, dir: 'a-key', expr: keySrc }) : null;
  if (state.debug && !keyFn) {
    warnOnce('nokey:' + expr, `[Abyssal] a-for="${expr}" has no a-key. Rows are matched by index — add a-key="${itemName}.id" if rows hold state or can be reordered.`, anchor);
  }
  let entries = new Map();
  const outer = state.owner;
  if (outer) outer.cleanups.push(() => { for (const e of entries.values()) e.owner.dispose(); });

  const createEntry = (item, i) => {
    const itemSig = signal(item, { name: itemName });
    const idxSig = signal(i, { name: '$index' });
    const locals = { [itemName]: itemSig, $index: idxSig };
    if (idxName) locals[idxName] = idxSig;
    const child = createScope(scope, locals, 'a-for');
    const start = document.createComment(' item ');
    const end = document.createComment(' /item ');
    const node = tpl.cloneNode(true);
    const frag = document.createDocumentFragment();
    frag.append(start, node, end);
    const owner = createRoot(() => compileNode(node, child));
    return { start, end, owner, item: itemSig, index: idxSig };
  };

  createEffect(() => {
    const list = evalExpr(listFn, scope, info);
    let arr;
    if (list == null) arr = [];
    else if (typeof list === 'number') arr = Array.from({ length: list }, (_, i) => i);
    else if (Array.isArray(list) || typeof list[Symbol.iterator] === 'function') arr = Array.from(list);
    else { arr = []; if (state.debug) warnOnce('forobj:' + expr, `[Abyssal] a-for="${expr}" expects an array, got ${typeof list}.`, anchor); }

    untrack(() => {
      const next = new Map();
      const order = [];
      arr.forEach((item, i) => {
        let key = i;
        if (keyFn) {
          const tmp = createScope(scope, { [itemName]: item, [idxName || '$i']: i, $index: i }, 'a-key');
          key = evalExpr(keyFn, tmp, { el, dir: 'a-key', expr: keySrc });
          if (next.has(key)) {
            if (state.debug) console.warn(`[Abyssal] Duplicate a-key "${key}" in a-for="${expr}". Keys must be unique.`);
            key = `${key}__dup${i}`;
          }
        }
        let e = entries.get(key);
        if (e) { e.item.set(item); e.index.set(i); } else e = createEntry(item, i);
        next.set(key, e);
        order.push(e);
      });
      for (const [k, e] of entries) {
        if (!next.has(k)) { e.owner.dispose(); for (const n of rangeNodes(e)) n.remove(); }
      }
      entries = next;
      let cursor = anchor;
      for (const e of order) {
        if (e.start !== cursor.nextSibling) {
          const parent = anchor.parentNode;
          const before = cursor.nextSibling;
          for (const n of rangeNodes(e)) parent.insertBefore(n, before);
        }
        cursor = e.end;
      }
    });
  }, `a-for="${expr}"`, anchor);
}

/* ───────────────────────── Components ───────────────────────── */

export function component(tag, def) {
  tag = tag.toLowerCase();
  if (!tag.includes('-')) throw new Error(`[Abyssal] Component name "${tag}" needs a hyphen (e.g. "x-${tag}") so it can never clash with a native HTML tag.`);
  if (typeof def === 'function') def = { setup: def };
  registry.set(tag, def);
  return def;
}

function mountComponent(host, def, pscope) {
  const tag = host.localName;

  // 1. Slot content stays in the PARENT scope — compile it first.
  const groups = new Map();
  for (const n of Array.from(host.childNodes)) {
    const s = n.nodeType === 1 ? n.getAttribute('slot') || '' : '';
    if (!groups.has(s)) groups.set(s, document.createDocumentFragment());
    groups.get(s).appendChild(n);
  }
  for (const frag of groups.values()) compileChildren(frag, pscope);

  // 2. Props: each one is a read-only signal derived from the parent scope.
  const props = {};
  for (const p of propNames(def)) {
    const kebab = p.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
    const bound = host.getAttribute(':' + kebab) ?? host.getAttribute('a-bind:' + kebab);
    const dflt = Array.isArray(def.props) ? undefined : def.props[p] && def.props[p].default;
    if (bound != null) {
      const info = { el: host, dir: `:${kebab}`, expr: bound };
      const fn = compileExpr(bound, 'value', info);
      trace(host, pscope, `:${kebab}`, bound);
      props[p] = computed(() => { const v = evalExpr(fn, pscope, info); return v === undefined ? dflt : v; }, { name: `${tag}.${p}` });
    } else if (host.hasAttribute(kebab)) {
      const raw = host.getAttribute(kebab);
      const parts = parseInterp(raw);
      if (parts) {
        const get = compileInterp(parts, pscope, host, kebab);
        props[p] = computed(get, { name: `${tag}.${p}` });
      } else props[p] = signal(raw, { name: `${tag}.${p}` });
    } else {
      props[p] = signal(dflt, { name: `${tag}.${p}` });
    }
  }

  // 3. Setup inside the component's own owner.
  const prevOwner = state.owner;
  const owner = new Owner(tag);
  state.owner = owner;
  try {
    const mounts = [];
    const ctx = {
      el: host, props, name: tag,
      emit(name, detail) {
        const ev = new CustomEvent(name, { detail });
        ev.__abyssal = true;
        note('emit', { component: tag, event: name, detail });
        host.dispatchEvent(ev);
      },
      router: currentRouter,
      onMount: (fn) => mounts.push(fn),
      onCleanup: (fn) => owner.cleanups.push(fn),
    };
    let result = {};
    try {
      result = untrack(() => (def.setup ? def.setup(props, ctx) : {})) || {};
    } catch (err) {
      fail(err, { el: host, dir: `<${tag}> setup()` });
    }
    nameLocals(result, tag);
    const locals = { ...props, ...result };
    const scope = createScope(null, locals, tag);
    trace(host, scope, `<${tag}>`, '');
    host.setAttribute('a-mounted', '');

    // 4. Template
    let html = def.template || '';
    if (html[0] === '#') {
      const t = document.querySelector(html);
      if (!t) fail(new Error(`template "${html}" not found`), { el: host, dir: `<${tag}>` });
      html = t ? t.innerHTML : '';
    }
    const t = document.createElement('template');
    t.innerHTML = html;
    const content = t.content;
    for (const slot of Array.from(content.querySelectorAll('slot'))) {
      const g = groups.get(slot.getAttribute('name') || '');
      if (g && g.childNodes.length) slot.replaceWith(g);
      else slot.replaceWith(...Array.from(slot.childNodes));
    }
    compileChildren(content, scope);
    host.textContent = '';
    host.appendChild(content);

    queueMicrotask(() => {
      for (const fn of mounts) {
        try {
          const r = untrack(fn);
          if (typeof r === 'function') owner.cleanups.push(r);
        } catch (err) { fail(err, { el: host, dir: `<${tag}> onMount` }); }
      }
    });
  } finally {
    state.owner = prevOwner;
  }
}

export function directive(name, fn) {
  customDirectives.set(name, fn);
}

/* ───────────────────────── Router ─────────────────────────
 * Added for Kaibigan (not part of the original Abyssal).
 *
 *   const r = router([
 *     { path: '/', component: 'k-feed', meta: { auth: true }, title: 'Home' },
 *     { path: '/u/:id', component: 'k-profile' },
 *     { path: '*', component: 'k-notfound' },
 *   ], { guard(to, from) { if (to.meta.auth && !signedIn()) return '/login'; } });
 *
 *   <router-view></router-view>           renders the matched component
 *   <a href="/u/42">…</a>                 same-origin links navigate without a reload
 *   r.route()                             signal: { path, fullPath, query, hash, params, meta, component, title }
 *   r.navigate('/x') / r.replace('/x') / r.back()
 *
 * The view remounts when the path changes, not when only the query string does;
 * components that care read route().query inside an effect.
 * Inside components the router is available as ctx.router.
 * The server must answer every page URL with the same index.html.
 */
let currentRouter = null;

function compilePattern(path) {
  const names = [];
  const src = path.split('/').filter(Boolean).map((seg) => {
    if (seg === '*') { names.push('*'); return '(.*)'; }
    if (seg[0] === ':') { names.push(seg.slice(1)); return '([^/]+)'; }
    return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('/');
  return { names, re: new RegExp('^/' + src + '/?$') };
}

const safeDecode = (s) => { try { return decodeURIComponent(s); } catch (_) { return s; } };

export function router(routes, opts = {}) {
  if (typeof window === 'undefined') throw new Error('[Abyssal] router() needs a browser.');
  if (currentRouter) currentRouter.dispose();
  const table = routes.map((r) => ({ ...r, ...compilePattern(r.path) }));
  const route = signal(null, { name: 'route' });
  const EXTERNAL = opts.external || ['/api/', '/static/', '/uploads/'];

  function resolve(url) {
    const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : '/';
    let hit = null, params = {};
    for (const r of table) {
      const m = r.re.exec(path);
      if (!m) continue;
      hit = r;
      r.names.forEach((n, i) => { params[n] = safeDecode(m[i + 1] || ''); });
      break;
    }
    return {
      path, fullPath: path + url.search + url.hash, query: Object.fromEntries(url.searchParams), hash: url.hash,
      params, meta: (hit && hit.meta) || {}, component: hit ? hit.component : null, title: hit ? hit.title : undefined,
    };
  }

  function apply(href, mode, depth = 0) {
    const url = new URL(href, location.href);
    const next = resolve(url);
    if (opts.guard) {
      const to = untrack(() => opts.guard(next, route()));
      if (typeof to === 'string') {
        if (depth > 8) throw new Error(`[Abyssal] router guard redirected more than 8 times (last: ${to}).`);
        return apply(to, 'replace', depth + 1);
      }
    }
    const here = location.pathname + location.search + location.hash;
    const prev = route();
    if (mode === 'push' && next.fullPath !== here) window.history.pushState(null, '', next.fullPath);
    else if (mode === 'replace' && next.fullPath !== here) window.history.replaceState(null, '', next.fullPath);
    route.set(next);
    if (next.title) document.title = opts.title ? opts.title(next.title) : next.title;
    if (mode === 'push' && (!prev || prev.path !== next.path)) window.scrollTo(0, 0);
  }

  const onPop = () => apply(location.pathname + location.search + location.hash, 'pop');
  const onClick = (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download') || a.getAttribute('rel') === 'external') return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin || EXTERNAL.some((p) => url.pathname.startsWith(p))) return;
    if (url.pathname === location.pathname && url.search === location.search && url.hash) return; // in-page anchor
    e.preventDefault();
    apply(url.pathname + url.search + url.hash, 'push');
  };
  window.addEventListener('popstate', onPop);
  document.addEventListener('click', onClick);

  const api = {
    route,
    navigate: (to) => apply(to, 'push'),
    replace: (to) => apply(to, 'replace'),
    back: () => window.history.back(),
    dispose() {
      window.removeEventListener('popstate', onPop);
      document.removeEventListener('click', onClick);
      if (currentRouter === api) currentRouter = null;
    },
  };
  currentRouter = api;
  apply(location.pathname + location.search + location.hash, 'replace');
  return api;
}

function directiveView(el, scope) {
  if (!currentRouter) fail(new Error('<router-view> needs router([...]) to be called before mount().'), { el, dir: '<router-view>' });
  const r = currentRouter;
  const anchor = document.createComment(' router-view ');
  el.replaceWith(anchor);
  let node = null, root = null, key = null;
  const outer = state.owner;
  if (outer) outer.cleanups.push(() => { if (root) root.dispose(); });
  createEffect(() => {
    const cur = r.route();
    const next = cur && cur.component ? cur.path + '\0' + cur.component : null;
    untrack(() => {
      if (next === key) return; // query-only change: keep the page
      if (root) { root.dispose(); node.remove(); node = root = null; }
      key = next;
      if (!next) return;
      node = document.createElement(cur.component);
      anchor.parentNode.insertBefore(node, anchor.nextSibling);
      root = createRoot(() => compileNode(node, scope));
    });
  }, 'router-view', anchor);
}

/* ───────────────────────── Mount ───────────────────────── */

export function mount(target, setup, options = {}) {
  const el = typeof target === 'string' ? document.querySelector(target) : target;
  if (!el) throw new Error(`[Abyssal] mount target "${target}" was not found in the document.`);
  let scope;
  const root = createRoot(() => {
    const ctx = { el, onCleanup, onMount, router: currentRouter };
    let locals = {};
    try {
      locals = untrack(() => (typeof setup === 'function' ? setup(ctx) : setup)) || {};
    } catch (err) {
      fail(err, { el, dir: 'app setup()' });
    }
    nameLocals(locals, options.name || 'app');
    scope = createScope(null, locals, options.name || 'app');
    trace(el, scope, 'app', '');
    for (const a of Array.from(el.attributes)) compileAttr(el, a, scope, null);
    compileChildren(el, scope);
    el.removeAttribute('a-cloak');
  });
  return { el, scope: scope.proxy, get state() { return snapshot(scope); }, dispose: () => root.dispose() };
}

/* ───────────────────────── Debug API ───────────────────────── */

function debug(on = true) {
  state.debug = !!on;
  if (typeof window === 'undefined') return;
  if (on) {
    window.$abyssal = {
      version: VERSION,
      history,
      /** Table of every live signal / computed / effect with subscriber counts. */
      graph() {
        const rows = [];
        for (let i = live.length - 1; i >= 0; i--) {
          const o = live[i].deref();
          if (!o || o.disposed) live.splice(i, 1);
          else rows.unshift(describe(o));
        }
        console.table(rows);
        return rows;
      },
      /** Current plain-value state visible to an element (or its nearest bound ancestor). */
      inspect(el) {
        for (let n = el; n; n = n.parentNode) if (n.__abyssal) return { element: n, bindings: n.__abyssal.bindings, state: n.__abyssal.state };
        return null;
      },
    };
    console.log('%c🌊 Abyssal debug ON %c— writes ⟳, updates ↻, DOM flashes cyan. Try $abyssal.graph(), $abyssal.inspect($0), or $0.__abyssal.state', 'color:#22d3ee;font-weight:700', 'color:gray');
  } else {
    delete window.$abyssal;
  }
}

export const Abyssal = {
  version: VERSION,
  signal, computed, effect, batch, untrack, createRoot, onCleanup, onMount, watch,
  store, resource, component, directive, mount, isSignal, router,
  debug,
  onError(fn) { errorHandler = fn; },
};

if (typeof window !== 'undefined') {
  window.Abyssal = Abyssal;
  try {
    if (/[?&]abyssal-debug\b/.test(location.search) || localStorage.getItem('abyssal-debug') === '1') debug(true);
  } catch (_) { /* storage blocked */ }
}

export default Abyssal;
