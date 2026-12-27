import { h, fill, svg, icon, D, api, rows, byId, need, load, save, remove, euro, euroShort, isParent, person, keep, announce, shows } from './base.js'
import { t, tn } from './texts.js'
import { slideIn, running, grow } from './motion.js'
import { form, sheet, ask, toast, fail, empty, section, face, segments } from './ui.js'

let month = ''
let view = keep('budget-view') || 'month'

export default async function budget(page) {
  month ||= D.today().slice(0, 7)
  await need('accounts', 'budget_categories', 'regular_payments', 'kakeibo')
  let sum = null, all = []
  const bars = h('div', { class: 'cal-bars' }), area = h('div')
  const top = h('div')
  page.stage.append(bars, top)
  page.body.append(area)
  const get = async () => { [sum, all] = await Promise.all([api('GET', 'money?month=' + month), api('GET', `c/transactions?from=${month}-01&to=${month}-31`)]) }
  const go = async (m) => { const way = Math.sign(m.localeCompare(month)); month = m; try { await get(); draw(); slideIn(area, way) } catch (e) { fail(e) } }
  fill(page.actions, h('button', { type: 'button', class: 'round', 'aria-label': t('Earlier'), onclick: () => go(D.months(month + '-01', -1).slice(0, 7)) }, icon('left')), h('button', { type: 'button', class: 'round', 'aria-label': t('Later'), onclick: () => go(D.months(month + '-01', 1).slice(0, 7)) }, icon('right')))
  if (isParent()) page.plus(t('New booking'), () => editBooking({}))

  function draw() {
    page.title.textContent = D.month(month)
    const m = sum.months[11], left = m.in - m.out
    fill(bars, segments([['month', t('Month')], ['analysis', t('Analysis')], ['kakeibo', 'Kakeibo']], view, (v) => { view = v; keep('budget-view', v); draw() }, t('View')))
    fill(top)
    if (view === 'kakeibo') { const all = [kakeibo()].flat(); if (all[0].classList.contains('sums')) top.append(all.shift()); return fill(area, all) }
    if (view === 'analysis') return fill(area, where(), year(), byPerson())
    const over = rows('budget_categories').filter((c) => c.type === 'out' && c.month_limit && (sum.categories[c.id] || 0) >= c.month_limit * 0.8)
    // How much of what came in is gone already.
    const part = m.in ? Math.min(1, m.out / m.in) : m.out ? 1 : 0
    fill(top, h('div', { class: 'sums' }, h('div', {}, h('small', {}, t('Spent')), running('spent', m.out, euro, h('strong'))), h('div', {}, h('small', {}, t('Received')), h('b', {}, euro(m.in))), h('div', {}, h('small', {}, left < 0 ? t('Short by') : t('Left over')), h('b', {}, euro(Math.abs(left))))),
      h('div', { class: 'spent' + (left < 0 ? ' over' : ''), 'aria-hidden': 'true' }, grow(h('span'), 'spent', part)))
    fill(area,
      h('div', { class: 'flow' }, [[t('At the start'), sum.opening], [sum.day === D.today() ? t('Today') : t('On {day}', { day: D.short(sum.day) }), sum.total], [t('End of the month'), sum.forecast, true]].map(([name, v, guess]) => h('div', { class: guess ? 'guess' : '' }, h('small', {}, name), h('b', { class: v < 0 ? 'late' : '' }, euro(v))))),
      over.length > 0 && h('div', { class: 'alert' }, icon('bell'), h('div', {}, over.map((c) => { const s = sum.categories[c.id]; return h('p', {}, s > c.month_limit ? t('{name}: {a} over the limit of {b}', { name: c.name, a: euro(s - c.month_limit), b: euro(c.month_limit) }) : t('{name}: {n} % of the limit used', { name: c.name, n: Math.round((s * 100) / c.month_limit) })) }))),
      toCome(), bookings(), accounts(), regular())
  }

  function toCome() {
    const l = sum.planned
    return l.length ? section(t('Still to come'), h('span', { class: 'count' }, t('counted at the end of the month')), h('div', { class: 'list' }, l.map((b) => h(b.id && isParent() ? 'button' : 'div', { class: 'row', type: b.id && isParent() ? 'button' : null, onclick: b.id && isParent() ? () => editBooking(b) : null }, h('span', { class: 'grow' }, h('b', {}, nameOf(b)), h('small', {}, D.short(b.date))), amount(b))))) : null
  }

  function byPerson() {
    const spent = {}
    for (const b of all) if (b.type === 'out' && b.person) spent[b.person] = (spent[b.person] || 0) + b.amount
    const l = Object.entries(spent).filter(([p]) => person(p)).sort((a, b) => b[1] - a[1])
    return l.length ? section(t('By person'), null, h('div', { class: 'list' }, l.map(([p, v]) => h('div', { class: 'row' }, face(person(p), 'small'), h('span', { class: 'grow' }, person(p).name), h('span', { class: 'price' }, euro(v)))))) : null
  }

  // Kakeibo: income, minus what should be saved, gives what can be spent. The
  // spending is looked at in four areas, and at the end of the month in peace.
  function kakeibo() {
    const k = rows('kakeibo').find((x) => x.month === month) || { incomes: {}, extra: 0, goal: 0, notes: '' }
    const before = rows('kakeibo').filter((x) => x.month < month).sort((a, b) => b.month.localeCompare(a.month))[0]
    const income = Object.values(k.incomes).reduce((a, b) => a + b, 0) + k.extra
    const spent = sum.months[11].out, may = income - k.goal, saved = income - spent
    const areas = [['needs', t('Needs'), t('Rent, food, insurance')], ['wants', t('Wants'), t('Eating out, clothes, trips')], ['culture', t('Culture'), t('Books, music, courses')], ['unexpected', t('Unexpected'), t('Repairs, presents')]]
    const inArea = (a) => rows('budget_categories').filter((c) => c.type === 'out' && (c.area || 'needs') === a).reduce((s, c) => s + (sum.categories[c.id] || 0), 0) + (a === 'unexpected' ? sum.categories['none/out'] || 0 : 0)
    const plan = () => {
      const who = rows('people').filter((p) => p.role !== 'child' || k.incomes[p.id])
      const start = k.id || !before ? k : { ...k, incomes: before.incomes, goal: before.goal }
      form(t('Plan {month}', { month: D.month(month) }), [...who.map((p) => ({ name: 'in-' + p.id, type: 'money', half: true, label: t('Income of {name}', p) })), { name: 'extra', type: 'money', half: true, label: t('Extra this month') }, { name: 'goal', type: 'money', label: t('How much would you like to save?') }],
        { ...start, ...Object.fromEntries(who.map((p) => ['in-' + p.id, start.incomes[p.id]])) }, { save: async (v) => { await save('kakeibo', k.id, { month, extra: v.extra, goal: v.goal, notes: k.notes, incomes: Object.fromEntries(who.map((p) => [p.id, v['in-' + p.id]]).filter(([, x]) => x)) }) } })
    }
    const look = () => form(t('Looking back at {month}', { month: D.month(month) }), [{ name: 'notes', type: 'long', rows: 8, focus: true, label: t('What went well? What would you change next month?') }], k, { save: (v) => save('kakeibo', k.id, { month, incomes: k.incomes, extra: k.extra, goal: k.goal, ...v }) })
    if (!income && !k.id) return empty('wallet', t('Plan the month before it runs away'), t('Kakeibo is the Japanese household book: write down what comes in and what you want to save. What is left is yours to spend.'), isParent() && h('button', { type: 'button', class: 'big', onclick: plan }, t('Plan {month}', { month: D.month(month) })))
    const most = Math.max(1, ...areas.map(([a]) => inArea(a)))
    return [h('div', { class: 'sums' }, h('div', {}, h('small', {}, may - spent < 0 ? t('Spent too much') : t('Left to spend')), h('strong', {}, euro(Math.abs(may - spent)))), h('div', {}, h('small', {}, t('Income')), h('b', {}, euro(income))), h('div', {}, h('small', {}, t('To save')), h('b', {}, euro(k.goal)))),
      isParent() && h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'big quiet', onclick: plan }, t('Change the plan'))),
      section(t('Four areas'), isParent() && h('button', { type: 'button', class: 'link', onclick: categories }, t('Sort the categories')), h('div', { class: 'meters' }, areas.map(([a, name, eg]) => h('div', { class: 'meter' }, h('span', { class: 'name' }, name), h('span', { class: 'value' }, euro(inArea(a))), h('span', { class: 'track' }, h('span', { css: { width: Math.max(1, (inArea(a) * 100) / most) + '%' } })), h('small', {}, eg))))),
      section(t('Looking back'), isParent() && h('button', { type: 'button', class: 'link', onclick: look }, k.notes ? t('Edit') : t('Write something')), h('p', { class: 'calm' }, saved >= k.goal ? t('Saved so far: {a}. That reaches the goal of {b}.', { a: euro(saved), b: euro(k.goal) }) : t('Saved so far: {a} of {b}.', { a: euro(saved), b: euro(k.goal) })), k.notes && h('p', { class: 'notes' }, k.notes))]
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
        h('span', { class: 'track' }, grow(h('span'), 'cat/' + l.name, Math.max(0.01, share))),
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
    const chart = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart new', role: 'img', 'aria-label': t('Received and spent in the last twelve months') },
      [0, 0.5, 1].map((k) => [svg('line', { class: 'grid', x1: left, x2: W, y1: y(nice * k), y2: y(nice * k) }), svg('text', { x: left - 6, y: y(nice * k) + 3.5, 'text-anchor': 'end' }, euroShort(nice * k))]).flat(),
      sum.months.map((x, i) => {
        const at = left + band * i + (band - wide * 2 - 2) / 2
        const bars = svg('g', { class: 'month-bars' + (i === 11 ? ' is-day' : ''), tabindex: '0', role: 'button', 'aria-label': D.month(x.month), onpointerenter: () => say(x), onfocus: () => say(x), onclick: () => go(x.month), onkeydown: (e) => { if (e.key === 'Enter') go(x.month) } },
          svg('rect', { x: left + band * i, y: 0, width: band, height: H, class: 'hit' }), column(at, x.in, 'in'), column(at + wide + 2, x.out, 'out'), svg('text', { x: left + band * (i + 0.5), y: H - 14, 'text-anchor': 'middle' }, D.fmt(x.month + '-01', { month: 'narrow' })))
        bars.style.setProperty('--i', i)
        return bars
      }))
    return section(t('Twelve months'), null, h('div', { class: 'legend' }, h('span', { class: 'in' }, t('Received')), h('span', { class: 'out' }, t('Spent'))), chart, note)
  }

  function accounts() {
    const open = rows('accounts').filter((a) => !a.closed || sum.balances[a.id])
    const kinds = Object.fromEntries(accountKinds())
    const loose = sum.balances[''] || 0
    return section(sum.day === D.today() ? t('Accounts') : t('Accounts on {day}', { day: D.short(sum.day) }), isParent() && h('button', { type: 'button', class: 'link', onclick: () => editAccount({}) }, t('New account')),
      h('div', { class: 'list' }, open.map((a) => h(isParent() ? 'button' : 'div', { type: isParent() ? 'button' : null, class: 'row', onclick: isParent() ? () => editAccount(a) : null }, h('span', { class: 'grow' }, h('b', {}, a.name), h('small', {}, a.closed ? t('Closed') : kinds[a.type])), h('span', { class: 'price' }, euro(sum.balances[a.id] ?? a.opening)))),
        loose !== 0 && h('div', { class: 'row' }, h('span', { class: 'grow' }, h('b', {}, t('Without an account'))), h('span', { class: 'price' }, euro(loose))),
        h('div', { class: 'row sum' }, h('span', { class: 'grow' }, t('Together')), h('span', { class: 'price' }, euro(sum.total)))))
  }

  function regular() {
    const l = rows('regular_payments')
    return section(t('Regular payments'), isParent() && h('button', { type: 'button', class: 'link', onclick: () => editRegular({}) }, t('New')),
      l.length ? h('div', { class: 'list' }, l.map((r) => h(isParent() ? 'button' : 'div', { type: isParent() ? 'button' : null, class: 'row' + (r.paused ? ' past' : ''), onclick: isParent() ? () => editRegular(r) : null }, h('span', { class: 'grow' }, h('b', {}, nameOf(r)), h('small', {}, r.paused ? t('Paused') : t('Next on {day}', { day: D.short(r.next_date) }))), amount(r)))) : h('p', { class: 'calm' }, t('Rent, insurance or salary can book themselves here.')))
  }

  function bookings() {
    const list = all.filter((b) => b.date <= D.today()) // later ones are under “Still to come”
    if (!list.length) return section(t('Bookings'), null, empty('wallet', t('No bookings in {month}', { month: D.month(month) }), isParent() ? t('Tap the plus to add the first one.') : null))
    return section(t('Bookings'), null, [...new Set(list.map((b) => b.date))].map((d) => [h('h3', { class: 'day-name' }, D.near(d)), h('div', { class: 'list' }, list.filter((b) => b.date === d).map((b) => h('div', { class: 'row' + (b.regular ? ' task' : '') + (b.checked ? ' checked' : '') },
      b.regular && h('button', { type: 'button', class: 'tick', role: 'checkbox', disabled: !isParent(), 'aria-checked': String(!!b.checked), 'aria-label': t('Seen at the bank: {title}', { title: nameOf(b) }), onclick: () => save('transactions', b.id, { checked: !b.checked }).then(get).then(draw).catch(fail) }, icon('check')),
      h(isParent() ? 'button' : 'div', { type: isParent() ? 'button' : null, class: 'grow', onclick: isParent() ? () => editBooking(b) : null }, h('b', {}, nameOf(b)), h('small', {}, [b.type === 'move' ? t('{a} to {b}', { a: byId('accounts', b.account)?.name, b: byId('accounts', b.to_account)?.name }) : b.title && byId('budget_categories', b.category)?.name, b.regular && (b.checked ? t('checked') : t('booked by itself'))].filter(Boolean).join(', '))), b.person && person(b.person) && face(person(b.person), 'small'), amount(b))))]),
      list.some((b) => b.regular) && h('p', { class: 'hint' }, t('Tick what books itself once you have seen it at the bank. It is only a mark for you.')))
  }

  await get()
  if (page.gone) return
  page.live(['accounts', 'budget_categories', 'regular_payments', 'people', 'kakeibo', 'hello'], draw)
  let busy = false
  page.live(['money', 'transactions'], async () => { if (busy) return; busy = true; try { await get(); if (!page.gone) draw() } catch {} busy = false })
}

