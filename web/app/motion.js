// Movement that shows what happened: where a row went, what a number was
// before, which thing landed in the basket. Nothing here changes any data.
// Whoever has asked the device for less movement sees everything at once.
import { h } from './base.js'

export const still = () => document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches
const soft = 'cubic-bezier(.2, .8, .3, 1)', spring = 'cubic-bezier(.3, 1.5, .5, 1)'
const play = (el, frames, options) => (still() || !el?.animate ? null : el.animate(frames, { easing: soft, ...options }))

/** The page, or a month, comes in from the side one goes to: 1 is later or further in. */
export const slideIn = (el, way) => way && play(el, [{ opacity: 0, transform: `translateX(${way * 28}px)` }, { opacity: 1, transform: 'none' }], { duration: 260 })

// ---- Lists ----
// Rows and sections carry data-key. After drawing again, what is gone folds up
// at its old place and what is new unfolds, so nobody loses the line.

const keyed = (area) => {
  const all = new Map()
  for (const el of area.querySelectorAll('[data-key]')) {
    const box = el.parentElement.closest('[data-key]')
    all.set((box && area.contains(box) ? box.dataset.key + '/' : '') + el.dataset.key, { el, box: box && area.contains(box) ? box.dataset.key : '' })
  }
  return all
}
const fold = (el, open, time = 260) => {
  const size = { height: el.offsetHeight + 'px', opacity: 1 }, none = { height: 0, minHeight: 0, paddingBlock: 0, opacity: 0 }
  el.style.overflow = 'hidden'
  const a = el.animate(open ? [none, size] : [size, none], { duration: time, easing: soft })
  a.onfinish = a.oncancel = () => (open ? el.style.removeProperty('overflow') : el.remove())
}
const busy = new WeakMap()
const hold = (area, ms) => {
  const job = {}
  busy.set(area, job)
  setTimeout(() => { busy.delete(area); if (job.next && area.isConnected) redraw(area, job.next) }, ms)
}
export function redraw(area, draw) {
  area.dataset.moves = ''
  if (still() || !area.isConnected || !area.childElementCount) return draw()
  // A second change while rows still move waits until they have arrived.
  const running = busy.get(area)
  if (running) { running.next = draw; return }
  const old = keyed(area)
  draw()
  const now = keyed(area)
  const gone = [...old].filter(([k, x]) => !now.has(k) && (!x.box || now.has(x.box)))
  const come = [...now].filter(([k, x]) => !old.has(k) && (!x.box || old.has(x.box)))
  // Another filter or another day is a new list, not a change of this one.
  if (!gone.length && !come.length || gone.length + come.length > 5 || ![...now.keys()].some((k) => old.has(k)) && now.size) return
  const order = [...old.keys()]
  for (const [k, x] of gone) {
    const after = order.slice(order.indexOf(k) + 1).find((o) => old.get(o).box === x.box && now.has(o))
    const any = [...now.values()].find((n) => n.box === x.box)
    const next = after && now.get(after).el, home = next?.parentElement || any?.el.parentElement
    if (!home) continue
    x.el.inert = true
    x.el.setAttribute('aria-hidden', 'true')
    x.el.removeAttribute('data-key')
    x.el.querySelectorAll('[data-key]').forEach((e) => e.removeAttribute('data-key'))
    if (next) next.before(x.el); else home.append(x.el)
    fold(x.el, false)
  }
  for (const [, x] of come) fold(x.el, true)
  hold(area, 280)
}

// ---- Ticking off ----

/** Does it at once, but lets the list stand for a moment, so that one sees what was ticked. */
export function tickOff(button, run) {
  if (button.dataset.busy) return
  button.dataset.busy = '1'
  const area = button.closest('[data-moves]')
  if (area && !still()) {
    button.setAttribute('aria-checked', 'true')
    button.closest('.row').classList.add('done', 'just')
    if (!busy.has(area)) hold(area, 400)
  }
  run()
}

// ---- Numbers ----

const shown = new Map()
/** A number that runs from what it was to what it is. Each name remembers its last value. */
export function running(name, value, write, el = h('span')) {
  const from = shown.get(name) ?? 0
  el.textContent = write(value)
  if (from === value || still()) { shown.set(name, value); return el }
  const start = performance.now(), time = 650
  const step = (now) => {
    const k = Math.min(1, Math.max(0, (now - start) / time)), v = k === 1 ? value : Math.round(from + (value - from) * (1 - (1 - k) ** 3))
    shown.set(name, v)
    el.textContent = write(v)
    if (k < 1 && (el.isConnected || k < 0.1)) requestAnimationFrame(step)
  }
  // Until the first frame it shows where it starts.
  el.textContent = write(from)
  requestAnimationFrame(step)
  // A phone that stops drawing in between must never keep a wrong number.
  setTimeout(() => { el.textContent = write(value); shown.set(name, value) }, time + 150)
  return el
}

