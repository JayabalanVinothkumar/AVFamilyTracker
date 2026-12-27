import { h, fill, icon, rows, byId, need, load, save, remove, api, euro, state, labels, isParent } from './base.js'
import { t, tn, lang } from './texts.js'
import { redraw, tickOff, fly, party } from './motion.js'
import { pal } from './pal.js'
import { goodsPicture } from './dishes.js'
import { form, sheet, ask, toast, fail, empty, editLabels, undoable } from './ui.js'
import { products } from './products.js'
import { connected } from './connections.js'

// Every category knows its own words: what was put there before, and for the
// ones a family starts with a list of common products.
export const aisles = () => labels('shopping').map((l) => [l.id, l.name])
const fallback = () => aisles().slice(-1)[0]?.[0] || ''
let lookup = null, lookupFor = ''
function words() {
  if (lookupFor !== lang.code) {
    lookupFor = lang.code
    lookup = new Map()
    for (const code of new Set(['en', lang.code])) for (const [id, list] of Object.entries(products[code] || {})) for (const p of list.split(',')) lookup.set(p.trim().toLowerCase(), id)
  }
  return lookup
}
const single = (w) => w.replace(/oes$/, 'o').replace(/ies$/, 'y').replace(/(?<=..)(en|s)$/, '')
export function aisleFor(name) {
  const low = name.toLowerCase().trim()
  const exists = (id) => aisles().some(([k]) => k === id)
  const same = rows('shopping_items').findLast?.((i) => i.name.toLowerCase() === low && exists(i.aisle))
  if (same) return same.aisle
  const known = words(), tries = [low, ...low.split(/[\s,]+/).reverse()]
  for (const w of tries) for (const x of [w, single(w), w + 's', w + 'es']) if (known.has(x) && exists(known.get(x))) return known.get(x)
  for (const [w, id] of known) if (w.length > 4 && low.includes(single(w)) && exists(id)) return id // Vollmilch, Kirschtomaten
  return fallback()
}

const amountForm = /^(\d+(?:[.,]\d+)?\s*(?:kg|g|l|ml|x|×|packs?|cans?|bottles?|pieces?|Pck\.?|Dosen?|Flaschen?|Stück)?)\s+(.+)$/i
export function readItem(text) {
  const m = text.trim().match(amountForm)
  return m ? { amount: m[1].replace(/\s*[x×]$/i, ''), name: m[2] } : { amount: '', name: text.trim() }
}
/** One more or one less, in steps that suit the unit. Zero is no amount. */
export function changeAmount(text, by) {
  const m = (text || '').match(/^(\d+(?:[.,]\d+)?)(.*)$/)
  if (!m) return by > 0 ? (text ? '2 ' + text : '2') : text
  const n = +m[1].replace(',', '.'), step = /^\s*(g|ml)\b/i.test(m[2]) ? (n >= 1000 ? 250 : n > 100 || n === 100 && by > 0 ? 100 : 10) : 1
  const next = Math.round((n + by * step) * 100) / 100
  return next <= 0 ? '' : String(next) + m[2]
}

const known = 'shopping-list'
let current = localStorage.getItem(known) || ''

