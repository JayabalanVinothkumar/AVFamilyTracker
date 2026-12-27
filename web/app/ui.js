// Parts used on many pages: sheets, forms, lists, messages.
import { h, fill, icon, D, euroPlain, cents, api, rows, colors, colorOf, currencySign, weekdays, labels, save, remove } from './base.js'
import { t, tn } from './texts.js'
import { slideMark, slideAway } from './motion.js'
import { pal } from './pal.js'

export function toast(text, action) {
  document.querySelector('.toast')?.remove()
  const el = h('div', { class: 'toast', role: 'status' }, h('span', {}, text), action && h('button', { type: 'button', onclick: () => { el.remove(); action.run() } }, action.label))
  document.body.append(el)
  setTimeout(() => el.remove(), action ? 6000 : 3500)
}
/** Deletes at once. For a few seconds, Undo brings it back. */
export async function undoable(name, row) {
  await remove(name, row.id)
  toast(t('Deleted'), { label: t('Undo'), run: () => save(name, null, { ...row }).catch(fail) })
}
export const fail = (err) => { if (!(err instanceof Error && 'code' in err)) console.error(err); toast(err.message || t('Something went wrong. Try again.')) }

// ---- Sheets: slide up on a phone, sit in the middle on a computer ----

export function sheet(title, build, { onclose, action } = {}) {
  const body = h('div', { class: 'sheet-body' })
  const head = h('header', { class: 'sheet-head' }, h('button', { type: 'button', class: 'round', 'aria-label': t('Close'), onclick: () => close() }, icon('close')), h('h2', {}, title), action || h('span', { class: 'round-gap' }))
  const dialog = h('dialog', { class: 'sheet', 'aria-label': title }, head, body)
  dialog.addEventListener('click', (e) => { if (e.target === dialog && !dialog.dataset.changed) close() })
  let seen = null // where the sheet was, for the way down
  const close = () => { seen = dialog.getBoundingClientRect(); dialog.close() }
  dialog.addEventListener('cancel', () => { seen = dialog.getBoundingClientRect() })
  dialog.addEventListener('close', () => { dialog.remove(); if (seen) slideAway(dialog, seen); onclose?.() })
  document.body.append(dialog)
  build(body, close, dialog)
  dialog.showModal()
  dialog.querySelector('[autofocus]')?.focus()
  return dialog
}

export function ask(question, detail, yes, danger = true) {
  return new Promise((done) => {
    let answer = false
    sheet(question, (body, close) => body.append(detail && h('p', { class: 'ask' }, detail), h('div', { class: 'buttons' },
      h('button', { type: 'button', class: 'big ' + (danger ? 'danger' : ''), onclick: () => { answer = true; close() } }, yes),
      h('button', { type: 'button', class: 'big quiet', onclick: close }, t('Cancel')))), { onclose: () => done(answer) })
  })
}

export function choose(title, options) {
  return new Promise((done) => {
    let picked = null
    sheet(title, (body, close) => body.append(h('div', { class: 'choices' }, options.map((o) => h('button', { type: 'button', class: 'choice', onclick: () => { picked = o.value; close() } }, o.icon && icon(o.icon), h('span', {}, h('b', {}, o.label), o.detail && h('small', {}, o.detail)))))), { onclose: () => done(picked) })
  })
}

// ---- People as small round pictures ----

export function face(p, size = '') {
  const el = h('span', { class: 'face ' + size, css: { '--c': colorOf(p) }, title: p?.name || '' })
  if (p?.picture) el.append(h('img', { src: '/api/pictures/' + p.picture, alt: '' }))
  else el.append((p?.name || '?').trim().slice(0, 1).toUpperCase())
  return el
}
export const faces = (list) => list.length ? h('span', { class: 'faces' }, list.map((p) => face(p, 'small')), h('span', { class: 'sr' }, list.map((p) => p.name).join(', '))) : null

// ---- Pages ----

