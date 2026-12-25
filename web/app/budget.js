import { h, fill, svg, icon, D, api, rows, byId, need, load, save, remove, euro, euroShort, isParent, person } from './base.js'
import { t } from './texts.js'
import { form, sheet, toast, fail, empty, section, face } from './ui.js'

let month = D.today().slice(0, 7)

export default async function budget(page) {
  await need('accounts', 'budget_categories', 'regular_payments')
  let sum = null, list = []
  const area = h('div')
  page.body.append(area)
  const get = async () => { [sum, list] = await Promise.all([api('GET', 'money?month=' + month), api('GET', `c/transactions?from=${month}-01&to=${month}-31`)]) }
  const go = async (m) => { month = m; try { await get(); draw() } catch (e) { fail(e) } }
  fill(page.actions, h('button', { type: 'button', class: 'round', 'aria-label': t('Earlier'), onclick: () => go(D.months(month + '-01', -1).slice(0, 7)) }, icon('left')), h('button', { type: 'button', class: 'round', 'aria-label': t('Later'), onclick: () => go(D.months(month + '-01', 1).slice(0, 7)) }, icon('right')))
  if (isParent()) page.plus(t('New booking'), () => editBooking({}))

  function draw() {
    page.title.textContent = D.month(month)
    const m = sum.months[11], left = m.in - m.out
    fill(area,
      h('div', { class: 'sums' }, h('div', {}, h('small', {}, t('Spent')), h('strong', {}, euro(m.out))), h('div', {}, h('small', {}, t('Received')), h('b', {}, euro(m.in))), h('div', {}, h('small', {}, left < 0 ? t('Short by') : t('Left over')), h('b', {}, euro(Math.abs(left))))),
      where(), year(), accounts(), regular(), bookings())
  }

  function where() {
    const cats = rows('budget_categories').filter((c) => c.type === 'out')
    const lines = cats.map((c) => ({ c, name: c.name, spent: sum.categories[c.id] || 0, limit: c.month_limit })).filter((l) => l.spent || l.limit)
    if (sum.categories['none/out']) lines.push({ name: t('No category'), spent: sum.categories['none/out'], limit: 0 })
    lines.sort((a, b) => b.spent - a.spent)
    const most = Math.max(1, ...lines.map((l) => l.spent))
    const edit = isParent() && h('button', { type: 'button', class: 'link', onclick: categories }, t('Categories and limits'))
    if (!lines.length) return section(t('Where it went'), edit, h('p', { class: 'calm' }, t('No spending in this month.')))
    return section(t('Where it went'), edit, h('div', { class: 'meters' }, lines.map((l) => {
      const over = l.limit && l.spent > l.limit, near = l.limit && !over && l.spent >= l.limit * 0.8
      const share = l.limit ? Math.min(1, l.spent / l.limit) : l.spent / most
      return h('div', { class: 'meter' + (over ? ' over' : near ? ' near' : '') + (l.limit ? ' has-limit' : '') },
        h('span', { class: 'name' }, l.name), h('span', { class: 'value' }, euro(l.spent)),
        h('span', { class: 'track' }, h('span', { css: { width: Math.max(1, share * 100) + '%' } })),
        l.limit > 0 && h('small', {}, over ? t('{a} over the limit of {b}', { a: euro(l.spent - l.limit), b: euro(l.limit) }) : t('{a} left of {b}', { a: euro(l.limit - l.spent), b: euro(l.limit) })))
    })))
  }

  function year() {
    const W = 360, H = 170, base = 140, top = 12
    const most = Math.max(1, ...sum.months.flatMap((x) => [x.in, x.out]))
    const power = 10 ** Math.floor(Math.log10(most)), nice = [1, 2, 2.5, 5, 10].map((k) => k * power).find((x) => x >= most)
    const y = (v) => base - ((base - top) * v) / nice
    const note = h('p', { class: 'chart-note', 'aria-live': 'polite' })
    const say = (x) => { note.textContent = t('{month}: received {a}, spent {b}', { month: D.month(x.month), a: euro(x.in), b: euro(x.out) }) }
    say(sum.months[11])
    const left = 40, band = (W - left) / 12, wide = 9
    const column = (x, v, cls) => { const hgt = base - y(v), r = Math.min(4, hgt); return v ? svg('path', { class: cls, d: `M${x} ${base}V${y(v) + r}q0 ${-r} ${r} ${-r}h${wide - 2 * r}q${r} 0 ${r} ${r}V${base}Z` }) : null }
    const chart = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': t('Received and spent in the last twelve months') },
      [0, 0.5, 1].map((k) => [svg('line', { class: 'grid', x1: left, x2: W, y1: y(nice * k), y2: y(nice * k) }), svg('text', { x: left - 6, y: y(nice * k) + 3.5, 'text-anchor': 'end' }, euroShort(nice * k))]).flat(),
      sum.months.map((x, i) => {
        const at = left + band * i + (band - wide * 2 - 2) / 2
        return svg('g', { class: 'month-bars' + (i === 11 ? ' is-day' : ''), tabindex: '0', role: 'button', 'aria-label': D.month(x.month), onpointerenter: () => say(x), onfocus: () => say(x), onclick: () => go(x.month), onkeydown: (e) => { if (e.key === 'Enter') go(x.month) } },
          svg('rect', { x: left + band * i, y: 0, width: band, height: H, class: 'hit' }), column(at, x.in, 'in'), column(at + wide + 2, x.out, 'out'), svg('text', { x: left + band * (i + 0.5), y: H - 14, 'text-anchor': 'middle' }, D.fmt(x.month + '-01', { month: 'narrow' })))
      }))
    return section(t('Twelve months'), null, h('div', { class: 'legend' }, h('span', { class: 'in' }, t('Received')), h('span', { class: 'out' }, t('Spent'))), chart, note)
  }

  function accounts() {
    const open = rows('accounts').filter((a) => !a.closed || sum.balances[a.id])
    const total = open.reduce((s, a) => s + (sum.balances[a.id] ?? a.opening), 0)
    return section(t('Accounts'), isParent() && h('button', { type: 'button', class: 'link', onclick: () => editAccount({}) }, t('New account')),
      h('div', { class: 'list' }, open.map((a) => h(isParent() ? 'button' : 'div', { type: isParent() ? 'button' : null, class: 'row', onclick: isParent() ? () => editAccount(a) : null }, h('span', { class: 'grow' }, h('b', {}, a.name), a.closed && h('small', {}, t('Closed'))), h('span', { class: 'price' }, euro(sum.balances[a.id] ?? a.opening)))),
        open.length > 1 && h('div', { class: 'row sum' }, h('span', { class: 'grow' }, t('Together')), h('span', { class: 'price' }, euro(total)))))
  }

  function regular() {
    const l = rows('regular_payments')
    return section(t('Regular payments'), isParent() && h('button', { type: 'button', class: 'link', onclick: () => editRegular({}) }, t('New')),
      l.length ? h('div', { class: 'list' }, l.map((r) => h(isParent() ? 'button' : 'div', { type: isParent() ? 'button' : null, class: 'row' + (r.paused ? ' past' : ''), onclick: isParent() ? () => editRegular(r) : null }, h('span', { class: 'grow' }, h('b', {}, nameOf(r)), h('small', {}, r.paused ? t('Paused') : t('Next on {day}', { day: D.short(r.next_date) }))), amount(r)))) : h('p', { class: 'calm' }, t('Rent, insurance or salary can book themselves here.')))
  }

  function bookings() {
    if (!list.length) return section(t('Bookings'), null, empty('wallet', t('No bookings in {month}', { month: D.month(month) }), isParent() ? t('Tap the plus to add the first one.') : null))
    return section(t('Bookings'), null, [...new Set(list.map((b) => b.date))].map((d) => [h('h3', { class: 'day-name' }, D.near(d)), h('div', { class: 'list' }, list.filter((b) => b.date === d).map((b) => h(isParent() ? 'button' : 'div', { type: isParent() ? 'button' : null, class: 'row', onclick: isParent() ? () => editBooking(b) : null },
      h('span', { class: 'grow' }, h('b', {}, nameOf(b)), h('small', {}, [b.type === 'move' ? `${byId('accounts', b.account)?.name} → ${byId('accounts', b.to_account)?.name}` : b.title && byId('budget_categories', b.category)?.name, b.regular && t('booked by itself')].filter(Boolean).join(', '))), b.person && person(b.person) && face(person(b.person), 'small'), amount(b))))]))
  }

  await get()
  if (page.gone) return
  page.live(['accounts', 'budget_categories', 'regular_payments', 'people'], draw)
  let busy = false
  page.live(['money', 'transactions'], async () => { if (busy) return; busy = true; try { await get(); if (!page.gone) draw() } catch {} busy = false })
}

