// Home: the family's house. Every person has a window, lit when their day has
// something in it. Below it is everything that matters today.
import { h, fill, svg, icon, D, api, rows, need, me, colorOf, byId, euroShort } from './base.js'
import { t, tn } from './texts.js'
import { face, section } from './ui.js'
import { itemRow } from './calendar.js'
import { taskRow, dueOrder } from './tasks.js'
import { slots, showRecipe } from './food.js'

export default async function home(page) {
  await need('tasks', 'shopping_items', 'shopping_lists', 'meals', 'recipes', 'pantry')
  const today = D.today()
  let items = [], money = null
  const get = async () => {
    ;[items, money] = await Promise.all([api('GET', `calendar?from=${today}&to=${D.add(today, 14)}`), api('GET', 'money?month=' + today.slice(0, 7)).catch(() => null)])
  }
  await get()
  if (page.gone) return
  const house = h('div', { class: 'house' }), rooms = h('div', { class: 'rooms' })
  page.head.replaceWith(house)
  page.body.append(rooms)
  const draw = () => {
    fill(house, sky(), wall(items.filter((i) => i.start.slice(0, 10) <= today && i.end.slice(0, 10) >= today)))
    fill(rooms, day(items, today), todo(), h('div', { class: 'pair' }, supper(today), basket(), eatFirst(today), spent(money)), ahead(items, today))
  }
  page.live(['tasks', 'shopping_items', 'meals', 'recipes', 'pantry', 'people', 'hello'], draw)
  let busy = false
  page.live(['calendar', 'money'], async () => { if (busy) return; busy = true; try { await get(); if (!page.gone) draw() } catch {} busy = false })
  const clock = setInterval(draw, 60000)
  page.cleanup(() => clearInterval(clock))
}

function sky() {
  const hour = +D.now().slice(11, 13)
  const [part, words] = hour < 5 ? ['night', t('Good night')] : hour < 11 ? ['morning', t('Good morning')] : hour < 17 ? ['day', t('Hello')] : hour < 21 ? ['evening', t('Good evening')] : ['night', t('Good evening')]
  const heart = 'M0 8C-6 3-9 0-9-4a4.700 4.700 0 0 1 9-2 4.700 4.700 0 0 1 9 2C9 0 6 3 0 8Z'
  return h('header', { class: 'sky ' + part },
    h('div', { class: 'greeting' }, h('p', {}, `${words}, ${me().name}`), h('h1', {}, D.fmt(D.today(), { weekday: 'long' })), h('p', { class: 'date' }, D.fmt(D.today(), { day: 'numeric', month: 'long' }))),
    svg('svg', { class: 'smoke', viewBox: '-20 -60 60 80', 'aria-hidden': 'true' }, svg('path', { d: heart, transform: 'translate(0 0)', fill: '#fff' }), svg('path', { d: heart, transform: 'translate(15 -26) scale(.62)', fill: '#fff', opacity: '.8' }), svg('path', { d: heart, transform: 'translate(6 -46) scale(.4)', fill: '#fff', opacity: '.6' })))
}

