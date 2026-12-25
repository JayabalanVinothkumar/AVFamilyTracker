// Runs before the page is drawn, so that it never flashes in the wrong colours.
// The look belongs to the device: every phone and computer keeps its own.
window.look = {
  get() { try { return JSON.parse(localStorage.getItem('look')) || {} } catch { return {} } },
  set(change) { localStorage.setItem('look', JSON.stringify({ ...this.get(), ...change })); this.apply() },
  apply() {
    const root = document.documentElement, l = this.get()
    const dark = l.theme === 'dark' || l.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches
    root.toggleAttribute('data-dark', dark)
    for (const k of ['accent', 'corners', 'size', 'density', 'nav']) if (l[k]) root.dataset[k] = l[k]; else delete root.dataset[k]
  },
}
window.look.apply()
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => window.look.apply())
