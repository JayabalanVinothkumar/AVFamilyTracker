import { h, fill, icon, D, rows, need, save, remove, persons, person } from './base.js'
import { t, tn } from './texts.js'
import { form, toast, faces, segments, peopleFilter, empty, section } from './ui.js'

const weight = { high: 0, normal: 1, low: 2 }
export const dueOrder = (a, b) => (a.due || '9').localeCompare(b.due || '9') || weight[a.priority || 'normal'] - weight[b.priority || 'normal'] || (a.due_time || '99').localeCompare(b.due_time || '99') || a.created_at - b.created_at

export function taskRow(x) {
  const late = !x.done && x.due && (x.due < D.today() || x.due === D.today() && x.due_time && x.due_time < D.now().slice(11))
  return h('div', { class: 'row task' + (x.done ? ' done' : '') },
    h('button', { type: 'button', class: 'tick ' + (x.priority || ''), role: 'checkbox', 'aria-checked': String(!!x.done), 'aria-label': t('Done: {title}', x), onclick: () => tick(x) }, icon('check')),
    h('button', { type: 'button', class: 'grow', onclick: () => editTask(x) }, h('b', {}, x.title),
      (x.due || x.priority === 'high' || x.repeat && x.repeat !== 'none') && h('small', { class: late ? 'late' : '' }, [x.due && (late && x.due < D.today() ? t('Overdue since {day}', { day: D.short(x.due) }) : D.near(x.due)) + (x.due_time ? ' ' + x.due_time : ''), x.priority === 'high' && t('Important')].filter(Boolean).join(', '), x.repeat && x.repeat !== 'none' && icon('repeat'))),
    faces(persons(x.people)))
}

function tick(x) {
  save('tasks', x.id, { done: !x.done })
  if (!x.done) toast(t('Done: {title}', x), { label: t('Undo'), run: () => save('tasks', x.id, { done: false }) })
}

export function editTask(x) {
  const isNew = !x.id
  form(isNew ? t('New task') : t('Edit task'), [
    { name: 'title', label: t('What needs doing?'), need: true, focus: isNew },
    { name: 'people', type: 'people', label: t('Who') },
    { name: 'due', type: 'date', label: t('Due'), half: true }, { name: 'due_time', type: 'time', label: t('Time'), half: true },
    { name: 'priority', type: 'pick', label: t('Priority'), options: [['low', t('Low')], ['normal', t('Normal')], ['high', t('High')]] },
    { name: 'repeat', type: 'pick', label: t('Repeat'), half: true, options: [['none', t('Does not repeat')], ['daily', t('Days')], ['weekly', t('Weeks')], ['monthly', t('Months')], ['yearly', t('Years')]] },
    { name: 'every', type: 'number', label: t('Every … days, weeks or months'), half: true, min: 1, max: 99 },
    { name: 'remind', type: 'yes', label: t('Remind when due'), hint: t('Without a time, the reminder comes at 9:00.') },
    { name: 'notes', type: 'long', label: t('Notes') },
  ], isNew ? { remind: true, priority: 'normal', every: 1, ...x } : x, {
    save: async (v) => { if (v.repeat !== 'none' && !v.due) throw new Error(t('A repeating task needs a due date.')); if (!v.due) v.due_time = ''; await save('tasks', x.id, v) },
    remove: isNew ? null : async () => { await remove('tasks', x.id); toast(t('Deleted')) },
  })
}

let who = '', show = 'open'
export default async function tasks(page) {
  await need('tasks')
  const bars = h('div', { class: 'cal-bars' }), area = h('div')
  const quick = h('input', { placeholder: t('Add a task'), 'aria-label': t('Add a task'), enterkeyhint: 'done', maxlength: '500' })
  page.body.append(h('form', { class: 'quick', onsubmit: (e) => { e.preventDefault(); const title = quick.value.trim(); if (!title) return; save('tasks', null, { title, people: who ? [who] : [], remind: true, priority: 'normal', repeat: 'none' }); quick.value = '' } }, quick, h('button', { type: 'submit', class: 'round', 'aria-label': t('Add') }, icon('plus'))), bars, area)
  page.plus(t('New task'), () => editTask({ people: who ? [who] : [] }))
  const draw = () => {
    if (who && !person(who)) who = ''
    fill(bars, segments([['open', t('Open')], ['done', t('Done')]], show, (v) => { show = v; draw() }, t('State')), peopleFilter(who, (w) => { who = w; draw() }))
    const list = rows('tasks').filter((x) => !!x.done === (show === 'done') && (!who || x.people.includes(who)))
    if (show === 'done') {
      list.sort((a, b) => (b.done_at || 9e15) - (a.done_at || 9e15))
      return fill(area, list.length ? h('div', { class: 'list' }, list.slice(0, 100).map(taskRow)) : empty('tasks', t('Nothing done yet')))
    }
    list.sort(dueOrder)
    const today = D.today(), soon = D.add(today, 7)
    const groups = [[t('Today'), (x) => x.due && x.due <= today], [t('Next 7 days'), (x) => x.due > today && x.due <= soon], [t('Later'), (x) => x.due > soon], [t('Any time'), (x) => !x.due]]
    fill(area, list.length ? groups.map(([name, fits]) => { const l = list.filter(fits); return l.length ? section(name, h('span', { class: 'count' }, tn(l.length, '{n} task', '{n} tasks')), h('div', { class: 'list' }, l.map(taskRow))) : null }) : empty('tasks', t('All done'), t('Write a task above, or tap the plus to add a date and people.')))
  }
  page.live(['tasks', 'people'], draw)
}