export default async function shopping(page) {
  await need('shopping_lists', 'shopping_items', 'labels')
  const bars = h('div', { class: 'cal-bars' }), area = h('div'), hints = h('div', { class: 'filter' })
  const input = h('input', { placeholder: t('Add, for example 2 kg potatoes'), 'aria-label': t('Add to the list'), enterkeyhint: 'done', maxlength: '300', autocomplete: 'off', oninput: () => suggest() })
  let shop = false
  const put = (text) => {
    const { name, amount } = readItem(text)
    if (!name || !list()) return
    const same = rows('shopping_items').find((i) => i.list === current && i.name.toLowerCase() === name.toLowerCase())
    if (same && same.done) save('shopping_items', same.id, { done: false, amount: amount || same.amount })
    else if (same) toast(t('{name} is on the list already.', { name: same.name }))
    else save('shopping_items', null, { list: current, name, amount, aisle: aisleFor(name) })
    input.value = ''
    suggest()
  }
  // What was bought before comes first, then common products.
  const suggest = () => {
    const { amount, name } = readItem(input.value), low = name.toLowerCase()
    if (low.length < 2) return fill(hints)
    const taken = new Set(rows('shopping_items').filter((i) => i.list === current && !i.done).map((i) => i.name.toLowerCase()))
    const pool = [...rows('shopping_items').map((i) => i.name), ...Object.values(products[lang.code] || products.en).flatMap((x) => x.split(',').map((p) => p.trim()))]
    const seen = new Set(), hit = (at) => pool.filter((p) => { const k = p.toLowerCase(); return (at ? k.startsWith(low) : k.includes(low)) && k !== low && !taken.has(k) && !seen.has(k) && seen.add(k) })
    fill(hints, [...hit(true), ...hit(false)].slice(0, 6).map((p) => h('button', { type: 'button', class: 'pill', onclick: () => { put((amount ? amount + ' ' : '') + p[0].toUpperCase() + p.slice(1)); input.focus() } }, icon('plus'), p[0].toUpperCase() + p.slice(1))))
  }
  const quick = h('form', { class: 'quick', onsubmit: (e) => { e.preventDefault(); put(input.value); input.focus() } }, input, h('button', { type: 'submit', class: 'round', 'aria-label': t('Add') }, icon('plus')))
  // Everything that is ticked lands in this basket.
  const basket = h('span', { class: 'basket', 'aria-hidden': 'true' }, icon('basket')), progress = h('div', {}), goes = h('div', { class: 'goes' }, progress, basket)
  page.stage.append(bars, quick, hints, goes)
  page.body.append(area)
  fill(page.actions, h('button', { type: 'button', class: 'today', onclick: () => { shop = !shop; draw() } }, t('In the shop')), h('button', { type: 'button', class: 'round', 'aria-label': t('Lists'), onclick: () => lists(page) }, icon('more')))
  const list = () => {
    if (!byId('shopping_lists', current)) current = (rows('shopping_lists').find((l) => !l.saved) || {}).id || ''
    return byId('shopping_lists', current)
  }
  let screen = null
  const awake = async () => { try { screen = shop ? await navigator.wakeLock?.request('screen') : (await screen?.release(), null) } catch {} }
  page.cleanup(() => { shop = false; awake() })

  function count(items, done) {
    goes.hidden = !items.length
    if (goes.hidden) return
    const n = Math.min(items.length, 24), on = Math.round((done.length * n) / items.length)
    let dashes = progress.querySelector('.dashes')
    if (dashes?.childElementCount !== n) fill(progress, h('b', {}), dashes = h('div', { class: 'dashes', role: 'progressbar', 'aria-valuemin': '0', 'aria-label': t('In the basket') }, Array.from({ length: n }, () => h('i'))))
    progress.firstChild.textContent = t('{a} of {b} in the basket', { a: done.length, b: items.length })
    dashes.setAttribute('aria-valuemax', String(items.length)); dashes.setAttribute('aria-valuenow', String(done.length))
    ;[...dashes.children].forEach((d, i) => d.classList.toggle('on', i < on))
  }
  const draw = () => redraw(area, paint)
  function paint() {
    const l = list()
    document.getElementById('main').classList.toggle('in-shop', shop)
    if (!!screen !== shop) awake()
    page.actions.firstChild.textContent = shop ? t('Finish') : t('In the shop')
    const open = rows('shopping_lists').filter((x) => !x.saved)
    fill(bars, open.length > 1 && h('div', { class: 'filter' }, open.map((x) => h('button', { type: 'button', class: 'pill', 'aria-pressed': String(x.id === current), onclick: () => { current = x.id; localStorage.setItem(known, x.id); draw() } }, x.name, h('small', {}, String(rows('shopping_items').filter((i) => i.list === x.id && !i.done).length))))))
    quick.hidden = hints.hidden = !l || shop
    goes.hidden = !l
    if (!l) return fill(area, empty('cart', t('No list yet'), t('Make a list, for example for groceries.'), h('button', { type: 'button', class: 'big', onclick: () => editList() }, t('New list'))))
    const items = rows('shopping_items').filter((i) => i.list === current)
    const left = items.filter((i) => !i.done), done = items.filter((i) => i.done)
    count(items, done)
    const sum = (x) => x.reduce((s, i) => s + (i.price || 0), 0)
    const groups = (from) => { const all = aisles(), home = (i) => (all.some(([a]) => a === i.aisle) ? i.aisle : i.aisle ? fallback() : aisleFor(i.name)); return all.map(([k, name]) => { const g = from.filter((i) => home(i) === k).sort((a, b) => !!a.done - !!b.done); return g.length ? h('section', { class: 'part aisle', 'data-key': k }, h('h3', { class: 'day-name' }, name), h('div', { class: 'list' }, g.map(itemRow))) : null }) }
    fill(area, !items.length ? empty('cart', t('The list is empty'), t('Write what you need above. Amounts are understood too.')) : [
      !shop && h('p', { class: 'calm' }, tn(left.length, '{n} thing to buy', '{n} things to buy')),
      shop ? groups(items) : groups(left),
      !left.length && h('div', { class: 'all-done' }, pal('cheer'), h('b', {}, t('Everything is in the basket.'))),
      sum(items) > 0 && h('p', { class: 'total' }, t('Still to pay about {a}, in the basket {b}', { a: euro(sum(left)), b: euro(sum(done)) })),
      done.length ? h('section', { class: 'part', 'data-key': 'basket' }, h('div', { class: 'part-head' }, h('h2', {}, shop ? '' : t('In the basket')), h('button', { type: 'button', class: 'link', onclick: clear }, t('Clear {n}', { n: done.length }))), !shop && h('div', { class: 'list' }, done.map(itemRow))) : null])
  }
  const clear = async () => {
    if (state.offline) return toast(t('No connection. Try again when you are online.'))
    try { await api('POST', `shopping/${current}/clear`); await load('shopping_items', true); draw() } catch (e) { fail(e) }
  }
  const toBasket = (i, row) => {
    const done = () => save('shopping_items', i.id, { done: !i.done })
    if (i.done) return done()
    const tick = row.querySelector('.tick'), last = rows('shopping_items').filter((x) => x.list === i.list && !x.done).length === 1
    if (!tick.dataset.busy) fly(tick.querySelector('.food') || tick.querySelector('.icon'), basket, () => last && party(basket))
    tickOff(tick, done)
  }
  const itemRow = (i) => { const pic = goodsPicture(i.name); return h('div', { class: 'row task buy' + (i.done ? ' done' : ''), 'data-key': i.id },
    h('button', { type: 'button', class: 'tick' + (pic ? ' pictured' : ''), role: 'checkbox', 'aria-checked': String(!!i.done), 'aria-label': t('In the basket: {name}', i), onclick: (e) => toBasket(i, e.currentTarget.parentElement) }, pic && h('span', { class: 'food' }, h('img', { src: pic, alt: '', loading: 'lazy' })), icon('check')),
    h('button', { type: 'button', class: 'grow', onclick: (e) => (shop ? toBasket(i, e.currentTarget.parentElement) : editItem(i)) }, h('b', {}, i.name), (i.notes || i.price > 0) && h('small', {}, [i.notes, i.price > 0 && euro(i.price)].filter(Boolean).join(', '))),
    !shop && i.done && connected('homebox') && h('button', { type: 'button', class: 'round', 'aria-label': t('Add {name} to the inventory', i), title: t('Add to the inventory'), onclick: async () => { try { await api('POST', 'inventory', { name: i.name, quantity: parseFloat(i.amount) || 1 }); toast(t('{name} is in Homebox now.', i)) } catch (e) { fail(e) } } }, icon('pantry')),
    shop || i.done ? i.amount && h('span', { class: 'amount-tag' }, i.amount)
      : h('span', { class: 'count-up' }, i.amount && h('button', { type: 'button', 'aria-label': t('Less of {name}', i), onclick: () => save('shopping_items', i.id, { amount: changeAmount(i.amount, -1) }) }, '−'), i.amount && h('span', {}, i.amount), h('button', { type: 'button', 'aria-label': t('More of {name}', i), onclick: () => save('shopping_items', i.id, { amount: changeAmount(i.amount, 1) }) }, '+'))) }
  page.live(['shopping_items', 'shopping_lists', 'labels'], draw)
  page.add = () => input.focus()
}

