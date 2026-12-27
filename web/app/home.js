// Home: today's date as the title, then a window for every person, lit when
// their day has something in it. Below are the blocks each person has chosen.
// It starts with what is planned, not with a greeting or a row of figures.
import { h, fill, icon, D, api, rows, need, colorOf, euro, euroShort, shows, state, keep, announce, person, persons } from './base.js'
import { t, tn, lang } from './texts.js'
import { redraw } from './motion.js'
import { face, faces, section, segments, sheet, toast, fail } from './ui.js'
import { itemRow, showItem, titleOf } from './calendar.js'
import { taskRow, dueOrder, isOpen, isLate } from './tasks.js'
import { slots, showRecipe } from './food.js'
import { planOn, planRow, sortedNotes, noteCard, editNote, postCard } from './around.js'

const wide = ['limits']
/** Every block of the page, with the part of the app it belongs to. */
const blocks = () => ({
  numbers: [t('Key figures'), ''], limits: [t('Warning about limits'), 'budget'], agenda: [t('Agenda'), ''], tasks: [t('Tasks'), ''], schedule: [t('Work, school and activities'), 'week'], meals: [t('Meals today'), 'meals'],
  shopping: [t('Shopping'), ''], notes: [t('Notes'), 'notes'], post: [t('Latest post'), 'notes'], birthdays: [t('Birthdays'), ''], eat: [t('Eat first'), 'pantry'],
})
function order() {
  const own = state.hello.prefs?.home, all = Object.keys(blocks())
  // Key figures are there for whoever wants them, but not shown at first.
  if (!Array.isArray(own)) return [...all.filter((id) => id !== 'numbers'), 'numbers'].map((id) => ({ id, on: id !== 'numbers' }))
  const known = own.filter((b) => all.includes(b.id))
  return [...known, ...all.filter((id) => !known.some((b) => b.id === id)).map((id) => ({ id, on: true }))]
}

export default async function home(page) {
  const names = ['tasks', 'shopping_items', 'shopping_lists', 'meals', 'recipes', 'pantry', 'week_plan', 'notes', 'posts', 'budget_categories']
  await need(...names)
  const today = D.today()
  let items = [], money = null, span = keep('home-agenda') || 'day'
  const get = async () => {
    ;[items, money] = await Promise.all([api('GET', `calendar?from=${D.week(today)}&to=${D.add(today, 35)}`), shows('budget') ? api('GET', 'money?month=' + today.slice(0, 7)).catch(() => null) : null])
  }
  await get()
  if (page.gone) return
  const house = h('div', { class: 'house' }), rooms = h('div', { class: 'rooms' })
  page.title.textContent = D.fmt(today, { weekday: 'long', day: 'numeric', month: 'long' })
  page.actions.append(h('a', { class: 'round bell', href: '#/news', 'aria-label': t('Notifications') }, icon('bell'), h('span', { class: 'badge', 'data-badge': '', hidden: !state.news }, String(state.news || ''))))
  page.stage.append(house)
  page.body.append(rooms, h('button', { type: 'button', class: 'link arrange', onclick: arrange }, t('Arrange this page')))
  const parts = {
    numbers: () => numbers(items, money, today), limits: () => limits(money),
    agenda: () => agenda(items, today, span, (v) => { span = v; keep('home-agenda', v); draw() }),
    schedule: () => schedule(today, span), tasks: () => todo(), meals: () => supper(today), shopping: () => basket(), birthdays: () => cakes(items, today), eat: () => eatFirst(today),
    notes: () => { const l = sortedNotes().slice(0, 4); return section(t('Notes'), h('a', { class: 'link', href: '#/notes' }, t('All notes')), l.length ? h('div', { class: 'notes-grid' }, l.map(noteCard)) : h('button', { type: 'button', class: 'link', onclick: () => editNote({}) }, t('Write a note for everyone'))) },
    post: () => { const p = rows('posts').slice().sort((a, b) => b.created_at - a.created_at)[0]; return p && section(t('Latest post'), h('a', { class: 'link', href: '#/posts' }, t('All posts')), postCard(p)) },
  }
  const draw = () => {
    const now = items.filter((i) => i.start.slice(0, 10) <= today && i.end.slice(0, 10) >= today)
    fill(house, wall(now), nextUp(now))
    redraw(rooms, paint)
  }
  const paint = () => {
    const all = blocks(), chosen = order().filter((b) => b.on && (!all[b.id][1] || shows(all[b.id][1]))).map((b) => b.id)
    // Two columns on a wide screen: the blocks go left and right in turn.
    const cols = [h('div', {}), h('div', {})], top = h('div', { class: 'rooms-top' })
    let n = 0
    for (const id of chosen) { const el = parts[id](); if (!el) continue; if (wide.includes(id)) top.append(el); else cols[n++ % 2].append(el) }
    for (const [i, c] of cols.entries()) [...c.children].forEach((el, k) => el.style.setProperty('order', String(k * 2 + i)))
    fill(rooms, top, cols)
  }
  page.live([...names, 'people', 'hello', 'labels'], draw)
  let busy = false
  page.live(['calendar', 'money'], async () => { if (busy) return; busy = true; try { await get(); if (!page.gone) draw() } catch {} busy = false })
  const clock = setInterval(draw, 60000)
  page.cleanup(() => clearInterval(clock))
}

