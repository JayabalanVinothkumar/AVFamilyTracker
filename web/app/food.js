import { h, fill, icon, D, rows, byId, need, save, remove } from './base.js'
import { t, tn } from './texts.js'
import { form, sheet, toast, fail, empty, section, segments, partText, niceAmount } from './ui.js'
import { addToList } from './shopping.js'

export const slots = () => [['breakfast', t('Breakfast')], ['lunch', t('Lunch')], ['snack', t('Snack')], ['dinner', t('Dinner')]]
const same = (a, b) => a.toLowerCase().trim().replace(/(es|s)$/, '') === b.toLowerCase().trim().replace(/(es|s)$/, '')
const atHome = (name) => rows('pantry').some((p) => same(p.name, name) || same(p.name, name.split(',')[0]))
const scaled = (r, serves) => (r.ingredients || []).map((p) => ({ ...p, amount: p.amount && serves && r.serves ? (p.amount * serves) / r.serves : p.amount }))

// Adds up equal ingredients of several recipes.
function together(list) {
  const out = []
  for (const p of list) {
    const had = out.find((o) => same(o.name, p.name) && (o.unit || '') === (p.unit || '') && !!o.amount === !!p.amount)
    if (had && p.amount) had.amount += p.amount
    else if (!had) out.push({ ...p })
  }
  return out
}

function buy(title, parts) {
  const list = together(parts)
  if (!list.length) return toast(t('There are no ingredients to buy.'))
  sheet(title, (body, close) => {
    const boxes = list.map((p) => { const home = atHome(p.name); return { p, home, el: h('input', { type: 'checkbox', checked: !home }) } })
    const button = h('button', { type: 'submit', class: 'big' })
    const count = () => { const n = boxes.filter((b) => b.el.checked).length; button.textContent = n ? tn(n, 'Add {n} thing to the list', 'Add {n} things to the list') : t('Nothing chosen'); button.disabled = !n }
    count()
    body.append(h('form', { onchange: count, onsubmit: async (e) => { e.preventDefault(); button.disabled = true; try { await addToList(boxes.filter((b) => b.el.checked).map(({ p }) => ({ name: p.name, amount: [niceAmount(p.amount), p.unit].filter(Boolean).join(' ') }))); close() } catch (err) { button.disabled = false; fail(err) } } },
      h('div', { class: 'list' }, boxes.map(({ p, home, el }) => h('label', { class: 'row check' }, el, h('span', { class: 'grow' }, h('b', {}, partText(p)), home && h('small', {}, t('In the pantry')))))), h('div', { class: 'buttons' }, button)))
  })
}

// ---- Week of meals ----

let from = D.monday(D.today())
export async function meals(page) {
  await need('meals', 'recipes', 'pantry')
  const area = h('div', { class: 'meal-week' })
  page.body.append(area)
  const move = (n) => { from = D.add(from, n); draw() }
  fill(page.actions, h('button', { type: 'button', class: 'round', 'aria-label': t('Earlier'), onclick: () => move(-7) }, icon('left')), h('button', { type: 'button', class: 'round', 'aria-label': t('Later'), onclick: () => move(7) }, icon('right')))
  const ofWeek = () => rows('meals').filter((m) => m.date >= from && m.date <= D.add(from, 6))
  page.plus(t('Plan a meal'), () => editMeal({ date: D.today() >= from && D.today() <= D.add(from, 6) ? D.today() : from }))
  const shop = h('button', { type: 'button', class: 'big wide-button', onclick: () => buy(t('Shopping for this week'), ofWeek().filter((m) => m.date >= D.today() || from > D.today()).flatMap((m) => { const r = byId('recipes', m.recipe); return r ? scaled(r, m.serves) : [] })) }, icon('cart'), t('Put missing ingredients on the list'))
  page.body.append(shop)
  function draw() {
    page.title.textContent = from === D.monday(D.today()) ? t('Meals this week') : `${D.short(from)} – ${D.short(D.add(from, 6))}`
    const week = ofWeek()
    shop.hidden = !week.some((m) => m.recipe)
    fill(area, [0, 1, 2, 3, 4, 5, 6].map((n) => {
      const d = D.add(from, n), list = week.filter((m) => m.date === d).sort((a, b) => slots().findIndex(([k]) => k === a.slot) - slots().findIndex(([k]) => k === b.slot))
      return h('section', { class: 'meal-day' + (d === D.today() ? ' is-today' : '') }, h('h3', {}, D.fmt(d, { weekday: 'long' }), h('small', {}, D.fmt(d, { day: 'numeric', month: 'short' }))),
        h('div', { class: 'list' }, list.map((m) => { const r = byId('recipes', m.recipe); return h('div', { class: 'row' }, r?.picture ? h('img', { class: 'thumb', src: '/api/pictures/' + r.picture, alt: '' }) : null, h('button', { type: 'button', class: 'grow', onclick: () => editMeal(m) }, h('small', {}, slots().find(([k]) => k === m.slot)[1]), h('b', {}, m.title), m.notes && h('small', {}, m.notes)), r && h('button', { type: 'button', class: 'round', 'aria-label': t('Open the recipe'), onclick: () => showRecipe(r, m.serves) }, icon('recipe'))) }),
          h('button', { type: 'button', class: 'row add', onclick: () => editMeal({ date: d }) }, icon('plus'), t('Add'))))
    }))
  }
  page.live(['meals', 'recipes', 'pantry'], draw)
}

