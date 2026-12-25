import { h, fill, icon, api, app, state, onChange, listen, wakeUp, flush, waitingCount, need, D } from './base.js'
import { t, tn } from './texts.js'
import { toast, fail } from './ui.js'
import { welcome, signIn, invite } from './door.js'
import home from './home.js'
import calendar from './calendar.js'
import tasks from './tasks.js'
import shopping from './shopping.js'
import budget from './budget.js'
import { meals, recipes, pantry } from './food.js'
import { week, notes, contacts, family } from './around.js'
import settings from './settings.js'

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
  notes: { title: 'Notes', icon: 'note', view: notes },
  contacts: { title: 'Contacts', icon: 'phone', view: contacts },
  family: { title: 'Family', icon: 'people', view: family },
  settings: { title: 'Settings', icon: 'gear', view: settings },
  more: { title: 'More', icon: 'more', view: more },
}
const main4 = ['home', 'calendar', 'tasks', 'shopping']
const solo = app === 'calendar' // the calendar on its own
const root = document.getElementById('app')
let stop = null

function more(page) {
  page.body.append(h('div', { class: 'tiles' }, Object.entries(pages).filter(([k]) => !main4.includes(k) && k !== 'more').map(([k, p]) => h('a', { class: 'tile', href: '#/' + k }, icon(p.icon), t(p.title)))))
}

function shell() {
  const links = solo ? ['calendar', 'settings'] : Object.keys(pages).filter((k) => k !== 'more')
  const link = (k) => h('a', { href: '#/' + k, 'data-page': k }, icon(pages[k].icon), h('span', {}, t(pages[k].title)))
  fill(root,
    h('nav', { class: 'side', 'aria-label': t('Pages') }, h('a', { class: 'brand', href: '#/' }, h('img', { src: solo ? '/icons/calendar-192.png' : '/icons/family-192.png', alt: '' }), h('span', {}, solo ? 'Our Calendar' : 'VA Family Tracker')), links.map(link)),
    h('main', { id: 'main' }),
    !solo && h('nav', { class: 'tabs', 'aria-label': t('Pages') }, [...main4, 'more'].map(link)))
}

async function show() {
  const [, name = '', ...params] = location.hash.replace(/^#/, '').split('/')
  const key = pages[name] && (!solo || ['calendar', 'settings'].includes(name)) ? name : solo ? 'calendar' : 'home'
  const p = pages[key]
  stop?.()
  const cleanups = []
  let gone = false
  stop = () => { gone = true; cleanups.forEach((c) => c()) }
  document.querySelectorAll('dialog[open]').forEach((d) => d.close())
  const title = h('h1', {}, t(p.title)), actions = h('div', { class: 'actions' }), body = h('div', { class: 'body' })
  const lead = main4.includes(key) || key === 'more' || solo && key === 'calendar' ? null : h('a', { class: 'round back', href: solo ? '#/calendar' : '#/more', 'aria-label': t('Back') }, icon('left'))
  const head = h('header', { class: 'top' }, lead, title, actions)
  const notice = h('div', { class: 'notice', role: 'status', hidden: true })
  const page = {
    params, body, head, title, actions,
    get gone() { return gone },
    // Draws now, and again whenever one of the named parts changes.
    live(names, draw) {
      const run = () => { if (!gone) try { draw() } catch (e) { fail(e) } }
      cleanups.push(onChange((n) => { if (n === 'all' || names.includes(n)) run() }))
      run()
    },
    cleanup: (fn) => cleanups.push(fn),
    plus(label, fn) { body.after(h('button', { type: 'button', class: 'plus', 'aria-label': label, onclick: fn }, icon('plus'), h('span', {}, label))) },
  }
  const signal = () => {
    const n = waitingCount()
    notice.hidden = !state.offline
    notice.textContent = n ? tn(n, 'No connection. {n} change is waiting on this phone.', 'No connection. {n} changes are waiting on this phone.') : t('No connection. You see what was loaded last.')
  }
  cleanups.push(onChange((n) => { if (n === 'offline' || n === 'waiting') signal(); if (n.startsWith('refused:')) toast(n.slice(8)) }))
  const main = document.getElementById('main')
  main.className = 'page-' + key
  fill(main, head, notice, body)
  signal()
  document.querySelectorAll('[data-page]').forEach((a) => {
    const on = a.dataset.page === key || a.dataset.page === 'more' && a.closest('.tabs') && !main4.includes(key)
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current')
  })
  window.scrollTo(0, 0)
  try {
    await need('people')
    if (!gone) await p.view(page)
  } catch (e) {
    if (!gone) { fail(e); fill(body, h('div', { class: 'empty' }, h('h3', {}, e.message), h('button', { type: 'button', class: 'big', onclick: show }, t('Try again')))) }
  }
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
  try { state.hello = await hello() } catch (e) {
    fill(root, h('div', { class: 'door' }, h('div', { class: 'card' }, h('h1', {}, t('No connection')), h('p', {}, e.message), h('button', { type: 'button', class: 'big', onclick: start }, t('Try again')))))
    return
  }
  if (location.pathname.startsWith('/invite/')) return invite(root, location.hash.slice(1))
  if (!state.hello.me) return state.hello.empty ? welcome(root) : signIn(root)
  D.zone = state.hello.zone
  shell()
  addEventListener('hashchange', show)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wakeUp() })
  addEventListener('online', flush)
  onChange(async (n) => { if (n === 'hello') try { state.hello = await hello() } catch {} })
  await show()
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