function arrange() {
  sheet(t('Arrange this page'), (body) => {
    let list = order()
    const all = blocks(), box = h('div', { class: 'list' })
    const store = async (own) => { try { state.hello.prefs = await api('PATCH', 'me', { home: own }); announce('home'); announce('hello') } catch (e) { fail(e) } }
    const draw = () => fill(box, list.map((b, i) => { const [name, part] = all[b.id], off = part && !shows(part)
      return h('div', { class: 'row' + (off ? ' past' : '') }, h('label', { class: 'grow check-line' }, h('input', { type: 'checkbox', checked: b.on, onchange: (e) => { b.on = e.target.checked; store(list) } }), h('span', {}, h('b', {}, name), off && h('small', {}, ' ' + t('Hidden for the family')))),
        h('button', { type: 'button', class: 'round', disabled: !i, 'aria-label': t('Move {name} up', { name }), onclick: () => { list.splice(i - 1, 0, ...list.splice(i, 1)); draw(); store(list) } }, icon('up')), h('button', { type: 'button', class: 'round', disabled: i === list.length - 1, 'aria-label': t('Move {name} down', { name }), onclick: () => { list.splice(i + 1, 0, ...list.splice(i, 1)); draw(); store(list) } }, icon('down'))) }))
    draw()
    body.append(h('p', { class: 'ask' }, t('This is only for you, on all your devices.')), box, h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'big quiet', onclick: () => { store(null).then(() => { list = order(); draw(); toast(t('Back to the usual order')) }) } }, t('Back to the usual order'))))
  })
}

// The next thing today that has a time. It is the one bright bar of the page.
function nextUp(todays) {
  const now = D.now(), i = todays.filter((x) => !x.all_day && x.kind !== 'birthday' && x.end > now && x.start.slice(0, 10) === now.slice(0, 10)).sort((a, b) => (a.start <= now) - (b.start <= now) || a.start.localeCompare(b.start))[0]
  if (!i) return null
  const min = D.minutes(i.start) - D.minutes(now), f = new Intl.RelativeTimeFormat(lang.locale)
  const when = min <= 0 ? t('until {time}', { time: i.end.slice(11) }) : min < 60 ? f.format(min, 'minute') : f.format(Math.round(min / 60), 'hour')
  return h('div', { class: 'house-next' }, h('button', { type: 'button', class: 'next-up', onclick: () => showItem(i) }, h('time', {}, i.start.slice(11)), h('span', { class: 'grow' }, h('b', {}, titleOf(i)), h('small', {}, when)), faces(persons(i.people))))
}

