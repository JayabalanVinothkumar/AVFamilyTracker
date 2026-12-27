// Connections to other apps, and the ways other programs and simple screens
// reach the family's data. For parents.
import { h, fill, icon, D, api, app, state, isParent, need, rows, load } from './base.js'
import { t, tn, lang, languages } from './texts.js'
import { form, sheet, ask, toast, fail, section, empty, parentsOnly, segments } from './ui.js'
import { copy } from './around.js'

const yes = (name, label) => ({ name, type: 'yes', label })
/** What each app needs and offers. "choose" comes from the app once it answers. */
const apps = () => ({
  mealie: { name: 'Mealie', icon: 'recipe', about: t('Recipes and what is left to buy'), key: t('API token'), help: t('In Mealie: your profile, API tokens.'), options: [yes('recipes', t('Take over recipes')), yes('shopping', t('Take over shopping'))], choose: { lists: t('Only from these lists') }, to: true },
  tandoor: { name: 'Tandoor', icon: 'recipe', about: t('Recipes and the meal plan'), key: t('API token'), help: t('In Tandoor: Settings, API, make a token that may read.'), options: [yes('recipes', t('Take over recipes')), yes('meals', t('Take over the meal plan'))] },
  homeassistant: { name: 'Home Assistant', icon: 'home', about: t('What is open on its to-do lists'), key: t('Long-lived access token'), help: t('In Home Assistant: your profile, Security, at the very bottom.'), choose: { lists: t('Take over these lists') }, to: true },
  grocy: { name: 'Grocy', icon: 'pantry', about: t('Stock and shopping list'), key: t('API key'), help: t('In Grocy: the wrench at the top right, Manage API keys.'), options: [yes('pantry', t('Take over the stock')), yes('shopping', t('Take over shopping'))], to: true },
  homebox: { name: 'Homebox', icon: 'search', about: t('Maintenance, warranties and where things are kept'), login: t('E-mail'), key: t('Password'), options: [yes('maintenance', t('Maintenance in the calendar')), yes('warranty', t('End of warranty in the calendar'))], one: { place: ['places', t('Bought things go to')] } },
  nextcloud: { name: 'Nextcloud', icon: 'calendar', about: t('Show its calendars in ours'), login: t('User name'), key: t('App password'), help: t('In Nextcloud: Settings, Security, Devices and sessions.'), choose: { calendars: t('Show these calendars') }, after: t('Whose events they are is set in Settings, Calendars.') },
  immich: { name: 'Immich', icon: 'camera', about: t('Photos for the wall display'), key: t('API key'), help: t('In Immich: Account settings, API keys. It needs the rights asset.read, asset.view and album.read.'), from: true, choose: { albums: t('From these albums') }, still: true },
  google: { name: 'Google Calendar', icon: 'calendar', about: t('Sends our events to a calendar at Google'), fixed: true, login: t('Client ID'), key: t('Client secret'), one: { calendar: ['calendars', t('Send events to')] } },
})
const often = () => [['never', t('Never')], ['hour', t('Every hour')], ['6hours', t('Every 6 hours')], ['day', t('Once a day')]]
const google = () => ({ 'google-connected': t('Google is connected. Now choose the calendar.'), 'google-cancelled': t('Google was not connected, because the request was cancelled.'), 'google-expired': t('That took too long. Start again.'), 'google-failed': t('Google did not accept the request. Check the client ID and the secret.') })
const row = (name, label, detail, run, extra) => h('button', { type: 'button', class: 'row', onclick: async () => { try { await run() } catch (e) { fail(e) } } }, icon(name), h('span', { class: 'grow' }, h('b', {}, label), detail && h('small', {}, detail)), extra)
const used = (ms) => (ms ? t('last used {time}', { time: D.ago(ms) }) : t('not used yet'))

/** A secret that is shown this one time. */
function once(title, text, value, more) {
  sheet(title, (body, close) => {
    const input = h('input', { readonly: true, value, 'aria-label': title, onclick: (e) => e.target.select() })
    body.append(h('p', { class: 'ask' }, text), h('div', { class: 'field' }, input), more || '', h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'big', onclick: () => copy(value, input) }, t('Copy')), h('button', { type: 'button', class: 'big quiet', onclick: close }, t('Done'))))
  })
}

