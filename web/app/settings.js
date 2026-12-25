import { h, fill, icon, D, api, app, state, me, isParent, need, rows, save, remove, forget, load } from './base.js'
import { t, tn } from './texts.js'
import { form, ask, toast, fail, section } from './ui.js'
import { copy } from './around.js'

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
  const draw = () => fill(area, notifications(), calendars(), you(), isParent() && app === 'family' && household(), h('p', { class: 'version' }, 'VA Family Tracker ' + state.hello.release))

  function notifications() {
    const can = 'PushManager' in window && 'Notification' in window && 'serviceWorker' in navigator
    if (!can) return section(t('Notifications'), null, h('p', { class: 'calm' }, /iPhone|iPad/.test(navigator.userAgent) && !standalone() ? t('On an iPhone, first add the app to the Home Screen: in Safari tap Share, then “Add to Home Screen”. Open it from there and come back to this page.') : t('This browser can’t show notifications.')))
    const topics = [['events', t('Calendar reminders')], ['tasks', t('Tasks')], ['birthdays', t('Birthdays')], ...(isParent() ? [['money', t('Budget limits')]] : [])].filter(([k]) => app === 'family' || k === 'events')
    return section(t('Notifications'), null, app === 'calendar' && h('p', { class: 'hint' }, t('Turn them on in only one of the two apps on this phone, or reminders come twice.')),
      h('div', { class: 'list' }, h('label', { class: 'row' }, icon('bell'), h('span', { class: 'grow' }, h('b', {}, t('On this device'))), h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: !!here, onchange: async (e) => { e.target.disabled = true; try { await (e.target.checked ? on() : off()) } catch (err) { fail(err) } here = await mine(); await get(); draw() } })),
        push && here && topics.map(([k, text]) => h('label', { class: 'row' }, h('span', { class: 'grow' }, text), h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: push.wants[k], onchange: async (e) => { push.wants[k] = e.target.checked; try { await api('PATCH', 'notifications', push.wants) } catch (err) { fail(err) } } }))),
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
    const edit = (c) => form(c.id ? t('Edit calendar') : t('Follow a calendar'), [{ name: 'name', label: t('Name'), need: true, placeholder: t('For example School holidays') }, { name: 'url', label: t('Link to the calendar'), input: 'url', need: true, hint: t('A link that ends in .ics or starts with webcal://') }, { name: 'color', type: 'color', label: t('Colour') }, { name: 'hidden', type: 'yes', label: t('Hide for now') }], { color: '#0E9C86', ...c }, { save: async (v) => { await save('outside_calendars', c.id, v); toast(t('The events appear in a moment.')) }, remove: c.id ? () => remove('outside_calendars', c.id) : null })
    const file = h('input', { type: 'file', class: 'sr', accept: '.ics,text/calendar', onchange: async () => { const f = file.files[0]; if (!f) return; try { const r = await api('POST', 'calendar/import', f); await load('events', true); toast([tn(r.added, '{n} event added', '{n} events added'), r.known && t('{n} were there already', { n: r.known }), r.failed && t('{n} could not be read', { n: r.failed })].filter(Boolean).join(', ')) } catch (e) { fail(e) } file.value = '' } })
    return section(t('Calendars'), null, h('div', { class: 'list' },
      rows('outside_calendars').map((c) => h(isParent() ? 'button' : 'div', { class: 'row item', type: isParent() ? 'button' : null, css: { '--bar': c.color || '#7A6472' }, onclick: isParent() ? () => edit(c) : null }, h('span', { class: 'grow' }, h('b', {}, c.name), h('small', { class: c.problem ? 'late' : '' }, c.problem || (c.hidden ? t('Hidden') : c.checked_at ? t('Updated {time}', { time: new Date(c.checked_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) }) : t('Loading')))))),
      isParent() && row('link', t('Follow a calendar'), t('School holidays, a club or another calendar'), () => edit({})),
      row('save', t('Import a calendar file'), t('Copies the events of an .ics file into ours'), () => file.click()), file,
      link ? row('share', t('Show our calendar in another app'), t('Copy the private link'), () => copy(link)) : null,
      isParent() && row('share', link ? t('Replace the private link') : t('Show our calendar in another app'), link ? t('The old link stops working') : t('Makes a private link for the calendar app of a phone'), async () => { if (link && !await ask(t('Replace the link?'), t('Phones that use the old one stop getting updates.'), t('Replace'))) return; link = (await api('POST', 'calendar/link', {})).link; draw(); copy(link) }),
      isParent() && link && row('close', t('Turn the link off'), null, async () => { if (!await ask(t('Turn the link off?'), t('Phones that use it stop getting updates.'), t('Turn off'))) return; link = (await api('POST', 'calendar/link', { off: true })).link; draw() })))
  }

  function you() {
    const leave = async (path) => { const sub = await Promise.race([mine(), new Promise((r) => setTimeout(r, 1500))]).catch(() => null); await api('POST', path); await sub?.unsubscribe().catch(() => {}); localStorage.removeItem('hello'); await forget(); location.reload() }
    return section(t('You'), null, h('div', { class: 'list' },
      h('div', { class: 'row' }, icon('people'), h('span', { class: 'grow' }, h('b', {}, me().name), h('small', {}, me().email))),
      row('gear', t('Change the password'), null, () => form(t('Change the password'), [{ name: 'old', label: t('Current password'), input: 'password', auto: 'current-password', need: true }, { name: 'new', label: t('New password'), input: 'password', auto: 'new-password', need: true, hint: t('At least 10 characters. Your other devices are signed out.') }], {}, { save: async (v) => { await api('POST', 'password', v); toast(t('The password was changed.')) } })),
      row('left', t('Sign out'), null, () => leave('sign-out')),
      row('close', t('Sign out everywhere'), t('On all your phones and computers'), async () => { if (await ask(t('Sign out everywhere?'), null, t('Sign out'))) await leave('sign-out-everywhere') })))
  }

  function household() {
    const b = state.hello.backup || {}
    return section(t('Household'), null, h('div', { class: 'list' },
      row('home', state.hello.family_name, t('Change the family name'), () => form(t('Family name'), [{ name: 'name', label: t('Name'), need: true }], { name: state.hello.family_name }, { save: async (v) => { await api('PATCH', 'family', v); state.hello.family_name = v.name; draw() } })),
      h('div', { class: 'row' }, icon('clock'), h('span', { class: 'grow' }, h('b', {}, t('Nightly backup')), h('small', { class: b.problem ? 'late' : '' }, b.problem || (b.last ? t('Last on {day}. {n} kept, 30 days at most.', { day: D.short(b.last), n: b.count }) : t('The first one runs tonight.'))))),
      h('a', { class: 'row', href: '/api/backup', download: '' }, icon('save'), h('span', { class: 'grow' }, h('b', {}, t('Download a backup')), h('small', {}, t('Keep one outside the server from time to time.')))),
      h('a', { class: 'row', href: '/api/export', download: '' }, icon('share'), h('span', { class: 'grow' }, h('b', {}, t('Export all data')), h('small', {}, t('A readable file with everything except passwords'))))))
  }

  await get()
  if (page.gone) return
  page.live(['outside_calendars', 'hello'], draw)
  mine().then((s) => { here = s; if (!page.gone) draw() }).catch(() => {})
}