function editMeal(m) {
  const names = rows('recipes')
  form(m.id ? t('Edit meal') : t('Plan a meal'), [
    { name: 'title', label: t('What is there to eat?'), need: true, focus: !m.id, list: names.map((r) => r.title), hint: names.length ? t('Pick one of your recipes or write anything.') : null },
    { name: 'slot', type: 'pick', label: t('Meal'), options: slots() }, { name: 'date', type: 'date', label: t('Day'), need: true, half: true }, { name: 'serves', type: 'number', label: t('For how many people'), half: true, max: 99 }, { name: 'notes', label: t('Note') }],
  { slot: 'dinner', serves: rows('people').length, ...m }, {
    save: (v) => { const r = names.find((x) => x.title.toLowerCase() === v.title.toLowerCase()); return save('meals', m.id, { ...v, recipe: r ? r.id : '' }) },
    remove: m.id ? () => remove('meals', m.id) : null })
}

// ---- Recipes ----

export async function recipes(page) {
  await need('recipes', 'pantry')
  let find = ''
  const area = h('div')
  const input = h('input', { type: 'search', placeholder: t('Find a recipe or an ingredient'), 'aria-label': t('Find a recipe or an ingredient'), oninput: () => { find = input.value.toLowerCase(); draw() } })
  page.body.append(h('div', { class: 'quick' }, input), area)
  page.plus(t('New recipe'), () => editRecipe({}))
  function draw() {
    const list = rows('recipes').filter((r) => !find || [r.title, ...r.tags, ...r.ingredients.map((p) => p.name)].some((x) => x.toLowerCase().includes(find))).sort((a, b) => b.favourite - a.favourite || a.title.localeCompare(b.title))
    fill(area, list.length ? h('div', { class: 'recipes' }, list.map((r) => h('button', { type: 'button', class: 'recipe', onclick: () => showRecipe(r) }, r.picture ? h('img', { src: '/api/pictures/' + r.picture, alt: '', loading: 'lazy' }) : h('span', { class: 'no-picture' }, icon('meals')), h('b', {}, r.title, r.favourite && icon('star', 'on')), h('small', {}, [r.prep + r.cook > 0 && t('{n} minutes', { n: r.prep + r.cook }), ...r.tags].filter(Boolean).join(', '))))) : empty('recipe', find ? t('Nothing found') : t('No recipes yet'), find ? null : t('Add a favourite, then plan it into the week.')))
  }
  page.live(['recipes'], draw)
}

export function showRecipe(r, serves) {
  let n = serves || r.serves || 0
  sheet(r.title, (body, close) => {
    const parts = h('ul', { class: 'ingredients' })
    const draw = () => fill(parts, scaled(r, n).map((p) => h('li', {}, h('span', {}, [niceAmount(p.amount), p.unit].filter(Boolean).join(' ')), h('b', {}, p.name))))
    draw()
    const people = h('span', {}, tn(n, 'For {n} person', 'For {n} people'))
    const step = (k) => { n = Math.max(1, n + k); people.textContent = tn(n, 'For {n} person', 'For {n} people'); draw() }
    const steps = (r.steps || '').split(/\n+/).map((s) => s.replace(/^\d+[.)]\s*/, '').trim()).filter(Boolean)
    body.append(...[r.picture && h('img', { class: 'hero', src: '/api/pictures/' + r.picture, alt: '' }),
      (r.prep || r.cook) > 0 && h('p', { class: 'fact' }, icon('clock'), [r.prep > 0 && t('{n} minutes to prepare', { n: r.prep }), r.cook > 0 && t('{n} minutes to cook', { n: r.cook })].filter(Boolean).join(', ')),
      r.serves > 0 && h('div', { class: 'stepper' }, h('button', { type: 'button', class: 'round', 'aria-label': t('Fewer people'), onclick: () => step(-1) }, '−'), people, h('button', { type: 'button', class: 'round', 'aria-label': t('More people'), onclick: () => step(1) }, '+')),
      r.ingredients.length > 0 && parts, steps.length > 0 && h('ol', { class: 'steps' }, steps.map((s) => h('li', {}, s))), r.notes && h('p', { class: 'notes' }, r.notes), r.link && h('a', { class: 'fact', href: r.link, target: '_blank', rel: 'noopener noreferrer' }, icon('link'), new URL(r.link).hostname),
      h('div', { class: 'buttons' }, r.ingredients.length > 0 && h('button', { type: 'button', class: 'big', onclick: () => { close(); buy(t('What is missing?'), scaled(r, n)) } }, icon('cart'), t('Buy ingredients')), h('button', { type: 'button', class: 'big quiet', onclick: () => { close(); need('meals').then(() => editMeal({ date: D.today(), title: r.title, serves: n })) } }, icon('meals'), t('Plan')), h('button', { type: 'button', class: 'big quiet', onclick: () => { close(); editRecipe(r) } }, t('Edit')))].filter(Boolean))
  })
}

