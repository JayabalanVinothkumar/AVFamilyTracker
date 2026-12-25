// Week plan, notes, contacts and the family itself.
import { h, fill, icon, D, api, rows, need, save, remove, colorOf, person, persons, isParent, weekdays, me, colors } from './base.js'
import { t } from './texts.js'
import { form, sheet, ask, toast, fail, empty, face, faces, peopleFilter, section } from './ui.js'

let who = ''
export async function week(page) {
  await need('week_plan')
  const bars = h('div', { class: 'cal-bars' }), area = h('div', { class: 'plan' })
  page.body.append(bars, area)
  const kinds = [['school', t('School')], ['work', t('Work')], ['other', t('Other')]]
  const edit = (x) => form(x.id ? t('Edit entry') : t('New entry'), [
    { name: 'person', type: 'people', one: true, need: true, label: t('Who') }, { name: 'type', type: 'pick', label: t('Kind'), options: kinds }, { name: 'title', label: t('What?'), need: true, placeholder: t('For example Maths or Early shift') },
    { name: 'weekday', type: 'pick', menu: true, label: t('Day'), options: weekdays().map((d, i) => [String(i + 1), d]) }, { name: 'starts', type: 'time', label: t('From'), half: true, need: true }, { name: 'ends', type: 'time', label: t('Until'), half: true, need: true }, { name: 'place', label: t('Place') }],
  { person: who ? [who] : [], type: 'school', ...x, ...(x.person && { person: [x.person] }), weekday: String(x.weekday || D.weekday(D.today()) + 1) }, {
    save: (v) => save('week_plan', x.id, { ...v, weekday: +v.weekday }), remove: x.id ? () => remove('week_plan', x.id) : null })
  page.plus(t('New entry'), () => edit({}))
  const draw = () => {
    if (who && !person(who)) who = ''
    fill(bars, peopleFilter(who, (w) => { who = w; draw() }))
    const list = rows('week_plan').filter((x) => !who || x.person === who).sort((a, b) => a.starts.localeCompare(b.starts))
    if (!list.length) return fill(area, empty('week', t('No week plan yet'), t('Add school lessons and working hours that are the same every week.')))
    fill(area, weekdays().map((name, i) => {
      const l = list.filter((x) => x.weekday === i + 1)
      if (!l.length && i > 4) return null
      return h('section', { class: 'plan-day' + (i === D.weekday(D.today()) ? ' is-today' : '') }, h('h3', {}, name), h('div', { class: 'list' }, l.map((x) => h('button', { type: 'button', class: 'row item', css: { '--bar': colorOf(person(x.person)) }, onclick: () => edit(x) }, h('span', { class: 'time' }, `${x.starts}–${x.ends}`), h('span', { class: 'grow' }, h('b', {}, x.title), h('small', {}, [!who && person(x.person)?.name, x.place].filter(Boolean).join(', '))))), !l.length && h('p', { class: 'calm' }, t('Free'))))
    }))
  }
  page.live(['week_plan', 'people'], draw)
}

export async function notes(page) {
  await need('notes')
  const area = h('div', { class: 'notes-grid' })
  page.body.append(area)
  const edit = (n) => form(n.id ? t('Edit note') : t('New note'), [{ name: 'title', label: t('Title') }, { name: 'body', type: 'long', rows: 10, label: t('Text') }, { name: 'pinned', type: 'yes', label: t('Keep at the top') }], n, {
    save: (v) => { if (!v.title && !v.body) throw new Error(t('Write something first.')); return save('notes', n.id, v) }, remove: n.id ? () => remove('notes', n.id) : null })
  page.plus(t('New note'), () => edit({}))
  page.live(['notes'], () => {
    const list = rows('notes').slice().sort((a, b) => b.pinned - a.pinned || b.updated_at - a.updated_at)
    fill(area, list.length ? list.map((n) => h('button', { type: 'button', class: 'note', onclick: () => edit(n) }, n.pinned && icon('pin'), n.title && h('b', {}, n.title), n.body && h('p', {}, n.body.length > 320 ? n.body.slice(0, 320) + '…' : n.body))) : empty('note', t('No notes yet'), t('A place for the Wi-Fi password for guests or gift ideas.')))
  })
}