export const empty = (iconName, title, detail, button) => h('div', { class: 'empty' }, pal('wave', iconName), h('h3', {}, title), detail && h('p', {}, detail), button)
/** A page that needs a parent's rights says so instead of showing nothing. */
export const parentsOnly = () => empty('people', t('Only for parents'), t('A parent can look at this and change it.'))
export const section = (title, extra, ...content) => h('section', { class: 'part', 'data-key': typeof title === 'string' ? title : null }, h('div', { class: 'part-head' }, h('h2', {}, title), extra), content)
export function segments(options, value, onpick, label) {
  const chosen = options.findIndex(([v]) => v === value), was = segments.tapped
  const box = h('div', { class: 'segments', role: 'group', 'aria-label': label || '' }, options.map(([v, text], i) => h('button', { type: 'button', 'aria-pressed': String(v === value), onclick: () => { segments.tapped = { label, from: chosen, to: i }; onpick(v); segments.tapped = null } }, text)))
  // Drawn again because of a tap: the mark slides over from the last choice.
  if (was && was.label === label && was.to === chosen) queueMicrotask(() => slideMark(box.children[chosen], box.children[was.from]))
  return box
}
export function peopleFilter(value, onpick, extra = []) {
  const list = rows('people')
  if (list.length < 2) return null
  return h('div', { class: 'filter' }, h('button', { type: 'button', class: 'pill', 'aria-pressed': String(!value), onclick: () => onpick('') }, t('Everyone')),
    list.map((p) => h('button', { type: 'button', class: 'pill', 'aria-pressed': String(value === p.id), onclick: () => onpick(value === p.id ? '' : p.id) }, face(p, 'small'), p.name)), extra.map(([k, text]) => h('button', { type: 'button', class: 'pill', 'aria-pressed': String(value === k), onclick: () => onpick(value === k ? '' : k) }, text)))
}

// ---- Pictures: made small on the phone before sending ----

export async function sendPicture(file, most = 1400) {
  let img
  try { img = await createImageBitmap(file, { imageOrientation: 'from-image' }) } catch { throw new Error(t('This picture can’t be read. Try a JPEG or PNG.')) }
  const k = Math.min(1, most / Math.max(img.width, img.height))
  const c = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) })
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
  const blob = await new Promise((done) => c.toBlob(done, 'image/jpeg', 0.82))
  return (await api('POST', 'pictures', blob)).id
}

// ---- Forms ----
// A form is a list of fields. Each field type returns its element and a way
// to read it, so every page asks for the same thing in the same manner.

const labelled = (f, el, wide) => h('div', { class: 'field' + (wide ? ' wide' : '') + (f.half ? ' half' : '') }, h('label', { for: f.id }, f.label), el, f.hint && h('small', { class: 'hint' }, f.hint))

