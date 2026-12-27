// Week plan, notes, posts, contacts, notifications and the family itself.
import { h, fill, icon, D, api, rows, byId, need, load, save, remove, colorOf, person, persons, isParent, weekdays, me, colors, announce, state } from './base.js'
import { t, tn } from './texts.js'
import { slideIn } from './motion.js'
import { form, sheet, ask, choose, toast, fail, empty, face, faces, peopleFilter, section, segments, undoable } from './ui.js'
// ---- Week plan ----

const planKinds = () => [['school', t('School')], ['work', t('Work')], ['studies', t('Studies')], ['activity', t('Activity')], ['other', t('Other')]]
const nextDay = (x) => x.ends <= x.starts
/** Does an entry take place in the week that begins on this Monday? */
export function inWeek(x, monday) {
  if (!x.week) return true
  const weeks = Math.round(D.days(x.week, monday) / 7)
  return x.every === 0 ? weeks === 0 : weeks >= 0 && weeks % (x.every || 1) === 0
}
/** Everything in the week plan on one date, in order of time. Dates that were called off are left out. */
export const planOn = (d, all) => rows('week_plan').filter((x) => (all || !x.skip.includes(d)) && x.days.includes(D.weekday(d) + 1) && inWeek(x, D.monday(d))).sort((a, b) => a.starts.localeCompare(b.starts))
const span = (x) => [D.minutes(x.starts), D.minutes(x.ends) + (nextDay(x) ? 1440 : 0)]
const clash = (a, b) => a.id !== b.id && a.people.some((p) => b.people.includes(p)) && span(a)[0] < span(b)[1] && span(b)[0] < span(a)[1]
export const planTime = (x) => `${x.starts}–${x.ends}`

export function planRow(x, d, onclick, others = []) {
  const over = others.filter((o) => clash(x, o)), off = x.skip.includes(d)
  return h(onclick ? 'button' : 'div', { type: onclick ? 'button' : null, class: 'row item' + (off ? ' past off' : ''), css: { '--bar': colorOf(person(x.people[0])) }, onclick }, h('span', { class: 'time' }, planTime(x)),
    h('span', { class: 'grow' }, h('b', {}, x.title), h('small', {}, [off && t('Called off'), x.place, nextDay(x) && t('ends the next day')].filter(Boolean).join(', ')), over.length > 0 && !off && h('small', { class: 'late' }, t('At the same time as {names}', { names: over.map((o) => o.title).join(', ') }))), faces(persons(x.people)))
}

