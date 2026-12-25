import { h, fill, icon, rows, byId, need, load, save, remove, api, euro, state } from './base.js'
import { t, tn } from './texts.js'
import { form, sheet, ask, toast, fail, empty } from './ui.js'

// In the order most shops are laid out.
export const aisles = () => [['produce', t('Fruit and vegetables')], ['bakery', t('Bread')], ['dairy', t('Milk, eggs, cheese')], ['meat', t('Meat and fish')], ['frozen', t('Frozen')], ['dry', t('Rice, pasta, tins')], ['spices', t('Spices and sauces')], ['snacks', t('Snacks and sweets')], ['drinks', t('Drinks')], ['care', t('Bathroom and health')], ['home', t('Cleaning and home')], ['kids', t('Baby and children')], ['', t('Other')]]
const words = {
  produce: 'apple banana tomato potato onion garlic ginger carrot salad lettuce cucumber lemon lime orange berry berries grape mango avocado spinach broccoli cauliflower pepper chilli mushroom coriander parsley basil mint okra aubergine courgette bean beans beetroot cabbage corn fruit vegetable pear melon leek radish celery pumpkin pineapple kiwi',
  bakery: 'bread roll rolls toast bun buns baguette croissant pretzel naan wrap tortilla', dairy: 'milk egg eggs cheese butter yoghurt yogurt cream quark paneer curd ghee mozzarella feta skyr',
  meat: 'chicken beef pork fish salmon tuna mince sausage ham bacon lamb prawn prawns shrimp turkey mutton', frozen: 'frozen ice-cream pizza', dry: 'rice pasta noodle noodles flour sugar lentil lentils dal chickpeas cereal oats muesli oil vinegar tin tins honey jam peanut semolina couscous quinoa',
  spices: 'salt spice spices turmeric cumin masala cinnamon ketchup mustard mayonnaise soy sauce curry cardamom clove cloves', snacks: 'chocolate crisps chips biscuit biscuits cookie cookies nuts sweets gum cake', drinks: 'water juice coffee tea beer wine cola lemonade soda',
  care: 'shampoo soap toothpaste toothbrush deodorant tissue tissues razor plaster sunscreen cream-hand toilet', home: 'detergent sponge foil bin bags bulb battery batteries cleaner candle napkins', kids: 'nappies diapers wipes formula',
}
const lookup = new Map(Object.entries(words).flatMap(([k, v]) => v.split(' ').map((w) => [w, k])))
export function aisleFor(name) {
  const same = rows('shopping_items').findLast?.((i) => i.name.toLowerCase() === name.toLowerCase() && i.aisle)
  if (same) return same.aisle
  if (/toilet paper|kitchen roll/i.test(name)) return 'home'
  if (/^frozen/i.test(name)) return 'frozen'
  for (const w of name.toLowerCase().split(/[\s,]+/).reverse()) {
    const hit = lookup.get(w) || lookup.get(w.replace(/(oe)?s$/, (m) => (m === 'oes' ? 'o' : '')))
    if (hit) return hit
  }
  return ''
}

const amountForm = /^(\d+(?:[.,]\d+)?\s*(?:kg|g|l|ml|x|×|packs?|cans?|bottles?|pieces?)?)\s+(.+)$/i
export function readItem(text) {
  const m = text.trim().match(amountForm)
  return m ? { amount: m[1].replace(/\s*[x×]$/i, ''), name: m[2] } : { amount: '', name: text.trim() }
}

const known = 'shopping-list'
let current = localStorage.getItem(known) || ''

