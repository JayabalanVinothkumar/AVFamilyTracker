// The helper: a sentence becomes tasks, events, shopping and bookings. The
// person checks them first, nothing is saved before that.
import { h, fill, icon, D, api, rows, need, save, announce, isParent, persons, newId, state, shows, euro } from './base.js'
import { t, tn } from './texts.js'
import { sheet, form, toast, fail } from './ui.js'
import { addToList } from './shopping.js'
import { lastAccount } from './budget.js'

export const helperOn = () => !!state.hello?.helper && shows('helper')
const kinds = () => ({ event: ['calendar', t('Event')], task: ['tasks', t('Task')], shopping: ['cart', t('Shopping')], spent: ['wallet', t('Expense')], received: ['wallet', t('Income')] })
const every = () => ({ daily: t('every day'), weekly: t('every week'), monthly: t('every month'), yearly: t('every year') })

function about(p) {
  const time = p.time && (p.end_time ? p.time + '–' + p.end_time : p.time)
  return [p.date && D.near(p.date), time, p.place, p.price > 0 && euro(Math.round(p.price * 100)), p.category, p.repeat !== 'none' && every()[p.repeat], persons(p.people).map((x) => x.name).join(', ')].filter(Boolean).join(', ')
}

async function put(p) {
  const today = D.today()
  if (p.kind === 'task') return save('tasks', null, { title: p.title, people: p.people, due: p.date || (p.repeat !== 'none' ? today : ''), due_time: p.date ? p.time : '', repeat: p.repeat, every: 1, priority: 'normal', remind: !!p.date, notes: p.place })
  if (p.kind === 'event') {
    const day = p.date || today, start = p.time ? `${day}T${p.time}` : day
    let end = p.time ? (p.end_time ? `${p.end_date || day}T${p.end_time}` : D.shift(start, 60)) : p.end_date || day
    if (end < start) end = p.time ? D.shift(start, 60) : day
    return save('events', null, { id: p.id ||= newId(), title: p.title, starts: start, ends: end, all_day: !p.time, people: p.people, place: p.place, reminders: [p.time ? 30 : -540], rule: p.repeat === 'none' ? '' : 'FREQ=' + p.repeat.toUpperCase() })
  }
  if (p.kind === 'shopping') return addToList([{ name: p.title, amount: p.amount }], true, true)
  const type = p.kind === 'received' ? 'in' : 'out'
  const category = rows('budget_categories').find((c) => c.type === type && c.name.toLowerCase() === p.category.toLowerCase())
  if (!(p.price > 0)) throw new Error(t('Enter an amount.'))
  return save('transactions', null, { title: p.title, amount: Math.round(p.price * 100), type, date: p.date || today, category: category?.id || '', account: lastAccount(), person: p.people[0] || '' })
}