export async function contacts(page) {
  await need('contacts')
  const area = h('div')
  page.body.append(area)
  const edit = (c) => form(c.id ? t('Edit contact') : t('New contact'), [{ name: 'name', label: t('Name'), need: true, focus: !c.id }, { name: 'about', label: t('Who is it?'), placeholder: t('Doctor, neighbour, school') }, { name: 'phone', label: t('Phone'), input: 'tel' }, { name: 'email', label: t('E-mail'), input: 'email' }, { name: 'address', type: 'long', rows: 2, label: t('Address') }, { name: 'emergency', type: 'yes', label: t('Emergency contact') }, { name: 'people', type: 'people', label: t('For whom') }, { name: 'notes', type: 'long', label: t('Notes') }], c, { save: (v) => save('contacts', c.id, v), remove: c.id ? () => remove('contacts', c.id) : null })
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

export async function family(page) {
  await need('contacts')
  const area = h('div', { class: 'persons' })
  page.body.append(area)
  if (isParent()) page.plus(t('Add a person'), () => editPerson({}))
  page.live(['people', 'contacts', 'hello'], () => fill(area, rows('people').map((p) => h('button', { type: 'button', class: 'person', css: { '--c': colorOf(p) }, onclick: () => show(p) }, face(p, 'large'), h('span', {}, h('b', {}, p.name), h('small', {}, [p.role === 'parent' ? t('Parent') : t('Child'), p.birthday && t('born {day}', { day: D.fmt(p.birthday, { day: 'numeric', month: 'long', year: 'numeric' }) })].filter(Boolean).join(', ')), h('small', {}, p.email ? t('Signs in with {email}', p) : t('No sign-in yet')))))))
}

function show(p) {
  sheet(p.name, (body, close) => {
    const fact = (label, text) => text && h('div', { class: 'health' }, h('h3', {}, label), h('p', {}, text))
    const mine = rows('contacts').filter((c) => c.people.includes(p.id) || c.emergency && !c.people.length)
    body.append(...[fact(t('Blood group'), p.blood), fact(t('Allergies'), p.allergies), fact(t('Medicine'), p.medicine), fact(t('Health notes'), p.health),
      mine.length > 0 && section(t('Contacts'), null, h('div', { class: 'list' }, mine.map((c) => contactRow(c)))),
      !p.blood && !p.allergies && !p.medicine && !p.health && !mine.length && h('p', { class: 'calm' }, t('Nothing noted yet.')),
      isParent() && h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'big', onclick: () => { close(); editPerson(p) } }, t('Edit')),
        h('button', { type: 'button', class: 'big quiet', onclick: async () => { if (p.email && !await ask(t('New password for {name}?', p), t('You get a link that works once. Setting the new password signs out all devices of this person.'), t('Make a link'), false)) return; close(); try { shareLink(p, (await api('POST', `people/${p.id}/invite`)).link) } catch (e) { fail(e) } } }, icon('share'), p.email ? t('New password') : t('Invite')))].filter(Boolean))
  })
}

function shareLink(p, link) {
  sheet(p.email ? t('Link for a new password') : t('Invite {name}', p), (body) => {
    const input = h('input', { readonly: true, value: link, 'aria-label': t('Link'), onfocus: () => input.select() })
    body.append(h('p', { class: 'ask' }, t('Send this link only to {name}. It works once and for seven days.', p)), h('div', { class: 'field wide' }, input),
      h('div', { class: 'buttons' }, navigator.share && h('button', { type: 'button', class: 'big', onclick: () => navigator.share({ url: link }).catch(() => {}) }, icon('share'), t('Share')), h('button', { type: 'button', class: 'big' + (navigator.share ? ' quiet' : ''), onclick: () => copy(link, input) }, t('Copy'))))
  })
}
export async function copy(text, input) {
  try { await navigator.clipboard.writeText(text); toast(t('Copied')) } catch { input?.select(); toast(t('Press and hold the link to copy it.')) }
}

export function editPerson(p) {
  const used = rows('people').map((x) => x.color)
  form(p.id ? t('Edit {name}', p) : t('Add a person'), [
    { name: 'name', label: t('Name'), need: true, focus: !p.id }, { name: 'picture', type: 'picture', round: true }, { name: 'color', type: 'color', label: t('Colour') },
    { name: 'role', type: 'pick', label: t('Role'), options: [['parent', t('Parent')], ['child', t('Child')]], hint: t('Children use everything, but only read the budget, contacts and family.') }, { name: 'birthday', type: 'date', label: t('Birthday') },
    { name: 'blood', label: t('Blood group'), half: true }, { name: 'allergies', type: 'long', rows: 2, label: t('Allergies') }, { name: 'medicine', type: 'long', rows: 2, label: t('Medicine') }, { name: 'health', type: 'long', label: t('Health notes') }],
  { role: 'child', color: colors.find((c) => !used.includes(c)) || colors[0], ...p }, {
    save: async (v) => { await save('people', p.id, v); toast(t('Saved')) },
    remove: p.id && p.id !== me().id ? async () => { if (!await ask(t('Remove {name}?', p), t('Their sign-in and week plan are deleted. Events and tasks stay.'), t('Remove'))) return false; await remove('people', p.id) } : null })
}
