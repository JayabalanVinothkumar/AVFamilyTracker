import { h, fill, icon, D, api, app, rows, byId, newId, need, load, save, remove, persons, person, colorOf, announce, isParent, shows, euro } from './base.js'
import { t, tn } from './texts.js'
import { form, sheet, ask, choose, toast, fail, faces, face, segments, peopleFilter, empty, section, reminderText } from './ui.js'
import { taskRow, editTask } from './tasks.js'

let view = localStorage.getItem('calendar-view') || 'month'
let who = ''

export function colorsOf(i) {
  if (i.kind === 'outside' || i.color) return [i.color || '#7A6472']
  const list = persons(i.people).map(colorOf)
  return list.length ? list : ['var(--shared)']
}
// A bar in the colours of everyone who takes part.
const bar = (i) => {
  const c = colorsOf(i)
  return c.length === 1 ? c[0] : `linear-gradient(${c.map((x, n) => `${x} ${(n * 100) / c.length}% ${((n + 1) * 100) / c.length}%`).join(',')})`
}
export const titleOf = (i) => (i.kind === 'birthday' ? t('{name} turns {n}', { name: i.title, n: i.age }) : i.title)
const timeOf = (i, day) => {
  if (i.all_day) return i.end > i.start ? t('until {day}', { day: D.fmt(i.end, { day: 'numeric', month: 'short' }) }) : t('All day')
  const a = i.start.slice(0, 10) === day ? i.start.slice(11) : '', b = i.end.slice(0, 10) === day ? i.end.slice(11) : ''
  return a && b ? (a === b ? a : `${a}–${b}`) : a ? t('from {time}', { time: a }) : b ? t('until {time}', { time: b }) : t('All day')
}

export function itemRow(i, day) {
  const past = !i.all_day && i.end < D.now()
  return h('button', { type: 'button', class: 'row item' + (past ? ' past' : ''), css: { '--bar': bar(i) }, onclick: () => showItem(i) },
    h('span', { class: 'time' }, i.kind === 'birthday' ? icon('cake') : timeOf(i, day)),
    h('span', { class: 'grow' }, h('b', {}, titleOf(i)), i.place && h('small', {}, i.place), i.calendar && h('small', {}, i.calendar)), faces(i.kind === 'birthday' ? [] : persons(i.people)))
}

function details(i) {
  const e = i.kind === 'event' && byId('events', i.id)
  const cost = i.kind === 'event' && costOf(i.id)
  const line = (name, ...text) => h('p', { class: 'fact' }, icon(name), h('span', {}, text))
  const when = i.all_day ? (i.end > i.start ? `${D.long(i.start)} – ${D.long(i.end)}` : D.long(i.start))
    : i.start.slice(0, 10) === i.end.slice(0, 10) ? `${D.long(i.start)}, ${i.start.slice(11)}–${i.end.slice(11)}` : `${D.long(i.start)}, ${i.start.slice(11)} – ${D.long(i.end)}, ${i.end.slice(11)}`
  return [line('clock', when), i.repeats && line('repeat', t('Repeats')),
    i.place && h('a', { class: 'fact', href: 'https://maps.apple.com/?q=' + encodeURIComponent(i.place), target: '_blank', rel: 'noopener' }, icon('pin'), h('span', {}, i.place)),
    i.calendar && line('link', t('From the calendar {name}', { name: i.calendar })),
    e?.reminders.length > 0 && line('bell', e.reminders.map((m) => t(reminderText(m, e.all_day))).join(', ')),
    cost && line('wallet', t('{sum} in the budget', { sum: euro(cost.amount) })),
    persons(i.people).length > 0 && h('div', { class: 'filter wrap' }, persons(i.people).map((p) => h('span', { class: 'pill' }, face(p, 'small'), p.name))),
    i.notes && h('p', { class: 'notes' }, i.notes)]
}

