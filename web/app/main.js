import { h, fill, icon, api, app, state, onChange, listen, wakeUp, flush, waitingCount, need, D, shows, isParent } from './base.js'
import { t, tn, useLanguage, deviceLanguage } from './texts.js'
import { toast, fail, sheet } from './ui.js'
import { welcome, signIn, invite, outsideWords } from './door.js'
import home from './home.js'
import calendar from './calendar.js'
import tasks from './tasks.js'
import shopping from './shopping.js'
import budget from './budget.js'
import { recipes, pantry } from './food.js'
import { meals } from './planner.js'
import { week, notes, posts, news, contacts, family } from './around.js'
import pocket from './pocket.js'
import settings, { guide } from './settings.js'
import wall from './wall.js'
import { connections, where, connected } from './connections.js'
import { openHelper, helperOn } from './helper.js'
import { slideIn, slideMark, open } from './motion.js'

const pages = {
  home: { title: 'Home', icon: 'home', view: home },
  calendar: { title: 'Calendar', icon: 'calendar', view: calendar },
  tasks: { title: 'Tasks', icon: 'tasks', view: tasks },
  shopping: { title: 'Shopping', icon: 'cart', view: shopping },
  budget: { title: 'Budget', icon: 'wallet', view: budget },
  meals: { title: 'Meals', icon: 'meals', view: meals },
  recipes: { title: 'Recipes', icon: 'recipe', view: recipes },
  pantry: { title: 'Pantry', icon: 'pantry', view: pantry },
  week: { title: 'Week plan', icon: 'week', view: week },
  pocket: { title: 'Pocket money', icon: 'coins', view: pocket },
  notes: { title: 'Notes', icon: 'note', view: notes },
  posts: { title: 'Posts', icon: 'post', view: posts, part: 'notes' },
  contacts: { title: 'Contacts', icon: 'phone', view: contacts },
  family: { title: 'Family', icon: 'people', view: family },
  news: { title: 'Notifications', icon: 'bell', view: news },
  wall: { title: 'Wall display', icon: 'screen', view: wall },
  where: { title: 'Where is it?', icon: 'search', view: where },
  connections: { title: 'Connections', icon: 'link', view: connections },
  settings: { title: 'Settings', icon: 'gear', view: settings },
  more: { title: 'More', icon: 'more', view: more },
}
// Parts the family can hide. Their pages, blocks and buttons disappear, their data stays.
const canHide = ['budget', 'pocket', 'meals', 'recipes', 'pantry', 'week', 'notes', 'wall', 'connections']
const partOf = (k) => pages[k].part || (canHide.includes(k) ? k : '')
const visible = (k) => (!partOf(k) || shows(partOf(k))) && (k !== 'connections' || isParent()) && (k !== 'where' || connected('homebox') && shows('connections'))
// The room of a page decides its colours, see the start of style.css.
const rooms = { calendar: 'calendar', week: 'calendar', tasks: 'tasks', shopping: 'shopping', budget: 'budget', pocket: 'pocket', meals: 'kitchen', recipes: 'kitchen', pantry: 'kitchen', notes: 'board', posts: 'board', news: 'board', where: 'office', connections: 'office', settings: 'office', wall: 'office' }
const roomOf = (k) => (solo ? 'calendar' : rooms[k] || 'home')
const main4 = ['home', 'calendar', 'tasks', 'shopping']
const solo = app === 'calendar' // the calendar on its own
const root = document.getElementById('app')
let stop = null
let tapped = null, before = '' // the tile that was tapped, and the page that was open

function more(page) {
  page.body.append(h('div', { class: 'tiles' }, Object.entries(pages).filter(([k]) => !main4.includes(k) && k !== 'more' && visible(k)).map(([k, p]) => h('a', { class: 'tile', href: '#/' + k, 'data-tint': roomOf(k), onclick: (e) => { tapped = e.currentTarget.getBoundingClientRect() } }, icon(p.icon), h('span', {}, t(p.title), k === 'news' && badge())))))
}

const badge = () => h('span', { class: 'badge', 'data-badge': '', hidden: !state.news }, String(state.news || ''))
function badges() {
  document.querySelectorAll('[data-badge]').forEach((b) => { b.hidden = !state.news; b.textContent = String(state.news || '') })
  if (state.news) navigator.setAppBadge?.(state.news).catch(() => {}); else navigator.clearAppBadge?.().catch(() => {})
}

// The plus on the first page: everything that is added often. "#/tasks/new"
// opens a page with its form.
function quickAdd() {
  const list = [['shopping', 'cart', t('Something to buy')], ['tasks', 'tasks', t('Task')], ['calendar', 'calendar', t('Event')], ['budget', 'wallet', t('Expense')], ['meals', 'meals', t('Meal')], ['recipes', 'recipe', t('Recipe')], ['week', 'week', t('Week plan entry')], ['posts', 'post', t('Post')], ['notes', 'note', t('Note')], ['family', 'people', t('Person')]]
  sheet(t('What would you like to add?'), (body, close) => body.append(h('div', { class: 'tiles' }, helperOn() && h('button', { type: 'button', class: 'tile wide', onclick: () => { close(); openHelper() } }, icon('wand'), t('Say it in one sentence')), list.filter(([k]) => visible(k) && (isParent() || !['budget', 'family'].includes(k))).map(([k, name, text]) => h('a', { class: 'tile', href: `#/${k}/new`, 'data-tint': roomOf(k), onclick: close }, icon(name), text)))))
}