const types = {
  text(f, v) {
    const el = h('input', { id: f.id, type: f.input || 'text', value: v || '', placeholder: f.placeholder, autocomplete: f.auto || 'off', autocapitalize: f.input ? 'none' : 'sentences', enterkeyhint: 'done', maxlength: String(f.most || 500), required: f.need, autofocus: f.focus, list: f.list && f.id + 'l' })
    const box = f.list ? h('div', {}, el, h('datalist', { id: f.id + 'l' }, f.list.map((x) => h('option', { value: x })))) : el
    return { el: labelled(f, box), read: () => el.value.trim() }
  },
  long(f, v) {
    const el = h('textarea', { id: f.id, rows: String(f.rows || 3), placeholder: f.placeholder, maxlength: String(f.most || 20000), autofocus: f.focus })
    el.value = v || ''
    return { el: labelled(f, el, true), read: () => el.value.trim() }
  },
  date(f, v) { const el = h('input', { id: f.id, type: 'date', value: v || '', required: f.need }); return { el: labelled(f, el), read: () => el.value, input: el } },
  time(f, v) { const el = h('input', { id: f.id, type: 'time', value: v || '', required: f.need }); return { el: labelled(f, el), read: () => el.value, input: el } },
  number(f, v) {
    const el = h('input', { id: f.id, type: 'number', inputmode: 'numeric', min: String(f.min ?? 0), max: String(f.max ?? 100000), step: '1', value: v ? String(v) : '', placeholder: f.placeholder })
    return { el: labelled(f, el), read: () => (el.value === '' ? 0 : Math.round(+el.value)) }
  },
  money(f, v) {
    const el = h('input', { id: f.id, class: f.big ? 'amount' : '', inputmode: 'decimal', value: euroPlain(v), placeholder: '0.00', autofocus: f.focus, autocomplete: 'off' })
    return { el: labelled(f, h('div', { class: 'euro' }, h('span', {}, currencySign()), el)), read: () => { const c = cents(el.value); if (c == null) throw new Error(t('Check the amount, for example 12.50')); if (f.need && !c) throw new Error(t('Enter an amount.')); return c } }
  },
  pick(f, v) {
    let value = v ?? f.options[0]?.[0] ?? ''
    if (f.options.length <= (f.most || 4) && !f.menu) {
      const box = h('div', { id: f.id, class: 'segments', role: 'group', 'aria-label': f.label })
      const draw = () => fill(box, f.options.map(([k, text]) => h('button', { type: 'button', 'aria-pressed': String(k === value), onclick: () => { const at = (x) => box.children[f.options.findIndex(([o]) => o === x)], old = value; value = k; draw(); slideMark(at(k), at(old)); f.changed?.(k) } }, text)))
      draw()
      return { el: labelled(f, box, true), read: () => value }
    }
    const el = h('select', { id: f.id, onchange: () => f.changed?.(el.value) }, f.options.map(([k, text]) => h('option', { value: k, selected: k === value }, text)))
    return { el: labelled(f, el), read: () => el.value }
  },
  yes(f, v) {
    const el = h('input', { id: f.id, type: 'checkbox', class: 'switch', role: 'switch', checked: !!v, onchange: () => f.changed?.(el.checked) })
    return { el: h('div', { class: 'field wide' }, h('label', { class: 'switch-row', for: f.id }, h('span', {}, f.label, f.hint && h('small', { class: 'hint' }, f.hint)), el)), read: () => el.checked }
  },
  people(f, v) {
    const on = new Set(v || [])
    const box = h('div', { id: f.id, class: 'filter wrap', role: 'group', 'aria-label': f.label })
    const draw = () => fill(box, (f.from ? f.from() : rows('people')).map((p) => h('button', { type: 'button', class: 'pill', 'aria-pressed': String(on.has(p.id)), onclick: () => { if (f.one) { const had = on.has(p.id); on.clear(); if (!had || f.need) on.add(p.id) } else if (!on.delete(p.id)) on.add(p.id); draw() } }, face(p, 'small'), p.name)))
    draw()
    return { el: labelled(f, box, true), read: () => (f.one ? [...on][0] || '' : [...on]) }
  },
  color(f, v) {
    let value = v || colors[0]
    const box = h('div', { id: f.id, class: 'swatches', role: 'group', 'aria-label': f.label })
    const draw = () => fill(box, colors.map((c, i) => h('button', { type: 'button', class: 'swatch', css: { '--c': c }, 'aria-pressed': String(c.toLowerCase() === value.toLowerCase()), 'aria-label': t('Colour {n}', { n: i + 1 }), onclick: () => { value = c; draw() } })))
    draw()
    return { el: labelled(f, box, true), read: () => value }
  },
  picture(f, v) {
    let value = v || ''
    const box = h('div', { class: 'picture' + (f.round ? ' is-round' : '') })
    const file = h('input', { id: f.id, type: 'file', accept: 'image/*', class: 'sr', onchange: async () => { if (!file.files[0]) return; box.classList.add('busy'); try { value = await sendPicture(file.files[0], f.round ? 500 : 1400); draw() } catch (e) { fail(e) } box.classList.remove('busy') } })
    const draw = () => fill(box, h('button', { type: 'button', class: 'picture-pick', onclick: () => file.click() }, value ? h('img', { src: '/api/pictures/' + value, alt: '' }) : icon('camera'), h('span', { class: value ? 'sr' : '' }, value ? t('Change the picture') : t('Add a picture'))), value && h('button', { type: 'button', class: 'link', onclick: () => { value = ''; draw() } }, t('Remove picture')), file)
    draw()
    return { el: h('div', { class: 'field wide' }, box), read: () => value }
  },
  reminders(f, v) {
    const list = [...(v || [])]
    const box = h('div', { class: 'filter wrap' })
    const draw = () => {
      const all = f.allDay() ? dayReminders : timeReminders
      const others = list.filter((m) => !all.some(([k]) => k === m))
      fill(box, all.concat(others.map((m) => [m, reminderText(m, f.allDay())])).map(([m, text]) => h('button', { type: 'button', class: 'pill', 'aria-pressed': String(list.includes(m)), onclick: () => { const i = list.indexOf(m); if (i < 0) put(m); else list.splice(i, 1); draw() } }, t(text))), h('button', { type: 'button', class: 'pill', onclick: own }, icon('plus'), t('Other')))
    }
    const put = (m) => { if (list.includes(m)) return; if (list.length > 4) return toast(t('Five reminders are the most.')); list.push(m) }
    const own = () => form(t('Remind before'), [{ name: 'n', type: 'number', label: t('How many'), half: true, min: 1, max: 40320, need: true }, { name: 'unit', type: 'pick', menu: true, half: true, label: t('Unit'), options: f.allDay() ? [['1440', t('days')], ['10080', t('weeks')]] : [['1', t('minutes')], ['60', t('hours')], ['1440', t('days')], ['10080', t('weeks')]] }], { n: f.allDay() ? 2 : 45 }, { label: t('Add'), save: (v) => {
      const m = v.n * +v.unit
      if (!v.n || m > 40320) throw new Error(t('Between one minute and four weeks.'))
      put(f.allDay() ? m - 540 : m); draw() } })
    draw()
    return { el: labelled(f, box, true), read: () => list.slice().sort((a, b) => a - b), redraw: (fresh) => { if (fresh) list.splice(0, 99, ...fresh); draw() } }
  },
  repeat(f, v) { return repeatField(f, v) },
  parts(f, v) {
    const el = h('textarea', { id: f.id, rows: '7', placeholder: f.placeholder })
    el.value = (v || []).map(partText).join('\n')
    return { el: labelled(f, el, true), read: () => el.value.split('\n').map(readPart).filter(Boolean) }
  },
  // Days of the week, several at once.
  days(f, v) {
    let on = new Set(v || [])
    const names = weekdays()
    const box = h('div', { class: 'repeat' })
    const draw = () => fill(box, h('div', { class: 'days' }, names.map((n, i) => h('button', { type: 'button', 'aria-pressed': String(on.has(i + 1)), 'aria-label': n, onclick: () => { if (!on.delete(i + 1)) on.add(i + 1); draw() } }, n.slice(0, 2)))),
      h('div', { class: 'filter wrap' }, [[t('Monday to Friday'), [1, 2, 3, 4, 5]], [t('Whole week'), [1, 2, 3, 4, 5, 6, 7]]].map(([text, list]) => h('button', { type: 'button', class: 'pill', onclick: () => { on = new Set(list); draw() } }, text))))
    draw()
    return { el: labelled(f, box, true), read: () => [...on].sort() }
  },
  // Several from a list.
  ticks(f, v) {
    const on = new Set(v || [])
    return { el: h('fieldset', { class: 'field wide ticks' }, h('legend', {}, f.label), f.options.map(([k, text]) => h('label', { class: 'check-line' }, h('input', { type: 'checkbox', checked: on.has(k), onchange: (e) => (e.target.checked ? on.add(k) : on.delete(k)) }), h('span', {}, text))), f.hint && h('small', { class: 'hint' }, f.hint)), read: () => [...on] }
  },
  only(f) { return { el: f.el, read: () => undefined } },
}

