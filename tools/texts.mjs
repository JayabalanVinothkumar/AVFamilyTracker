// Prints every text of the screens, ready for a new language in texts.js.
import { readdirSync, readFileSync } from 'node:fs'
const dir = new URL('../web/app/', import.meta.url)
const found = new Set()
for (const f of readdirSync(dir)) {
  if (!f.endsWith('.js') || f === 'texts.js') continue
  const code = readFileSync(new URL(f, dir), 'utf8')
  // t('text'), and tn(n, 'one', 'many') whose second text may follow any expression.
  for (const m of code.matchAll(/\bt\(\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/g)) found.add(m[1] ?? m[2])
  for (const m of code.matchAll(/\btn\((?:[^'()]|\([^()]*\))*,\s*'((?:[^'\\]|\\.)*)',\s*'((?:[^'\\]|\\.)*)'/g)) found.add(m[1]).add(m[2])
}
for (const text of [...found].sort()) console.log(`'${text}': '',`)
