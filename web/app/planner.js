// The meal planner of one day: swipe through dishes, see the day and what is
// in it, send the ingredients to the shopping list and cook step by step. On a
// phone the dark and the light half are two pages, on a computer they stand
// side by side. The plan of the whole week is in food.js.
import { h, fill, icon, D, rows, byId, need, save, remove, api } from './base.js'
import { t, tn, lang, capital } from './texts.js'
import { toast, fail, choose, partText, niceAmount, sendPicture } from './ui.js'
import { addToList, currentItems } from './shopping.js'
import { mealWeek, slots, showRecipe, editMeal, scaled, together, atHome, sameFood } from './food.js'
import { dishes, credits, foodPicture } from './dishes.js'

const mains = ['breakfast', 'lunch', 'dinner']
const slotIcon = { breakfast: 'sunrise', lunch: 'sun', snack: 'apple', dinner: 'moon' }
const slotName = (k) => slots().find(([x]) => x === k)[1]
const pickText = (k) => ({ breakfast: t('Pick a plate for breakfast.'), lunch: t('Pick a plate for lunch.'), snack: t('Pick a plate for a snack.'), dinner: t('Pick a plate for dinner.') })[k]
const addText = (k) => ({ breakfast: t('Add to breakfast'), lunch: t('Add to lunch'), snack: t('Add as a snack'), dinner: t('Add to dinner') })[k]
const prepText = (k) => ({ breakfast: t('Prep breakfast'), lunch: t('Prep lunch'), snack: t('Prep the snack'), dinner: t('Prep dinner') })[k]
const readyText = (k) => ({ breakfast: t('Breakfast is ready!'), lunch: t('Lunch is ready!'), snack: t('The snack is ready!'), dinner: t('Dinner’s ready!') })[k]
const go = (...path) => { location.hash = '#/' + ['meals', ...path].filter(Boolean).join('/') }
const wide = () => matchMedia('(min-width: 960px)').matches
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
const minutes = (n) => new Intl.NumberFormat(lang.locale, { style: 'unit', unit: 'minute', unitDisplay: 'short' }).format(n)
const grams = (n) => new Intl.NumberFormat(lang.locale, { style: 'unit', unit: 'gram', unitDisplay: 'short' }).format(n)
const kcal = (n) => n.toLocaleString(lang.locale) + ' kcal'
const mealsOn = (date) => { const order = slots().map(([k]) => k); return rows('meals').filter((m) => m.date === date).sort((a, b) => order.indexOf(a.slot) - order.indexOf(b.slot)) }
const recipeOf = (m) => byId('recipes', m.recipe)
// Nobody buys half an onion: what is counted is rounded up for the shopping list.
const toBuy = (p) => [niceAmount(p.unit || !p.amount ? p.amount : Math.ceil(p.amount)), p.unit].filter(Boolean).join(' ')
const partsOf = (m) => { const r = recipeOf(m); return r ? together(scaled(r, m.serves)) : [] }

export async function meals(page) {
  const [what = '', a = '', b = '', c = ''] = page.params
  if (what === 'week') return mealWeek(page)
  await need('meals', 'recipes', 'pantry')
  if (page.gone) return
  page.head.hidden = true
  document.getElementById('main').classList.add('mp')
  const isDay = (x) => /^\d{4}-\d\d-\d\d$/.test(x) && D.str(D.of(x)) === x
  if (what === 'ideas') return day(page, isDay(a) ? a : D.today(), slots().some(([k]) => k === b) ? b : '', c, true)
  if (what === 'saved' && isDay(a)) return saved(page, a)
  if (what === 'list' && isDay(a)) return list(page, a)
  if (what === 'prep') return prep(page, a)
  return day(page, isDay(what) ? what : D.today(), '', '', false)
}

// ---- Shared parts ----

/** Two halves. "front" is the one a phone shows; "both" puts them under each other. */
function stage(page, dark, light, front) {
  page.body.append(h('div', { class: `mp-stage front-${front}` }, dark, light))
  document.getElementById('main').classList.toggle('mp-focus', front !== 'light')
}
const cook = (cls = '') => h('img', { class: 'mp-cook ' + cls, src: '/food/cook.svg', alt: '' })
const round = (name, label, onclick, more = {}) => h('button', { type: 'button', class: 'round mp-round', 'aria-label': label, title: label, onclick, ...more }, icon(name))
const button = (cls, onclick, ...inside) => h('button', { type: 'button', class: 'mp-big ' + cls, onclick }, inside)

