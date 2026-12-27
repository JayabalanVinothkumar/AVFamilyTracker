import { h, fill, icon, D, api, app, state, me, isParent, need, rows, save, remove, forget, load, announce, shows, currency } from './base.js'
import { t, tn, lang, languages, useLanguage } from './texts.js'
import { form, ask, choose, sheet, toast, fail, section, segments, face, sendPicture } from './ui.js'
import { copy, editPerson } from './around.js'
import { helperSettings } from './helper.js'

const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone
const row = (name, label, detail, run) => h('button', { type: 'button', class: 'row', onclick: async () => { try { await run() } catch (e) { fail(e) } } }, icon(name), h('span', { class: 'grow' }, h('b', {}, label), detail && h('small', {}, detail)))

export default async function settings(page) {
  await need('outside_calendars')
  const area = h('div')
  page.body.append(area)
  let push = null, link = ''
  const get = async () => { [push, link] = await Promise.all([api('GET', 'notifications').catch(() => null), api('GET', 'calendar/link').then((r) => r.link).catch(() => '')]) }
  const mine = async () => (await navigator.serviceWorker?.ready)?.pushManager?.getSubscription()
  let here = null
  const draw = () => fill(area, you(), look(), notifications(), thisPhone(), calendars(), isParent() && app === 'family' && household(), h('p', { class: 'version' }, 'VA Family Tracker ' + state.hello.release))

  const topics = () => [['events', t('Calendar reminders')], ['tasks', t('Tasks given to you')], ['birthdays', t('Birthdays')], ...(isParent() ? [['money', t('Budget limits')], ['family', t('Requests to join')]] : []), ['posts', t('Family posts')]].filter(([k]) => app === 'family' || k === 'events')
    .map(([k, text]) => h('label', { class: 'row' }, h('span', { class: 'grow' }, text), h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: push.wants[k], onchange: async (e) => { push.wants[k] = e.target.checked; try { await api('PATCH', 'notifications', push.wants) } catch (err) { fail(err) } } })))

  // The Android app brings its own notifications, see phone.go.
  const phone = window.VAPhone
  function phoneNotifications() {
    const p = window.look.phone(), on = p.wants && p.allowed
    return section(t('Notifications'), null, h('div', { class: 'list' },
      h('label', { class: 'row' }, icon('bell'), h('span', { class: 'grow' }, h('b', {}, t('On this device')), h('small', {}, t('Reminders come to the minute, the rest within about 15 minutes.'))), h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: on, onchange: (e) => phone.notifications(e.target.checked) })),
      push && on && topics(),
      on && row('check', t('Send a test'), null, () => phone.test(t('Notifications work'), t('Sent to you, {name}, from VA Family.', me()))),
      row('gear', t('Sound and more'), t('In the settings of the phone'), () => phone.phoneSettings())))
  }
  function thisPhone() {
    if (!phone) return null
    return section(t('This phone'), null, h('div', { class: 'list' },
      row('link', t('Change the address of the server'), window.look.phone().address, () => phone.change()),
      row('close', t('Forget the server'), t('Signs out and empties this app'), async () => { if (!await ask(t('Forget the server?'), t('Everything stays on the server. You need the address and your password to come back.'), t('Forget'))) return; await api('POST', 'sign-out').catch(() => {}); await forget().catch(() => {}); phone.forget() })))
  }

  function notifications() {
    if (phone) return phoneNotifications()
    const can = 'PushManager' in window && 'Notification' in window && 'serviceWorker' in navigator
    if (!can) return section(t('Notifications'), null, h('p', { class: 'calm' }, /iPhone|iPad/.test(navigator.userAgent) && !standalone() ? t('On an iPhone, first add the app to the Home Screen: in Safari tap Share, then “Add to Home Screen”. Open it from there and come back to this page.') : t('This browser can’t show notifications.')))
    return section(t('Notifications'), null, app === 'calendar' && h('p', { class: 'hint' }, t('Turn them on in only one of the two apps on this phone, or reminders come twice.')),
      h('div', { class: 'list' }, h('label', { class: 'row' }, icon('bell'), h('span', { class: 'grow' }, h('b', {}, t('On this device'))), h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: !!here, onchange: async (e) => { e.target.disabled = true; try { await (e.target.checked ? on() : off()) } catch (err) { fail(err) } here = await mine(); await get(); draw() } })),
        push && here && topics(),
        here && row('check', t('Send a test'), t('It should arrive within a few seconds.'), async () => { await api('POST', 'notifications/test'); toast(t('Sent')) })))
  }
  async function on() {
    const answer = await Notification.requestPermission()
    if (answer !== 'granted') throw new Error(t('Notifications are blocked. Allow them for this app in the settings of the phone.'))
    const reg = await navigator.serviceWorker.ready
    const { key } = await api('GET', 'notifications')
    const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw })
    await api('POST', 'notifications', { ...sub.toJSON(), app })
  }
  async function off() {
    const sub = await mine()
    if (!sub) return
    await api('DELETE', 'notifications', { endpoint: sub.endpoint })
    await sub.unsubscribe()
  }

  function calendars() {
    const edit = (c) => form(c.id ? t('Edit calendar') : t('Follow a calendar'), [{ name: 'name', label: t('Name'), need: true, placeholder: t('For example School holidays') },
      { name: 'url', label: t('Link to the calendar'), input: 'url', need: !c.id, hint: c.id ? t('It is stored encrypted and not shown. Leave it empty to keep it.') : t('A link that ends in .ics or starts with webcal://') },
      !c.id && { type: 'only', el: h('details', { class: 'field hints' }, h('summary', {}, t('Where do I find the link?')), h('ul', {}, [t('Google: on a computer, Settings, choose the calendar, “Secret address in iCal format”.'), t('Outlook: Settings, Calendar, Shared calendars, publish it and copy the ICS link.'), t('Apple: tap the i next to the calendar, turn on “Public calendar”, then “Share link”.'), t('Schools, clubs and waste collection often offer “Subscribe” or “iCal” on their page.')].map((x) => h('li', {}, x)))) },
      { name: 'color', type: 'color', label: t('Colour') }, { name: 'people', type: 'people', label: t('Who is it about?') }, { name: 'by_name', type: 'yes', label: t('Recognise people in the titles'), hint: t('By name or nickname. Otherwise the people above are used.') }, { name: 'hidden', type: 'yes', label: t('Hide for now') }],
    { color: '#0E9C86', ...c, url: '' }, { save: async (v) => { await save('outside_calendars', c.id, v); toast(t('The events appear in a moment.')) }, remove: c.id ? () => remove('outside_calendars', c.id) : null })
    const file = h('input', { type: 'file', class: 'sr', accept: '.ics,text/calendar', onchange: async () => { const f = file.files[0]; file.value = ''; if (f) try { await takeFile(f) } catch (e) { fail(e) } } })
    return section(t('Calendars'), null, h('div', { class: 'list' },
      rows('outside_calendars').map((c) => h(isParent() ? 'button' : 'div', { class: 'row item', type: isParent() ? 'button' : null, css: { '--bar': c.color || '#7A6472' }, onclick: isParent() ? () => edit(c) : null }, h('span', { class: 'grow' }, h('b', {}, c.name), h('small', { class: c.problem ? 'late' : '' }, t(c.problem || '') || (c.hidden ? t('Hidden') : c.checked_at ? tn(c.events, '{n} event', '{n} events') + ', ' + t('updated {time}', { time: D.ago(c.checked_at) }) : t('Loading')))))),
      isParent() && rows('outside_calendars').length > 0 && row('repeat', t('Refresh now'), t('Happens by itself every 30 minutes'), async () => { await api('POST', 'calendar/refresh'); toast(t('The events appear in a moment.')) }),
      isParent() && row('link', t('Follow a calendar'), t('School holidays, a club or another calendar'), () => edit({})),
      row('save', t('Import a calendar file'), t('Copies the events of an .ics file into ours'), () => file.click()), file,
      link ? h('a', { class: 'row', href: link.replace(/^https?:/, 'webcal:') }, icon('calendar'), h('span', { class: 'grow' }, h('b', {}, t('Add to the calendar app of this device')), h('small', {}, t('Subscribes to the family calendar')))) : null, link ? row('share', t('Copy the private link'), t('For Google, Outlook and other apps'), () => copy(link)) : null, link ? h('a', { class: 'row', href: link, download: 'family.ics' }, icon('save'), h('span', { class: 'grow' }, h('b', {}, t('Download as a calendar file')))) : null,
      isParent() && row('share', link ? t('Replace the private link') : t('Show our calendar in another app'), link ? t('The old link stops working') : t('Makes a private link for the calendar app of a phone'), async () => { if (link && !await ask(t('Replace the link?'), t('Phones that use the old one stop getting updates.'), t('Replace'))) return; link = (await api('POST', 'calendar/link', {})).link; draw(); copy(link) }),
      isParent() && link && row('close', t('Turn the link off'), null, async () => { if (!await ask(t('Turn the link off?'), t('Phones that use it stop getting updates.'), t('Turn off'))) return; link = (await api('POST', 'calendar/link', { off: true })).link; draw() })))
  }

  async function takeFile(f) {
    const r = await api('POST', 'calendar/import?try=1', f)
    const line = (n, text) => n > 0 && h('li', {}, text)
    sheet(t('Import “{name}”?', { name: f.name }), (body, close) => {
      const names = h('input', { type: 'checkbox', class: 'switch', role: 'switch' })
      const go = h('button', { type: 'button', class: 'big', disabled: !(r.added + r.updated), onclick: async () => { go.disabled = true; try { const d = await api('POST', 'calendar/import' + (names.checked ? '?names=1' : ''), f); await load('events', true); close(); toast([d.added > 0 && tn(d.added, '{n} event added', '{n} events added'), d.updated > 0 && t('{n} updated', { n: d.updated }), d.failed > 0 && t('{n} could not be read', { n: d.failed })].filter(Boolean).join(', ') || t('Nothing new')) } catch (e) { go.disabled = false; fail(e) } } }, t('Import'))
      body.append(h('ul', { class: 'plain-list' }, line(r.added, tn(r.added, '{n} new event', '{n} new events')), line(r.updated, t('{n} changed since the last import', { n: r.updated })), line(r.known, t('{n} here already', { n: r.known })), line(r.several, t('{n} name several people', { n: r.several })), line(r.nobody, t('{n} name nobody from the family', { n: r.nobody })), line(r.failed, t('{n} can’t be read', { n: r.failed }))),
        h('label', { class: 'switch-row' }, h('span', {}, t('Give them to the people named in the title')), names), h('div', { class: 'buttons' }, go, h('button', { type: 'button', class: 'big quiet', onclick: close }, t('Cancel'))))
    })
  }

  // The look belongs to this device, the week and the language to the person.
  function look() {
    const l = window.look.get()
    const pick = (label, key, options) => h('div', { class: 'row stack' }, h('span', {}, label), segments(options, l[key] || options[0][0], (v) => { window.look.set({ [key]: v === options[0][0] ? undefined : v }); draw() }, label))
    const accents = [['', t('A colour for every page')], ['coral', t('Coral')], ['blue', t('Blue')], ['green', t('Green')], ['violet', t('Violet')], ['orange', t('Orange')], ['slate', t('Grey')], ...(window.look.phone().colors ? [['phone', t('Like the phone')]] : [])]
    const prefs = async (v) => { state.hello.prefs = await api('PATCH', 'me', v); announce('hello') }
    return section(t('Look'), h('span', { class: 'count' }, t('for this device')), h('div', { class: 'list' },
      pick(t('Light or dark'), 'theme', [['auto', t('Like the device')], ['light', t('Light')], ['dark', t('Dark')]]),
      h('div', { class: 'row stack' }, h('span', {}, t('Colour')), h('div', { class: 'swatches' }, accents.map(([k, name]) => h('button', { type: 'button', class: 'swatch accent-' + (k || 'rooms'), 'aria-label': name, title: name, 'aria-pressed': String((l.accent || '') === k), onclick: () => { window.look.set({ accent: k || undefined }); draw() } })))),
      pick(t('Text'), 'size', [['normal', t('Normal')], ['large', t('Large')]]), pick(t('Corners'), 'corners', [['round', t('Round')], ['square', t('Square')]]), pick(t('Spacing'), 'density', [['auto', t('Automatic')], ['compact', t('Tight')], ['roomy', t('Roomy')]]),
      app === 'family' && h('div', { class: 'wide-only' }, pick(t('Menu'), 'nav', [['side', t('Full')], ['left', t('Left')], ['right', t('Right')], ['bottom', t('Bottom')]])),
      Object.keys(languages).length > 1 && h('label', { class: 'row' }, h('span', { class: 'grow' }, t('Language')), h('select', { class: 'plain', onchange: async (e) => { try { await prefs({ language: e.target.value }); localStorage.setItem('language', e.target.value); location.reload() } catch (err) { fail(err) } } }, Object.entries(languages).map(([k, [name]]) => h('option', { value: k, selected: k === lang.code }, name)))),
      h('label', { class: 'row' }, h('span', { class: 'grow' }, t('The week starts on')), h('select', { class: 'plain', onchange: (e) => prefs({ week_start: e.target.value === '' ? null : +e.target.value }).catch(fail) }, [['', t('Automatic')], ...weekNames()].map(([k, name]) => h('option', { value: String(k), selected: String(state.hello.prefs?.week_start ?? '') === String(k) }, name))))))
  }

  function you() {
    const leave = async (path) => { const sub = await Promise.race([mine(), new Promise((r) => setTimeout(r, 1500))]).catch(() => null); await api('POST', path); await sub?.unsubscribe().catch(() => {}); localStorage.removeItem('hello'); await forget(); location.reload() }
    const setPhoto = async (picture) => { await api('PATCH', 'me', { picture }); await load('people', true); announce('people'); draw() }
    const photo = h('input', { type: 'file', accept: 'image/*', class: 'sr', onchange: async () => { try { if (photo.files[0]) await setPhoto(await sendPicture(photo.files[0], 500)) } catch (e) { fail(e) } } })
    return section(t('You'), null, h('div', { class: 'list' },
      h('div', { class: 'row' }, face(rows('people').find((p) => p.id === me().id)), h('span', { class: 'grow' }, h('b', {}, me().name), h('small', {}, me().email)), photo, h('button', { type: 'button', class: 'link', onclick: async () => {
        const had = rows('people').find((p) => p.id === me().id)?.picture
        const what = had ? await choose(t('Your photo'), [{ value: 'new', label: t('Change the picture'), icon: 'camera' }, { value: 'none', label: t('Remove picture'), icon: 'trash' }]) : 'new'
        if (what === 'new') photo.click()
        if (what === 'none') setPhoto('').catch(fail)
      } }, t('Photo'))),
      row('gear', state.hello.has_password === false ? t('Set a password') : t('Change the password'), null, () => form(state.hello.has_password === false ? t('Set a password') : t('Change the password'), [state.hello.has_password !== false && { name: 'old', label: t('Current password'), input: 'password', auto: 'current-password', need: true }, { name: 'new', label: t('New password'), input: 'password', auto: 'new-password', need: true, hint: t('At least 10 characters. Your other devices are signed out.') }], {}, { save: async (v) => { await api('POST', 'password', v); toast(t('The password was changed.')) } })),
      state.hello.door?.name && (state.hello.linked ? row('link', t('Unlink {name}', state.hello.door), t('You then sign in with your password only'), async () => { if (!await ask(t('Unlink {name}?', state.hello.door), null, t('Unlink'))) return; await api('DELETE', 'outside'); toast(t('Unlinked')); announce('hello') }) : h('a', { class: 'row', href: '/api/outside/start?for=link&app=' + app }, icon('link'), h('span', { class: 'grow' }, h('b', {}, t('Link {name}', state.hello.door)), h('small', {}, t('Then you can sign in with it too'))))),
      row('left', t('Sign out'), null, () => leave('sign-out')),
      row('close', t('Sign out everywhere'), t('On all your phones and computers'), async () => { if (await ask(t('Sign out everywhere?'), null, t('Sign out'))) await leave('sign-out-everywhere') }),
      app === 'family' && row('trash', t('Leave the family'), t('Your sign-in is deleted, what you wrote stays'), async () => { if (!await ask(t('Leave the family?'), t('Your account is deleted. The calendar, tasks and everything else stay with the family. To come back you need a new invite.'), t('Leave'))) return; await api('DELETE', `people/${me().id}/login`); localStorage.removeItem('hello'); await forget(); location.reload() })))
  }

  async function change(v) { state.hello.family = await api('PATCH', 'family', v); toast(t('Saved')); draw() }
  const kinds = () => ({ people: t('People'), contacts: t('Contacts'), events: t('Events'), tasks: t('Tasks'), week_plan: t('Week plan'), shopping_items: t('Shopping'), pantry: t('Pantry'), recipes: t('Recipes'), meals: t('Meals'), transactions: t('Bookings'), regular_payments: t('Regular payments'), accounts: t('Accounts'), points: t('Points'), notes: t('Notes'), posts: t('Posts'), pictures: t('Pictures') })
  // A file of the earlier app is shown first: how much comes over, what does not, and who is who.
  async function moveIn(f) {
    const roles = { parent: t('Parent'), child: t('Child'), student: t('Student'), other: t('Other') }, chosen = {}
    const send = (save) => api('POST', 'import?' + new URLSearchParams({ people: JSON.stringify(chosen), ...(save ? { save: 1 } : {}) }), f)
    const facts = (r) => {
      const names = kinds(), sum = (key) => Object.entries(r.counts).map(([k, v]) => [names[k] || t('Other'), v[key]]).reduce((all, [k, v]) => all.set(k, (all.get(k) || 0) + v), new Map())
      const lines = (key) => [...sum(key)].filter(([, n]) => n > 0).sort(([a], [b]) => (a === t('Other')) - (b === t('Other'))).map(([k, n]) => `${k}: ${n}`)
      const block = (title, l, late) => l.length > 0 && h('div', { class: 'facts' }, h('h3', {}, title), h('ul', { class: 'plain-list' + (late ? ' late' : '') }, l.slice(0, 60).map((x) => h('li', {}, x)), l.length > 60 && h('li', {}, t('and {n} more', { n: l.length - 60 }))))
      const known = [...sum('known').values()].reduce((a, b) => a + b, 0)
      return [block(t('New here'), lines('added')), block(t('Brought up to date'), lines('changed')), known > 0 && h('p', { class: 'calm' }, t('{n} were here already', { n: known })),
        block(t('Can’t be taken over'), [...r.left.map((x) => `${names[x.part] || t('Other')}: ${x.name || '?'}. ${t(x.why)}`), ...r.remarks.map((x) => t(x.text, { n: x.n }))], true)]
    }
    const first = await send()
    sheet(t('Move in from the earlier app'), (body, close) => {
      const list = h('div', {}), who = h('div', { class: 'list' }), go = h('button', { type: 'button', class: 'big' }, t('Take it over'))
      const draw = (r) => fill(list, facts(r))
      fill(who, first.people.map((p) => h('label', { class: 'row' }, h('span', { class: 'grow' }, h('b', {}, p.name), h('small', {}, roles[p.role])), h('select', { class: 'plain', onchange: async (e) => { chosen[p.id] = e.target.value; go.disabled = true; try { draw(await send()) } catch (x) { fail(x) } go.disabled = false } },
        h('option', { value: 'new', selected: !p.person }, t('Someone new')), rows('people').map((x) => h('option', { value: x.id, selected: x.id === p.person }, x.name))))))
      go.onclick = async () => {
        go.disabled = true
        go.textContent = t('Loading') + ' …'
        try {
          const r = await send(true)
          close()
          sheet(t('Import finished'), (done, shut) => done.append(...facts(r).filter(Boolean), h('p', { class: 'calm' }, t('Next: invite the family on the Family page, follow your calendars again and set up connections. A copy from before is in the backups.')), h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'big', onclick: () => { shut(); location.reload() } }, t('Done')))))
        } catch (e) { go.disabled = false; go.textContent = t('Take it over'); fail(e) }
      }
      draw(first)
      body.append(h('p', { class: 'calm' }, t('Nothing is saved yet. This is what the file would bring.')), h('div', { class: 'facts' }, h('h3', {}, t('Who is who?')), who), list,
        h('p', { class: 'calm' }, t('Times are read as times in {zone}. Sign-ins, followed calendars and connections are not part of the file.', { zone: first.zone.replace(/_/g, ' ') })),
        h('div', { class: 'buttons' }, go, h('button', { type: 'button', class: 'big quiet', onclick: close }, t('Cancel'))))
    })
  }
  const restore = h('input', { type: 'file', class: 'sr', accept: '.json,application/json', onchange: async () => {
    const f = restore.files[0]
    restore.value = ''
    if (!f) return
    try {
      if ((await f.slice(0, 200).text()).includes('"openfamily-portable"')) return await moveIn(f)
      if (!await ask(t('Import “{name}”?', { name: f.name }), t('What exists here stays as it is. What is missing is added.'), t('Import'), false)) return
      const r = await api('POST', 'import', f), names = kinds()
      const other = Object.entries(r.added).filter(([k]) => !names[k]).reduce((n, [, v]) => n + v, 0)
      sheet(t('Import finished'), (body, close) => body.append(h('ul', { class: 'plain-list' }, Object.entries(r.added).filter(([k]) => names[k]).map(([k, v]) => h('li', {}, `${names[k]}: ${v}`)), other > 0 && h('li', {}, `${t('Other')}: ${other}`), h('li', {}, t('{n} were here already', { n: r.known })), r.failed > 0 && h('li', { class: 'late' }, t('{n} could not be taken over', { n: r.failed }))), h('div', { class: 'buttons' }, h('button', { type: 'button', class: 'big', onclick: () => { close(); location.reload() } }, t('Done')))))
    } catch (e) { fail(e) }
  } })

  function household() {
    const b = state.hello.backup || {}
    return section(t('Household'), null, h('div', { class: 'list' },
      row('home', state.hello.family_name, t('Change the family name'), () => form(t('Family name'), [{ name: 'name', label: t('Name'), need: true }], { name: state.hello.family_name }, { save: async (v) => { await api('PATCH', 'family', v); state.hello.family_name = v.name; draw() } })),
      row('wallet', t('Currency'), currencyName(currency()), () => form(t('Currency'), [{ name: 'currency', type: 'pick', menu: true, label: t('Currency'), options: currencies.map((c) => [c, currencyName(c)]), hint: t('Amounts are not converted, only the sign changes.') }], { currency: currency() }, { save: change })),
      row('clock', t('Time zone'), D.zone.replace(/_/g, ' '), () => form(t('Time zone'), [{ name: 'zone', type: 'pick', menu: true, label: t('Time zone'), options: zones().map((z) => [z, z.replace(/_/g, ' ')]), hint: t('Reminders and calendar links follow it. This device is in {zone}.', { zone: Intl.DateTimeFormat().resolvedOptions().timeZone }) }], { zone: D.zone }, { save: change })),
      row('filter', t('Parts of the app'), hiddenNames() || t('Everything is shown'), () => form(t('Parts of the app'), partFields(), partValues(), { save: (v) => change({ hidden: Object.keys(v).filter((k) => !v[k]) }) })),
      shows('connections') && h('a', { class: 'row', href: '#/connections' }, icon('link'), h('span', { class: 'grow' }, h('b', {}, t('Connections')), h('small', {}, t('Other apps, display links and access keys')))),
      shows('helper') && row('wand', t('AI helper'), state.hello.helper ? t('Turned on') : t('Makes entries from a sentence. Off until you set it up.'), () => helperSettings()),
      restore, row('up', t('Import a file'), t('An export of this app or of the earlier one'), () => restore.click()),
      h('div', { class: 'row' }, icon('clock'), h('span', { class: 'grow' }, h('b', {}, t('Nightly backup')), h('small', { class: b.problem ? 'late' : '' }, t(b.problem || '') || (b.last ? t('Last on {day}. {n} kept, 30 days at most.', { day: D.short(b.last), n: b.count }) : t('The first one runs tonight.'))))),
      h('a', { class: 'row', href: '/api/backup', download: '' }, icon('save'), h('span', { class: 'grow' }, h('b', {}, t('Download a backup')), h('small', {}, t('Keep one outside the server from time to time.')))),
      h('a', { class: 'row', href: '/api/export', download: '' }, icon('share'), h('span', { class: 'grow' }, h('b', {}, t('Export all data')), h('small', {}, t('A readable file with everything except passwords'))))))
  }

  await get()
  if (page.gone) return
  page.live(['outside_calendars', 'hello'], draw)
  const back = () => { if (area.isConnected) draw(); else removeEventListener('va-phone', back) } // from the settings of the phone
  if (phone) addEventListener('va-phone', back)
  mine().then((s) => { here = s; if (!page.gone) draw() }).catch(() => {})
}

