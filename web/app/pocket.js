// Pocket money: points from tasks, bonus points, payouts and a savings goal.
import { h, fill, icon, D, api, rows, need, load, save, remove, me, isParent, colorOf, person, euro, state } from './base.js'
import { t, tn } from './texts.js'
import { form, ask, toast, fail, face, section, empty, undoable } from './ui.js'
import { running, grow, party } from './motion.js'
import { taskRow, answer, isOpen, dueOrder } from './tasks.js'

const worth = () => state.hello.family.point
const pointsOf = (id) => rows('points').filter((p) => p.person === id).reduce((s, p) => s + p.amount, 0)
const waitsFor = (id) => rows('tasks').filter((x) => x.review && (!id || x.done_by === id || x.people.includes(id)))
/** Days in a row, up to today or yesterday, on which someone finished a task. */
function streak(id) {
  const days = new Set(rows('tasks').filter((x) => x.done && x.done_at && !x.review && (x.done_by === id || x.people.includes(id))).map((x) => D.str(new Date(x.done_at))))
  let d = D.today(), n = 0
  if (!days.has(d)) d = D.add(d, -1)
  while (days.has(d)) { n++; d = D.add(d, -1) }
  return n
}
const kinds = () => ({ earned: t('Task'), bonus: t('Bonus'), payout: t('Paid out'), goal: t('Goal reached') })

function history(list, named) {
  if (!list.length) return h('p', { class: 'calm' }, t('No points yet.'))
  return h('div', { class: 'list' }, list.slice(0, 60).map((p) => h('div', { class: 'row' }, named && face(person(p.person), 'small'),
    h('span', { class: 'grow' }, h('b', {}, p.note || kinds()[p.type]), h('small', {}, [p.type === 'bonus' && p.amount < 0 ? t('Taken away') : kinds()[p.type], D.near(D.str(new Date(p.created_at))), p.money > 0 && euro(p.money)].filter(Boolean).join(', '))),
    h('span', { class: 'price' + (p.amount > 0 ? ' in' : '') }, (p.amount > 0 ? '+' : '−') + Math.abs(p.amount)))))
}

// Pictures for a goal. Goals saved with an emoji show the drawing that matches it.
const pictures = () => [['bike', t('Bike')], ['ball', t('Ball')], ['music', t('Music')], ['game', t('Game')], ['book', t('Book')], ['teddy', t('Cuddly toy')], ['paint', t('Painting')], ['skate', t('Skateboard')], ['guitar', t('Guitar')], ['plane', t('Trip')]]
const oldSigns = { '🚲': 'bike', '⚽': 'ball', '🎧': 'music', '🎮': 'game', '📚': 'book', '🧸': 'teddy', '🎨': 'paint', '🛹': 'skate', '🎸': 'guitar', '✈️': 'plane' }
const goalIcon = (g) => (pictures().some(([k]) => k === g.emoji) ? g.emoji : oldSigns[g.emoji]) || 'star'

function editGoal(id, g = {}) {
  const named = pictures()
  form(g.id ? t('Edit the goal') : t('A goal to save for'), [
    { name: 'name', label: t('What for?'), need: true, focus: !g.id, most: 80 }, { name: 'amount', type: 'money', label: t('How much does it cost?'), need: true },
    { name: 'emoji', type: 'pick', label: t('Picture'), most: 10, options: named.map(([k, text]) => [k, [icon(k), h('span', { class: 'sr' }, text)]]) }], { ...g, emoji: goalIcon(g) }, {
    label: t('Save goal'), save: (v) => save('goals', g.id, { ...v, person: id }), remove: g.id ? () => undoable('goals', g) : null })
}

function goalCard(id, big) {
  const g = rows('goals').find((x) => x.person === id), mine = isParent() || id === me().id
  if (!g) return mine ? h('button', { type: 'button', class: 'link', onclick: () => editGoal(id) }, t('Set a goal to save for')) : null
  const have = pointsOf(id) * worth(), done = have >= g.amount && worth() > 0
  const part = Math.min(1, Math.max(0, have / g.amount))
  const reached = async () => { if (!await ask(t('{name} gets “{goal}”?', { name: person(id).name, goal: g.name }), t('The points for it are taken off.'), t('Yes, goal reached'), false)) return; try { await api('POST', `goals/${g.id}/reached`); await Promise.all([load('goals', true), load('points', true)]); toast(t('Goal reached')); party(document.querySelector('.pots, .stage')) } catch (e) { fail(e) } }
  return h('div', { class: 'goal' + (big ? ' large' : '') + (done ? ' reached' : '') },
    h('button', { type: 'button', class: 'grow', disabled: !mine, onclick: () => editGoal(id, g) }, h('b', {}, g.name), h('small', {}, done ? t('Enough saved!') : t('{a} of {b}, {c} to go', { a: euro(have), b: euro(g.amount), c: euro(g.amount - have) }))),
    h('div', { class: 'race', css: { '--at': part * 100 + '%' } }, h('span', { class: 'goal-sign', 'aria-hidden': 'true' }, icon(goalIcon(g))), h('div', { class: 'track', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.min(100, Math.round((have * 100) / g.amount))), 'aria-label': g.name }, grow(h('span'), 'goal/' + g.id, part))),
    done && big && h('p', { class: 'cheer' }, isParent() ? null : t('You made it! Tell a parent.')),
    done && isParent() && h('button', { type: 'button', class: 'big', onclick: reached }, t('Goal reached')))
}

