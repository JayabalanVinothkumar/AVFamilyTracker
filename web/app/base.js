// Small helpers: elements, icons, dates, money, the server, live updates.
import { t, lang } from './texts.js'

export const app = document.documentElement.dataset.app // "family" or "calendar"

// ---- Elements ----

export function h(tag, props, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'class') el.className = v
    else if (k === 'css') for (const [n, x] of Object.entries(v)) el.style.setProperty(n, x)
    else if (k in el && typeof v !== 'string') el[k] = v
    else if (k === 'value') el.value = v
    else el.setAttribute(k, v === true ? '' : v)
  }
  add(el, children)
  return el
}
function add(el, children) {
  for (const c of children) {
    if (Array.isArray(c)) add(el, c)
    else if (c != null && c !== false) el.append(c)
  }
}
export const fill = (el, ...children) => { el.replaceChildren(); add(el, children) }

export function svg(tag, attrs, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (v != null) el.setAttribute(k, v)
  }
  for (const c of children.flat()) if (c != null) el.append(c)
  return el
}

const paths = {
  home: 'M3 11.5 12 4l9 7.5M6 9.5V20h12V9.5M12 17.2c-2-1.5-3-2.4-3-3.7a1.6 1.6 0 0 1 3-.8 1.6 1.6 0 0 1 3 .8c0 1.3-1 2.2-3 3.7Z',
  calendar: 'M4 7.5A2.5 2.5 0 0 1 6.500 5h11A2.500 2.500 0 0 1 20 7.500v10a2.500 2.500 0 0 1-2.500 2.500h-11A2.500 2.500 0 0 1 4 17.500ZM4 10.500h16M8.500 3v4M15.500 3v4',
  tasks: 'M4 6.500 5.500 8 8 5M4 12.500 5.500 14 8 11M4 18.500 5.500 20 8 17M11.500 6.500H20M11.500 12.500H20M11.500 18.500H20',
  cart: 'M3 4h2.200l2.300 11h10l2-8H6.300M9 19.500h.01M16.500 19.500h.01',
  dots: 'M5 12h.01M12 12h.01M19 12h.01', needle: 'M9 4h6M10 4v6l-3 3.500h10L14 10V4M12 13.500V20',
  more: 'M5 5h5v5H5ZM14 5h5v5h-5ZM5 14h5v5H5ZM14 14h5v5h-5Z',
  plus: 'M12 5v14M5 12h14', close: 'M6 6l12 12M18 6 6 18', left: 'M14.500 5.500 8 12l6.500 6.500', right: 'M9.500 5.500 16 12l-6.500 6.500',
  check: 'M5 12.500 10 17.500 19.500 7', trash: 'M4.500 7h15M9.500 7V4.500h5V7M6.500 7l1 13h9l1-13M10 11v5M14 11v5',
  wallet: 'M4 7.500A2.500 2.500 0 0 1 6.500 5H17v3M4 7.500V17a2.500 2.500 0 0 0 2.500 2.500H20V8H4.500M16 13.700h.01',
  meals: 'M7 3v6.500M4.500 3v4.500a2.500 2.500 0 0 0 5 0V3M7 10v11M17 21V3c-2.500 1-3.500 4-3.500 7.500V14H17',
  recipe: 'M5 4.500h11.500A2.500 2.500 0 0 1 19 7v13H7.500A2.500 2.500 0 0 1 5 17.500ZM5 17.500A2.500 2.500 0 0 1 7.500 15H19M9 8.500h6',
  pantry: 'M7.500 4h9v3.500h-9ZM8.500 7.500c0 1.500-2.500 2-2.500 4.500v6A2.500 2.500 0 0 0 8.500 20.500h7A2.500 2.500 0 0 0 18 18v-6c0-2.500-2.500-3-2.500-4.500M6 13h12',
  week: 'M4 5h16v15H4ZM4 9.500h16M9.300 9.500V20M14.700 9.500V20',
  note: 'M5 4h14v10l-5.500 6H5ZM19 14h-5.500v6M8.500 8.500h7M8.500 12h4',
  phone: 'M5 4h4l1.500 5-2.500 1.500a11 11 0 0 0 5.500 5.500l1.500-2.500 5 1.500v4c0 1-1 1.500-2 1.500C10.500 20.500 3.500 13.500 3.500 6 3.500 5 4 4 5 4Z',
  people: 'M9 11.500a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7ZM3 20c0-3.500 2.500-5.500 6-5.500s6 2 6 5.500M16 11.500a3 3 0 0 0 0-6M17.500 14.800c2.200.6 3.500 2.500 3.500 5.200',
  gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.800a2.200 2.200 0 1 1 0 4.400 2.200 2.200 0 0 1 0-4.400ZM9 14.800a2.200 2.200 0 1 1 0 4.400 2.200 2.200 0 0 1 0-4.400Z',
  repeat: 'M5 11a6.500 6.500 0 0 1 11.500-3.500L19 10M19 5v5h-5M19 13a6.500 6.500 0 0 1-11.500 3.500L5 14M5 19v-5h5',
  coins: 'M9 12.5c3.300 0 6-1.300 6-3s-2.700-3-6-3-6 1.300-6 3 2.700 3 6 3ZM3 9.500V15c0 1.700 2.700 3 6 3s6-1.300 6-3V9.500M15 11.500c3.300 0 6 1.200 6 3v3c0 1.700-2.700 3-6 3-1.800 0-3.400-.400-4.500-1', post: 'M4 5h16v11H11l-5 4v-4H4ZM8 9h8M8 12.300h5',
  search: 'M10.500 17a6.500 6.500 0 1 0 0-13 6.500 6.500 0 0 0 0 13ZM15.300 15.300 20.500 20.500', barcode: 'M4 5v14M7.500 5v14M10 5v14M14 5v14M16.500 5v14M20 5v14', filter: 'M4 6h16M7 12h10M10 18h4', print: 'M7 9V4h10v5M7 16H4V9h16v7h-3M7 13.500h10V20H7Z', up: 'M5.500 14.500 12 8l6.500 6.500', down: 'M5.500 9.500 12 16l6.500-6.500',
  eye: 'M2.500 12C5 7.500 8.300 5.500 12 5.500s7 2 9.500 6.500c-2.500 4.500-5.800 6.500-9.500 6.500S5 16.500 2.500 12ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', screen: 'M3 5h18v11.500H3ZM8.500 20h7M12 16.500V20', wand: 'M5 19 15.500 8.500M13.500 6.500l4 4M18.500 3v4M16.500 5h4M7 4.500v3M5.500 6h3M19 14v3M17.500 15.500h3',
  bell: 'M6 16.500V11a6 6 0 0 1 12 0v5.500l1.500 1.500h-15ZM10 20.500h4', pin: 'M12 21s6.500-6 6.500-11a6.500 6.500 0 0 0-13 0c0 5 6.500 11 6.500 11ZM12 12.200a2.200 2.200 0 1 0 0-4.400 2.200 2.200 0 0 0 0 4.400Z',
  bike: 'M6 19.500a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7ZM18 19.500a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7ZM6 16l4-7h5l3 7M10 9l2.500 7H6M13.500 6.500H16l-1 2.500',
  ball: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM12 8.500l3 2.200-1.100 3.500h-3.800L9 10.700ZM12 4v4.500M15 10.700l4.300-1.200M13.900 14.200l2.500 3.800M10.100 14.200l-2.500 3.800M9 10.700 4.700 9.500',
  music: 'M4.500 17v-4a7.500 7.500 0 0 1 15 0v4M4.500 14.500h3V20h-3ZM16.500 14.500h3V20h-3Z',
  game: 'M7 8h10a4 4 0 0 1 4 4.500l-.5 3.500a2.500 2.500 0 0 1-4.300 1.300L14.500 15h-5l-1.700 2.300A2.500 2.500 0 0 1 3.500 16L3 12.500A4 4 0 0 1 7 8ZM8 10.500v3M6.500 12h3M15.500 11.500h.01M17.500 13h.01',
  book: 'M4 5.500c2.500-1 5.500-1 8 .8 2.500-1.800 5.500-1.800 8-.8V19c-2.500-1-5.500-1-8 .8-2.500-1.800-5.500-1.800-8-.8ZM12 6.300v13.500',
  teddy: 'M8.300 7.800a2 2 0 1 1 1.400-2.300M15.700 7.800a2 2 0 1 0-1.400-2.300M12 13a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM8.500 12.500a5 5 0 1 0 7 0M10.800 9.200h.01M13.200 9.200h.01M11.200 11h1.600',
  paint: 'M12 4a8 8 0 0 0 0 16c1.200 0 1.800-.8 1.800-1.700 0-1.400-1.300-1.800-.6-3 .5-.8 1.500-.8 2.800-.8H18a2 2 0 0 0 2-2A8 8 0 0 0 12 4ZM8 11h.01M10 7.800h.01M14 7.800h.01M16.300 10.500h.01',
  skate: 'M3.500 12.500h17M5 12.500c0 1.500.8 2 2 2h10c1.200 0 2-.5 2-2M8 18.500a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3ZM16 18.500a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3Z',
  guitar: 'M19.500 4.500l-6.200 6.200M17.500 3 21 6.500M13 11a3.500 3.500 0 0 0-4.800-.6 3 3 0 0 0-3.200 1.400c-1.600 2.600.3 5.300 2.300 6.600 2 1.400 4.600 1.200 5.600-1.700a3 3 0 0 0-.4-3 3.500 3.500 0 0 0 .5-2.700ZM9.500 14.500 11 16',
  plane: 'M21 15.500 13.500 11V5.500a1.500 1.500 0 0 0-3 0V11L3 15.500v2l7.500-2.500v3.500l-2 1.500v1l3.500-1 3.500 1v-1l-2-1.500V15l7.500 2.500Z',
  star: 'm12 4 2.500 5.200 5.700.8-4.100 4 1 5.700-5.100-2.700-5.100 2.700 1-5.700-4.100-4 5.700-.8Z', camera: 'M4 8h3.500L9 5.500h6L16.500 8H20v11H4ZM12 16.500a3.200 3.200 0 1 0 0-6.400 3.200 3.200 0 0 0 0 6.400Z',
  shuffle: 'M4 7h3c5 0 5 10 10 10h3M17.500 14 20.500 17l-3 3M4 17h3c1.700 0 2.800-1.100 3.700-2.600M13.300 9.600C14.200 8.100 15.300 7 17 7h3M17.500 4 20.500 7l-3 3', heart: 'M12 19.500C7 16 4 13.200 4 9.700A4.200 4.200 0 0 1 12 7.800a4.200 4.200 0 0 1 8 1.900c0 3.500-3 6.300-8 9.800Z', arrow: 'M4.500 12h15M13.500 6l6 6-6 6',
  sunrise: 'M3 18.500h18M7 15a5 5 0 0 1 10 0M12 3.500v4M9.800 5.500 12 3.300l2.200 2.200M4.500 9.500 6 11M19.500 9.500 18 11', sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600 7 7M17 17l1.400 1.400M18.400 5.600 17 7M7 17l-1.400 1.400', moon: 'M19.500 14.500A8 8 0 0 1 9.500 4.500a8 8 0 1 0 10 10Z', apple: 'M12 8c-1.500-1.200-6.500-1.500-6.500 4.500 0 4 2.500 7.500 4.500 7.500 1 0 1.200-.5 2-.5s1 .5 2 .5c2 0 4.500-3.500 4.500-7.500C18.500 6.500 13.500 6.800 12 8ZM12 8c0-2 1-3.500 2.800-4',
  chef: 'M7.500 14.500A4 4 0 0 1 7 6.700a5.200 5.200 0 0 1 10 0 4 4 0 0 1-.5 7.800V19.500h-9ZM7.500 16.500h9', basket: 'M4 10h16l-1.700 9.500H5.700ZM8 10l3-6M16 10l-3-6M9.500 13v3.500M14.500 13v3.500',
  save: 'M12 4v11M7.500 11 12 15.500 16.500 11M5 19.500h14', share: 'M12 15V4M7.500 8 12 3.500 16.500 8M6 12H5v8.500h14V12h-1', cake: 'M5 20v-7.500h14V20M3.500 20h17M5 16c2 1.500 3.500 0 4.700 0s2.500 1.500 4.600 0S17.500 17.500 19 16M12 12.500V9M12 6.500V6',
  larger: 'M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5', smaller: 'M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5',
  link: 'M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.700-5.700L12 7M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 5.700 5.700L12 17', clock: 'M12 20.500a8.500 8.500 0 1 0 0-17 8.500 8.500 0 0 0 0 17ZM12 7.500V12l3 2',
}
export const icon = (name, cls) => svg('svg', { viewBox: '0 0 24 24', class: `icon i-${name} ${cls || ''}`, 'aria-hidden': 'true' }, svg('path', { d: paths[name] || paths.note }))