let who = '', kind = '', at = ''
export async function week(page) {
  await need('week_plan')
  at ||= D.today()
  const bars = h('div', { class: 'cal-bars' }), area = h('div', { class: 'plan' })
  page.stage.append(bars)
  page.body.append(area)
  let items = [], loaded = ''
  const go = (d) => { const way = Math.sign(d.localeCompare(at)); at = d; draw(); slideIn(area, way) }
  const now = h('button', { type: 'button', class: 'today', onclick: () => go(D.today()) }, t('This week'))
  fill(page.actions, now, h('button', { type: 'button', class: 'round', 'aria-label': t('Earlier'), onclick: () => go(D.add(at, -7)) }, icon('left')), h('button', { type: 'button', class: 'round', 'aria-label': t('Later'), onclick: () => go(D.add(at, 7)) }, icon('right')))

  function edit(x, d) {
    const monday = D.monday(at), every = {}
    const how = !x.id ? 'weekly' : x.every === 0 ? 'once' : x.every > 1 ? 'some' : 'weekly'
    form(x.id ? t('Edit entry') : t('New entry'), [
      { name: 'title', label: t('What?'), need: true, focus: !x.id, placeholder: t('For example Maths or Early shift') }, { name: 'people', type: 'people', need: true, label: t('Who') },
      { name: 'type', type: 'pick', label: t('Kind'), most: 5, options: planKinds() }, { name: 'days', type: 'days', label: t('Days') },
      { name: 'starts', type: 'time', label: t('From'), half: true, need: true }, { name: 'ends', type: 'time', label: t('Until'), half: true, need: true, hint: t('An earlier time means the next day.') },
      { name: 'how', type: 'pick', label: t('Repeat'), options: [['weekly', t('Every week')], ['once', t('Only this week')], ['some', t('Every … weeks')]], changed: (v) => { every.part.el.hidden = v !== 'some' } },
      Object.assign(every, { name: 'every', type: 'number', label: t('Every how many weeks'), min: 2, max: 52, hidden: how !== 'some', hint: t('Counted from the week you are looking at.') }),
      { name: 'place', label: t('Place') }, { name: 'notes', type: 'long', label: t('Notes') },
      { name: 'replace', type: 'yes', label: t('Replace what is at the same time'), hint: t('Otherwise both stay.') }],
    { type: 'school', people: who ? [who] : [], days: [D.weekday(d || at) + 1], ...x, how, every: x.every > 1 ? x.every : 2 }, {
      save: async ({ how: h2, every: n, replace, ...v }) => {
        if (!v.people.length) throw new Error(t('Choose who it is for.'))
        if (!v.days.length) throw new Error(t('Choose at least one day.'))
        const count = h2 === 'once' ? 0 : h2 === 'some' ? Math.max(2, n || 2) : 1
        const made = await save('week_plan', x.id, { ...v, every: count, week: x.id && x.every === count ? x.week : monday })
        if (replace) for (const o of rows('week_plan').filter((o) => clash(made, o) && o.days.some((k) => made.days.includes(k)))) {
          // Only the days they share go, the others stay.
          const rest = o.days.filter((k) => !made.days.includes(k))
          if (rest.length) await save('week_plan', o.id, { days: rest }); else await remove('week_plan', o.id)
        }
      },
      remove: x.id ? () => undoable('week_plan', x) : null })
  }
  async function open(x, d) {
    const off = x.skip.includes(d)
    const what = await choose(x.title, [off ? { value: 'back', label: t('Put {day} back', { day: D.short(d) }), icon: 'repeat' } : { value: 'off', label: t('Call off {day}', { day: D.short(d) }), detail: t('Only this one date'), icon: 'close' }, { value: 'edit', label: t('Edit'), detail: x.notes, icon: 'note' }])
    if (what === 'edit') edit(x, d)
    else if (what) save('week_plan', x.id, { skip: off ? x.skip.filter((k) => k !== d) : [...x.skip, d] }).catch(fail)
  }
  page.plus(t('New entry'), () => edit({}))

  async function draw() {
    const from = D.week(at), to = D.add(from, 6)
    if (who && !person(who)) who = ''
    now.hidden = from === D.week(D.today())
    page.title.textContent = from === D.week(D.today()) ? t('This week') : `${D.short(from)} – ${D.short(to)}`
    fill(bars, segments([['', t('All')], ...planKinds().filter(([k]) => rows('week_plan').some((x) => x.type === k))], kind, (v) => { kind = v; draw() }, t('Kind')), peopleFilter(who, (w) => { who = w; draw() }))
    if (!rows('people').some((p) => p.id !== me().id) && !rows('week_plan').length) return fill(area, empty('week', t('No week plan yet'), t('Add school lessons and working hours that are the same every week.'), isParent() && h('a', { class: 'big quiet', href: '#/family' }, t('Add the family first'))))
    fill(area, [0, 1, 2, 3, 4, 5, 6].map((n) => {
      const d = D.add(from, n), all = planOn(d, true), l = all.filter((x) => (!who || x.people.includes(who)) && (!kind || x.type === kind))
      const events = items.filter((i) => i.kind !== 'birthday' && i.start.slice(0, 10) <= d && i.end.slice(0, 10) >= d && (!who || !i.people.length || i.people.includes(who)))
      return h('section', { class: 'plan-day' + (d === D.today() ? ' is-today' : '') }, h('h3', {}, D.fmt(d, { weekday: 'long' }), h('small', {}, D.fmt(d, { day: 'numeric', month: 'short' }))),
        h('div', { class: 'list' }, l.map((x) => planRow(x, d, () => open(x, d), all.filter((o) => !o.skip.includes(d)))),
          events.map((i) => h('a', { class: 'row item event', href: '#/calendar/' + d, css: { '--bar': i.color || colorOf(person(i.people[0])) } }, h('span', { class: 'time' }, i.all_day ? t('All day') : i.start.slice(0, 10) === d ? i.start.slice(11) : ''), h('span', { class: 'grow' }, h('b', {}, i.title), h('small', {}, t('Calendar'))), faces(persons(i.people)))),
          !l.length && !events.length && h('p', { class: 'row calm' }, t('Free'))))
    }))
    if (loaded !== from) {
      loaded = from
      try { items = await api('GET', `calendar?from=${from}&to=${to}`); if (!page.gone && loaded === from) draw() } catch (e) { fail(e) }
    }
  }
  page.live(['week_plan', 'people'], draw)
  page.live(['calendar'], () => { loaded = ''; draw() })
}

