// Every text on the screen goes through t(). The English text is the key. The
// other languages are in lang/, one file each: { 'Save': 'Speichern', ... }.
// "node tools/texts.mjs" lists the texts and what a language still lacks.
export const languages = {
  en: ['English', 'en-GB'], de: ['Deutsch', 'de-DE'], fr: ['Français', 'fr-FR'], es: ['Español', 'es-ES'], it: ['Italiano', 'it-IT'],
  pt: ['Português', 'pt-PT'], ca: ['Català', 'ca-ES'], ru: ['Русский', 'ru-RU'], zh: ['中文', 'zh-CN'], ja: ['日本語', 'ja-JP'],
}
export const lang = { code: 'en', locale: 'en-GB', words: {} }

export const deviceLanguage = () => (navigator.languages || [navigator.language || 'en']).map((l) => l.slice(0, 2).toLowerCase()).find((l) => languages[l]) || 'en'

export async function useLanguage(code) {
  if (!languages[code]) code = deviceLanguage()
  let words = {}
  if (code !== 'en') try { words = (await import(`./lang/${code}.js`)).default } catch { code = 'en' }
  Object.assign(lang, { code, locale: languages[code][1], words })
  document.documentElement.lang = code === 'zh' ? 'zh-Hans' : code
}

export function t(text, values) {
  let out = lang.words[text]?.split('|')[0]
  // The server fills in numbers itself: "… answered with code 502."
  if (!out && lang.code !== 'en' && /\d/.test(text)) { const n = []; out = lang.words[text.replace(/\d+/g, (d) => (n.push(d), '{n}'))]?.replace(/\{n\}/g, () => n.shift()) }
  out ||= text
  if (values) out = out.replace(/\{(\w+)\}/g, (all, k) => (k in values ? values[k] : all))
  return out
}
// One or many. Russian has a third form for 2 to 4, written after a "|".
const kinds = {}
export function tn(n, one, many, values) {
  const kind = (kinds[lang.locale] ||= new Intl.PluralRules(lang.locale)).select(n)
  const [usual, few] = (lang.words[many] || many).split('|')
  const text = kind === 'one' && lang.code !== 'ja' && lang.code !== 'zh' ? lang.words[one] || one : kind === 'few' && few ? few : usual
  return text.replace(/\{(\w+)\}/g, (all, k) => (k === 'n' ? n : values && k in values ? values[k] : all))
}

export const capital = (s) => s.charAt(0).toLocaleUpperCase(lang.locale) + s.slice(1)
