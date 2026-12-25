// The pages before signing in: first start, sign-in and invite links.
import { h, fill, api, app } from './base.js'
import { t } from './texts.js'

function door(root, title, intro, fields, label, send) {
  const problem = h('p', { class: 'problem', role: 'alert', hidden: true })
  const inputs = {}
  const button = h('button', { type: 'submit', class: 'big' }, label)
  fill(root, h('div', { class: 'door' },
    h('div', { class: 'card' },
      h('img', { src: app === 'calendar' ? '/icons/calendar-192.png' : '/icons/family-192.png', alt: '', width: 84, height: 84 }),
      h('h1', {}, title), intro && h('p', {}, intro),
      h('form', { onsubmit: async (e) => {
        e.preventDefault()
        problem.hidden = true
        button.disabled = true
        try {
          await send(Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value])))
          location.replace(app === 'calendar' ? '/calendar' : '/')
        } catch (err) { problem.textContent = err.message; problem.hidden = false; button.disabled = false }
      } }, fields.map((f) => h('div', { class: 'field wide' }, h('label', { for: 'd-' + f.name }, f.label), inputs[f.name] = h('input', { id: 'd-' + f.name, name: f.name, type: f.type || 'text', autocomplete: f.auto, autocapitalize: f.type || f.name === 'code' ? 'none' : 'words', required: !f.maybe, minlength: f.min, value: f.value, readonly: f.fixed }), f.hint && h('small', { class: 'hint' }, f.hint))),
      problem, button))))
}

const email = (extra) => ({ name: 'email', label: t('E-mail'), type: 'email', auto: 'username', ...extra })
const fresh = { name: 'password', label: t('Password'), type: 'password', auto: 'new-password', min: '10', hint: t('At least 10 characters. A short sentence is easy to remember.') }

export const signIn = (root) => door(root, app === 'calendar' ? 'Our Calendar' : 'VA Family Tracker', null,
  [email(), { name: 'password', label: t('Password'), type: 'password', auto: 'current-password' }], t('Sign in'), (v) => api('POST', 'sign-in', v))

export const welcome = (root) => door(root, t('Set up your family'), t('This happens once. The others join later through a link from you.'),
  [{ name: 'code', label: t('Setup code'), auto: 'off', hint: t('It was shown on the server at the end of the installation.') }, { name: 'family', label: t('Family name'), auto: 'off', maybe: true }, { name: 'name', label: t('Your first name'), auto: 'given-name' }, email(), fresh], t('Create the family'), (v) => api('POST', 'setup', v))

export async function invite(root, token) {
  let who
  try { who = await api('GET', 'invite/' + encodeURIComponent(token || 'x')) } catch (e) {
    fill(root, h('div', { class: 'door' }, h('div', { class: 'card' }, h('h1', {}, t('This link does not work')), h('p', {}, e.message), h('a', { class: 'big', href: '/' }, t('Go to the app')))))
    return
  }
  door(root, who.email ? t('Hello {name}, choose a new password', who) : t('Welcome, {name}', who), who.email ? null : t('You were invited to {family}.', { family: who.family_name }),
    [email(who.email ? { value: who.email, fixed: true } : {}), fresh], who.email ? t('Save the password') : t('Join the family'), (v) => api('POST', 'invite/' + encodeURIComponent(token), v))
}