// ---- Shared with the guided start ----

const currencies = ['EUR', 'USD', 'GBP', 'CHF', 'CAD', 'AUD', 'JPY', 'CNY', 'INR', 'BRL', 'RUB', 'ARS']
const currencyName = (c) => { try { const n = new Intl.DisplayNames(lang.locale, { type: 'currency' }).of(c); return n[0].toUpperCase() + n.slice(1) } catch { return c } }
const zones = () => { const all = Intl.supportedValuesOf?.('timeZone') || ['Europe/Berlin', 'Europe/London', 'Asia/Kolkata', 'America/New_York']; return [...new Set([D.zone, ...all])].sort() }
const weekNames = () => [0, 1, 2, 3, 4, 5, 6].map((i) => [i, D.fmt(D.add('2026-12-21', i), { weekday: 'long' })])
const parts = () => [['budget', t('Budget')], ['pocket', t('Pocket money')], ['meals', t('Meals')], ['recipes', t('Recipes')], ['pantry', t('Pantry')], ['week', t('Week plan')], ['notes', t('Notes and posts')], ['wall', t('Wall display')], ['connections', t('Connections')], ['helper', t('AI helper')]]
const partFields = () => parts().map(([name, label]) => ({ name, type: 'yes', label }))
const partValues = () => Object.fromEntries(parts().map(([k]) => [k, shows(k)]))
const hiddenNames = () => { const l = parts().filter(([k]) => !shows(k)).map(([, n]) => n); return l.length ? t('Hidden: {names}', { names: l.join(', ') }) : '' }