// Windows whose light was on before stay on; new ones are switched on in turn.
const lights = new Set()
function wall(todays) {
  const now = D.now()
  let turn = 0
  const windows = rows('people').map((p) => {
    const mine = todays.filter((i) => i.kind !== 'birthday' && i.people.includes(p.id))
    const due = rows('tasks').filter((x) => isOpen(x) && x.due && x.due <= now.slice(0, 10) && x.people.includes(p.id))
    const plan = shows('week') ? planOn(now.slice(0, 10)).find((x) => x.people.includes(p.id) && (x.ends <= x.starts || x.ends > now.slice(11))) : null
    const next = mine.find((i) => i.all_day || i.end >= now)
    const birthday = todays.find((i) => i.kind === 'birthday' && i.id === p.id)
    const lit = birthday || next || plan || due.length
    const line = birthday ? t('Turns {n} today', { n: birthday.age }) : next ? (next.all_day ? next.title : `${next.start.slice(11)} ${next.title}`) : plan ? `${plan.starts} ${plan.title}` : due.length ? tn(due.length, '{n} task', '{n} tasks') : t('Free')
    const fresh = lit && !lights.has(p.id)
    if (lit) lights.add(p.id); else lights.delete(p.id)
    return h('a', { class: 'window' + (lit ? ' lit' : '') + (fresh ? ' switched' : ''), href: `#/calendar/${now.slice(0, 10)}/${p.id}`, css: { '--c': colorOf(p), '--i': turn++ } }, h('span', { class: 'pane' }, face(p, 'large')), h('b', {}, p.name), h('small', {}, line))
  })
  return h('div', { class: 'windows' }, windows)
}

const onDay = (items, d) => items.filter((i) => i.start.slice(0, 10) <= d && i.end.slice(0, 10) >= d)
const toBuy = () => { const saved = new Set(rows('shopping_lists').filter((l) => l.saved).map((l) => l.id)); return rows('shopping_items').filter((i) => !i.done && !saved.has(i.list)) }

function numbers(items, money, today) {
  const cell = (href, n, text) => h('a', { href }, h('strong', {}, String(n)), h('span', {}, text))
  const dates = onDay(items, today).filter((i) => i.kind !== 'birthday').length, open = rows('tasks').filter(isOpen).length, buy = toBuy().length
  return h('div', { class: 'numbers' }, cell('#/calendar/' + today, dates, tn(dates, 'appointment today', 'appointments today')), cell('#/tasks', open, tn(open, 'open task', 'open tasks')), cell('#/shopping', buy, tn(buy, 'thing to buy', 'things to buy')), money && cell('#/budget', euroShort(money.months[11].out), t('spent this month')))
}

function limits(money) {
  if (!money) return null
  const over = rows('budget_categories').filter((c) => c.type === 'out' && c.month_limit && (money.categories[c.id] || 0) > c.month_limit)
  return over.length ? h('a', { class: 'alert', href: '#/budget' }, icon('wallet'), h('div', {}, over.map((c) => h('p', {}, t('{name}: {a} over the limit of {b}', { name: c.name, a: euro(money.categories[c.id] - c.month_limit), b: euro(c.month_limit) }))))) : null
}

function agenda(items, today, span, pick) {
  const days = span === 'week' ? [0, 1, 2, 3, 4, 5, 6].map((n) => D.add(D.week(today), n)).filter((d) => d >= today) : [today, D.add(today, 1), D.add(today, 2)]
  const real = (d) => onDay(items, d)
  const later = items.find((i) => i.start.slice(0, 10) > days[days.length - 1] && i.kind !== 'birthday')
  const any = days.some((d) => real(d).length)
  return h('section', { class: 'part' }, h('div', { class: 'part-head' }, h('h2', {}, t('Agenda')), segments([['day', t('Day')], ['week', t('Week')]], span, pick, t('Agenda'))),
    days.map((d) => { const l = real(d); return l.length || d === today ? [h('h3', { class: 'day-name' + (d === today ? ' is-today' : '') }, D.near(d), h('small', {}, D.fmt(d, { day: 'numeric', month: 'long' }))), l.length ? h('div', { class: 'list' }, l.map((i) => itemRow(i, d))) : h('p', { class: 'calm' }, !any && later ? t('Nothing planned. Next is {title}, {day}.', { title: later.title, day: D.near(later.start.slice(0, 10)) }) : t('Nothing planned.'))] : null }))
}