const timeReminders = [[0, 'At the start'], [10, '10 minutes before'], [30, '30 minutes before'], [60, '1 hour before'], [120, '2 hours before'], [1440, '1 day before'], [10080, '1 week before']]
const dayReminders = [[-540, 'On the day, 9:00'], [360, 'The evening before, 18:00'], [900, 'The day before, 9:00'], [9540, 'A week before, 9:00']]
export function reminderText(m, allDay) {
  const known = (allDay ? dayReminders : timeReminders).find(([k]) => k === m)
  if (known) return known[1]
  if (allDay && (m + 540) % 1440 === 0) return tn((m + 540) / 1440, '{n} day before, 9:00', '{n} days before, 9:00')
  if (m % 1440 === 0) return tn(m / 1440, '{n} day before', '{n} days before')
  if (m > 0 && m % 60 === 0) return tn(m / 60, '{n} hour before', '{n} hours before')
  return t('{n} minutes before', { n: m })
}

// "200 g flour" → {amount: 200, unit: "g", name: "flour"}
const units = 'kg|g|mg|l|ml|cl|dl|el|tl|tbsp|tsp|cups?|cans?|packs?|pinch(?:es)?|cloves?|slices?|bunch(?:es)?|pieces?|pcs|bottles?'
export function readPart(line) {
  line = line.replace(/^[-•*]\s*/, '').trim()
  if (!line) return null
  const m = line.match(new RegExp(`^(\\d+(?:[.,]\\d+)?|\\d+\\s*/\\s*\\d+|\\d+\\s+\\d+/\\d+|[½¼¾⅓⅔])\\s*(?:(${units})\\b\\.?)?\\s+(.+)$`, 'i')) || line.match(new RegExp(`^(\\d+(?:[.,]\\d+)?)(${units})\\s+(.+)$`, 'i'))
  if (!m) return { name: line, unit: '' }
  const signs = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3 }
  const amount = signs[m[1]] ?? m[1].trim().split(/\s+(?=\d+\/)/).reduce((sum, x) => { const [a, b] = x.replace(',', '.').split('/'); return sum + (b ? a / b : +a) }, 0)
  return Number.isFinite(amount) && amount > 0 ? { amount, unit: m[2] || '', name: m[3] } : { name: line, unit: '' }
}
export const niceAmount = (n) => (n == null ? '' : String(Math.round(n * 100) / 100))
export const partText = (p) => [niceAmount(p.amount), p.unit, p.name].filter(Boolean).join(' ')

