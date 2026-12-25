// Every text on the screen goes through t(). To add a language, add a list
// here with the English text as the key, for example:
//   de: { 'Save': 'Speichern', '{n} left': 'Noch {n}' }
// "node tools/texts.mjs" prints all texts that need a translation.
const languages = { en: {} }
const chosen = languages[(navigator.language || 'en').slice(0, 2)] || languages.en

export function t(text, values) {
  let out = chosen[text] || text
  if (values) out = out.replace(/\{(\w+)\}/g, (all, k) => (k in values ? values[k] : all))
  return out
}
export const tn = (n, one, many, values) => t(n === 1 ? one : many, { n, ...values })