function change(p, type) {
  const have = pointsOf(p.id)
  const less = type === 'less'
  form(type === 'payout' ? t('Pay out to {name}', p) : less ? t('Take points away') : t('Give bonus points'), [
    { name: 'amount', type: 'number', label: t('Points'), need: true, min: 1, max: type === 'bonus' ? 100000 : have, hint: type === 'payout' ? t('{name} has {n} points. That is {sum}.', { name: p.name, n: have, sum: euro(have * worth()) }) : null },
    { name: 'note', label: t('Note'), most: 200 }], type === 'payout' ? { amount: have } : {}, {
    label: type === 'payout' ? t('Paid out') : t('Save'),
    save: async (v) => {
      if (!v.amount) throw new Error(t('Enter how many points.'))
      const r = await api('POST', 'points', { person: p.id, type: type === 'payout' ? 'payout' : 'bonus', amount: less ? -v.amount : v.amount, note: v.note })
      await load('points', true)
      toast(type === 'payout' ? t('Paid out: {sum}', { sum: euro(r.money) }) : t('Saved'))
    } })
}

export default async function pocket(page) {
  await need('points', 'goals', 'tasks')
  const area = h('div')
  const top = h('div')
  if (!isParent()) page.stage.append(top)
  page.body.append(area)
  if (isParent()) fill(page.actions, h('button', { type: 'button', class: 'round', 'aria-label': t('What is a point worth?'), onclick: () => form(t('What is a point worth?'), [{ name: 'point', type: 'money', label: t('Value of one point'), need: true, focus: true, hint: t('Example: at {a} a point, a task with 20 points gives {b}.', { a: euro(10), b: euro(200) }) }], { point: worth() }, { save: async (v) => { state.hello.family = await api('PATCH', 'family', v); draw() } }) }, icon('gear')))
  const draw = () => fill(area, isParent() ? forParents() : forChild())

  function forParents() {
    const earns = (p) => p.role !== 'parent' || rows('points').some((x) => x.person === p.id)
    const list = rows('people').filter(earns), waiting = waitsFor()
    if (!list.length) return empty('coins', t('Nobody collects points yet'), t('Add a child on the Family page, then give tasks some points.'), h('a', { class: 'big', href: '#/family' }, t('To the family')))
    return [
      waiting.length > 0 && section(t('Waiting for you'), null, h('div', { class: 'list' }, waiting.map((x) => h('div', { class: 'row' }, face(person(x.done_by) || person(x.people[0]), 'small'), h('span', { class: 'grow' }, h('b', {}, x.title), h('small', {}, tn(x.points, '{n} point', '{n} points') + ', ' + D.near(D.str(new Date(x.done_at))))),
        h('button', { type: 'button', class: 'round', 'aria-label': t('Send back: {title}', x), onclick: () => answer(x, false) }, icon('repeat')), h('button', { type: 'button', class: 'round yes', 'aria-label': t('Accept: {title}', x), onclick: () => answer(x, true) }, icon('check')))))),
      h('div', { class: 'pots' }, list.map((p) => { const n = pointsOf(p.id), s = streak(p.id), w = waitsFor(p.id).length
        return h('section', { class: 'pot', css: { '--c': colorOf(p) } }, h('header', {}, face(p, 'large'), h('div', {}, h('h2', {}, p.name), running('pot/' + p.id, n * worth(), euro, h('p', { class: 'pot-sum' })), h('small', {}, [tn(n, '{n} point', '{n} points'), s > 0 && tn(s, '{n} day in a row', '{n} days in a row'), w > 0 && t('{n} waiting', { n: w })].filter(Boolean).join(', ')))),
          goalCard(p.id),
          h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'big quiet', onclick: () => change(p, 'bonus') }, icon('plus'), t('Bonus')), h('button', { type: 'button', class: 'big quiet', disabled: n < 1, onclick: () => change(p, 'less') }, t('Take away')), h('button', { type: 'button', class: 'big', disabled: n < 1 || !worth(), onclick: () => change(p, 'payout') }, t('Pay out')))) })),
      section(t('History'), h('span', { class: 'count' }, t('1 point is {sum}', { sum: euro(worth()) })), history(rows('points'), true))]
  }

  function forChild() {
    const id = me().id, n = pointsOf(id), s = streak(id)
    const open = rows('tasks').filter((x) => isOpen(x) && (x.people.includes(id) || !x.people.length)).sort(dueOrder), waiting = waitsFor(id)
    fill(top, h('div', { class: 'savings' }, h('p', {}, t('You have')), running('pot/' + id, n * worth(), euro, h('strong')), h('p', {}, tn(n, '{n} point', '{n} points') + (s > 1 ? ', ' + tn(s, '{n} day in a row', '{n} days in a row') : ''))))
    return [goalCard(id, true),
      section(t('Your tasks'), null, open.length ? h('div', { class: 'list' }, open.map(taskRow)) : h('p', { class: 'calm' }, t('Everything is done.'))),
      waiting.length > 0 && section(t('A parent looks at'), null, h('div', { class: 'list' }, waiting.map(taskRow))),
      section(t('What happened'), null, history(rows('points').filter((p) => p.person === id)))]
  }
  page.live(['points', 'goals', 'tasks', 'people', 'hello'], draw)
}