// ---- Dates: always "2026-12-25" and "2026-12-25T18:00", as on the clock at home ----

export const D = {
  of: (s) => new Date(s.length > 10 ? s : s + 'T12:00'),
  str: (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
  zone: 'Europe/Berlin',
  now() { // the clock at home, also when a phone is travelling
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: D.zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value]))
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
  },
  today: () => D.now().slice(0, 10),
  add(s, days) { const d = D.of(s.slice(0, 10)); d.setDate(d.getDate() + days); return D.str(d) },
  months(s, n) { const d = D.of(s.slice(0, 7) + '-01'); d.setMonth(d.getMonth() + n); return D.str(d) },
  weekday: (s) => (D.of(s.slice(0, 10)).getDay() + 6) % 7, // Monday = 0
  monday: (s) => D.add(s, -D.weekday(s)),
  // The first day of the week is a choice of each person: 0 = Monday, 6 = Sunday.
  first() {
    const own = state.hello?.prefs?.week_start
    if (own >= 0 && own <= 6 && own !== null) return own
    if (/^Europe\/(?!Lisbon)/.test(D.zone)) return 0
    try { const l = new Intl.Locale(navigator.language.includes('-') ? navigator.language : lang.locale); return ((l.getWeekInfo?.() || l.weekInfo).firstDay + 6) % 7 } catch { return 0 }
  },
  week: (s) => D.add(s, -((D.weekday(s) - D.first() + 7) % 7)),
  days: (a, b) => Math.round((D.of(b.slice(0, 10)) - D.of(a.slice(0, 10))) / 864e5),
  fmt: (s, o) => D.of(s).toLocaleDateString(lang.locale, o),
  short: (s) => D.fmt(s, { day: 'numeric', month: 'short', ...(s.slice(0, 4) !== D.today().slice(0, 4) && { year: 'numeric' }) }),
  long: (s) => D.fmt(s, { weekday: 'long', day: 'numeric', month: 'long' }),
  month: (s) => D.fmt(s.slice(0, 7) + '-01', { month: 'long', year: 'numeric' }),
  near(s) { // "Today", "Tomorrow", "Monday", "3 Jan"
    const n = D.days(D.today(), s)
    if (n === 0) return t('Today')
    if (n === 1) return t('Tomorrow')
    if (n === -1) return t('Yesterday')
    if (n > 1 && n < 7) return D.fmt(s, { weekday: 'long' })
    return D.short(s)
  },
  minutes: (s) => +s.slice(-5, -3) * 60 + +s.slice(-2),
  ago(ms) {
    const min = Math.round((Date.now() - ms) / 6e4)
    if (min < 1) return t('just now')
    const f = new Intl.RelativeTimeFormat(lang.locale, { numeric: 'auto' })
    return min < 60 ? f.format(-min, 'minute') : min < 1440 ? f.format(-Math.round(min / 60), 'hour') : f.format(-Math.round(min / 1440), 'day')
  },
  age: (born) => { const n = D.today(); return +n.slice(0, 4) - +born.slice(0, 4) - (n.slice(5) < born.slice(5) ? 1 : 0) },
  shift(stamp, min) { const d = new Date(stamp + 'Z'); d.setUTCMinutes(d.getUTCMinutes() + min); return d.toISOString().slice(0, 16) },
}
export const weekdays = () => [0, 1, 2, 3, 4, 5, 6].map((i) => D.fmt(D.add('2026-12-21', i), { weekday: 'long' }))

