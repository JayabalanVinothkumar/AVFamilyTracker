import { h, fill, icon, D, rows, need, save, remove, persons, person, keep, labels, isParent, me, shows, api, load } from './base.js'
import { t, tn, capital } from './texts.js'
import { redraw, tickOff, party } from './motion.js'
import { pal } from './pal.js'
import { form, toast, fail, faces, segments, peopleFilter, empty, section, editLabels, undoable } from './ui.js'

const weight = { high: 0, normal: 1, low: 2 }
export const dueOrder = (a, b) => (a.due || '9').localeCompare(b.due || '9') || weight[a.priority || 'normal'] - weight[b.priority || 'normal'] || (a.due_time || '99').localeCompare(b.due_time || '99') || a.created_at - b.created_at
/** What today is about: due today or before, and what was finished today. */
export function todays(list = rows('tasks')) {
  const today = D.today(), open = list.filter((x) => isOpen(x) && x.due && x.due <= today)
  const done = list.filter((x) => x.done && D.str(new Date(x.done_at || Date.now())) === today)
  return { done: done.length, all: open.length + done.length }
}
/** Open and already begun: the next round of a repeating task shows only when its time comes. */
export const isOpen = (x) => !x.done && (!x.opens || x.opens <= D.today())
export const isLate = (x) => !x.done && !!x.due && (x.due < D.today() || x.due === D.today() && !!x.due_time && x.due_time < D.now().slice(11))

// "monthly" with every 3 is a quarter, and so on.
const rounds = () => [['none', t('Once')], ['daily', t('Every day')], ['weekly', t('Every week')], ['monthly', t('Every month')], ['monthly/3', t('Every 3 months')], ['monthly/4', t('Every 4 months')], ['yearly', t('Every year')], ['own', t('Other')]]
const roundOf = (x) => { const k = (x.repeat || 'none') + (x.every > 1 ? '/' + x.every : ''); return rounds().some(([v]) => v === k) ? k : 'own' }

export function taskRow(x) {
  const late = isLate(x)
  const facts = [x.review && t('Waiting for a parent'), x.due && (late && x.due < D.today() ? t('Overdue since {day}', { day: D.short(x.due) }) : D.near(x.due)) + (x.due_time ? ' ' + x.due_time : ''), x.priority === 'high' && t('Important'), x.points > 0 && shows('pocket') && tn(x.points, '{n} point', '{n} points')].filter(Boolean)
  return h('div', { class: 'row task' + (x.done ? ' done' : ''), 'data-key': x.id },
    h('button', { type: 'button', class: 'tick ' + (x.priority || ''), role: 'checkbox', 'aria-checked': String(!!x.done), 'aria-label': t('Done: {title}', x), onclick: (e) => (x.done ? tick(x) : tickOff(e.currentTarget, () => tick(x))) }, icon('check')),
    h('button', { type: 'button', class: 'grow', onclick: () => editTask(x) }, h('b', {}, x.title),
      (facts.length > 0 || x.repeat && x.repeat !== 'none') && h('small', { class: late ? 'late' : '' }, facts.join(', '), x.repeat && x.repeat !== 'none' && icon('repeat'))),
    faces(persons(x.people)))
}

export function tick(x) {
  const waits = !x.done && x.points > 0 && !isParent()
  save('tasks', x.id, { done: !x.done, ...(waits && { review: true }) })
  if (!x.done) toast(waits ? t('Well done! A parent looks at it and gives the points.') : t('Done: {title}', x), { label: t('Undo'), run: () => save('tasks', x.id, { done: false }) })
}

export async function answer(x, ok) {
  try {
    await api('POST', `tasks/${x.id}/review`, { ok })
    await Promise.all([load('tasks', true), load('points', true)])
    toast(ok ? tn(x.points, '{n} point given', '{n} points given') : t('Sent back to do again'))
  } catch (e) { fail(e) }
}

