import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractServiceUsage, checkServices, loadCatalog } from '../src/services.js'
import { scaffold } from '../src/scaffold.js'
import { checkBundle } from '../src/doctor.js'
import { parseYaml } from '../src/yaml.js'

const io = { parseYaml }

async function withTemp(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsc-svc-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('the catalog ships with the package and holds the captured Services', async () => {
  const catalog = await loadCatalog()
  assert.ok(catalog.services.length > 50, `expected many services, got ${catalog.services.length}`)
  assert.ok(catalog.keys.has('tools'))
  assert.ok(catalog.keys.has('slots') || catalog.keys.has('webServer'))
  assert.match(catalog.capturedAt, /^\d{4}-\d{2}-\d{2}$/)
})

test('declared and used Services are separated from Cordis context builtins', () => {
  const source = `
export const inject = ['tools', 'webServer']
export function apply(ctx) {
  ctx.effect(() => {})
  ctx.on('ready', () => {})
  ctx.tools.register({})
}
`
  const { declared, used } = extractServiceUsage(source)
  assert.deepEqual(declared, ['tools', 'webServer'])
  assert.ok(used.includes('tools'))
  assert.ok(!used.includes('effect'), 'effect is a Cordis member, not a Service')
  assert.ok(!used.includes('on'), 'on is a Cordis member, not a Service')
})

test('a used Service that is not injected is reported', async () => {
  const catalog = await loadCatalog()
  const source = `
export function apply(ctx) {
  ctx.tools.register({})
}
`
  const diagnostics = checkServices(source, catalog)
  const found = diagnostics.find((d) => d.rule === 'service/inject-missing' && /tools/.test(d.message))
  assert.ok(found, JSON.stringify(diagnostics))
  assert.equal(found.severity, 'warn')
})

test('an injected Service that is not in the catalog is reported as unknown', async () => {
  const catalog = await loadCatalog()
  const source = `export const inject = ['noSuchServiceAnywhere']\nexport function apply() {}\n`
  const diagnostics = checkServices(source, catalog)
  const found = diagnostics.find((d) => d.rule === 'service/inject-unknown')
  assert.ok(found, JSON.stringify(diagnostics))
  assert.match(found.hint, /newer than this catalog snapshot/)
})

test('a correctly injected and used Service produces no service diagnostic', async () => {
  const catalog = await loadCatalog()
  const source = `
export const inject = ['tools']
export function apply(ctx) {
  ctx.tools.register({})
}
`
  const diagnostics = checkServices(source, catalog).filter((d) => d.rule.startsWith('service/inject'))
  assert.deepEqual(diagnostics, [])
})

test('doctor wires the Service check into a real scaffolded tool bundle', async () => {
  await withTemp(async (root) => {
    await scaffold(join(root, 'greeting'), { name: 'greeting', kind: 'tool' })
    const result = await checkBundle(join(root, 'greeting'), io)
    // The tool template declares inject = ['tools'] and uses ctx.tools, so it
    // must not raise a service diagnostic.
    const serviceIssues = result.diagnostics.filter((d) => d.rule.startsWith('service/inject'))
    assert.deepEqual(serviceIssues, [], JSON.stringify(result.diagnostics))
  })
})

test('doctor reports a bundle whose entry uses an injected-but-missing Service', async () => {
  await withTemp(async (root) => {
    const target = join(root, 'broken')
    await scaffold(target, { name: 'broken', kind: 'host' })
    // Replace the inert host body with one that reaches a Service it never injects.
    const { writeFile } = await import('node:fs/promises')
    await writeFile(
      join(target, 'index.js'),
      'export function apply(ctx) {\n  ctx.tools.register({})\n}\n',
      'utf8',
    )
    const result = await checkBundle(target, io)
    assert.ok(
      result.diagnostics.some((d) => d.rule === 'service/inject-missing'),
      JSON.stringify(result.diagnostics),
    )
    // `ctx.tools.register({})` also carries no output declaration, which is its
    // own hard error, so this fixture is not an "ok" bundle. Assert the Service
    // finding rather than the exit code, which now reflects both.
    assert.ok(result.diagnostics.some((d) => d.rule === 'tool/output-missing'))
  })
})

test('a mistyped method on a known Service is reported', async () => {
  const catalog = await loadCatalog()
  const source = `
export const inject = ['tools']
export function apply(ctx) {
  ctx.tools.registr({})
}
`
  const diagnostics = checkServices(source, catalog)
  const found = diagnostics.find((d) => d.rule === 'service/unknown-method')
  assert.ok(found, JSON.stringify(diagnostics))
  assert.match(found.message, /ctx\.tools\.registr\(\)/)
  assert.match(found.hint, /register/)
})

test('a correct method on a known Service is not reported', async () => {
  const catalog = await loadCatalog()
  const source = `
export const inject = ['tools']
export function apply(ctx) {
  ctx.tools.register({})
}
`
  const diagnostics = checkServices(source, catalog).filter((d) => d.rule === 'service/unknown-method')
  assert.deepEqual(diagnostics, [])
})

test('a property access is not mistaken for a method call', async () => {
  const catalog = await loadCatalog()
  // `ctx.tools.length` has no call, so it must not be judged against the method list.
  const source = `
export const inject = ['tools']
export function apply(ctx) {
  const n = ctx.tools.length
}
`
  const diagnostics = checkServices(source, catalog).filter((d) => d.rule === 'service/unknown-method')
  assert.deepEqual(diagnostics, [])
})

test('the packaged catalog is valid JSON with unique keys', async () => {
  const { fileURLToPath } = await import('node:url')
  const { dirname } = await import('node:path')
  const here = dirname(fileURLToPath(import.meta.url))
  const raw = JSON.parse(await readFile(join(here, '..', 'src', 'catalog', 'dsh-host-services.json'), 'utf8'))
  const keys = raw.services.map((s) => s.key)
  assert.equal(new Set(keys).size, keys.length, 'duplicate service keys')
  for (const service of raw.services) {
    assert.equal(typeof service.key, 'string')
    assert.equal(typeof service.description, 'string')
    assert.ok(Array.isArray(service.methods))
  }
})