function shell() {
  const links = solo ? ['calendar', 'settings'] : Object.keys(pages).filter((k) => k !== 'more' && visible(k))
  const link = (k) => h('a', { href: '#/' + k, 'data-page': k }, icon(pages[k].icon), h('span', {}, t(pages[k].title)), k === 'news' && badge())
  fill(root,
    h('nav', { class: 'side', 'aria-label': t('Pages') }, h('a', { class: 'brand', href: '#/' }, h('img', { src: solo ? '/icons/calendar-192.png' : '/icons/family-192.png', alt: '' }), h('span', {}, solo ? 'Our Calendar' : 'VA Family Tracker')), links.map(link), helperOn() && h('button', { type: 'button', class: 'side-helper', onclick: openHelper, title: t('Ctrl + K') }, icon('wand'), h('span', {}, t('Helper')))),
    h('main', { id: 'main' }),
    !solo && h('nav', { class: 'tabs', 'aria-label': t('Pages') }, [...main4, 'more'].map(link)))
}

async function show() {
  const [, name = '', ...params] = location.hash.replace(/^#/, '').split('/')
  const key = pages[name] && visible(name) && (!solo || ['calendar', 'settings'].includes(name)) ? name : solo ? 'calendar' : 'home'
  const p = pages[key]
  stop?.()
  const cleanups = []
  let gone = false
  stop = () => { gone = true; cleanups.forEach((c) => c()) }
  document.querySelectorAll('dialog[open]').forEach((d) => d.close())
  const from = before, tile = tapped
  before = key; tapped = null
  document.documentElement.dataset.room = roomOf(key)
  const title = h('h1', {}, t(p.title)), actions = h('div', { class: 'actions' }), body = h('div', { class: 'body' })
  const lead = main4.includes(key) || key === 'more' || solo && key === 'calendar' ? null : h('a', { class: 'round back', href: solo ? '#/calendar' : '#/more', 'aria-label': t('Back') }, icon('left'))
  const head = h('header', { class: 'top' }, lead, title, helperOn() && h('button', { type: 'button', class: 'round top-helper', 'aria-label': t('Helper: say it in one sentence'), onclick: openHelper }, icon('wand')), actions)
  const stage = h('div', { class: 'stage' })
  const notice = h('div', { class: 'notice', role: 'status', hidden: true })
  const page = {
    params: params[0] === 'new' ? [] : params, isNew: params[0] === 'new', stage, body, head, title, actions,
    get gone() { return gone },
    // Draws now, and again whenever one of the named parts changes.
    live(names, draw) {
      const run = () => { if (!gone) try { draw() } catch (e) { fail(e) } }
      cleanups.push(onChange((n) => { if (n === 'all' || names.includes(n)) run() }))
      run()
    },
    cleanup: (fn) => cleanups.push(fn),
    plus(label, fn) { this.add = fn; body.after(h('button', { type: 'button', class: 'plus', 'aria-label': label, onclick: fn }, icon('plus'), h('span', {}, label))) },
  }
  // Long titles get smaller until they fit.
  const fit = () => { title.style.fontSize = ''; for (let px = parseFloat(getComputedStyle(title).fontSize); title.scrollWidth > title.clientWidth && px > 18; px -= 1) title.style.fontSize = px + 'px' }
  const sized = new ResizeObserver(fit), renamed = new MutationObserver(fit)
  sized.observe(head); renamed.observe(title, { childList: true, characterData: true, subtree: true })
  cleanups.push(() => { sized.disconnect(); renamed.disconnect() })
  const signal = () => {
    const n = waitingCount()
    notice.hidden = !state.offline
    notice.textContent = n ? tn(n, 'No connection. {n} change is waiting on this phone.', 'No connection. {n} changes are waiting on this phone.') : t('No connection. You see what was loaded last.')
  }
  cleanups.push(onChange((n) => { if (n === 'offline' || n === 'waiting') signal(); if (n.startsWith('refused:')) toast(n.slice(8)) }))
  const main = document.getElementById('main')
  main.className = 'page-' + key
  fill(main, head, stage, notice, body)
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--roof').trim())
  // The page comes from the side where it lies: the tabs in their order, all others behind "More".
  const place = (k) => (main4.includes(k) ? main4.indexOf(k) : k === 'more' ? 4 : 5)
  const arrives = new MutationObserver(() => { arrives.disconnect(); if (key !== 'meals' && from && from !== key) slideIn(body, Math.sign(place(key) - place(from)) || 1) })
  arrives.observe(body, { childList: true })
  if (tile && key !== 'meals') requestAnimationFrame(() => { if (!gone) open(tile, stage.childElementCount ? stage : head) })
  signal()
  const mark = document.querySelector('.tabs [aria-current]')
  document.querySelectorAll('[data-page]').forEach((a) => {
    const on = a.dataset.page === key || a.dataset.page === 'more' && a.closest('.tabs') && !main4.includes(key)
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current')
  })
  slideMark(document.querySelector('.tabs [aria-current]'), mark)
  window.scrollTo(0, 0)
  // Nothing shows for a short wait. After that, grey rows stand in for the
  // page, and after ten seconds a line says that it takes long.
  const stand = h('div', { class: 'standin', 'aria-hidden': 'true' }, [1, 2, 3, 4, 5].map(() => h('div', { class: 'standin-row' })))
  const slow = h('p', { class: 'calm', role: 'status' }, t('This takes longer than usual.'))
  const timers = [setTimeout(() => { if (!gone && !body.childElementCount) body.append(stand) }, 300), setTimeout(() => { if (!gone && stand.isConnected) stand.before(slow) }, 10000)]
  const done = () => { timers.forEach(clearTimeout); stand.remove(); slow.remove() }
  cleanups.push(done)
  try {
    await need('people')
    if (!gone) await p.view(page)
    done()
    if (gone) return
    if (key === 'home') page.plus(t('Add'), quickAdd)
    if (page.isNew) { history.replaceState(null, '', '#/' + key); page.add?.() }
  } catch (e) {
    done()
    if (!gone) { fail(e); fill(body, h('div', { class: 'empty' }, h('h3', {}, e.message), h('button', { type: 'button', class: 'big', onclick: show }, t('Try again')))) }
  }
}

// The menu changed. An open form is left alone until it is closed.
let redrawing
function redraw() {
  clearTimeout(redrawing)
  if (document.querySelector('dialog[open]')) { redrawing = setTimeout(redraw, 500); return }
  shell()
  show()
  badges()
}

async function hello() {
  try {
    const r = await api('GET', 'hello')
    localStorage.setItem('hello', JSON.stringify(r.me ? r : null))
    return r
  } catch (e) {
    const old = JSON.parse(localStorage.getItem('hello') || 'null')
    if (old && !e.code) return old
    throw e
  }
}

let quiet = false
async function start() {
  await useLanguage(localStorage.getItem('language') || deviceLanguage())
  try { state.hello = await hello() } catch (e) {
    fill(root, h('div', { class: 'door' }, h('div', { class: 'card' }, h('h1', {}, t('No connection')), h('p', {}, e.message), h('button', { type: 'button', class: 'big', onclick: start }, t('Try again')))))
    return
  }
  if (location.pathname.startsWith('/invite/')) return invite(root, location.hash.slice(1))
  if (!state.hello.me) return state.hello.empty ? welcome(root) : signIn(root)
  D.zone = state.hello.zone
  state.news = state.hello.news || 0
  // A person's own language goes with them to every device.
  if (!state.hello.prefs?.language) api('PATCH', 'me', { language: localStorage.getItem('language') || deviceLanguage() }).then((p) => { state.hello.prefs = p }).catch(() => {})
  else { localStorage.setItem('language', state.hello.prefs.language); await useLanguage(state.hello.prefs.language) }
  if (app === 'family' && isParent() && !state.hello.family.started && !localStorage.getItem('guide-later')) await guide(root)
  shell()
  badges()
  addEventListener('hashchange', show)
  addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k' && helperOn() && !document.querySelector('dialog[open]')) { e.preventDefault(); openHelper() } })
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wakeUp() })
  addEventListener('online', flush)
  onChange(async (n) => {
    if (n === 'badge') badges()
    if (!['hello', 'news', 'all', 'connections'].includes(n)) return
    const before = JSON.stringify([state.hello.family, state.hello.zone, state.hello.helper, state.hello.connected])
    try { state.hello = await hello() } catch { return }
    if (!state.hello.me) return location.reload()
    D.zone = state.hello.zone
    state.news = state.hello.news || 0
    if (JSON.stringify([state.hello.family, state.hello.zone, state.hello.helper, state.hello.connected]) !== before) redraw()
    badges()
  })
  const word = location.hash.match(/^#\/outside\/([\w-]+)/)?.[1]
  if (word) history.replaceState(null, '', location.pathname + '#/settings')
  await show()
  if (word) toast(outsideWords(word) || '')
  listen()
  // A new day begins while the app is open.
  let day = D.today()
  setInterval(() => { if (D.today() !== day) { day = D.today(); show() } }, 60000)
}

if ('serviceWorker' in navigator) {
  const had = !!navigator.serviceWorker.controller
  navigator.serviceWorker.register('/sw.js').catch(() => {})
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!had || quiet) return
    quiet = true
    // A new version is ready. Don't take away a form someone is filling in.
    const now = () => { if (!document.querySelector('dialog[open]') && !document.activeElement?.matches('input,textarea')) location.reload(); else setTimeout(now, 3000) }
    now()
  })
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.open) location.hash = e.data.open })
}
start()
