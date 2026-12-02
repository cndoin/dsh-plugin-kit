import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = 'E:/github管理/dsh-plugin-kit'
const bin = join(root, 'bin', 'dsh-service-check.js')
const tmp = process.env.TEMP + '/batch4'

/** Every file under a directory, skipping node_modules and .git. */
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git') continue
    const full = join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

let localeWarn = 0
let localeActuallyHasFiles = 0
const examples = []

for (const name of readdirSync(tmp)) {
  const dir = join(tmp, name)
  if (!statSync(dir).isDirectory()) continue
  let report = ''
  try {
    report = execFileSync(process.execPath, [bin, 'doctor', dir], { encoding: 'utf8' })
  } catch (error) {
    report = (error.stdout ?? '') + (error.stderr ?? '')
  }
  if (!report.includes('meta/locale-export')) continue
  localeWarn++
  const files = walk(dir)
  const hasLocale = files.some((f) => /[\\/]locale[\\/].+\.json$/.test(f))
  if (hasLocale) {
    localeActuallyHasFiles++
    if (examples.length < 5) examples.push(`${name}: has locale files but does not export them`)
  }
}

console.log(`repos warned by meta/locale-export : ${localeWarn}`)
console.log(`of those, actually containing locale files: ${localeActuallyHasFiles}`)
console.log('\nThe warning says either way:')
for (const line of examples) console.log('  ', line)
console.log('  (the rest have no locale files at all)')
