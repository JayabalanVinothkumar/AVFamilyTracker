import { h, fill, icon, D, api, rows, byId, need, save, remove, labels, isParent, keep } from './base.js'
import { t, tn, lang } from './texts.js'
import { redraw, slideIn } from './motion.js'
import { goodsPicture } from './dishes.js'
import { form, sheet, toast, fail, empty, section, segments, partText, niceAmount, readPart, editLabels, undoable } from './ui.js'
import { addToList, changeAmount, currentItems, pickItems } from './shopping.js'
import { scan } from './scan.js'
import { helperOn } from './helper.js'

export const slots = () => [['breakfast', t('Breakfast')], ['lunch', t('Lunch')], ['snack', t('Snack')], ['dinner', t('Dinner')]]
const slotName = (k) => slots().find(([x]) => x === k)[1]
const inOrder = (a, b) => slots().findIndex(([k]) => k === a.slot) - slots().findIndex(([k]) => k === b.slot)
// For searching: without capitals, accents and the ending of the plural.
const bare = (x) => x.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').trim()
const stem = (w) => bare(w).replace(/(?<=...)(oes|es|en|s|n)$/, (e) => (e === 'oes' ? 'o' : ''))
const same = (a, b) => stem(a) === stem(b)
export { same as sameFood }
export const atHome = (name) => rows('pantry').some((p) => same(p.name, name) || same(p.name, name.split(',')[0]))
export const scaled = (r, serves) => (r.ingredients || []).map((p) => ({ ...p, amount: p.amount && serves && r.serves ? (p.amount * serves) / r.serves : p.amount }))

// Adds up equal ingredients of several recipes.
export function together(list) {
  const out = []
  for (const p of list) {
    const had = out.find((o) => same(o.name, p.name) && (o.unit || '') === (p.unit || '') && !!o.amount === !!p.amount)
    if (had && p.amount) had.amount += p.amount
    else if (!had) out.push({ ...p })
  }
  return out
}

async function buy(title, parts) {
  const list = together(parts)
  if (!list.length) return toast(t('There are no ingredients to buy.'))
  await need('shopping_items', 'shopping_lists')
  const there = currentItems().filter((i) => !i.done)
  pickItems(title, list.map((p) => { const home = atHome(p.name), on = there.some((i) => same(i.name, p.name)); return { p, on: !home && !on, label: partText(p), detail: on ? t('On the list already') : home ? t('In the pantry') : '' } }),
    (n) => tn(n, 'Add {n} thing to the list', 'Add {n} things to the list'),
    (chosen) => addToList(chosen.map(({ p }) => ({ name: p.name, amount: [niceAmount(p.amount), p.unit].filter(Boolean).join(' ') }))))
}

// ---- Meals ----