function repeatField(f, v) {
  // v is a calendar rule such as FREQ=WEEKLY;BYDAY=TU,TH
  const part = Object.fromEntries((v || '').split(';').filter(Boolean).map((x) => x.split('=')))
  const codes = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']
  const start = f.start
  const nth = () => Math.ceil(+start().slice(8) / 7)
  const nthText = () => [t('first'), t('second'), t('third'), t('fourth'), t('last')][Math.min(nth(), 5) - 1]
  let freq = part.FREQ || '', every = +part.INTERVAL || 1, until = part.UNTIL ? `${part.UNTIL.slice(0, 4)}-${part.UNTIL.slice(4, 6)}-${part.UNTIL.slice(6, 8)}` : ''
  let days = new Set((part.BYDAY || '').split(',').filter((d) => codes.includes(d)))
  let byDay = freq === 'MONTHLY' && /\d/.test(part.BYDAY || '')
  // A rule from another calendar that this form can't show stays as it is.
  const foreign = v && (part.COUNT || part.BYSETPOS || part.BYMONTH || part.BYMONTHDAY || (freq === 'MONTHLY' && (part.BYDAY || '').includes(',')) || (freq === 'YEARLY' && part.BYDAY) || (freq === 'DAILY' && part.BYDAY)) ? v : null
  let touched = false
  const box = h('div', { class: 'repeat' })
  const names = weekdays()
  const draw = () => {
    fill(box,
      h('select', { id: f.id, onchange: (e) => { freq = e.target.value; touched = true; if (freq === 'WEEKLY' && !days.size) days.add(codes[D.weekday(start())]); draw() } },
        [['', t('Does not repeat')], ['DAILY', t('Every day')], ['WEEKLY', t('Every week')], ['MONTHLY', t('Every month')], ['YEARLY', t('Every year')]].map(([k, text]) => h('option', { value: k, selected: k === freq }, text))),
      foreign && !touched && h('small', { class: 'hint' }, t('This repeat comes from another calendar and is kept as it is.')),
      freq && (!foreign || touched) && h('div', { class: 'repeat-more' },
        h('label', {}, t('Every'), h('input', { type: 'number', min: '1', max: '99', inputmode: 'numeric', value: String(every), oninput: (e) => { every = Math.max(1, +e.target.value || 1); touched = true } }), { DAILY: t('days'), WEEKLY: t('weeks'), MONTHLY: t('months'), YEARLY: t('years') }[freq]),
        freq === 'WEEKLY' && h('div', { class: 'days' }, codes.map((c, i) => h('button', { type: 'button', 'aria-pressed': String(days.has(c)), 'aria-label': names[i], onclick: () => { if (days.has(c) && days.size > 1) days.delete(c); else days.add(c); touched = true; draw() } }, names[i].slice(0, 2)))),
        freq === 'WEEKLY' && h('div', { class: 'filter wrap' }, [[t('Monday to Friday'), codes.slice(0, 5)], [t('Weekend'), codes.slice(5)]].map(([text, list]) => h('button', { type: 'button', class: 'pill', onclick: () => { days = new Set(list); touched = true; draw() } }, text))),
        freq === 'MONTHLY' && h('div', { class: 'segments' }, [[false, t('On day {n}', { n: +start().slice(8) })], [true, t('On the {nth} {day}', { nth: nthText(), day: names[D.weekday(start())] })]].map(([k, text]) => h('button', { type: 'button', 'aria-pressed': String(byDay === k), onclick: () => { byDay = k; touched = true; draw() } }, text))),
        freq === 'MONTHLY' && !byDay && +start().slice(8) > 28 && h('small', { class: 'hint' }, t('Months without a day {n} are left out.', { n: +start().slice(8) })),
        h('label', {}, t('Until'), h('input', { type: 'date', value: until, onchange: (e) => { until = e.target.value; touched = true } }))))
  }
  draw()
  return {
    el: labelled(f, box, true), redraw: draw,
    read() {
      if (foreign && !touched) return foreign
      if (!freq) return ''
      const out = ['FREQ=' + freq]
      if (every > 1) out.push('INTERVAL=' + every)
      if (freq === 'WEEKLY' && days.size) out.push('BYDAY=' + codes.filter((c) => days.has(c)).join(','))
      if (freq === 'MONTHLY' && byDay) out.push('BYDAY=' + (nth() > 4 ? -1 : nth()) + codes[D.weekday(start())])
      if (until) { if (until < start()) throw new Error(t('The repeat ends before it starts.')); out.push('UNTIL=' + until.replace(/-/g, '')) }
      return out.join(';')
    },
  }
}