function wall(todays) {
  const now = D.now()
  const windows = rows('people').map((p) => {
    const mine = todays.filter((i) => i.kind !== 'birthday' && i.people.includes(p.id))
    const due = rows('tasks').filter((x) => !x.done && x.due && x.due <= now.slice(0, 10) && x.people.includes(p.id))
    const next = mine.find((i) => i.all_day || i.end >= now)
    const birthday = todays.find((i) => i.kind === 'birthday' && i.id === p.id)
    const lit = birthday || next || due.length
    const line = birthday ? t('Turns {n} today', { n: birthday.age }) : next ? (next.all_day ? next.title : `${next.start.slice(11)} ${next.title}`) : due.length ? tn(due.length, '{n} task', '{n} tasks') : t('Free')
    return h('a', { class: 'window' + (lit ? ' lit' : ''), href: `#/calendar/${now.slice(0, 10)}/${p.id}`, css: { '--c': colorOf(p) } }, h('span', { class: 'pane' }, face(p, 'large')), h('b', {}, p.name), h('small', {}, line))
  })
  return h('div', { class: 'wall' },
    svg('svg', { class: 'roof', viewBox: '0 0 400 96', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, svg('path', { class: 'chimney', d: 'M302 20h30v50h-30Z' }), svg('path', { class: 'gable', d: 'M0 96V88L200 14 400 88v8Z' }), svg('path', { class: 'beam', d: 'M-20 90 200 9 420 90', 'vector-effect': 'non-scaling-stroke' })),
    h('div', { class: 'windows' }, windows))
}

function day(items, today) {
  const list = items.filter((i) => i.start.slice(0, 10) <= today && i.end.slice(0, 10) >= today)
  const more = h('a', { class: 'link', href: '#/calendar' }, t('Calendar'))
  if (list.length) return section(t('Today'), more, h('div', { class: 'list' }, list.map((i) => itemRow(i, today))))
  const next = items.find((i) => i.start.slice(0, 10) > today && i.kind !== 'birthday')
  return section(t('Today'), more, h('p', { class: 'calm' }, next ? t('Nothing planned. Next is {title}, {day}.', { title: next.title, day: D.near(next.start).replace(/^T/, 't') }) : t('Nothing planned.')))
}

function todo() {
  const list = rows('tasks').filter((x) => !x.done && (!x.people.length || x.people.includes(me().id))).sort(dueOrder)
  const show = list.slice(0, 5)
  return section(t('Your tasks'), h('a', { class: 'link', href: '#/tasks' }, list.length > 5 ? t('All {n}', { n: list.length }) : t('Tasks')),
    show.length ? h('div', { class: 'list' }, show.map(taskRow)) : h('p', { class: 'calm' }, t('All done.')))
}

const room = (href, name, title, detail) => h('a', { class: 'room', href }, icon(name), h('span', {}, h('small', {}, detail), h('b', {}, title)))

function supper(today) {
  const list = rows('meals').filter((m) => m.date === today)
  const meal = slots().map(([k]) => list.find((m) => m.slot === k)).filter(Boolean).pop()
  if (!meal) return room('#/meals', 'meals', t('Plan a meal'), t('Nothing for today'))
  const el = room('#/meals', 'meals', meal.title, slots().find(([k]) => k === meal.slot)[1])
  const recipe = byId('recipes', meal.recipe)
  if (recipe) el.addEventListener('click', (e) => { e.preventDefault(); showRecipe(recipe, meal.serves) })
  return el
}
function basket() {
  const saved = new Set(rows('shopping_lists').filter((l) => l.saved).map((l) => l.id))
  const n = rows('shopping_items').filter((i) => !i.done && !saved.has(i.list)).length
  return room('#/shopping', 'cart', n ? tn(n, '{n} thing to buy', '{n} things to buy') : t('Nothing to buy'), t('Shopping'))
}
function eatFirst(today) {
  const p = rows('pantry').filter((x) => x.use_by).sort((a, b) => a.use_by.localeCompare(b.use_by))[0]
  if (!p || D.days(today, p.use_by) > 7) return null
  return room('#/pantry', 'pantry', p.name, D.days(today, p.use_by) < 0 ? t('Past its date') : t('Use by {day}', { day: D.near(p.use_by).replace(/^T/, 't') }))
}
const spent = (money) => money && room('#/budget', 'wallet', euroShort(money.months[11].out), t('Spent in {month}', { month: D.fmt(D.today(), { month: 'long' }) }))

function ahead(items, today) {
  const list = items.filter((i) => i.start.slice(0, 10) > today).slice(0, 8)
  if (!list.length) return null
  const days = [...new Set(list.map((i) => i.start.slice(0, 10)))]
  return section(t('Coming up'), null, days.map((d) => [h('h3', { class: 'day-name' }, D.near(d), h('small', {}, D.fmt(d, { day: 'numeric', month: 'long' }))), h('div', { class: 'list' }, list.filter((i) => i.start.slice(0, 10) === d).map((i) => itemRow(i, d)))]))
}