let from = ''
/** The plan of one or more weeks. One day is in planner.js. */
export async function mealWeek(page) {
  await need('meals', 'recipes', 'pantry')
  let weeks = keep('meal-weeks') || 1
  from = from && from >= D.add(D.today(), -400) ? D.week(from) : D.week(D.today())
  const bars = h('div', { class: 'cal-bars' }), area = h('div'), side = h('aside', { class: 'recipe-side' })
  page.stage.append(bars)
  page.body.append(h('div', { class: 'meal-split' }, area, side))
  const move = (n) => { from = D.add(from, n); draw(); slideIn(area, n) }
  const now = h('button', { type: 'button', class: 'today', onclick: () => { from = D.week(D.today()); draw() } }, t('This week'))
  fill(page.actions, h('button', { type: 'button', class: 'round wide-only', 'aria-label': t('Print'), onclick: () => print() }, icon('print')), now, h('button', { type: 'button', class: 'round', 'aria-label': t('Earlier'), onclick: () => move(-7) }, icon('left')), h('button', { type: 'button', class: 'round', 'aria-label': t('Later'), onclick: () => move(7) }, icon('right')))
  page.head.querySelector('.back')?.setAttribute('href', '#/meals')
  const last = () => D.add(from, weeks * 7 - 1)
  const shown = () => rows('meals').filter((m) => m.date >= from && m.date <= last())
  page.plus(t('Plan a meal'), () => editMeal({ date: D.today() >= from && D.today() <= last() ? D.today() : from }))
  const shop = h('button', { type: 'button', class: 'big wide-button', onclick: () => buy(t('What is missing?'), shown().filter((m) => m.date >= D.today() || last() < D.today()).flatMap((m) => { const r = byId('recipes', m.recipe); return r ? scaled(r, m.serves) : [] })).catch(fail) }, icon('cart'), t('Put missing ingredients on the list'))
  // The helper fills empty evenings, but only from the family's own recipes.
  const evenings = () => Array.from({ length: weeks * 7 }, (_, n) => D.add(from, n)).filter((d) => d >= D.today() && !rows('meals').some((m) => m.date === d && m.slot === 'dinner'))
  const ideas = h('button', { type: 'button', class: 'big quiet wide-button', onclick: async () => { ideas.disabled = true; try { suggestDinners(await api('POST', 'helper/meals', { days: evenings() })) } catch (e) { fail(e) } ideas.disabled = false } }, icon('wand'), t('Suggest dinners for the empty evenings'))
  page.body.append(shop, ideas)

  // Dragging is for a mouse. On a phone the day is changed in the form.
  const target = (el, date, slot) => {
    el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('drop') })
    el.addEventListener('dragleave', () => el.classList.remove('drop'))
    el.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); el.classList.remove('drop'); const [kind, id] = e.dataTransfer.getData('text/plain').split('/'); if (kind === 'meal') moveMeal(byId('meals', id), date, slot).catch(fail); if (kind === 'recipe') { const r = byId('recipes', id); if (r) save('meals', null, { date, slot: slot || 'dinner', title: r.title, recipe: r.id, serves: r.serves || rows('people').length }).catch(fail) } })
    return el
  }
  const drag = (what) => (e) => { e.dataTransfer.setData('text/plain', what); e.dataTransfer.effectAllowed = 'copyMove' }
  let find = ''
  const search = h('input', { type: 'search', placeholder: t('Find a recipe'), 'aria-label': t('Find a recipe'), oninput: () => { find = search.value; recipesAside() } }), found = h('div', { class: 'list' })
  side.append(h('h2', {}, t('Recipes')), h('p', { class: 'hint' }, t('Drag one onto a day.')), h('div', { class: 'quick' }, search), found)
  const recipesAside = () => fill(found, matching(find).slice(0, 40).map((r) => h('div', { class: 'row', draggable: 'true', ondragstart: drag('recipe/' + r.id) }, h('button', { type: 'button', class: 'grow', onclick: () => showRecipe(r) }, h('b', {}, r.title), r.tags.length > 0 && h('small', {}, r.tags.join(', '))))))

  function draw() {
    now.hidden = from === D.week(D.today())
    page.title.textContent = weeks === 1 && from === D.week(D.today()) ? t('This week') : `${D.short(from)} – ${D.short(last())}`
    fill(bars, segments([1, 2, 3, 4].map((n) => [n, tn(n, '{n} week', '{n} weeks')]), weeks, (n) => { weeks = n; keep('meal-weeks', n); draw() }, t('How many weeks')))
    const all = shown()
    shop.hidden = !all.some((m) => m.recipe)
    ideas.hidden = !helperOn() || rows('recipes').length < 5 || !evenings().length
    side.hidden = !rows('recipes').length
    recipesAside()
    fill(area, Array.from({ length: weeks }, (_, w) => [weeks > 1 && h('h2', { class: 'week-name' }, `${D.short(D.add(from, w * 7))} – ${D.short(D.add(from, w * 7 + 6))}`), h('div', { class: 'meal-week' }, [0, 1, 2, 3, 4, 5, 6].map((n) => {
      const d = D.add(from, w * 7 + n), list = all.filter((m) => m.date === d).sort(inOrder)
      return target(h('section', { class: 'meal-day' + (d === D.today() ? ' is-today' : '') }, h('h3', {}, h('a', { href: '#/meals/' + d }, D.fmt(d, { weekday: 'long' }), h('small', {}, D.fmt(d, { day: 'numeric', month: 'short' })))),
        h('div', { class: 'list' }, list.map((m) => { const r = byId('recipes', m.recipe); return target(h('div', { class: 'row', draggable: 'true', ondragstart: drag('meal/' + m.id) }, r?.picture ? picture(r, 'thumb') : null, h('button', { type: 'button', class: 'grow', onclick: () => editMeal(m) }, h('small', {}, slotName(m.slot)), h('b', {}, m.title), m.notes && h('small', {}, m.notes)), r && h('button', { type: 'button', class: 'round', 'aria-label': t('Open the recipe'), onclick: () => showRecipe(r, m.serves) }, icon('recipe'))), d, m.slot) }),
          h('button', { type: 'button', class: 'row add', onclick: () => editMeal({ date: d }) }, icon('plus'), t('Add')))), d)
    }))]))
  }
  page.live(['meals', 'recipes', 'pantry', 'people'], draw)
}