/** The picture of a dish: its photo, or a plate with its ingredients. */
function plate(x, cls = '') {
  const drawn = () => { const pics = (x.ingredients || []).map((p) => foodPicture(p.name)).filter(Boolean).slice(0, 3); return h('span', { class: `mp-photo mp-drawn ${cls}` }, pics.length ? pics.map((src) => h('img', { src, alt: '' })) : icon('meals')) }
  const src = x.picture ? '/api/pictures/' + x.picture : x.photo
  if (!src) return drawn()
  const img = h('img', { class: `mp-photo ${cls}`, src, alt: '', draggable: 'false', onerror: () => img.replaceWith(drawn()) })
  return img
}
function food(name, cls = '') {
  const src = foodPicture(name)
  return h('span', { class: 'mp-food ' + cls }, src ? h('img', { src, alt: '', loading: 'lazy' }) : h('b', {}, name.slice(0, 1).toUpperCase()))
}
const bar = (done, all) => h('div', { class: 'mp-steps', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(all), 'aria-valuenow': String(done) }, all <= 14 ? Array.from({ length: all }, (_, i) => h('i', { class: i < done ? 'on' : '' })) : h('i', { css: { background: `linear-gradient(90deg, var(--mp-bar) ${(done * 100) / all}%, var(--mp-bar-off) 0)` } }))

/** A copy of a picture flies from one place to another. */
async function fly(from, to, ms = 520) {
  if (!from || !to || still()) return
  const a = from.getBoundingClientRect(), b = to.getBoundingClientRect()
  if (!a.width || !b.width) return
  const el = from.cloneNode(true)
  el.className += ' mp-fly'
  Object.assign(el.style, { left: a.left + 'px', top: a.top + 'px', width: a.width + 'px', height: a.height + 'px' })
  document.body.append(el)
  const x = b.left + b.width / 2 - a.left - a.width / 2, y = b.top + b.height / 2 - a.top - a.height / 2
  const move = el.animate([{ transform: 'none' }, { transform: `translate(${x * 0.45}px, ${y * 0.45 - 50}px) rotate(12deg) scale(.7)`, offset: 0.45 }, { transform: `translate(${x}px, ${y}px) scale(${b.width / a.width})` }], { duration: ms, easing: 'cubic-bezier(.4, 0, .2, 1)' })
  await Promise.race([move.finished.catch(() => {}), wait(ms + 200)])
  el.remove()
}
function countUp(el, to, text) {
  const from = el.value ?? to
  el.value = to
  clearInterval(el.timer)
  el.textContent = text(to)
  if (from === to || still()) return
  const start = performance.now()
  const tick = () => { const k = Math.min(1, (performance.now() - start) / 450); el.textContent = text(Math.round(from + (to - from) * k)); if (k === 1) clearInterval(el.timer) }
  tick()
  el.timer = setInterval(tick, 30)
}

// ---- Dishes to choose from: the family's recipes and the built-in ideas ----

const credit = (idea) => (credits[idea] ? t('Photo: {name}', { name: credits[idea].join(', ') }) : '')
function choices() {
  const own = rows('recipes'), had = new Set(own.map((r) => r.idea).filter(Boolean)), all = dishes()
  return [...own.map((r) => ({ ...r, key: r.idea || r.id, slots: all.find((d) => d.idea === r.idea)?.slots })), ...all.filter((d) => !had.has(d.idea)).map((d) => ({ ...d, key: d.idea }))]
}
/** What suits this meal comes first: planned for it before, favourites, ideas made for it. */
function ranked(slot, date) {
  const before = new Map(), today = new Set(mealsOn(date).map((m) => m.recipe).filter(Boolean))
  for (const m of rows('meals')) if (m.slot === slot && m.recipe) before.set(m.recipe, (before.get(m.recipe) || 0) + 1)
  const worth = (x) => (today.has(x.id) ? -9 : 0) + (x.id && before.has(x.id) ? 3 : 0) + (x.favourite ? 2 : 0) + (x.slots ? (x.slots.split(' ')[0] === slot ? 2.5 : x.slots.includes(slot) ? 2 : 0) : 1)
  return choices().map((x) => [worth(x), x]).sort((a, b) => b[0] - a[0]).map(([, x]) => x)
}
/** An idea becomes a recipe of the family, with its photo. */
async function asRecipe(x, more = {}) {
  const had = x.id ? byId('recipes', x.id) : rows('recipes').find((r) => r.idea === x.idea)
  if (had) return had
  const photo = await fetch(x.photo)
  if (!photo.ok) throw new Error(t('Something went wrong. Try again.'))
  const { id } = await api('POST', 'pictures', await photo.blob())
  const { title, serves, prep, cook, kcal, protein, carbs, fat, ingredients, steps, idea } = x
  return save('recipes', null, { title, serves, prep, cook, kcal, protein, carbs, fat, ingredients, steps, idea, picture: id, notes: credit(idea), ...more })
}