// What an event costs is a booking or a regular payment that knows the event.
const costOf = (id) => id && (rows('regular_payments').find((x) => x.event === id) || rows('transactions').find((x) => x.event === id))
const withMoney = () => shows('budget') && app === 'family'
const loadCosts = () => (withMoney() ? Promise.all([load('regular_payments', true), load('transactions', true), need('budget_categories', 'accounts')]) : null)

export async function showItem(i) {
  if (i.kind === 'event') await Promise.all([need('events'), loadCosts()]).catch(() => {})
  if (i.kind === 'outside') await need('outside_extras').catch(() => {})
  sheet(titleOf(i), (body, close) => {
    body.append(...details(i).filter(Boolean))
    if (i.kind === 'event') body.append(h('div', { class: 'buttons' },
      h('button', { type: 'button', class: 'big', onclick: () => { close(); change(i) } }, t('Edit')),
      h('button', { type: 'button', class: 'big quiet red', onclick: () => { close(); drop(i) } }, icon('trash'), t('Delete'))))
    if (i.kind === 'outside' && i.extra) body.append(h('p', { class: 'hint' }, t('This event belongs to another calendar. People, reminders and a note of your own can be added.')), h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'big', onclick: () => { close(); addTo(i) } }, t('Add to it'))))
    if (i.kind === 'birthday') body.append(h('div', { class: 'buttons' }, app === 'family' && h('a', { class: 'big quiet', href: '#/family/' + i.id, onclick: close }, t('Show the person'))))
  })
}

function addTo(i) {
  const had = rows('outside_extras').find((x) => x.key === i.extra)
  form(i.title, [{ name: 'people', type: 'people', label: t('Who') }, { name: 'reminders', type: 'reminders', label: t('Remind'), allDay: () => i.all_day }, { name: 'notes', type: 'long', label: t('Note') }], had || { people: i.people }, {
    save: async (v) => { await save('outside_extras', had?.id, { ...v, key: i.extra }); announce('calendar'); toast(t('Saved')) },
    remove: had ? async () => { await remove('outside_extras', had.id); announce('calendar') } : null })
}

const which = (i, title) => choose(title, [{ value: 'one', label: t('Only {day}', { day: D.short(i.key) }), icon: 'calendar' }, { value: 'all', label: t('All dates'), icon: 'repeat' }])

async function change(i) {
  const e = byId('events', i.id)
  if (!e) return toast(t('This was deleted in the meantime.'))
  if (!i.repeats) return editEvent(e)
  const scope = await which(i, t('Change this event'))
  if (scope === 'all') editEvent(e)
  if (scope === 'one') {
    const days = D.days(e.starts, i.key)
    const move = (s) => D.add(s, days) + s.slice(10)
    editEvent({ ...e, starts: move(e.starts), ends: move(e.ends), rule: '' }, (v) => api('POST', `events/${e.id}/dates/${i.key}`, { event: v }).then(() => load('events', true)))
  }
}

async function drop(i) {
  try {
    if (i.repeats) {
      const scope = await which(i, t('Delete this event'))
      if (scope === 'one') await api('POST', `events/${i.id}/dates/${i.key}`, {})
      if (scope === 'all') await remove('events', i.id)
      if (!scope) return
    } else {
      if (!await ask(t('Delete “{title}”?', { title: i.title }), null, t('Delete'))) return
      await remove('events', i.id)
    }
    announce('calendar')
    toast(t('Deleted'))
  } catch (e) { fail(e) }
}