const usedText = (n) => n > 0 && h('p', { class: 'calm' }, t('The helper used {n} tokens for this.', { n: n.toLocaleString() }))
function suggestDinners({ dinners, used }) {
  sheet(t('Ideas for dinner'), (body, close) => {
    const boxes = dinners.map((d) => ({ d, on: h('input', { type: 'checkbox', checked: true, 'aria-label': d.title, onchange: () => count() }) }))
    const go = h('button', { type: 'button', class: 'big', onclick: async () => {
      go.disabled = true
      try { for (const { d, on } of boxes) if (on.checked) { const r = byId('recipes', d.recipe); await save('meals', null, { date: d.date, slot: 'dinner', title: d.title, recipe: d.recipe, serves: r?.serves || rows('people').length }); on.checked = false } close() } catch (e) { go.disabled = false; fail(e) }
    } })
    const count = () => { const n = boxes.filter((b) => b.on.checked).length; go.textContent = n ? tn(n, 'Plan {n} dinner', 'Plan {n} dinners') : t('Nothing chosen'); go.disabled = !n }
    count()
    body.append(h('div', { class: 'list' }, boxes.map(({ d, on }) => h('label', { class: 'row helper-row' }, on, h('span', { class: 'grow' }, h('b', {}, d.title), h('small', {}, D.fmt(d.date, { weekday: 'long', day: 'numeric', month: 'long' })))))), usedText(used) || '', h('div', { class: 'buttons' }, go, h('button', { type: 'button', class: 'big quiet', onclick: close }, t('Cancel'))))
  })
}

/** Moves a meal. If something is planned there, the two change places. */
async function moveMeal(m, date, slot) {
  if (!m) return
  slot ||= m.slot
  if (m.date === date && m.slot === slot) return
  const there = rows('meals').find((x) => x.id !== m.id && x.date === date && x.slot === slot)
  if (there) await save('meals', there.id, { date: m.date, slot: m.slot })
  await save('meals', m.id, { date, slot })
  if (there) toast(t('Swapped with {title}', there))
}

export function editMeal(m) {
  const names = rows('recipes')
  form(m.id ? t('Edit meal') : t('Plan a meal'), [
    { name: 'title', label: t('What is there to eat?'), need: true, focus: !m.id, list: names.map((r) => r.title), hint: names.length ? t('Pick one of your recipes or write anything.') : null },
    { name: 'slot', type: 'pick', label: t('Meal'), options: slots() }, { name: 'date', type: 'date', label: t('Day'), need: true, half: true }, { name: 'serves', type: 'number', label: t('For how many people'), half: true, max: 99 }, { name: 'notes', label: t('Note') }],
  { slot: 'dinner', serves: rows('people').length, ...m }, {
    label: t('Save meal'), save: async ({ date, slot, ...v }) => {
      const r = names.find((x) => x.title.toLowerCase() === v.title.toLowerCase())
      const out = { ...v, recipe: r ? r.id : '' }
      if (!m.id) return save('meals', null, { ...out, date, slot })
      await save('meals', m.id, { ...out, ...(out.recipe !== m.recipe && { listed: false }) })
      await moveMeal(m, date, slot)
    },
    remove: m.id ? () => undoable('meals', m) : null })
}

// ---- Recipes ----

