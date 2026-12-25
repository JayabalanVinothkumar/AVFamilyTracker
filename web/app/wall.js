// The page for a tablet on the wall: the day at a glance, readable across the
// room. Its settings belong to the tablet, not to the person.
import { h, fill, icon, svg, D, api, rows, need, keep, save, remove, shows, persons, colorOf } from './base.js'
import { t, tn, lang } from './texts.js'
import { sheet, faces, fail, segments, face } from './ui.js'
import { titleOf } from './calendar.js'
import { isOpen, isLate, dueOrder } from './tasks.js'
import { slots } from './food.js'
import { planOn, sortedNotes } from './around.js'

const standard = { unit: 'c', saver: 15, sleep: 'photos', photos: true, place: null, off: [] }
const settings = () => ({ ...standard, ...keep('wall') })
const wallParts = () => [['today', t('Today'), ''], ['people', t('Who is where'), 'week'], ['meals', t('Meals'), 'meals'], ['tasks', t('Tasks'), ''], ['shopping', t('Shopping'), ''], ['notes', t('Notes'), 'notes']]

// The numbers are the weather codes of the World Meteorological Organization.
const sky = [[0, 'sun', () => t('Clear')], [2, 'partly', () => t('Partly cloudy')], [3, 'cloud', () => t('Cloudy')], [48, 'fog', () => t('Fog')], [57, 'rain', () => t('Drizzle')], [67, 'rain', () => t('Rain')], [77, 'snow', () => t('Snow')], [82, 'rain', () => t('Showers')], [86, 'snow', () => t('Snow showers')], [99, 'storm', () => t('Thunderstorm')]]
const weatherOf = (code) => sky.find(([most]) => code <= most) || sky[2]
const pictures = {
  sun: 'M12 16.500a4.500 4.500 0 1 0 0-9 4.500 4.500 0 0 0 0 9ZM12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M18.700 5.300l-1.400 1.400M6.700 17.300l-1.400 1.400',
  moon: 'M19.500 14.500A8 8 0 0 1 9.500 4.500a8 8 0 1 0 10 10Z',
  partly: 'M8 8.500a4 4 0 0 1 7-1.500M9 2.500v1.500M3 8h1.500M4.800 3.800l1 1M8 19.500h9a3.500 3.500 0 0 0 .5-7 5.500 5.500 0 0 0-10.500 1A3 3 0 0 0 8 19.500Z',
  cloud: 'M7.500 18.500h9.500a4 4 0 0 0 .5-8 6 6 0 0 0-11.500 1.500 3.300 3.300 0 0 0 1.500 6.500Z', fog: 'M5 8h14M3 12h13M8 16h13M5 20h9',
  rain: 'M7.500 14.500h9.500a4 4 0 0 0 .5-8A6 6 0 0 0 6 8a3.300 3.300 0 0 0 1.500 6.500ZM9 17.500l-1 3M13 17.500l-1 3M17 17.500l-1 3',
  snow: 'M7.500 14.500h9.500a4 4 0 0 0 .5-8A6 6 0 0 0 6 8a3.300 3.300 0 0 0 1.500 6.500ZM8 18h.01M12 18h.01M16 18h.01M10 21h.01M14 21h.01',
  storm: 'M7.500 14.500h9.500a4 4 0 0 0 .5-8A6 6 0 0 0 6 8a3.300 3.300 0 0 0 1.500 6.500ZM13 12l-3 5h3.500l-2 4.500',
}
const skyIcon = (code, day) => { const name = weatherOf(code)[1]; return svg('svg', { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true' }, svg('path', { d: pictures[name === 'sun' && !day ? 'moon' : name] })) }

export default async function wall(page) {
  const names = ['tasks', 'shopping_items', 'shopping_lists', 'meals', 'week_plan', 'notes']
  await need(...names)
  let set = settings(), items = [], weather = null, photos = [], shown = 0, lock = null, asleep = false, touched = Date.now()
  const root = page.body.parentElement
  const back = h('div', { class: 'wall-photo' }), clock = h('div', { class: 'wall-clock' }), sun = h('div', { class: 'wall-weather' }), area = h('div', { class: 'wall-parts' }), sleep = h('div', { class: 'wall-sleep', hidden: true })
  const full = document.documentElement.requestFullscreen ? h('button', { type: 'button', class: 'round', onclick: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}) }) : null
  const drawFull = () => { if (full) { const on = !!document.fullscreenElement; full.setAttribute('aria-label', on ? t('Leave full screen') : t('Full screen')); fill(full, icon(on ? 'smaller' : 'larger')) } }
  drawFull()
  page.head.replaceWith(h('header', { class: 'wall-top' }, clock, sun, h('div', { class: 'wall-buttons' }, h('button', { type: 'button', class: 'round', 'aria-label': t('Settings of this display'), onclick: change }, icon('gear')), full, h('a', { class: 'round', href: '#/home', 'aria-label': t('Close the wall display') }, icon('close')))))
  page.body.append(area)
  root.prepend(back)
  root.append(sleep)

  // Something ticked stays for five seconds with a way back.
  const undone = new Map() // id -> { timer, run }
  const later = (id, text, run, undo) => {
    undone.set(id, { text, run, undo, timer: setTimeout(() => { undone.delete(id); Promise.resolve(run?.()).catch(fail); draw() }, 5000) })
    draw()
  }
  const undoRow = (id) => { const u = undone.get(id); return h('li', { class: 'wall-undo' }, h('span', {}, u.text), h('button', { type: 'button', onclick: () => { clearTimeout(u.timer); undone.delete(id); u.undo?.(); draw() } }, t('Undo'))) }
  page.cleanup(() => { for (const u of undone.values()) { clearTimeout(u.timer); u.run?.() } })

  const block = (name, title, list, most, more) => h('section', { class: 'wall-part is-' + name }, h('h2', {}, title), list.length ? h('ul', {}, list.slice(0, most), list.length > most && h('li', { class: 'calm' }, t('{n} more', { n: list.length - most }))) : h('p', { class: 'calm' }, more))
  const tickRow = (x, label, small, late, done) => h('li', {}, h('button', { type: 'button', class: 'wall-tick', onclick: done }, h('span', { class: 'tick' }, icon('check')), h('span', { class: 'grow' }, h('b', {}, label), small && h('small', { class: late ? 'late' : '' }, small))))

  function draw() {
    const today = D.today(), now = D.now().slice(11)
    const plan = shows('week') ? planOn(today) : []
    const draws = {
      today() {
        const l = [...items.filter((i) => i.start.slice(0, 10) <= today && i.end.slice(0, 10) >= today && (i.all_day || i.end > D.now())).map((i) => ({ at: i.all_day ? '' : i.start.slice(0, 10) < today ? '00:00' : i.start.slice(11), to: i.all_day ? '' : i.end.slice(11), title: titleOf(i), place: i.place, people: i.kind === 'birthday' ? [] : i.people, color: i.color })),
          ...plan.filter((x) => x.ends < x.starts || x.ends > now).map((x) => ({ at: x.starts, to: x.ends, title: x.title, place: x.place, people: x.people }))].sort((a, b) => a.at.localeCompare(b.at))
        return block('today', t('Today'), l.map((i) => h('li', { class: i.at && i.at <= now ? 'is-now' : '', css: { '--bar': i.color || colorOf(persons(i.people)[0]) } }, h('time', {}, i.at || t('All day')), h('span', { class: 'grow' }, h('b', {}, i.title), i.place && h('small', {}, i.place)), faces(persons(i.people)))), 9, t('Nothing more planned today'))
      },
      people() {
        return block('people', t('Who is where'), rows('people').map((p) => {
          const e = items.find((i) => !i.all_day && i.kind !== 'birthday' && i.people.includes(p.id) && i.start <= D.now() && i.end > D.now())
          const x = !e && plan.find((x) => x.people.includes(p.id) && x.starts <= now && (x.ends > now || x.ends < x.starts))
          const what = e ? [e.place || e.title, e.end.slice(11)] : x ? [x.place || x.title, x.ends] : null
          return h('li', {}, face(p), h('span', { class: 'grow' }, h('b', {}, p.name), h('small', {}, what ? t('{what} until {time}', { what: what[0], time: what[1] }) : t('Free'))))
        }), 8, '')
      },
      meals() {
        const l = rows('meals').filter((m) => m.date === today || m.date === D.add(today, 1) && now > '18:00').sort((a, b) => a.date.localeCompare(b.date) || slots().findIndex(([k]) => k === a.slot) - slots().findIndex(([k]) => k === b.slot))
        return block('meals', t('Meals'), l.map((m) => h('li', {}, h('span', { class: 'grow' }, h('b', {}, m.title), h('small', {}, [m.date !== today && t('Tomorrow'), slots().find(([k]) => k === m.slot)?.[1]].filter(Boolean).join(', '))))), 6, t('No meal planned'))
      },
      tasks() {
        const l = rows('tasks').filter((x) => undone.has(x.id) || isOpen(x) && !x.review && (!x.due || x.due <= D.add(today, 7))).sort(dueOrder)
        return block('tasks', t('Tasks'), l.map((x) => undone.has(x.id) ? undoRow(x.id) : tickRow(x, x.title, [x.due && D.near(x.due), persons(x.people).map((p) => p.name).join(', ')].filter(Boolean).join(', '), isLate(x), () => { save('tasks', x.id, { done: true }); later(x.id, t('Done: {title}', x), null, () => save('tasks', x.id, { done: false })) })), 8, t('All done'))
      },
      shopping() {
        const lists = rows('shopping_lists').filter((l) => !l.saved).map((l) => l.id)
        const l = rows('shopping_items').filter((i) => lists.includes(i.list) && (!i.done || undone.has(i.id)))
        return block('shopping', t('Shopping'), l.map((i) => undone.has(i.id) ? undoRow(i.id) : tickRow(i, i.name, i.amount, false, () => { save('shopping_items', i.id, { done: true }); later(i.id, t('In the basket: {name}', i), null, () => save('shopping_items', i.id, { done: false })) })), 10, t('Nothing to buy'))
      },
      notes() {
        const l = sortedNotes()
        return l.length ? block('notes', t('Notes'), l.map((n) => undone.has(n.id) ? undoRow(n.id) : h('li', {}, h('span', { class: 'grow' }, n.title && h('b', {}, n.title), n.body && h('span', { class: 'wall-note' }, n.body)), h('button', { type: 'button', class: 'round', 'aria-label': t('Remove the note'), onclick: () => later(n.id, t('The note is removed'), () => remove('notes', n.id)) }, icon('close')))), 4, '') : null
      },
    }
    fill(area, wallParts().filter(([k, , part]) => !set.off.includes(k) && (!part || shows(part))).map(([k]) => draws[k]()))
  }
  function tickClock() {
    const now = D.now(), time = h('time', { class: 'wall-time' }, now.slice(11)), day = h('p', {}, D.fmt(now.slice(0, 10), { weekday: 'long', day: 'numeric', month: 'long' }))
    fill(clock, time, day)
    if (asleep) sleepClock()
    else if (set.saver && Date.now() - touched > set.saver * 6e4 && !document.querySelector('dialog[open]')) goSleep()
  }
  function drawWeather() {
    const w = weather?.current && weather
    if (!w) return fill(sun, set.place ? null : h('button', { type: 'button', class: 'link', onclick: change }, t('Choose a place for the weather')))
    const deg = (n) => Math.round(n) + '°', from = w.hourly.time.findIndex((x) => x > w.current.time)
    fill(sun, h('div', { class: 'wall-now' }, skyIcon(w.current.weather_code, w.current.is_day), h('b', {}, deg(w.current.temperature_2m)), h('span', {}, weatherOf(w.current.weather_code)[2](), h('small', {}, set.place.name + ', ' + deg(w.daily.temperature_2m_min[0]) + ' / ' + deg(w.daily.temperature_2m_max[0])))),
      h('ol', { class: 'wall-hours' }, [0, 2, 4, 6, 8].map((n) => from + n).filter((i) => from >= 0 && w.hourly.time[i]).map((i) => h('li', {}, h('small', {}, w.hourly.time[i].slice(11)), skyIcon(w.hourly.weather_code[i], w.hourly.is_day[i]), h('span', {}, deg(w.hourly.temperature_2m[i])), h('small', {}, w.hourly.precipitation_probability[i] >= 20 ? w.hourly.precipitation_probability[i] + ' %' : '')))))
  }
  const getWeather = async () => {
    if (set.place) try { weather = await api('GET', `weather?lat=${set.place.lat}&lon=${set.place.lon}&unit=${set.unit}`) } catch { /* the last one stays */ } else weather = null
    if (!page.gone) drawWeather()
  }
  const get = async () => { const d = D.today(); try { items = await api('GET', `calendar?from=${d}&to=${d}`) } catch { /* the last one stays */ } if (!page.gone) draw() }

  // ---- Photos and the screensaver ----
  const nextPhoto = (el) => {
    if (!photos.length || page.gone) return
    const img = new Image()
    img.alt = ''
    img.onload = () => { if (page.gone) return; const old = [...el.querySelectorAll('img')]; el.prepend(img); old.forEach((o) => { o.classList.add('goes'); setTimeout(() => o.remove(), 1600) }) }
    img.src = '/api/photos/' + photos[shown++ % photos.length]
    if (shown % photos.length === 0) getPhotos()
  }
  const getPhotos = async () => { if (!set.photos && set.sleep !== 'photos') { photos = []; return } try { photos = await api('GET', 'photos') } catch { /* the last ones stay */ } }
  const sleepClock = () => { const now = D.now(), box = sleep.querySelector('.wall-sleep-clock'); if (box) { fill(box, h('b', {}, now.slice(11)), h('span', {}, D.fmt(now.slice(0, 10), { weekday: 'long', day: 'numeric', month: 'long' }))) } }
  const move = () => { const box = sleep.querySelector('.wall-sleep-clock'); if (box && !photos.length || box && set.sleep === 'clock') { box.style.left = 6 + Math.random() * 50 + '%'; box.style.top = 8 + Math.random() * 60 + '%' } }
  function goSleep() {
    asleep = true
    fill(sleep, h('div', { class: 'wall-sleep-photo' }), h('div', { class: 'wall-sleep-clock' }))
    sleep.hidden = false
    sleepClock()
    move()
    if (set.sleep === 'photos') nextPhoto(sleep.firstChild)
  }
  const wake = (e) => { touched = Date.now(); if (asleep) { asleep = false; sleep.hidden = true; e.preventDefault(); e.stopPropagation() } }
  sleep.addEventListener('click', wake)
  const events = ['pointerdown', 'keydown']
  const touch = (e) => { if (!asleep) touched = Date.now(); else if (e.type === 'keydown') wake(e) }
  events.forEach((n) => addEventListener(n, touch, true))
  document.addEventListener('fullscreenchange', drawFull)
  const awake = async () => { try { if (!document.hidden) lock = await navigator.wakeLock?.request('screen') } catch { /* not everywhere */ } }
  document.addEventListener('visibilitychange', awake)
  awake()

  function change() {
    sheet(t('Settings of this display'), (body) => {
      const found = h('div', { class: 'choices' })
      const store = (v) => { set = { ...set, ...v }; keep('wall', set); paint(); draw(); tickClock() }
      let timer
      const search = h('input', { id: 'wall-place', type: 'search', placeholder: t('Name of the town'), autocomplete: 'off', oninput: () => { clearTimeout(timer); timer = setTimeout(async () => {
        try { const l = search.value.trim().length < 2 ? [] : await api('GET', 'weather/places?lang=' + lang.code + '&q=' + encodeURIComponent(search.value.trim()))
          fill(found, l.map((p) => h('button', { type: 'button', class: 'choice', onclick: () => { search.value = ''; fill(found); store({ place: p }); getWeather() } }, icon('pin'), h('span', {}, h('b', {}, p.name), h('small', {}, p.detail)))), search.value.trim().length > 1 && !l.length && h('p', { class: 'calm' }, t('No place with this name'))) } catch (e) { fail(e) }
      }, 400) } })
      const box = h('div', { class: 'fields' })
      const row = (label, el, hint) => h('div', { class: 'field wide' }, h('label', {}, label), el, hint && h('small', { class: 'hint' }, hint))
      const yes = (label, on, run) => h('label', { class: 'switch-row' }, h('span', {}, label), h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: on, onchange: (e) => run(e.target.checked) }))
      const paint = () => fill(box,
        h('div', { class: 'field wide' }, h('label', { for: 'wall-place' }, t('Weather for')), set.place && h('div', { class: 'wall-chosen' }, h('b', {}, set.place.name), h('small', {}, set.place.detail), h('button', { type: 'button', class: 'link', onclick: () => { store({ place: null }); getWeather() } }, t('Remove'))), search, found, h('small', { class: 'hint' }, t('Weather data by Open-Meteo.com. Only the position of the town is sent there.'))),
        row(t('Temperature in'), segments([['c', '°C'], ['f', '°F']], set.unit, (v) => { store({ unit: v }); getWeather() }, t('Temperature in'))),
        row(t('Screensaver after'), h('select', { 'aria-label': t('Screensaver after'), onchange: (e) => store({ saver: +e.target.value }) }, [1, 5, 15, 30, 60, 0].map((n) => h('option', { value: String(n), selected: n === set.saver }, n ? tn(n, '{n} minute', '{n} minutes') : t('Never'))))),
        row(t('The screensaver shows'), segments([['photos', t('Photos')], ['clock', t('A clock')]], set.sleep, (v) => { store({ sleep: v }); getPhotos() }, t('The screensaver shows'))),
        h('div', { class: 'field wide' }, yes(t('Photos in the background'), set.photos, async (v) => { store({ photos: v }); if (v) { await getPhotos(); nextPhoto(back) } else fill(back) }), h('small', { class: 'hint' }, photos.length ? t('They come from Immich.') : t('Photos come from Immich, once a parent has connected it on the Connections page.'))),
        row(t('Show'), h('div', {}, wallParts().filter(([, , part]) => !part || shows(part)).map(([k, name]) => yes(name, !set.off.includes(k), (v) => store({ off: v ? set.off.filter((x) => x !== k) : [...set.off, k] }))))))
      paint()
      body.append(h('p', { class: 'ask' }, t('They apply to this device only.')), box)
    })
  }

  page.live([...names, 'people', 'hello'], draw)
  page.live(['calendar'], get)
  tickClock()
  drawWeather()
  getWeather()
  getPhotos().then(() => { if (set.photos) nextPhoto(back) })
  const timers = [setInterval(tickClock, 1000), setInterval(draw, 60000), setInterval(get, 300000), setInterval(getWeather, 900000), setInterval(() => { if (asleep) { move(); if (set.sleep === 'photos') nextPhoto(sleep.firstChild) } }, 20000), setInterval(() => { if (!asleep && set.photos) nextPhoto(back) }, 60000)]
  page.cleanup(() => {
    timers.forEach(clearInterval)
    events.forEach((n) => removeEventListener(n, touch, true))
    document.removeEventListener('fullscreenchange', drawFull)
    document.removeEventListener('visibilitychange', awake)
    lock?.release().catch(() => {})
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
  })
}