function editItem(i) {
  form(t('Edit item'), [
    { name: 'name', label: t('Item'), need: true }, { name: 'amount', label: t('Amount'), half: true }, { name: 'price', type: 'money', label: t('Price'), half: true },
    { name: 'aisle', type: 'pick', label: t('Category'), menu: true, options: aisles() }, { name: 'list', type: 'pick', label: t('List'), menu: true, options: rows('shopping_lists').map((l) => [l.id, l.name]) }, { name: 'notes', label: t('Note') }],
  { ...i, aisle: aisles().some(([k]) => k === i.aisle) ? i.aisle : fallback() }, { label: t('Save item'), save: (v) => save('shopping_items', i.id, { ...v, amount: /^0+([.,]0+)?$/.test(v.amount) ? '' : v.amount }), remove: () => undoable('shopping_items', i) })
}

function editList(l = {}) {
  form(l.id ? t('Rename the list') : t('New list'), [{ name: 'name', label: t('Name'), need: true, focus: true, placeholder: t('For example Groceries') }], l, {
    save: async (v) => { const made = await save('shopping_lists', l.id, v); if (!l.id) { current = made.id; localStorage.setItem(known, current); load('shopping_lists', true) } },
    remove: l.id ? async () => { if (!await ask(t('Delete the list “{name}”?', l), t('Everything on it is deleted too.'), t('Delete'))) return false; await remove('shopping_lists', l.id); await load('shopping_items', true) } : null })
}