// ---- The day: dish ideas and the plan ----

function day(page, date, slot, changing, ideasFirst) {
  const empty = () => mains.find((k) => !mealsOn(date).some((m) => m.slot === k))
  let busy = false, full = false, order = [], at = 0
  slot ||= empty() || 'dinner'
  const swap = () => (changing ? byId('meals', changing) : null)

  // The dark half: a fan of plates.
  const hint = h('p', { class: 'mp-sub', role: 'status' }), cards = h('div', { class: 'mp-deck' }), minis = h('div', { class: 'mp-arc' }), tray = h('div', { class: 'mp-tray' })
  const name = h('h2', { class: 'mp-dish' }), facts = h('p', { class: 'mp-sub' }), heart = round('heart', t('Favourite'), () => like())
  const addOne = button('lime', () => add())
  const other = h('button', { type: 'button', class: 'mp-link', onclick: () => editMeal({ date, slot }) }, t('Write something else'))
  const dark = h('section', { class: 'mp-dark mp-ideas', 'aria-label': t('Dish ideas') },
    h('header', { class: 'mp-top' }, h('span', {}, round('left', t('Back to the plan'), () => go(date), { class: 'round mp-round mp-phone' }), round('shuffle', t('Mix'), () => mix())), h('b', {}, t('Dish ideas')), heart),
    h('h1', {}, t('What looks good?')), hint, tray, cards, name, facts, minis, h('div', { class: 'mp-foot' }, addOne, other))
  const around = (i) => { const n = order.length; let d = (((i - at) % n) + n) % n; if (d > n / 2) d -= n; return d }
  const shown = (els, make, reach, box) => {
    order.forEach((x, i) => {
      const d = around(i)
      let el = els.get(x.key)
      if (Math.abs(d) > reach) { if (el) { els.delete(x.key); el.remove() } return }
      if (!el) { els.set(x.key, el = make(x, i)); box.append(el) }
      el.style.setProperty('--o', d); el.style.setProperty('--a', Math.abs(d)); el.style.zIndex = String(9 - Math.abs(d))
      el.classList.toggle('on', d === 0)
      el.setAttribute('aria-hidden', String(d !== 0 && box === cards)); if (box === cards) el.tabIndex = d === 0 ? 0 : -1
    })
  }
  let big = new Map(), small = new Map()
  const now = () => order[at]
  const move = (n) => { at = (((at + n) % order.length) + order.length) % order.length; turn() }
  function turn() {
    const step = (key) => { const i = order.findIndex((x) => x.key === key); if (i === at) details(); else { at = i; turn() } }
    shown(big, (x) => h('button', { type: 'button', class: 'mp-card', 'aria-label': t('Show {name}', { name: x.title }), onclick: () => { if (!swiped) step(x.key) } }, plate(x)), 2, cards)
    shown(small, (x) => h('button', { type: 'button', class: 'mp-mini', 'aria-label': x.title, onclick: () => { at = order.findIndex((y) => y.key === x.key); turn() } }, plate(x)), 2, minis)
    const x = now()
    name.textContent = x.title
    facts.textContent = [x.kcal > 0 && kcal(x.kcal), x.protein > 0 && t('{n} g protein', { n: x.protein }), x.prep + x.cook > 0 && minutes(x.prep + x.cook)].filter(Boolean).join(' · ')
    refresh()
  }
  const live = () => { const x = now(); return (x.id ? byId('recipes', x.id) : rows('recipes').find((r) => r.idea && r.idea === x.idea)) || x }
  function refresh() {
    const m = swap(), picked = mealsOn(date), n = mains.filter((k) => picked.some((x) => x.slot === k)).length
    hint.textContent = full ? tn(picked.length, '{n} meal picked.', '{n} meals picked.') : pickText(slot)
    heart.setAttribute('aria-pressed', String(!!live().favourite))
    fill(addOne, full ? [t('See ingredients'), icon('arrow')] : m ? [t('Take this one'), icon('arrow')] : [addText(slot), icon('arrow')])
    addOne.disabled = busy
    other.hidden = full || !!m
    fill(tray, mains.map((k) => { const y = picked.find((p) => p.slot === k); return h('button', { type: 'button', class: 'mp-spot', 'data-slot': k, 'aria-pressed': String(k === slot && !full), 'aria-label': y ? `${slotName(k)}: ${y.title}` : slotName(k), onclick: () => (y ? go(date) : pick(k)) }, y ? plate(recipeOf(y) || {}) : icon(slotIcon[k])) }))
    tray.setAttribute('data-done', String(n))
  }
  function deal() { order = ranked(slot, date); at = 0; big = new Map(); small = new Map(); fill(cards); fill(minis); turn() }
  const pick = (k, meal = '') => { slot = k; changing = meal; full = false; deal(); draw() }
  const mix = () => { for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]] } at = 0; turn() }
  const like = async () => { const x = live(); try { if (x.id) await save('recipes', x.id, { favourite: !x.favourite }); else await asRecipe(x, { favourite: true }) } catch (e) { fail(e) } }
  const details = () => { const x = live(); showRecipe(x.id ? x : { ...x, notes: credit(x.idea) }) }
  async function add() {
    if (busy) return
    if (full) return go('list', date)
    busy = true
    addOne.disabled = true
    try {
      const m = swap(), x = live(), from = cards.querySelector('.on .mp-photo')
      const to = page.body.querySelector(wide() ? `.mp-slot[data-slot="${slot}"] .mp-pic` : `.mp-spot[data-slot="${slot}"]`)
      const work = asRecipe(x).then((r) => ({ title: r.title, recipe: r.id, listed: false }))
      const [v] = await Promise.all([work, fly(from, to)])
      await save('meals', m?.id, m ? v : { ...v, date, slot, serves: rows('people').length || 2 })
      if (page.gone) return
      busy = false
      if (m) { changing = ''; toast(t('Changed')); if (!wide()) return go(date) }
      const next = empty()
      if (next) return pick(next)
      full = true
      refresh(); draw()
      if (!wide()) { fill(addOne, t('Menu ready'), icon('check')); addOne.disabled = true; await wait(still() ? 0 : 900); if (!page.gone) go(date) }
    } catch (e) { busy = false; refresh(); fail(e) }
  }

  // Swiping. Up and down still scrolls the page.
  let start = null, swiped = false
  cards.addEventListener('pointerdown', (e) => { if (e.button === 0) { start = { x: e.clientX, id: e.pointerId }; swiped = false } })
  cards.addEventListener('pointermove', (e) => {
    if (!start || e.pointerId !== start.id) return
    const by = e.clientX - start.x
    if (!swiped && Math.abs(by) < 8) return
    if (!swiped) { swiped = true; cards.setPointerCapture(e.pointerId) }
    cards.classList.add('drag')
    cards.style.setProperty('--d', String(Math.max(-1.2, Math.min(1.2, by / (cards.clientWidth * 0.75)))))
  })
  const drop = (e) => {
    if (!start) return
    const by = e.type === 'pointerup' && swiped ? e.clientX - start.x : 0
    start = null
    cards.classList.remove('drag')
    cards.style.setProperty('--d', '0')
    if (Math.abs(by) > 45) move(by < 0 ? 1 : -1)
    setTimeout(() => { swiped = false })
  }
  cards.addEventListener('pointerup', drop)
  cards.addEventListener('pointercancel', drop)
  dark.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); move(e.key === 'ArrowRight' ? 1 : -1); cards.querySelector('.on').focus({ preventScroll: true }) } })

  // The light half: the plan.
  const strip = h('div', { class: 'mp-days' }), menu = h('div', { class: 'mp-menu' }), total = h('b', {}), grid = h('div', { class: 'mp-macros' }), split = h('div', { class: 'mp-split' })
  const reset = round('repeat', t('Clear the day'), () => clear()), done = button('dark', () => go('saved', date), t('Save plan'), icon('calendar')), estimate = h('small', {}, t('For one person, estimated'))
  const light = h('section', { class: 'mp-light mp-plan', 'aria-label': t('My meal plan') },
    h('header', { class: 'mp-title' }, h('div', {}, h('p', { class: 'mp-sub' }, [date === D.today() ? t('Today') : capital(D.fmt(date, { weekday: 'long' })), D.fmt(date, { day: 'numeric', month: 'long' })].join(' · ')), h('h1', {}, t('My meal plan'))), cook('peek')),
    h('div', { class: 'mp-line' }, round('left', t('Earlier'), () => go(D.add(date, -7))), strip, round('right', t('Later'), () => go(D.add(date, 7)))),
    h('div', { class: 'mp-line' }, h('h2', {}, t('On the menu')), h('a', { class: 'mp-link', href: '#/meals/week' }, icon('week'), t('Whole week')), reset),
    menu, h('div', { class: 'mp-total' }, h('div', { class: 'mp-line' }, h('h2', {}, t('Daily total')), total), split, grid, estimate), h('div', { class: 'mp-foot' }, done))
  const clear = async () => {
    const all = mealsOn(date)
    try { for (const m of all) await remove('meals', m.id) } catch (e) { return fail(e) }
    full = false
    toast(t('Deleted'), { label: t('Undo'), run: async () => { try { for (const m of all) await save('meals', null, { ...m }) } catch (e) { fail(e) } } })
  }
  const choose1 = async (m) => {
    const r = recipeOf(m)
    const what = await choose(m.title, [r && { value: 'prep', label: prepText(m.slot), icon: 'chef' }, { value: 'other', label: t('Choose another dish'), icon: 'repeat' }, { value: 'edit', label: t('Edit or delete'), icon: 'note' }].filter(Boolean))
    if (what === 'prep') go('prep', m.id)
    if (what === 'other') { if (wide()) pick(m.slot, m.id); else go('ideas', date, m.slot, m.id) }
    if (what === 'edit') editMeal(m)
  }
  const open = (k) => { if (wide()) pick(k); else go('ideas', date, k) }
  function draw() {
    const monday = D.week(date), all = mealsOn(date)
    fill(strip, [0, 1, 2, 3, 4, 5, 6].map((i) => { const d = D.add(monday, i), n = mealsOn(d).length; return h('a', { href: '#/meals/' + d, class: d === D.today() ? 'is-now' : '', 'aria-current': d === date ? 'date' : null, 'aria-label': D.long(d) + (n ? ', ' + tn(n, '{n} meal picked.', '{n} meals picked.') : '') }, h('small', {}, D.fmt(d, { weekday: 'narrow' })), h('b', {}, D.fmt(d, { day: 'numeric' }).replace(/\D/g, '')), h('i', { class: n ? 'on' : '' })) }))
    const row = (m) => { const r = recipeOf(m); return h('div', { class: `mp-slot filled is-${m.slot}`, 'data-slot': m.slot }, h('button', { type: 'button', class: 'mp-open', onclick: () => (r ? showRecipe(r, m.serves) : editMeal(m)) }, plate(r || {}, 'mp-pic'), h('span', {}, h('em', {}, slotName(m.slot)), h('b', {}, m.title), h('small', {}, r?.kcal > 0 ? [kcal(r.kcal), r.protein > 0 && t('{n} g protein', { n: r.protein })].filter(Boolean).join(' · ') : m.notes))), round('dots', t('More about {name}', { name: m.title }), () => choose1(m))) }
    fill(menu, slots().map(([k, label]) => { const had = all.filter((m) => m.slot === k); return had.length ? had.map(row) : k === 'snack' ? null : h('button', { type: 'button', class: `mp-slot is-${k}` + (k === slot && !full ? ' next' : ''), 'data-slot': k, onclick: () => open(k) }, h('span', { class: 'mp-pic' }, icon(slotIcon[k])), h('span', {}, h('b', {}, label), h('small', {}, t('Pick a plate'))), icon('plus')) }),
      !all.some((m) => m.slot === 'snack') && h('button', { type: 'button', class: 'mp-link', onclick: () => open('snack') }, icon('plus'), t('Add a snack')))
    const sum = (k) => all.reduce((s, m) => s + (recipeOf(m)?.[k] || 0), 0), p = sum('protein'), c = sum('carbs'), f = sum('fat')
    countUp(total, sum('kcal'), kcal)
    fill(split, p + c + f ? [['p', p * 4], ['c', c * 4], ['f', f * 9]].map(([k, v]) => h('i', { class: k, css: { 'flex-grow': String(v) } })) : h('i'))
    fill(grid, [['p', t('Protein'), p], ['c', t('Carbs'), c], ['f', t('Fat'), f]].map(([k, label, v]) => h('span', { class: k }, h('small', {}, label), h('b', {}, grams(v)))))
    reset.hidden = !all.length
    done.disabled = !all.length
  }
  page.add = () => (wide() ? cards.querySelector('.on')?.focus() : go('ideas', date))
  full = !changing && !ideasFirst && !empty()
  stage(page, dark, light, ideasFirst ? 'dark' : 'light')
  deal()
  page.live(['meals', 'recipes', 'people'], () => {
    if (changing && !swap()) changing = ''
    if (!busy) refresh()
    draw()
  })
}