// ---- Money: whole cents ----

const forms = {}
export const currency = () => state.hello?.family?.currency || 'EUR'
const moneyForm = (round) => (forms[lang.locale + currency() + round] ||= new Intl.NumberFormat(lang.locale, { style: 'currency', currency: currency(), ...(round && { maximumFractionDigits: 0 }) }))
export const euro = (c) => moneyForm(false).format(c / 100)
export const euroShort = (c) => moneyForm(true).format(Math.round(c / 100))
export const currencySign = () => moneyForm(true).formatToParts(0).find((p) => p.type === 'currency').value
export const euroPlain = (c) => (c ? `${c < 0 ? '-' : ''}${Math.floor(Math.abs(c) / 100)}.${String(Math.abs(c) % 100).padStart(2, '0')}` : '')
// Understands 12, 12.5, 12,50, 1.234,56 and 1,234.56. Returns null if unclear.
export function cents(text) {
  let s = String(text).replace(/[^\d.,-]/g, '')
  if (!s) return 0
  const neg = s.startsWith('-')
  if (neg) s = s.slice(1)
  const m = s.match(/^(\d[\d.,]*?)(?:[.,](\d{1,2}))?$/)
  if (!m || (/[.,]/.test(m[1]) && !/^\d{1,3}([.,]\d{3})+$/.test(m[1]))) return null
  const n = +m[1].replace(/[.,]/g, '') * 100 + +(m[2] || '0').padEnd(2, '0')
  return neg ? -n : n
}