function editRecipe(r) {
  form(r.id ? t('Edit recipe') : t('New recipe'), [
    { name: 'title', label: t('Name'), need: true, focus: !r.id }, { name: 'picture', type: 'picture' },
    { name: 'serves', type: 'number', label: t('For how many people'), max: 99 }, { name: 'prep', type: 'number', label: t('Minutes to prepare'), half: true, max: 6000 }, { name: 'cook', type: 'number', label: t('Minutes to cook'), half: true, max: 6000 },
    { name: 'ingredients', type: 'parts', label: t('Ingredients, one on each line'), placeholder: '200 g flour\n2 eggs\n½ tsp salt' }, { name: 'steps', type: 'long', rows: 8, label: t('Steps, one on each line') },
    { name: 'tagtext', label: t('Tags, separated by commas'), placeholder: t('quick, vegetarian') }, { name: 'link', label: t('Link'), input: 'url' }, { name: 'favourite', type: 'yes', label: t('Favourite') }, { name: 'notes', type: 'long', label: t('Notes') }],
  { serves: 4, ...r, tagtext: (r.tags || []).join(', ') }, {
    save: ({ tagtext, ...v }) => save('recipes', r.id, { ...v, tags: tagtext.split(',').map((x) => x.trim()).filter(Boolean) }), remove: r.id ? () => remove('recipes', r.id) : null })
}

// ---- Pantry ----

let place = ''
export async function pantry(page) {
  await need('pantry')
  const places = [['fridge', t('Fridge')], ['freezer', t('Freezer')], ['cupboard', t('Cupboard')], ['other', t('Other')]]
  const bars = h('div', { class: 'cal-bars' }), area = h('div')
  page.body.append(bars, area)
  const edit = (p) => form(p.id ? t('Edit item') : t('New in the pantry'), [{ name: 'name', label: t('Item'), need: true, focus: !p.id }, { name: 'amount', label: t('Amount'), half: true }, { name: 'use_by', type: 'date', label: t('Use by'), half: true }, { name: 'place', type: 'pick', label: t('Place'), options: places }, { name: 'notes', label: t('Note') }],
    { place: place || 'fridge', ...p }, { save: (v) => save('pantry', p.id, v), remove: p.id ? () => remove('pantry', p.id) : null })
  page.plus(t('Add'), () => edit({}))
  const row = (p) => {
    const n = p.use_by ? D.days(D.today(), p.use_by) : null
    return h('div', { class: 'row' }, h('button', { type: 'button', class: 'grow', onclick: () => edit(p) }, h('b', {}, p.name), h('small', { class: n != null && n < 0 ? 'late' : '' }, [p.amount, n == null ? '' : n < 0 ? t('Past its date since {day}', { day: D.short(p.use_by) }) : t('Use by {day}', { day: D.near(p.use_by).replace(/^T/, 't') })].filter(Boolean).join(', '))),
      h('button', { type: 'button', class: 'round', 'aria-label': t('{name} is used up', p), onclick: async () => { try { await remove('pantry', p.id); toast(t('{name} is used up', p), { label: t('Buy again'), run: () => addToList([{ name: p.name, amount: '' }]).catch(fail) }) } catch (e) { fail(e) } } }, icon('check')))
  }
  page.live(['pantry'], () => {
    fill(bars, segments([['', t('All')], ...places.slice(0, 3)], place, (v) => { place = v; announceDraw() }, t('Place')))
    draw()
  })
  function announceDraw() { fill(bars, segments([['', t('All')], ...places.slice(0, 3)], place, (v) => { place = v; announceDraw() }, t('Place'))); draw() }
  function draw() {
    const list = rows('pantry').filter((p) => !place || p.place === place)
    const soon = list.filter((p) => p.use_by && D.days(D.today(), p.use_by) <= 7).sort((a, b) => a.use_by.localeCompare(b.use_by))
    const rest = list.filter((p) => !soon.includes(p))
    fill(area, !list.length ? empty('pantry', t('Nothing here yet'), t('Note what is at home, so nothing is bought twice or forgotten.')) : [soon.length > 0 && section(t('Eat first'), null, h('div', { class: 'list' }, soon.map(row))), places.map(([k, name]) => { const g = rest.filter((p) => p.place === k); return g.length ? section(name, null, h('div', { class: 'list' }, g.map(row))) : null })])
  }
}
