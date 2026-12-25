// The pages before signing in: first start, sign-in, forgotten password,
// asking to join, and invite links.
import { h, fill, api, app, state } from './base.js'
import { t, lang, languages, useLanguage } from './texts.js'

function door(root, title, intro, fields, label, send, { below, done, trouble } = {}) {
  const problem = h('p', { class: 'problem', role: 'alert', hidden: true })
  const inputs = {}
  const button = h('button', { type: 'submit', class: 'big' }, label)
  const again = () => door(root, title, intro, fields, label, send, { below, done, trouble })
  const theme = () => { const now = document.documentElement.hasAttribute('data-dark'); window.look.set({ theme: now ? 'light' : 'dark' }) }
  fill(root, h('div', { class: 'door' },
    h('div', { class: 'card' },
      h('img', { src: app === 'calendar' ? '/icons/calendar-192.png' : '/icons/family-192.png', alt: '', width: 84, height: 84 }),
      h('h1', {}, title), intro && h('p', {}, intro),
      h('form', { onsubmit: async (e) => {
        e.preventDefault()
        problem.hidden = true
        button.disabled = true
        try {
          const out = await send(Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value])))
          if (done) return done(out)
          location.replace(app === 'calendar' ? '/calendar' : '/')
        } catch (err) { problem.textContent = err.message; const more = trouble?.(err, Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value]))); if (more) problem.append(h('br'), more); problem.hidden = false; button.disabled = false }
      } }, fields.map((f) => h('div', { class: 'field wide' }, h('label', { for: 'd-' + f.name }, f.label), inputs[f.name] = h('input', { id: 'd-' + f.name, name: f.name, type: f.type || 'text', autocomplete: f.auto, autocapitalize: f.type || f.name === 'code' ? 'none' : 'words', required: !f.maybe, minlength: f.min, value: f.value, readonly: f.fixed }), f.hint && h('small', { class: 'hint' }, f.hint))),
      problem, button), below),
    h('div', { class: 'door-foot' }, Object.keys(languages).length > 1 && h('select', { 'aria-label': t('Language'), onchange: async (e) => { localStorage.setItem('language', e.target.value); location.reload() } }, Object.entries(languages).map(([k, [name]]) => h('option', { value: k, selected: k === lang.code }, name))),
      h('button', { type: 'button', onclick: theme }, t('Light or dark')))))
  return again
}

const email = (extra) => ({ name: 'email', label: t('E-mail'), type: 'email', auto: 'username', ...extra })
const fresh = () => ({ name: 'password', label: t('Password'), type: 'password', auto: 'new-password', min: '10', hint: t('At least 10 characters. A short sentence is easy to remember.') })
const twice = () => [fresh(), { name: 'repeat', label: t('The same password again'), type: 'password', auto: 'new-password' }]
const checked = (send) => ({ repeat, ...v }) => { if (repeat !== v.password) throw new Error(t('The two passwords are not the same.')); return send(v) }
const link = (text, run) => h('button', { type: 'button', class: 'link', onclick: run }, text)
const alertText = (root, text) => { const p = root.querySelector('.problem'); p.textContent = text; p.hidden = false }
const said = (root, title, text) => () => fill(root, h('div', { class: 'door' }, h('div', { class: 'card' }, h('h1', {}, title), h('p', {}, text), h('button', { type: 'button', class: 'big', onclick: () => signIn(root) }, t('Back to signing in')))))

/** What came back from the family's own sign-in service. */
export function outsideWords(word) {
  const name = state.hello?.door?.name || ''
  return {
    cancelled: t('The sign-in was cancelled.'), expired: t('That took too long. Try again.'), used: t('This e-mail address already has an account here. Sign in with your password, then link {name} in the settings.', { name }), taken: t('This {name} account is linked to someone else here.', { name }), linked: t('{name} is linked. You can sign in with it now.', { name }),
    unreachable: t('{name} can’t be reached at the moment. Try again later.', { name }), failed: t('{name} did not confirm the sign-in. Try again, or ask the person who runs the server.', { name }), off: t('This way of signing in is not set up.'), closed: t('Nobody here has this account yet. Ask a parent for an invite link.'),
    asked: t('Your request was sent. Try again once a parent has accepted it.'), 'no-email': t('{name} did not pass on an e-mail address, which is needed here.', { name }), 'invite-over': t('This invite no longer works. Ask for a new one.'),
  }[word]
}
// On Android, the app can take the link over from the browser.
const inTheApp = () => /Android/.test(navigator.userAgent) && !window.VAPhone && h('a', { class: 'link', href: `intent://open?url=${encodeURIComponent(location.href)}#Intent;scheme=vafamily;package=app.vafamily;end` }, t('I have the Android app'))
const outside = (more) => state.hello?.door?.name && h('a', { class: 'big outside', href: `/api/outside/start?for=in&app=${app}${more || ''}` }, t('Sign in with {name}', state.hello.door))