let counter = 0
// Reads a field. A problem is shown under the field and, when the form is
// sent, the field gets the focus.
function check(f, p, sending) {
  p.el.querySelector('.field-problem')?.remove()
  p.el.removeAttribute('data-wrong')
  try {
    const v = p.read()
    if (f.need && (v === '' || v == null)) throw new Error(t('Fill in “{field}”.', { field: f.label }))
    return v
  } catch (err) {
    p.el.dataset.wrong = ''
    p.el.append(h('small', { class: 'field-problem', role: 'alert' }, err.message))
    if (sending) { p.el.querySelector('input, select, textarea, button')?.focus(); err.shown = true }
    throw err
  }
}
/** Shows a form in a sheet. save(values) may throw to keep the sheet open. */
export function form(title, fields, values, { save, remove, label, locked, removeLabel } = {}) {
  const parts = []
  return sheet(title, (body, close, dialog) => {
    const grid = h('div', { class: 'fields' })
    const el = h('form', { novalidate: true, oninput: () => { dialog.dataset.changed = '1' }, onsubmit: async (e) => {
      e.preventDefault()
      const out = {}
      const button = el.querySelector('.big')
      try {
        for (const [f, p] of parts) {
          if (p.el.hidden) continue
          const v = check(f, p, true)
          if (v === undefined) continue
          out[f.name] = v
        }
        button.disabled = true
        await save(out)
        close()
      } catch (err) { button.disabled = false; if (!err.shown) fail(err) }
    } }, grid)
    for (const f of fields.filter(Boolean)) {
      f.id = 'f' + ++counter
      const p = types[f.type || 'text'](f, values[f.name])
      // A field is checked when one leaves it, and the note goes once it is right.
      if (f.need || ['money', 'number', 'date', 'time'].includes(f.type)) {
        p.el.addEventListener('focusout', (e) => { if (!p.el.contains(e.relatedTarget) && p.el.dataset.touched) try { check(f, p) } catch {} })
        p.el.addEventListener('input', () => { p.el.dataset.touched = '1'; if (p.el.querySelector('.field-problem')) try { check(f, p) } catch {} })
      }
      if (f.hidden) p.el.hidden = true
      f.part = p
      parts.push([f, p])
      grid.append(p.el)
    }
    if (!locked) el.append(h('div', { class: 'buttons' }, h('button', { type: 'submit', class: 'big' }, label || t('Save')), remove && h('button', { type: 'button', class: 'big quiet red', onclick: async () => { try { if (await remove() !== false) close() } catch (err) { fail(err) } } }, removeLabel ? '' : icon('trash'), removeLabel || t('Delete'))))
    body.append(el)
  })
}