export async function editEvent(e, saveAs) {
  const isNew = !e.id
  await need('people')
  if (withMoney() && isParent()) await need('budget_categories', 'accounts', 'regular_payments', 'transactions').catch(() => {})
  const cost = costOf(e.id)
  const now = D.now()
  const day = e.day || now.slice(0, 10)
  const hour = Math.min(22, day === now.slice(0, 10) ? +now.slice(11, 13) + 1 : 17)
  const clock = e.clock || String(hour).padStart(2, '0') + ':00'
  const v = isNew ? { starts: `${day}T${clock}`, ends: D.shift(`${day}T${clock}`, 60), people: who ? [who] : [], reminders: [30], ...e } : e
  let allDay = !!v.all_day
  const zone = v.zone && v.zone !== D.zone ? v.zone : ''
  const f = {}
  const flip = () => { f.t1.part.el.hidden = f.t2.part.el.hidden = allDay }
  const follow = () => { // moving the start moves the end along
    const d1 = f.d1.part.input.value
    if (!d1) return
    const was = follow.start, end = allDay ? f.d2.part.input.value + 'T00:00' : `${f.d2.part.input.value}T${f.t2.part.input.value || '00:00'}`
    const start = `${d1}T${allDay ? '00:00' : f.t1.part.input.value || '00:00'}`
    const next = D.shift(end, (new Date(start + 'Z') - new Date(was + 'Z')) / 6e4)
    f.d2.part.input.value = next.slice(0, 10)
    if (!allDay) f.t2.part.input.value = next.slice(11)
    follow.start = start
    f.rule.part.redraw()
  }
  // How long it takes, as one tap. The exact end, and everything else, is
  // under "More options", which opens by itself when the event uses it.
  const minutes = allDay ? 'day' : String((new Date(v.ends + 'Z') - new Date(v.starts + 'Z')) / 6e4)
  const lengths = [['30', t('30 minutes')], ['60', t('1 hour')], ['120', t('2 hours')], ['day', t('All day')]]
  const setLength = (k) => {
    allDay = k === 'day'
    flip()
    if (isNew) f.rem.part.redraw(allDay ? [-540] : [30])
    const d1 = f.d1.part.input.value
    if (allDay) { if (f.d2.part.input.value < d1) f.d2.part.input.value = d1 }
    else { const end = D.shift(`${d1}T${f.t1.part.input.value || clock}`, +k); f.d2.part.input.value = end.slice(0, 10); f.t2.part.input.value = end.slice(11) }
    follow.start = `${d1}T${allDay ? '00:00' : f.t1.part.input.value || '00:00'}`
  }
  const fields = [
    { name: 'title', label: t('What?'), need: true, focus: isNew },
    f.d1 = { name: 'd1', type: 'date', label: t('Day'), half: true, need: true }, f.t1 = { name: 't1', type: 'time', label: t('Time'), half: true, hidden: allDay, need: true },
    f.len = { name: 'length', type: 'pick', label: t('How long'), options: lengths, changed: setLength },
    { name: 'people', type: 'people', label: t('Who') },
    f.d2 = { name: 'd2', type: 'date', label: t('Ends'), half: true, need: true, extra: true }, f.t2 = { name: 't2', type: 'time', label: t('Time'), half: true, hidden: allDay, need: true, extra: true, hint: zone ? t('Times are for {zone}.', { zone }) : null },
    f.rule = { name: 'rule', type: 'repeat', label: t('Repeat'), start: () => f.d1.part?.input.value || v.starts.slice(0, 10), hidden: !!saveAs, extra: true },
    f.rem = { name: 'reminders', type: 'reminders', label: t('Remind'), allDay: () => allDay, extra: true },
    { name: 'place', label: t('Place'), extra: true }, { name: 'notes', type: 'long', label: t('Notes'), extra: true },
    ...(withMoney() && isParent() && !saveAs ? [
      { name: 'costs', type: 'yes', label: t('Costs something'), extra: true, hint: t('Goes into the budget on the day of the event and moves with it.'), changed: (x) => { for (const k of ['amount', 'category', 'account']) f[k].part.el.hidden = !x } },
      f.amount = { name: 'amount', type: 'money', label: t('Amount'), hidden: !cost, need: true, half: true, extra: true },
      f.category = { name: 'category', type: 'pick', menu: true, label: t('Category'), half: true, hidden: !cost, extra: true, options: [['', t('No category')], ...rows('budget_categories').filter((c) => c.type === 'out').map((c) => [c.id, c.name])] },
      f.account = { name: 'account', type: 'pick', menu: true, label: t('Account'), hidden: !cost, extra: true, options: [...rows('accounts').filter((a) => !a.closed).map((a) => [a.id, a.name]), ['', t('No account')]] }] : []),
  ]
  const used = !isNew && (v.rule || v.place || v.notes || cost || (allDay ? v.ends.slice(0, 10) > v.starts.slice(0, 10) : !lengths.some(([k]) => k === minutes)) || JSON.stringify(v.reminders || []) !== '[30]')
  const dialog = form(isNew ? t('New event') : t('Edit event'), fields, { ...v, length: minutes, costs: !!cost, amount: cost?.amount, category: cost?.category || '', account: cost ? cost.account : undefined, d1: v.starts.slice(0, 10), t1: v.starts.slice(11) || clock, d2: v.ends.slice(0, 10), t2: v.ends.slice(11) || D.shift(`${day}T${clock}`, 60).slice(11) }, {
    label: t('Save event'), save: async ({ d1, t1, d2, t2, costs, amount, category, account, length, ...o }) => {
      if (!allDay && `${d2}T${t2}` <= `${d1}T${t1}`) throw new Error(t('The end is before the start.'))
      const out = { ...o, all_day: allDay, starts: allDay ? d1 : `${d1}T${t1}`, ends: allDay ? d2 : `${d2}T${t2}`, zone: allDay ? '' : v.zone || '', color: v.color || '' }
      if (saveAs) await saveAs(out)
      else {
        // Without the row's id a second try after a failed cost would add the event twice.
        const made = await save('events', e.id, e.id ? out : { ...out, id: follow.id ||= newId() })
        if (costs) await api('POST', `events/${made.id}/cost`, { amount, category, account })
        else if (cost) await api('POST', `events/${made.id}/cost`, { off: true })
      }
      announce('calendar')
      toast(t('Saved'))
    },
  })
  // The short form: a button opens the rest.
  const grid = dialog?.querySelector?.('.fields') || document.querySelector('dialog[open] .fields')
  if (grid) {
    const more = h('button', { type: 'button', class: 'link more-options', 'aria-expanded': String(!!used), onclick: () => { const open = grid.classList.toggle('short') === false; more.setAttribute('aria-expanded', String(open)); more.textContent = open ? t('Fewer options') : t('More options') } }, used ? t('Fewer options') : t('More options'))
    if (!used) grid.classList.add('short')
    f.d2.part.el.before(more)
    const sync = () => { const a = `${f.d1.part.input.value}T${f.t1.part.input.value}`, b = `${f.d2.part.input.value}T${f.t2.part.input.value}`; f.len.part.set(allDay ? 'day' : String((new Date(b + 'Z') - new Date(a + 'Z')) / 6e4)) }
    f.d2.part.input.addEventListener('change', sync); f.t2.part.input.addEventListener('change', sync)
  }
  follow.id = ''
  follow.start = `${v.starts.slice(0, 10)}T${allDay ? '00:00' : v.starts.slice(11)}`
  f.d1.part.input.addEventListener('change', follow)
  f.t1.part.input.addEventListener('change', follow)
}