const levels = () => [['easy', t('Easy')], ['medium', t('Medium')], ['hard', t('Hard')]]
const times = () => [['15', t('Up to 15 minutes')], ['30', t('Up to 30 minutes')], ['60', t('Up to 1 hour')], ['more', t('Longer than 1 hour')]]
const wordsOf = (r) => bare([r.title, r.about, ...r.tags, ...r.ingredients.map((p) => p.name)].join(' ')).split(/[^\p{L}\p{N}]+/u)
function matching(find) {
  const words = bare(find).split(/\s+/).filter(Boolean)
  return rows('recipes').filter((r) => { const have = wordsOf(r); return words.every((w) => have.some((x) => x.startsWith(w) || stem(x) === stem(w))) }).sort((a, b) => b.favourite - a.favourite || a.title.localeCompare(b.title))
}
// A picture that can't be loaded gives way to the drawing.
const noPicture = () => h('span', { class: 'no-picture' }, icon('meals'))
function picture(r, cls = '') {
  // A dish from the planner's ideas brings its photo along.
  const photo = r.photo || r.idea && `/food/dishes/${r.idea}.webp`
  if (!r.picture && !photo) return cls ? null : noPicture()
  const img = h('img', { class: cls, src: r.picture ? '/api/pictures/' + r.picture : photo, alt: '', loading: 'lazy', onerror: () => img.replaceWith(cls === 'thumb' || !cls ? noPicture() : '') })
  return img
}

export async function recipes(page) {
  await need('recipes', 'pantry', 'labels')
  const f = { find: '', category: '', difficulty: '', time: '', home: [] }
  let wide = false
  const area = h('div'), more = h('div', { class: 'fields filters' }), chosen = h('div', { class: 'filter wrap' })
  const input = h('input', { type: 'search', placeholder: t('Find a recipe or an ingredient'), 'aria-label': t('Find a recipe or an ingredient'), oninput: () => { f.find = input.value; draw() } })
  page.stage.append(h('div', { class: 'quick' }, input))
  page.body.append(more, area)
  fill(page.actions, h('button', { type: 'button', class: 'round', 'aria-label': t('More filters'), onclick: () => { wide = !wide; filters(); draw() } }, icon('filter')),
    h('button', { type: 'button', class: 'round', 'aria-label': t('Take a recipe from a web page'), onclick: fetchRecipe }, icon('link')), isParent() && h('button', { type: 'button', class: 'round', 'aria-label': t('Categories'), onclick: () => editLabels('recipes', t('Categories')) }, icon('gear')))
  page.plus(t('New recipe'), () => editRecipe({}))
  const pick = (name, label, options) => h('div', { class: 'field half' }, h('label', { for: 'r-' + name }, label), h('select', { id: 'r-' + name, onchange: (e) => { f[name] = e.target.value; draw() } }, [['', t('All')], ...options].map(([k, text]) => h('option', { value: k, selected: f[name] === k }, text))))
  function filters() {
    more.hidden = !wide
    if (!wide) { f.category = f.difficulty = f.time = ''; f.home = []; return }
    const all = [...new Map(rows('recipes').flatMap((r) => r.ingredients.map((p) => [stem(p.name), p.name]))).values()].sort((a, b) => a.localeCompare(b))
    const add = h('input', { id: 'r-home', list: 'r-home-list', placeholder: t('For example carrots'), autocomplete: 'off', onchange: () => { const v = add.value.trim(); add.value = ''; if (v && !f.home.some((x) => same(x, v))) f.home.push(v); tags(); draw() } })
    const tags = () => fill(chosen, f.home.map((x) => h('button', { type: 'button', class: 'pill', 'aria-label': t('Remove {name}', { name: x }), onclick: () => { f.home = f.home.filter((y) => y !== x); tags(); draw() } }, x, icon('close'))))
    tags()
    fill(more, pick('category', t('Category'), labels('recipes').map((l) => [l.id, l.name])), pick('difficulty', t('Difficulty'), levels()), pick('time', t('Time in all'), times()),
      h('div', { class: 'field' }, h('label', { for: 'r-home' }, t('With what is at home')), add, h('datalist', { id: 'r-home-list' }, all.map((x) => h('option', { value: x }))), chosen))
  }
  function draw() {
    const list = matching(f.find).filter((r) => { const n = r.prep + r.cook; return (!f.category || r.category === f.category) && (!f.difficulty || r.difficulty === f.difficulty) && (!f.time || (f.time === 'more' ? n > 60 : n > 0 && n <= +f.time)) && f.home.every((x) => { const w = stem(x); return r.ingredients.some((p) => stem(p.name) === w || bare(p.name).split(/\s+/).some((y) => stem(y) === w)) }) })
    const kind = (r) => labels('recipes').find((l) => l.id === r.category)?.name
    fill(area, list.length ? h('div', { class: 'recipes' }, list.map((r) => h('button', { type: 'button', class: 'recipe', onclick: () => showRecipe(r) }, picture(r), h('b', {}, r.title, r.favourite && icon('star', 'on')), h('small', {}, [kind(r), r.prep + r.cook > 0 && t('{n} minutes', { n: r.prep + r.cook }), ...r.tags].filter(Boolean).join(', '))))) : rows('recipes').length ? empty('recipe', t('Nothing found')) : empty('recipe', t('No recipes yet'), t('Add a favourite, or take one from a web page.'), h('button', { type: 'button', class: 'big quiet', onclick: fetchRecipe }, t('Take a recipe from a web page'))))
  }
  filters()
  page.live(['recipes', 'labels'], draw)
}