const widths = new Map()
/** A bar that grows from its last width. */
export function grow(el, name, part) {
  const from = widths.get(name) ?? 0
  widths.set(name, part)
  el.style.width = part * 100 + '%'
  if (from !== part) play(el, [{ width: from * 100 + '%' }, { width: part * 100 + '%' }], { duration: 650 })
  return el
}

// ---- Things that move ----

/** Throws a copy of one element into another, such as a tomato into the basket. */
export function fly(from, to, done) {
  const a = from?.getBoundingClientRect(), b = to?.getBoundingClientRect()
  if (still() || !a?.width || !b?.width) return done?.()
  const el = from.cloneNode(true)
  el.removeAttribute('id')
  el.setAttribute('aria-hidden', 'true')
  el.classList.add('flying')
  Object.assign(el.style, { left: a.left + 'px', top: a.top + 'px', width: a.width + 'px', height: a.height + 'px' })
  document.body.append(el)
  // When the page is scrolled down, it flies to the top edge.
  const x = b.left + b.width / 2 - a.left - a.width / 2, y = Math.max(20, b.top + b.height / 2) - a.top - a.height / 2
  el.animate([{ transform: 'none' }, { transform: `translate(${x * 0.45}px, ${Math.min(y, 0) * 0.75 - 40}px) scale(1.25)`, offset: 0.5 }, { transform: `translate(${x}px, ${y}px) scale(.3)`, opacity: 0.6 }], { duration: 560, easing: 'cubic-bezier(.4, 0, .4, 1)' }).onfinish = () => { el.remove(); bump(to); done?.() }
}
export const bump = (el) => play(el, [{ transform: 'scale(1)' }, { transform: 'scale(1.28) rotate(-6deg)' }, { transform: 'scale(1)' }], { duration: 380, easing: spring })

/** Paper bits around something that is worth a small party. */
export function party(el) {
  const r = el?.getBoundingClientRect()
  if (still() || !r?.width) return
  const box = h('div', { class: 'party', 'aria-hidden': 'true', css: { left: r.left + r.width / 2 + 'px', top: Math.max(60, r.top + r.height / 2) + 'px' } }, Array.from({ length: 18 }, (_, i) => h('i', { css: { '--i': i } })))
  document.body.append(box)
  setTimeout(() => box.remove(), 1500)
}

/** The mark behind the chosen button slides over from the one chosen before. */
export function slideMark(button, before) {
  if (!button || !before || button === before) return
  const a = before.getBoundingClientRect(), b = button.getBoundingClientRect()
  if (a.width && b.width) play(button, [{ transform: `translateX(${a.left - b.left}px) scaleX(${a.width / b.width})` }, { transform: 'none' }], { duration: 300, pseudoElement: '::before' })
}

/** A tile grows into the coloured top of the page it opens. */
export function open(from, top) {
  if (still()) return
  const b = top.getBoundingClientRect(), W = innerWidth, H = innerHeight
  const el = h('div', { class: 'opening', 'aria-hidden': 'true' })
  document.body.append(el)
  el.animate([{ clipPath: `inset(${from.top}px ${W - from.right}px ${Math.max(0, H - from.bottom)}px ${from.left}px round 20px)`, opacity: 1 }, { clipPath: `inset(${b.top}px ${W - b.right}px ${Math.max(0, H - b.bottom)}px ${b.left}px round 0 0 28px 28px)`, opacity: 1, offset: 0.8 }, { clipPath: `inset(${b.top}px ${W - b.right}px ${Math.max(0, H - b.bottom)}px ${b.left}px round 0 0 28px 28px)`, opacity: 0 }], { duration: 420, easing: soft }).onfinish = () => el.remove()
}

/** A sheet that was closed slides down. The real one is gone already, so nothing waits for this. */
export function slideAway(dialog, rect) {
  if (still() || !rect.width) return
  const el = h('div', { class: 'sheet going', 'aria-hidden': 'true', css: { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' } })
  el.append(...dialog.childNodes)
  el.inert = true
  document.body.append(el)
  el.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateY(min(100%, 420px))', opacity: 0 }], { duration: 220, easing: 'cubic-bezier(.4, 0, 1, 1)' }).onfinish = () => el.remove()
}
