// Runs before the page is drawn, so that it never flashes in the wrong colours.
// The look belongs to the device: every phone and computer keeps its own.
window.look = {
  get() { try { return JSON.parse(localStorage.getItem('look')) || {} } catch { return {} } },
  set(change) { localStorage.setItem('look', JSON.stringify({ ...this.get(), ...change })); this.apply() },
  // What the Android app tells about the phone; nothing in a browser.
  phone() { try { return JSON.parse(window.VAPhone.info()) } catch { return {} } },
  apply() {
    const root = document.documentElement, l = this.get()
    const dark = l.theme === 'dark' || l.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches
    root.toggleAttribute('data-dark', dark)
    for (const k of ['accent', 'corners', 'size', 'density', 'nav']) if (l[k]) root.dataset[k] = l[k]; else delete root.dataset[k]
    // In the Android app, the colours of the phone are one more choice.
    const c = l.accent === 'phone' && this.phone().colors, own = c && (dark ? { roof: c[900], 'roof-light': c[600], rose: c[200], 'rose-soft': c[800], 'sky-top': c[300], 'on-rose': c[900] } : { roof: c[800], 'roof-light': c[600], rose: c[600], 'rose-soft': c[100], 'sky-top': c[300] })
    for (const k of ['roof', 'roof-light', 'rose', 'rose-soft', 'sky-top', 'on-rose']) if (own?.[k]) root.style.setProperty('--' + k, own[k]); else root.style.removeProperty('--' + k)
  },
}
window.look.apply()
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => window.look.apply())