function fetchRecipe() {
  form(t('Take a recipe from a web page'), [{ name: 'link', label: t('Address of the page'), input: 'url', need: true, focus: true, hint: t('Most recipe sites work. You can check everything before saving.') }], {}, { label: t('Fetch'), save: async (v) => {
    const r = await api('POST', 'recipes/fetch', v)
    setTimeout(() => editRecipe({ ...r, id: '', ingredients: (r.parts || []).map(readPart).filter(Boolean), tags: r.tags || [] }))
  } })
}

/** Shows a recipe. An idea that nobody picked yet has no id and can only be read. */
export function showRecipe(r, serves) {
  let n = serves || r.serves || 0
  sheet(r.title, (body, close) => {
    const parts = h('ul', { class: 'ingredients' })
    const draw = () => fill(parts, scaled(r, n).map((p) => h('li', {}, h('span', {}, [niceAmount(p.amount), p.unit].filter(Boolean).join(' ')), h('b', {}, p.name))))
    draw()
    const people = h('span', {}, tn(n, 'For {n} person', 'For {n} people'))
    const step = (k) => { n = Math.max(1, n + k); people.textContent = tn(n, 'For {n} person', 'For {n} people'); draw() }
    const steps = (r.steps || '').split(/\n+/).map((s) => s.replace(/^\d+[.)]\s*/, '').trim()).filter(Boolean)
    const facts = [levels().find(([k]) => r.difficulty === k)?.[1], r.prep > 0 && t('{n} minutes to prepare', { n: r.prep }), r.cook > 0 && t('{n} minutes to cook', { n: r.cook })].filter(Boolean)
    body.append(...[picture(r, 'hero'), r.about && h('p', { class: 'notes' }, r.about),
      facts.length > 0 && h('p', { class: 'fact' }, icon('clock'), facts.join(', ')),
      r.kcal > 0 && h('p', { class: 'fact' }, icon('meals'), t('{sum} for one person, estimated', { sum: [r.kcal.toLocaleString(lang.locale) + ' kcal', r.protein > 0 && t('{n} g protein', { n: r.protein })].filter(Boolean).join(', ') })),
      r.serves > 0 && h('div', { class: 'stepper' }, h('button', { type: 'button', class: 'round', 'aria-label': t('Fewer people'), onclick: () => step(-1) }, '−'), people, h('button', { type: 'button', class: 'round', 'aria-label': t('More people'), onclick: () => step(1) }, '+')),
      r.ingredients.length > 0 && parts, steps.length > 0 && h('ol', { class: 'steps' }, steps.map((s) => h('li', {}, s))), r.notes && h('p', { class: 'notes' }, r.notes), r.link && h('a', { class: 'fact', href: r.link, target: '_blank', rel: 'noopener noreferrer' }, icon('link'), new URL(r.link).hostname),
      r.id && h('div', { class: 'buttons' }, r.ingredients.length > 0 && h('button', { type: 'button', class: 'big', onclick: () => { close(); need('pantry').then(() => buy(t('What is missing?'), scaled(r, n))).catch(fail) } }, icon('cart'), t('Buy ingredients')), h('button', { type: 'button', class: 'big quiet', onclick: () => { close(); need('meals').then(() => editMeal({ date: D.today(), title: r.title, serves: n })) } }, icon('meals'), t('Plan')), h('button', { type: 'button', class: 'big quiet', onclick: () => { close(); editRecipe(r) } }, t('Edit')),
        helperOn() && h('button', { type: 'button', class: 'big quiet', onclick: async (e) => {
          const b = e.currentTarget
          b.disabled = true
          try { const x = await api('POST', 'helper/recipe', { title: r.title, ingredients: r.ingredients.map(partText).join('\n'), steps: r.steps }); close(); editRecipe({ ...r, title: x.title, ingredients: x.ingredients.map(readPart).filter(Boolean), steps: x.steps.join('\n') }, h('div', { class: 'field wide' }, h('p', { class: 'hint' }, t('This is the helper’s version. Check it, above all the amounts. Nothing changes until you save.')), usedText(x.used))) } catch (err) { fail(err) }
          b.disabled = false
        } }, icon('wand'), t('Tidy up')))].filter(Boolean))
  })
}