/** The first minutes: three steps, all of them optional. */
export function guide(root) {
  return new Promise((done) => {
    let step = 0
    const finish = async () => { try { state.hello.family = await api('PATCH', 'family', { started: true }) } catch { localStorage.setItem('guide-later', '1') } done() }
    const frame = (title, intro, content, next = t('Continue')) => fill(root, h('div', { class: 'door guide' }, h('div', { class: 'card' },
      h('p', { class: 'count' }, t('Step {a} of {b}', { a: step + 1, b: 3 })), h('h1', {}, title), h('p', {}, intro), content,
      h('div', { class: 'buttons' }, step > 0 && h('button', { type: 'button', class: 'big quiet', onclick: () => { step--; show() } }, t('Back')), h('button', { type: 'button', class: 'big', onclick: () => { step++; show() } }, next)), step < 3 && h('button', { type: 'button', class: 'link', onclick: finish }, t('Skip, I’ll look around by myself')))))
    const l = () => window.look.get()
    async function show() {
      if (step === 0) frame(t('How should it look?'), t('You can change everything later in the settings.'), h('div', { class: 'guide-part' },
        Object.keys(languages).length > 1 && h('select', { class: 'plain', 'aria-label': t('Language'), onchange: async (e) => { state.hello.prefs = await api('PATCH', 'me', { language: e.target.value }).catch(() => ({})); localStorage.setItem('language', e.target.value); await useLanguage(e.target.value); show() } }, Object.entries(languages).map(([k, [name]]) => h('option', { value: k, selected: k === lang.code }, name))),
        segments([['auto', t('Like the device')], ['light', t('Light')], ['dark', t('Dark')]], l().theme || 'auto', (v) => { window.look.set({ theme: v }); show() }, t('Light or dark'))))
      else if (step === 1) {
        await need('people')
        frame(t('Who is in the family?'), t('With a birthday, the calendar shows it every year. An invite link comes later, on the Family page.'), h('div', { class: 'guide-part' }, h('div', { class: 'list' }, rows('people').map((p) => h('button', { type: 'button', class: 'row', onclick: () => editPerson(p).addEventListener('close', () => setTimeout(show, 50)) }, face(p), h('span', { class: 'grow' }, h('b', {}, p.name), h('small', {}, p.birthday ? D.short(p.birthday) : t('No birthday yet')))))),
          h('button', { type: 'button', class: 'link', onclick: () => editPerson({}).addEventListener('close', () => setTimeout(show, 50)) }, t('Add a person'))))
      } else if (step === 2) {
        const hidden = new Set(state.hello.family.hidden)
        frame(t('What would you like to use?'), t('What you leave out disappears from the menu. You can bring it back at any time.'), h('div', { class: 'guide-part list' }, parts().map(([k, name]) => h('label', { class: 'row' }, h('span', { class: 'grow' }, name), h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: !hidden.has(k), onchange: async (e) => { if (e.target.checked) hidden.delete(k); else hidden.add(k); try { state.hello.family = await api('PATCH', 'family', { hidden: [...hidden] }) } catch (err) { fail(err) } } })))))
      } else fill(root, h('div', { class: 'door guide' }, h('div', { class: 'card' }, h('h1', {}, t('Ready!')), h('p', {}, t('Three good next steps:')), h('ul', { class: 'plain-list' }, h('li', {}, t('Invite the others: Family, tap a person, “Invite”.')), h('li', {}, t('Put the app on the Home Screen and turn on notifications in the settings.')), h('li', {}, t('Bring in a calendar you already have: Settings, “Follow a calendar”.'))), h('button', { type: 'button', class: 'big', onclick: finish }, t('Let’s go')))))
    }
    show()
  })
}