// ---- The server ----

export class ServerError extends Error { constructor(code, text) { super(text); this.code = code } }

export const state = { offline: false, hello: null, news: 0 }
const watchers = new Set()
export const onChange = (fn) => { watchers.add(fn); return () => watchers.delete(fn) }
export const announce = (name) => { for (const w of [...watchers]) w(name) }
function setOffline(v) { if (state.offline !== v) { state.offline = v; announce('offline') } }

export async function api(method, path, body) {
  let r
  try {
    r = await fetch('/api/' + path, { method, credentials: 'same-origin', headers: { 'X-VA-Family': '1' }, body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body) })
  } catch {
    setOffline(true)
    throw new ServerError(0, t('No connection. Try again when you are online.'))
  }
  setOffline(r.headers.get('X-From-Phone') === '1')
  const out = await r.json().catch(() => ({}))
  if (!r.ok) {
    if (r.status === 401 && state.hello?.me) { state.hello = null; location.reload() }
    throw new ServerError(r.status, t(out.error || 'Something went wrong. Try again.'))
  }
  return out
}

// ---- What the phone holds in memory ----

const store = {}
const loading = {}
export const rows = (name) => store[name] || []
export const byId = (name, id) => rows(name).find((r) => r.id === id)

export async function load(name, again) {
  if (store[name] && !again) return store[name]
  if (loading[name]) { // someone asked again while it was on its way
    if (!again) return loading[name].work
    loading[name].again = true
    return loading[name].work
  }
  const job = loading[name] = { again: false }
  job.work = (async () => {
    do {
      job.again = false
      store[name] = await api('GET', 'c/' + name)
    } while (job.again)
    replay(name)
    return store[name]
  })().finally(() => { delete loading[name] })
  return job.work
}
export const need = (...names) => Promise.all(names.map((n) => load(n)))
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789_-01'[b % 60]).join('')

