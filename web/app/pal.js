// The little house of the app. It looks in at the top of a page, holds a sign
// on empty pages and jumps when a list is finished.
import { h, icon } from './base.js'

const drawing = `<svg viewBox="0 0 220 230" fill="none" stroke="var(--pal-line)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
<ellipse class="pal-shade" cx="110" cy="219" rx="60" ry="7" fill="#000" opacity=".16" stroke="none"/>
<path d="M90 194v18c0 5-13 5-16 1M130 194v18c0 5 13 5 16 1"/>
<path d="M148 48V24h20v44" fill="#ffd9a0"/>
<g class="pal-left"><path d="M54 142c-17 1-28-8-34-22" stroke-width="18"/><path d="M54 142c-17 1-28-8-34-22" stroke="#ffd9a0" stroke-width="7"/></g>
<g class="pal-right"><path d="M166 142c17 1 28-8 34-22" stroke-width="18"/><path d="M166 142c17 1 28-8 34-22" stroke="#ffd9a0" stroke-width="7"/></g>
<path d="M50 92v88c0 10 6 16 16 16h88c10 0 16-6 16-16V92l-60-52Z" fill="#ffe9c4"/>
<path d="M110 20c4 0 7 1 10 4l70 61c10 9 0 25-13 20L110 52l-67 53c-13 5-23-11-13-20l70-61c3-3 6-4 10-4Z" fill="#f0626a"/>
<path d="M110 96c-9-7-14-11-14-17a7 7 0 0 1 14-3 7 7 0 0 1 14 3c0 6-5 10-14 17Z" fill="#ffbe4d" stroke-width="4"/>
<g class="pal-eyes" fill="var(--pal-line)" stroke="none"><circle cx="86" cy="130" r="6"/><circle cx="134" cy="130" r="6"/></g>
<path d="M95 146c5 19 25 19 30 0Z" fill="#7d2b33" stroke-width="5"/>
<circle cx="70" cy="146" r="8" fill="#ff9d86" stroke="none"/><circle cx="150" cy="146" r="8" fill="#ff9d86" stroke="none"/>
</svg>`

/** mood: "peek" looks in from the corner, "cheer" jumps, "wave" says hello. */
export function pal(mood = 'peek', sign) {
  const el = h('span', { class: 'pal ' + mood, 'aria-hidden': 'true' })
  el.innerHTML = drawing
  if (sign) el.append(h('span', { class: 'pal-sign' }, icon(sign)))
  return el
}