export async function editRecipe(r, above) {
  await need('labels')
  form(r.id ? t('Edit recipe') : t('New recipe'), [above && { type: 'only', el: above },
    { name: 'title', label: t('Name'), need: true, focus: !r.id && !r.title }, { name: 'picture', type: 'picture' }, { name: 'about', type: 'long', rows: 2, label: t('Description') },
    { name: 'category', type: 'pick', menu: true, half: true, label: t('Category'), options: labels('recipes').map((l) => [l.id, l.name]) }, { name: 'difficulty', type: 'pick', menu: true, half: true, label: t('Difficulty'), options: levels() },
    { name: 'serves', type: 'number', label: t('For how many people'), max: 99 }, { name: 'prep', type: 'number', label: t('Minutes to prepare'), half: true, max: 6000 }, { name: 'cook', type: 'number', label: t('Minutes to cook'), half: true, max: 6000 },
    { name: 'kcal', type: 'number', label: t('Calories for one person'), half: true, max: 9999 }, { name: 'protein', type: 'number', label: t('Protein (g)'), half: true, max: 999 }, { name: 'carbs', type: 'number', label: t('Carbs (g)'), half: true, max: 999 }, { name: 'fat', type: 'number', label: t('Fat (g)'), half: true, max: 999 },
    { name: 'ingredients', type: 'parts', label: t('Ingredients, one on each line'), placeholder: '200 g flour\n2 eggs\n½ tsp salt' }, { name: 'steps', type: 'long', rows: 8, label: t('Steps, one on each line') },
    { name: 'tagtext', label: t('Tags, separated by commas'), placeholder: t('quick, vegetarian') }, { name: 'link', label: t('Link'), input: 'url' }, { name: 'favourite', type: 'yes', label: t('Favourite') }, { name: 'notes', type: 'long', label: t('Notes') }],
  { serves: 4, category: labels('recipes')[1]?.id, ...r, tagtext: (r.tags || []).join(', ') }, {
    label: t('Save recipe'), save: ({ tagtext, ...v }) => save('recipes', r.id, { ...v, tags: tagtext.split(',').map((x) => x.trim()).filter(Boolean) }), remove: r.id ? () => undoable('recipes', r) : null })
}

// ---- Pantry ----