// Shopping and tasks can be changed without a connection. The change shows at
// once, waits on the phone and is sent as soon as the server answers again.
const patient = ['shopping_items', 'tasks']
const waiting = JSON.parse(localStorage.getItem('waiting') || '[]')
const keepWaiting = () => { localStorage.setItem('waiting', JSON.stringify(waiting)); announce('waiting') }
export const waitingCount = () => waiting.length

function apply(name, job) {
  const list = store[name]
  if (!list) return
  const i = list.findIndex((r) => r.id === job.id)
  if (job.method === 'DELETE') { if (i >= 0) list.splice(i, 1) }
  else if (i >= 0) list[i] = { ...list[i], ...job.body }
  else if (job.method === 'POST') list.push({ people: [], done: false, amount: '', aisle: '', notes: '', due: '', opens: '', points: 0, category: '', repeat: 'none', created_at: Date.now(), ...job.body })
}
function replay(name) { for (const j of waiting) if (j.name === name) apply(name, j) }

let sending = false
export async function flush() {
  if (sending || !waiting.length || !state.hello?.me) return
  sending = true
  try {
    while (waiting.length) {
      const j = waiting[0]
      try {
        const row = await api(j.method, 'c/' + j.name + (j.method === 'POST' ? '' : '/' + j.id), j.method === 'DELETE' ? undefined : j.body)
        waiting.shift()
        if (j.method !== 'DELETE' && !waiting.some((w) => w.id === j.id)) apply(j.name, { ...j, body: row })
      } catch (err) {
        if (err.code === 0 || err.code >= 500 || err.code === 401) return
        waiting.shift() // refused for good, for example because it was deleted
        if (err.code !== 404) announce('refused:' + err.message)
        load(j.name, true).then(() => announce(j.name)).catch(() => {})
      }
      keepWaiting()
    }
  } finally { sending = false; keepWaiting() }
}