const nameOf = (b) => b.title || (b.type === 'move' ? t('Transfer') : byId('budget_categories', b.category)?.name) || (b.type === 'in' ? t('Received') : t('Spent'))
const amount = (b) => h('span', { class: 'price ' + b.type }, (b.type === 'in' ? '+' : b.type === 'out' ? '−' : '') + euro(b.amount))

function moneyFields(b) {
  let type = b.type || 'out'
  const cat = {}, to = {}
  const cats = () => [['', t('No category')], ...rows('budget_categories').filter((c) => c.type === type).map((c) => [c.id, c.name])]
  const accounts = [...rows('accounts').filter((a) => !a.closed || a.id === b.account || a.id === b.to_account).map((a) => [a.id, a.name]), ['', t('No account')]]
  const flip = (v) => {
    type = v
    cat.part.el.hidden = v === 'move'
    to.part.el.hidden = v !== 'move'
    fill(cat.part.el.querySelector('select'), cats().map(([k, x]) => h('option', { value: k }, x)))
  }
  return [
    { name: 'type', type: 'pick', label: t('Kind'), options: [['out', t('Spent')], ['in', t('Received')], ...(accounts.length > 2 ? [['move', t('Transfer')]] : [])], changed: flip },
    { name: 'amount', type: 'money', label: t('Amount'), need: true, big: true, focus: !b.id },
    { name: 'title', label: t('What for?') },
    Object.assign(cat, { name: 'category', type: 'pick', menu: true, label: t('Category'), options: cats(), hidden: type === 'move' }),
    { name: 'account', type: 'pick', menu: true, label: t('Account'), options: accounts, half: true },
    Object.assign(to, { name: 'to_account', type: 'pick', menu: true, label: t('To account'), options: accounts.length > 2 ? [accounts[1], accounts[0], ...accounts.slice(2, -1)] : accounts, half: true, hidden: type !== 'move' })]
}