export function openHelper() {
  if (document.querySelector('dialog.is-helper')) return
  sheet(t('What’s on your mind?'), (body, close, dialog) => {
    dialog.classList.add('is-helper')
    const text = h('textarea', { rows: '3', maxlength: '2000', 'aria-label': t('Your sentence'), placeholder: isParent() ? t('Dentist with Lena on Friday at 9, buy 2 l milk, 18.50 for pizza yesterday') : t('Football on Friday at 5, buy pencils'), autofocus: true, onkeydown: (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) go(e) } })
    const button = h('button', { type: 'submit', class: 'big' }, icon('wand'), t('Make a list'))
    const out = h('div')
    const ask = h('form', { class: 'helper', onsubmit: (e) => go(e) }, text, button)
    body.append(ask, out)
    async function go(e) {
      e.preventDefault()
      if (!text.value.trim() || button.disabled) return
      button.disabled = true
      ask.classList.add('busy')
      fill(out, h('p', { class: 'calm', role: 'status' }, t('Reading your sentence …')))
      try { check(await api('POST', 'helper/ask', { text: text.value })) } catch (err) { fill(out, h('p', { class: 'problem', role: 'alert' }, err.message)) }
      button.disabled = false
      ask.classList.remove('busy')
    }
    function check(list) {
      if (!list.length) return fill(out, h('p', { class: 'calm', role: 'status' }, t('Nothing to add was found in it. Try to say what, when and for whom.')))
      dialog.dataset.changed = '1'
      const boxes = list.map((p) => ({ p, on: h('input', { type: 'checkbox', checked: true, 'aria-label': p.title, onchange: count }), name: h('input', { class: 'plain-input', value: p.title, 'aria-label': t('Title'), oninput: (e) => { p.title = e.target.value.trim() } }), note: h('small', { class: 'late', hidden: true }) }))
      const add = h('button', { type: 'button', class: 'big', onclick: run })
      function count() { const n = boxes.filter((b) => b.on.checked).length; add.textContent = n ? tn(n, 'Add {n} thing', 'Add {n} things') : t('Nothing chosen'); add.disabled = !n }
      count()
      fill(out, h('h3', { class: 'day-name' }, t('Is this right?')), h('div', { class: 'list' }, boxes.map((b) => h('div', { class: 'row helper-row' }, b.on, icon(kinds()[b.p.kind][0]), h('span', { class: 'grow' }, h('span', { class: 'helper-line' }, b.p.kind === 'shopping' && b.p.amount && h('span', { class: 'amount-tag' }, b.p.amount), b.name), h('small', {}, [kinds()[b.p.kind][1], about(b.p)].filter(Boolean).join(': ')), b.note)))), h('div', { class: 'buttons' }, add))
      out.scrollIntoView({ block: 'nearest' })
      async function run() {
        add.disabled = true
        try { await need('budget_categories', 'accounts') } catch { /* only parents have them */ }
        let good = 0, wrong = 0
        for (const b of [...boxes]) {
          if (!b.on.checked) continue
          try { if (!b.p.title) throw new Error(t('Fill in “{field}”.', { field: t('Title') })); await put(b.p); good++; b.on.closest('.row').remove(); boxes.splice(boxes.indexOf(b), 1) } catch (e) { wrong++; b.note.textContent = e.message; b.note.hidden = false }
        }
        if (good) announce('calendar')
        toast([good && tn(good, '{n} thing added', '{n} things added'), wrong && tn(wrong, '{n} did not work', '{n} did not work')].filter(Boolean).join(', '))
        if (!wrong) return close()
        count()
      }
    }
  })
}

const services = () => [['ollama', t('Ollama, on your own computer')], ['openai', t('A service in the OpenAI format')], ['claude', 'Anthropic Claude'], ['gemini', 'Google Gemini']]
const models = { ollama: 'llama3.2', openai: '', claude: 'claude-opus-5-6', gemini: '' }

export async function helperSettings(done) {
  const { settings: now, has_key: hasKey, addresses } = await api('GET', 'helper')
  const address = {}, model = {}, start = now.provider || 'ollama'
  let was = start
  const send = (v, test) => api('POST', 'helper', { provider: v.provider, address: v.address, model: v.model, key: v.key, off: !v.on, test })
  form(t('AI helper'), [
    { type: 'only', el: h('p', { class: 'field wide hint' }, t('It turns a sentence into proposals. What someone types, the names of the family and the budget categories go to the service you choose here. Your own computer keeps it at home.'), ' ', t('For dinner ideas and tidying up, your recipes go there too.')) },
    { name: 'provider', type: 'pick', menu: true, label: t('Service'), options: services(), changed: (v) => { const a = address.part.el.querySelector('input'), m = model.part.el.querySelector('input'); a.value = addresses[v]; if (!m.value || m.value === models[was]) m.value = models[v]; was = v } },
    Object.assign(address, { name: 'address', label: t('Address'), input: 'url', need: true }),
    { name: 'key', label: t('Key'), input: 'password', auto: 'off', hint: hasKey ? t('It is stored encrypted and not shown. Leave it empty to keep it.') : t('From your account at the service. Ollama needs none.') },
    Object.assign(model, { name: 'model', label: t('Model'), need: true, hint: t('Exactly as the service writes it.') }),
    { name: 'on', type: 'yes', label: t('Turned on'), hint: t('Off keeps the settings.') },
  ], { ...now, key: '', provider: start, address: now.address || addresses[start], model: now.model || models[start], on: !now.off }, {
    label: t('Test and save'), save: async (v) => { await send(v, v.on); toast(v.on ? t('It works.') : t('Saved')); done?.() },
    remove: hasKey ? async () => { await api('POST', 'helper', { ...now, forget: true }); toast(t('The key was deleted.')); done?.() } : null, removeLabel: t('Delete the key'),
  })
}