export async function save(name, id, body) {
  if (patient.includes(name)) {
    const job = { name, id: id || newId(), method: id ? 'PATCH' : 'POST', body }
    if (!id) job.body = { ...body, id: job.id }
    waiting.push(job)
    apply(name, job)
    keepWaiting()
    announce(name)
    flush()
    return { id: job.id, ...body }
  }
  const row = await api(id ? 'PATCH' : 'POST', 'c/' + name + (id ? '/' + id : ''), body)
  apply(name, { id: row.id, method: id ? 'PATCH' : 'POST', body: row })
  announce(name)
  return row
}

export async function remove(name, id) {
  if (patient.includes(name)) {
    const job = { name, id, method: 'DELETE' }
    waiting.push(job)
    apply(name, job)
    keepWaiting()
    announce(name)
    flush()
    return
  }
  await api('DELETE', 'c/' + name + '/' + id)
  apply(name, { id, method: 'DELETE' })
  announce(name)
}

// ---- Live updates ----

let line, lineTimer
export function listen() {
  clearTimeout(lineTimer)
  line?.close()
  line = new EventSource('/api/live')
  let first = true
  line.addEventListener('version', (e) => {
    setOffline(false)
    if (first && listen.lost) refreshAll()
    first = false
    listen.lost = false
    if (state.hello && e.data !== state.hello.version) navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => {})
    flush()
  })
  const batch = new Set()
  let timer
  line.onmessage = (e) => {
    batch.add(e.data)
    clearTimeout(timer)
    timer = setTimeout(async () => {
      const names = [...batch]
      batch.clear()
      for (const n of names) {
        try { if (store[n]) await load(n, true) } catch { continue }
        announce(n)
      }
    }, 80)
  }
  line.onerror = () => {
    listen.lost = true
    if (line.readyState === EventSource.CLOSED) lineTimer = setTimeout(listen, 5000)
  }
}
async function refreshAll() {
  await Promise.all(Object.keys(store).map((n) => load(n, true).catch(() => {})))
  announce('all')
}
export function wakeUp() { // iPhones freeze apps in the background
  listen.lost = true
  listen()
  flush()
}
setInterval(flush, 15000)

export async function forget() {
  localStorage.removeItem('waiting')
  await caches?.delete('data')
}

// ---- The family ----

export const shows = (part) => !(state.hello?.family?.hidden || []).includes(part)
export const labels = (part) => rows('labels').filter((l) => l.part === part).sort((a, b) => a.sort - b.sort || a.created_at - b.created_at)
export const keep = (name, value) => { if (value === undefined) try { return JSON.parse(localStorage.getItem(name)) } catch { return null } localStorage.setItem(name, JSON.stringify(value)) }

export const me = () => state.hello.me
export const isParent = () => me().role === 'parent'
export const colors = ['#E8476A', '#6B40C8', '#1F7FD1', '#0E9C86', '#D9820F', '#B83BA3', '#4C8B2B', '#C2502B', '#3E57C4', '#7A6472']
export const colorOf = (p) => p?.color || colors[9]
export const person = (id) => byId('people', id)
export const persons = (ids) => (ids || []).map(person).filter(Boolean)
