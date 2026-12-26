// Keeps the app and what was last seen on the phone, and shows notifications.
const SHELL = 'shell-{{version}}'
const DATA = 'data' // emptied when someone signs out
const FILES = [/*files*/]

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (e) => {
  // Takes over from any earlier service worker at this address, including
  // one of another app, and drops everything it saved.
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== SHELL) await caches.delete(k)
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== location.origin) return
  if (url.pathname.startsWith('/api/')) {
    if (/^\/api\/(hello|live|export|backup|invite|notifications|phone|outside|google|photos|weather|connections|programs|hooks|screens|helper|inventory|v1)/.test(url.pathname)) return
    e.respondWith(url.pathname.startsWith('/api/pictures/') ? kept(e.request) : fresh(e))
    return
  }
  if (url.pathname.startsWith('/food/')) return e.respondWith(kept(e.request))
  let page = url.pathname
  if (e.request.mode === 'navigate') page = page.startsWith('/calendar') && !page.startsWith('/calendar-link') ? '/calendar' : page.startsWith('/calendar-link') ? null : '/'
  if (page && FILES.includes(page)) e.respondWith(caches.open(SHELL).then((c) => c.match(page)).then((r) => r || fetch(e.request)))
})

// Pictures never change, so one download is enough.
async function kept(request) {
  const c = await caches.open(DATA)
  const had = await c.match(request)
  if (had) return had
  const r = await fetch(request)
  if (r.ok) await c.put(request, r.clone())
  return r
}

// Everything else comes from the server. With a bad connection, the phone
// shows what it saw last, after four seconds at most.
async function fresh(e) {
  const c = await caches.open(DATA)
  const net = fetch(e.request).then(async (r) => {
    if (r.ok) await c.put(e.request, r.clone())
    else if (r.status === 401) await caches.delete(DATA)
    return r
  })
  e.waitUntil(net.catch(() => {}))
  const old = async () => {
    const r = await c.match(e.request)
    if (!r) return null
    const h = new Headers(r.headers)
    h.set('X-From-Phone', '1')
    return new Response(await r.blob(), { status: 200, headers: h })
  }
  let timer
  const late = new Promise((done) => { timer = setTimeout(() => done('late'), 4000) })
  try {
    const first = await Promise.race([net, late])
    if (first !== 'late') return first
    return (await old()) || (await net)
  } catch (err) {
    const r = await old()
    if (r) return r
    throw err
  } finally {
    clearTimeout(timer)
  }
}

self.addEventListener('push', (e) => {
  let n = {}
  try { n = e.data.json() } catch { n = { title: 'VA Family', body: '' } }
  e.waitUntil(self.registration.showNotification(n.title, { body: n.body, tag: n.tag || undefined, renotify: !!n.tag, icon: (n.open || '').startsWith('/calendar') ? '/icons/calendar-192.png' : '/icons/family-192.png', data: { open: n.open || '/' } }))
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const target = new URL(e.notification.data?.open || '/', location.origin)
  if (target.origin !== location.origin) return
  e.waitUntil((async () => {
    for (const w of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
      if (new URL(w.url).pathname === target.pathname) {
        w.postMessage({ open: target.hash })
        return w.focus()
      }
    }
    return self.clients.openWindow(target.href)
  })())
})