// The account used last is the best guess for the next booking.
export const lastAccount = () => { const id = keep('last-account'); return id === '' || rows('accounts').some((a) => a.id === id && !a.closed) ? id : rows('accounts').find((a) => !a.closed)?.id || '' }
const inCalendar = (b) => shows('calendar') && !b.event && { name: 'calendar', type: 'yes', label: t('Show in the calendar'), hint: t('As a whole-day event with the same dates. The two stay linked.') }
async function saveMoney(kind, id, { calendar, ...v }) {
  const made = await save(kind, id, v)
  keep('last-account', v.account)
  if (calendar) { await api('POST', `money/${kind}/${made.id}/event`); announce('calendar') }
  toast(t('Saved'))
}

export async function editBooking(b) {
  await need('accounts', 'budget_categories')
  month ||= D.today().slice(0, 7)
  form(b.id ? t('Edit booking') : t('New booking'), [...moneyFields(b), { name: 'date', type: 'date', label: t('Date'), need: true, half: true }, { name: 'person', type: 'people', one: true, label: t('Who') }, { name: 'notes', type: 'long', label: t('Notes') }, inCalendar(b)],
    { account: lastAccount(), date: month === D.today().slice(0, 7) ? D.today() : month + '-01', type: 'out', ...b }, { save: (v) => saveMoney('transactions', b.id, v), remove: b.id ? () => remove('transactions', b.id) : null })
}