const nameOf = (b) => b.title || (b.type === 'move' ? t('Transfer') : byId('budget_categories', b.category)?.name) || (b.type === 'in' ? t('Received') : t('Spent'))
const amount = (b) => h('span', { class: 'price ' + b.type }, (b.type === 'in' ? '+' : b.type === 'out' ? '−' : '') + euro(b.amount))

function moneyFields(b) {
  let type = b.type || 'out'
  const cat = {}, to = {}
  const cats = () => [['', t('No category')], ...rows('budget_categories').filter((c) => c.type === type).map((c) => [c.id, c.name])]
  const accounts = rows('accounts').filter((a) => !a.closed || a.id === b.account || a.id === b.to_account).map((a) => [a.id, a.name])
  const flip = (v) => {
    type = v
    cat.part.el.hidden = v === 'move'
    to.part.el.hidden = v !== 'move'
    fill(cat.part.el.querySelector('select'), cats().map(([k, x]) => h('option', { value: k }, x)))
  }
  return [
    { name: 'type', type: 'pick', label: t('Kind'), options: [['out', t('Spent')], ['in', t('Received')], ...(accounts.length > 1 ? [['move', t('Transfer')]] : [])], changed: flip },
    { name: 'amount', type: 'money', label: t('Amount'), need: true, big: true, focus: !b.id },
    { name: 'title', label: t('What for?') },
    Object.assign(cat, { name: 'category', type: 'pick', menu: true, label: t('Category'), options: cats(), hidden: type === 'move' }),
    { name: 'account', type: 'pick', menu: true, label: t('Account'), options: accounts, half: true },
    Object.assign(to, { name: 'to_account', type: 'pick', menu: true, label: t('To account'), options: accounts.length > 1 ? [...accounts].reverse() : accounts, half: true, hidden: type !== 'move' })]
}