// ---- Notes ----

const noteColors = () => [['white', t('White')], ['yellow', t('Yellow')], ['rose', t('Pink')], ['blue', t('Blue')], ['green', t('Green')]]
export function editNote(n) {
  return form(n.id ? t('Edit note') : t('New note'), [{ name: 'title', label: t('Title'), most: 100 }, { name: 'body', type: 'long', rows: 6, most: 500, label: t('Text'), focus: !n.id }, { name: 'color', type: 'pick', most: 5, label: t('Colour'), options: noteColors() },
    { name: 'keep', type: 'pick', label: t('Keep it'), menu: true, options: [['always', t('Until someone deletes it')], ['tonight', t('Until tonight')], ['day', t('For 24 hours')], ['week', t('For a week')]] }, { name: 'pinned', type: 'yes', label: t('Keep at the top') }], n, {
    label: t('Save note'), save: (v) => { if (!v.title && !v.body) throw new Error(t('Write something first.')); return save('notes', n.id, v) }, remove: n.id ? () => undoable('notes', n) : null })
}
export const sortedNotes = () => rows('notes').filter((n) => !n.until || n.until > Date.now()).sort((a, b) => b.pinned - a.pinned || b.updated_at - a.updated_at)
export const noteCard = (n) => h('button', { type: 'button', class: 'note ' + (n.color || ''), onclick: () => editNote(n) }, n.pinned && icon('needle'), n.title && h('b', {}, n.title), n.body && h('p', {}, n.body),
  h('small', {}, [person(n.created_by)?.name, D.ago(n.created_at), n.until > 0 && (n.keep === 'tonight' ? t('until tonight') : t('until {day}', { day: D.near(D.str(new Date(n.until))) }))].filter(Boolean).join(', ')))

export async function notes(page) {
  await need('notes')
  const area = h('div', { class: 'notes-grid' })
  page.body.append(area)
  page.plus(t('New note'), () => editNote({}))
  page.live(['notes'], () => { const list = sortedNotes(); fill(area, list.length ? list.map(noteCard) : empty('note', t('No notes yet'), t('A place for the Wi-Fi password for guests or gift ideas.'))) })
}

// ---- Posts ----

export function editPost(p = {}) {
  return form(p.id ? t('Edit the post') : t('New post'), [{ name: 'body', type: 'long', rows: 7, most: 5000, label: t('What would you like to tell the family?'), focus: !p.id }, { name: 'picture', type: 'picture' }, { name: 'link', label: t('Link'), input: 'url' }], p, {
    label: p.id ? t('Save') : t('Post'), save: (v) => save('posts', p.id, v) })
}
export function postCard(p) {
  const author = person(p.created_by), seen = p.seen.includes(me().id), others = persons(p.seen)
  const mine = p.created_by === me().id
  return h('article', { class: 'post' }, h('header', {}, face(author), h('div', { class: 'grow' }, h('b', {}, author?.name || t('Someone')), h('small', {}, D.ago(p.created_at) + (p.edited ? ', ' + t('edited') : ''))),
    (mine || isParent()) && h('button', { type: 'button', class: 'round', 'aria-label': t('More'), onclick: async () => {
      const what = await choose(t('This post'), [mine && { value: 'edit', label: t('Edit'), icon: 'note' }, { value: 'delete', label: t('Delete'), icon: 'trash' }].filter(Boolean))
      if (what === 'edit') editPost(p)
      if (what === 'delete') undoable('posts', p).catch(fail)
    } }, icon('dots'))),
  p.body && h('p', { class: 'post-text' }, p.body), p.picture && h('img', { src: '/api/pictures/' + p.picture, alt: '', loading: 'lazy' }), p.link && h('a', { class: 'fact', href: p.link, target: '_blank', rel: 'noopener noreferrer' }, icon('link'), h('span', {}, p.link.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60))),
  h('footer', {}, others.length > 0 && h('span', { class: 'seen' }, icon('eye'), others.map((x) => x.name).join(', ')), !seen && h('button', { type: 'button', class: 'big quiet', onclick: () => api('POST', `posts/${p.id}/seen`).then(() => load('posts', true)).then(() => announce('posts')).catch(fail) }, icon('check'), t('Seen'))))
}
export async function posts(page) {
  await need('posts')
  const area = h('div', { class: 'posts' })
  page.body.append(area)
  page.plus(t('New post'), () => editPost())
  page.live(['posts', 'people'], () => { const list = rows('posts').slice().sort((a, b) => b.created_at - a.created_at); fill(area, list.length ? list.map(postCard) : empty('post', t('No posts yet'), t('For news that needs more than a note: a photo, an invitation, holiday plans.'))) })
}