export async function editTask(x) {
  await need('labels')
  const isNew = !x.id, kinds = labels('tasks')
  const every = {}, unit = {}
  form(isNew ? t('New task') : t('Edit task'), [
    { name: 'title', label: t('What needs doing?'), need: true, focus: isNew },
    { name: 'people', type: 'people', label: t('Who') },
    { name: 'due', type: 'date', label: t('Due'), half: true }, { name: 'due_time', type: 'time', label: t('Time'), half: true },
    { name: 'priority', type: 'pick', label: t('Priority'), options: [['low', t('Low')], ['normal', t('Normal')], ['high', t('High')]] },
    { name: 'round', type: 'pick', label: t('Repeat'), menu: true, half: true, options: rounds(), hint: t('It opens again the day after its date, or with the next day, week or month.'), changed: (v) => { every.part.el.hidden = unit.part.el.hidden = v !== 'own' } },
    { name: 'category', type: 'pick', label: t('Category'), menu: true, half: true, options: [['', t('None')], ...kinds.map((l) => [l.id, l.name])] },
    Object.assign(every, { name: 'every', type: 'number', label: t('Every'), half: true, min: 1, max: 99, hidden: roundOf(x) !== 'own' }),
    Object.assign(unit, { name: 'unit', type: 'pick', menu: true, label: t('Unit'), half: true, hidden: roundOf(x) !== 'own', options: [['daily', t('days')], ['weekly', t('weeks')], ['monthly', t('months')], ['yearly', t('years')]] }),
    isParent() && shows('pocket') && { name: 'points', type: 'number', label: t('Points to earn'), max: 10000, hint: t('For pocket money. A parent confirms when a child has done it.') },
    { name: 'remind', type: 'yes', label: t('Remind when due'), hint: t('Without a time, the reminder comes at 9:00.') },
    { name: 'notes', type: 'long', label: t('Description') },
  ], { category: '', ...(isNew ? { remind: true, priority: 'normal', every: 1, ...x } : x), round: roundOf(x), unit: x.repeat && x.repeat !== 'none' ? x.repeat : 'daily' }, {
    label: t('Save task'), save: async ({ round, unit: u, every: n, ...v }) => {
      const [repeat, count] = round === 'own' ? [u, n || 1] : round.split('/')
      if (!v.due) v.due_time = ''
      await save('tasks', x.id, { ...v, repeat, every: +count || 1 })
    },
    remove: isNew ? null : () => undoable('tasks', x),
  })
}