export function signIn(root) {
  const d = state.hello?.door || {}, word = location.hash.match(/^#\/outside\/([\w-]+)/)?.[1]
  if (word) history.replaceState(null, '', location.pathname)
  const problem = word && outsideWords(word)
  const name = app === 'calendar' ? 'Our Calendar' : 'VA Family Tracker'
  const invited = link(t('Got an invite?'), () => paste(root))
  if (d.passwords === false) return fill(root, h('div', { class: 'door' }, h('div', { class: 'card' }, h('img', { src: app === 'calendar' ? '/icons/calendar-192.png' : '/icons/family-192.png', alt: '', width: 84, height: 84 }), h('h1', {}, name), problem && h('p', { class: 'problem', role: 'alert' }, problem), outside(), h('div', { class: 'door-links' }, invited))))
  door(root, name, problem || null, [email(), { name: 'password', label: t('Password'), type: 'password', auto: 'current-password' }], t('Sign in'), (v) => api('POST', 'sign-in', v),
    { trouble: (e, v) => e.message === t('A parent has not answered your request yet.') && link(t('Take the request back'), () => api('POST', 'requests/withdraw', v).then(said(root, t('The request was taken back'), t('You can ask again at any time.')), (x) => alertText(root, x.message))), below: h('div', { class: 'door-below' }, outside(), h('div', { class: 'door-links' }, link(t('Forgot the password?'), () => forgot(root)), invited, d.join !== false && link(t('Ask to join'), () => join(root)))) })
}

function forgot(root) {
  if (!state.hello?.mail) return said(root, t('Forgot the password?'), t('This app can’t send e-mails. A parent can make you a link for a new password: Family, your name, “New password”.'))()
  door(root, t('Forgot the password?'), t('You get an e-mail with a link. It works once, for 60 minutes.'), [email()], t('Send the link'), (v) => api('POST', 'forgot', v),
    { below: link(t('Back to signing in'), () => signIn(root)), done: said(root, t('Look at your e-mails'), t('If this address belongs to the family, a link is on its way.')) })
}
function paste(root) {
  door(root, t('Got an invite?'), t('Paste the link you were sent.'), [{ name: 'code', label: t('Link or code') }], t('Continue'), async (v) => { const token = v.code.trim().split('#').pop().split('/').pop(); await api('GET', 'invite/' + encodeURIComponent(token)); return token },
    { below: link(t('Back to signing in'), () => signIn(root)), done: (token) => invite(root, token) })
}
function join(root) {
  door(root, t('Ask to join'), t('A parent sees your request and accepts or refuses it. Then you can sign in here.'), [{ name: 'name', label: t('Your first name'), auto: 'given-name' }, email(), ...twice()], t('Ask to join'), checked((v) => api('POST', 'requests', v)),
    { below: link(t('Back to signing in'), () => signIn(root)), done: said(root, t('The request was sent'), t('Try to sign in later. Until a parent has answered, the app tells you so.')) })
}

export const welcome = (root) => door(root, t('Set up your family'), t('This happens once. The others join later through a link from you.'),
  [{ name: 'code', label: t('Setup code'), auto: 'off', hint: t('It was shown on the server at the end of the installation.') }, { name: 'family', label: t('Family name'), auto: 'off', maybe: true }, { name: 'name', label: t('Your first name'), auto: 'given-name' }, email(), fresh()], t('Create the family'), (v) => api('POST', 'setup', { ...v, language: lang.code }))

export async function invite(root, token) {
  let who
  try { who = await api('GET', 'invite/' + encodeURIComponent(token || 'x')) } catch (e) {
    fill(root, h('div', { class: 'door' }, h('div', { class: 'card' }, h('h1', {}, t('This link does not work')), h('p', {}, e.message), h('a', { class: 'big', href: '/' }, t('Go to the app')))))
    return
  }
  if (state.hello?.door?.passwords === false && !who.email) return fill(root, h('div', { class: 'door' }, h('div', { class: 'card' }, h('h1', {}, t('Welcome, {name}', who)), h('p', {}, t('You were invited to {family}.', { family: who.family_name })), outside('&invite=' + encodeURIComponent(token)))))
  const until = who.until ? new Date(who.until).toLocaleString(lang.locale, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : ''
  door(root, who.email ? t('Hello {name}, choose a new password', who) : t('Welcome, {name}', who), who.email ? null : (who.by ? t('{by} invites you to {family}.', { by: who.by, family: who.family_name }) : t('You were invited to {family}.', { family: who.family_name })) + ' ' + t('You will share the calendar, tasks, shopping, meals and contacts. The invite works until {until}.', { until }),
    [email(who.email ? { value: who.email, fixed: true } : {}), ...twice()], who.email ? t('Save the password') : t('Join the family'), checked((v) => api('POST', 'invite/' + encodeURIComponent(token), v)),
    { below: h('div', { class: 'door-below' }, !who.email && outside('&invite=' + encodeURIComponent(token)), inTheApp()) })
}