// ---- Notifications inside the app ----

export async function news(page) {
  const area = h('div')
  page.body.append(area)
  let list = []
  const read = async (id) => { try { await api('POST', 'news', { id }); state.news = Math.max(0, id ? state.news - 1 : 0); announce('badge') } catch (e) { fail(e) } }
  fill(page.actions, h('button', { type: 'button', class: 'today', onclick: () => read('').then(get) }, t('All read')))
  const get = async () => { try { list = await api('GET', 'news') } catch (e) { return fail(e) } if (!page.gone) draw() }
  const draw = () => fill(area, list.length ? h('div', { class: 'list' }, list.map((n) => h('button', { type: 'button', class: 'row news' + (n.read ? '' : ' unread'), onclick: async () => { if (!n.read) await read(n.id); location.hash = n.open.replace(/^[^#]*/, '') } }, h('span', { class: 'grow' }, h('b', {}, n.title), n.body && h('small', {}, n.body), h('small', {}, D.ago(n.at)))))) : empty('bell', t('Nothing new'), t('Reminders, new tasks and birthdays are kept here for 60 days.')))
  await get()
  page.live(['news'], get)
}

export async function contacts(page) {
  await need('contacts')
  const area = h('div')
  page.body.append(area)
  const edit = (c) => form(c.id ? t('Edit contact') : t('New contact'), [{ name: 'name', label: t('Name'), need: true, focus: !c.id }, { name: 'about', label: t('Who is it?'), placeholder: t('Doctor, neighbour, school') }, { name: 'phone', label: t('Phone'), input: 'tel' }, { name: 'email', label: t('E-mail'), input: 'email' }, { name: 'address', type: 'long', rows: 2, label: t('Address') }, { name: 'emergency', type: 'yes', label: t('Emergency contact') }, { name: 'people', type: 'people', label: t('For whom') }, { name: 'notes', type: 'long', label: t('Notes') }], c, { label: t('Save contact'), save: (v) => save('contacts', c.id, v), remove: c.id ? () => undoable('contacts', c) : null })
  if (isParent()) page.plus(t('New contact'), () => edit({}))
  page.live(['contacts', 'people'], () => {
    const list = rows('contacts')
    const group = (name, l) => l.length ? section(name, null, h('div', { class: 'list' }, l.map((c) => contactRow(c, isParent() && edit)))) : null
    fill(area, h('p', { class: 'emergency' }, icon('phone'), h('span', {}, t('Emergency: '), h('a', { href: 'tel:112' }, t('112 for fire and ambulance')), ', ', h('a', { href: 'tel:110' }, t('110 for police')))),
      list.length ? [group(t('Emergency contacts'), list.filter((c) => c.emergency)), group(t('Contacts'), list.filter((c) => !c.emergency))] : empty('phone', t('No contacts yet'), t('Keep the doctor, the school and the neighbours here.')))
  })
}
function contactRow(c, edit) {
  return h('div', { class: 'row' }, h(edit ? 'button' : 'div', { type: edit ? 'button' : null, class: 'grow', onclick: edit ? () => edit(c) : null }, h('b', {}, c.name), h('small', {}, [c.about, c.phone, c.address].filter(Boolean).join(', '))), faces(persons(c.people)), c.phone && h('a', { class: 'round call', href: 'tel:' + c.phone.replace(/[^\d+]/g, ''), 'aria-label': t('Call {name}', c) }, icon('phone')))
}

const roles = () => [['parent', t('Parent')], ['child', t('Child')], ['student', t('Student')], ['other', t('Other')]]
const roleName = (p) => (roles().find(([k]) => k === p.role) || roles()[3])[1]

export async function family(page) {
  await need('contacts')
  const area = h('div', { class: 'persons' }), asking = h('div')
  page.body.append(asking, area)
  if (isParent()) page.live(['requests'], async () => {
    let list
    try { list = await api('GET', 'requests') } catch (e) { return fail(e) }
    if (!page.gone) fill(asking, list.length > 0 && section(t('Would like to join'), null, h('div', { class: 'list' }, list.map((r) => h('div', { class: 'row' }, h('span', { class: 'grow' }, h('b', {}, r.name), h('small', {}, r.email + ', ' + D.ago(r.at))),
      h('button', { type: 'button', class: 'round', 'aria-label': t('Refuse {name}', r), onclick: async () => { if (await ask(t('Refuse {name}?', r), t('They can’t ask again with this e-mail address.'), t('Refuse'))) api('POST', 'requests/' + r.id, { ok: false }).then(() => announce('requests')).catch(fail) } }, icon('close')),
      h('button', { type: 'button', class: 'round yes', 'aria-label': t('Accept {name}', r), onclick: () => accept(r) }, icon('check')))))))
  })
  const accept = (r) => {
    const free = rows('people').filter((p) => !p.email)
    const role = {}
    form(t('Accept {name}', r), [free.length > 0 && { name: 'person', type: 'pick', menu: true, label: t('Who is this?'), options: [['', t('Someone new')], ...free.map((p) => [p.id, p.name])], changed: (v) => { role.part.el.hidden = !!v } },
      Object.assign(role, { name: 'role', type: 'pick', label: t('Role'), options: roles(), hint: t('Only accept people you know. Everyone in the family sees calendar, tasks and contacts.') })], { role: 'child' }, { label: t('Accept'), save: async (v) => { await api('POST', 'requests/' + r.id, { ok: true, ...v }); await load('people', true); announce('people'); announce('requests') } })
  }
  if (isParent()) page.plus(t('Add a person'), () => editPerson({}))
  page.live(['people', 'contacts', 'hello'], () => fill(area, rows('people').map((p) => h('button', { type: 'button', class: 'person', css: { '--c': colorOf(p) }, onclick: () => show(p) }, face(p, 'large'), h('span', {}, h('b', {}, p.name), h('small', {}, [roleName(p), p.birthday && ageText(p.birthday)].filter(Boolean).join(', ')), h('small', {}, p.email ? t('Signs in with {email}', p) : t('No sign-in yet')))))))
  if (byId('people', page.params[0])) show(byId('people', page.params[0]))
}
const ageText = (born) => { const n = D.age(born); return n > 0 ? tn(n, '{n} year old', '{n} years old') : t('Not yet one year old') }

function show(p) {
  sheet(p.name, (body, close) => {
    const fact = (label, text) => text && h('div', { class: 'health' }, h('h3', {}, label), h('p', {}, text))
    const lines = (label, text) => text && h('div', { class: 'health' }, h('h3', {}, label), h('ul', {}, text.split('\n').filter(Boolean).map((x) => h('li', {}, x))))
    const mine = rows('contacts').filter((c) => c.people.includes(p.id) || c.emergency && !c.people.length)
    body.append(...[fact(t('Birthday'), p.birthday && D.fmt(p.birthday, { day: 'numeric', month: 'long', year: 'numeric' }) + ', ' + ageText(p.birthday)), fact(t('Blood group'), p.blood), lines(t('Allergies'), p.allergies), lines(t('Medicine'), p.medicine), lines(t('Vaccinations'), p.vaccinations), fact(t('Health notes'), p.health), fact(t('Notes'), p.notes),
      mine.length > 0 && section(t('Contacts'), null, h('div', { class: 'list' }, mine.map((c) => contactRow(c)))),
      !p.birthday && !p.blood && !p.allergies && !p.medicine && !p.vaccinations && !p.health && !p.notes && !mine.length && h('p', { class: 'calm' }, t('Nothing noted yet.')),
      isParent() && h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'big', onclick: () => { close(); editPerson(p) } }, t('Edit')),
        h('button', { type: 'button', class: 'big quiet', onclick: async () => { if (p.email && !await ask(t('New password for {name}?', p), t('You get a link that works once. Setting the new password signs out all devices of this person.'), t('Make a link'), false)) return; close(); invite(p) } }, icon('share'), p.email ? t('New password') : t('Invite')),
        p.email && p.id !== me().id && h('button', { type: 'button', class: 'big quiet red', onclick: async () => { if (!await ask(t('Remove the sign-in of {name}?', p), t('The person stays with everything about them, but can’t open the app any more.'), t('Remove'))) return; close(); api('DELETE', `people/${p.id}/login`).then(() => load('people', true)).then(() => announce('people')).catch(fail) } }, t('Remove the sign-in')))].filter(Boolean))
  })
}

function invite(p) {
  const make = async (email) => { const r = await api('POST', `people/${p.id}/invite`, { email }); shareLink(p, r.link, email, r.sent) }
  if (!state.hello.mail || p.email) return make('').catch(fail)
  form(t('Invite {name}', p), [{ name: 'email', label: t('E-mail'), input: 'email', hint: t('Leave it empty to get a link that you send yourself.') }], {}, { label: t('Invite'), save: (v) => make(v.email) })
}

function shareLink(p, link, email, sent) {
  sheet(p.email ? t('Link for a new password') : t('Invite {name}', p), (body) => {
    const input = h('input', { readonly: true, value: link, 'aria-label': t('Link'), onfocus: () => input.select() })
    body.append(email && h('p', { class: 'ask' }, sent ? t('The invitation is on its way to {email}. You can share the link too.', { email }) : t('The e-mail could not be sent. Share the link yourself.')) || '', h('p', { class: 'ask' }, t('Send this link only to {name}. It works once and for seven days.', p)), h('div', { class: 'field wide' }, input),
      h('div', { class: 'buttons' }, navigator.share && h('button', { type: 'button', class: 'big', onclick: () => navigator.share({ url: link }).catch(() => {}) }, icon('share'), t('Share')), h('button', { type: 'button', class: 'big' + (navigator.share ? ' quiet' : ''), onclick: () => copy(link, input) }, t('Copy'))))
  })
}
export async function copy(text, input) {
  try { await navigator.clipboard.writeText(text); toast(t('Copied')) } catch { input?.select(); toast(t('Press and hold the link to copy it.')) }
}

export function editPerson(p) {
  const used = rows('people').map((x) => x.color)
  const sos = p.id && rows('contacts').find((c) => c.emergency && c.people.length === 1 && c.people[0] === p.id)
  return form(p.id ? t('Edit {name}', p) : t('Add a person'), [
    { name: 'name', label: t('Name'), need: true, focus: !p.id }, { name: 'picture', type: 'picture', round: true }, { name: 'color', type: 'color', label: t('Colour') },
    { name: 'role', type: 'pick', label: t('Role'), options: roles(), hint: t('Only parents change the budget, the family and the settings.') }, { name: 'birthday', type: 'date', label: t('Birthday') },
    { name: 'nicks', label: t('Nicknames'), hint: t('Separated by commas. They help to recognise {name} in events of other calendars.', { name: p.name || t('the person') }) },
    { name: 'blood', label: t('Blood group'), half: true }, { name: 'allergies', type: 'long', rows: 2, label: t('Allergies, one on each line') }, { name: 'medicine', type: 'long', rows: 2, label: t('Medicine, one on each line') }, { name: 'vaccinations', type: 'long', rows: 2, label: t('Vaccinations, one on each line') }, { name: 'health', type: 'long', label: t('Health notes') }, { name: 'notes', type: 'long', label: t('Notes') },
    { name: 'sos', label: t('Emergency contact: name'), half: true, most: 100 }, { name: 'sosphone', label: t('Phone'), input: 'tel', half: true }],
  { role: 'child', color: colors.find((c) => !used.includes(c)) || colors[0], ...p, nicks: (p.nicknames || []).join(', '), sos: sos?.name, sosphone: sos?.phone }, {
    save: async ({ nicks, sos: name, sosphone: phone, ...v }) => {
      const made = await save('people', p.id, { ...v, nicknames: nicks.split(',').map((x) => x.trim()).filter(Boolean) })
      if (name || phone) await save('contacts', sos?.id, { name: name || t('Emergency contact'), phone, emergency: true, people: [made.id] })
      else if (sos) await remove('contacts', sos.id)
      toast(t('Saved'))
    },
    remove: p.id && p.id !== me().id ? async () => { if (!await ask(t('Remove {name}?', p), t('Their sign-in and points are deleted. Events and tasks stay.'), t('Remove'))) return false; await remove('people', p.id) } : null })
}