// ---- The plan is done ----

function saved(page, date) {
  const all = mealsOn(date)
  if (!all.length) return go(date)
  const trio = mains.every((k) => all.some((m) => m.slot === k))
  const sparks = h('div', { class: 'mp-sparks', 'aria-hidden': 'true' }, Array.from({ length: 14 }, (_, i) => h('i', { css: { '--i': String(i) } })))
  const cooks = all.some((m) => partsOf(m).length)
  stage(page, null, h('section', { class: 'mp-light mp-saved' }, h('header', { class: 'mp-top' }, round('left', t('Back to the plan'), () => go(date)), h('span', { class: 'mp-tag', role: 'status' }, icon('check'), t('Plan saved')), h('span')),
    h('div', { class: 'mp-cheer' }, sparks, cook('wave')), h('h1', {}, trio ? t('That’s a tasty trio!') : t('That’s a tasty plan!')), h('p', { class: 'mp-sub' }, tn(all.length, '{n} meal picked.', '{n} meals picked.')),
    h('div', { class: 'mp-trio' }, all.slice(0, 4).map((m) => plate(recipeOf(m) || {}))),
    h('div', { class: 'mp-foot' }, button('dark', () => (cooks ? go('list', date) : go(date)), cooks ? t('Build shopping list') : t('Back to the plan'), icon('arrow')))), 'one')
}