export default async function shopping(page) {
  await need('shopping_lists', 'shopping_items')
  const bars = h('div', { class: 'cal-bars' }), area = h('div'), foot = h('div')
  const input = h('input', { placeholder: t('Add, for example 2 kg potatoes'), 'aria-label': t('Add to the list'), enterkeyhint: 'done', maxlength: '300', list: 'bought-before', autocomplete: 'off' })
  const before = h('datalist', { id: 'bought-before' })
  let shop = false
  const quick = h('form', { class: 'quick', onsubmit: (e) => {
    e.preventDefault()
    const { name, amount } = readItem(input.value)
    if (!name || !list()) return
    const same = rows('shopping_items').find((i) => i.list === current && i.name.toLowerCase() === name.toLowerCase())
    if (same && same.done) save('shopping_items', same.id, { done: false, amount: amount || same.amount })
    else if (same) toast(t('{name} is on the list already.', { name: same.name }))
    else save('shopping_items', null, { list: current, name, amount, aisle: aisleFor(name) })
    input.value = ''
    input.focus()
  } }, input, before, h('button', { type: 'submit', class: 'round', 'aria-label': t('Add') }, icon('plus')))
  page.body.append(bars, quick, area, foot)
  fill(page.actions, h('button', { type: 'button', class: 'today', onclick: () => { shop = !shop; draw() } }, t('In the shop')), h('button', { type: 'button', class: 'round', 'aria-label': t('Lists'), onclick: () => lists(page) }, icon('more')))
  const list = () => {
    if (!byId('shopping_lists', current)) current = (rows('shopping_lists').find((l) => !l.saved) || {}).id || ''
    return byId('shopping_lists', current)
  }
  let screen = null
  const awake = async () => { try { screen = shop ? await navigator.wakeLock?.request('screen') : (await screen?.release(), null) } catch {} }
  page.cleanup(() => { shop = false; awake() })

  function draw() {
    const l = list()
    document.getElementById('main').classList.toggle('in-shop', shop)
    if (!!screen !== shop) awake()
    page.actions.firstChild.textContent = shop ? t('Finish') : t('In the shop')
    const open = rows('shopping_lists').filter((x) => !x.saved)
    fill(bars, open.length > 1 && h('div', { class: 'filter' }, open.map((x) => h('button', { type: 'button', class: 'pill', 'aria-pressed': String(x.id === current), onclick: () => { current = x.id; localStorage.setItem(known, x.id); draw() } }, x.name, h('small', {}, String(rows('shopping_items').filter((i) => i.list === x.id && !i.done).length))))))
    quick.hidden = !l || shop
    if (!l) return fill(area, empty('cart', t('No list yet'), t('Make a list, for example for groceries.'), h('button', { type: 'button', class: 'big', onclick: () => editList() }, t('New list'))))
    const seen = new Set()
    fill(before, rows('shopping_items').filter((i) => { const k = i.name.toLowerCase(); return !seen.has(k) && seen.add(k) }).slice(0, 200).map((i) => h('option', { value: i.name })))
    const items = rows('shopping_items').filter((i) => i.list === current)
    const left = items.filter((i) => !i.done), done = items.filter((i) => i.done)
    const total = left.reduce((s, i) => s + (i.price || 0), 0)
    const inCart = done.reduce((s, i) => s + (i.price || 0), 0)
    fill(area, !items.length ? empty('cart', t('The list is empty'), t('Write what you need above. Amounts are understood too.')) : [
      left.length ? aisles().map(([k, name]) => { const g = left.filter((i) => (aisles().some(([a]) => a === i.aisle) ? i.aisle : '') === k); return g.length ? h('section', { class: 'part aisle' }, h('h3', { class: 'day-name' }, name), h('div', { class: 'list' }, g.map(itemRow))) : null }) : h('p', { class: 'calm' }, t('Everything is in the basket.')),
      total + inCart > 0 && h('p', { class: 'total' }, t('Still to pay about {a}, in the basket {b}', { a: euro(total), b: euro(inCart) })),
      done.length ? h('section', { class: 'part' }, h('div', { class: 'part-head' }, h('h2', {}, t('In the basket')), h('button', { type: 'button', class: 'link', onclick: clear }, t('Clear {n}', { n: done.length }))), h('div', { class: 'list' }, done.map(itemRow))) : null])
  }
  const clear = async () => {
    if (state.offline) return toast(t('No connection. Try again when you are online.'))
    try { await api('POST', `shopping/${current}/clear`); await load('shopping_items', true); draw() } catch (e) { fail(e) }
  }
  const itemRow = (i) => h('div', { class: 'row task buy' + (i.done ? ' done' : '') },
    h('button', { type: 'button', class: 'tick', role: 'checkbox', 'aria-checked': String(!!i.done), 'aria-label': t('In the basket: {name}', i), onclick: () => save('shopping_items', i.id, { done: !i.done }) }, icon('check')),
    h('button', { type: 'button', class: 'grow', onclick: () => (shop ? save('shopping_items', i.id, { done: !i.done }) : editItem(i)) }, h('b', {}, i.name), i.notes && h('small', {}, i.notes)),
    i.amount && h('span', { class: 'amount-tag' }, i.amount), i.price > 0 && h('span', { class: 'price' }, euro(i.price)))
  page.live(['shopping_items', 'shopping_lists'], draw)
}