export async function connections(page) {
  if (!isParent()) return page.body.append(parentsOnly())
  await need('shopping_lists')
  const area = h('div')
  page.body.append(area)
  let list = [], back = '', keys = [], hooks = [], kinds = [], screens = []
  const get = async () => { const [a, b, c, d] = await Promise.all([api('GET', 'connections'), api('GET', 'programs'), api('GET', 'hooks'), api('GET', 'screens')]); list = a.connections; back = a.back; keys = b; hooks = c.hooks; kinds = c.kinds; screens = d }
  const again = async () => { await get(); if (!page.gone) draw() }

  function draw() {
    const all = apps(), known = Object.keys(all)
    const on = list.filter((c) => known.includes(c.kind)), off = known.filter((k) => !list.some((c) => c.kind === k))
    fill(area,
      on.length > 0 && section(t('Connected'), null, h('div', { class: 'list' }, on.map((c) => { const a = all[c.kind], todo = c.kind === 'google' && (!c.signed_in ? t('Sign in at Google to finish') : !c.options.calendar ? t('Choose the calendar to finish') : '')
        const n = c.result || {}
        const news = [n.added > 0 && t('{n} new', { n: n.added }), n.changed > 0 && t('{n} changed', { n: n.changed }), n.removed > 0 && t('{n} removed', { n: n.removed })].filter(Boolean).join(', ')
        return row(a.icon, a.name, h('span', { class: c.problem || todo ? 'late' : '' }, t(c.problem || '') || todo || (a.still ? c.host : c.at ? t('updated {time}', { time: D.ago(c.at) }) + (news ? ': ' + news : '') : t('Not updated yet'))), () => open(c.kind), icon('right')) }))),
      off.length > 0 && section(t('Apps to connect'), null, h('div', { class: 'list' }, off.map((k) => row(all[k].icon, all[k].name, all[k].about, () => open(k))))),
      section(t('Display links'), h('span', { class: 'count' }, `${screens.length} / 10`), h('div', { class: 'list' }, screens.map((s) => row('screen', s.name, used(s.seen_at), () => display(s))),
        row('plus', t('New display link'), t('Shows the day on an e-reader or a simple screen, without signing in'), () => form(t('New display link'), [{ name: 'name', label: t('Name'), need: true, focus: true, placeholder: t('For example Kitchen') }], {}, { label: t('Make the link'), save: async (v) => { screens = await api('POST', 'screens', v); draw(); setTimeout(() => display(screens[screens.length - 1])) } })))),
      section(t('Access keys'), h('span', { class: 'count' }, `${keys.length} / 20`), h('div', { class: 'list' }, keys.map((k) => row('link', k.name, (k.writes ? t('may read and write') : t('may only read')) + ', ' + used(k.seen_at), async () => { if (await ask(t('Delete the key “{name}”?', k), t('The program that uses it stops working at once.'), t('Delete'))) { await api('DELETE', 'programs/' + k.id); await again() } }, icon('trash'))),
        row('plus', t('New access key'), t('For your own programs, for example Home Assistant'), () => form(t('New access key'), [{ name: 'name', label: t('Name'), need: true, focus: true, placeholder: t('What is it for?') }, { name: 'writes', type: 'yes', label: t('May also change things'), hint: t('It never reaches accounts, the budget, contacts or other keys.') }], {}, { label: t('Make the key'), save: async (v) => { const r = await api('POST', 'programs', v); await again(); setTimeout(() => once(t('Your new key'), t('It is shown only this once. Copy it now.'), r.key, h('p', { class: 'hint' }, t('Programs send it as “Authorization: Bearer” and the key.')))) } })),
        h('a', { class: 'row', href: '/api/v1', target: '_blank' }, icon('note'), h('span', { class: 'grow' }, h('b', {}, t('Description for programmers')), h('small', {}, 'OpenAPI, /api/v1'))))),
      section(t('Calls to other programs'), h('span', { class: 'count' }, `${hooks.length} / 10`), h('div', { class: 'list' }, hooks.map((k) => row('share', k.host, h('span', { class: k.problem ? 'late' : '' }, !k.on && k.fails >= 20 ? t('Turned off after 20 failures. {problem}', { problem: t(k.problem) }) : !k.on ? t('Turned off') : t(k.problem || '') || (k.at ? t('worked {time}', { time: D.ago(k.at) }) : t('No call yet'))), () => call(k), icon('right'))),
        row('plus', t('New address'), t('Is called when something changes. Says what kind of thing, never the content.'), newCall))))
  }

  async function open(kind) {
    const a = apps()[kind], c = list.find((x) => x.kind === kind), o = c?.options || {}
    let choices = {}
    if (c && (a.choose || a.one) && (kind !== 'google' || c.signed_in)) { toast(t('Asking {name} …', { name: a.name })); try { choices = await api('GET', `connections/${kind}/choices`) || {} } catch (e) { fail(e) } document.querySelector('.toast')?.remove() }
    if (page.gone) return
    const lists = rows('shopping_lists').filter((l) => !l.saved)
    const picks = Object.entries(a.choose || {}).filter(([k]) => choices[k]?.length)
    const manyOf = ([k, label]) => ({ name: k, type: 'ticks', label, options: choices[k].map((x) => [x.id, x.name]) })
    const oneOf = ([k, [from, label]]) => choices[from]?.length && { name: k, type: 'pick', menu: true, label, options: [['', t('Choose')], ...choices[from].map((x) => [x.id, x.name])] }
    const fields = [
      kind === 'google' && !c?.signed_in && { type: 'only', el: h('details', { class: 'field hints', open: !c }, h('summary', {}, t('What to do at Google, once')), h('ol', {}, [t('Open console.cloud.google.com and make a project.'), t('Turn on the Google Calendar API for it.'), t('Set up the consent screen, add yourself as a test user or publish it.'), t('Make a client ID of the type “Web application” with the address below.')].map((x) => h('li', {}, x))), h('input', { readonly: true, value: back, 'aria-label': t('Address for Google'), onclick: (e) => copy(back, e.target) })) },
      !a.fixed && { name: 'address', label: t('Address'), input: 'url', need: !c, placeholder: c ? c.host : 'https://', hint: c ? t('Leave it empty to keep it.') : t('As you open it in the browser.') },
      a.login && { name: 'login', label: a.login, input: 'text', need: !c },
      { name: 'key', label: a.key, input: 'password', auto: 'off', need: !c, hint: c ? t('It is stored encrypted and not shown. Leave it empty to keep it.') : a.help },
      ...(a.options || []),
      a.from && { name: 'from', type: 'pick', label: t('Photos'), options: [['all', t('All')], ['favourites', t('Favourites')], ['albums', t('Albums')]] },
      ...picks.map(manyOf), ...Object.entries(a.one || {}).map(oneOf),
      a.to && lists.length > 1 && { name: 'to_list', type: 'pick', menu: true, label: t('Put shopping on'), options: lists.map((l) => [l.id, l.name]) },
      !a.still && (kind !== 'google' || c?.signed_in) && { name: 'every', type: 'pick', menu: true, label: t('Update by itself'), options: often() },
      a.after && picks.length > 0 && { type: 'only', el: h('p', { class: 'field wide hint' }, a.after) },
    ]
    const values = { address: '', login: c?.login || '', key: '', every: c?.every || 'hour', from: 'all', ...Object.fromEntries((a.options || []).map((x) => [x.name, true])), ...o }
    const dialog = form(a.name, fields, values, {
      label: c ? t('Save') : t('Connect'),
      save: async ({ address, login, key, every, ...options }) => {
        const r = await api('POST', 'connections/' + kind, { address, login, key, every: every || 'hour', options })
        await again()
        if (kind === 'google' && !c?.signed_in) { location.href = (await api('POST', 'google/start')).open; return }
        const more = !c && Object.keys({ ...a.choose, ...Object.fromEntries(Object.values(a.one || {}).map(([x]) => [x, 1])) }).some((k) => r.choices?.[k]?.length)
        if (more) return setTimeout(() => open(kind)) // now it is known what can be chosen
        toast(t('{name} is connected.', { name: a.name }))
        if (!a.still) update(kind, true)
      },
      remove: c ? async () => { if (!await ask(t('Disconnect {name}?', { name: a.name }), kind === 'google' ? t('Our events are removed from the calendar there.') : kind === 'nextcloud' ? t('Its calendars disappear from ours.') : t('What was taken over stays here.'), t('Disconnect'))) return false; await api('DELETE', 'connections/' + kind); await again() } : null, removeLabel: t('Disconnect'),
    })
    if (c && !a.still) dialog.querySelector('.fields').prepend(h('div', { class: 'field wide connect-state' }, c.problem && h('p', { class: 'problem' }, t(c.problem)), kind === 'google' && !c.signed_in ? h('button', { type: 'button', class: 'big', onclick: async () => { try { location.href = (await api('POST', 'google/start')).open } catch (e) { fail(e) } } }, t('Sign in at Google')) : h('button', { type: 'button', class: 'big quiet', onclick: () => { dialog.close(); update(kind) } }, icon('repeat'), t('Update now'))))
  }
  async function update(kind, quiet) {
    if (!quiet) toast(t('Updating …'))
    try { const n = await api('POST', `connections/${kind}/sync`); toast(n.added + n.changed + n.removed ? t('Updated: {a} new, {b} changed, {c} removed', { a: n.added, b: n.changed, c: n.removed }) : t('Everything is up to date.')) } catch (e) { fail(e) }
    again().catch(() => {})
  }

  function display(s) {
    const names = { today: t('Today'), tomorrow: t('Tomorrow'), meals: t('Meals'), people: t('Who is where'), tasks: t('Tasks'), shopping: t('Shopping'), notes: t('Notes') }
    let order = Object.keys(names).map((id) => ({ id, on: true })), size = 'normal', reload = '15', code = lang.code
    sheet(s.name, (body, close) => {
      const input = h('input', { readonly: true, 'aria-label': t('Link'), onclick: (e) => e.target.select() }), box = h('div', { class: 'list' }), go = h('a', { class: 'big', target: '_blank', rel: 'noopener' }, t('Open'))
      const make = () => {
        const q = new URLSearchParams(), on = order.filter((b) => b.on).map((b) => b.id)
        if (on.join() !== Object.keys(names).join()) q.set('blocks', on.join())
        if (size !== 'normal') q.set('size', size)
        if (reload !== '15') q.set('reload', reload)
        if (code !== 'en') q.set('lang', code)
        input.value = go.href = s.link + (q.size ? '?' + q.toString().replaceAll('%2C', ',') : '')
      }
      const swap = (i, to) => { order.splice(to, 0, ...order.splice(i, 1)); paint(); make() }
      const paint = () => fill(box, order.map((b, i) => h('div', { class: 'row' }, h('label', { class: 'grow check-line' }, h('input', { type: 'checkbox', checked: b.on, onchange: (e) => { b.on = e.target.checked; make() } }), h('span', {}, names[b.id])),
        h('button', { type: 'button', class: 'round', disabled: !i, 'aria-label': t('Move {name} up', { name: names[b.id] }), onclick: () => swap(i, i - 1) }, icon('up')), h('button', { type: 'button', class: 'round', disabled: i === order.length - 1, 'aria-label': t('Move {name} down', { name: names[b.id] }), onclick: () => swap(i, i + 1) }, icon('down')))))
      const pick = (label, options, value, run) => h('label', { class: 'row' }, h('span', { class: 'grow' }, label), h('select', { class: 'plain', onchange: (e) => { run(e.target.value); make() } }, options.map(([k, name]) => h('option', { value: k, selected: k === value }, name))))
      paint()
      make()
      body.append(h('p', { class: 'ask' }, t('Whoever has this link sees the family’s day, but can’t change anything. Your choices below become part of the link.')), h('div', { class: 'field' }, input),
        h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'big', onclick: () => copy(input.value, input) }, t('Copy')), go),
        h('h3', { class: 'day-name' }, t('What it shows')), box, h('div', { class: 'list gap' },
          pick(t('Text'), [['small', t('Small')], ['normal', t('Normal')], ['large', t('Large')], ['huge', t('Very large')]], size, (v) => { size = v }),
          pick(t('Loads again'), [['5', tn(5, 'every {n} minute', 'every {n} minutes')], ['15', tn(15, 'every {n} minute', 'every {n} minutes')], ['60', t('every hour')], ['0', t('Never')]], reload, (v) => { reload = v }),
          Object.keys(languages).length > 1 && pick(t('Language'), Object.entries(languages).map(([k, [name]]) => [k, name]), code, (v) => { code = v })),
        h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'big quiet red', onclick: async () => { if (!await ask(t('Delete this link?'), t('The screen that uses it shows nothing from now on.'), t('Delete'))) return; try { await api('DELETE', 'screens/' + s.id); close(); await again() } catch (e) { fail(e) } } }, icon('trash'), t('Delete'))))
    })
  }

  const kindName = (k) => ({ shopping: t('Shopping'), pantry: t('Pantry'), tasks: t('Tasks'), events: t('Events'), meals: t('Meals'), notes: t('Notes'), recipes: t('Recipes'), family: t('Family'), planning: t('Week plan'), budget: t('Budget'), posts: t('Posts'), contacts: t('Contacts') })[k] || k
  function newCall() {
    form(t('New address'), [{ name: 'address', label: t('Address'), input: 'url', need: true, placeholder: 'https://', focus: true }, { name: 'kinds', type: 'ticks', label: t('Call it when this changes'), options: kinds.map((k) => [k, kindName(k)]), hint: t('Nothing chosen means everything.') }], {}, { label: t('Add'), save: async (v) => { const r = await api('POST', 'hooks', v); await again(); setTimeout(() => once(t('Secret for checking the calls'), t('It is shown only this once. The other program can check with it that a call really comes from here.'), r.secret)) } })
  }
  function call(k) {
    sheet(k.host, (body, close) => {
      const act = (name, label, run) => h('button', { type: 'button', class: 'choice', onclick: async () => { try { await run(); close() } catch (e) { fail(e) } again().catch(() => {}) } }, icon(name), h('span', {}, h('b', {}, label)))
      body.append(h('p', { class: 'ask' }, t('For: {kinds}', { kinds: k.kinds.length ? k.kinds.map(kindName).join(', ') : t('everything') }) + (k.code ? '. ' + t('Last answer: {code}', k) : '')), k.problem ? h('p', { class: 'problem' }, t(k.problem)) : '', h('div', { class: 'choices' },
        act('check', t('Send a test call'), async () => { await api('PATCH', 'hooks/' + k.id, { test: true }); toast(t('It worked.')) }),
        act(k.on ? 'close' : 'check', k.on ? t('Turn off') : t('Turn on'), () => api('PATCH', 'hooks/' + k.id, { on: !k.on })),
        act('trash', t('Delete'), () => api('DELETE', 'hooks/' + k.id))))
    })
  }

  await get()
  if (page.gone) return
  draw()
  page.live(['connections'], () => again().catch(() => {}))
  const said = google()[page.params[0]]
  if (said) { history.replaceState(null, '', '#/connections'); toast(said); if (page.params[0] === 'google-connected') open('google') }
}