// ---- From plate to list ----

async function list(page, date) {
  await need('shopping_items', 'shopping_lists', 'labels')
  if (page.gone) return
  const sub = h('p', { class: 'mp-sub' }), box = h('div', { class: 'mp-meals' }), main = button('lime', () => press()), what = h('div', { class: 'mp-rows' }), count = h('p', { class: 'mp-sub', role: 'status' }), steps = h('div')
  const next = button('dark', () => go('prep', nextMeal().id))
  const dark = h('section', { class: 'mp-dark', 'aria-label': t('From plate to list') }, h('header', { class: 'mp-top' }, round('left', t('Back to the plan'), () => go(date)), h('b', {}, t('My recipes')), h('small', {}, D.near(date))), h('h1', { class: 'start' }, t('From plate to list')), sub, box, h('div', { class: 'mp-foot' }, main))
  const light = h('section', { class: 'mp-light', 'aria-label': t('Shopping list') }, h('header', { class: 'mp-title' }, h('div', {}, h('h1', {}, t('Shopping list')), count), cook('peek')), steps, what, h('div', { class: 'mp-foot' }, next))
  const all = () => mealsOn(date).filter((m) => partsOf(m).length)
  const nextMeal = () => { const l = all(), hour = +D.now().slice(11, 13), from = date === D.today() ? (hour < 11 ? 0 : hour < 16 ? 1 : 3) : 0; return l.find((m) => slots().findIndex(([k]) => k === m.slot) >= from) || l[l.length - 1] }
  const onList = (name) => currentItems().filter((i) => sameFood(i.name, name))
  const got = (name) => !onList(name).some((i) => !i.done) // bought, at home, or cleared from the list since
  const needed = () => together(all().flatMap(partsOf)), listed = () => together(all().filter((m) => m.listed).flatMap(partsOf))
  let busy = false
  async function add(m) {
    const card = box.querySelector(`[data-meal="${m.id}"]`), pics = card ? [...card.querySelectorAll('.mp-food')].slice(0, 4) : []
    await Promise.all([...pics.map((el, i) => wait(i * 90).then(() => fly(el, count, 480))),
      addToList(partsOf(m).filter((p) => !atHome(p.name)).map((p) => ({ name: p.name, amount: toBuy(p) })), true, true)])
    await save('meals', m.id, { listed: true })
  }
  async function run(work) { if (busy) return; busy = true; try { await work() } catch (e) { fail(e) } busy = false; if (!page.gone) draw() }
  const press = () => run(async () => {
    const open = all().filter((m) => !m.listed)
    if (open.length) { for (const m of open) await add(m); return }
    const ticked = needed().flatMap((p) => onList(p.name)).filter((i) => !i.done)
    for (const i of ticked) await save('shopping_items', i.id, { done: true })
    toast(t('Everything is in the basket.'), { label: t('Undo'), run: () => ticked.forEach((i) => save('shopping_items', i.id, { done: false })) })
  })
  const tick = (p) => run(async () => {
    const here = onList(p.name), open = here.filter((i) => !i.done)
    if (open.length) for (const i of open) await save('shopping_items', i.id, { done: true })
    else if (here.length) await save('shopping_items', here[here.length - 1].id, { done: false })
    else await addToList([{ name: p.name, amount: toBuy(p) }], true, true)
  })
  function draw() {
    const l = all(), total = needed(), have = listed(), ready = l.length > 0 && l.every((m) => m.listed), checked = have.filter((p) => got(p.name))
    sub.textContent = l.length ? t('Tap a meal to add its ingredients.') : t('None of these meals has a recipe with ingredients.')
    fill(box, l.map((m) => { const r = recipeOf(m), parts = partsOf(m); return h('button', { type: 'button', class: 'mp-meal', 'data-meal': m.id, 'aria-pressed': String(!!m.listed), onclick: () => (m.listed ? toast(t('On the list already')) : run(() => add(m))) },
      plate(r), h('span', { class: 'grow' }, h('small', {}, [slotName(m.slot), r.prep + r.cook > 0 && minutes(r.prep + r.cook)].filter(Boolean).join(' · ')), h('b', {}, m.title)), h('span', { class: 'mp-plus' }, icon(m.listed ? 'check' : 'plus')),
      h('span', { class: 'mp-foods' }, parts.slice(0, 4).map((p) => food(p.name)), h('small', {}, tn(parts.length, '{n} ingredient', '{n} ingredients')))) }))
    const left = have.length - checked.length
    fill(main, ready ? (left ? [t('Check remaining items'), icon('check')] : [t('All set'), icon('check')]) : [t('Add all meals'), icon('arrow')])
    main.disabled = !l.length || ready && !left
    const values = { a: ready ? checked.length : have.length, b: total.length }
    count.textContent = ready ? t('{a} of {b} items checked', values) : t('{a} of {b} items added', values)
    fill(steps, total.length > 0 && bar(values.a, values.b))
    fill(what, have.length ? have.map((p) => { const ok = got(p.name), home = atHome(p.name) && !onList(p.name).length; return h('button', { type: 'button', class: 'mp-item' + (ok ? ' done' : ''), role: 'checkbox', 'aria-checked': String(ok), onclick: () => tick(p) }, food(p.name), h('b', {}, p.name), h('small', {}, home ? t('In the pantry') : toBuy(p)), icon('check')) })
      : h('div', { class: 'mp-none' }, icon('basket'), h('h2', {}, t('Ready for your picks')), h('p', { class: 'mp-sub' }, t('Your ingredients will appear here.'))))
    const n = l.length ? nextMeal() : null
    next.hidden = !n
    if (n) { fill(next, prepText(n.slot), icon('arrow')); next.disabled = !ready }
  }
  stage(page, dark, light, 'both')
  page.live(['meals', 'recipes', 'pantry', 'shopping_items', 'shopping_lists'], () => { if (!busy) draw() })
}