let place = ''
export async function pantry(page) {
  await need('pantry')
  const places = [['fridge', t('Fridge')], ['freezer', t('Freezer')], ['cupboard', t('Cupboard')], ['other', t('Other')]]
  const bars = h('div', { class: 'cal-bars' }), area = h('div')
  page.stage.append(bars)
  page.body.append(area)
  const lookUp = async (code) => { const r = await api('GET', 'barcode/' + code); if (r.problem) toast(t(r.problem)); else toast(r.from === 'family' ? t('Known from your pantry') : t('Found at Open Food Facts')); return r }
  const edit = (p) => {
    const name = {}, code = {}, amount = {}
    const known = async (digits) => { // fills in the name, but never over one that was typed
      const r = await lookUp(digits)
      const el = name.part.el.querySelector('input'), am = amount.part.el.querySelector('input')
      if (r.name && !el.value) el.value = r.name
      if (r.amount && !am.value) am.value = r.amount
    }
    form(p.id ? t('Edit item') : t('New in the pantry'), [Object.assign(name, { name: 'name', label: t('Item'), need: true, focus: !p.id && !p.barcode }), Object.assign(amount, { name: 'amount', label: t('Amount'), half: true }), { name: 'use_by', type: 'date', label: t('Use by'), half: true }, { name: 'place', type: 'pick', label: t('Place'), options: places },
      Object.assign(code, { name: 'barcode', label: t('Barcode'), input: 'text', hint: t('Type it, use a scanner or the camera. Only the digits are looked up at Open Food Facts.') }),
      { type: 'only', el: h('button', { type: 'button', class: 'big quiet field', onclick: async () => { const digits = await scan(); if (!digits) return; code.part.el.querySelector('input').value = digits; known(digits).catch(fail) } }, icon('barcode'), t('Scan with the camera')) }, { name: 'notes', label: t('Note') }],
    { place: place || 'fridge', ...p }, { label: t('Save item'), save: (v) => save('pantry', p.id, { ...v, barcode: v.barcode.replace(/\s/g, '') }), remove: p.id ? () => undoable('pantry', p) : null })
    code.part.el.querySelector('input').addEventListener('change', (e) => { const digits = e.target.value.replace(/\s/g, ''); if (/^\d{8,14}$/.test(digits)) known(digits).catch(fail) })
  }
  fill(page.actions, h('button', { type: 'button', class: 'round', 'aria-label': t('Scan a barcode'), onclick: async () => {
    try {
      const code = await scan()
      if (!code) return
      const had = rows('pantry').find((p) => p.barcode === code)
      if (had) { await save('pantry', had.id, { amount: changeAmount(had.amount || '1', 1) }); return toast(t('One more: {name}', had)) }
      const r = await lookUp(code)
      edit({ barcode: code, name: r.name, amount: r.amount || '' })
    } catch (e) { fail(e) }
  } }, icon('barcode')))
  page.plus(t('Add'), () => edit({}))
  const row = (p) => {
    const n = p.use_by ? D.days(D.today(), p.use_by) : null
    const less = async () => {
      const next = changeAmount(p.amount, -1)
      try {
        if (next && next !== p.amount) return await save('pantry', p.id, { amount: next })
        await remove('pantry', p.id)
        toast(t('{name} is used up', p), { label: t('Buy again'), run: () => addToList([{ name: p.name, amount: '' }]).catch(fail) })
      } catch (e) { fail(e) }
    }
    const pic = goodsPicture(p.name)
    return h('div', { class: 'row', 'data-key': p.id }, pic && h('span', { class: 'food' }, h('img', { src: pic, alt: '', loading: 'lazy' })), h('button', { type: 'button', class: 'grow', onclick: () => edit(p) }, h('b', {}, p.name), h('small', { class: n != null && n < 0 ? 'late' : n != null && n <= 3 ? 'soon' : '' }, n == null ? p.notes : n < 0 ? t('Past its date since {day}', { day: D.short(p.use_by) }) : t('Use by {day}', { day: D.near(p.use_by) }))),
      h('button', { type: 'button', class: 'round', 'aria-label': t('Put {name} on the shopping list', p), onclick: () => addToList([{ name: p.name, amount: '' }], false).catch(fail) }, icon('cart')),
      h('span', { class: 'count-up' }, h('button', { type: 'button', 'aria-label': t('Less of {name}', p), onclick: less }, '−'), p.amount && h('span', {}, p.amount), h('button', { type: 'button', 'aria-label': t('More of {name}', p), onclick: () => save('pantry', p.id, { amount: changeAmount(p.amount, 1) }).catch(fail) }, '+')))
  }
  const draw = () => redraw(area, paint)
  function paint() {
    fill(bars, segments([['', t('All')], ...places], place, (v) => { place = v; draw() }, t('Place')))
    const list = rows('pantry').filter((p) => !place || p.place === place)
    const hurry = rows('pantry').filter((p) => p.use_by && D.days(D.today(), p.use_by) <= 3).length
    const soon = list.filter((p) => p.use_by && D.days(D.today(), p.use_by) <= 7).sort((a, b) => a.use_by.localeCompare(b.use_by))
    const rest = list.filter((p) => !soon.includes(p))
    fill(area, !list.length ? empty('pantry', t('Nothing here yet'), t('Note what is at home, so nothing is bought twice or forgotten.')) : [
      hurry > 0 && h('div', { class: 'alert' }, icon('clock'), h('p', {}, tn(hurry, '{n} thing should be eaten in the next days', '{n} things should be eaten in the next days'))),
      h('p', { class: 'calm' }, tn(list.length, '{n} product', '{n} products')),
      soon.length > 0 && section(t('Eat first'), null, h('div', { class: 'list' }, soon.map(row))), places.map(([k, name]) => { const g = rest.filter((p) => p.place === k); return g.length ? section(name, null, h('div', { class: 'list' }, g.map(row))) : null })])
  }
  page.live(['pantry'], draw)
}
