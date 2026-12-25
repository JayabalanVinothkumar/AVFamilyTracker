// The texts of the app and their translations.
//   node tools/texts.mjs            lists what each language lacks or has wrong
//   node tools/texts.mjs --all      prints every text, one per line
// Texts of the screens and error messages: web/app/lang/<code>.js
// Texts the server writes (notifications, e-mails, display links): web/server-lang/<code>.json
import { readdirSync, readFileSync } from 'node:fs'
const root = new URL('../', import.meta.url), dir = new URL('web/app/', root)
const plain = (s) => JSON.parse('"' + s.replace(/\\'/g, "'").replace(/(?<!\\)"/g, '\\"') + '"')
const screens = new Set(), server = new Set()
for (const f of readdirSync(dir)) {
  if (!f.endsWith('.js') || f === 'texts.js') continue
  const code = readFileSync(new URL(f, dir), 'utf8')
  const add = (s) => screens.add(plain(s))
  // t('text'), and tn(n, 'one', 'many') whose second text may follow any expression.
  for (const m of code.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)) add(m[1])
  for (const m of code.matchAll(/\btn\((?:[^'()]|\([^()]*\))*,\s*'((?:[^'\\]|\\.)*)',\s*'((?:[^'\\]|\\.)*)'/g)) { add(m[1]); add(m[2]) }
  if (f === 'main.js') for (const m of code.matchAll(/\{ title: '([^']*)'/g)) add(m[1])
  if (f === 'ui.js') for (const l of code.matchAll(/^const (?:time|day)Reminders = (.*)$/gm)) for (const m of l[1].matchAll(/'([^']*)'/g)) add(m[1])
}
for (const f of readdirSync(root)) {
  if (!f.endsWith('.go') || f.endsWith('_test.go')) continue
  const code = readFileSync(new URL(f, root), 'utf8')
  // Whole sentences that reach the screen as an error.
  for (const m of code.matchAll(/(?:\bbad\(|userError\{\d+, |errors\.New\(|bad\(fmt\.Sprintf\(|fmt\.Errorf\(|fmt\.Sprintf\(|fewerThan\("\w+", \d+, |problem = |\["problem"\] = |text = |return |remark\(\w+, )"((?:[^"\\]|\\.)*)"/g)) if (/^[A-Z“].*[.!?/]$/.test(m[1]) && !/%[qsv]/.test(m[1])) screens.add(plain(m[1].replace('%d', '{n}')))
  for (const m of code.matchAll(/\b(?:say\(\w+, |said\()"((?:[^"\\]|\\.)*)"/g)) server.add(plain(m[1]))
  for (const m of code.matchAll(/"(\{name\}’s birthday is [^"]*)"/g)) server.add(m[1])
  if (f === 'movein.go') for (const l of code.matchAll(/^\t+(?:"tasks": +|budgetWords = map\[string\]string)\{.*$/gm)) for (const m of l[0].matchAll(/: "([A-Z][^"]*)"/g)) server.add(m[1])
  if (f === 'family.go') for (const l of code.match(/firstLabels = [^]*?\n\}/)[0].matchAll(/\{("[^}]*)\}/g)) for (const m of l[1].matchAll(/"([^"]*)"/g)) server.add(m[1])
  if (f === 'auth.go') for (const l of code.matchAll(/range \[\]string\{("(?:Groceries|Salary)[^}]*)\}/g)) for (const m of l[1].matchAll(/"([^"/]*)/g)) if (/^[A-Z]/.test(m[1])) server.add(m[1])
}
for (const w of ['Breakfast', 'Lunch', 'Snack', 'Dinner', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']) server.add(w)
export { screens, server }

const holes = (s) => (s.match(/\{\w+\}/g) || []).sort().join()
if (process.argv[2] === '--all') console.log([...screens].sort().join('\n') + '\n---\n' + [...server].sort().join('\n'))
else if (process.argv[1].endsWith('texts.mjs')) {
  let wrong = 0
  const say = (...x) => { wrong++; console.log(...x) }
  const check = (code, words, all) => {
    for (const s of all) if (!words[s]) say(code, 'lacks:', s); else for (const part of words[s].split('|')) if (holes(part) !== holes(s) && !(/^\{n\}/.test(s) || !holes(s).replace('{n}', ''))) say(code, 'has other {…} in:', s)
    for (const s of Object.keys(words)) if (!all.has(s)) say(code, 'no longer needs:', s)
  }
  for (const f of readdirSync(new URL('lang/', dir))) check(f, (await import(new URL('lang/' + f, dir))).default, screens)
  for (const f of readdirSync(new URL('web/server-lang/', root))) if (f !== 'en.json') check(f, JSON.parse(readFileSync(new URL('web/server-lang/' + f, root), 'utf8')), server)
  console.log(`${screens.size} texts on the screens, ${server.size} from the server`)
  process.exit(wrong ? 1 : 0)
}