// ---- Cooking, step by step ----

/** Which ingredients a step speaks of. Words can have other endings there. */
function mentioned(text, parts) {
  const bare = (x) => x.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, ''), whole = bare(text), said = whole.split(/[^\p{L}]+/u)
  return parts.filter((p) => { const name = bare(p.name); return whole.includes(name) || name.split(/[^\p{L}]+/u).some((w) => w.length > 3 && said.some((s) => s.startsWith(w.slice(0, Math.max(3, w.length - 2))))) })
}

function prep(page, id) {
  const m = byId('meals', id), r = m && recipeOf(m)
  if (!r) return go()
  const parts = partsOf(m), lines = (r.steps || '').split(/\n+/).map((s) => s.replace(/^\d+[.)]\s*/, '').trim()).filter(Boolean)
  const steps = lines.length ? lines.map((text) => ({ text, uses: mentioned(text, parts) })) : parts.map((p) => ({ text: '', uses: [p] }))
  if (!steps.length) { showRecipe(r, m.serves); return go(m.date) }
  let at = 0
  const used = () => new Set(at >= steps.length ? parts : steps.slice(0, at).flatMap((s) => s.uses))
  const where = h('small', { role: 'status' }), bars = h('div'), middle = h('div', { class: 'mp-now' }), next = button('lime', () => forward()), back = round('left', t('Back'), () => (at ? (at--, draw()) : go(m.date)))
  const about = [tn(m.serves || r.serves || 1, 'For {n} person', 'For {n} people'), r.prep + r.cook > 0 && minutes(r.prep + r.cook)].filter(Boolean).join(' · ')
  const foot = h('div', { class: 'mp-foot' }, next)
  const dark = h('section', { class: 'mp-dark mp-prep' }, h('header', { class: 'mp-top' }, back, h('b', {}, prepText(m.slot)), where), bars, h('h2', { class: 'mp-dish' }, r.title), h('p', { class: 'mp-sub' }, about), middle, foot)
  const dish = h('div', { class: 'mp-plate' }), rest = h('div', { class: 'mp-rows' })
  const light = h('section', { class: 'mp-light mp-cream', 'aria-label': t('My plate') }, h('header', { class: 'mp-title' }, h('h1', {}, t('My plate'))), dish, rest)
  const seen = h('div', { class: 'mp-onplate' }, plate(r)), blank = h('span', { class: 'mp-blank' }, icon('meals'), t('Ready to plate'))
  dish.append(blank, seen)
  let busy = false
  async function forward() {
    if (busy) return
    if (at >= steps.length) return go(m.date)
    busy = true
    await Promise.all([...middle.querySelectorAll('.mp-food')].map((el, i) => wait(i * 80).then(() => fly(el, dish, 460))))
    busy = false
    at++
    if (!page.gone) draw()
  }
  const photo = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
    const file = photo.files[0]
    if (!file) return
    try { const picture = await sendPicture(file); await save('recipes', r.id, { picture, ...(r.idea && r.notes === credit(r.idea) && { notes: '' }) }); toast(t('Saved')); r.picture = picture; fill(seen, plate(r)) } catch (e) { fail(e) }
    photo.value = ''
  } })
  function draw() {
    const end = at >= steps.length, s = steps[at]
    where.textContent = end ? t('Complete') : t('Step {a} of {b}', { a: at + 1, b: steps.length })
    fill(bars, bar(Math.min(at + 1, steps.length), steps.length))
    if (end) fill(middle, h('div', { class: 'mp-cheer' }, cook('wave')), h('h1', {}, readyText(m.slot)), h('p', { class: 'mp-sub' }, t('Enjoy your meal. A photo of your plate becomes the picture of the recipe.')), photo, h('button', { type: 'button', class: 'mp-link', onclick: () => photo.click() }, icon('camera'), t('Take a photo of your plate')))
    else fill(middle, h('div', { class: 'mp-ring' + (s.uses.length > 1 ? ' many' : '') }, s.uses.length ? s.uses.slice(0, 4).map((p) => food(p.name)) : cook()), h('div', { class: 'mp-amounts' }, s.uses.filter((p) => p.amount).map((p) => h('span', {}, s.uses.length > 1 ? partText(p) : [niceAmount(p.amount), p.unit].filter(Boolean).join(' ')))),
      s.uses.length > 0 && s.uses.length < 3 && h('h1', {}, new Intl.ListFormat(lang.locale).format(s.uses.map((p) => p.name))), s.text && h('p', { class: 'mp-say' }, s.text))
    fill(next, end ? [t('Done'), icon('check')] : at === steps.length - 1 ? [t('Finish plate'), icon('arrow')] : [t('Add to plate'), icon('arrow')])
    blank.hidden = at > 0
    seen.style.setProperty('--show', at === 0 ? '0%' : `${end ? 50 : 20 + (at * 22) / steps.length}%`)
    dish.classList.toggle('full', end)
    const u = used()
    fill(rest, end && r.kcal > 0 ? h('div', { class: 'mp-result' }, h('h2', {}, r.title), h('p', { class: 'mp-sub' }, t('{sum} for one person, estimated', { sum: kcal(r.kcal) })), h('div', { class: 'mp-boxes' }, [['p', t('Protein'), r.protein], ['c', t('Carbs'), r.carbs], ['f', t('Fat'), r.fat]].map(([k, label, v]) => h('span', { class: k }, h('small', {}, label), h('b', {}, grams(v)))))) : null,
      end ? h('p', { class: 'mp-all' }, icon('check'), t('All steps complete')) : parts.map((p) => h('div', { class: 'mp-item' + (u.has(p) ? ' in' : '') }, food(p.name), h('b', {}, p.name), h('small', {}, [niceAmount(p.amount), p.unit].filter(Boolean).join(' ')))))
  }
  // The screen stays on while someone cooks.
  let screen = null
  const awake = async () => { try { if (!document.hidden) screen = await navigator.wakeLock?.request('screen'); if (page.gone) screen?.release() } catch {} }
  awake()
  document.addEventListener('visibilitychange', awake)
  page.cleanup(() => { document.removeEventListener('visibilitychange', awake); screen?.release().catch(() => {}) })
  stage(page, dark, light, 'both')
  draw()
}