function schedule(today, span) {
  const last = span === 'week' ? D.days(today, D.add(D.week(today), 6)) + 1 : 2
  const days = Array.from({ length: last }, (_, n) => D.add(today, n)).map((d) => [d, planOn(d)]).filter(([, l]) => l.length)
  if (!days.length) return null
  return section(t('Work and school'), h('a', { class: 'link', href: '#/week' }, t('Week plan')), days.map(([d, l]) => [h('h3', { class: 'day-name' }, D.near(d)), h('div', { class: 'list' }, l.map((x) => planRow(x, d)))]))
}

function todo() {
  const all = rows('tasks').filter(isOpen).sort((a, b) => isLate(b) - isLate(a) || dueOrder(a, b)), list = all.slice(0, 5)
  return section(t('Tasks'), h('a', { class: 'link', href: '#/tasks' }, all.length > list.length ? t('All {n}', { n: all.length }) : t('All tasks')), list.length ? h('div', { class: 'list' }, list.map(taskRow)) : h('p', { class: 'calm' }, t('Everything is done.')))
}

function supper(today) {
  const list = rows('meals').filter((m) => m.date === today), all = slots()
  list.sort((a, b) => all.findIndex(([k]) => k === a.slot) - all.findIndex(([k]) => k === b.slot))
  return section(t('Meals today'), h('a', { class: 'link', href: '#/meals' }, t('Meal plan')), list.length ? h('div', { class: 'list' }, list.map((m) => { const r = rows('recipes').find((x) => x.id === m.recipe); return h(r ? 'button' : 'div', { type: r ? 'button' : null, class: 'row', onclick: r ? () => showRecipe(r, m.serves) : null }, h('span', { class: 'time' }, all.find(([k]) => k === m.slot)[1]), h('span', { class: 'grow' }, h('b', {}, m.title), m.notes && h('small', {}, m.notes)), r && icon('recipe')) })) : h('p', { class: 'calm' }, t('Nothing planned to eat yet.')))
}

function basket() {
  const l = toBuy()
  return section(t('Shopping'), h('a', { class: 'link', href: '#/shopping' }, t('Whole list')), h('p', { class: 'calm' }, l.length ? l.slice(0, 8).map((i) => i.name).join(', ') + (l.length > 8 ? ' ' + t('and {n} more', { n: l.length - 8 }) : '') : t('Nothing to buy')))
}

function cakes(items, today) {
  const l = items.filter((i) => i.kind === 'birthday' && i.start >= today).slice(0, 4)
  return l.length ? section(t('Birthdays'), null, h('div', { class: 'list' }, l.map((i) => h('a', { class: 'row', href: '#/family/' + i.id }, face(person(i.id), 'small'), h('span', { class: 'grow' }, h('b', {}, t('{name} turns {n}', { name: i.title, n: i.age })), h('small', {}, D.near(i.start) === D.short(i.start) ? tn(D.days(today, i.start), 'in {n} day', 'in {n} days') : D.near(i.start))), icon('cake'))))) : null
}

function eatFirst(today) {
  const l = rows('pantry').filter((x) => x.use_by && D.days(today, x.use_by) <= 7).sort((a, b) => a.use_by.localeCompare(b.use_by)).slice(0, 5)
  return l.length ? section(t('Eat first'), h('a', { class: 'link', href: '#/pantry' }, t('Pantry')), h('div', { class: 'list' }, l.map((p) => h('a', { class: 'row', href: '#/pantry' }, h('span', { class: 'grow' }, h('b', {}, p.name)), h('small', { class: p.use_by < today ? 'late' : '' }, p.use_by < today ? t('Past its date') : D.near(p.use_by)))))) : null
}