export function editBooking(b) {
  if (!rows('accounts').some((a) => !a.closed)) return toast(t('Add an account first.'))
  form(b.id ? t('Edit booking') : t('New booking'), [...moneyFields(b), { name: 'date', type: 'date', label: t('Date'), need: true, half: true }, { name: 'person', type: 'people', one: true, label: t('Who') }, { name: 'notes', type: 'long', label: t('Notes') }],
    { date: month === D.today().slice(0, 7) ? D.today() : month + '-01', type: 'out', ...b }, { save: async (v) => { await save('transactions', b.id, v); toast(t('Saved')) }, remove: b.id ? () => remove('transactions', b.id) : null })
}

function editRegular(r) {
  form(r.id ? t('Edit regular payment') : t('New regular payment'), [...moneyFields(r),
    { name: 'next_date', type: 'date', label: t('Next on'), need: true, half: true }, { name: 'repeat', type: 'pick', label: t('Every'), half: true, options: [['weekly', t('Week')], ['monthly', t('Month')], ['yearly', t('Year')]] },
    { name: 'every', type: 'number', label: t('How many of these apart'), half: true, min: 1, max: 60, hint: t('3 with “Month” is every quarter.') }, { name: 'until', type: 'date', label: t('Until'), half: true }, r.id && { name: 'paused', type: 'yes', label: t('Paused') }],
  { next_date: D.today(), repeat: 'monthly', every: 1, type: 'out', ...r }, { save: async (v) => { await save('regular_payments', r.id, v); toast(t('Saved')) }, remove: r.id ? () => remove('regular_payments', r.id) : null })
}

function editAccount(a) {
  form(a.id ? t('Edit account') : t('New account'), [{ name: 'name', label: t('Name'), need: true, focus: !a.id }, { name: 'opening', type: 'money', label: t('Balance at the start'), hint: t('What was in it before the first booking here.') }, a.id && { name: 'closed', type: 'yes', label: t('Closed') }], a,
    { save: async (v) => { await save('accounts', a.id, v) }, remove: a.id ? () => remove('accounts', a.id) : null })
}

function categories() {
  sheet(t('Categories and limits'), (body, close) => {
    const edit = (c) => { close(); form(c.id ? t('Edit category') : t('New category'), [{ name: 'name', label: t('Name'), need: true, focus: !c.id }, { name: 'type', type: 'pick', label: t('For'), options: [['out', t('Spent')], ['in', t('Received')]] }, { name: 'month_limit', type: 'money', label: t('Limit for a month'), hint: t('Parents get a message at 80 % and when it is passed.') }], c, { save: (v) => save('budget_categories', c.id, v), remove: c.id ? () => remove('budget_categories', c.id).then(() => load('regular_payments', true)) : null }) }
    body.append(h('div', { class: 'list' }, rows('budget_categories').slice().sort((a, b) => b.type.localeCompare(a.type) || a.name.localeCompare(b.name)).map((c) => h('button', { type: 'button', class: 'row', onclick: () => edit(c) }, h('span', { class: 'grow' }, h('b', {}, c.name), h('small', {}, c.type === 'in' ? t('Received') : t('Spent'))), c.month_limit > 0 && h('span', { class: 'price' }, euro(c.month_limit))))), h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'big', onclick: () => edit({}) }, t('New category'))))
  })
}