/** Where is it? Asks Homebox. */
export async function where(page) {
  const area = h('div')
  let timer, asked = 0
  const input = h('input', { type: 'search', placeholder: t('For example drill'), 'aria-label': t('What are you looking for?'), autocomplete: 'off', oninput: () => { clearTimeout(timer); timer = setTimeout(look, 350) } })
  page.stage.append(h('form', { class: 'quick', onsubmit: (e) => { e.preventDefault(); look() } }, input, h('button', { type: 'submit', class: 'round', 'aria-label': t('Search') }, icon('search'))))
  page.body.append(area)
  const start = () => fill(area, empty('search', t('What are you looking for?'), t('Homebox knows where it is kept.')))
  async function look() {
    const q = input.value.trim(), mine = ++asked
    if (!q) return start()
    try {
      const l = await api('GET', 'inventory?q=' + encodeURIComponent(q))
      if (mine !== asked || page.gone) return
      fill(area, l.length ? h('div', { class: 'list' }, l.map((i) => h('div', { class: 'row' }, icon('pin'), h('span', { class: 'grow' }, h('b', {}, i.name), h('small', {}, i.place || t('No place given'))), i.quantity > 1 && h('span', { class: 'amount-tag' }, String(i.quantity))))) : empty('search', t('Nothing found')))
    } catch (e) { fail(e) }
  }
  start()
  input.focus()
}
export const connected = (kind) => (state.hello?.connected || []).includes(kind)