// The filters stay on the device, for each person. Children start with their own tasks.
const nobody = 'nobody'
export default async function tasks(page) {
  await need('tasks', 'labels')
  const place = 'tasks-filter-' + me().id
  const f = { show: 'open', who: isParent() ? '' : me().id, priority: '', category: '', repeat: '', ...keep(place), search: '' }
  let wide = !!(f.priority || f.category || f.repeat)
  const bars = h('div', { class: 'cal-bars' }), more = h('div', { class: 'fields filters' }), area = h('div'), figures = h('div', { class: 'figures' })
  const quick = h('input', { placeholder: t('Add a task'), 'aria-label': t('Add a task'), enterkeyhint: 'done', maxlength: '500' })
  const mine = () => (f.who && f.who !== nobody ? [f.who] : [])
  const progress = h('div', {}), friend = pal('peek')
  let was = null
  page.stage.append(h('form', { class: 'quick', onsubmit: (e) => { e.preventDefault(); const title = quick.value.trim(); if (!title) return; save('tasks', null, { title, people: mine(), remind: true, priority: 'normal', repeat: 'none', category: f.category }); quick.value = '' } }, quick, h('button', { type: 'submit', class: 'round', 'aria-label': t('Add') }, icon('plus'))), h('div', { class: 'goes' }, progress, friend))
  page.body.append(bars, more, figures, area)
  fill(page.actions, h('button', { type: 'button', class: 'round', 'aria-label': t('More filters'), 'aria-expanded': String(wide), onclick: () => { wide = !wide; draw() } }, icon('filter')), isParent() && h('button', { type: 'button', class: 'round', 'aria-label': t('Categories'), onclick: () => editLabels('tasks', t('Categories')) }, icon('gear')))
  page.plus(t('New task'), () => editTask({ people: mine(), category: f.category }))
  const set = (change) => { Object.assign(f, change); keep(place, f); draw() }
  const pick = (name, label, options) => h('div', { class: 'field half' }, h('label', { for: 'x-' + name }, label), h('select', { id: 'x-' + name, onchange: (e) => set({ [name]: e.target.value }) }, [['', t('All')], ...options].map(([k, text]) => h('option', { value: k, selected: f[name] === k }, text))))
  // One dash for every task of today. The house is glad about each that fills.
  function today() {
    const { done, all } = todays(rows('tasks').filter((x) => !f.who || (f.who === nobody ? !x.people.length : x.people.includes(f.who))))
    const text = !all ? t('Nothing due today') : done === all ? t('Everything for today is done') : t('{a} of {b} done today', { a: done, b: all })
    const more = was && was.who === f.who && done > was.done
    if (progress.firstChild?.textContent !== text) fill(progress, h('b', { role: 'status' }, text), all > 0 && h('div', { class: 'dashes', 'aria-hidden': 'true' }, Array.from({ length: Math.min(all, 24) }, (_, i) => h('i', { class: i < Math.round(((more ? was.done : done) * Math.min(all, 24)) / all) ? 'on' : '' }))))
    if (more) {
      requestAnimationFrame(() => progress.querySelectorAll('.dashes i').forEach((d, i, l) => d.classList.toggle('on', i < Math.round((done * l.length) / all))))
      friend.classList.remove('hop'); void friend.offsetWidth; friend.classList.add('hop')
      if (done === all) party(friend)
    }
    was = { who: f.who, done }
  }
  const draw = () => { today(); redraw(area, paint) }
  function paint() {
    if (f.who && f.who !== nobody && !person(f.who)) f.who = ''
    if (f.category && !labels('tasks').some((l) => l.id === f.category)) f.category = ''
    fill(bars, segments([['open', capital(t('open'))], ['done', t('Done')]], f.show, (show) => set({ show }), t('State')), peopleFilter(f.who, (who) => set({ who }), [[nobody, t('Nobody')]]))
    more.hidden = !wide
    page.actions.firstChild.setAttribute('aria-expanded', String(wide))
    fill(more, pick('priority', t('Priority'), [['high', t('High')], ['normal', t('Normal')], ['low', t('Low')]]), pick('category', t('Category'), labels('tasks').map((l) => [l.id, l.name])), pick('repeat', t('Repeat'), rounds()))
    const fits = rows('tasks').filter((x) => (!f.who || (f.who === nobody ? !x.people.length : x.people.includes(f.who))) && (!f.priority || (x.priority || 'normal') === f.priority) && (!f.category || x.category === f.category) && (!f.repeat || roundOf(x) === f.repeat))
    const open = fits.filter(isOpen), done = fits.filter((x) => x.done)
    fill(figures, open.length + done.length > 0 && [[open.length, t('open')], [done.length, t('done')], [Math.round((done.length * 100) / (open.length + done.length)) + ' %', t('done of {n}', { n: open.length + done.length })]].map(([n, text]) => h('span', {}, h('b', {}, String(n)), ' ', text)))
    if (f.show === 'done') {
      done.sort((a, b) => (b.done_at || 9e15) - (a.done_at || 9e15))
      return fill(area, done.length ? h('div', { class: 'list' }, done.slice(0, 100).map(taskRow)) : empty('tasks', t('Nothing done yet')))
    }
    open.sort(dueOrder)
    const today = D.today(), soon = D.add(today, 7)
    const groups = [[t('Today'), (x) => x.due && x.due <= today], [t('Next 7 days'), (x) => x.due > today && x.due <= soon], [t('Later'), (x) => x.due > soon], [t('Any time'), (x) => !x.due]]
    fill(area, open.length ? groups.map(([name, fit]) => { const l = open.filter(fit); return l.length ? section(name, h('span', { class: 'count' }, tn(l.length, '{n} task', '{n} tasks')), h('div', { class: 'list' }, l.map(taskRow))) : null }) : h('div', { class: 'all-done' }, pal('cheer'), h('b', {}, t('All done')), h('p', { class: 'calm' }, t('Write a task above, or tap the plus to add a date and people.'))))
  }
  page.live(['tasks', 'people', 'labels'], draw)
}