function editItem(i) {
  form(t('Edit item'), [
    { name: 'name', label: t('Item'), need: true }, { name: 'amount', label: t('Amount'), half: true }, { name: 'price', type: 'money', label: t('Price'), half: true },
    { name: 'aisle', type: 'pick', label: t('Aisle'), menu: true, options: aisles() }, { name: 'list', type: 'pick', label: t('List'), menu: true, options: rows('shopping_lists').map((l) => [l.id, l.name]) }, { name: 'notes', label: t('Note') }],
  i, { save: (v) => save('shopping_items', i.id, v), remove: () => remove('shopping_items', i.id) })
}

function editList(l = {}) {
  form(l.id ? t('Rename the list') : t('New list'), [{ name: 'name', label: t('Name'), need: true, focus: true, placeholder: t('For example Groceries') }], l, {
    save: async (v) => { const made = await save('shopping_lists', l.id, v); if (!l.id) { current = made.id; localStorage.setItem(known, current); announceLists() } },
    remove: l.id ? async () => { if (!await ask(t('Delete the list “{name}”?', l), t('Everything on it is deleted too.'), t('Delete'))) return false; await remove('shopping_lists', l.id); await load('shopping_items', true) } : null })
}
const announceLists = () => load('shopping_lists', true)

function lists(page) {
  const l = byId('shopping_lists', current)
  sheet(t('Lists'), (body, close) => {
    const saved = rows('shopping_lists').filter((x) => x.saved)
    const act = (name, label, detail, run) => h('button', { type: 'button', class: 'choice', onclick: async () => { close(); try { await run() } catch (e) { fail(e) } } }, icon(name), h('span', {}, h('b', {}, label), detail && h('small', {}, detail)))
    body.append(h('div', { class: 'choices' },
      act('plus', t('New list'), null, () => editList()),
      l && act('note', t('Rename or delete “{name}”', l), null, () => editList(l)),
      l && act('save', t('Save this list to reuse'), t('Good for a weekly shop or a holiday.'), () => form(t('Save this list to reuse'), [{ name: 'name', label: t('Name'), need: true, focus: true }], {}, { save: async (v) => { await api('POST', `shopping/${l.id}/copy`, v); await Promise.all([load('shopping_lists', true), load('shopping_items', true)]); toast(t('Saved')) } }))))
    if (saved.length) body.append(h('h3', { class: 'day-name' }, t('Saved lists')), h('div', { class: 'choices' }, saved.map((s) => h('div', { class: 'choice-pair' },
      act('cart', s.name, tn(rows('shopping_items').filter((i) => i.list === s.id).length, 'Add {n} item', 'Add {n} items'), async () => { if (!l) return; const r = await api('POST', `shopping/${s.id}/copy`, { to: l.id }); await load('shopping_items', true); if (!page.gone) toast(tn(r.added, '{n} item added', '{n} items added')) }),
      h('button', { type: 'button', class: 'round', 'aria-label': t('Edit {name}', s), onclick: () => { close(); current = s.id; editList(s) } }, icon('note'))))))
  })
}

/** Puts ingredients on the current list. */
export async function addToList(names) {
  await need('shopping_lists', 'shopping_items')
  let to = byId('shopping_lists', current)
  if (!to || to.saved) to = rows('shopping_lists').find((l) => !l.saved) || await save('shopping_lists', null, { name: t('Groceries') })
  for (const { name, amount } of names) {
    const same = rows('shopping_items').find((i) => i.list === to.id && !i.done && i.name.toLowerCase() === name.toLowerCase())
    if (same) await save('shopping_items', same.id, { amount: [same.amount, amount].filter(Boolean).join(' + ') })
    else await save('shopping_items', null, { list: to.id, name, amount: amount || '', aisle: aisleFor(name) })
  }
  toast(t('Added to “{name}”', to))
}