/** Lets someone choose from a list with ticks; done gets the chosen ones. */
export function pickItems(title, items, label, done, extra) {
  sheet(title, (body, close) => {
    const boxes = items.map((i) => ({ i, el: h('input', { type: 'checkbox', checked: i.on !== false }) }))
    const button = h('button', { type: 'submit', class: 'big' })
    const count = () => { const n = boxes.filter((b) => b.el.checked).length; button.textContent = n ? label(n) : t('Nothing chosen'); button.disabled = !n }
    const all = (v) => { boxes.forEach((b) => { b.el.checked = v }); count() }
    count()
    body.append(h('form', { onchange: count, onsubmit: async (e) => { e.preventDefault(); button.disabled = true; try { await done(boxes.filter((b) => b.el.checked).map((b) => b.i)); close() } catch (err) { button.disabled = false; fail(err) } } },
      extra, h('div', { class: 'pick-all' }, h('button', { type: 'button', class: 'link', onclick: () => all(true) }, t('All')), h('button', { type: 'button', class: 'link', onclick: () => all(false) }, t('None'))),
      h('div', { class: 'list' }, boxes.map(({ i, el }) => h('label', { class: 'row check' }, el, h('span', { class: 'grow' }, h('b', {}, i.label), i.detail && h('small', {}, i.detail))))), h('div', { class: 'buttons sticky' }, button)))
  })
}

function lists(page) {
  const l = byId('shopping_lists', current)
  sheet(t('Lists'), (body, close) => {
    const saved = rows('shopping_lists').filter((x) => x.saved)
    const act = (name, label, detail, run) => h('button', { type: 'button', class: 'choice', onclick: async () => { close(); try { await run() } catch (e) { fail(e) } } }, icon(name), h('span', {}, h('b', {}, label), detail && h('small', {}, detail)))
    const here = rows('shopping_items').filter((i) => i.list === current)
    body.append(h('div', { class: 'choices' },
      act('plus', t('New list'), null, () => editList()),
      l && act('note', t('Rename or delete “{name}”', l), null, () => editList(l)),
      l && here.length > 0 && act('save', t('Save this list to reuse'), t('Good for a weekly shop or a holiday.'), () => {
        const name = h('input', { id: 'reuse', maxlength: '100', required: true })
        pickItems(t('Save this list to reuse'), here.map((i) => ({ id: i.id, label: [i.amount, i.name].filter(Boolean).join(' ') })), (n) => tn(n, 'Save {n} item', 'Save {n} items'), async (chosen) => {
          if (!name.value.trim()) { name.focus(); throw new Error(t('Give the list a name.')) }
          await api('POST', `shopping/${l.id}/copy`, { name: name.value.trim(), items: chosen.map((x) => x.id) })
          await Promise.all([load('shopping_lists', true), load('shopping_items', true)])
          toast(t('Saved'))
        }, h('div', { class: 'field' }, h('label', { for: 'reuse' }, t('Name')), name))
      }),
      isParent() && act('gear', t('Categories'), t('Add, rename and sort them like your shop'), () => editLabels('shopping', t('Categories')))))
    if (saved.length) body.append(h('h3', { class: 'day-name' }, t('Saved lists')), h('div', { class: 'choices' }, saved.map((s) => h('div', { class: 'choice-pair' },
      act('cart', s.name, tn(rows('shopping_items').filter((i) => i.list === s.id).length, 'Add {n} item', 'Add {n} items'), async () => { if (!l) return; const r = await api('POST', `shopping/${s.id}/copy`, { to: l.id }); await load('shopping_items', true); if (!page.gone) toast(tn(r.added, '{n} item added', '{n} items added')) }),
      h('button', { type: 'button', class: 'round', 'aria-label': t('Edit {name}', s), onclick: () => { close(); current = s.id; editList(s) } }, icon('note'))))))
  })
}

/** The items of the list where new things go. */
export function currentItems() {
  let to = byId('shopping_lists', current)
  if (!to || to.saved) to = rows('shopping_lists').find((l) => !l.saved)
  return to ? rows('shopping_items').filter((i) => i.list === to.id) : []
}
/** Puts ingredients on the current list. */
export async function addToList(names, join = true, quiet = false) {
  await need('shopping_lists', 'shopping_items', 'labels')
  let to = byId('shopping_lists', current)
  if (!to || to.saved) to = rows('shopping_lists').find((l) => !l.saved) || await save('shopping_lists', null, { name: t('Groceries') })
  for (const { name, amount } of names) {
    const same = rows('shopping_items').find((i) => i.list === to.id && !i.done && i.name.toLowerCase() === name.toLowerCase())
    if (!same) await save('shopping_items', null, { list: to.id, name, amount: amount || '', aisle: aisleFor(name) })
    else if (join && amount && amount !== same.amount) await save('shopping_items', same.id, { amount: [same.amount, amount].filter(Boolean).join(' + ') })
  }
  if (!quiet) toast(t('Added to “{name}”', to))
}