/** Own categories of one part: add, rename, sort, delete. */
export function editLabels(part, title) {
  sheet(title, (body, close) => {
    const again = () => { close(); editLabels(part, title) }
    const list = labels(part)
    const move = async (i, by) => { const a = list[i], b = list[i + by]; if (!b) return; [list[i], list[i + by]] = [b, a]; try { for (const [n, l] of list.entries()) if (l.sort !== n + 1) await save('labels', l.id, { sort: n + 1 }) } catch (e) { fail(e) } again() }
    const edit = (l) => { close(); form(l.id ? t('Edit category') : t('New category'), [{ name: 'name', label: t('Name'), need: true, focus: true, most: 60 }], l, {
      save: async (v) => {
        const last = list[list.length - 1] // stays the last one, because it takes in what has no place
        await save('labels', l.id, l.id ? v : { ...v, part, sort: last.sort })
        if (!l.id) await save('labels', last.id, { sort: last.sort + 1 })
        editLabels(part, title)
      },
      remove: l.id && list.length > 1 ? async () => { if (!await ask(t('Delete “{title}”?', { title: l.name }), t('What is in it moves to “{name}”.', { name: list.filter((x) => x !== l).pop().name }), t('Delete'))) return false; await remove('labels', l.id); editLabels(part, title) } : null }) }
    body.append(h('div', { class: 'list' }, list.map((l, i) => h('div', { class: 'row' }, h('button', { type: 'button', class: 'grow', onclick: () => edit(l) }, h('b', {}, l.name)),
      h('button', { type: 'button', class: 'round', 'aria-label': t('Move {name} up', l), disabled: i === 0, onclick: () => move(i, -1) }, icon('up')), h('button', { type: 'button', class: 'round', 'aria-label': t('Move {name} down', l), disabled: i === list.length - 1, onclick: () => move(i, 1) }, icon('down'))))),
    h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'big', onclick: () => edit({}) }, t('New category'))))
  })
}