function editRegular(r) {
  form(r.id ? t('Edit regular payment') : t('New regular payment'), [...moneyFields(r),
    { name: 'next_date', type: 'date', label: t('Next on'), need: true, half: true }, { name: 'repeat', type: 'pick', label: t('Every'), half: true, options: [['daily', t('Day')], ['weekly', t('Week')], ['monthly', t('Month')], ['yearly', t('Year')]], menu: true },
    { name: 'every', type: 'number', label: t('How many of these apart'), half: true, min: 1, max: 60, hint: t('3 with “Month” is every quarter.') }, { name: 'until', type: 'date', label: t('Until'), half: true }, r.id && { name: 'paused', type: 'yes', label: t('Paused') }, inCalendar(r)],
  { account: lastAccount(), next_date: D.today(), repeat: 'monthly', every: 1, type: 'out', ...r }, { save: (v) => saveMoney('regular_payments', r.id, v), remove: r.id ? () => remove('regular_payments', r.id) : null })
}

const accountKinds = () => [['current', t('Current account')], ['savings', t('Savings')], ['cash', t('Cash')], ['other', t('Other')]]
function editAccount(a) {
  form(a.id ? t('Edit account') : t('New account'), [{ name: 'name', label: t('Name'), need: true, focus: !a.id }, { name: 'type', type: 'pick', label: t('Kind'), menu: true, options: accountKinds() }, { name: 'opening', type: 'money', label: t('Known balance'), half: true }, { name: 'opened', type: 'date', label: t('At the start of'), half: true, need: true, hint: t('Only bookings from this day on change the balance.') }, a.id && { name: 'closed', type: 'yes', label: t('Closed') }], { opened: D.today(), ...a },
    { save: async (v) => { await save('accounts', a.id, v) }, remove: a.id ? async () => { if (!await ask(t('Delete “{title}”?', { title: a.name }), t('Its transfers are deleted. Income and spending stay in the budget, without an account.'), t('Delete'))) return false; await remove('accounts', a.id); await load('regular_payments', true); announce('money') } : null })
}