export default async function calendar(page) {
  let day = /^\d{4}-\d\d-\d\d$/.test(page.params[0] || '') ? page.params[0] : D.today()
  who = page.params[1] && person(page.params[1]) ? page.params[1] : ''
  await need('tasks', 'events')
  let items = [], span = ''
  const area = h('div', { class: 'calendar' }), bars = h('div', { class: 'cal-bars' }), found = h('div')
  const input = h('input', { type: 'search', placeholder: t('Find an event'), 'aria-label': t('Find an event'), enterkeyhint: 'search', oninput: () => { clearTimeout(input.timer); input.timer = setTimeout(find, 250) } })
  const seek = h('div', { class: 'quick', hidden: true }, input, h('button', { type: 'button', class: 'round', 'aria-label': t('Close the search'), onclick: () => search(false) }, icon('close')))
  page.body.append(seek, bars, area, found)
  let all = null
  const search = (on) => { seek.hidden = !on; bars.hidden = area.hidden = on; fill(found); input.value = ''; if (on) input.focus() }
  // Searches a year back and a year ahead, in the titles, places and notes.
  const find = async () => {
    const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean)
    if (!words.length) return fill(found)
    try { all ||= await api('GET', `calendar?from=${D.add(D.today(), -365)}&to=${D.add(D.today(), 365)}`) } catch (e) { return fail(e) }
    const hits = all.filter((i) => words.every((w) => `${titleOf(i)} ${i.place || ''} ${i.notes || ''} ${persons(i.people).map((p) => p.name).join(' ')}`.toLowerCase().includes(w)))
    const next = hits.filter((i) => i.end.slice(0, 10) >= D.today()), past = hits.filter((i) => i.end.slice(0, 10) < D.today()).reverse()
    const show = (list) => h('div', { class: 'list' }, list.slice(0, 60).map((i) => h('div', { class: 'dated' }, h('small', {}, D.fmt(i.start, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })), itemRow(i, i.start.slice(0, 10)))))
    fill(found, h('p', { class: 'calm', role: 'status' }, tn(hits.length, '{n} event found', '{n} events found')), next.length > 0 && show(next), past.length > 0 && section(t('Past'), null, show(past)))
  }
  const go = (d) => { day = d; refresh() }
  const step = (n) => go(view === 'week' ? D.add(day, 7 * n) : view === 'month' ? (() => { const m = D.months(day, n); return m.slice(0, 7) === D.today().slice(0, 7) ? D.today() : m })() : D.months(day, n))
  fill(page.actions, h('button', { type: 'button', class: 'round', 'aria-label': t('Find an event'), onclick: () => search(seek.hidden) }, icon('search')), h('button', { type: 'button', class: 'today', onclick: () => go(D.today()) }, t('Today')),
    h('button', { type: 'button', class: 'round', 'aria-label': t('Earlier'), onclick: () => step(-1) }, icon('left')), h('button', { type: 'button', class: 'round', 'aria-label': t('Later'), onclick: () => step(1) }, icon('right')),
    app === 'calendar' && h('a', { class: 'round narrow', href: '#/settings', 'aria-label': t('Settings') }, icon('gear')))
  page.plus(t('New event'), () => editEvent({ day }))

  const range = () => {
    if (view === 'week') return [D.week(day), D.add(D.week(day), 6)]
    const first = day.slice(0, 7) + '-01', last = D.add(D.months(day, 1), -1)
    if (view === 'list') return [day, D.add(D.months(day, 2), -1)]
    return [D.week(first), D.add(D.week(last), 6)]
  }
  const mine = (i) => !who || i.people.includes(who) || !i.people.length && i.kind === 'event'
  const on = (d) => items.filter((i) => mine(i) && i.start.slice(0, 10) <= d && (i.end.slice(0, 10) > d || i.end.slice(0, 10) === d && (i.all_day || i.end.slice(11) !== '00:00' || i.start.slice(0, 10) === d)))
  const tasksOn = (d) => rows('tasks').filter((x) => !x.done && x.due === d && (!who || !x.people.length || x.people.includes(who)))

  function draw() {
    page.title.textContent = view === 'week' ? weekTitle(day) : innerWidth < 700 ? D.fmt(day, { month: 'short', year: 'numeric' }) : D.month(day)
    fill(bars, segments([['month', t('Month')], ['week', t('Week')], ['list', t('List')]], view, (v) => { view = v; localStorage.setItem('calendar-view', v); refresh() }, t('View')), peopleFilter(who, (w) => { who = w; draw() }))
    fill(area, view === 'month' ? month() : view === 'week' ? week() : list())
    if (view === 'week') area.querySelector('.week')?.scrollTo(Math.max(0, (area.querySelector('.is-day')?.offsetLeft || 0) - 48), Math.max(0, (Math.min(...on7().map((i) => D.minutes(i.start)), 9 * 60) / 60 - 0.5) * 52))
  }
  const on7 = () => [0, 1, 2, 3, 4, 5, 6].flatMap((n) => on(D.add(D.week(day), n))).filter((i) => !i.all_day)

  function month() {
    const [from, to] = range(), today = D.today()
    const grid = h('div', { class: 'month', role: 'grid' }, [0, 1, 2, 3, 4, 5, 6].map((n) => h('span', { class: 'weekday' }, D.fmt(D.add(from, n), { weekday: 'short' }))))
    for (let d = from; d <= to; d = D.add(d, 1)) {
      const list = on(d), due = tasksOn(d)
      const n = list.length + due.length
      grid.append(h('button', { type: 'button', class: 'cell' + (d.slice(0, 7) !== day.slice(0, 7) ? ' other' : '') + (d === today ? ' is-today' : '') + (d === day ? ' is-day' : ''), 'aria-label': `${D.long(d)}, ${n}`, 'aria-pressed': String(d === day), onclick: () => { if (d.slice(0, 7) !== day.slice(0, 7)) return go(d); day = d; draw() }, ondblclick: () => editEvent({ day: d }) },
        h('span', { class: 'num' }, String(+d.slice(8))),
        h('span', { class: 'dots', 'aria-hidden': 'true' }, list.slice(0, 3).map((i) => h('i', { css: { '--bar': bar(i) } })), list.length < 3 && due.length > 0 && h('i', { class: 'due' })),
        h('span', { class: 'chips' }, list.slice(0, 3).map((i) => h('span', { class: 'chip', css: { '--bar': bar(i) } }, !i.all_day && i.start.slice(0, 10) === d ? h('i', {}, i.start.slice(11)) : null, titleOf(i))), n > 3 ? h('span', { class: 'chip more' }, t('{n} more', { n: n - 3 })) : due.slice(0, 3 - list.length).map((x) => h('span', { class: 'chip due' }, x.title)))))
    }
    return [grid, h('div', { class: 'under' }, dayPart(day), comingUp(day))]
  }

  function dayPart(d) {
    const list = on(d), due = tasksOn(d)
    return h('section', { class: 'part' }, h('div', { class: 'part-head' }, h('h2', {}, D.near(d) === D.short(d) ? D.long(d) : D.near(d))),
      list.length || due.length ? h('div', { class: 'list' }, list.map((i) => itemRow(i, d)), due.map(taskRow)) : h('p', { class: 'calm' }, t('Nothing planned.')))
  }

  function comingUp(d) {
    const list = items.filter((i) => mine(i) && i.start.slice(0, 10) > d && i.start.slice(0, 10) >= D.today()).slice(0, 6)
    return list.length ? section(t('After that'), null, h('div', { class: 'list' }, list.map((i) => h('div', { class: 'dated' }, h('small', {}, D.fmt(i.start, { weekday: 'long', day: 'numeric', month: 'long' })), itemRow(i, i.start.slice(0, 10)))))) : null
  }

  function week() {
    const monday = D.week(day), today = D.today(), hourly = 52
    const dates = [0, 1, 2, 3, 4, 5, 6].map((n) => D.add(monday, n))
    const col = (d) => {
      const list = on(d).filter((i) => !i.all_day && !(i.start.slice(0, 10) < d && i.end.slice(0, 10) > d))
      const box = h('div', { class: 'column' + (d === today ? ' is-today' : ''), onclick: (e) => { if (e.target === box) editEvent({ day: d, clock: String(Math.min(23, Math.floor(e.offsetY / hourly))).padStart(2, '0') + ':00' }) } })
      // Events at the same time share the width.
      const placed = []
      let group = [], until = -1
      const close = () => { const lanes = Math.max(0, ...group.map((g) => g.lane)) + 1; group.forEach((g) => { g.lanes = lanes }); placed.push(...group); group = [] }
      for (const i of list) {
        const a = i.start.slice(0, 10) < d ? 0 : D.minutes(i.start), b = Math.max(a + 25, i.end.slice(0, 10) > d ? 1440 : D.minutes(i.end))
        if (a >= until && group.length) close()
        const used = new Set(group.filter((g) => g.b > a).map((g) => g.lane))
        let lane = 0
        while (used.has(lane)) lane++
        group.push({ i, a, b, lane })
        until = Math.max(group.length > 1 ? until : 0, b)
      }
      close()
      for (const p of placed) box.append(h('button', { type: 'button', class: 'block' + (p.b - p.a < 50 ? ' flat' : ''), css: { '--bar': bar(p.i), top: (p.a / 60) * hourly + 'px', height: ((p.b - p.a) / 60) * hourly - 2 + 'px', left: (p.lane * 100) / p.lanes + '%', width: 100 / p.lanes + '%' }, onclick: () => showItem(p.i) }, h('b', {}, titleOf(p.i)), h('small', {}, timeOf(p.i, d))))
      if (d === today) box.append(h('span', { class: 'now', css: { top: (D.minutes(D.now()) / 60) * hourly + 'px' } }))
      return box
    }
    return h('div', { class: 'week' },
      h('div', { class: 'week-head' }, h('span', { class: 'hours-gap' }), dates.map((d) => h('div', { class: 'week-day' + (d === today ? ' is-today' : '') + (d === day ? ' is-day' : '') }, h('span', { class: 'weekday' }, D.fmt(d, { weekday: 'short' })), h('b', {}, String(+d.slice(8))),
        on(d).filter((i) => i.all_day || i.start.slice(0, 10) < d && i.end.slice(0, 10) > d).map((i) => h('button', { type: 'button', class: 'chip', css: { '--bar': bar(i) }, onclick: () => showItem(i) }, titleOf(i))), tasksOn(d).map((x) => h('button', { type: 'button', class: 'chip due', onclick: () => editTask(x) }, x.title))))),
      h('div', { class: 'week-body', css: { height: 24 * hourly + 'px' } }, h('div', { class: 'hours' }, Array.from({ length: 23 }, (_, n) => h('span', { css: { top: (n + 1) * hourly + 'px' } }, `${n + 1}:00`))), dates.map(col)))
  }

  function list() {
    const [from, to] = range()
    const out = []
    for (let d = from; d <= to; d = D.add(d, 1)) {
      const its = on(d), due = tasksOn(d)
      if (its.length || due.length) out.push(h('h3', { class: 'day-name' + (d === D.today() ? ' is-today' : '') }, D.near(d), h('small', {}, D.near(d) === D.short(d) ? D.fmt(d, { weekday: 'long' }) : D.fmt(d, { day: 'numeric', month: 'long' }))), h('div', { class: 'list' }, its.map((i) => itemRow(i, d)), due.map(taskRow)))
    }
    return out.length ? out : empty('calendar', t('Nothing planned'), t('Tap the plus to add the first event.'))
  }

  async function refresh() {
    const [from, to] = range()
    const wanted = `${from}&to=${to}`
    if (wanted !== span) {
      span = wanted
      draw()
      try {
        const got = await api('GET', 'calendar?from=' + wanted)
        if (span !== wanted || page.gone) return
        items = got
      } catch (e) { fail(e) }
    }
    draw()
  }
  page.live(['tasks', 'people'], () => { if (span) draw() })
  page.live(['calendar'], () => { span = ''; all = null; refresh() })
}

function weekTitle(day) {
  const a = D.week(day), b = D.add(a, 6)
  return a.slice(0, 7) === b.slice(0, 7) ? `${+a.slice(8)}–${D.fmt(b, { day: 'numeric', month: 'short' })}` : `${D.fmt(a, { day: 'numeric', month: 'short' })} – ${D.fmt(b, { day: 'numeric', month: 'short' })}`
}
