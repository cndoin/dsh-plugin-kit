import { readFileSync } from 'node:fs'

const c = JSON.parse(readFileSync('src/catalog/dsh-host-services.json', 'utf8'))
const blank = (s) => s.methods.filter((m) => m === '')
const bad = c.services.filter((s) => s.methods.includes(''))

console.log('services:', c.services.length)
console.log('with an empty-string method:', bad.length)
console.log('total blank entries:', c.services.reduce((n, s) => n + blank(s).length, 0))
console.log('recorded dshVersion:', c.dshVersion)
console.log()
console.log('services reduced to only [""]:')
for (const s of bad.filter((x) => x.methods.length === 1)) console.log('  ', s.key)
console.log()
const withOthers = bad.filter((x) => x.methods.length > 1)
console.log('services that kept some real methods but lost others:', withOthers.length)
for (const s of withOthers.slice(0, 6)) {
  console.log(`   ${s.key}: ${JSON.stringify(s.methods)}`)
}