function categories() {
  sheet(t('Categories and limits'), (body, close) => {
    const edit = (c) => { close(); form(c.id ? t('Edit category') : t('New category'), [{ name: 'name', label: t('Name'), need: true, focus: !c.id }, { name: 'type', type: 'pick', label: t('For'), options: [['out', t('Spent')], ['in', t('Received')]] }, { name: 'month_limit', type: 'money', label: t('Limit for a month'), hint: t('Parents get a message at 80 % and when it is passed. Empty is no limit.') }, { name: 'area', type: 'pick', menu: true, label: t('Area in Kakeibo'), options: [['needs', t('Needs')], ['wants', t('Wants')], ['culture', t('Culture')], ['unexpected', t('Unexpected')]] }], c, { save: (v) => save('budget_categories', c.id, v), remove: c.id ? () => remove('budget_categories', c.id).then(() => load('regular_payments', true)) : null }) }
    body.append(h('div', { class: 'list' }, rows('budget_categories').slice().sort((a, b) => b.type.localeCompare(a.type) || a.name.localeCompare(b.name)).map((c) => h('button', { type: 'button', class: 'row', onclick: () => edit(c) }, h('span', { class: 'grow' }, h('b', {}, c.name), h('small', {}, c.type === 'in' ? t('Received') : t('Spent'))), c.month_limit > 0 && h('span', { class: 'price' }, euro(c.month_limit))))), h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'big', onclick: () => edit({}) }, t('New category'))))
  })
}
